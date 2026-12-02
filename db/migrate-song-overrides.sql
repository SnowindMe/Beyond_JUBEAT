-- 曲目覆盖层（2026-12-03）
-- 只建新表 + 重建视图，不 DROP 数据表：这份是给线上 D1 用的增量迁移。
-- 用法：npx wrangler d1 execute beyond-jubeat --remote --file=db/migrate-song-overrides.sql
-- （db/schema.sql 是本地建库用的全量 DDL，里面有 DROP TABLE songs，别对线上跑）
--
-- 背景：曲目内容改由构建期静态快照 public/data/songs.json 提供，后台保存只写 songs 表，
-- 请求期没有任何代码读它，于是「改完刷新页面没变、必须重新构建才生效」。本表把改动
-- 单独存起来，读取端统一走 songs_eff 视图，改完即时生效、不用等构建。

CREATE TABLE IF NOT EXISTS song_overrides (
  -- 故意**不加** REFERENCES songs(song_id)：seed.sql 里有 'DELETE FROM songs;'，
  -- 带外键时要么 CASCADE（重灌一次就把真人编辑清空），要么让 DELETE 违反约束。
  -- 代价是可能留下指向已删曲目的孤儿覆盖行；视图是 LEFT JOIN，不影响任何页面。
  song_id    TEXT PRIMARY KEY,
  patch      TEXT NOT NULL,             -- JSON 对象，键 = songs 列名，值 = 覆盖后的新值
  updated_at TEXT NOT NULL,             -- ISO 时间
  updated_by TEXT                       -- 谁改的（显示名，排查用）
);

-- 覆盖后的曲目视图：patch 里有哪一列就换哪一列，没有的列一律透出基表原值。
-- json_valid 包一层：patch 万一被写脏（手改库、半截 JSON），视图退回原值而不是整表报错。
DROP VIEW IF EXISTS songs_eff;
CREATE VIEW songs_eff AS
SELECT
  s.song_id, s.id_kind, s.gen_name, s.server_jp, s.server_cn, s.category, s.alt,
  s.notecounts, s.holds, s.added_at_jp, s.added_at_cn, s.limited_until,
  -- 【区分「键不存在」与「键的值是 null」】patch 只存被改过的列，「这个键没写」必须
  -- 回落到基表值，而「键写了 null」要真的透出 NULL。COALESCE 分不出这两件事，一用
  -- 就会同时错两处：只改一列时其余列被清空、有意清空的列被兜回原值。
  -- 判据统一用 json_type：它返回 NULL 表示键不存在，返回 'null' 表示键存在且值为 null。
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
       ELSE CAST(json_extract(o.patch, '$.has_hold') AS INTEGER) END AS has_hold
FROM songs s
LEFT JOIN song_overrides o ON o.song_id = s.song_id AND json_valid(o.patch);
