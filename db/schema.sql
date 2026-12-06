-- jubeat 资料站数据库（本地 SQLite 与 Cloudflare D1 共用同一份 DDL）
-- 只保留两张业务表：歌曲表、最近更改表。
-- 约定：
--   * 主键用源数据里的稳定 id（官方 songId；少数拿不到官方 id 的日服新曲用 BTA-<曲绘id> 占位）
--   * 缺失值一律 NULL，不猜测填充
--   * 世代不做独立表：直接存「世代名 + 服务器标志」列，前端按世代 group by 即可
--   * 服务器不用单列枚举：一行 = 一份谱面记录，server_jp / server_cn 标这首歌「出现在哪个服」。
--     日服行 (1,0)；国服独有行 (0,1)；国服「KONAMI原创」= 两服都有 (1,1)——
--     页面口径：两服都有的曲目在音乐魔方里显示在 KONAMI原创 分区（主人 2026-10-22 指定）。

DROP TABLE IF EXISTS songs;
CREATE TABLE songs (
  song_id     TEXT PRIMARY KEY,          -- 官方 songId；占位 id 形如 BTA-44711214
  id_kind     TEXT,                      -- official / synthetic（synthetic = 官方 id 拿不到的占位）
  title       TEXT NOT NULL,
  artist      TEXT,
  bpm         TEXT,                      -- 源数据是字符串（有 "145" 这类纯数字，也有空）
  gen_name    TEXT NOT NULL,             -- 世代名：jubeat / ripples / … / beyond the Ave. / 音乐魔方
  server_jp   INTEGER NOT NULL DEFAULT 0 CHECK (server_jp IN (0,1)),  -- 1 = 这首歌在日服有谱
  server_cn   INTEGER NOT NULL DEFAULT 0 CHECK (server_cn IN (0,1)),  -- 1 = 这首歌在国服有谱
  category    TEXT NOT NULL,             -- 日服：版权 / 原创；国服：KONAMI原创 / 音乐魔方原创 / 音乐魔方流行
  bsc         REAL,
  adv         REAL,
  ext         REAL,
  alt         INTEGER NOT NULL DEFAULT 0 CHECK (alt IN (0,1)), -- 1 = 该行是 [ 2 ] 谱面（标题带 [ 2 ]）。**不代表有长押**，见 has_hold
  -- 【2026-10-31 主人要求：接入 RemyWiki 的谱面数据（BPM / 是否长押谱 / 总键数 / 长押数）】
  -- 来源 remywiki 的 jubeat 单曲页，判定规则与抓取说明见 data/remy/README.md；
  -- 按 song_id 归并好的入库快照是 data/remy/by-song-id.json（build-db.cjs 回填，不手改库）。
  -- 三列都用 NULL 表示「没抓到（未知）」，**不要用 0 冒充**——未知当 0 = 凭空宣称这曲没有长押。
  has_hold    INTEGER CHECK (has_hold IN (0,1)), -- 1 = 至少一个难度有长押；0 = 三难度都没有；NULL = 未知
  notecounts  TEXT,                      -- 各难度总键数 JSON，如 {"bsc":414,"adv":491,"ext":805}
  holds       TEXT,                      -- 各难度长押数 JSON，形状同 notecounts
  cover       TEXT,                      -- 曲绘文件名（日服 jkt/id 图，国服 webp）
  -- 【2026-11-16 主人要求「added_at 拆成 added_at_jp 和 added_at_cn」】按服分开存。
  -- 原来一列装两服两个含义的日期：日服行记的是日服首登、国服行记的是国服上架，
  -- 混在一列里做「最近收录」等于把两条时间轴按日期搅在一起排。
  -- 拆分时按主人指令「原有日期数据的全进 added_at_cn」——实测那 171 行全在国服侧
  -- （双服 80 / 国服独有 91 / 日服独有 0），所以迁移后 added_at_jp 是空的，等上游给日服日期再填。
  added_at_jp TEXT,                      -- 日服上线/首登日 YYYY-MM-DD；NULL = 未知
  added_at_cn TEXT,                      -- 国服上架日 YYYY-MM-DD；NULL = 未知
  unlock_note TEXT,                      -- 解禁池或联动来源，人类可读
  -- 【2026-10-28 主人要求「显示限时曲」】限时曲的结束日（YYYY-MM-DD）；NULL = 非限时。
  -- 只存日期、不存布尔：判定要按**真实今天**算（主人定的口径是「区间结束才算限时」），
  -- 存布尔会在数据生成那天就焊死，之后永远不变。前端拿它和当天日期比。
  limited_until TEXT,
  -- 【2026-12-06 主人「歌曲详情页左边可以做个收录日期卡」】两服的移除日与获取方式。
  -- 与 added_at_* 一样按服分列：一首曲可能在日服下架、在国服还在，合一列就分不清是哪服。
  -- removed_at_* 只记「已移出该服」的日期；NULL = 没移除（或未收录）。
  -- 【为什么不用布尔「已下架」】和 limited_until 同理：日期才是事实，布尔会把状态焊死在写库那天。
  -- obtain_* 是枚举文本（见下面 CHECK），NULL = 该服未收录。
  -- **不要拿 obtain 反推「收没收录」**：那是 server_jp / server_cn 的职责，两处各说各话会打架。
  removed_at_jp TEXT,                    -- 日服移除日 YYYY-MM-DD；NULL = 未移除
  removed_at_cn TEXT,                    -- 国服移除日 YYYY-MM-DD；NULL = 未移除
  obtain_jp   TEXT CHECK (obtain_jp IN ('直接游玩','解禁','活动','付费兑换')),
  obtain_cn   TEXT CHECK (obtain_cn IN ('直接游玩','解禁','活动','付费兑换'))
);
CREATE INDEX idx_songs_jp_gen  ON songs(server_jp, gen_name);
CREATE INDEX idx_songs_cn_cat  ON songs(server_cn, category);
CREATE INDEX idx_songs_title   ON songs(title);
-- 主导出查询（ORDER BY gen_name, ext DESC）专用：两列复合索引直接按序输出，
-- 免掉 TEMP B-TREE 全表排序（1241 行 ×16 列）。
CREATE INDEX idx_songs_order ON songs(gen_name, ext DESC);

-- 曲目标签（2026-11-19）。详情页每个难度下面一栏：配置 / 难度 / 评价。
-- 与 songs 不同，这张表是**运行时数据**（玩家提交），不能靠 seed 重建，
-- 所以和 recent_changes 一样不进 seed.sql 的清空范围。
-- 主键 (song_id, diff, kind, name) 即去重：同一人重复提交同一条被 IGNORE 吃掉；
-- 同一条被两个玩家各提交一次也只留一行，count 记人数。
DROP TABLE IF EXISTS song_tags;
CREATE TABLE song_tags (
  song_id    TEXT NOT NULL,
  diff       TEXT NOT NULL CHECK (diff IN ('bsc','adv','ext')),
  kind       TEXT NOT NULL CHECK (kind IN ('cfg','lv','eval')),
  name       TEXT NOT NULL,             -- 标签原文，如「桂马」「诈称」
  count      INTEGER NOT NULL DEFAULT 1,-- 多少人打过这一条
  by_user    TEXT,                      -- 首个打标的 user_id；NULL = 老数据
  created_at TEXT NOT NULL,
  PRIMARY KEY (song_id, diff, kind, name)
);
-- 详情页按一首曲一次查三档，前缀 (song_id) 即可全取
CREATE INDEX idx_song_tags_song ON song_tags(song_id, diff, kind);

-- 曲目别名（俗称，2026-11-20）。与 song_tags 一样是运行时数据、不进 seed。
-- 无需审核（没有 pending 列）、不展示创建者（by_user 只用于「谁能删」）。
DROP TABLE IF EXISTS song_alias;
CREATE TABLE song_alias (
  song_id    TEXT NOT NULL,
  name       TEXT NOT NULL,
  by_user    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (song_id, name)
);
CREATE INDEX idx_song_alias_song ON song_alias(song_id);

DROP TABLE IF EXISTS recent_changes;
CREATE TABLE recent_changes (
  change_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  changed_at   TEXT NOT NULL,            -- ISO 时间
  user         TEXT NOT NULL,            -- 谁改的
  target_label TEXT NOT NULL,            -- 改了哪个页面（显示用）
  target_href  TEXT NOT NULL,            -- 页面链接
  summary      TEXT,                     -- 改了什么
  before_text  TEXT,                     -- 改前
  after_text  TEXT                       -- 改后
);

CREATE INDEX idx_recent_changed_at ON recent_changes(changed_at DESC);

-- 曲目缓存修订号（2026-11-04）。单行表，rev 只增不减。
-- 曲目已经改由构建期静态快照提供（src/lib/song-data.ts），后台改一条曲目后
-- 光改库里的 songs 行是不会让线上变样的 —— 必须同时把 rev +1，
-- 各 PoP 的缓存 key（?v=<内容版本>&r=<rev>）才会一起换，新内容才会被读到。
-- 用独立行而不是 songs 的 MAX(rowid)：rev 要能在「只是改字段、不加行」时也变。
CREATE TABLE song_rev (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  rev        INTEGER NOT NULL DEFAULT 0,
  changed_at TEXT                        -- 最后一次 bump 的时间，排查用
);
INSERT OR IGNORE INTO song_rev (id, rev) VALUES (1, 0);
-- 归档清理（2026-11-04）：按 changed_at 早于 N 个月删，与上面 DESC 的那条不是一回事
CREATE INDEX idx_recent_changed_at_asc ON recent_changes(changed_at);

-- ---------------------------------------------------------------------------
-- 曲目覆盖层（2026-12-03，主人选方案 A）
--
-- 背景：曲目内容改由构建期静态快照 public/data/songs.json 提供，后台保存只写
-- songs 表，**请求期没有任何代码读它** —— 于是「改完刷新页面没变、必须重新构建
-- 才生效」，而且下次构建时 pull.cjs 会把 R2 上的旧 songs.json 拉回来静默冲掉。
--
-- 做法：songs 仍是生成物（每行由 data/ 推导，seed 会 DELETE 重建），
-- 改动另存进本表，读取端统一走下面的 songs_eff 视图。
--   * patch 只存**真正被改过的字段**，形状 { title?: string, artist?: string, ... }，
--     键名即 songs 列名。没改的字段不写键，于是原值原样透出。
--   * 想撤回某项改动 = 从 patch 里删掉那个键（全删光就把整行 DELETE）。
--   * 因此本表是**运行时数据**：与 recent_changes / song_tags 一样，不进 seed 的清空
--     范围（seed 的 DELETE 只打 songs），重灌数据不会冲掉真人编辑。
--
-- 读取端一律 FROM songs_eff，**不要**再直接 FROM songs：直接读基表会看不到覆盖，
-- 表现为「后台改了这里没变」这种最难查的静默失败。
-- 反例见 src/lib/song-overrides.ts 顶部的说明与 scripts/ci/check-song-edits.mjs 的断言。
-- ---------------------------------------------------------------------------
DROP TABLE IF EXISTS song_overrides;
CREATE TABLE song_overrides (
  -- 故意**不加** REFERENCES songs(song_id)：build-db.cjs:102 开了 PRAGMA foreign_keys=ON，
  -- 而 seed.sql 里有 'DELETE FROM songs;'。带外键时要么靠 CASCADE（但那样重灌一次
  -- 覆盖层就被连带清空，正是要避免的），要么让 DELETE 直接违反约束跑不过去。
  -- 代价是可能留下指向已删曲目的孤儿覆盖行：视图是 LEFT JOIN，孤儿行不影响任何页面；
  -- 清理由 scripts/ci/check-song-edits.mjs 的孤儿断言看着。
  song_id    TEXT PRIMARY KEY,
  patch      TEXT NOT NULL,             -- JSON 对象，键 = songs 列名，值 = 覆盖后的新值
  updated_at TEXT NOT NULL,             -- ISO 时间
  updated_by TEXT                       -- 谁改的（显示名，排查用）
);

-- 覆盖后的曲目视图：patch 里有哪一列就换哪一列，没有的列一律透出基表原值。
-- json_valid 包一层：patch 万一被写脏（手改库、半截 JSON），视图退回原值而不是整表报错
-- （json_valid 为假时整个 ON 条件不成立，等价于没有覆盖行）。
-- 判「有没有这个键」只能用 json_type，见下面逐列注释。
--
-- DROP VIEW 必须写在前面：build-db.cjs 的 dataTableDdl 只把 DROP TABLE / CREATE TABLE /
-- CREATE INDEX 转成幂等写法，视图原样带进 seed.sql —— 有 DROP + 重建才不撞名字。
DROP VIEW IF EXISTS songs_eff;
CREATE VIEW songs_eff AS
SELECT
  s.song_id, s.id_kind, s.gen_name, s.server_jp, s.server_cn, s.category, s.alt,
  s.notecounts, s.holds, s.added_at_jp, s.added_at_cn, s.limited_until,
  -- 【区分「键不存在」与「键的值是 null」】patch 只存被改过的列，所以「这个键没写」
  -- 必须回落到基表值，而「键写了 null」要真的透出 NULL。COALESCE 分不出这两件事
  -- （NULL 会被当成没写），一用就会同时错两处：只改一列时其余列被清空、
  -- 有意清空的列被兜回原值。判据统一用 json_type：它返回 NULL 表示键不存在，
  -- 返回 'null' 字符串表示键存在且值为 null（2026-12-03 由 check-song-edits 打出）。
  CASE WHEN json_type(o.patch, '$.title') IS NULL THEN s.title
       ELSE json_extract(o.patch, '$.title') END AS title,
  CASE WHEN json_type(o.patch, '$.artist') IS NULL THEN s.artist
       ELSE json_extract(o.patch, '$.artist') END AS artist,
  CASE WHEN json_type(o.patch, '$.bpm') IS NULL THEN s.bpm
       ELSE json_extract(o.patch, '$.bpm') END AS bpm,
  CASE WHEN json_type(o.patch, '$.bsc') IS NULL THEN s.bsc
       ELSE json_extract(o.patch, '$.bsc') END AS bsc,
  CASE WHEN json_type(o.patch, '$.adv') IS NULL THEN s.adv
       ELSE json_extract(o.patch, '$.adv') END AS adv,
  CASE WHEN json_type(o.patch, '$.ext') IS NULL THEN s.ext
       ELSE json_extract(o.patch, '$.ext') END AS ext,
  CASE WHEN json_type(o.patch, '$.cover') IS NULL THEN s.cover
       ELSE json_extract(o.patch, '$.cover') END AS cover,
  CASE WHEN json_type(o.patch, '$.unlock_note') IS NULL THEN s.unlock_note
       ELSE json_extract(o.patch, '$.unlock_note') END AS unlock_note,
  -- 长押三态：1 / 0 / NULL 三值都要能覆盖，CAST 保证取回整数而不是 JSON 数字
  CASE WHEN json_type(o.patch, '$.has_hold') IS NULL THEN s.has_hold
       WHEN json_type(o.patch, '$.has_hold') = 'null' THEN NULL
       ELSE CAST(json_extract(o.patch, '$.has_hold') AS INTEGER) END AS has_hold,
  -- 【2026-12-06 收录日期卡】移除日与获取方式一律走可覆盖（后台要能补、能清）。
  -- 与 added_at_* 不同：那两个是上游源数据、只在数据管线里改，所以上面直接透传。
  CASE WHEN json_type(o.patch, '$.removed_at_jp') IS NULL THEN s.removed_at_jp
       ELSE json_extract(o.patch, '$.removed_at_jp') END AS removed_at_jp,
  CASE WHEN json_type(o.patch, '$.removed_at_cn') IS NULL THEN s.removed_at_cn
       ELSE json_extract(o.patch, '$.removed_at_cn') END AS removed_at_cn,
  CASE WHEN json_type(o.patch, '$.obtain_jp') IS NULL THEN s.obtain_jp
       ELSE json_extract(o.patch, '$.obtain_jp') END AS obtain_jp,
  CASE WHEN json_type(o.patch, '$.obtain_cn') IS NULL THEN s.obtain_cn
       ELSE json_extract(o.patch, '$.obtain_cn') END AS obtain_cn
FROM songs s
LEFT JOIN song_overrides o ON o.song_id = s.song_id AND json_valid(o.patch);
-- ---------------------------------------------------------------------------
-- 用户系统（2026-10-23，v1.14.0 起）
--
-- 身份模型（主人 2026-10-23 定）：
--   游客   = 没登录，只能看；不是表里的行。
--   玩家   = 注册即得 role='player'。
--   维护者 = role='maintainer'，玩家自己自荐（走 role_requests 表），站长审批。
--   站长   = role='owner'，只有主人一个，直接在 D1 里改，站点不提供提权入口。
--
-- 密码不存明文也不存可逆加密：存 PBKDF2-SHA256 派生结果 + 每个用户独立的盐，
-- 迭代次数一起存进 hash 字符串（算法可随年份升级，老用户下次登录时自动重算）。
-- 会话同样不存 token 明文：cookie 里放随机 token，表里存它的 SHA-256，
-- 库被拖走也拿不到能直接用的 cookie。
-- ---------------------------------------------------------------------------

DROP TABLE IF EXISTS users;
CREATE TABLE users (
  user_id       TEXT PRIMARY KEY,        -- 内部稳定 id（随机，不暴露邮箱）
  email         TEXT NOT NULL,           -- 登录名，统一小写后存
  display_name  TEXT NOT NULL,           -- 站内昵称（可改，不必唯一）
  pass_hash     TEXT NOT NULL,           -- pbkdf2$<迭代次数>$<salt-b64>$<hash-b64>
  role          TEXT NOT NULL DEFAULT 'player'
                CHECK (role IN ('player','maintainer','owner')),
  status        TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('active','suspended')),
  created_at    TEXT NOT NULL,           -- ISO 时间
  updated_at    TEXT NOT NULL,
  last_login_at TEXT
);
-- 邮箱唯一且大小写不敏感：统一在写入前 lower()，这里再兜一道唯一索引。
CREATE UNIQUE INDEX idx_users_email ON users(email);

DROP TABLE IF EXISTS sessions;
CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,         -- sha256(cookie token)，不是 token 本体
  user_id      TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,            -- ISO 时间，过期即无效（顺手清理）
  ua_hash      TEXT,                     -- 可选：UA 指纹，变了视为可疑（暂不作废，只记录）
  FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
-- 过期会话由每日 cron 的 cleanupExpired() 统一清，走这条索引按 expires_at 扫
CREATE INDEX idx_sessions_exp  ON sessions(expires_at);

-- 第三方登录（GitHub 等）。二期才接回调，但表先建好：
-- 一个用户可绑多个第三方账号，(provider, provider_uid) 全局唯一。
DROP TABLE IF EXISTS oauth_accounts;
CREATE TABLE oauth_accounts (
  provider      TEXT NOT NULL,           -- github / （以后可扩展）
  provider_uid  TEXT NOT NULL,           -- 对方平台上的用户 id
  user_id       TEXT NOT NULL,
  linked_at     TEXT NOT NULL,
  PRIMARY KEY (provider, provider_uid),
  FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);
CREATE INDEX idx_oauth_user ON oauth_accounts(user_id);

-- 维护者自荐与审批（主人 2026-10-23：维护者由玩家自己推荐，站长审批）。
-- 不建独立申请表就只能在 D1 里手工改 role，玩家连申请入口都没有。
DROP TABLE IF EXISTS role_requests;
CREATE TABLE role_requests (
  request_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      TEXT NOT NULL,
  want_role    TEXT NOT NULL DEFAULT 'maintainer' CHECK (want_role IN ('maintainer')),
  reason       TEXT NOT NULL,            -- 玩家写的自荐理由（站长审批时看）
  state        TEXT NOT NULL DEFAULT 'pending'
               CHECK (state IN ('pending','approved','rejected')),
  created_at   TEXT NOT NULL,
  decided_at   TEXT,
  decided_by   TEXT,                     -- 审批人 user_id
  decision_note TEXT,                    -- 驳回理由 / 备注
  FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
);
-- 同一用户同时只允许一条待审申请（部分索引：D1/SQLite 都支持 WHERE 子句）
CREATE UNIQUE INDEX idx_role_req_pending ON role_requests(user_id) WHERE state = 'pending';
CREATE INDEX idx_role_req_state ON role_requests(state, created_at DESC);

-- 热门榜埋点（2026-11-03）。增量脚本是同内容的 db/migrate-hot.sql，线上只跑那个。
-- 「一个访客对一首歌一个日历日一行」= 去重即表约束，热度口径为独立听众数。
DROP TABLE IF EXISTS hot_hits;
CREATE TABLE hot_hits (
  day        TEXT NOT NULL,
  song_id    TEXT NOT NULL,
  visitor    TEXT NOT NULL,
  ip_hash    TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (day, song_id, visitor)
);
-- 不再单独建 (day, song_id) 索引：主键 (day, song_id, visitor) 的最左前缀已经完全覆盖它
CREATE INDEX idx_hot_hits_day_ip ON hot_hits(day, ip_hash);

-- 每日快照（2026-11-03）。增量脚本是同内容的 db/migrate-hot.sql，线上只跑那个。
CREATE TABLE hot_snapshots (
  date       TEXT PRIMARY KEY,
  from_day   TEXT NOT NULL,
  to_day     TEXT NOT NULL,
  entries    TEXT NOT NULL,
  seeded     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- IP 限流计数（2026-11-04）。增量脚本是 db/migrate-p0.sql，线上只跑那个。
-- 原先每次打点都 SELECT COUNT(*) 扫 hot_hits（每天 400 次那份），并用 KV 计分钟数（每分钟 30 次那份）。
-- 现在两个计数并在同一行的两个列上：一次 upsert + RETURNING 就能同时拿到分钟数与日计数，
-- 打点上再没有任何 COUNT 扫描与 KV 往返。min_key 存到分钟的字符串，换分钟就把它当新行重算。
DROP TABLE IF EXISTS hot_ip_days;
CREATE TABLE hot_ip_days (
  day     TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  n       INTEGER NOT NULL DEFAULT 0,   -- 当天总次数
  min_key TEXT NOT NULL,                -- 最近一次打点所在的分钟（ISO 到分钟）
  min_n   INTEGER NOT NULL DEFAULT 0,   -- 那一分钟内的次数
  PRIMARY KEY (day, ip_hash)
);
CREATE INDEX idx_hot_ip_days_day ON hot_ip_days(day);

-- 同人同曲 60 秒节流（2026-11-04）。原先存在 KV 的 hot:gap:* 键里。
DROP TABLE IF EXISTS hot_gaps;
CREATE TABLE hot_gaps (
  key     TEXT PRIMARY KEY,
  minute  TEXT NOT NULL,
  expires TEXT NOT NULL
);
CREATE INDEX idx_hot_gaps_exp ON hot_gaps(expires);

-- 鉴权限流计数（2026-11-04，安全审查 T4）。增量脚本是 db/migrate-auth.sql，线上只跑那个。
-- 三个鉴权端点（登录 / 注册 / 改密）原先零限流，而每次请求都要跑一遍 PBKDF2 十万轮。
-- 每张表 key 唯一，一行 = 一个键的当前窗口状态；计数靠 upsert 换窗 + RETURNING 回读，
-- 一次往返，不做 COUNT 扫描。键里不带端点，所以三个端点共用同一份配额。
-- 闸门口径（login.ts 文件头有完整取舍）：每 IP 每分钟 10 / 每小时 200 / 每片每小时 1000，
-- 另加登录专用的邮箱维度（邮箱+IP 每小时 20、每天 200；邮箱不分 IP 每小时 20）。
-- 超限一律 429 + Retry-After，前端按 ?e= 的码表给中文提示。
DROP TABLE IF EXISTS auth_ip_minutes;
CREATE TABLE auth_ip_minutes (
  key    TEXT PRIMARY KEY,             -- IP
  minute TEXT NOT NULL,                -- 窗口所在的分钟（ISO 到分钟）
  n      INTEGER NOT NULL DEFAULT 1
);

DROP TABLE IF EXISTS auth_ip_hours;
CREATE TABLE auth_ip_hours (
  key  TEXT PRIMARY KEY,               -- IP，或并表基址（形如 8323072*）
  hour TEXT NOT NULL,                  -- 窗口所在的小时（ISO 到小时）
  n    INTEGER NOT NULL DEFAULT 1
);

DROP TABLE IF EXISTS auth_email_ip_hours;
CREATE TABLE auth_email_ip_hours (
  key  TEXT PRIMARY KEY,               -- 邮箱|IP
  hour TEXT NOT NULL,
  n    INTEGER NOT NULL DEFAULT 1
);

DROP TABLE IF EXISTS auth_email_ip_days;
CREATE TABLE auth_email_ip_days (
  key TEXT PRIMARY KEY,                -- IP|邮箱
  day TEXT NOT NULL,                   -- 北京时间日历日 YYYY-MM-DD
  n   INTEGER NOT NULL DEFAULT 1
);

DROP TABLE IF EXISTS auth_email_hours;
CREATE TABLE auth_email_hours (
  key  TEXT PRIMARY KEY,               -- 邮箱
  hour TEXT NOT NULL,
  n    INTEGER NOT NULL DEFAULT 1
);
