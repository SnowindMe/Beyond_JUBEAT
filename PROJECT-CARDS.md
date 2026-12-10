<!-- deep-ptc:project-cards v1 next=R8,F4,Q1,T15 -->
# Project cards

> Maintained by Deep PTC in DeepSeek Harness: edit in a Deep PTC conversation, view 特点卡片 / Project cards.
> User-approved settings guide this project. Features and requirements are records that can be checked and corrected.

## Beyond_JUBEAT 工作约定
<!-- card id=beyond-jubeat kind=setting category=conventions rev=2 updated=2026-11-30T23:06:54.198Z -->

- **R1** 站点是 Astro 7 + Cloudflare Workers + D1/R2，数据从 Excel 经 scripts/db 生成到 SQLite 再喂页面；不引入第二套框架或 ORM。
- **R2** 上线只走 git push origin main，Workers Builds 自动构建；不本地 wrangler deploy（要推就推，未推就说清「仅本地提交」）。
- **R3** 破坏性变更前先跑 npm run check（scripts/ci 全段自检，段数以 package.json 为准），改完再跑一遍；数据或 schema 改动要同步抽 Live D1 并给线上实测数字。
- **R4** UI 文案只显示中文，英文只用于需求理解与注释；视觉一律先量（getBoundingClientRect / getComputedStyle）再改。
- **R5** 发版必须有正文说明（docs/releases/v<ver>.md + Release 正文），`--generate-notes` 只当辅助。
- **R6** 技术细节写进 docs/ 对应主题文件，根 README 只当门面，不塞操作手册。
- **R7** 视觉与动效一律跟本站既有体系同源，不另立风格：颜色只用世代令牌（--acc/--acc2/--acc-ink/--ink/--ink2/--edge），深浅两主题都要成立；底板用 --glass + 1px --edge，圆角只用 --r/--r-md/--r-sm/--r-xs/--r-hair/--pill，数据走 --font-data，不写死色值和圆角。动效只动 opacity/transform 与颜色：交互反馈 0.16–0.20s，按压回弹 cubic-bezier(0.22,0.7,0.3,1)，入场/揭示 cubic-bezier(0.22,1,0.36,1) 且 ≤0.6s，错开 stagger 每项 30–60ms；不新增贝塞尔、不引入动画库。每条动画配 prefers-reduced-motion 关掉位移/缩放/持续循环，颜色过渡可留。列表类只对可见的前十几项做 stagger，其余随父级淡入。验收在 1440 与 390 两档实测时长与位移并报数，不以「看起来顺」结案。


## 已实现的功能
<!-- card id=features kind=features rev=2 updated=2026-12-01T00:45:45.384Z -->

- **F1** F: 谱面 JSON 走 CDN。详情页谱面由构建期拆分为 public/assets/diff/<songId>.json；线上返回 200 + CF-Cache-Status HIT + Cache-Control public,max-age=31536000,immutable。详情页用 ASSETS 绑定直读静态层，浏览器直连由 CF 静态层返回，不进 Worker（/assets/* 不在 run_worker_first）。旧谱靠 chartOf 的键数校验整档不画。
- **F2** F: 全站 a11y 回归护栏。check-contrast.mjs 增「顶栏当前页 (.top nav a.on)」18 主题断言，check-ink-on.mjs 覆盖 17 个世代底色的徽章字色取优；两者都做过反向验证（退回旧写法即 FAIL）。
- **F3** F: 触控目标 24px 底线。links-pill.is-gold 26px、au-link/rc-target/evt-go min 24px、foot-dsh 121x44；两档 14 页面复测命中区清单为空。（v1.73.0 撤浮标后 vf-a 换成 evt-go）


## Completed tasks / 已完成任务
<!-- card id=tasks kind=tasks rev=13 updated=2026-12-02T18:23:50.463Z -->

- **T6** [done] 首页与导航八条改版已发 v1.71.0 并上线：三枚按钮、Star 大按钮、游客头像、Jubeat相关改名与新增站点、README 致谢迁移、安装按钮下线；九段自检与 CI 全过，线上八项逐条实测通过。
- **T7** [done] 首页 logo 尺寸统一（槽高 1em、整图自居中、等比不裁）与模块留白统一（--sec-gap）已落地并推送 7466626；随后 U'nit 按 --wl-s 0.65 单独缩小推送 160e319。四档无溢出，自检全过。
- **T8** [done] 只调 U'nit 这一代的缩放，其余世代与整行对齐不变 — U'nit 字标按 --wl-s 0.65 单独缩小并推送 160e319，线上实测 281→182.7px，四档无溢出，其余世代不变。 (11/26)
- **T5** [done] 移动端标题行居中并放大字标（≤768px 档）：--wl-em 改 clamp(16px,4.6vw,24px)、.word-line min-width:0、.word-l 槽宽=图宽；390 档左右留白均 61.8px、字标 71.3→91.2、距简介 22px，桌面 1440 逐值不变。推送 3b701c3，线上实测通过。 (11/26)
- **T9** [done] 改动只落在 ≤768px 档，桌面 1440 及各代对齐、行宽现状不变 — 移动端标题行已居中、字标放大且不影响桌面，推送 3b701c3 并线上实测通过。 (11/26)
- **T10** [done] 修复 769–809px 档首页曲绘墙横向溢出：根因是 .word-line 的 min-width 把左栏钉死 473.4px（em×18.21），该段栏宽仅 396–436px。--wl-em 下限 26px→20px 后十三档与 14 世代全无溢出、1440 逐值不变。推送 bab51b1，线上五档实测通过。 (11/26)
- **T11** [done] jubeat.afx 是主人自己的动画文件，保留、不 commit — 工作区清理完成：根目录 114 个游离文件清到 15 个，释放 828MB，成片与动画源码留档，.gitignore 补忽略并推送 482ad45，九段自检全过。 (11/26)
- **T12** [done] 把 public/songs/ 里新增的三首 Jack大本 音源改名（按对应歌曲 id）后上传到 R2，作为 wiki — 三首 Jack大本 音源按 songId 改名上传 R2（audio-map 78→81、来源标 Jack大本），上游清单重跑，发 v1.72.2 上线并逐项实测通过 (12/01)
- **T13** [done] 后台改曲目改完刷新即生效：v1.72.4 落 song_overrides 覆盖层 + songs_eff 视图（只存被改过的列、视图用 json_type 判键存在、快照仍读基表当基线）；v1.72.5 把 song_rev 拼进 /songs* 与 /recent/ 的页面缓存 key 并改 max-age=0 must-revalidate。线上双向实测通过（写覆盖 MISS 即变、删覆盖 MISS 即回落、同 rev 回 HIT），两版均已发 Release。
- **T14** [done] 查清「往 D1 传了数据、网页刷新看不到、必须构建才生效」的完整机制并给出修法 — 覆盖层与页面缓存两跳都上了线，线上双向实测通过，v1.72.4/v1.72.5 已发 Release (12/03)
