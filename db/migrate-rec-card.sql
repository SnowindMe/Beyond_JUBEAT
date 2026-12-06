-- 【2026-12-06 主人「歌曲详情页左边可以做个收录日期卡」】两服的移除日与获取方式，四列。
--
-- 只给线上 D1 用：本地库与 db/seed.sql 由 scripts/db/build-db.cjs 全量重建，不用跑这份。
-- 顺序：加列即可，没有搬数据——四列全是新事实，旧行一律 NULL（= 未移除 / 未知获取方式），
-- 卡片上按「--」占位显示，等后台逐条补。
--
-- 跑：npx wrangler d1 execute beyond-jubeat --remote --file=db/migrate-rec-card.sql
-- 视图 songs_eff 要跟着重建：db/schema.sql 里那版已经含四列，但线上的视图是旧版，
-- 不重建的话后台改了也读不出来（这正是「改了没生效」的经典静默失败）。
ALTER TABLE songs ADD COLUMN removed_at_jp TEXT;
ALTER TABLE songs ADD COLUMN removed_at_cn TEXT;
ALTER TABLE songs ADD COLUMN obtain_jp TEXT CHECK (obtain_jp IN ('直接游玩','解禁','活动','付费兑换'));
ALTER TABLE songs ADD COLUMN obtain_cn TEXT CHECK (obtain_cn IN ('直接游玩','解禁','活动','付费兑换'));

DROP VIEW IF EXISTS songs_eff;
CREATE VIEW songs_eff AS
SELECT
  s.song_id, s.id_kind, s.gen_name, s.server_jp, s.server_cn, s.category, s.alt,
  s.notecounts, s.holds, s.added_at_jp, s.added_at_cn, s.limited_until,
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
  CASE WHEN json_type(o.patch, '$.has_hold') IS NULL THEN s.has_hold
       WHEN json_type(o.patch, '$.has_hold') = 'null' THEN NULL
       ELSE CAST(json_extract(o.patch, '$.has_hold') AS INTEGER) END AS has_hold,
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
