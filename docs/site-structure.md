# Beyond ↑ JUBEAT · 网站层级结构

> 状态图例：**✅ 已上线** · **💭 待做**（含「规划中」与「候选」两类；v1.9.1 起未做的页面**不再挂导航**，没有死链）
> 生成依据：`src/pages/` 实际文件、`src/components/Header.astro:10` 导航、`src/data/data.json` 字段（生成物，2026-11-18 起不入库，`npm run data:pull` 拉回）、`README.md` 的下线说明、历史项目 `archive/legacy/jubeat-wiki-v2` 的页面清单。
> 日期：2026-10-21 立稿；2026-11-18 跟随仓库精简更新（docs 只留三份、`archive/` 不再入库、脚本目录精简）。

---

## 一、层级树

```
Beyond ↑ JUBEAT（https://wiki.byd-ub.top）
│
├─ ✅ 首页 /
│   ├─ Hero 主视觉（站标 / 4 张统计卡 / 15 宫格曲绘方块）
│   ├─ 最喜爱歌曲·投票浮标（左下角，仅首页；`components/VoteFloat.astro` + Base 的 showVote 开关，可关闭、按天记）
│   ├─ 世代主题切换（顶栏 #tswBtn → 主题弹层，套数取 THEMES.length，2026-11-04 为 17）
│   └─ 施工中占位（index.astro:15-21）
│
├─ ✅ 曲目 /songs/（2026-10-21 上线，v1.6.0；v1.7.0 起改 SSR 读 D1）
│   ├─ ✅ 日服 / 国际服 / 国服三卡切换（logo 上、名在下；国际服暂共用日服曲库）
│   ├─ ✅ 分区筛选（2026-10-24 改名：日服 授权/原创；国服 独占/KONAMI/原创/流行）+ 世代分组
│   ├─ ✅ 范围筛选 PICK UP / COMMON（2026-10-25 加，v1.20.0）：与「分区」**正交**的第二维，同一首歌可以既是原创又是 PICK UP，所以单独一组 chip、单独判定（`src/lib/song-view.ts` 的 `isPickUp()`），不并进 CATS、不参与 catOf。口径（主人原话）：「日服的 PICK UP 歌曲：bta 分区；国服的 PICK UP 歌曲：音乐魔方分区+Ave分区+解禁II歌曲」。**注意这两个「分区」指世代而不是 category 值**（国服 category 只有 独占/KONAMI/原创/流行）。实测：日服 1150 → PICK UP 142 / COMMON 1008；国服 523 → PICK UP 164 / COMMON 359。卡片写 `data-scope`，选 PICK UP 时卡上画「★ PICK UP」标记（世代页不画，但 data-scope 照写）
│   ├─ ✅ 搜索 + 筛选（2026-10-25 整合，v1.17.0）：搜索框留在工具条（按曲名/曲师/songId/定数即输即筛，debounce 160ms（2026-11-12 从 120ms 调到 160ms，快打只提交终值，中间态不进列表），匹配读卡片 data-*）；**范围 + 分区 + 排序 + 世代 + 曲师 + 难度档 + 定数区间全部收进「筛选」按钮展开的面板**（工具条只留服务器卡 / 搜索 / 筛选按钮），按钮显示「筛选 · N」角标提示有几项生效；排序七种（songId 升序（默认）/ songId 降序 / 定数高→低 / 低→高 / 曲名 A→Z / Z→A / 世代新→旧）只改 CSS order 不重排 DOM
│   ├─ ✅ 分段渲染（2026-11-02，v1.59.0，B 方案）：首屏只 SSR 渲染**前几个世代**（累计下限 100 / 上限 220 张，实测 311 张含两服），
│   │   其余世代先出**等高骨架**（GenSkeleton.astro，高度由 data-count 精确算出，CLS=0），
│   │   滚到附近（rootMargin 1200px）再请求 GET /songs/frag?srv=&gen= 拿**该段的 SSR 片段**替换骨架；
│   │   片段由同一个 GenBlock/SongCard 渲染，与首屏完全同构。筛选/搜索/排序命中时先 ensureAll() 把骨架全部换成真卡片再算
│   │   （否则命中数会漏），期间命中条显示「正在加载剩余 N 个世代」。
│   │   补拉期间与搜索打字中间态**不亮空态**（`lazyState === 1 || typing || 还有骨架块` 时抑制），
│   │   否则会先闪一下「没有找到符合条件的曲目」再被回来的结果顶掉（2026-11-12 修两轮）。
│   │   判据取「还有没有骨架块」而不是只看懒状态：片段失败时懒状态会先到 2 而骨架还在，
│   │   那时的 totalMine 同样是偏小的假值。同一条判据也用于命中条——补拉期间不报数（写「…」）、
│   │   不报耗时（写「正在加载剩余 N 个世代」），避免先给一个「匹配 0 首」的错读数。
│   │   补拉期间列表里出页内加载块（`#scLoading`，2026-11-13）：旋转环 + 「正在加载曲目…」，
│   │   只在「补拉中且当前零命中」时出现——那种情况下屏幕中间是一大片空白，需要给个看得见的动作。
│   │   命中条左侧的状态点**不**变成旋转环（同日主人：「空白处有加载动画之后，状态点可以不用变成旋转环了」），
│   │   同一个意思只留一处视觉；有结果时加载块不出现，补拉结束交给空态。
│   │   片段请求失败会在 300ms 后自动重试一次，仍失败才放弃（标记 data-fail 并隐藏该骨架）。
│   │   实测：HTML 1.74MB → 417KB、DOM 节点 24944 → 5586、CLS 0。
│   ├─ ✅ 无 JS 时只有首屏几个世代可见（其余是骨架块，不会自己展开）：这是分段渲染的代价，
│   │   旧版「无 JS 也完整可读」在 2026-11-02 之后不再成立——判据是渲染成本，取舍由主人拍板
│   ├─ ✅ 卡片区跳过链接 .sc-skip（Tab 第 9 位 → 直达列表锚点 #scList）
│   ├─ ✅ 数据来源：运行时查 Cloudflare D1（`beyond_jubeat` 绑定），1241 首走 `idx_songs_order` 覆盖索引；
│   │   页面 `prerender = false` 是本站两个 SSR 页之一（另一个是 /recent/）；isolate 内 60s 内存缓存 + 中间件两层边缘缓存（2026-11-02 起，见下）
│   │   边缘缓存 = **新鲜层 300s + 陈旧层 24h**（caches.default，key 只用 pathname、忽略查询串），
│   │   新鲜层过期时先吐旧 HTML、用 `ctx.waitUntil` 后台重渲一次；同一 isolate 内并发渲染共用一个 Promise（单飞）。
│   │   响应头 `x-jb-cache: HIT / STALE / MISS` 用于线上验收。目的：语义上完全保留 SSR，但并发尖峰不再同时跑 N 次 1683 卡的渲染
│   ├─ ✅ 曲目详情 /songs/[songId]/（2026-10-22 上线，v1.10.0；与 /songs/ 同为 SSR 查 D1）
│   │   ├─ ✅ 曲绘 / 曲名 / 作曲者 / 三档定数刻度条 / songId / 世代 / 分区 / 服务器 / BPM / 上线 / 解禁
│   │   ├─ ✅ 不存在的 id 在原 URL 回 404 状态 + noindex
│   │   ├─ 💭 Jubility 理论值
│   │   └─ 💭 上一首 / 下一首
│   │   ⤷ 谱面预览：v1.12.0 曾内嵌 ub.thregren.world 播放器（经 /ub-proxy 代理），v1.13.0 已整体下线
│   └─ ⛔ 世代筛选 /songs/gen/<slug>/（2026-10-23 上线，**2026-10-28 主人「这个页面不要」，已删**）
│       └─ 现在：世代只是 /songs/ 页内的分组块（GenBlock.astro），世代名是页内按钮、
│          点了滚到下一世代并循环，不改 URL。GEN_ORDER 的 slug 字段仍留着但无人读取。
│          （下面四条是删页前的形态，留作将来若要做世代页的参照）
│           ├─ 14 个世代各一页，slug 定在 src/lib/gens.ts 的 GEN_ORDER
│           ├─ 每页独立 title · description · canonical；面包屑回 /songs/；页尾「同服务器其他世代」内链
│           ├─ 未知 slug：原 URL 回 404 + noindex（不 302、不 500）
│           └─ /songs/ 的世代分组标题链到对应页
│
├─ ✅ Jubility 层级 /jubility/（2026-10-26 上线 v1.21.0、v1.22.0 加 PEACH；SSR 读 D1，与 /songs/ 同一套视图口径）
│   ├─ ✅ 服务器选项卡（日服 / 国服，按钮内直接显示该服理论值）
│   ├─ ✅ 理论值概览：TOTAL + COMMON / PICK UP 拆分 + PEACH / PRIME GOLD 两条阈值刻线（按曲库现算，无手工常数）
│   ├─ ✅ 12 档层级阶梯：区间 / 占理论值刻度 / 均分（分数线÷60）/ 可填槽位（60/60 才可达）
│   ├─ ✅ 公式与口径说明（单曲 jubility 公式、PICK UP 归属、PEACH 与 PRIME GOLD 两个自创档的规则）
│   └─ 💭 与曲目详情双向链接
│
├─ 🚧 Emblem /emblem/
│   └─ 💭 称号 / 徽章图鉴（数据尚未进入 data.json）
│
├─ 🚧 伙伴 /partners/
│   └─ 💭 伙伴系统资料（数据尚未进入 data.json）
│
├─ 🚧 成就 /achievements/
│   └─ 💭 成就 / 任务列表（数据尚未进入 data.json）
│
├─ ✅ 最近更改 /recent/（2026-10-23 改 SSR，v1.15.0 起为真实数据页）
│   ├─ ✅ 空状态（recent.astro:57-64，无数据时三行说明）
│   ├─ ✅ 变更列表（time / user / target / summary / before / after；SSR 读 D1 的 recent_changes）
│   └─ ✅ 前后差异折叠（原生 details/summary，无 JS 也能展开；长文本 overflow-wrap:anywhere）
│
├─ 🚧 关于 /about/
│   ├─ 💭 数据口径与来源
│   ├─ 💭 构建信息（BUILD_DATE / site.version）
│   └─ 💭 已知缺口说明
│
├─ ✅ 登录 /login/（2026-10-23 上线，v1.14.0）
│   ├─ ✅ 登录（邮箱 + 密码 + Turnstile 人机验证）
│   ├─ ✅ 注册 /register/（注册即得「玩家」身份）
│   ├─ 💭 找回密码（主人定：暂不做邮件，走站长手动重置）
│   └─ ✅ 账户设置 /account/（改昵称、改密、自荐维护者）
│
├─ ✅ 管理面板 /admin/（v1.14.0，仅维护者/站长可进）
│   ├─ ✅ 站长审批维护者自荐
│   └─ ✅ 曲目编辑 /admin/songs/（t4，维护者/站长）
│       ├─ ✅ 列表：按曲名/songId 搜索、世代与服务器筛选、分页（48/页），复用 /songs/ 的 .sc-* 卡片与 .sc-chip
│       ├─ ✅ 编辑页 /admin/songs/[songId]/：曲名/艺人/BPM/BSC·ADV·EXT 定数/解禁注/曲绘文件名
│       ├─ ✅ 写入端点 POST /api/admin/song-update（服务端复核 role，未登录 401 / 非维护者 403）
│       └─ ✅ 每次成功编辑写一条 recent_changes（字段照 db/schema.sql）
│
└─ ✅ 404 /404
    └─ 自定义「这里还没有铺路」页（404.astro:7-13）

────────────────────────────────────────────
以下为数据已具备、页面尚未规划的候选层级（💭）

├─ 💭 世代 /gens/               ← data.json 的 gen（15 项）、stat.gens
│   └─ 💭 世代详情 /gens/[gen]/ ← gen[].y 年份、gen[].n 曲数、gen[].rep 代表作
├─ 💭 定数分布 /charts/         ← data.json 的 dist（6 档）、dots（散点）、gen10 / gen105
├─ 💭 定数顶格 /top/            ← data.json 的 top（12 条）
├─ 💭 最近收录 /latest/         ← data.json 的 latest（12 条，含 addedAt）
├─ 💭 搜索 /search/             ← 需要构建期生成 search-index.json
├─ 💭 玩法与判定 /gameplay/     ← 沿用 v2 的「基础玩法与用语表」
├─ 💭 版本沿革 /versions/       ← 沿用 v2 的「版本阅读索引」
├─ 💭 隐藏曲充能 /unlock/       ← 沿用 v2 的「五个充能池」
├─ 💭 段位图鉴 /dans/           ← 沿用 v2 的「段位与练习入口」
├─ 💭 新手上路 /guide/          ← 沿用 v2 的「新手阅读指南」
└─ 💭 更新情报 /updates/        ← 沿用 v2 的「数据快照与更新记录」
```

---

## 二、当前导航实际指向

来源：`src/components/Header.astro` 的 `.nav-txt`（宽屏文字链）、`.nav-drawer`（窄屏抽屉）、`.nav-ico`（图标链）

| 位置 | 链接 | 目标 | 实际状态 |
| --- | --- | --- | --- |
| 文字链 1 | 曲目 | `/songs/` | ✅ 已上线 |
| 文字链 2 | 最近更改 | `/recent/` | ✅ 已上线 |
| 文字链 3 | 登录 / 昵称 | `/login/` / `/account/` | ✅ 已上线（v1.14.0，登录后显示昵称） |
| 文字链 4 | 管理 | `/admin/` | ✅ 维护者/站长可见 |
| 图标 1 | GitHub 仓库 | 外部仓库 | ✅ 外链 |
| 图标 2 | 最近更改 | `/recent/` | ✅ 窄屏专用入口 |
| 图标 3 | 登录 / 我的账户 | `/login/` / `/account/` | ✅ 窄屏登录入口 |

**结论（v1.9.1 起）**：导航只列真实存在的页面，**没有一条死链**。

Jubility / Emblem / 伙伴 / 成就 / 关于 / 登录 六条在 v1.9.0 及以前挂在顶栏，指向尚未实现的二级页、落进自定义 404。主人 2026-10-22 拍板「先砍死链，以后计划做再加回来」——这六条已从 `.nav-txt`、`.nav-drawer`、`.nav-ico` 三处一并撤下；页面做出来后再同步加回（宽屏 + 抽屉两处都要加）。

> 加新页规则：见记忆里的「导航三处」准则——宽屏 `.nav-txt` + 窄屏 `.nav-drawer` + `.nav-ico`，缺一处手机上进不去。

**抽屉的开合动画（2026-11-12 主人要求）**：`.nav-drawer` 原来用 `display:none ↔ flex` 硬切，display 不可过渡所以没有动画。现在常驻 `display:flex`，靠 `opacity` + `transform: translateY(-8px)` + `visibility` 收放（0.18s ease，与 `.tsw-pop`、`.acm-pop` 同一套）。`visibility` 的过渡延迟 0.18s：收起时等淡出走完再摘掉，展开时立刻可见；收起态必须 `visibility:hidden`——只写 `opacity:0` 的话抽屉里 5 条链接仍在 Tab 序列里。因为 visibility 的摘除要等淡出走完，收起那 180ms 里链接仍可能被 Tab 到，所以抽屉还带 `inert`：模板上默认就有，`set()` 里 `drawer.inert = !open`，收起的一瞬间子树即不可聚焦/不可点/对读屏隐藏（不支持 inert 的老浏览器只是设了个普通属性，仍由 visibility 兜底）。`prefers-reduced-motion` 下动画全部关掉。

---

## 三、层级与数据字段的对应关系

> 2026-11-18 起数据与代码分离：下表提到的 `data.json` 与全部 `src/data/*.json` 都是生成物，
> 已移出版本库、改存 R2 私有桶（`npm run data:pull` 拉回），仓库里只剩代码与 DDL。

| 页面层级 | 需要的字段 | 现状 |
| --- | --- | --- |
| 首页统计卡 | `stat.songs` `stat.charts` `stat.gens` `gen10` | ✅ 已有 |
| 首页曲绘方块 | `gen[].rep.cover` `gen[].k` | ✅ 已有 |
| 曲目列表 | D1 `songs` 表的全量字段（曲名 / 作曲 / 三档定数 / 曲绘 / 世代 / 分区 / 收录日期） | ✅ 已有（v1.7.0 起运行期读 D1，`src/lib/db.ts` 的 `getAllSongs`） |
| 曲目详情 | 同上 + `added_at_jp` / `added_at_cn` / `removed_at_*` / `obtain_*` + `unlock_note` | ✅ 已用上；谱面预览功能已于 v1.13.0 下线 |
| Jubility 理论值 | 定数 → 理论值映射表 | ❌ `data.json` 无此字段 |
| Emblem / 伙伴 / 成就 | — | ❌ `data.json` 无此字段 |
| 定数分布 | `dist` `dots` `gen105` | ✅ 已有（当前无页面消费） |
| 世代详情 | `gen[].y` `gen[].n` `gen[].rep` | ✅ 已有 |
| 最近更改 | `recent-changes.json` 的 `changes[]` | ✅ 结构已定，数组为空 |

---

## 四、与历史项目的层级对照

历史项目页面清单（`archive/legacy/jubeat-wiki-v2/src/pages/`）——`archive/` 自 2026-11-18 起不入库，本地无副本时从 git 历史取，可作为新站层级的参照：

| v2 页面 | 标题 | 新站对应 | 差异 |
| --- | --- | --- | --- |
| `index.astro` | 首页 | ✅ 首页 | 新版改成单屏 Hero + 主题切换 |
| `songs.astro` | 曲目库 | ✅ /songs/ | 已上线（三卡切换 + 分区筛选） |
| `songs/[songId].astro` | 曲目详情 | ✅ /songs/[songId]/ | 已上线（v1.10.0）；谱面预览 v1.13.0 下线 |
| `jubility.astro` | Jubility 层级 | ✅ /jubility/ | v1.21.0 上线，导航已加（排在曲目后） |
| `versions.astro` | 版本沿革 | 💭 /versions/ | 导航未列，候选 |
| `gameplay.astro` | 玩法与判定 | 💭 /gameplay/ | 导航未列，候选 |
| `unlock.astro` | 隐藏曲充能 | 💭 /unlock/ | 导航未列，候选 |
| `guide.astro` | 新手上路 | 💭 /guide/ | 导航未列，候选 |
| `dans.astro` | 段位图鉴 | 💭 /dans/ | 导航未列，候选 |
| `updates.astro` | 更新情报 | 💭 /updates/ | 导航未列，候选 |
| `about.astro` | 关于本站 | 💭 /about/ | 待实现，导航图标已撤 |
| `404.astro` | — | ✅ /404 | 已实现 |

**v2 有、新站导航没列的**：版本沿革 / 玩法与判定 / 隐藏曲充能 / 新手上路 / 段位图鉴 / 更新情报 —— 共 6 个页面在历史项目里存在，新站顶栏没有对应入口。是保留还是砍掉，需要主人拍板。

**新站有、v2 没有的**：世代主题切换（现 17 套，见 `src/lib/themes.ts`）、开屏 LOADING、最近更改、曲目库三卡切换、曲目页 SSR 读 D1。

**渲染架构（v1.7.0 起，v1.15.0 扩到多页）**：`output: 'static'` + `@astrojs/cloudflare` 适配器的混合渲染——没标 `prerender = false` 的页面照旧在构建期预渲染，产物进 `dist/client` 由 Workers Assets 直出；`/songs/`、`/songs/frag`、`/songs/[songId]/`、`/recent/` 与登录/账户/管理页进 Worker 脚本，请求时查 D1 再渲染。所以 `dist/client/songs/index.html` 与 `dist/client/recent/index.html` 都不存在，这是有意为之。

数据权威源分两份：曲库是 `data/jubeat.db`（本地 SQLite）→ `db/seed.sql` 重放进 D1；用户系统（users / sessions / oauth_accounts / role_requests）在 `db/migrate-users.sql`。**上线顺序必须先 `migrate-users.sql` 再 `seed.sql`**——seed 只含数据表的幂等 DDL，反序不会清空账号，但先建用户表才能让登录功能立刻可用；旧版 seed 曾内嵌 `DROP TABLE users`，重放会清账号，已在 t6 剥离。

---

## 五、建议的落地顺序

1. ~~**/songs/ 曲目库**~~ ✅ 已完成（v1.6.0；v1.7.0 改成读 D1 的 SSR）
2. ~~**/songs/[songId]/ 曲目详情**~~ ✅ 已完成（v1.10.0；谱面预览 v1.13.0 下线）
3. ~~**/jubility/**~~ ✅ 已完成（v1.21.0，数据从曲库现算，不进 `data.json`）
4. **/about/**（纯文案，成本最低，可先做）
5. **/login/**（需要后端，建议等 D1 + Workers 接入后再做）
6. **/emblem/ · /partners/ · /achievements/**（数据尚未整理，最后做）
