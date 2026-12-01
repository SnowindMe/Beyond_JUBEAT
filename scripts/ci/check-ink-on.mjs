// 世代徽章字色自检：扣住「深字 / 白字取更高的那个」这条判据。
//   node scripts/ci/check-ink-on.mjs          # 每个底色一遍
//   node scripts/ci/check-ink-on.mjs --json   # 机器可读
//
// 为什么需要：徽章字色由 src/pages/songs/[songId].astro 的 inkOn() 按底色现算，
// 底色是与主题无关的固定色（GEN_COLOR + clan 的 EXT 分段）。原先 inkOn 写死
// 「亮度 < 0.3 就给白字」，2026-12-01 审计实测错判 4 个世代：jubeat 3.70、
// clan_blue 3.13、qubell 3.57、prop 4.17，全部低于小字线的 4.5。
// 改成两色各算一遍取高者后，不再有判错的可能 —— 但「取高者」也得证明高得够。
//
// 口径：徽章是 10px 小字，一律按 4.5:1 判。理论谷底在 L≈0.194（两侧都约 4.31），
// 所以不是「有取优就一定过」，下面的断言正是为了盯住谷底附近的色。
//
// 色值来源是真实代码（正则抠出 GEN_COLOR 与 CLAN_BY_EXT），不手抄一份清单：
// 手抄会与源码脱钩，测试永远绿、线上永远错。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(ROOT, 'src/pages/songs/[songId].astro');
const AS_JSON = process.argv.includes('--json');
const DARK_INK = '#0b0f14';
const MIN = 4.5;

const fail = (msg) => {
  if (AS_JSON) console.log(JSON.stringify({ mode: 'error', error: msg }, null, 2));
  else console.error('无法自检：' + msg);
  process.exit(1);
};

let CODE;
try {
  CODE = readFileSync(SRC, 'utf8');
} catch {
  fail('读不到 ' + SRC);
}

// ---------- WCAG ----------
const hexToRgb = (h) => {
  const s = String(h).replace('#', '').trim();
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const ch = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const lum = (rgb) => 0.2126 * ch(rgb[0]) + 0.7152 * ch(rgb[1]) + 0.0722 * ch(rgb[2]);
const contrast = (a, b) => { const hi = Math.max(a, b); const lo = Math.min(a, b); return (hi + 0.05) / (lo + 0.05); };

// ---------- 抠出真实色值 ----------
const sliceBlock = (open, close, label) => {
  const i = CODE.indexOf(open);
  if (i < 0) fail('源码里找不到 ' + label + ' 的开头');
  const j = CODE.indexOf(close, i);
  if (j < 0) fail('源码里找不到 ' + label + ' 的结束');
  return CODE.slice(i, j);
};
const GEN_BLOCK = sliceBlock('const GEN_COLOR', '\n};', 'GEN_COLOR');
const CLAN_BLOCK = sliceBlock('const CLAN_BY_EXT', '\n];', 'CLAN_BY_EXT');
const INK_BLOCK = sliceBlock('const inkOn = (hex) =>', '\n};', 'inkOn');

const cases = [];
// 键名情形四种都要认：'saucer fulfill' 带空格、Qubell 裸标识符、音乐魔方 中文、
// "U'nit" 带撇号且用双引号包。所以不写字符类白名单，直接抓到冒号为止再剥外层引号。
const unquote = (s) => s.replace(/^(['"])(.*)\1$/, '$2');
for (const m of GEN_BLOCK.matchAll(/^\s*(.+?)\s*:\s*'(#[0-9a-fA-F]{6})',?\s*$/gm)) {
  cases.push({ name: 'GEN_COLOR ' + unquote(m[1].trim()), color: m[2] });
}
for (const m of CLAN_BLOCK.matchAll(/color:\s*'(#[0-9a-fA-F]{6})'/g)) {
  cases.push({ name: 'CLAN_BY_EXT ' + m[1], color: m[1] });
}
if (!cases.length) fail('一个底色都没抠到（GEN_COLOR / CLAN_BY_EXT 变了写法？）');

// ---------- 用源码里的 inkOn 复算 ----------
// 直接 eval 这段实现，而不是在脚本里再抄一遍：判据只有一个来源。
const body = INK_BLOCK.slice(INK_BLOCK.indexOf('{')).replace(/^\{\s*/, '');
const inkOn = new Function('hex', body);
const darkL = lum(hexToRgb(DARK_INK));
const white = 1;
const results = [];
let failed = 0;

for (const c of cases) {
  const rgb = hexToRgb(c.color);
  if (!rgb) { failed++; results.push({ name: c.name, color: c.color, pass: false, why: '色值非法' }); continue; }
  const l = lum(rgb);
  const ink = inkOn(c.color);
  const inkL = ink === '#ffffff' ? white : darkL;
  const ratio = contrast(l, inkL);
  // 兜底：算出来的必须真是两色里更高的那个，不能只是「勉强达标」
  const best = Math.max(contrast(l, darkL), contrast(l, white));
  const pass = ratio >= MIN && Math.abs(best - ratio) < 1e-9;
  if (!pass) failed++;
  results.push({
    name: c.name,
    color: c.color,
    ink,
    min: Number(ratio.toFixed(2)),
    threshold: MIN,
    pass,
    why: pass ? undefined : ratio < MIN ? '低于 ' + MIN : '没取到更高的一侧',
  });
}

if (AS_JSON) {
  console.log(JSON.stringify({ mode: 'ink-on', cases: cases.length, results }, null, 2));
} else {
  console.log('世代徽章字色自检（深字 / 白字取高者，按小字线 ' + MIN + ':1 判）');
  for (const r of results) {
    console.log((r.pass ? '  PASS  ' : '  FAIL  ') + r.name.padEnd(26) + r.color.padEnd(9) + (r.ink === '#ffffff' ? '白字 ' : '深字 ') + (r.min ?? '-') + (r.why ? '  ← ' + r.why : ''));
  }
  const worst = results.filter((r) => typeof r.min === 'number').reduce((a, b) => (a.min <= b.min ? a : b), { min: Infinity, name: '-' });
  console.log('\n最低 ' + worst.min + '（' + worst.name + '），阈值 ' + MIN + '；失败 ' + failed + ' / ' + results.length);
}
process.exit(failed ? 1 : 0);