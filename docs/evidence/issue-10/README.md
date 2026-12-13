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

| 文件 | 代码 | 画面 | 说明 |
|---|---|---|---|
| `before-running.png` | 基线 `8d626df`（main / stable worktree） | 会话栏「空闲 · 1」 | 会话实际在跑（左侧栏运行中），挂上时不传 state 就固定成 idle；旧的 `/sessionbar` 不读 Host 的 `running`。 |
| `after-running.png` | 本 PR（fix 分支） | 会话栏「在跑 · 1」 | 同一流程、同一时刻；`/sessionbar` 每次读 Host 会话列表派生 `liveRunning`，挂上立即进「在跑」。 |
| `after-idle.png` | 本 PR | 会话栏「空闲 · 1」 | turn 结束后不点「刷新」，页面自己回到「空闲」。 |
| `before-still-idle-after-turn.png` | 基线 `8d626df` | 仍是「空闲 · 1」 | turn 结束 22 秒后仍然没有变化：旧页面不会自己刷新会话栏（用户必须点「刷新」）。 |

浏览器断言脚本：`scripts/_gg-sessionbar-browser.mjs`（同一流程，断言挂上即在跑
≤5s、跑完自动回空闲、另一标签页开始跑 ≤5s、`document.hidden` 时零请求、
同一时刻最多 1 个在途 `/sessionbar`、轮询期间 `/today`/`/graphs`/任务板零请求）。
