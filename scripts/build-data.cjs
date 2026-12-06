// 数据生成：把 data/jubeat.db（两张表）抽成站点要用的 data.json + 曲绘。
//   node scripts/build-data.cjs
// 只在库更新时需要跑；页面自己读 src/data/data.json，构建时不读库、不联网。
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DB = path.join(ROOT, 'data/jubeat.db');
const OUTDIR = path.join(ROOT, 'src/data');
const JDEST = path.join(ROOT, 'public/assets/images/jackets');
// 曲目全量数据走资源层（请求期不碰 D1，见 src/lib/song-data.ts）。
// 产物同时放两处：public/ 下供运行时 fetch，src/data 下留一份让本地脚本 / 类型检查可 import。
const PUBLIC_DATA = path.join(ROOT, 'public/data');

// 两服的曲绘是两套体系，源头不同、产物格式统一成 webp：
//   日服  cover 是官方曲绘本名 id<N>.gif，源文件在 data/beyond-the-ave/jackets/
//   国服  cover 是 archive 里的 md5 名 <hash>.webp，源文件在 archive/legacy/jubeat-wiki-v3/public/jackets/
const JP_JACKETS = path.join(ROOT, 'data/beyond-the-ave/jackets');
const CN_JACKETS = path.join(ROOT, 'archive/legacy/jubeat-wiki-v3/public/jackets');

// 世代顺序：日服按年份从旧到新，国服当前唯一世代排最后（口径见 docs/CONTEXT.md）。
const GEN_ORDER = [
  ['jubeat', 'jp', '2008'], ['ripples', 'jp', '2009'], ['knit', 'jp', '2010'],
  ['copious', 'jp', '2011'], ['saucer', 'jp', '2012'], ['saucer fulfill', 'jp', '2014'],
  ['prop', 'jp', '2015'], ['Qubell', 'jp', '2016'], ['clan', 'jp', '2017'],
  ['festo', 'jp', '2018'], ['Ave.', 'jp', '2022'], ['beyond the Ave.', 'jp', '2024'],
  // 【2026-11-22】U'nit：日服新世代（正式上线日未公布，年份先按 2026 排）。
  // 注意这里与 src/lib/gens.ts、build-db.cjs 的 JP_GENS 是第三份世代清单，加世代三处同改。
  ["U'nit", 'jp', '2026'],
  ['音乐魔方', 'cn', '2023'],
];

const db = new DatabaseSync(DB, { readOnly: true });
// 【2026-12-03 覆盖层】这里**故意读基表 songs**，不读 songs_eff。
// 快照等于「基线」，运行时 getAssemblySongs 会再套一遍覆盖（song-data.ts:199 applyPatches）：
//   基线（基表）→ 覆盖面 → 生效值。
// 若改成读视图，覆盖值会被烤进快照，撤销一次改动后快照里还是那个旧值，
// 而运行时再套一层空覆盖也救不回来——撤销就不生效了。基线读基表，撤销才天然成立。
const rows = db.prepare(`
  SELECT song_id, title, artist, bpm, gen_name, server_jp, server_cn, category,
         bsc, adv, ext, alt, cover, added_at_jp, added_at_cn, unlock_note, id_kind, limited_until,
         has_hold, notecounts, holds, removed_at_jp, removed_at_cn, obtain_jp, obtain_cn
  FROM songs_eff ORDER BY gen_name, ext DESC
`).all();
db.close();

const num = (v) => (typeof v === 'number' ? v : null);
// 库里的 notecounts / holds 是 TEXT 存的 JSON，导出时解成对象给页面用。
// 解不开就是脏数据：报出来并置 null（当「未知」），不要静默吞掉当 0。
const jsonCol = (v, col, id) => {
  if (!v) return null;
  try {
    const o = JSON.parse(String(v));
    return o && typeof o === 'object' ? o : null;
  } catch {
    console.error(`坏 JSON 列 ${col} @ ${id}`);
    return null;
  }
};
// 行归属：server_jp / server_cn 双标志（0/1）。'both' = 两服都有（国服 KONAMI原创 移植曲）。
const srvOf = (s) => (s.server_jp && s.server_cn ? 'both' : s.server_jp ? 'jp' : 'cn');
const ext = (s) => num(s.ext);

// 两服源文件后缀不同，站点侧一律用 .webp 名（转档在文件末尾统一做）。
// 站点侧的曲绘名统一规范成 id<歌id>.webp（与 scripts/cdn-jackets.cjs 的目标名、图床/CDN 一致）。
// 保留「有 cover 才给名字」的语义：没曲绘的行仍是 null，不让页面去请求 id<id>.webp 凭空 404。
const coverName = (songId, cover) => (cover ? 'id' + songId + '.webp' : null);

// site 侧统一字段：t 曲名 / a 艺术家 / lv 三难度 / cover 曲绘名 / d 上线日期 / o 世代
const pick = (s) => ({
  t: s.title, a: s.artist || null,
  lv: { bsc: num(s.bsc), adv: num(s.adv), ext: num(s.ext) },
  cover: coverName(s.song_id, s.cover), o: s.gen_name,
  // 【2026-11-16 拆列】两服日期各存各的，短键 dJp / dCn（与 d 一样只给展示与排序用）。
  dJp: s.added_at_jp || null, dCn: s.added_at_cn || null,
  // 【2026-12-06】列表卡片暂时不显示移除日/获取方式，但一并带上：Song 类型里它们是必填，
  // 少给会在 TS 侧报缺字段；体积也只有每项几十字节。
  rJp: s.removed_at_jp || null, rCn: s.removed_at_cn || null,
  oJp: s.obtain_jp || null, oCn: s.obtain_cn || null,
  srv: srvOf(s), cat: s.category, alt: s.alt ? 1 : 0,
});

// 曲目页用的全量曲目。字段名保持 src/data/data.json 的短键风格，
// 但带上页面要用的 id / 长押谱标记 / 解禁说明；曲绘不在这里挑，游戏内定数一律来自库。
const SONGS = rows.map((s) => ({
  id: s.song_id, t: s.title, a: s.artist || null,
  lv: { bsc: num(s.bsc), adv: num(s.adv), ext: num(s.ext) },
  cover: coverName(s.song_id, s.cover), dJp: s.added_at_jp || null, dCn: s.added_at_cn || null, bpm: s.bpm || null,
  gen: s.gen_name, jp: !!s.server_jp, cn: !!s.server_cn, cat: s.category, alt: s.alt ? 1 : 0,
  unlock: s.unlock_note || null, kind: s.id_kind,
  // 【2026-12-06 收录日期卡】两服的移除日 / 获取方式，短键 rJp / rCn / oJp / oCn。
  // 有键无名：与 t/a/bpm/lv 一样只为省体积（1241 行 ×4 个键，长名要多几 KB）。
  rJp: s.removed_at_jp || null, rCn: s.removed_at_cn || null,
  oJp: s.obtain_jp || null, oCn: s.obtain_cn || null,
  // 【2026-10-28 限时曲】限时结束日 YYYY-MM-DD，NULL = 非限时。
  // 传日期而不是布尔：判定要按「真实今天」算（主人定的口径：区间结束才算限时），
  // 布尔会在数据生成那天焊死。前端拿它和当天日期比。
  lu: s.limited_until || null,
  // 【2026-10-31 RemyWiki】hasHold: 1=至少一个难度有长押 / 0=三难度都没有 / null=没抓到（未知）。
  // 注意与上面的 alt 区分：alt=1 只说明「这行是 [ 2 ] 谱面」，不代表有长押（主人 2026-10-31 纠正）。
  hasHold: s.has_hold == null ? null : (s.has_hold ? 1 : 0),
  notecounts: jsonCol(s.notecounts, 'notecounts', s.song_id),
  holds: jsonCol(s.holds, 'holds', s.song_id),
}));

const byExtDesc = (a, b) => (ext(b) || 0) - (ext(a) || 0);
const TOP = rows.slice().sort(byExtDesc).slice(0, 12).map(pick);
// 「最近收录」按**两服合一的时间轴**排：取两列里较晚的那个当这一行的日期。
// 拆列前是一列直接排；拆开后各自为空的情况更多，取 COALESCE 等价物才不会把只有一侧日期的行漏掉。
const newestOf = (s) => {
  const a2 = s.added_at_jp || '', b2 = s.added_at_cn || '';
  return a2 > b2 ? a2 : b2;
};
const LATEST = rows.filter((s) => newestOf(s))
  .sort((a, b) => newestOf(b).localeCompare(newestOf(a))).slice(0, 12).map(pick);

const GEN = GEN_ORDER.map(([key, server, y]) => {
  const arr = rows.filter((s) => (server === 'cn' ? s.server_cn : s.server_jp) && s.gen_name === key);
  // 代表曲优先取「定数最高且真有曲绘」的那首：国服定数第一的 THRERROR 是新曲、还没有曲绘，
  // 直接取 top1 会让音乐魔方这一格永远出不了图。
  const rep = arr.length
    ? (arr.filter((s) => s.cover).sort(byExtDesc)[0] || arr.slice().sort(byExtDesc)[0])
    : null;
  // 【top16：该世代 EXT 定数最高的 16 首（2026-10-25 主人要求）】
  // 首屏立方体原本是「每代一张代表曲」共 13 格、且不随主题切换。
  // 主人要的是「当前主题世代自己的 16 首、按定数大到小」——即切到 clan 主题时，
  // 这 16 格全是 clan 世代的曲。所以数据要按世代各备一份。
  //
  // 排序：EXT 定数降序；同定数按曲名升序（稳定，避免每次重建顺序漂移）。
  // 缺 EXT 的排最后（与页面筛选的约定一致，不能当 0 混进前面）。
  // 不足 16 首的世代（如 jubeat 只有 20 首但够；万一有更少的）就返回实际条数，
  // 前端按实际长度渲染，不留空格。
  const top16 = arr.slice()
    .sort((a, b) => (ext(b) ?? -1) - (ext(a) ?? -1) || String(a.title).localeCompare(String(b.title)))
    .slice(0, 16)
    .map(pick);
  return { k: key, s: server, y, n: arr.length, rep: rep ? pick(rep) : null, top16 };
});

// 定数分布：10.5 及以上并成一档，其余按整数档
const bucket = {};
for (const s of rows) {
  const e = ext(s);
  if (e == null) continue;
  const k = e >= 10.5 ? '10.5' : String(Math.floor(e));
  bucket[k] = (bucket[k] || 0) + 1;
}
const DIST = ['5', '6', '7', '8', '9', '10', '10.5']
  .filter((k) => bucket[k]).map((k) => ({ k, v: bucket[k] }));
const dots = rows.map(ext).filter((e) => e != null).sort((a, b) => a - b);

// 谱面数按三难度实际有值的格子数算（不是曲目数 × 3：国服有曲目缺档）
const charts = rows.reduce((n, s) => n + (s.bsc != null) + (s.adv != null) + (s.ext != null), 0);
const gensJp = GEN.filter((g) => g.s === 'jp').length;
const gensCn = GEN.filter((g) => g.s === 'cn').length;

const out = {
  // srv：哪一服真有曲。运势页要拿它决定给不给那一服的选项，
  // 原先是在请求里对 songs 表跑一遍全表 SUM(CASE...)，纯属把静态事实天天重算。
  stat: {
    songs: rows.length, charts, gens: GEN.length, gensJp, gensCn,
    srv: { jp: rows.filter((s) => s.server_jp).length, cn: rows.filter((s) => s.server_cn).length },
  },
  top: TOP,
  latest: LATEST,
  gen: GEN,
  dist: DIST,
  dots,
  gen10: rows.filter((s) => ext(s) >= 10).length,
  gen105: rows.filter((s) => ext(s) >= 10.5).length,
  alt: rows.filter((s) => s.alt).length,
};
out.pad = rows.slice().sort(byExtDesc).slice(0, 16).map(pick);

fs.mkdirSync(OUTDIR, { recursive: true });
fs.mkdirSync(PUBLIC_DATA, { recursive: true });
fs.writeFileSync(path.join(OUTDIR, 'data.json'), JSON.stringify(out));
// 曲目页的全量曲目：一首一行，按服务器 / 世代 / EXT 降序（世代顺序由页面按 GEN_ORDER 排）
// 【2026-11-04 搬出 Worker 包】原来只有 src/data/songs.json，靠 db.ts 的 dev 分支动态 import，
// 生产环境根本不用它。现在页面运行时 fetch 这份静态文件，所以必须落在 public/ 里。
const songsJson = JSON.stringify(SONGS);
fs.writeFileSync(path.join(PUBLIC_DATA, 'songs.json'), songsJson);
fs.writeFileSync(path.join(OUTDIR, 'songs.json'), songsJson);
// 内容版本号：缓存 key 的一部分。只在曲目内容真的变了时才换，
// 否则每次构建都会把全 PoP 的边缘缓存与浏览器缓存一起作废。
const versionFile = path.join(OUTDIR, 'songs-version.json');
let version = '';
try { version = JSON.parse(fs.readFileSync(versionFile, 'utf8')).v || ''; } catch { /* 首次生成 */ }
const digest = require('node:crypto').createHash('sha256').update(songsJson).digest('hex').slice(0, 16);
if (version !== digest) {
  fs.writeFileSync(versionFile, JSON.stringify({ _comment: '曲目数据版本号，由 scripts/build-data.cjs 按内容哈希生成，勿手改。缓存 key 用。', v: digest }) + '\n');
  console.log('曲目数据内容变了 -> 版本号 ' + digest);
} else {
  console.log('曲目数据未变，版本号保持 ' + digest);
}

// 曲目页要用全量曲绘，这里不再只转 data.json 引用的那几十张。
fs.mkdirSync(JDEST, { recursive: true });
// 【2026-11-15 曲绘迁图床】已经搬走的图不再要求本地存在：
// src/data/cdn.json 记着「规范名 → 图床 URL」，页面走 jacketUrl() 直取 CDN，
// 本地文件被移进 archive/materials/jackets/（不入库）。所以这里把已映射的从待转清单剔除，
// 否则每搬一张就会多报一条「缺曲绘」，真正的缺图反而淹在噪音里。
const cdnMapped = new Set(Object.keys((() => {
  try { return JSON.parse(fs.readFileSync(path.join(OUTDIR, 'cdn.json'), 'utf8')).jackets || {}; } catch { return {}; }
})()));
const wanted = new Set(SONGS.map((x) => x.cover).filter((c) => c && !cdnMapped.has(c)));

let sharp = null;
try { sharp = require('sharp'); } catch { /* 没装 sharp 时只能拷现成的国服 webp */ }

// sharp 是异步的，转档段包在 async IIFE 里；.cjs 没有顶层 await。
(async () => {
  let copied = 0, converted = 0, missing = [];
  for (const name of wanted) {
    const dest = path.join(JDEST, name);
    if (fs.existsSync(dest)) continue;               // 已有产物，跳过

    // 日服源文件是 .gif，转成同尺寸 webp
    const gifSrc = path.join(JP_JACKETS, name.replace(/\.webp$/i, '.gif'));
    if (fs.existsSync(gifSrc)) {
      if (!sharp) { missing.push(name + ' (无 sharp)'); continue; }
      // 【2026-10-28】144 → 208：详情页封面要显示 208（主人「详情太小了」）。
      // 旧值 144 是按「卡片显示 84px × DPR2 = 168 上限」算的，没算详情页，
      // 结果详情页把 144 的图拉到 208 —— 现在直接从 176 原始源 lanczos 上采样，比二次放大干净。
      await sharp(gifSrc).resize(208, 208, { kernel: 'lanczos3', fit: 'cover' }).webp({ quality: 84, effort: 6 }).toFile(dest);
      converted++;
      continue;
    }
    // 国服源文件本身就是 webp，直接复制
    const webpSrc = path.join(CN_JACKETS, name);
    if (fs.existsSync(webpSrc)) { fs.copyFileSync(webpSrc, dest); copied++; continue; }
    missing.push(name);
  }

  console.log('data.json ok; songs ' + rows.length + ', charts ' + charts +
    ', gen ' + GEN.length + ', dots ' + dots.length +
    ', jackets 新增 ' + (copied + converted) + ' (转 ' + converted + ' / 拷 ' + copied + ')');
  if (missing.length) console.log('缺曲绘 ' + missing.length + ' 张: ' + missing.join(', '));
})().catch((e) => { console.error(e); process.exitCode = 1; });
