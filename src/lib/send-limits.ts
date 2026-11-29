// 验证码发送节流。三个维度各一道闸，全部走 email_sends 一张表：
//   * 同一邮箱 60 秒冷却 —— 连点「重发」不该刷出一串信；
//   * 同一邮箱每天 5 封 —— 一封信一封码，一天 5 次够人和手抖的了；
//   * 同一 IP 每小时 15 次 / 每天 30 次 —— 挡「拿脚本把一堆邮箱轮一遍」。
//
// 冷却读 last_at 现算（不另存窗口，省得两处对不齐），计数用「换日/换小时即重置」的 upsert，
// 与 auth 限流表同一套写法。判定顺序是「先读冷却 → 再记次数 → 冷却通过才发信」，
// 这样被冷却挡下的请求不占日额度：真发出去才算一次。

const COOLDOWN_MS = 60_000;
const EMAIL_PER_DAY = 5;
const IP_PER_HOUR = 15;
const IP_PER_DAY = 30;

export type SendHit = 'cooldown' | 'email-day' | 'ip-hour' | 'ip-day';

/** 北京日历日（UTC+8 固定偏移，中国无夏令时） */
const dayOf = (now: number) => new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
const hourOf = (now: number) => new Date(now).toISOString().slice(0, 13);

type Row = { n: number | null; last_at: string | null };

/** 记一次并回读：窗口没变就 +1，变了重置为 1 */
async function bump(db: D1Database, key: string, bucket: string, at: string): Promise<Row> {
  const row = await db
    .prepare(
      `INSERT INTO email_sends (key, bucket, last_at, n) VALUES (?, ?, ?, 1)
       ON CONFLICT(key) DO UPDATE SET
         n = CASE WHEN bucket = excluded.bucket THEN n + 1 ELSE 1 END,
         bucket = excluded.bucket, last_at = excluded.last_at
       RETURNING n, last_at`
    )
    .bind(key, bucket, at)
    .first<Row>();
  return row ?? { n: 0, last_at: null };
}

/**
 * 过闸。返回 { hit: null } 表示放行（并已记数），否则是挡下的那一道。
 * 冷却那一步只读不写：被冷却挡住不占额度。
 */
export async function takeSendSlot(db: D1Database, email: string, ip: string): Promise<{ hit: SendHit | null }> {
  const now = Date.now();
  const at = new Date(now).toISOString();
  const emailKey = `email:${email}`;

  const last = await db
    .prepare('SELECT last_at FROM email_sends WHERE key = ?')
    .bind(emailKey)
    .first<{ last_at: string }>();
  if (last?.last_at && now - Date.parse(last.last_at) < COOLDOWN_MS) return { hit: 'cooldown' };

  const emailDay = await bump(db, emailKey, dayOf(now), at);
  if ((emailDay.n ?? 0) > EMAIL_PER_DAY) return { hit: 'email-day' };

  const ipKey = `ip:${ip}`;
  const ipHour = await bump(db, `${ipKey}:h`, hourOf(now), at);
  if ((ipHour.n ?? 0) > IP_PER_HOUR) return { hit: 'ip-hour' };

  const ipDay = await bump(db, `${ipKey}:d`, dayOf(now), at);
  if ((ipDay.n ?? 0) > IP_PER_DAY) return { hit: 'ip-day' };

  return { hit: null };
}

/** 一封没发出去（Resend 报错）时退回额度：次数减一、冷却归零。
 *  发信失败还占着冷却，用户得等一分钟才能重试，体验很差。 */
export async function refundSend(db: D1Database, email: string, ip: string, now = Date.now()): Promise<void> {
  const back = new Date(now - COOLDOWN_MS).toISOString();
  const undo = 'UPDATE email_sends SET n = MAX(n - 1, 0), last_at = ? WHERE key = ?';
  await db.batch([
    db.prepare(undo).bind(back, `email:${email}`),
    db.prepare(undo).bind(back, `ip:${ip}:h`),
    db.prepare(undo).bind(back, `ip:${ip}:d`),
  ]);
}

/** 冷却还剩几秒（页面用来初始化倒计时；没有冷却返回 0） */
export async function cooldownLeft(db: D1Database, email: string, now = Date.now()): Promise<number> {
  const row = await db
    .prepare('SELECT last_at FROM email_sends WHERE key = ?')
    .bind(`email:${email}`)
    .first<{ last_at: string }>();
  if (!row?.last_at) return 0;
  return Math.max(0, Math.ceil((Date.parse(row.last_at) + COOLDOWN_MS - now) / 1000));
}
