// 验证码发送接口：POST /api/auth/send-code
//
// 注册与找回两条流程共用这一个端点，用 purpose 区分：
//   purpose=register —— 表单已填了邮箱/昵称/密码，这里先校验字段、查重、算好密码 hash
//                       存进验证码的 payload；**验过码才建号**，没验的号不进 users 表。
//   purpose=reset    —— 只要邮箱。邮箱存不存在都发（不泄露是否注册过），
//                       等到验码那一步再看有没有这个号。
//
// 三道顺序不能换：IP 限流 → Turnstile → 业务校验 → 发送节流。
// Turnstile 排在业务校验之前，是因为它比查库便宜且挡的是机器人；
// 发送节流排在业务校验之后，因为只有真要发的时候才该占额度。
//
// 发信失败要退额度（refundSend），否则一次 Resend 抖动就把这个邮箱锁一分钟。
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { hashPassword, normalizeEmail, verifyTurnstile } from '../../../lib/auth';
import { issueCode, mailBody, retireCodes, sendMail } from '../../../lib/mailer';
import { refundSend, takeSendSlot } from '../../../lib/send-limits';

const MIN_PASS = 8;
const MAX_PASS = 128;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const IP_PER_MIN = 10;
const IP_PER_HOUR = 200;
const UNIT_PER_HOUR = 1000;

type Purpose = 'register' | 'reset';

const back = (purpose: Purpose, code: string, extra = '') =>
  new Response(null, {
    status: 303,
    headers: { location: `/${purpose === 'register' ? 'register' : 'reset'}/?e=${code}${extra}` },
  });

function unitOf(ip: string): string | null {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(ip);
  if (!m) return null;
  const [a, b, c] = m[1].split('.').map(Number);
  return `${a * 65536 + b * 256 + c}*`;
}

async function rateLimit(db: D1Database, ip: string, minute: string, hour: string): Promise<string | null> {
  const hit = async (table: 'auth_ip_minutes' | 'auth_ip_hours', key: string, at: string) => {
    const col = table === 'auth_ip_minutes' ? 'minute' : 'hour';
    const row = await db
      .prepare(
        `INSERT INTO ${table} (key, ${col}, n) VALUES (?, ?, 1)
         ON CONFLICT(key) DO UPDATE SET
           n = CASE WHEN ${col} = excluded.${col} THEN n + 1 ELSE 1 END,
           ${col} = excluded.${col}
         RETURNING n`
      )
      .bind(key, at)
      .first<{ n: number | null }>();
    return row?.n ?? 0;
  };

  if ((await hit('auth_ip_minutes', `code|${ip}`, minute)) > IP_PER_MIN) return 'too-many';
  if ((await hit('auth_ip_hours', `code|${ip}`, hour)) > IP_PER_HOUR) return 'too-many-long';
  const unit = unitOf(ip);
  if (unit && (await hit('auth_ip_hours', `code|${unit}`, hour)) > UNIT_PER_HOUR) return 'too-many-long';
  return null;
}

const clientIp = (h: Headers) => h.get('cf-connecting-ip') ?? h.get('x-forwarded-for')?.split(',')[0].trim() ?? '0.0.0.0';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const ctx = env as { beyond_jubeat?: D1Database; RESEND_API_KEY?: string; TURNSTILE_SECRET?: string };
  const db = ctx.beyond_jubeat;
  if (!db) return new Response('D1 binding missing', { status: 500 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return back('register', 'bad-form');
  }

  const purpose: Purpose = form.get('purpose') === 'reset' ? 'reset' : 'register';
  const resend = form.get('resend') === '1';
  const email = normalizeEmail(String(form.get('email') ?? ''));
  const keep = email ? `&email=${encodeURIComponent(email)}` : '';

  const ip = clientIp(request.headers);
  const iso = new Date().toISOString();
  const limited = await rateLimit(db, ip, iso.slice(0, 16), iso.slice(0, 13));
  if (limited) return back(purpose, limited, keep);

  const turn = await verifyTurnstile(String(form.get('cf-turnstile-response') ?? '') || null, ctx.TURNSTILE_SECRET, ip);
  if (!turn.ok) return back(purpose, turn.error ?? 'captcha-failed', keep);

  if (!EMAIL_RE.test(email) || email.length > 254) return back(purpose, 'bad-email', keep);

  // 注册流程：字段先全校验一遍再发信，不发一封注定用不上的码
  let payload: string | null = null;
  if (purpose === 'register') {
    // 重发：第二步的表单里没有昵称与密码（重打一遍密码只为再收一封信太烦），
    // 所以直接从上一封信的 payload 原样复制——密码 hash 本来就存在那一行里，不必再算。
    if (resend) {
      const prev = await db
        .prepare(
          `SELECT payload FROM email_codes
            WHERE email = ? AND purpose = 'register' AND payload IS NOT NULL
            ORDER BY created_at DESC LIMIT 1`
        )
        .bind(email)
        .first<{ payload: string | null }>();
      payload = prev?.payload ?? null;
      // 找不到说明上一封已被清掉，只能退回第一步重填（那条码也就此作废）
      if (!payload) return back(purpose, 'code-expired', keep);
    } else {
      const name = String(form.get('name') ?? '').trim();
      const password = String(form.get('password') ?? '');
      const password2 = String(form.get('password2') ?? '');
    const keepName = name ? `&name=${encodeURIComponent(name)}` : '';
    if (name.length < 1 || name.length > 24) return back(purpose, 'bad-name', keep + keepName);
    if (password.length < MIN_PASS) return back(purpose, 'weak-password', keep + keepName);
    if (password.length > MAX_PASS) return back(purpose, 'long-password', keep + keepName);
    if (password !== password2) return back(purpose, 'password-mismatch', keep + keepName);

    const exists = await db.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
    if (exists) return back(purpose, 'email-taken', keep + keepName);

    // 先算 hash 存起来：验码和建号是两次请求，不能把明文密码带在中间态里
    payload = JSON.stringify({ name, pass_hash: await hashPassword(password) });
    }
  }

  const slot = await takeSendSlot(db, email, ip);
  if (slot.hit) return back(purpose, slot.hit, keep);

  const code = await issueCode(db, purpose, email, payload);
  const sent = await sendMail(ctx.RESEND_API_KEY, {
    to: email,
    subject: purpose === 'register' ? '注册验证码 · Beyond ↑ JUBEAT' : '重置密码验证码 · Beyond ↑ JUBEAT',
    text: mailBody(purpose, code),
  });

  if (!sent.ok) {
    await refundSend(db, email, ip);
    // 本地没配密钥时把码打到终端，方便不真发信也能走完流程
    if (import.meta.env.DEV) console.log(`[mailer] ${purpose} ${email} -> ${code} (${sent.error})`);
    return back(purpose, sent.error === 'mail-not-configured' ? 'mail-not-configured' : 'send-failed', keep);
  }

  // 新码发出后，同用途的旧码一律作废：只认最新那封信，免得用户拿旧码试
  await retireCodes(db, purpose, email).catch(() => null);

  return new Response(null, {
    status: 303,
    headers: { location: `/${purpose === 'register' ? 'register' : 'reset'}/?sent=1&email=${encodeURIComponent(email)}` },
  });
};
