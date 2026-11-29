// 注册接口：POST /api/auth/register
//
// 【2026-11-27 主人要求「注册要邮箱验证」】流程拆成两步：
//   1. POST /api/auth/send-code（purpose=register）—— 校验字段、查重、把昵称与密码 hash
//      存进验证码行，然后发信。这一步不建号。
//   2. POST 这里 —— 只要邮箱 + 验证码。验过码才 INSERT users，昵称与 hash 从 payload 取。
//
// 这样分的理由：没验过邮箱的号不该占 email 唯一索引，也不该能被登录；
// 而明文密码不能挂在中间态（两次请求之间），所以发码时就算好 hash 存着。
//
// 失败一律 303 回 /register/?e=<code>（表单态），成功 303 到 /account/。
// 重启一次发码流程时页面会退回第一步，因为验证码已经作废。
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { createSession, normalizeEmail, randomId, sessionCookie, uaFingerprint, verifyTurnstile, SESSION_MAX_AGE } from '../../../lib/auth';
import { verifyCode } from '../../../lib/mailer';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 验码这一步已经是在第二步了（信都发出去了），所以失败回跳一律带 sent=1 保持第二步，
// 否则用户填错一位码就被弹回第一步、还得重新收一封。email 用来回填那一栏。
const fail = (code: string, email = '') =>
  new Response(null, {
    status: 303,
    headers: {
      location: `/register/?e=${code}&sent=1${email ? `&email=${encodeURIComponent(email)}` : ''}`,
    },
  });

const IP_PER_MIN = 10;
const IP_PER_HOUR = 200;
const UNIT_PER_HOUR = 1000;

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

  if ((await hit('auth_ip_minutes', ip, minute)) > IP_PER_MIN) return 'too-many';
  if ((await hit('auth_ip_hours', ip, hour)) > IP_PER_HOUR) return 'too-many-long';
  const unit = unitOf(ip);
  if (unit && (await hit('auth_ip_hours', unit, hour)) > UNIT_PER_HOUR) return 'too-many-long';
  return null;
}

const clientIp = (h: Headers) => h.get('cf-connecting-ip') ?? h.get('x-forwarded-for')?.split(',')[0].trim() ?? '0.0.0.0';

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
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
  if (!EMAIL_RE.test(email)) return fail('bad-email');

  const ip = clientIp(request.headers);
  const iso = new Date().toISOString();
  const limited = await rateLimit(db, ip, iso.slice(0, 16), iso.slice(0, 13));
  if (limited) return fail(limited, email);

  const turn = await verifyTurnstile(String(form.get('cf-turnstile-response') ?? '') || null, ctx.TURNSTILE_SECRET, ip);
  if (!turn.ok) return fail(turn.error ?? 'captcha-failed', email);

  if (code.length !== 6) return fail('bad-code', email);

  const checked = await verifyCode(db, 'register', email, code);
  if (!checked.ok) return fail(checked.reason === 'too-many-tries' ? 'code-used-up' : checked.reason, email);

  // payload 理论上一定在（发码时写死），万一被人手工塞了条空行也不该建一个没密码的号
  let parsed: { name?: string; pass_hash?: string } = {};
  try {
    parsed = JSON.parse(checked.payload ?? '{}');
  } catch {
    return fail('code-expired', email);
  }
  if (!parsed.name || !parsed.pass_hash) return fail('code-expired', email);

  const now = iso;
  const userId = randomId('u');
  try {
    await db
      .prepare(
        `INSERT INTO users (user_id, email, display_name, pass_hash, role, status, created_at, updated_at, last_login_at)
         VALUES (?, ?, ?, ?, 'player', 'active', ?, ?, ?)`
      )
      .bind(userId, email, parsed.name, parsed.pass_hash, now, now, now)
      .run();
  } catch {
    // 并发：发码时查过没重名，但两封码同时验完仍可能撞上唯一索引
    return fail('email-taken', email);
  }

  const token = await createSession(db, userId, await uaFingerprint(request.headers.get('user-agent')));

  return new Response(null, {
    status: 303,
    headers: {
      location: '/account/?welcome=1',
      'set-cookie': sessionCookie(token, SESSION_MAX_AGE),
    },
  });
};
