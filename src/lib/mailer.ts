// 邮件发送（Resend）+ 验证码的签发与核销。
// 只在 Worker 运行时使用（API 路由），不进静态预渲染。
//
// 三个东西分开放：
//   * mailer 这一层只管「把一封信发出去」，不知道验证码规则；
//   * codes 那一层管码本身——生成、存哈希、验、核销、防穷举；
//   * 发送节流（冷却 / 每日上限）留在调用方，因为注册与找回的额度不同。
//
// 【密钥】RESEND_API_KEY 走 Workers secret，不进仓库。本地没配时：
//   - DEV 下照样生成码，把明文码打到 console（wrangler dev 的终端能看见），
//     这样不用真发信也能把流程走完；
//   - 生产没配则直接报错，不发一封注定失败的请求。

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const FROM = 'Beyond ↑ JUBEAT <noreply@email.byd-ub.top>';

/** 验证码位数与有效期。上限 5 次尝试：6 位码 100 万种，5 次机会穷举命中率约 5e-6。 */
const CODE_LEN = 6;
export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_ATTEMPTS = 5;

export type Purpose = 'register' | 'reset';

const enc = new TextEncoder();

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 均匀取码：rejection sampling，避免 %10 造成的轻微偏斜 */
function randomCode(): string {
  const out: string[] = [];
  while (out.length < CODE_LEN) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 250) {
        out.push(String(b % 10));
        if (out.length === CODE_LEN) break;
      }
    }
  }
  return out.join('');
}

const hashOf = (purpose: Purpose, email: string, code: string) => sha256Hex(`${purpose}|${email}|${code}`);

/* ---------------- 发信 ---------------- */

type Mail = { to: string; subject: string; text: string };

/** 发一封信。返回 { ok }，失败把原因带出来给调用方记日志，不抛。 */
export async function sendMail(
  apiKey: string | undefined,
  mail: Mail
): Promise<{ ok: boolean; error?: string }> {
  if (!apiKey) return { ok: false, error: 'mail-not-configured' };

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      // Resend 要 html 或 text 至少一个；纯文本足够，也省得被各家客户端重排
      body: JSON.stringify({
        from: FROM,
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
      }),
    });
    if (!res.ok) return { ok: false, error: `resend-${res.status}` };
    return { ok: true };
  } catch {
    // 网络层异常（DNS / TLS / 超时）一律当发信失败，由调用方回可重试的提示
    return { ok: false, error: 'resend-network' };
  }
}

/** 正文：给出码、场景说明和有效期，末尾一句「不是你操作的就忽略」。 */
export function mailBody(purpose: Purpose, code: string): Mail['text'] {
  const what = purpose === 'register' ? '注册' : '重置密码';
  const mins = Math.round(CODE_TTL_MS / 60000);
  return [
    句话(what),
    `下面是你的验证码：`,
    '',
    `    ${code}`,
    '',
    `${mins} 分钟内有效，只能用来${what}一次。`,
    '同一时间只认最新一封信里的码，拿到新的就用新的。',
    '',
    '不是你操作的，忽略这封信即可——不输入码不会有任何变化。',
    '',
    '—— Beyond ↑ JUBEAT',
  ].join('\n');
}

function 句话(what: string): string {
  return `你在 Beyond ↑ JUBEAT ${what}，需要验证一下邮箱。`;
}

/* ---------------- 签发（写库） ---------------- */

/** 生成一条验证码入库，返回明文（明文只存在于内存和邮件里）。 */
export async function issueCode(
  db: D1Database,
  purpose: Purpose,
  email: string,
  payload: string | null
): Promise<string> {
  const code = randomCode();
  const now = Date.now();
  const id = crypto.randomUUID();

  // 作废旧码必须排在新行插入之前。反过来（先插新行再统一 retire）会把刚发出去的这条
  // 一起标成 consumed_at——用户拿到信、填进去，服务端却报 no-code。
  // 2026-11-30 实测撞到：发出与作废落在同一毫秒，两条时间戳分别是 .154Z 与 .334Z。
  await retireCodes(db, purpose, email).catch(() => null);

  await db
    .prepare(
      `INSERT INTO email_codes (id, purpose, email, code_hash, payload, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id,
      purpose,
      email,
      await hashOf(purpose, email, code),
      payload,
      new Date(now).toISOString(),
      new Date(now + CODE_TTL_MS).toISOString()
    )
    .run();
  return code;
}

/* ---------------- 校验（读库 + 计数） ---------------- */

export type VerifyResult =
  | { ok: true; payload: string | null }
  | { ok: false; reason: 'no-code' | 'expired' | 'too-many-tries' | 'wrong' };

/**
 * 校验一个码。
 * 判定顺序有讲究：先取出最新那条未消费且未过期的码，再看尝试次数，最后比码。
 * 比完**不管对错都 +1 尝试**——只在对的那次加，等于错的可以无限试。
 * 成功时标 consumed_at，同一条码第二次再用会落到 no-code。
 */
export async function verifyCode(
  db: D1Database,
  purpose: Purpose,
  email: string,
  code: string
): Promise<VerifyResult> {
  const row = await db
    .prepare(
      `SELECT id, code_hash, payload, expires_at, attempts, created_at
         FROM email_codes
        WHERE email = ? AND purpose = ? AND consumed_at IS NULL
        ORDER BY created_at DESC LIMIT 1`
    )
    .bind(email, purpose)
    .first<{ id: string; code_hash: string; payload: string | null; expires_at: string; attempts: number }>();

  if (!row) return { ok: false, reason: 'no-code' };
  if (Date.parse(row.expires_at) < Date.now()) return { ok: false, reason: 'expired' };
  if (row.attempts >= CODE_MAX_ATTEMPTS) return { ok: false, reason: 'too-many-tries' };

  const hit = (await hashOf(purpose, email, code)) === row.code_hash;

  if (!hit) {
    await db.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?').bind(row.id).run();
    const left = CODE_MAX_ATTEMPTS - (row.attempts + 1);
    return { ok: false, reason: left > 0 ? 'wrong' : 'too-many-tries' };
  }

  await db
    .prepare('UPDATE email_codes SET attempts = attempts + 1, consumed_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), row.id)
    .run();
  return { ok: true, payload: row.payload };
}

/** 作废某个邮箱某用途下所有还活着的码（发新码、或验证成功后顺手清） */
export async function retireCodes(db: D1Database, purpose: Purpose, email: string): Promise<void> {
  await db
    .prepare('UPDATE email_codes SET consumed_at = ? WHERE email = ? AND purpose = ? AND consumed_at IS NULL')
    .bind(new Date().toISOString(), email, purpose)
    .run();
}
