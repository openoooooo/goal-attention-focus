# goal-attention-focus（v0.1 骨架）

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
│   ├── domains.mjs       三个 domain 的 zod 表定义（执行模型：maingraph_focus → slots / queue_rows）
│   ├── domains-days.mjs  `days`（一天一句复盘 / 上次回看）
│   ├── service.mjs       图/任务/依赖/事件的全部规则（不碰 HTTP）
│   ├── focus.mjs         执行层：执行日（slots）/ 队列（queue_rows）/ 今日 / carry（遗留 next 只读）
│   ├── receipts.mjs      回执与人的四个判断
│   ├── sessionbar.mjs    会话栏插件自有数据（挂载行 + 无挂载回执行；不读 DSH 会话状态，只读 DSH 原生归档集合做单向同步，不分组四态）
│   ├── sidebar-today.mjs 今日任务侧栏快照（只返回插件自有数据、不读 DSH 会话列表/状态；每日结转同 `/today`，读取 DSH 原生归档集合用于归档单向同步）
│   ├── delegate.mjs      上下文包 + 建会话 + 投递 + 挂载
│   ├── park.mjs          分支暂停 / 恢复
│   ├── tools.mjs         agent 的五个工具（默认不注册）
│   ├── tool-registrar.mjs 注册入口 `registerTaskTools`（整机开关或绑给指定 agent）
│   ├── executors.mjs     执行者挂载、归档/恢复与 DSH 原生归档单向同步、会话选择器、会话摘要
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
| 浏览器 | `window.__ModuleLoader__.load({ id: '@local/goal-attention-focus', factory })`，返回 `{ inject: ['slots', 'uiWorkspace'], apply }` |
| 侧栏 | `sidebar.panellist` 注册一条，id = 主面板 key = `goal-graph` |
| 侧栏底部 | `sidebar.footer.action` 注册可折叠「今日任务」卡片（任务级聚合状态 + 向上弹出一级关联会话）；`/sidebar-today` 只返回插件自有数据、不读 DSH 会话列表/状态，但会读取 DSH 原生归档集合（`workspaceRegistry.archivedSessionIds`）用于执行者归档的单向同步（issue #56），并和主线 `GET /today` 一样在当天首次读取时触发每日结转（写插件自己的 slots / lastSeen），这是保留行为；会话标题与四态（待确认 / 进行中 / 未读 / 空闲）复用客户端会话目录与 `uiSession:sessionStatus` |
| 整页 | `main` keyed slot，key = `goal-graph`；四个视图：今日 / 结构树 / 依赖 / 收集箱。**今日**是工作台：中间有序列表 + 候选，右侧常驻会话栏，任务抽屉以浮层叠在右边（不切视图） |
| UI 结构（2026-12-13 改版） | 顶栏＝品牌 + 视图 tab（计数徽标）+ 图切换器（下拉，含建图）+ `＋ 新建任务`；今日行动作 `交给 Agent / 记一笔 / ↑ 上移 / ↓ 下移 / 移出当天` 常驻；快捷键 `n` / `1–4` / `/` / `Esc`。细节见 [`docs/V0.1-PROGRESS.md`](docs/V0.1-PROGRESS.md) §10 |
| 会话菜单 | `sidebar.workspaces.session.menu.item` 注册「加入任务…」，一键预选会话并打开「添加执行者」弹窗（见 §5.2） |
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
| `maingraph_focus` | `slots` / `queue_rows` / `people` | 执行日（一个任务可有多天，每天一句「推到」+ ✓）、各队列的顺序（`next` 或某天）；旧的 `focus` 表已删。更早的数据不迁移：删库用 `scripts/reset-focus-store.mjs`（见 §5.6） |
| `maingraph_days` | `days` / `meta` | 一天一句复盘；`meta` 存 `focus.lastSeen`（carry 扫描的“上次看到哪天”） |

字段与 HANDOFF §4.1 一一对应。`tasks.touchDays` 是缓存，每次写事件后按
`count(distinct day)` 重算。

## 4. 规则落在哪（大部分在 `host/service.mjs`；执行者归档在 `host/executors.mjs`）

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
| 执行日 / 今日 | `host/focus.mjs`，唯一权威是 [`docs/EXECUTION-MODEL.md`](docs/EXECUTION-MODEL.md)：`start` 随 `startAt` 写入；`carry` 启动/打开页面扫一次；今日 = 当天 slots 按 `queue_rows.order` 降序、同序按标题；✓ 只写 `slot.pushed`；阻塞留在原位并标记。遗留下一步（`queue_rows` 的 `next` 行）数据保留只读，界面和写入接口已按 issue #24 删除 |
| 会话不是节点 | `executors.mjs` 只写自己的行，**从不**调用 `create/rename/prompt` 或 DSH 归档/取消归档接口；测试里比对会话日志字节不变 |
| 执行者归档 / 恢复 | `host/executors.mjs`：按任务挂载写 `archived` / `archivedAt`，可逆，不删挂载、不触碰 DSH 会话；DSH 原生归档只读单向传播，不反向调用 DSH 归档接口；归档/恢复写 `archive` / `unarchive` 事件（不计推动日） |

## 5. 已知限制（v0.1 有意的边界）

1. **会话列表**：走 `sessionController.list()` 拿摘要，标题经 `sessionQuery.readTitle()`
   从日志折叠（`SessionSummary`/`SessionHeader` 都不带标题）。注意服务要在**调用时**取，
   不能在 `apply` 里把占位实现捕获成快照。
2. **会话菜单项「加入任务…」是一键的**：点一下就切到「主线」并打开统一的「添加执行者」弹窗（Agent / 选择已有会话），会话已预选、
   目标任务是页面当场挑好的（今日：当前打开的任务，否则今日第一件；其它视图：抽屉任务，
   否则最近更新的未完成任务），用户只需确认。页面已经打开时同样生效（模块级
   `attachStore` + `useSyncExternalStore`，不是靠重新挂载才读到）。已挂在本任务上的会话在列表里保留为禁用行「已在这件事上」，重复提交由后端拒绝。实现见 `docs/V0.1-PROGRESS.md` §2.6。
3. **改父级 / 同级排序 / 拖拽已接界面**（step10 45 条）：行尾 ↑↓、底部「移到…」、HTML5 拖拽。
   面板记得当前图（localStorage `goal-graph.active`），刷新/重启回到同一张。
   **已知 host 缺陷**：`util.between()` 让 `afterTaskId`（↓）写出的键落在参考行上方，
   200 但顺序不变；`beforeTaskId`（拖到上边缘、改父级）正常。修法见 `docs/V0.1-PROGRESS.md` §2.5。
4. **今日、会话栏、执行者添加、回执**已按 HANDOFF §3 接上并在 8040 验证（`scripts/step12-interaction.mjs`，
   32 条）；交互细节与修过的缺陷见 `docs/V0.1-PROGRESS.md` §7。
5. 浏览器里 `main` 面板目前只渲染「主线」自己的东西；不读会话正文、token、标题（标题只用于弹窗展示与默认 label）。
6. **更早的数据直接删库**（没有任何迁移/版本逻辑）：清库是一条命令，删的是主线自己的四份存储文件，跑完重启实例即可：
   ```bash
   node scripts/reset-focus-store.mjs "$DSH_HOME"   # 实例开着也能跑；别的 DSH 状态不动
   ```
7. **执行模型 v3 已落地**（[`docs/EXECUTION-MODEL.md`](docs/EXECUTION-MODEL.md)）：今日页 = 当天执行日列表
   （`✓ 推动`、`安排：今天/明天/后天/大后天`、↑↓、移出）；「下一步」队列与入口已按 issue #24 移除，
   已有 `next` 数据保留只读兼容。
   已知边界（按 §10 / §13 有意不做）：没有日历视图；“未来 3 天”没有独立视图，只在页头用
   `今天/明天/后天/大后天` 切换看成那天已排的列表；第 4 天以后不给选（改 `startAt`）；carry 只在
   启动/打开今日页时扫一次，页面长时间开着跨过午夜不会自己刷新；`移出当天` 的撤销写回的是当天的
   `plan` 行（不再是 `manual`）。细节与验证见 [`docs/V0.1-PROGRESS.md`](docs/V0.1-PROGRESS.md) §11。
8. **DSH 原生归档同步边界**：单向传播只在 Host 下一次读取/刷新时生效（启动、图/任务详情、会话栏、`/sidebar-today`、会话选择器；无轮询），主线页面可能需要整页刷新才看到更新（用户已确认接受）。取消 DSH 会话归档不自动恢复执行者，需手动恢复；会话仍在 DSH 归档中时只能「取消归档并打开」，不能直接恢复执行者。

## 6. 验证

```bash
npm test          # 188 条纯逻辑测试（含 test/execution-model.test.mjs：carry / 顺序 / ✓ / 遗留 next 只读 / 开始日 / 新库与清库脚本）
node scripts/step12-interaction.mjs   # 32 条交互（今日工作台、回执判断、暂停/完成、候选、收件箱）

# 执行模型：自己起的一次性实例（独立 DSH_HOME + profile 副本 + 8050/8051 端口），跑完自动停并删 profile
scripts/_run-exectest.sh                       # step13（34）+ step13b carry（8）+ step13c 开始日（8）
node scripts/reset-focus-store.mjs "$DSH_HOME"                    # 删主线数据库（见 §5.6），之后重启实例
scripts/_run-exectest.sh --setup-only          # 只起实例，自己逐个跑脚本（GG_PORT / GG_LOG 指向它）
scripts/_gg-stop.sh [--purge]                  # 停实例；--purge 连一次性 home 一起删

npm run verify    # 在验证 profile（8040）上跑全部 Playwright 校验（含 step12/13）
```

step13b（carry 端到端）需要第二个实例：`goalgraph-test-yesterday`，它用 `scripts/_fake-yesterday.cjs`
（`node --require` 预载）把“现在”往前拨一天，于是它留下的未完成执行日就是真正意义上的昨天。
`_run-exectest.sh` 会同时起这两个实例。

验证 profile：`DSH_HOME=/home/zzz/dsh_env-gg dsh goalgraph-dev --no-open --port 8040`。
脚本见 `scripts/`，说明见 [`docs/V0.1-PROGRESS.md`](docs/V0.1-PROGRESS.md)。
**测试一律另起独立 profile，别在当前正在用的实例里测**，见 [`AGENTS.md`](AGENTS.md)。