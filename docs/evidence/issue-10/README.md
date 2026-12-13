# Issue #10 前/后证据

同一个一次性 profile（按 `AGENTS.md` 起的独立实例，不碰正在用的 DSH）、
1600×1000、默认主题、同一套操作。`scripts/smoke-llm.mjs` 用
`GG_SMOKE_DELAY_MS=20000` 让一个 turn 真的跑 20 秒，这样截图时会话确实在
running（左侧栏可见运行中/刚活动）。

操作（前后一致）：

1. 新建会话，发一条消息，turn 开始跑；
2. 立刻从「主线 → 今日」的「＋ 加入会话」把它挂到任务「写一封说明」上，
   不传任何 state；
3. 挂上约 1.6 秒后截图。

截图已改为 GitHub 附件，见
[issue #10 的证据评论](https://github.com/openoooooo/goal-attention-focus/issues/10#issuecomment-7671615107)；
仓库里不再保留图片文件。四张图仍是上面的流程与前后对照。

浏览器断言脚本：`scripts/_gg-sessionbar-browser.mjs`（同一流程，断言挂上即在跑
≤5s、跑完自动回空闲、另一标签页开始跑 ≤5s、`document.hidden` 时零请求、
同一时刻最多 1 个在途 `/sessionbar`、轮询期间 `/today`/`/graphs`/任务板零请求）。
