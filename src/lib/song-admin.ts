// 曲目编辑的纯逻辑：校验表单、比对旧值、拼 recent_changes 文案、拼列表查询。
//
// 为什么单独拎出来：这套规则要在两个地方同时生效——
//   * 运行时：src/pages/api/admin/song-update.ts（真正的写入口，唯一防线）
//   * 校验：scripts/ci/check-song-edits.cjs（build/check 时把规则和越权分支跑一遍）
// 本文件不 import 任何运行时模块（astro / cloudflare:workers），也不碰 D1 连接，
// 只做纯函数，才能被 Node 直接 import 来断言。
import type { Role } from './auth';

/** 编辑面板能改的字段，与 songs 表可编辑列一一对应（id 是主键，只读） */
export type SongEditFields = {
  id: string;
  title: string;
  artist: string | null;
  bpm: string | null;
  bsc: number | null;
  adv: number | null;
  ext: number | null;
  unlock: string | null;
  cover: string | null;
  /**
   * 长押谱三态（与 alt 无关，alt 只表示 [ 2 ] 谱面）：
   * 1 = 至少一个难度有长押；0 = 三难度都没有；null = 未知。
   * 表单里是「是 / 否 / 未知」三选一，空值必须落成 NULL——
   * 未知与 0 不是一回事（db/schema.sql:30：不要用 0 冒充未知）。
   */
  hasHold: number | null;
  /**
   * 【2026-12-06 收录日期卡】两服的移除日与获取方式。
   * 日期是 'YYYY-MM-DD' 或 NULL；获取方式是 OBTAIN_WAYS 里的词或 NULL。
   * 空串一律落成 NULL——表单清空就是「没有这项」，不该存进去一个空字符串。
   */
  removedJp: string | null;
  removedCn: string | null;
  obtainJp: string | null;
  obtainCn: string | null;
};

/**
 * 长度上限。取值不是拍脑袋：先量了现有 1248 行的最长值
 * （曲名 54 / 艺人 85 / BPM 165 / 解禁注 35 / 曲绘 16），
 * 一律留出余量但不设成无限——上限只是防手滑粘贴整段文本，不该挡住任何真实数据。
 */
export const LIMITS = {
  title: 80,
  artist: 120,
  bpm: 200,
  unlock: 120,
  cover: 80,
} as const;

/** 定数上限（jubeat 定数刻度 0–11） */
export const DIFF_MAX = 11;

/**
 * 获取方式枚举（唯一定义在 src/lib/obtain.ts）。本文件要被 Node 直接 import 跑 CI，
 * 而 song-data.ts 会拖进 JSON 导入，所以枚举单独成一个纯模块、两边共用。
 */
import { OBTAIN_WAYS } from './obtain.ts';
export { OBTAIN_WAYS };

export const FIELD_LABELS: Record<Exclude<keyof SongEditFields, 'id'>, string> = {
  title: '曲名',
  artist: '艺人',
  bpm: 'BPM',
  bsc: 'BSC 定数',
  adv: 'ADV 定数',
  ext: 'EXT 定数',
  unlock: '解禁注',
  cover: '曲绘文件名',
  hasHold: '长押谱',
  removedJp: '日服移除日',
  removedCn: '国服移除日',
  obtainJp: '日服获取方式',
  obtainCn: '国服获取方式',
};

// ---------- 校验 ----------

/** 定数：空 = NULL；否则必须是 0–11 之间、最多一位小数的数字 */
export function parseDiff(raw: string): { ok: true; value: number | null } | { ok: false } {
  if (raw === '') return { ok: true, value: null };
  // 只认「1~2 位整数 + 最多一位小数」：0.55 / 10.55 这类两位小数直接拒
  if (!/^\d{1,2}(\.\d)?$/.test(raw)) return { ok: false };
  const n = Number(raw);
  if (!(n >= 0 && n <= DIFF_MAX)) return { ok: false };
  return { ok: true, value: n };
}

/**
 * 曲绘文件名：只要「文件名」，不要路径。
 * 站点曲绘按文件名拼 /assets/images/jackets/<cover>，允许 ../ 或斜杠就能跳出目录，
 * 所以这里硬性拒绝路径分隔符与 ..，扩展名限定成站点实际发行的图片格式。
 */
const COVER_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:webp|gif|png|jpe?g)$/i;
export function parseCover(raw: string): { ok: true; value: string | null } | { ok: false } {
  if (raw === '') return { ok: true, value: null };
  if (raw.length > LIMITS.cover) return { ok: false };
  if (raw.includes('..') || raw.includes('/') || raw.includes('\\')) return { ok: false };
  if (!COVER_RE.test(raw)) return { ok: false };
  return { ok: true, value: raw };
}

/** songId 形状：官方数字 id 或占位 BTA-xxxx，只用来挡明显不是 id 的输入 */
export function isSongIdShape(raw: string): boolean {
  return /^[A-Za-z0-9_-]{1,40}$/.test(raw);
}

type FormLike = { get(name: string): unknown };

/** 单行文本字段：去首尾空白、禁换行（换行会把 recent_changes 的差异排版撑坏） */
function readText(form: FormLike, key: string): { ok: true; value: string } | { ok: false } {
  const v = String(form.get(key) ?? '').trim();
  if (/[\r\n\t]/.test(v)) return { ok: false };
  return { ok: true, value: v };
}

/**
 * 长押谱三态：只认 '1' / '0' / ''（空 = 未知 → NULL）。
 * 用 values 而不是 Boolean/String，是因为 '0' 是假值但它是**确定没有长押**。
 */
export function parseHasHold(
  raw: string
): { ok: true; value: number | null } | { ok: false } {
  if (raw === '') return { ok: true, value: null };
  if (raw === '1') return { ok: true, value: 1 };
  if (raw === '0') return { ok: true, value: 0 };
  return { ok: false };
}

/**
 * 日期：空 = NULL；否则必须是真实的 YYYY-MM-DD。
 *
 * 为什么要在这里挡 MAU：库里 added_at_* 一直按这个格式存，前端拿它直接印、按字符串排序，
 * 混进 "2026/12/6" 或 "2026-13-45" 就是在最下游炸。所以除了形状正则，还把值回解一遍
 * 确认月日成立（2026-02-30 会被 Date 规范成 3 月，因此要逐段回比）。
 */
export function parseDate(raw: string): { ok: true; value: string | null } | { ok: false } {
  if (raw === '') return { ok: true, value: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { ok: false };
  const d = new Date(raw + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return { ok: false };
  // 回比：2026-02-30 → Date 会滚到 03-02，ISO 前缀就对不上
  if (d.toISOString().slice(0, 10) !== raw) return { ok: false };
  return { ok: true, value: raw };
}

/** 获取方式：空 = NULL；否则必须是枚举里的词（列表见 src/lib/obtain.ts） */
export function parseObtain(raw: string): { ok: true; value: string | null } | { ok: false } {
  if (raw === '') return { ok: true, value: null };
  if (!(OBTAIN_WAYS as readonly string[]).includes(raw)) return { ok: false };
  return { ok: true, value: raw };
}

export type ParseFormResult =
  | { ok: true; value: SongEditFields }
  | { ok: false; code: string };

export function parseSongForm(form: FormLike): ParseFormResult {
  const id = String(form.get('song_id') ?? '').trim();
  if (!isSongIdShape(id)) return { ok: false, code: 'bad-song-id' };

  const title = readText(form, 'title');
  if (!title.ok) return { ok: false, code: 'bad-title' };
  if (!title.value || title.value.length > LIMITS.title) {
    return { ok: false, code: 'bad-title' };
  }

  const artist = readText(form, 'artist');
  if (!artist.ok || artist.value.length > LIMITS.artist) return { ok: false, code: 'bad-artist' };

  const bpm = readText(form, 'bpm');
  if (!bpm.ok || bpm.value.length > LIMITS.bpm) return { ok: false, code: 'bad-bpm' };

  const diffs: Record<'bsc' | 'adv' | 'ext', number | null> = { bsc: null, adv: null, ext: null };
  for (const key of ['bsc', 'adv', 'ext'] as const) {
    const raw = String(form.get(key) ?? '').trim();
    const parsed = parseDiff(raw);
    // 三种错误合并成一个码：页面上这三个输入框的提示是同一句话
    if (!parsed.ok) return { ok: false, code: 'bad-diff' };
    diffs[key] = parsed.value;
  }

  const unlock = readText(form, 'unlock');
  if (!unlock.ok || unlock.value.length > LIMITS.unlock) return { ok: false, code: 'bad-unlock' };

  const cover = parseCover(String(form.get('cover') ?? '').trim());
  if (!cover.ok) return { ok: false, code: 'bad-cover' };

  const hasHold = parseHasHold(String(form.get('has_hold') ?? '').trim());
  if (!hasHold.ok) return { ok: false, code: 'bad-hold' };

  // 【2026-12-06 收录日期卡】两服各自的移除日与获取方式。
  // 逐服分别校验、共用错误码：页面上一格只提示一句，四个格子不必各配一套话术。
  const dates: Record<'removedJp' | 'removedCn', string | null> = { removedJp: null, removedCn: null };
  for (const [field, key] of [['removedJp', 'removed_jp'], ['removedCn', 'removed_cn']] as const) {
    const parsed = parseDate(String(form.get(key) ?? '').trim());
    if (!parsed.ok) return { ok: false, code: 'bad-date' };
    dates[field] = parsed.value;
  }
  const obtains: Record<'obtainJp' | 'obtainCn', string | null> = { obtainJp: null, obtainCn: null };
  for (const [field, key] of [['obtainJp', 'obtain_jp'], ['obtainCn', 'obtain_cn']] as const) {
    const parsed = parseObtain(String(form.get(key) ?? '').trim());
    if (!parsed.ok) return { ok: false, code: 'bad-obtain' };
    obtains[field] = parsed.value;
  }

  return {
    ok: true,
    value: {
      id,
      title: title.value,
      artist: artist.value || null,
      bpm: bpm.value || null,
      bsc: diffs.bsc,
      adv: diffs.adv,
      ext: diffs.ext,
      unlock: unlock.value || null,
      cover: cover.value,
      hasHold: hasHold.value,
      removedJp: dates.removedJp,
      removedCn: dates.removedCn,
      obtainJp: obtains.obtainJp,
      obtainCn: obtains.obtainCn,
    },
  };
}

// ---------- 差异 ----------

export type FieldDiff = {
  key: Exclude<keyof SongEditFields, 'id'>;
  label: string;
  before: string;
  after: string;
};

const textOf = (v: string | null) => (v == null || v === '' ? '—' : v);
const numOf = (v: number | null) => (v == null ? '—' : String(v));
/** 三态文案：未知与「否」写法不同，才会在最近更改里留下可读的差异 */
const hasHoldOf = (v: number | null) => (v === 1 ? '是' : v === 0 ? '否' : '未知');

/** 逐字段比对，只返回真正变了的项（空值 ↔ NULL 视为没变） */
export function diffSong(before: SongEditFields, after: SongEditFields): FieldDiff[] {
  const out: FieldDiff[] = [];
  const push = (key: keyof typeof FIELD_LABELS, b: string, a: string) => {
    if (b !== a) out.push({ key, label: FIELD_LABELS[key], before: b, after: a });
  };
  push('title', before.title, after.title);
  push('artist', textOf(before.artist), textOf(after.artist));
  push('bpm', textOf(before.bpm), textOf(after.bpm));
  // 定数按数值比：库里 10.6 与表单 10.6 是同一条，不因显示位数不同被当成改动
  push('bsc', numOf(before.bsc), numOf(after.bsc));
  push('adv', numOf(before.adv), numOf(after.adv));
  push('ext', numOf(before.ext), numOf(after.ext));
  push('unlock', textOf(before.unlock), textOf(after.unlock));
  push('cover', textOf(before.cover), textOf(after.cover));
  // 长押三态按「是 / 否 / 未知」比，相对 hard 比：null 与 0 必须算不同，
  // 否则「确认没有长押」改成「还不知道」时不会落库。
  push('hasHold', hasHoldOf(before.hasHold), hasHoldOf(after.hasHold));
  // 移除日与获取方式都按纯文本比（null 与空串在 textOf 里已经归一成「—」）。
  // 日期不需要特判：既已在校验阶段统一成 YYYY-MM-DD，同一日期只有一种写法。
  push('removedJp', textOf(before.removedJp), textOf(after.removedJp));
  push('removedCn', textOf(before.removedCn), textOf(after.removedCn));
  push('obtainJp', textOf(before.obtainJp), textOf(after.obtainJp));
  push('obtainCn', textOf(before.obtainCn), textOf(after.obtainCn));
  return out;
}

// ---------- recent_changes ----------

/**
 * recent_changes 的一行，字段口径严格照 db/schema.sql：
 *   change_id(auto) / changed_at / user / target_label / target_href / summary / before_text / after_text
 * 这里不带 change_id（自增列由 SQLite 生成）。
 */
export type RecentChangeRow = {
  changed_at: string;
  user: string;
  target_label: string;
  target_href: string;
  summary: string;
  before_text: string;
  after_text: string;
};

const cap = (s: string, n = 1000) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** 没有实际改动就不写记录——返回 null，调用方据此跳过 INSERT */
export function buildRecentChangeRow(
  editor: { name: string },
  diffs: FieldDiff[],
  song: { id: string; title: string },
  nowIso: string
): RecentChangeRow | null {
  if (!diffs.length) return null;
  return {
    changed_at: nowIso,
    user: editor.name,
    target_label: `曲目：${song.title}`,
    target_href: `/songs/${song.id}/`,
    summary: cap(`修改 ${diffs.length} 项：${diffs.map((d) => d.label).join('、')}`),
    before_text: cap(diffs.map((d) => `${d.label}：${d.before}`).join('\n')),
    after_text: cap(diffs.map((d) => `${d.label}：${d.after}`).join('\n')),
  };
}

// ---------- 权限 ----------

export type EditGuard = 'ok' | 'unauthorized' | 'forbidden';

/**
 * 高权限动作的服务端复核：只有维护者与站长能改曲目。
 * 页面里藏按钮只是别让人误点，真正的防线是这里 + 接口里的 401/403。
 */
export function songEditGuard(user: { role: Role } | null): EditGuard {
  if (!user) return 'unauthorized';
  return user.role === 'maintainer' || user.role === 'owner' ? 'ok' : 'forbidden';
}

export const GUARD_STATUS: Record<Exclude<EditGuard, 'ok'>, number> = {
  unauthorized: 401,
  forbidden: 403,
};

/**
 * 这个请求是不是「机器在调」（curl / fetch / 脚本），而不是人点浏览器表单。
 *
 * 为什么需要区分：同一件事对这两种调用者该给不同答案。
 *   人   -> 303 跳登录页，登录后原路回来（浏览器里一屏纯文本 401 等于把人困住）
 *   机器 -> 401/403 + JSON，越权证据要能被脚本稳定断言
 *
 * 判定不看 Referer、不看 UA——都太不可靠。只看两个请求头：
 *   * accept 含 application/json         —— fetch/axios 默认带，浏览器表单 POST 不带
 *   * x-requested-with 含 xmlhttprequest —— 传统 AJAX 标记；也是 curl 显式声明「我在验接口」的最短写法
 *
 * 注意一个反直觉点：curl 默认 Accept 是通配（不含 application/json），
 * 只看 accept 的话裸 curl 会走 303、拿不到 401/403，验收证据就丢了。
 * 所以验收命令要显式带 -H 'accept: application/json' 或 -H 'X-Requested-With: XMLHttpRequest'，
 * 这两种写法都认。
 */
export function isMachineRequest(headers: { get(name: string): string | null }): boolean {
  const accept = (headers.get('accept') ?? '').toLowerCase();
  if (accept.includes('application/json')) return true;
  const xrw = (headers.get('x-requested-with') ?? '').toLowerCase();
  return xrw.includes('xmlhttprequest');
}

// ---------- 列表查询（/admin/songs/） ----------

/** songs 表的全列（与 src/lib/db.ts 的 SELECT 保持一致，两处都只读不写） */
export const SONG_COLUMNS = `song_id, id_kind, title, artist, bpm, gen_name, server_jp, server_cn, category,
              bsc, adv, ext, alt, cover, added_at_jp, added_at_cn, unlock_note`;

export type SongListInput = {
  q: string;
  gen: string;
  srv: 'all' | 'jp' | 'cn';
  page: number;
  perPage: number;
};

/** LIKE 的通配符要转义，否则搜索框里一个 % 就等于「全部」 */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

export function buildSongWhere(input: Pick<SongListInput, 'q' | 'gen' | 'srv'>): {
  where: string;
  params: (string | number)[];
} {
  const parts: string[] = [];
  const params: (string | number)[] = [];

  const q = input.q.trim();
  if (q) {
    const like = `%${escapeLike(q)}%`;
    parts.push("(title LIKE ? ESCAPE '\\' OR song_id LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  if (input.gen) {
    parts.push('gen_name = ?');
    params.push(input.gen);
  }
  if (input.srv === 'jp') parts.push('server_jp = 1');
  else if (input.srv === 'cn') parts.push('server_cn = 1');

  return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', params };
}

/** 列表页的两条 SQL：COUNT 与分页数据用同一段 WHERE，避免两处条件写歪 */
export function buildSongListQuery(input: SongListInput): {
  countSql: string;
  listSql: string;
  params: (string | number)[];
  limit: number;
  offset: number;
} {
  const { where, params } = buildSongWhere(input);
  const perPage = Math.max(1, Math.min(200, Math.floor(input.perPage)));
  const page = Math.max(1, Math.floor(input.page));
  return {
    countSql: `SELECT COUNT(*) AS n FROM songs_eff ${where}`,
    listSql: `SELECT ${SONG_COLUMNS} FROM songs_eff ${where} ORDER BY gen_name, ext DESC, title LIMIT ? OFFSET ?`,
    params,
    limit: perPage,
    offset: (page - 1) * perPage,
  };
}

/** 编辑页读单行：直接读原始列（不经 lib/db.ts 的 60s 缓存，改完马上回看要是新值） */
export const SQL_EDIT_ROW = `SELECT song_id, title, artist, bpm, gen_name, server_jp, server_cn, category,
            bsc, adv, ext, alt, has_hold, cover, added_at_jp, added_at_cn, unlock_note, id_kind,
            removed_at_jp, removed_at_cn, obtain_jp, obtain_cn
       FROM songs_eff WHERE song_id = ?`;

/**
 * 【保留说明】写 songs 基表的老语句，2026-12-03 起不再被调用。
 *
 * 后台保存改走 song_overrides 覆盖层（页面读的是静态快照，直接改 songs 只会改到
 * 一个没人读的地方）。留着它是为了「哪天要回写基表」时有个现成的、字段集已经
 * 对齐 parseSongForm 的语句；一旦确认不回写就删。
 */
export const SQL_UPDATE = `UPDATE songs
   SET title = ?, artist = ?, bpm = ?, bsc = ?, adv = ?, ext = ?, unlock_note = ?, cover = ?,
       has_hold = ?, removed_at_jp = ?, removed_at_cn = ?, obtain_jp = ?, obtain_cn = ?
 WHERE song_id = ?`;


// ---------- 覆盖层 patch ----------

/** 可覆盖的列名（= songs 表列名，也是 song_overrides.patch 的键） */
export const PATCH_COLS = [
  'title', 'artist', 'bpm', 'bsc', 'adv', 'ext', 'unlock_note', 'cover', 'has_hold',
  // 【2026-12-06 收录日期卡】四列都必须可覆盖：上游数据里根本没有「移除日」与「获取方式」，
  // 这两个事实只能靠人在后台补，不走数据管线。
  'removed_at_jp', 'removed_at_cn', 'obtain_jp', 'obtain_cn',
] as const;
export type PatchCol = (typeof PATCH_COLS)[number];
export type SongPatch = Partial<Record<PatchCol, string | number | null>>;

/** 基表行（覆盖前）：只取可覆盖的列 */
export type BaseRow = {
  song_id: string;
  title: string;
  artist: string | null;
  bpm: string | null;
  bsc: number | null;
  adv: number | null;
  ext: number | null;
  unlock_note: string | null;
  cover: string | null;
  has_hold: number | null;
  removed_at_jp: string | null;
  removed_at_cn: string | null;
  obtain_jp: string | null;
  obtain_cn: string | null;
};

/**
 * 由「基表原值 + 提交后的值」算出覆盖 patch。
 *
 * **只收与基表不同的列**，不是把所有字段一股脑塞进去——这一点是覆盖语义的关键：
 * 把某一列改回原样时，patch 里就不该再有这个键，读取端才会重新透出基表值。
 * 否则那条覆盖会把值钉死在「改回来的这一版」上，将来数据重灌也带不动它。
 *
 * 返回值里没有任何键 = 这一行不需要覆盖（调用方据此 DELETE 掉整行）。
 *
 * 空串与 NULL 视为同一件事：表单清空就是 NULL，把空串写进覆盖会让页面显示空
 * 而不是回退到基表值。
 */
export function buildPatch(base: BaseRow, next: SongEditFields): SongPatch {
  const out: SongPatch = {};
  const put = (col: PatchCol, b: string | number | null, a: string | number | null) => {
    const bv = b === '' ? null : b;
    const av = a === '' ? null : a;
    if (bv !== av) out[col] = av;
  };
  put('title', base.title, next.title);
  put('artist', base.artist, next.artist);
  put('bpm', base.bpm, next.bpm);
  put('bsc', base.bsc, next.bsc);
  put('adv', base.adv, next.adv);
  put('ext', base.ext, next.ext);
  put('unlock_note', base.unlock_note, next.unlock);
  put('cover', base.cover, next.cover);
  put('has_hold', base.has_hold, next.hasHold);
  put('removed_at_jp', base.removed_at_jp, next.removedJp);
  put('removed_at_cn', base.removed_at_cn, next.removedCn);
  put('obtain_jp', base.obtain_jp, next.obtainJp);
  put('obtain_cn', base.obtain_cn, next.obtainCn);
  return out;
}

/** 覆盖前读基表原值：只取可覆盖列，用来算 patch（也用来拼 before 文案） */
export const SQL_BASE_ROW = `SELECT song_id, title, artist, bpm, bsc, adv, ext, unlock_note, cover, has_hold
              , removed_at_jp, removed_at_cn, obtain_jp, obtain_cn
       FROM songs WHERE song_id = ?`;

export const SQL_OVERRIDE_UPSERT = `INSERT INTO song_overrides (song_id, patch, updated_at, updated_by)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(song_id) DO UPDATE SET patch = excluded.patch,
    updated_at = excluded.updated_at, updated_by = excluded.updated_by`;

export const SQL_OVERRIDE_DELETE = 'DELETE FROM song_overrides WHERE song_id = ?';

export const SQL_RECENT_INSERT = `INSERT INTO recent_changes
   (changed_at, user, target_label, target_href, summary, before_text, after_text)
 VALUES (?, ?, ?, ?, ?, ?, ?)`;

/**
 * 直接写一条最近更改（不经过字段 diff）。
 *
 * 【为什么单开一个而不是复用 buildRecentChangeRow】那个函数是给「曲目字段编辑」用的：
 * summary 固定拼成「修改 N 项：<字段名>…」。而别名 / 标签的增删没有字段名，
 * 一次只有一个动作 + 一个词，硬套会拼出「修改 1 项：」这种空话。
 *
 * 【2026-11-20 主人「添加/删除别名或标签之后都要在最近更改里加一条记录」】
 * 调用方必须只在**真改了库**之后调（DELETE/INSERT 的 meta.changes > 0），
 * 点了个叉但那是别人加的、删不动，也记一条就是假账。
 *
 * 留痕是附属品：写失败吞掉，不能让已经成功的正文操作变成报错。
 */
export async function logRecentChange(
  db: D1Database,
  song: { id: string; title: string },
  actor: string,
  entry: { summary: string; before?: string | null; after?: string | null },
  nowIso: string
): Promise<void> {
  try {
    await db
      .prepare(SQL_RECENT_INSERT)
      .bind(
        nowIso,
        actor,
        `曲目：${song.title}`,
        `/songs/${song.id}/`,
        cap(entry.summary),
        entry.before ? cap(entry.before) : null,
        entry.after ? cap(entry.after) : null
      )
      .run();
  } catch {
    /* 留痕失败不影响主流程 */
  }
}

// ---------- 错误码 ----------

/** 编辑相关的错误码 → 人话（与 auth-messages.ts 同一套风格：接口只回 code） */
export const SONG_EDIT_ERRORS: Record<string, string> = {
  'bad-song-id': '曲目 id 看起来不对。',
  'bad-title': `曲名必填，且不超过 ${LIMITS.title} 个字。`,
  'bad-artist': `艺人名不超过 ${LIMITS.artist} 个字。`,
  'bad-bpm': `BPM 不超过 ${LIMITS.bpm} 个字符。`,
  'bad-diff': `定数要填 0–${DIFF_MAX} 之间的数字，最多一位小数；不确定就留空。`,
  'bad-unlock': `解禁注不超过 ${LIMITS.unlock} 个字。`,
  'bad-cover': '曲绘文件名只能是文件名（不含路径），扩展名 .webp/.gif/.png/.jpg。',
  'bad-hold': '长押谱只能是「是 / 否 / 未知」三选一，重新选一次。',
  'bad-form': '提交的数据有问题，请重试。',
  'not-found': '没有找到这个 songId。',
  'no-permission': '当前身份没有编辑曲目的权限。',
};

export function songEditError(code: string | null | undefined): string | null {
  if (!code) return null;
  return SONG_EDIT_ERRORS[code] ?? '出了点问题，请重试。';
}
