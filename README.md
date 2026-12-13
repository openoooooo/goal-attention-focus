# dsh-goal-graph（v0.1 骨架）

DSH 本地插件：**图 / 任务树 / 依赖 / 执行者**。侧栏入口叫「主线」，整页应用。

> 产品契约以 [`docs/HANDOFF.md`](docs/HANDOFF.md) 为准。这一份只讲**代码怎么长成现在这样**、
> 以及**下一轮从哪里接**。

---

## 1. 目录

```
dsh-goal-graph/
├── package.json          dsh.bundle（Host 补丁）+ dsh.client（浏览器半边）+ engines.dsh
├── cordis.patch.yml      插入 Host 行 `goal-graph`
├── index.mjs             Host 入口：开四个 domain、建服务、挂 /goal-graph/api、注册 agent 工具
├── host/
│   ├── deps.mjs          从 DSH 安装里取 zod 与 storage-domain（插件不声明这两个依赖）
│   ├── domains.mjs       三个 domain 的 zod 表定义
│   ├── domains-days.mjs  `days`（一天一句复盘 / 上次回看）
│   ├── service.mjs       图/任务/依赖/事件的全部规则（不碰 HTTP）
│   ├── focus.mjs         今日有序列表
│   ├── receipts.mjs      回执与人的四个判断
│   ├── sessionbar.mjs    会话栏分组（等你 / 在跑 / 空闲）
│   ├── delegate.mjs      上下文包 + 建会话 + 投递 + 挂载
│   ├── park.mjs          分支暂停 / 恢复
│   ├── tools.mjs         agent 的五个工具（默认不注册）
│   ├── tool-registrar.mjs 注册入口 `registerTaskTools`（整机开关或绑给指定 agent）
│   ├── executors.mjs     执行者挂载、会话选择器、会话摘要
│   ├── routes.mjs        JSON 路由（只解析与分发）
│   └── util.mjs          id、本地日、lexo sortKey、ApiError
├── client.js             浏览器半边：侧栏入口 + 整页（原生 ModuleLoader 工厂）
├── locale/{zh,en}.json   meta.title / meta.description / meta.detail
├── docs/
│   ├── DETAIL.md         插件详情页（Plugin Manager 里显示的说明）
│   ├── AGENT-TOOLS.md    五个任务工具怎么打开 / 怎么绑给一个 agent
│   └── V0.1-PROGRESS.md  本轮做了什么、怎么验的、没做什么
├── test/*.test.mjs       node --test，纯逻辑，不需要 DSH
└── scripts/              在验证 profile 里跑的 Playwright 脚本
```

## 2. 运行方式

| 层 | 机制 |
|---|---|
| Host | `export const inject = ['storageDomain']`；`ctx.storageDomain.open()` 打开三个 domain；`ctx.inject(['webServer'])` 注册路由；`ctx.inject(['sessionController'])` / `['workspaceRegistry']` 拿会话与工作区（可选能力，缺失时只降级，不阻挡插件启动） |
| 浏览器 | `window.__ModuleLoader__.load({ id: '@local/dsh-goal-graph', factory })`，返回 `{ inject: ['slots', 'uiWorkspace'], apply }` |
| 侧栏 | `sidebar.panellist` 注册一条，id = 主面板 key = `goal-graph` |
| 整页 | `main` keyed slot，key = `goal-graph`；四个视图：今日 / 结构树 / 依赖 / 收集箱。**今日**是工作台：中间有序列表 + 候选，右侧常驻会话栏，任务抽屉以浮层叠在右边（不切视图） |
| 会话菜单 | `sidebar.workspaces.session.menu.item` 注册「加入任务…」，一键预选会话并打开挂载弹窗（见 §5.2） |
| 会话读取 | `sessionController.list()` 摘要 + `sessionQuery.readTitle()` 标题（调用时取，不捕获） |
| 数据 | `/goal-graph/api/*`（`auth: 'required'`，只对本人开放） |

安装到 profile（本轮用的就是这个方式，不需要 `plugin_manager` 工具）：

```bash
cd "$DSH_PROFILE_DIR"        # 新开的验证 profile
pnpm add /home/zzz/dsh_plugin/dsh-goal-graph
# package.json 的 dsh.profile.bundles 里加上 "@local/dsh-goal-graph"
```

> **坑**：`dsh plugin --profile … add` 在 workspace 根目录（profile 自己的 `package.json`
> 就是 workspace 包）下会把 `link:` 装成自引用链接，插件解析失败。用 `pnpm add <绝对路径>`。

## 3. 数据（三个 domain）

| domain | 表 | 说明 |
|---|---|---|
| `maingraph_core` | `graphs` / `tasks` / `task_links` | 图、任务（唯一主父）、依赖边 |
| `maingraph_run` | `executors` / `events` | 执行者挂载、只追加事件 |
| `maingraph_focus` | `focus` / `people` | 今日顺序与人（v0.1 只建表，没有写入路径） |

字段与 HANDOFF §4.1 一一对应。`tasks.touchDays` 是缓存，每次写事件后按
`count(distinct day)` 重算。

## 4. 规则落在哪（全部在 `host/service.mjs`）

| 不变式 | 实现 |
|---|---|
| 父子同图、无环 | `createTask` / `moveTask` |
| 同级排序 | `sortKey`：8 位 base36 分数键，`between()` 只写新记录 |
| 终态不可回退 | `updateTask`：`done`/`dropped` 只能原地不动 |
| `depends` 无自环无环、跨图拒绝 | `addLink`：沿上游 BFS 找路径，拒绝时回报 `cycle: [标题…]` |
| 阻塞 | `isBlocked`：有 `depends` 上游且上游非 `done` |
| 进度 | `progressOf`：done 叶子 / (全部叶子 − dropped 叶子) |
| `log` 文本必填 | 路由层拦截 + 事件层只写非空 |
| 推动日 | `TOUCH_KINDS` 白名单，按天去重 |
| 会话不是节点 | `executors.mjs` 只写自己的行，**从不**调用 `create/rename/prompt`；测试里比对会话日志字节不变 |

## 5. 已知限制（v0.1 有意的边界）

1. **会话列表**：走 `sessionController.list()` 拿摘要，标题经 `sessionQuery.readTitle()`
   从日志折叠（`SessionSummary`/`SessionHeader` 都不带标题）。注意服务要在**调用时**取，
   不能在 `apply` 里把占位实现捕获成快照。
2. **会话菜单项「加入任务…」是一键的**：点一下就切到「主线」并打开挂载弹窗，会话已预选、
   目标任务是页面当场挑好的（今日：当前打开的任务，否则今日第一件；其它视图：抽屉任务，
   否则最近更新的未完成任务），用户只需确认。页面已经打开时同样生效（模块级
   `attachStore` + `useSyncExternalStore`，不是靠重新挂载才读到）。重复挂载由后端拒绝，
   弹窗会说明「已经有这个会话了」并禁用「挂上」。实现见 `docs/V0.1-PROGRESS.md` §2.6。
3. **改父级 / 同级排序 / 拖拽已接界面**（step10 45 条）：行尾 ↑↓、底部「移到…」、HTML5 拖拽。
   面板记得当前图（localStorage `goal-graph.active`），刷新/重启回到同一张。
   **已知 host 缺陷**：`util.between()` 让 `afterTaskId`（↓）写出的键落在参考行上方，
   200 但顺序不变；`beforeTaskId`（拖到上边缘、改父级）正常。修法见 `docs/V0.1-PROGRESS.md` §2.5。
4. **今日、会话栏、委托、回执**已按 HANDOFF §3 接上并在 8040 验证（`scripts/step12-interaction.mjs`，
   22 条）；交互细节与修过的缺陷见 `docs/V0.1-PROGRESS.md` §7。
5. 浏览器里 `main` 面板目前只渲染「主线」自己的东西；不读会话正文、token、标题（标题只用于弹窗展示与默认 label）。

## 6. 验证

```bash
npm test          # 35 条纯逻辑测试，不需要 DSH
node scripts/step12-interaction.mjs   # 31 条交互（今日工作台、回执判断、暂停/完成、候选、收件箱）
npm run verify    # 在验证 profile（8040）上跑全部 Playwright 校验（含 step12）
```

验证 profile：`DSH_HOME=/home/zzz/dsh_env-gg dsh goalgraph-dev --no-open --port 8040`。
脚本见 `scripts/`，说明见 [`docs/V0.1-PROGRESS.md`](docs/V0.1-PROGRESS.md)。
**测试一律另起独立 profile，别在当前正在用的实例里测**，见 [`AGENTS.md`](AGENTS.md)。