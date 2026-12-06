// 获取方式的枚举：收录日期卡与后台编辑面板共用这一份。
//
// 【为什么单独一个文件】两个消费方性质不同，放谁那儿都会被另一边拖进来：
//   * src/lib/song-data.ts 顶部 import 了 songs-version.json（JSON 导入），
//     Node 直接 import 时要处理导入属性；
//   * src/lib/song-admin.ts 要被 scripts/ci/check-song-edits.mjs 用 node 直接 import 跑断言，
//     必须保持零运行时依赖。
// 单独一个纯模块，两边都没有额外负担。
//
// 顺序 = 后台下拉与卡片的呈现顺序，主人 2026-12-06 给的原话顺序。改这里会同时改两处。
export const OBTAIN_WAYS = ['直接游玩', '解禁', '活动', '付费兑换'] as const;
export type ObtainWay = (typeof OBTAIN_WAYS)[number];
