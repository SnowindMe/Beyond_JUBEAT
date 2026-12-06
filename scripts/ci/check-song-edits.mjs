// CI 用：曲目编辑面板的规则与越权分支自检（不联网、不起 workerd）。
//   node scripts/ci/check-song-edits.mjs
//
// 为什么要有这个脚本：本地起不了 workerd（本地起不了 workerd 的来由见 docs/CONTEXT.md），
// 「越权分支返回 401/403」这种结论不能只靠 code review 说出来，得跑出来。
// 做法：src/lib/song-admin-server.ts 里不含任何 Astro / cloudflare:workers 依赖，
// 这里用 node:sqlite 造一个内存库冒充 D1，直接调 handleSongUpdate 断言返回值。
//
// 检查项：
//   1. 未登录（user=null）→ 401，且**完全没有**读表单、没有碰数据库
//   2. role=player → 403，同上
//   3. role=maintainer / owner → 放行并成功写入
//   4. 参数校验：定数 0–11、最多一位小数、空=NULL；标题/艺人长度上限；songId 必须存在
//   4b. 长押谱 has_hold 三态：1 / 0 / NULL 各自原样落库，NULL 不会被写成 0
//   5. recent_changes 的列名与顺序跟 db/schema.sql 完全一致
//   6. 覆盖层（2026-12-03）：写的是 song_overrides 而不是 songs；patch 只收差异列；
//      改回基表原样要删掉覆盖行。凡是「写完读回来」的地方一律读 songs_eff 视图——
//      页面的读路径就是 views，读基表会变成一条测不到东西的假断言。
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Windows 上动态 import 绝对路径必须先转成 file:// URL，否则被当成 'c:' 协议报错
const load = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const { handleSongUpdate } = await import(load('src/lib/song-admin-server.ts'));
const { LIMITS } = await import(load('src/lib/song-admin.ts'));

let failures = 0;
const ok = (name, cond, extra = '') => {
  if (cond) console.log('  PASS ' + name);
  else {
    failures++;
    console.error('  FAIL ' + name + (extra ? ' — ' + extra : ''));
  }
};

// ---------- 用 schema.sql 里真实的两张表起一个内存库 ----------
const schema = readFileSync(path.join(ROOT, 'db/schema.sql'), 'utf8');
const db = new DatabaseSync(':memory:');
// schema.sql 里有 users/sessions 等表的 DROP + CREATE，全文跑没问题；
// 只需要注意它是给 D1 的方言（都是标准 SQLite 语法）。
db.exec(schema);

db.prepare(
  `INSERT INTO songs (song_id, id_kind, title, artist, bpm, gen_name, server_jp, server_cn,
                      category, bsc, adv, ext, alt, cover, added_at_jp, added_at_cn, unlock_note, has_hold)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
).run(
  '80001015', 'official', 'アガット', 'Bazole', '190', 'beyond the Ave.', 1, 0,
  // 上线日期 2026-11-16 拆成 jp/cn 两列后，这里是日服曲，日期填 jp 列、cn 列留空
  '原创', 3.0, 7.0, 10.0, 1, 'id71588407.webp', '2024-03-01', null, '日服解禁池 #3',
  // has_hold 必须一并给：基表留空而 base 表单带 '1' 时，「没改长押」也会被算成一次差异，
  // patch 里就多一个 has_hold，把「覆盖层只存被改过的列」这条断言带崩。
  1
);

/** 最小 D1 替身：只实现 prepare/bind/first/all/run/batch */
const d1 = {
  prepare(sql) {
    let binds = [];
    const api = {
      bind(...vals) { binds = vals; return api; },
      async first() {
        const row = db.prepare(sql).get(...binds);
        return row ? { ...row } : null;
      },
      async all() { return { results: db.prepare(sql).all(...binds).map((r) => ({ ...r })) }; },
      async run() { return db.prepare(sql).run(...binds); },
    };
    return api;
  },
  async batch(stmts) {
    // D1 的 batch 是同一事务顺序执行；这里用 BEGIN/COMMIT 还原同一语义
    db.exec('BEGIN');
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  },
};

const form = (pairs) => ({ get: (k) => (k in pairs ? pairs[k] : null) });

const base = {
  song_id: '80001015',
  title: 'アガット',
  artist: 'Bazole',
  bpm: '190',
  bsc: '3',
  adv: '7',
  ext: '10',
  unlock: '日服解禁池 #3',
  cover: 'id71588407.webp',
  has_hold: '1',
  // 【2026-12-06 收录日期卡】四格一直是空：基表这里也是 NULL，两边相等 = 没有差异，
  // 「只存被改过的列」那些断言不受影响。要测它们时用 {...base, ...} 单独给值。
  removed_jp: '',
  removed_cn: '',
  obtain_jp: '',
  obtain_cn: '',
};

const run = (opts) =>
  handleSongUpdate({
    user: opts.user,
    db: opts.db === undefined ? d1 : opts.db,
    readForm: opts.readForm ?? (async () => form(opts.form ?? base)),
    wantsJson: opts.wantsJson ?? true,
    now: '2026-10-23T12:00:00.000Z',
  });

// ---------- 1/2. 越权分支 ----------
console.log('[越权分支]');
{
  let formRead = false;
  const res = await handleSongUpdate({
    user: null,
    db: d1,
    readForm: async () => { formRead = true; return form(base); },
    wantsJson: true,
    now: '2026-10-23T12:00:00.000Z',
  });
  ok('未登录 → 401', res.status === 401, 'got ' + res.status);
  ok('未登录 → 不解析请求体', formRead === false);
}
{
  let formRead = false;
  const player = { id: 'u1', name: '路人', role: 'player' };
  const res = await handleSongUpdate({
    user: player,
    db: d1,
    readForm: async () => { formRead = true; return form(base); },
    wantsJson: true,
    now: '2026-10-23T12:00:00.000Z',
  });
  ok('玩家 → 403', res.status === 403, 'got ' + res.status);
  ok('玩家 → 不解析请求体', formRead === false);
}
{
  // 越权且 db 缺失：仍要回 401/403，不能先撞上 500
  const res = await run({ user: { id: 'u1', name: '路人', role: 'player' }, db: undefined });
  ok('玩家 + 无 D1 → 403（复核先于取库）', res.status === 403, 'got ' + res.status);
}
{
  // 浏览器表单（非 JSON）未登录：**不再回 401 纯文本，而是 303 跳登录页并带回跳目标**。
  // 为什么翻过来：浏览器里一屏「请先登录」纯文本没有链接、没有返回，用户只能改地址栏，
  // 而他刚填的编辑内容已经丢了。跳登录页至少能原路回来重填。
  // 越权证据没有被削弱 —— 它由下面那条 JSON 断言和上面「未登录 → 401 + JSON」共同守着。
  const res = await run({ user: null, wantsJson: false });
  ok(
    '未登录 + 表单提交 → 303 跳登录页',
    res.status === 303 && /^\/login\/\?next=/.test(res.location ?? ''),
    'got ' + res.status + ' ' + (res.location ?? '')
  );
}
{
  // 同一个人换成 JSON 调用（curl / fetch）：仍要拿到 401，验收命令靠这条。
  const res = await run({ user: null, wantsJson: true });
  ok('未登录 + JSON 提交 → 401', res.status === 401, 'got ' + res.status);
  ok(
    '未登录 + JSON → body 含 error: unauthorized',
    res.json?.ok === false && res.json?.error === 'unauthorized',
    JSON.stringify(res.json)
  );
}
{
  // 已登录但没权限（role=player）用浏览器表单提交：同样跳转，去列表页并带错误码，
  // 不给人一屏 403 纯文本。口径与 /api/admin/decide 一致（它也跳 ?e=no-permission）。
  const res = await run({ user: { id: 'u1', name: '路人', role: 'player' }, wantsJson: false });
  ok(
    '玩家 + 表单提交 → 303 跳列表并带 no-permission',
    res.status === 303 && (res.location ?? '').includes('e=no-permission'),
    'got ' + res.status + ' ' + (res.location ?? '')
  );
}
{
  const before = db.prepare('SELECT COUNT(*) AS n FROM recent_changes').get().n;
  const res = await run({ user: { id: 'u1', name: '路人', role: 'player' } });
  const after = db.prepare('SELECT COUNT(*) AS n FROM recent_changes').get().n;
  ok('越权请求没有写 recent_changes', before === after, before + ' -> ' + after);
}

// ---------- 3. 放行 ----------
console.log('[放行路径]');
{
  const res = await run({
    user: { id: 'u2', name: '维护者甲', role: 'maintainer' },
    form: { ...base, ext: '10.6', unlock: '日服解禁池 #4' },
  });
  ok('维护者 → 303 且带 ok=saved', res.status === 303 && /ok=saved/.test(res.location ?? ''), res.location);

  const row = db.prepare('SELECT ext, unlock_note FROM songs_eff WHERE song_id = ?').get('80001015');
  ok('视图已透出新值', row.ext === 10.6 && row.unlock_note === '日服解禁池 #4', JSON.stringify(row));

  // 覆盖层只该有「与基表不同」的那两列，不能把整行字段一股脑抄进去
  const ov = db.prepare('SELECT patch FROM song_overrides WHERE song_id = ?').get('80001015');
  const patch = JSON.parse(ov?.patch ?? '{}');
  ok('覆盖层只存差异列', Object.keys(patch).sort().join(',') === 'ext,unlock_note', ov?.patch ?? '(无覆盖行)');
  // 基表本身不许被写：页面读的是视图，基表一动下次构建会把改动抄进 JSON，就掩盖了覆盖层的存在
  const raw = db.prepare('SELECT ext FROM songs WHERE song_id = ?').get('80001015');
  ok('基表 songs 保持原值不动', raw.ext === 10, String(raw.ext));
}
{
  const rows = db.prepare('SELECT * FROM recent_changes ORDER BY change_id DESC').all();
  ok('recent_changes 有一条记录', rows.length === 1, 'n=' + rows.length);
  const r = rows[0] ?? {};
  const cols = Object.keys(r).join(',');
  ok(
    'recent_changes 列与 schema 完全对齐',
    cols === 'change_id,changed_at,user,target_label,target_href,summary,before_text,after_text',
    cols
  );
  ok('changed_at 是 ISO', r.changed_at === '2026-10-23T12:00:00.000Z', String(r.changed_at));
  ok('user = 编辑者昵称', r.user === '维护者甲', String(r.user));
  ok('target_href 指向曲目详情', r.target_href === '/songs/80001015/', String(r.target_href));
  ok('summary 列出改动项', /EXT 定数/.test(r.summary) && /解禁注/.test(r.summary), String(r.summary));
  ok('before/after 都带改前改后', r.before_text.includes('10') && r.after_text.includes('10.6'),
    r.before_text + ' | ' + r.after_text);
  ok('改前文本不含未改动字段', !/曲名/.test(r.before_text), String(r.before_text));
}
// 把这一首彻底恢复成 base 的原样：基表值回填 + 清掉覆盖行，供「没有改动」用例使用。
// 只回填基表是不够的——覆盖行还在，视图就仍是被改过的值。
const resetSong = () => {
  db.prepare('DELETE FROM song_overrides WHERE song_id = ?').run('80001015');
  db.prepare(
    `UPDATE songs SET title = ?, artist = ?, bpm = ?, bsc = ?, adv = ?, ext = ?,
       unlock_note = ?, cover = ?, has_hold = 1,
       removed_at_jp = NULL, removed_at_cn = NULL, obtain_jp = NULL, obtain_cn = NULL
     WHERE song_id = ?`
  ).run(base.title, base.artist, base.bpm, 3, 7, 10, base.unlock, base.cover, '80001015');
};
{
  resetSong();
  const n = db.prepare('SELECT COUNT(*) AS n FROM recent_changes').get().n;
  const res = await run({ user: { id: 'u2', name: '维护者甲', role: 'maintainer' } });
  const n2 = db.prepare('SELECT COUNT(*) AS n FROM recent_changes').get().n;
  ok('没有改动 → 不写记录', res.status === 303 && /ok=nochange/.test(res.location ?? '') && n === n2,
    res.location + ' n=' + n + '->' + n2);
}
{
  const res = await run({
    user: { id: 'u3', name: '站长', role: 'owner' },
    form: { ...base, bsc: '', adv: '', ext: '', title: 'アガット' },
  });
  const row = db.prepare('SELECT bsc, adv, ext FROM songs_eff WHERE song_id = ?').get('80001015');
  ok('站长可编辑（role=owner 放行）', res.status === 303, res.status + ' ' + res.location);
  ok('定数留空 → NULL', row.bsc === null && row.adv === null && row.ext === null, JSON.stringify(row));
  // 还原，供后面的校验用例使用
  await run({ user: { id: 'u3', name: '站长', role: 'owner' }, form: { ...base, unlock: '日服解禁池 #4' } });
}

// ---------- 4. 参数校验 ----------
console.log('[参数校验]');
const badCases = [
  ['定数两位小数', { ext: '10.55' }, 'bad-diff'],
  ['定数超过 11', { ext: '11.1' }, 'bad-diff'],
  ['定数负数', { ext: '-1' }, 'bad-diff'],
  ['定数非数字', { ext: '十点六' }, 'bad-diff'],
  ['曲名空', { title: '   ' }, 'bad-title'],
  ['曲名超长', { title: 'x'.repeat(LIMITS.title + 1) }, 'bad-title'],
  ['艺人超长', { artist: 'x'.repeat(LIMITS.artist + 1) }, 'bad-artist'],
  ['BPM 超长', { bpm: 'x'.repeat(LIMITS.bpm + 1) }, 'bad-bpm'],
  ['解禁注超长', { unlock: 'x'.repeat(LIMITS.unlock + 1) }, 'bad-unlock'],
  ['曲绘带路径', { cover: '../etc/passwd' }, 'bad-cover'],
  ['曲绘扩展名不对', { cover: 'evil.exe' }, 'bad-cover'],
  ['songId 形状不对', { song_id: '../../x' }, 'bad-song-id'],
];
for (const [name, patch, code] of badCases) {
  const res = await run({
    user: { id: 'u2', name: '维护者甲', role: 'maintainer' },
    form: { ...base, ...patch },
  });
  ok(name + ' → ' + code, res.status === 303 && (res.location ?? '').includes('e=' + code), res.location);
}
{
  const res = await run({
    user: { id: 'u2', name: '维护者甲', role: 'maintainer' },
    form: { ...base, song_id: '99999999', title: '不存在的曲' },
  });
  ok('songId 不存在 → not-found', res.status === 303 && (res.location ?? '').includes('e=not-found'), res.location);
}
{
  // 边界值：0 与 11 都要收
  const res = await run({
    user: { id: 'u2', name: '维护者甲', role: 'maintainer' },
    form: { ...base, bsc: '0', ext: '11' },
  });
  const row = db.prepare('SELECT bsc, ext FROM songs_eff WHERE song_id = ?').get('80001015');
  ok('定数边界 0 与 11 可写入', res.status === 303 && row.bsc === 0 && row.ext === 11,
    JSON.stringify(row) + ' ' + res.location);
}

// ---------- 4b. 长押谱三态（alt 与它无关，别混） ----------
console.log('[长押谱三态]');
{
  // setHold 直接改基表：模拟「数据重灌」，顺带清覆盖行，等于把起点摆成确定值
  const setHold = (v) => {
    db.prepare('DELETE FROM song_overrides WHERE song_id = ?').run('80001015');
    db.prepare('UPDATE songs SET has_hold = ? WHERE song_id = ?').run(v, '80001015');
  };
  const holdOf = () => db.prepare('SELECT has_hold FROM songs_eff WHERE song_id = ?').get('80001015').has_hold;
  const owner = { id: 'u3', name: '站长', role: 'owner' };

  setHold(1);
  await run({ user: owner, form: { ...base, has_hold: '0' } });
  ok('选「否」→ 落库 0（不是 NULL）', holdOf() === 0, String(holdOf()));

  // 从 0 改回未知：这是最容易丢的那条路径——如果解析用 Boolean/String，
  // 空值会被当成 0，于是「改成不知道」静默失败。
  setHold(0);
  await run({ user: owner, form: { ...base, has_hold: '' } });
  ok('选「未知」→ 落库 NULL（不是 0）', holdOf() === null, String(holdOf()));

  setHold(null);
  await run({ user: owner, form: { ...base, has_hold: '1' } });
  ok('选「是」→ 落库 1', holdOf() === 1, String(holdOf()));

  // 认不出的值要挡下来，不能让库收一个 2
  setHold(1);
  const res = await run({ user: owner, form: { ...base, has_hold: '2' } });
  ok('取值不是 0/1/空 → bad-hold', (res.location ?? '').includes('e=bad-hold'), res.location);
  ok('坏值没写库', holdOf() === 1, String(holdOf()));

  // 长押改动必须进最近更改，否则等于悄悄改数据
  const rows = db.prepare('SELECT summary, before_text, after_text FROM recent_changes ORDER BY change_id DESC').all();
  ok('长押改动写进最近更改（摘要含字段名）', /长押谱/.test(String(rows[0]?.summary ?? '')), String(rows[0]?.summary));
  // 未知 ↔ 是 的改前改后要读得出差别：两者都写成 0/1 或都写成「—」就白记了
  ok('改前改后带得出三态文案', /长押谱：未知/.test(String(rows[0]?.before_text ?? '')), String(rows[0]?.before_text));
  ok('改后文案是「是」', /长押谱：是/.test(String(rows[0]?.after_text ?? '')), String(rows[0]?.after_text));
  setHold(1);
}

// ---------- 4d. 收录日期卡四列（2026-12-06 主人「歌曲详情页左边可以做个收录日期卡」） ----------
console.log('[收录日期卡]');
{
  const owner = { id: 'u3', name: '站长', role: 'owner' };
  // 每条坏值用例前都回到「四格全空」的确定起点：只在第一轮清一次的话，
  // 后面几条的「库没被写脏」会一直看着上一轮留下的值，永远判不准。
  const recOf = () =>
    db.prepare('SELECT removed_at_jp, removed_at_cn, obtain_jp, obtain_cn FROM songs_eff WHERE song_id = ?')
      .get('80001015');
  const patchOfRec = () =>
    JSON.parse(db.prepare('SELECT patch FROM song_overrides WHERE song_id = ?').get('80001015')?.patch ?? 'null');

  resetSong();

  // ① 正常写入：两服各填一格，值要原样穿过视图
  await run({
    user: owner,
    form: { ...base, removed_jp: '2026-03-01', obtain_cn: '付费兑换' },
  });
  let row = recOf();
  ok('移除日按 YYYY-MM-DD 落库', row.removed_at_jp === '2026-03-01', JSON.stringify(row));
  ok('获取方式按枚举原词落库', row.obtain_cn === '付费兑换', JSON.stringify(row));
  // 另一服没填的必须仍是 NULL，不能被写成空串
  ok('没填的那两格仍是 NULL', row.removed_at_cn === null && row.obtain_jp === null, JSON.stringify(row));

  // ② 四格能够被清空：清空 = 回落到基表值（这里是 NULL），覆盖行整个删掉，
  //    视图跟着回落到 NULL。清空与「没填过」在页面上是同一件事，库里也不该留下空 patch。
  await run({ user: owner, form: base });
  const clearedRow = recOf();
  const clearedPatch = patchOfRec();
  ok('四格清空后视图回落到 NULL',
    clearedRow.removed_at_jp === null && clearedRow.obtain_cn === null, JSON.stringify(clearedRow));
  ok('四格清空后覆盖行被删（不留空 patch）',
    db.prepare('SELECT 1 FROM song_overrides WHERE song_id = ?').get('80001015') === undefined,
    JSON.stringify(clearedPatch));

  // ③ 坏值一律拦下，且**不写库**（写了一半再报错比直接拒更糟）
  const badRec = [
    ['日期格式 2026/12/6', { removed_jp: '2026/12/6' }, 'bad-date'],
    ['日期是空的月日 2026-02-30', { removed_cn: '2026-02-30' }, 'bad-date'],
    ['日期缺位 2026-1-1', { removed_jp: '2026-1-1' }, 'bad-date'],
    ['获取方式不在枚举里', { obtain_jp: '抽卡' }, 'bad-obtain'],
  ];
  for (const [name, patch, code] of badRec) {
    resetSong();
    const res = await run({ user: owner, form: { ...base, ...patch } });
    ok(name + ' → ' + code, (res.location ?? '').includes('e=' + code), res.location);
    const after = recOf();
    ok(name + ' → 库没被写脏',
      after.removed_at_jp === null && after.removed_at_cn === null && after.obtain_jp === null,
      JSON.stringify(after));
  }

  // ④ 边界：闰日要收（2026-02-30 被拒不代表 02-29 也该被拒）
  await run({ user: owner, form: { ...base, removed_jp: '2028-02-29' } });
  ok('闰日 2028-02-29 可写入', recOf().removed_at_jp === '2028-02-29', JSON.stringify(recOf()));

  // ⑤ 四个枚举值全都要收（CHECK 与 parseObtain 用的是同一份清单，漏一个会被库先挡）
  for (const way of ['直接游玩', '解禁', '活动', '付费兑换']) {
    const res = await run({ user: owner, form: { ...base, obtain_jp: way } });
    ok('获取方式「' + way + '」可写入',
      (res.location ?? '').includes('ok=saved') && recOf().obtain_jp === way, res.location);
  }

  // ⑥ 改动要进最近更改，摘要里是中文标签而不是列名
  const last = db.prepare('SELECT summary, before_text, after_text FROM recent_changes ORDER BY change_id DESC').get();
  ok('收录格改动写进最近更改', /日服获取方式/.test(String(last?.summary ?? '')), String(last?.summary));
  ok('改前改后都带得出来',
    /日服获取方式：/.test(String(last?.before_text ?? '')) && /日服获取方式：/.test(String(last?.after_text ?? '')),
    String(last?.before_text) + ' | ' + String(last?.after_text));

  resetSong();
}

// ---------- 4c. 覆盖层语义 ----------
console.log('[覆盖层]');
{
  const owner = { id: 'u3', name: '站长', role: 'owner' };
  const patchOf = () =>
    JSON.parse(db.prepare('SELECT patch FROM song_overrides WHERE song_id = ?').get('80001015')?.patch ?? 'null');
  const eff = () => db.prepare('SELECT title, artist, ext FROM songs_eff WHERE song_id = ?').get('80001015');

  resetSong();

  // ① 单列改动：覆盖行里只该出现这一列
  await run({ user: owner, form: { ...base, artist: 'Bazole feat. 某人' } });
  ok('改一列 → 覆盖行只含这一列', JSON.stringify(patchOf()) === '{"artist":"Bazole feat. 某人"}',
    JSON.stringify(patchOf()));
  ok('视图透出改后的艺人', eff().artist === 'Bazole feat. 某人', String(eff().artist));

  // ② 再改一列：两列都在（第二列不能把第一列顶掉）
  await run({ user: owner, form: { ...base, artist: 'Bazole feat. 某人', unlock: '日服解禁池 #5' } });
  ok('改第二列 → 第一列仍在补丁里',
    Object.keys(patchOf()).sort().join(',') === 'artist,unlock_note', JSON.stringify(patchOf()));

  // ③ 把第一列改回基表原值：该列的键必须消失，但整行覆盖不能消（第二列还在）
  await run({ user: owner, form: { ...base, unlock: '日服解禁池 #5' } });
  ok('改回基表原值 → 该列键消失', !('artist' in patchOf()), JSON.stringify(patchOf()));
  ok('其它覆盖列不受影响', patchOf().unlock_note === '日服解禁池 #5', JSON.stringify(patchOf()));
  ok('视图回落到基表艺人', eff().artist === 'Bazole', String(eff().artist));

  // ④ 全部改回基表原值：整行覆盖删除，而不是留一条空 patch
  await run({ user: owner, form: base });
  ok('全部改回原样 → 覆盖行删除', db.prepare('SELECT 1 FROM song_overrides WHERE song_id = ?').get('80001015') === undefined);
  const back = eff();
  ok('视图完全回落到基表值', back.title === base.title && back.artist === base.artist && back.ext === 10,
    JSON.stringify(back));

  // ⑤ 覆盖成 NULL 与「没覆盖」必须能区分：把基表有值的列覆盖成空，
  //    视图要出 NULL，而不是被 COALESCE 兜回原值
  await run({ user: owner, form: { ...base, artist: '' } });
  ok('覆盖成 NULL → 视图出 NULL（没被兜回原值）', eff().artist === null, String(eff().artist));
  resetSong();

  // ⑥ 孤儿覆盖行：表故意不加外键（seed 里有 DELETE FROM songs，带了外键就得 CASCADE，
  //    重灌一次把真人编辑全清空）。代价是可能留下指向已删曲目的行，视图是 LEFT JOIN
  //    所以不影响页面——但要能查得出来，否则库里会悄悄积攒无主行。
  //    再造一次基表原样运行，确认正常保存不会误留孤儿。
  await run({ user: owner, form: { ...base, artist: '孤儿测试' } });
  const before = db.prepare('SELECT COUNT(*) n FROM song_overrides').get().n;
  db.prepare('DELETE FROM songs WHERE song_id = ?').run('80001015');
  const orphan = db.prepare(
    'SELECT COUNT(*) n FROM song_overrides o LEFT JOIN songs s ON s.song_id = o.song_id WHERE s.song_id IS NULL'
  ).get().n;
  ok('删掉基表行后能查出孤儿覆盖行', orphan === 1, String(orphan) + ' / 覆盖行 ' + before);
  ok('孤儿行不参与视图（LEFT JOIN 不会凭空多行）',
    db.prepare('SELECT COUNT(*) n FROM songs_eff WHERE song_id = ?').get('80001015').n === 0);
  // 复原：把基表行插回去，覆盖行应重新生效（证明孤儿只是暂时无主，不是坏了）
  db.prepare('INSERT INTO songs (song_id, id_kind, gen_name, server_jp, server_cn, category, bsc, adv, ext, title, artist, has_hold) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('80001015', 'official', 'g', 1, 0, 'c', 3, 7, 10, base.title, base.artist, 1);
  ok('基表行回来后覆盖重新生效', eff().artist === '孤儿测试', String(eff().artist));
  resetSong();
}

// ---------- 5. 表单模板的防护不能当防线 ----------
console.log('[防线口径]');
{
  // 直接构造 POST（不带任何页面上下文）也必须被拦：这里模拟一个裸请求
  const res = await handleSongUpdate({
    user: { id: 'u9', name: '玩家乙', role: 'player' },
    db: d1,
    readForm: async () => form({ ...base, ext: '11' }),
    wantsJson: false,
    now: '2026-10-23T12:00:00.000Z',
  });
  // 这个用例要证明的是「防线在服务端、与页面无关」，不是某个具体状态码。
  // 按新口径：浏览器表单（wantsJson=false）-> 303 跳转；JSON -> 403。
  // 两种都必须在**进入业务逻辑之前**就被拦下（连表单都没解析）。
  ok(
    '裸 POST（player、表单）→ 303 跳转，与页面无关',
    res.status === 303 && typeof res.location === 'string',
    String(res.status) + ' ' + (res.location ?? '')
  );
}
{
  // 同一场景换成 JSON 调用：403 + body 结构（状态码之外还要验 body，否则 body 变了抓不到）。
  const res = await handleSongUpdate({
    user: { id: 'u9', name: '玩家乙', role: 'player' },
    db: d1,
    readForm: async () => form({ ...base, ext: '11' }),
    wantsJson: true,
    now: '2026-10-23T12:00:00.000Z',
  });
  ok(
    '裸 POST（player、JSON）→ 403 + body error=forbidden',
    res.status === 403 && res.json?.ok === false && res.json?.error === 'forbidden',
    String(res.status) + ' ' + JSON.stringify(res.json)
  );
}

console.log(
  failures === 0
    ? '曲目编辑校验通过：越权（表单 303 跳转 / JSON 401·403）、参数规则、recent_changes 列名全部符合预期'
    : '曲目编辑校验失败：' + failures + ' 项'
);
if (failures) process.exit(1);
