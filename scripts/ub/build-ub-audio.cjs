#!/usr/bin/env node
/**
 * 生成「本站 songId → 上游 BGM 相对路径」映射表。
 *
 * 背景：曲目详情页要提供试听，音源来自 https://ub.thregren.world（jubeat 谱面确认站）。
 * 它的曲目 id 形如 jubeat/首次收录/arcade_10000036，与我们 D1 里的 song_id 不是同一套，
 * 所以要一张映射表。
 *
 * 【2026-12-08 上游 v0.7.40 换格式】上游把整曲音频从「曲目目录下的 bgm.ogg」
 * 统统搬到内容哈希的 songs/_aac64/<sha256>.m4a（旧 bgm.ogg 已 404），改为 m4a 原生流式播放。
 * 影响三处：①映射表里的路径全部失效；②路径不再能反推曲目目录（拿不到谱面 charts/ 的地址）；
 * ③上游曲目目录 + charts/ 仍在原处没动。
 * 因此现在**音频与目录分开产出**：audio 走 assets.audio 原样，dir 单独存 id 的目录段，
 * 供抓谱面用。不要再从 audio 路径 replace('/bgm.ogg') 去推目录。
 *
 * 匹配三层（越靠前越可信）：
 *   1) 数字 id 精确 + 世代目录优先：ub 曲目 id 末段 arcade_<官方 songId> / jubeatchina_<id>，
 *      与本站 song_id 数字部分相同即命中；同一 id 在 ub 可能有「首次收录 / 谱面变化」两条
 *      （谱面重制），优先取属于本站世代的目录，其次取「首次收录」。音频两者其实相同，
 *      但取首次收录更符合直觉，也避免以后对方站只保留一条时行为跳变。
 *   2) 数字 id 精确（不限世代目录）。
 *   3) 规范化标题唯一命中：只在该标题于「本站世代目录内」唯一时采用，
 *      避免同名曲（如 Big Daddy 在 beyond-ave 与音乐魔方 各有一份）配错音源。
 *
 * 未命中的不写进表：上游本就没有这些曲目（国服原创 9950xxxx、拿不到官方 id 的 BTA- 占位曲），
 * 详情页对未命中曲目不渲染播放器，而不是摆一个永远转圈的控件。
 *
 * 产出两份，key 同一套 songId：
 *   src/data/ub-audio.json      { "<songId>": "songs/_aac64/<sha256>.m4a" }
 *   src/data/ub-audio-dir.json  { "<songId>": "songs/<世代目录>/<分类>/<id>" }
 *      value 都是不带域名的相对路径、未做 URL 编码——编码统一在 Worker 反代端点里做，
 *      避免「生成时编一次、拼 URL 时又编一次」把 % 二次转义。
 *      dir 只给抓谱面（scripts/ub/build-ub-charts.cjs）用，不发到浏览器。
 *
 * 用法：node scripts/ub/build-ub-audio.cjs
 * 需要联网。不进 build 流程（每次构建拉 18 个分片太慢），曲库更新后手动重跑并提交产物。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const UB = 'https://ub.thregren.world';
const DEST = path.join(ROOT, 'src', 'data', 'ub-audio.json');
const DEST_DIR = path.join(ROOT, 'src', 'data', 'ub-audio-dir.json');
const DEST_CHART = path.join(ROOT, 'src', 'data', 'ub-audio-chart.json');
/**
 * 上游给每档谱面都挂了权威地址 assets['chart:<LV>']，形态有两种：
 *   songs/<目录>/charts/BSC.json            （多见于老曲目）
 *   songs/<目录>/charts/EXT.<hash>.json     （2026-12 起新抓的一批带内容哈希）
 * 而且有的曲目**上游只有 EXT**，chart:BSC 与 chart:ADV 键根本不存在——
 * 按「BSC/ADV/EXT 三个文件名硬拼」会白打 273 个 404，覆盖率也假性下滑。
 * 所以这里把每档的真实地址抽出来，抓谱那侧有就照它取、没有就不抓。
 */
const chartUrlsOf = (u) => {
  const o = {};
  for (const lv of ['BSC', 'ADV', 'EXT']) {
    const v = (u.assets || {})['chart:' + lv];
    if (v) o[lv.toLowerCase()] = v;
  }
  return o;
};
/**
 * 上游曲目 → 它在 songs/ 下的目录。
 *
 * 【别按 id 猜】上游有些曲目 id 只有两段（音乐魔方/C033 Big Daddy），按 id 切掉末段只得到
 * songs/音乐魔方，charts 目录整个错。可靠依据是 assets 里那些**没跟着换格式**的资源：
 * cover / thumb / preview / chart:<lv> 至今仍是 songs/<曲目目录>/<文件名>，取任一去掉文件名即可。
 * 取不到才退回按 id 推断。
 */
const dirOfSong = (u) => {
  const keys = Object.keys(u.assets || {});
  // cover / thumb / preview 直接就是 songs/<目录>/<文件>，先试；
  // chart:<lv> 多一层 charts/，取完还得剥掉，放后面
  const plain = keys.filter((k) => !k.startsWith('chart:') && k !== 'audio');
  const charts = keys.filter((k) => k.startsWith('chart:'));
  for (const k of plain.concat(charts)) {
    const v = u.assets[k];
    if (!v) continue;
    const i = String(v).lastIndexOf('/');
    if (i <= 0) continue;
    let d = String(v).slice(0, i);
    if (d.endsWith('/charts')) d = d.slice(0, -'/charts'.length);
    if (d.startsWith('songs/')) return d;
  }
  const seg = String(u.id).split('/');
  return seg.length > 1 ? 'songs/' + seg.slice(0, -1).join('/') : 'songs/' + seg[0];
};
const SONGS = path.join(ROOT, 'src', 'data', 'songs.json');
const OVERRIDES = path.join(ROOT, 'data', 'audio-overrides.json');
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; BeyondJUBEAT/1.0)' };

// 本站世代 → 上游目录名。上游把「追加曲」和「谱面变化」放在独立目录里
// （ripples-append / copious-append / plus / 谱面变化），归到同一世代下才比得对。
const GEN_DIRS = {
  'jubeat': ['jubeat'],
  'ripples': ['jubeat-ripples', 'jubeat-ripples-append'],
  'knit': ['jubeat-knit'],
  'copious': ['jubeat-copious', 'jubeat-copious-append'],
  'saucer': ['jubeat-saucer'],
  'saucer fulfill': ['jubeat-saucer-fulfill', 'jubeat-saucer'],
  'prop': ['jubeat-prop'],
  'Qubell': ['jubeat-qubell'],
  'clan': ['jubeat-clan', 'jubeat-plus'],
  'festo': ['jubeat-festo'],
  'Ave.': ['jubeat-ave'],
  'beyond the Ave.': ['jubeat-beyond-ave'],
  // 国服：音乐魔方自建曲在「音乐魔方」目录，早期移植曲在 jubeat-china，
  // 少数从日服搬来的（如 Big Daddy）沿用 beyond-ave 目录。
  '音乐魔方': ['音乐魔方', 'jubeat-china', 'jubeat-beyond-ave'],
};

// 上游还没有对应分片的世代：整代跳过。
// U'nit 是 2026-09 才上线的国服世代，上游 versionIndexes 里没有它的分片；此时 GEN_DIRS 也挂不上
// 目录，世代内唯一判据全失效，只能落到「全库标题唯一」那一档——unit-001「朧」就这样误命中了
// saucer 的 arcade_50000071。与其让它蒙一条错音源，不如整代排除，等上游有了分片再加进来。
const SKIP_GENS = new Set(["U'nit"]);

const norm = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
const dirOf = (u) => String(u.id).split('/')[0];
// 「首次收录」（0）优先于「谱面变化」（1），其它分类（视频抄谱等）最后。
const rankOf = (u) => (u.category === '首次收录' ? 0 : u.category === '谱面变化' ? 1 : 2);
const pick = (arr) => arr.slice().sort((a, b) => rankOf(a) - rankOf(b))[0];
const inGen = (arr, gen) => {
  const dirs = GEN_DIRS[gen] || [];
  return arr.filter((u) => dirs.includes(dirOf(u)));
};

async function getJson(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(url + ' -> ' + res.status);
  return res.json();
}

async function main() {
  // 1) 曲库总索引 → 18 个版本分片（少的世代也有独立分片）
  const lib = await getJson(UB + '/data/library.json');
  const shards = lib.versionIndexes ?? [];
  if (!shards.length) throw new Error('versionIndexes 为空，上游结构可能变了');

  // 2) 逐分片拉曲目，只留带音频资源的
  const ubSongs = [];
  for (const rel of shards) {
    let j;
    try {
      j = await getJson(UB + '/' + rel);
    } catch (e) {
      console.warn('  跳过分片', rel, e.message);
      continue;
    }
    for (const s of j.songs ?? []) if (s.assets && s.assets.audio) ubSongs.push(s);
  }
  if (ubSongs.length < 1000) throw new Error('只拉到 ' + ubSongs.length + ' 首，上游结构可能变了');

  // 3) 建索引：数字 id → 曲目列表；规范化标题 → 曲目列表
  const byNum = new Map();
  const byTitle = new Map();
  for (const u of ubSongs) {
    const m = /_(\d+)$/.exec(String(u.id));
    if (m) {
      if (!byNum.has(m[1])) byNum.set(m[1], []);
      byNum.get(m[1]).push(u);
    }
    const k = norm(u.title);
    if (!k) continue;
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(u);
  }

  // 4) 与本地上游快照对撞
  const ours = JSON.parse(fs.readFileSync(SONGS, 'utf8'));
  const out = {};
  const dirs = {}; // songId → 上游曲目目录（只在 songs/ 下，不含文件名），给抓谱面用
  const charts = {}; // songId → { bsc|adv|ext: 上游谱面文件相对路径 }，只给抓谱面用
  const stat = { numGen: 0, num: 0, title: 0 };
  const miss = [];
  let skipped = 0;
  /** 一条命中同时记音频路径与目录：两者必须成对出现，否则 charts 会重新去猜目录 */
  function take(id, u) {
    out[id] = u.assets.audio;
    dirs[id] = dirOfSong(u);
    charts[id] = chartUrlsOf(u);
  }
  for (const s of ours) {
    const id = String(s.id);
    // 整代跳过的世代（SKIP_GENS）既不参与匹配，也不计入覆盖率分母——否则一整个世代必然全未命中，
    // 会把覆盖率阈值 98% 挤下去，掩盖真正该报警的上游异常。
    if (SKIP_GENS.has(s.gen)) {
      skipped++;
      continue;
    }
    const byNumAll = byNum.get(id) || [];
    const numInGen = inGen(byNumAll, s.gen);
    if (numInGen.length) {
      take(id, pick(numInGen));
      stat.numGen++;
      continue;
    }
    if (byNumAll.length) {
      take(id, pick(byNumAll));
      stat.num++;
      continue;
    }
    const byTitleAll = byTitle.get(norm(s.t)) || [];
    // 标题层的第一步只认「本站世代的主目录」（GEN_DIRS[gen][0]）：GEN_DIRS 里除主目录外还挂了
    // jubeat-china / jubeat-beyond-ave 这类「同世代也会落进来」的旁支目录，跨目录比唯一性会把
    // Big Daddy 这种「主目录一条、旁支一条」的曲目判成歧义。先在主目录内唯一命中，命中即采用。
    const homeDir = (GEN_DIRS[s.gen] || [])[0];
    const titleHome = homeDir ? byTitleAll.filter((u) => dirOf(u) === homeDir) : [];
    if (titleHome.length === 1) {
      take(id, titleHome[0]);
      stat.title++;
      continue;
    }
    const titleInGen = inGen(byTitleAll, s.gen);
    if (titleInGen.length === 1) {
      take(id, titleInGen[0]);
      stat.title++;
      continue;
    }
    if (byTitleAll.length === 1) {
      take(id, byTitleAll[0]);
      stat.title++;
      continue;
    }
    miss.push(id);
  }

  // 4.5) 应用人工覆盖层：自动匹配解决不了歧义时（同名曲两服各一条、目录白名单互相包含），
  //      在 data/audio-overrides.json 里按 songId 钉死。覆盖层优先于自动结果。
  //      自检三条，任一不符直接抛错——静默失效会表现为「改了没生效」，比报错难查一个数量级。
  const overrides = JSON.parse(fs.readFileSync(OVERRIDES, 'utf8'));
  const ourIds = new Set(ours.map((s) => String(s.id)));
  const ubPaths = new Set(ubSongs.map((u) => u.assets.audio));
  let ovApplied = 0;
  for (const [id, o] of Object.entries(overrides)) {
    if (id.startsWith('_')) continue;
    if (!ourIds.has(id)) throw new Error('覆盖层 songId ' + id + ' 不在本站曲库中');
    if (!o) throw new Error('覆盖层 ' + id + ' 缺内容');
    // 覆盖层支持更稳的 dir：只写上游曲目目录，真实 path 每次现解析（上游自建目录的音频名本是
    // 内容哈希，2026-12-08 起整条换成 _aac64/<sha>.m4a，路径写死必然每次构建都抛）。
    // 【2026-12-08】dir 的比对不能再借音频路径 startsWith：m4a 已不含曲目目录，改为比对
    // dirOfSong(u)——即从上游曲目 id 解出的目录本身。两端都去掉尾斜杠再比。
    let path = o.path;
    if (!path) {
      if (!o.dir) throw new Error('覆盖层 ' + id + ' 缺 path 或 dir');
      const want = o.dir.replace(/\/+$/, '');
      const hit = ubSongs.filter((u) => dirOfSong(u).replace(/\/+$/, '') === want);
      if (hit.length !== 1) throw new Error('覆盖层 ' + id + ' 的 dir 应恰好命中 1 条上游曲目，实际 ' + hit.length + ' 条：' + o.dir);
      path = hit[0].assets.audio;
    }
    if (!ubPaths.has(path)) throw new Error('覆盖层 ' + id + ' 的 path 不在上游曲目中：' + path);
    out[id] = path;
    // 目录与谱面跟着同一条上游曲目走，不再从 path 反推（m4a 路径已不含曲目目录）
    const src = ubSongs.find((u) => u.assets.audio === path);
    dirs[id] = dirOfSong(src);
    charts[id] = chartUrlsOf(src);
    ovApplied++;
  }
  const stillMiss = miss.filter((id) => !out[id]);

  // 5) 自检：覆盖率不能莫名掉下去（上游改结构/分片丢失时立刻发现，而不是静默变空表）
  //    【2026-12-11 阈值 85% → 98%】85% 是换格式那天的保守值（当时怕上游抖动），实测已连续
  //    稳在 99.0%（1249/1262，未命中 13 条全是上游确实没有的国服独占曲与占位曲），
  //    85% 等于掉了整整一代还有 13 个点的余量、拦不住任何真实异常。98% 留 1 个点给偶发。
  const COVERAGE_MIN = 0.98;
  const covered = Object.keys(out).length;
  const total = ours.length - skipped;
  const rate = covered / total;
  if (rate < COVERAGE_MIN) {
    throw new Error('覆盖率仅 ' + (rate * 100).toFixed(1) + '%，低于 ' + COVERAGE_MIN * 100 + '%，判定为上游异常，未写入');
  }

  /* 【2026-12-08 换格式后的两条硬断言】
     ① 每条音频都必须是上游真实资源（.ogg 时代结束后，残留的旧路径会 404 而覆盖率仍然达标，
        光看命中数发现不了）；② 每条命中都得有配套目录，否则 charts 那侧会静默少一半曲目。

     【2026-12-11 记两种 m4a 形态，断言本身不动】主流形态是 songs/_aac64/<sha>.m4a（1247 条），
     但自建目录那批（音乐魔方）仍是 <曲目目录>/bgm.<hash>.m4a（本次新增的 990000038、995000018 即此）。
     两种都以 .m4a 结尾，下面这条断言照旧放行；写成「必须 _aac64」会把自建目录整批误杀。 */
  for (const [id, p] of Object.entries(out)) {
    if (!ubPaths.has(p)) throw new Error('命中结果不在上游曲目中：' + id + ' -> ' + p);
  }
  const noExt = Object.entries(out).filter(([, p]) => !/\.m4a$/i.test(p));
  if (noExt.length) {
    throw new Error(noExt.length + ' 条音频不是 .m4a（上游格式可能又变了），样例：' + noExt.slice(0, 3).map(([k, v]) => k + ' -> ' + v).join('，'));
  }
  const noDir = Object.keys(out).filter((id) => !dirs[id]);
  if (noDir.length) throw new Error(noDir.length + ' 条命中缺曲目目录，样例：' + noDir.slice(0, 3).join(', '));

  fs.writeFileSync(DEST, JSON.stringify(out) + '\n');
  fs.writeFileSync(DEST_DIR, JSON.stringify(dirs) + '\n');
  fs.writeFileSync(DEST_CHART, JSON.stringify(charts) + '\n');
  console.log(
    '上游 ' + ubSongs.length + ' 首带音频｜本站 ' + ours.length + ' 首' +
    (skipped ? '（跳过 ' + skipped + ' 首整代排除）' : '') +
    '｜参与 ' + total + ' 首｜命中 ' + covered + ' (' + (rate * 100).toFixed(1) + '%)｜id+世代 ' +
    stat.numGen + ' / id ' + stat.num + ' / 标题 ' + stat.title + '｜覆盖层 ' + ovApplied +
    '｜未命中 ' + stillMiss.length
  );
  if (stillMiss.length) {
    console.log('未命中（上游无对应曲目）：' + stillMiss.slice(0, 8).join(', ') + (stillMiss.length > 8 ? ' …' : ''));
  }
  console.log('写入', path.relative(ROOT, DEST));
  console.log('写入', path.relative(ROOT, DEST_DIR), '(仅抓谱面用)');
  console.log('写入', path.relative(ROOT, DEST_CHART), '(仅抓谱面用)');
}

main().catch((e) => {
  console.error('生成失败:', e.message);
  process.exit(1);
});
