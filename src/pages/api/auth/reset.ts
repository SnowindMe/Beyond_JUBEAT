// 改密码接口：POST /api/auth/reset
//
// 【2026-11-27 主人要求「找回密码也要邮箱验证」】流程拆成两步：
//   1. POST /api/auth/send-code（purpose=reset）—— 收邮箱、发 6 位码。不查邮箱是否存在，
//      未注册的邮箱也照样发、照样回「已受理」，不给免费的账号枚举器。
//   2. POST 这里 —— 邮箱 + 验证码 + 新密码两遍。验过码才改 hash、才踢会话。
//
// 「验证码对但邮箱没注册」这种组合只有在这一步才暴露：码都收到了才发现号不存在，
// 所以文案要写清是「这个邮箱还没有账号」，而不是含糊的「验证码错了」。
//
// 限流口径与其余鉴权端点同一套（见 login.ts 文件头），但键带 code| 前缀，
// 因为发码与验码是两条独立的流量，共用一个额度会互相挤占。
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { hashPassword, normalizeEmail, verifyTurnstile } from '../../../lib/auth';
import { retireCodes, verifyCode } from '../../../lib/mailer';

const MIN_PASS = 8;
const MAX_PASS = 128;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 这一步已经在第二步（信都发出去了），失败回跳必须带 sent=1 保持第二步，
// 否则填错一位就被弹回第一步、还得重新收一封。
const fail = (code: string, email = '') =>
  new Response(null, {
    status: 303,
    headers: {
      location: `/reset/?e=${code}&sent=1${email ? `&email=${encodeURIComponent(email)}` : ''}`,
    },
  });

/* ---------------- 限流（与 login.ts 同一套，改动要几处一起改） ---------------- */

const IP_PER_MIN = 10;
const IP_PER_HOUR = 200;
const UNIT_PER_HOUR = 1000;

type RateHit = { src: 'min' | 'hour' | 'unit' };

/** IP 粗粒度并表基址：只认 IPv4 前三段，末尾缀 * 与裸 IP 区分（见 login.ts 同名函数）。 */
function unitOf(ip: string): string | null {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(ip);
  if (!m) return null;
  const [a, b, c] = m[1].split('.').map(Number);
  return `${a * 65536 + b * 256 + c}*`;
}

const tooMany = (hit: RateHit, email: string) =>
  new Response(null, {
    status: 429,
    headers: {
      location: `/reset/?e=${hit.src === 'min' ? 'too-many' : 'too-many-long'}&sent=1${email ? `&email=${encodeURIComponent(email)}` : ''}`,
      'retry-after': String(hit.src === 'min' ? 60 : 3600),
      'cache-control': 'no-store',
    },
  });

/** 本次先记上，再把读数取回与上限比（超了上限再放行一次才拦，见 login.ts 的说明）。 */
async function rateLimit(db: D1Database, ip: string, minute: string, hour: string): Promise<RateHit | null> {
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

  if ((await hit('auth_ip_minutes', `code|${ip}`, minute)) > IP_PER_MIN) return { src: 'min' };
  if ((await hit('auth_ip_hours', `code|${ip}`, hour)) > IP_PER_HOUR) return { src: 'hour' };
  const unit = unitOf(ip);
  if (unit && (await hit('auth_ip_hours', `code|${unit}`, hour)) > UNIT_PER_HOUR) return { src: 'unit' };
  return null;
}

const clientIp = (h: Headers) => h.get('cf-connecting-ip') ?? h.get('x-forwarded-for')?.split(',')[0].trim() ?? '0.0.0.0';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const ctx = env as { beyond_jubeat?: D1Database; TURNSTILE_SECRET?: string };
  const db = ctx.beyond_jubeat;
  if (!db) return new Response('D1 binding missing', { status: 500 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail('bad-form');
  }

  const email = normalizeEmail(String(form.get('email') ?? ''));
  const code = String(form.get('code') ?? '').replace(/\D/g, '');
  const password = String(form.get('password') ?? '');
  const password2 = String(form.get('password2') ?? '');

  const ip = clientIp(request.headers);
  const iso = new Date().toISOString();
  const limited = await rateLimit(db, ip, iso.slice(0, 16), iso.slice(0, 13));
  if (limited) return tooMany(limited, email);

  const turn = await verifyTurnstile(String(form.get('cf-turnstile-response') ?? '') || null, ctx.TURNSTILE_SECRET, ip);
  if (!turn.ok) return fail(turn.error ?? 'captcha-failed', email);

  if (!EMAIL_RE.test(email) || email.length > 254) return fail('bad-email', email);
  if (code.length !== 6) return fail('bad-code', email);
  // 密码格式在验码之前判：格式错就不该白烧一次尝试次数
  if (password.length < MIN_PASS) return fail('weak-password', email);
  if (password.length > MAX_PASS) return fail('long-password', email);
  if (password !== password2) return fail('password-mismatch', email);

  const checked = await verifyCode(db, 'reset', email, code);
  if (!checked.ok) return fail(checked.reason === 'too-many-tries' ? 'code-used-up' : checked.reason, email);

  const row = await db
    .prepare('SELECT user_id, status FROM users WHERE email = ?')
    .bind(email)
    .first<{ user_id: string; status: string }>();
  if (!row) return fail('no-account', email);
  if (row.status !== 'active') return fail('suspended', email);

  const now = new Date().toISOString();
  await db
    .prepare('UPDATE users SET pass_hash = ?, updated_at = ? WHERE user_id = ?')
    .bind(await hashPassword(password), now, row.user_id)
    .run();

  // 改完密码把该号所有旧会话踢掉：找回密码的前提往往就是「别人可能已经在里面了」。
  // 不在这里发新会话，让用户拿新密码自己登一次，也顺便确认新密码打得进去。
  await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id).run();
  await retireCodes(db, 'reset', email).catch(() => null);

  return new Response(null, {
    status: 303,
    headers: { location: '/login/?e=reset-ok&email=' + encodeURIComponent(email), 'cache-control': 'no-store' },
  });
};
