// 曲目的「视图」口径：哪些行落在哪个服务器视图、算哪个分区。
// /songs/ 与 /songs/gen/[gen]/ 必须用同一套判断，否则同一个世代在两个页面上的
// 曲数与分区分组会对不上（用户一眼就能看出来）。所以抽到这里，谁都不许各写一份。
import type { Song } from './db';
import type { GenMeta } from './gens';

export type Srv = GenMeta['s'];

// 分区顺序（2026-10-24 主人重新定的口径）：
//   日服：全部 / 授权（Licensed）/ 原创（Original）
//   国服：全部 / 独占（Exclusive）/ KONAMI / 原创（Original）/ 流行（Popular）
// 英文只作对照，页面一律显示中文。
// 「授权」原名「版权」——主人指出「版权」词义不对（曲目的授权状态，不是版权归属）。
// 国服「独占」精确对应源表「华立独占」；「KONAMI」= 机种移植曲 + 国服旧框已有曲 432 首
// （后者由 catOf 按世代现算）；国服自己的音乐魔方曲按源生分类（Big Daddy 国服行属原创）。
export const CATS: Record<Srv, string[]> = {
  jp: ['授权', '原创'],
  cn: ['独占', 'KONAMI', '原创', '流行'],
};

// 分区归属（2026-10-24 主人三次修正后的最终口径）：
//   1) 不用「两服都有」自动改判（主人：「国服的 big daddy 属于原创分区」——
//      一首先按它自己的分类归属，不能由「另一个服有没有」倒推）；
//   2) 但「国服旧框已有曲」要全部移入 KONAMI（主人：「国服【原创】分类的旧框曲
//      全部移到【KONAMI】分区」）。
//   现在 category 列只存源生分类，分区由这里现算（不入库）。
//
// 【怎么认出「旧框曲」】不新增数据字段，用世代区分：
//   旧框已有曲是「国服已上线的日服曲」，祖宗在哪一代就是哪一代的 gen_name
//   （jubeat…beyond the Ave.）；而国服音乐魔方自己的曲（原创/流行/独占/移植）
//   世代一律是「音乐魔方」。实测：国服 524 行里 gen!=='音乐魔方' 的正好 433 行
//   = 旧框曲 432 + Big Daddy 日服行 1（那一行在国服视图里已被去重掉）。
//   所以 cn 视图下 gen!=='音乐魔方' ⇒ 旧框曲，归 KONAMI。
//
//   注意别和 Big Daddy 的国服行搞混：它的 gen 是「音乐魔方」，是国服自己的行，
//   按刚才第 1 条留在「原创」。
// 「独占」是国服专属分区（华立独占），日服视图没有这一档，要还原成它的源生分类「授权」。
// 这条是给 990 段里由人工指定为「独占原创」的旧框曲留的：它们本是日服授权曲，
// 若原样写「独占」，日服视图的分区分块会把它们整块漏掉（CATS.jp 只有授权/原创）。
// 「独占」同时也是国服视图里要能压过「旧框曲一律归 KONAMI」的那个标签：
// 人工指定为独占的旧框曲，国服就该显示独占，不能被世代规则吞掉。
// 其余旧框曲（category 是授权或原创）照旧归 KONAMI，别放宽成「是国服四档就照用」——
// 那会让国服旧框的原创曲从 KONAMI 掉回原创分区，违反既定口径。
export const catOf = (s: Song, srv: Srv) => {
  if (srv !== 'cn') return s.cat === '独占' ? '授权' : s.cat;
  if (s.cat === '独占') return '独占';
  return s.gen !== '音乐魔方' ? 'KONAMI' : s.cat;
};

// 视图归属：行 = 一份谱面记录，各归各的世代。双服曲（如 Big Daddy）两服各有一行，
// 国服视图只收「音乐魔方」世代的行，日服视图只收日服世代的行，避免同一首的两行串视图。
// 国服视图：cn=1 的所有行（2026-10-24 改）。
//   原来只收 gen==='音乐魔方' 的行，那是「国服独有曲」的口径；
//   加上「国服旧框已有曲」（sheet1 打√的 432 首，世代是日服世代）之后，
//   这批曲子在国服音乐魔方里也能玩，必须进国服视图、归 KONAMI 分区。
//   代价：国服视图的 KONAMI 分区会按日服世代再分块（jubeat…beyond the Ave.），
//   这是数据事实（它们确实首登于那些世代），不是 bug。
export const inView = (s: Song, srv: Srv) =>
  srv === 'cn' ? s.cn : s.jp && s.gen !== '音乐魔方';

// 跨服同曲的匹配键（2026-10-24）：国服视图要判「这首是不是已经有国服自己的行了」，
// 而两服 song_id 是两套体系（国服 9 位 9900/9910/9950 段，日服 8 位），只能按曲名+艺人比。
// **口径必须与 scripts/db/build-db.cjs 的 dualKey() 完全一致**——那边用它决定 server_jp/server_cn，
// 这边用它去重；两处不一致就会出现「数据说是同一首、页面当成两首」的鬼影。
// 改任何一边（小写化、去长押标记、去标点表）都要同步另一边。
export const songKey = (s: Song) =>
  String(s.t || '')
    .toLowerCase()
    .replace(/\[\s*2\s*\]/g, '')
    .replace(/\s+/g, '')
    .replace(/[～~—－・·!！?？'’“”「」『』()（）\[\]【】.,、\-]/g, '') +
  '|' +
  String(s.a || '')
    .toLowerCase()
    .replace(/\[\s*2\s*\]/g, '')
    .replace(/\s+/g, '')
    .replace(/[～~—－・·!！?？'’“”「」『』()（）\[\]【】.,、\-]/g, '');

// 世代页的归属：世代名本身就是精确归属（一个世代只属于一个服务器），
// 不必再过 inView 的服务器标志——否则「双服都有的那行」会在日服世代页里被漏掉。
export const inGen = (s: Song, gen: string) => s.gen === gen;

// ---------------------------------------------------------------------------
// PICK UP / COMMON（2026-10-25 主人定）
//
// 这是与「分区」**正交**的第二维：一首歌可以既属「原创」又是 PICK UP，两者不互斥。
// 所以单独一个判定函数、单独一组 chip，绝不并进 CATS，也不参与 catOf。
//
// 口径（主人原话）：
//   日服的 PICK UP 歌曲：bta 分区
//   国服的 PICK UP 歌曲：音乐魔方分区 + Ave 分区 + 解禁II 歌曲
//
// 实测（src/data/songs.json 1248 行，按本文件的 inView + 国服去重口径）：
//   日服视图 1150 行 → PICK UP 142（= bta 世代全部）/ COMMON 1008
//   国服视图  523 行 → PICK UP 158（音乐魔方 91 + Ave. 24 + 解禁II 55，其中 12 首
//                      同时属 Ave.，去重后新增 43）/ COMMON 365
//
// 【为什么用世代名而不是分区名】「音乐魔方分区」与「Ave 分区」在库里都没有同名
//   category 列（国服 category 只有 独占/KONAMI/原创/流行）。它们指的是**世代**：
//   音乐魔方 = 国服自己的世代；Ave 分区 = 首登于日服 Ave. 世代、现已上线国服的曲目。
//   按世代判与按 category 判会得到完全不同的集合，别混。
//
// 【「解禁II」只存在于 unlock_note 这一个人类可读字段】源表没有布尔列，值形如
//   「解禁II - BLUEBERRY」（可能带「/ 兑换 U点:…」后缀）。匹配用 /解禁II(?!I)/
//   而不是 includes('解禁')——后者会把 124 首「解禁I」一起算进来（实测 55 + 124 = 179）。
//   也不能锚定 ^：将来若有人把兑换信息拼在前面就会漏判。
// ---------------------------------------------------------------------------
// 拆成两维：世代维 / 解禁注释维。这样只关心世代的地方（如首屏取图要排除 PICK UP 世代）
// 可以直接问 pickGen(gen)，不必造半截 Song 对象；组合口径仍只有 isPickUp 一处。
export const pickGen = (gen: string, srv: Srv) =>
  srv === 'jp' ? gen === 'beyond the Ave.' : gen === '音乐魔方' || gen === 'Ave.';
export const pickNote = (unlock: string | null | undefined) => /解禁II(?!I)/.test(unlock ?? '');
export const isPickUp = (s: Song, srv: Srv) => pickGen(s.gen, srv) || (srv === 'cn' && pickNote(s.unlock));

/** 范围筛选的三种状态（'all' = 不筛）。给页面 chip 与前端 state 共用一份取值。 */
export const PICK_SCOPE = ['all', 'pick', 'common'] as const;
export type PickScope = (typeof PICK_SCOPE)[number];

// ---------------------------------------------------------------------------
// 「这个服务器视图里有哪些行」——唯一权威（2026-10-28 抽）
//
// 【为什么必须抽】这个判断原先散在四处：songs.astro 的 bucket、byGen、rowsIn 各一份，
// jubility.ts 的 chartsOf 又一份。第四份漏了「限时曲」这一维，于是 /songs/ 排除已结束
// 限时曲、/jubility/ 不排除 —— 国服谱面池 1569 vs 应 1563。当天理论值恰好 0 差异
// （那 2 首定数不够高、挤不进上位 30），页面上完全看不出来，属静默潜伏。
// 注释里写「口径与 /songs/ 完全一致」没有任何约束力，只有共用一个函数才有。
// ---------------------------------------------------------------------------

/** 当天日期 YYYY-MM-DD（按**真实今天**算，不在数据里焊死；SSR 每次请求重新执行） */
export function todayISO(d: Date = new Date()): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * 限时曲是否已结束：结束日 < 今天 才算「已结束」（主人定的口径：看区间是否仍在有效期内）。
 * 站内凡涉及「这首还算不算数」的地方都走这里——计数、分桶、理论值，
 * 别各自写 `lu < today`。
 */
export const isLimitedEnded = (s: Song, today: string = todayISO()) =>
  !!s.lu && String(s.lu) < today;

/**
 * 该服最近一次收录新曲的日期 —— 服务器卡「Latest：」用（主人 2026-11-30：
 * 「国服的 latest 不应该是固定值，它应该随着更新歌曲的最新上线日期走」）。
 *
 * 原来两页各写一个常量，一上新就得手改两处、还容易漏改。改为从曲库现算：
 * 取该服自己那一列（jp → dJp / cn → dCn）的最大日期，只在该服视图的行里取，
 * 免得把另一服的日期算进本服。
 *
 * 为什么用 max 而不是「最后一行」：added_at 会补录（历史曲补日期），
 * 顺序不可靠；日期是 YYYY-MM-DD 定长，字符串比较即时间比较。
 * 一次都没有日期时返回 null，由调用方决定怎么显示（现在是显示「—」）。
 */
export function latestAddedAt(songs: Song[], srv: Srv): string | null {
  const col = srv === 'cn' ? 'dCn' : 'dJp';
  let max: string | null = null;
  for (const s of viewRows(songs, srv)) {
    const v = s[col];
    if (isISODate(v) && (max === null || v > max)) max = v;
  }
  return max;
}

/** 真的存在的那一天才算：光匹配 YYYY-MM-DD 会把 2026-13-40 也放进来。 */
function isISODate(v: string | null): v is string {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** 国服视图去重键集合：国服自己的行（gen==='音乐魔方'）接管同名的日服行 */
export const cnOwnKeys = (songs: Song[]) =>
  new Set(songs.filter((s) => s.cn && s.gen === '音乐魔方').map(songKey));

/**
 * 该服务器视图的全部行（inView + 国服双服去重），**含**已结束的限时曲。
 *
 * 注意这里**故意不排除**限时曲：曲目页要把它们渲染出来（勾了「显示限时曲」才显示，
 * 隐藏与否是前端开关的事），所以「视图行」与「计入统计的行」是两件事。
 * 要统计口径就走 countedIn()。
 */
export function viewRows(songs: Song[], srv: Srv): Song[] {
  const seen = cnOwnKeys(songs);
  return songs.filter((s) => {
    if (!inView(s, srv)) return false;
    // 国服视图里双服曲只留国服行，否则同一首出现两次
    if (srv === 'cn' && s.gen !== '音乐魔方' && s.jp && seen.has(songKey(s))) return false;
    return true;
  });
}

/**
 * 计入统计的行（计数 / 谱面池 / 理论值用）：在 viewRows 基础上排除已结束的限时曲。
 * 主人 2026-10-28 明确「服务器选项卡的歌曲总数也不要加上限时曲的数量」，
 * 并裁定 jubility 理论值同样对齐这个口径。
 */
export function countedIn(songs: Song[], srv: Srv, today: string = todayISO()): Song[] {
  return viewRows(songs, srv).filter((s) => !isLimitedEnded(s, today));
}

/**
 * 曲目卡默认排序：songId 升序（与前端 sortCards('id-asc') 同构）。
 *
 * 为什么放在库里：2026-11-02 拆出「按世代分段加载」后，服务端有两处要按同一顺序输出
 * DOM —— 首屏那段在 /songs/ 页面里，后续世代在 /songs/frag 端点里。两处各写一份比较器
 * 迟早会漂，而顺序一漂首帧与最终排序就会不一致（历史上就为这个改过一次）。
 *
 * 规则：songId 有 8 位（日服）与 9 位（国服）两种长度，必须按数值比；
 * 非纯数字 id（日服占位 BTA-xxxxxx）排在数字之后；同 id 再按曲名比。
 */
export const bySongIdAsc = (a: Song, b: Song): number => {
  const na = /^\d+$/.test(a.id) ? Number(a.id) : null;
  const nb = /^\d+$/.test(b.id) ? Number(b.id) : null;
  if (na === null && nb !== null) return 1;
  if (nb === null && na !== null) return -1;
  const c = na === null || nb === null ? a.id.localeCompare(b.id) : na - nb;
  return c !== 0 ? c : a.t.localeCompare(b.t);
};

/** 把视图行按世代分桶并排序（「一个世代一个块」的唯一来源） */
export function groupByGen(rows: Song[]): Record<string, Song[]> {
  const out: Record<string, Song[]> = {};
  for (const s of rows) {
    (out[s.gen] ||= []).push(s);
  }
  for (const gen of Object.keys(out)) out[gen].sort(bySongIdAsc);
  return out;
}

