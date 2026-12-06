// 曲目覆盖层的读写规则：字段形状、校验、以及「把覆盖套到快照上」。
//
// 命名口径（重要，别混）：
//   库里 / 表单里用**表列名**：title / artist / bpm / bsc / adv / ext / cover / unlock_note / has_hold
//   静态快照（src/data/songs.json）用的是压缩字段名：t / a / bpm / lv.{bsc,adv,ext} / cover / unlock / hasHold
//   patch 一律以**表列名**为键（与 songs_eff 视图对应），只在套用那一步翻成快照字段。
//
// 【为什么需要覆盖层】曲目内容来自构建期静态快照，请求期不读 songs 表。
// 所以「后台改完刷新看得到」这条，必须靠本模块把改动叠在快照上——
// 只改库不改这里，页面就只会在下次构建后变，就是这个站曾经的老毛病。
import type { Song } from './song-data.ts';

/** 覆盖行的最小形状（D1 查询结果） */
export type OverrideRow = { song_id: string; patch: string };

/** 可覆盖的列。键名 = songs 表列名，值 = 该列的类型（NULL 表示可以显式清空） */
export type SongPatch = Partial<{
  title: string;
  artist: string | null;
  bpm: string | null;
  bsc: number | null;
  adv: number | null;
  ext: number | null;
  cover: string | null;
  unlock_note: string | null;
  has_hold: number | null;
  /** 【2026-12-06 收录日期卡】两服的移除日与获取方式 */
  removed_at_jp: string | null;
  removed_at_cn: string | null;
  obtain_jp: string | null;
  obtain_cn: string | null;
}>;

const TEXT_COLS = [
  'title', 'artist', 'bpm', 'cover', 'unlock_note',
  // 收录日期卡的四列：一律当文本走同一套「字符串或 null」校验。
  // 日期/枚举的**形状**由后台表单守卫（song-admin.ts 的 parseDate / parseObtain），
  // 这里只防「存进来一个数字/对象」这种把页面渲染炸掉的情况。
  'removed_at_jp', 'removed_at_cn', 'obtain_jp', 'obtain_cn',
] as const;
const NUM_COLS = ['bsc', 'adv', 'ext'] as const;

/** 可覆盖列白名单，给校验与测试共用 */
export const PATCH_COLS = [...TEXT_COLS, ...NUM_COLS, 'has_hold'] as const;

/**
 * 把库里的 patch 字符串解析成规整对象。
 * 坏 JSON 或类型不对的键直接丢掉：库里被手改脏时宁可少覆盖一列，
 * 也不要让整个曲目列表因为一行脏数据炸掉。
 */
export function parsePatch(raw: string | null | undefined): SongPatch {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const src = data as Record<string, unknown>;
  const out: SongPatch = {};
  for (const key of TEXT_COLS) {
    if (!(key in src)) continue;
    const v = src[key];
    if (typeof v === 'string') out[key] = v;
    else if (v === null) out[key] = null;
  }
  for (const key of NUM_COLS) {
    if (!(key in src)) continue;
    const v = src[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (v === null) out[key] = null;
  }
  // 长押三态：只认 1 / 0 / null（未知与「否」不是一回事，db/schema.sql:30）
  if ('has_hold' in src) {
    const v = src['has_hold'];
    if (v === 1) out.has_hold = 1;
    else if (v === 0) out.has_hold = 0;
    else if (v === null) out.has_hold = null;
  }
  return out;
}

/**
 * 把一条 patch 套到一首歌上，返回新对象（不改快照里的原对象，撤销覆盖才干净）。
 * 定数三项落在 lv 里，需要连 lv 一起换新对象，否则会改到快照原对象。
 */
export function applyPatch(song: Song, patch: SongPatch): Song {
  const keys = Object.keys(patch) as (keyof SongPatch)[];
  if (!keys.length) return song;
  const next = { ...song };
  let lvTouched = false;
  for (const key of keys) {
    switch (key) {
      case 'title':
        // 曲名换了，读音索引（sk）就对应旧曲名：留着会在旧读音上误命中。
        // 丢掉它，前端退回按字面匹配，比留着过期的强。
        next.t = patch.title as string;
        delete next.sk;
        break;
      case 'artist':
        next.a = patch.artist as string | null;
        break;
      case 'bpm':
        next.bpm = patch.bpm as string | null;
        break;
      case 'cover':
        next.cover = patch.cover as string | null;
        break;
      case 'unlock_note':
        next.unlock = patch.unlock_note as string | null;
        break;
      case 'has_hold':
        next.hasHold = patch.has_hold as 0 | 1 | null;
        break;
      case 'removed_at_jp':
        next.rJp = patch.removed_at_jp as string | null;
        break;
      case 'removed_at_cn':
        next.rCn = patch.removed_at_cn as string | null;
        break;
      case 'obtain_jp':
        next.oJp = patch.obtain_jp as string | null;
        break;
      case 'obtain_cn':
        next.oCn = patch.obtain_cn as string | null;
        break;
      case 'bsc':
      case 'adv':
      case 'ext':
        if (!lvTouched) {
          next.lv = { ...song.lv };
          lvTouched = true;
        }
        next.lv[key] = patch[key] as number | null;
        break;
    }
  }
  return next;
}

/** 批量套用。rows 是 SELECT song_id, patch FROM song_overrides 的结果 */
export function applyPatches(list: Song[], rows: OverrideRow[]): Song[] {
  if (!rows.length || !list.length) return list;
  const patches = new Map<string, SongPatch>();
  for (const row of rows) {
    const patch = parsePatch(row.patch);
    if (Object.keys(patch).length) patches.set(row.song_id, patch);
  }
  if (!patches.size) return list;
  return list.map((song) => {
    const patch = patches.get(song.id);
    return patch ? applyPatch(song, patch) : song;
  });
}

/**
 * 取全部覆盖行。覆盖行数等于被改过的曲目数（通常几十行），一次全表读可忽略。
 * 表还没建（老库 / 迁移未跑）时退回空覆盖：页面照旧显示基线，不能因为覆盖层 500。
 */
export async function loadPatches(db: D1Database | undefined): Promise<OverrideRow[]> {
  if (!db) return [];
  try {
    const { results } = await db
      .prepare('SELECT song_id, patch FROM song_overrides')
      .all<OverrideRow>();
    return results ?? [];
  } catch (e) {
    console.error('song_overrides load failed', e);
    return [];
  }
}
