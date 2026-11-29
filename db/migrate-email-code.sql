-- 邮箱验证码（2026-11-27 主人要求「注册和找回密码都要邮箱验证」）
-- 与 db/migrate-auth.sql 同一套增量约定：只建、不改已有表。
-- 用法：npx wrangler d1 execute beyond-jubeat --remote --file=db/migrate-email-code.sql
--
-- 两道独立的闸：
--   1. email_sends 管「多久能发一次」与「一天能发几次」——每个键一行，
--      key 以 email: 或 ip: 开头区分维度，bucket 是北京日历日（换日就重置 n）。
--      冷却靠 last_at 现算，不另存窗口，省得两张表对不齐。
--   2. email_codes 管验证码本身：只存 SHA-256（6 位码很短，靠 attempts 兜住穷举），
--      attempts 到 5 次即作废，consumed_at 标记已用掉，expires_at 10 分钟。
--
-- payload 只在注册流程里有值：发码时表单的昵称与密码 hash 先存这里，
-- 验证通过才真正 INSERT users —— 没验过邮箱的号不进 users 表，不污染现有查询。
CREATE TABLE IF NOT EXISTS email_sends (
  key     TEXT PRIMARY KEY,            -- email:<地址> 或 ip:<地址>
  bucket  TEXT NOT NULL,               -- 窗口所在的北京日历日 YYYY-MM-DD
  last_at TEXT NOT NULL,               -- 最后一次发送时刻（ISO），冷却判断用
  n       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS email_codes (
  id          TEXT PRIMARY KEY,
  purpose     TEXT NOT NULL CHECK (purpose IN ('register','reset')),
  email       TEXT NOT NULL,
  code_hash   TEXT NOT NULL,           -- sha256(purpose|email|code)
  payload     TEXT,                    -- 仅 register：{"name":"…","pass_hash":"…"}
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT
);

-- 取「这个邮箱这个用途最新一条未消费的码」是唯一查询形态，按这两列建索引。
CREATE INDEX IF NOT EXISTS idx_email_codes_lookup
  ON email_codes(email, purpose, consumed_at, created_at);
