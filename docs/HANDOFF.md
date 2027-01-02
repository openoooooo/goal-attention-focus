# 交接文档：dsh-goal-graph（主线）

> **给下一个接手的开发会话。** 先读这一份，再按需翻其他文档。
> 最后更新：2026-12-12
> 现状：**需求已收敛，只有原型，没有一行插件代码。**

---

## 1. 五分钟看懂

### 1.1 这是什么

一个 **DSH 本地插件**（单人、单机），解决一件事：

> 今天要做哪几件、谁先谁后；每件事现在有哪些会话待确认、进行中、未读或空闲；
> 做完这一件，下一步是什么。

它**不是**：
- 不是任务管理器（不做排期、甘特、工时）
- 不是 agent 编排平台（不建会话、不做 run 状态机）
- 不是提醒工具（不推送、不判断你偏没偏）
- 不是团队工具（无多人、无权限、无云同步）

### 1.2 四个界面

| 界面 | 只回答 |
|---|---|
| **今日** | 今天这几件，谁先谁后 |
| **会话栏**（今日右侧） | 现在哪些会话待确认、进行中、未读或空闲 |
| **依赖** | 做完这件，下一步是什么 |
| **结构树** | 这件事属于哪、拆到哪了 |
| 收集箱 | 还没安置的想法 |

### 1.3 三个最重要的决定（不要推翻）

1. **系统不做判断。** 没有态势灯、没有"你偏了/你停滞了"、没有判断数。
   系统只呈现事实（状态、日期、阻塞）和人的选择（今日顺序）。
2. **会话不是节点。** 会话是执行者，挂在任务上；一个会话可以挂多个任务，一个任务可以挂多个会话。
3. **今日是一个有序列表，不是日历筛选。** 顺序就是优先级，第 1 件是主要的事。

> 这三点是用户明确拍过板的。**任何"帮你判断注意力/生成今日/自动排期"的功能都是在开倒车。**

---

## 2. 项目现状

### 2.1 目录

```
dsh-goal-graph/
├── docs/
│   ├── HANDOFF.md            ← 本文，权威
│   ├── PROTOTYPE-NOTES.md    ← 最近一轮改动记录，权威
│   ├── REQUIREMENT-v4.md     ← 产品规格（部分章节已过期，见 §11）
│   ├── DATA-MODEL.md         ← 数据模型（漂移/沙盘部分已废弃）
│   ├── DIMENSIONS.md         ← 为什么砍掉"执行流水线"的思路（历史）
│   ├── INDUSTRY-LANDSCAPE.md ← 竞品调研（仍然有效）
│   ├── archive/              ← 历史版本（REQUIREMENT、v2、v3），不要照做
│   └── research/raw/*.md     ← 五路调研的原始证据
└── prototype/
    ├── v4-sandbox.html       ← 可点原型，**交互参考的唯一标准**
    ├── README.md             ← 原型打开方式
    └── shot-*.png            ← 截图
```

**没有 package.json、没有插件代码、没有测试。** 从零开始。

### 2.2 怎么打开原型

```bash
cd dsh-goal-graph/prototype
python3 -m http.server 8899
# http://127.0.0.1:8899/v4-sandbox.html
```

也可以直接双击 `v4-sandbox.html`。全是假数据，刷新复原。

> 原型是**单文件 mock**，用了内联 CSS 和 vanilla JS。
> **不要直接复制它的代码结构**，只照它的交互和视觉。生产代码用 Cordis 插件 + React。

### 2.3 环境

- DSH 版本：**0.4.0-rc.2**
- 包位置：`/home/zzz/.nvm/versions/node/v24.22.3/lib/node_modules/@deepseek-ai/dsh/`
- 本机 DSH 的 Cordis 教程：`<dsh>/docs/cordis-tutorial/01-first-plugin.zh.md`、`07-into-the-harness.zh.md`
- 开工前建议先加载 `dsh-doc` skill，核对当前版本的插件 API（本文的 API 事实按本机 0.4.0-rc.2 读 `.d.ts` 核对；DSH 0.4 的变更见 `docs/upgrade-guide/`）

---

## 3. 产品契约（按这个实现）

### 3.1 今日

- 一个**有序列表**，每条是一个任务。
- 序号 `1 / 2 / 3`，第 1 条标「主要」、第 2 条「次要」、其余「其次」。
- 顺序可调：hover 出现「↑ 上移 / ↓ 下移」；将来可拖拽。
- 每条卡片包含：
  - 序号 + 标题 + 优先级标签
  - 路径（图 / 父 / 父的父）
  - 一句 `intent`：「推到：____」
  - 这条任务的会话 chip（`label · 状态`）
  - 右侧：推动天数 + 周期格条（`12→20`，已推的格子填绿，今天描边）
- 没有上限（不设"今天最多 3 件"），只显示件数。
- 没有主线锚、没有今日一句话、没有主线/支线。

**交互**

| 动作 | 结果 |
|---|---|
| hover 行 | 出现 上移 / 下移 / 交给 Agent / 记一笔 / 移出今天 |
| 点行 | 打开任务抽屉 |
| 点会话 chip | 打开该会话；待确认的会话在会话栏可「回答」 |

### 3.2 会话栏（今日右侧）

- 常驻 304px，按 DSH 实时四态分组：**待确认 / 进行中 / 未读 / 空闲**（失败是未读的红色变体，不新增第五栏）。
  - **待确认**：DSH `pendingInteraction.kind` ∈ {`approval`, `plan-review`, `question`}
  - **进行中**：DSH 会话自身 `running === true`，或它有一个直接子 Agent 正在运行。直接子 Agent 取自该会话已加载的 `projectionsBySession[sessionId].values.subagentCatalog`；子 Agent 的 running 优先用 `uiSession:sessionStatus`，缺失时回退会话目录摘要的 `running`；只统计直接子 Agent，不把子 Agent 的待确认/未读/失败上提给父会话
  - **未读**：DSH `completionUnread === true`；同时 `completionFailed === true` 时为红色「失败」变体，仍归**未读**
  - **空闲**：以上都不是
  - 优先级：**待确认 > 进行中 > 失败 > 未读 > 空闲**
- 已归档执行者仍留在会话栏，按真实四态入组并标「已归档」；侧栏「今日任务」的任务会话弹层则隐藏已归档，只显示未归档会话并按未归档会话计数（全部归档时显示「没有未归档的关联会话」）；归档只把它们排除出任务级徽标聚合，不改变四态。
- 任务级聚合状态（侧栏底部「今日任务」卡片）：任务 `done` → 「已完成」、`dropped` → 「已关闭」，终端优先且不点亮折叠侧栏提醒圆点；否则只看**活跃（未归档）**会话执行者：任意待确认 → 待确认 N；任意未读/失败 → 未读 N（失败为红色变体）；至少一个活跃会话且全部进行中 → 进行中；否则 → 待推进（全部归档/无执行者也算待推进）。
- 已知边界：DSH 原生归档的单向传播在下一次 Host 读取/刷新时生效（启动、图/任务详情、会话栏、`/sidebar-today`、会话选择器；无定时轮询）；主线页面可能需要整页刷新才看到更新（用户已确认接受）。
- 回执和执行者声明的 waiting / failed 不参与会话主状态：
  - 有未判断回执的会话按真实四态入组，行内保留「有回执」标记和「看结果」动作；
  - 只有回执、没有挂载会话的条目放在会话栏独立的「回执」区域，不占四态分组、不计入四态数量；
  - 执行者声明的 waiting / failed 允许保留存储和工具，但不得影响四态，若展示只能是独立次级说明。
- 每行：图标、会话 label、所属任务、最近活动、状态、动作。
- 动作：
  - 待确认 → 「回答」（peek 弹窗）
  - 有回执 → 「看结果」
  - 其余 → 「打开会话」
- 底部：「＋ 从工作区加入会话」→ 反向挂载弹窗（§3.7）。
- 会话主状态由 DSH 客户端 `uiSession:sessionStatus` 与会话目录数据共同驱动（标题/存在性继续用会话目录；直接子 Agent 取自 `projectionsBySession[sessionId].values.subagentCatalog`，其 running 优先用 `uiSession:sessionStatus`，缺失时回退会话目录摘要的 `running`）；Host 在启动及图/任务详情、会话栏、`/sidebar-today`、会话选择器读取时会只读 DSH 原生归档集合（`workspaceRegistry.archivedSessionIds`）做执行者归档的单向同步，不调用 DSH 归档接口；插件不另存已读记录，也不新增轮询。

### 3.3 依赖

原「沙盘」已废弃，不做战区/迷雾/哨兵/战报。

- 顶部：今日任务的切换 tab（带序号）。
- 中间：**上游 → 当前 → 下游** 纵向链；每个节点可点开任务。
- 右边三块：
  - **下一步**：做完当前之后做什么（若当前未完成，文案是"做完「X」之后：Y"）
  - **相关**：`relates` 任务
  - **这条链上的会话**
- 节点信息：标题 + 状态（已完成/进行中/等待上游）+ 会话数 + 已推天数。
- 上游/下游来自 `depends`；相关来自 `relates`。

### 3.4 结构树

- 缩进表达父子；容器显示 `done/total` + 细进度条。
- 每行：状态点、标题、可选 `↗ 也在 X`、🔒、进度、执行者图标、已推天数。
- 暂停的分支：灰色、删除线、折叠，显示「⏸ N 天」。
- hover 动作：委托 / 记一笔 / 暂停 / 恢复。
- 编辑是低频的；这个页面的目标是"扫一眼"，不是"编辑爽"。

### 3.5 收集箱

- 单列，一条一行。
- 全局快捷键捕获一句话，**不问归属**。
- 每条两个动作：安置（选图 + 选父）/ 删掉。
- 不排序、不设优先级。

### 3.6 任务抽屉

右侧 480px，从上到下：

1. 面包屑
2. 标题 / 状态 / 周期 / 已推天数
3. 目标（正文）
4. 验收标准（逐条 ✓）
5. 执行者列表（人 / 会话；label / 状态 / intent / 改名 / 打开或「取消归档并打开」 / 归档或恢复 / 移除）；已归档会话执行者仍按真实四态显示并标「已归档」，不计入任务级徽标；会话仍在 DSH 归档中时标「会话已归档」，不提供「恢复」或「打开」，改用「取消归档并打开」。人执行者不支持归档。
6. 上游 / 下游
7. 时间线（按时间倒序；含 `log`、AI 回执、归档/恢复事件）
8. 回执（如果有；接受 / 打回）
9. 底部：＋ 添加执行者 / 记一笔 / 关闭任务

归档/恢复按任务挂载独立、可逆，不删挂载、不停止或修改 DSH 会话；时间线写 `archive` / `unarchive` 事件（不计入推动日）。插件级归档不阻止打开对应 DSH 会话（除非它在 DSH 原生归档，走 §3.2/issue #55 的「取消归档并打开」）。

### 3.7 四个核心动作

#### 添加执行者（从任务 → 人 / 已有会话 / 新会话）

```
任务抽屉 → [＋ 添加执行者]
  ├─ 人类：名字（必填）+ 备注
  │    → 只写一条本地 executors 记录（sessionId=null, state=idle）
  │    → 不创建会话、不发消息
  └─ Agent
     ├─ 选择已有会话：搜索 / 工作区筛选 / 可点列表
     │    → 写 executors 记录；已在本任务上的会话保留为禁用行
     │    → 可选：把上下文包发进这个会话
     └─ 新建会话：生成上下文包（可编辑的模板，见下）
          → sessionController.create() → prompt() → 挂 executors(status=running)
          → 写 delegate + attach 事件 → 当天推动日 +1
```

任何挂载路径（添加执行者 / 加入会话 / 委托）挂到 DSH 原生已归档会话时，执行者直接按已归档添加（并写一条 `system` 的 `archive` 事件）。

上下文包模板（必须包含）：

```markdown
# 任务：<title>
路径：<图> / <父> / <本任务>

## 目标
## 验收
## 交付形态
## 边界（不要做）
## 上游已完成的事
## 你这一轮要做的
## 回执（结论 / 证据 / 待决策 / 下一步）
```

#### 记一笔（从人 → 事件）

- 从任务行 hover 或抽屉底部打开。
- 字段：类型（想/聊/看/催/其他，可选）+ **一句话文本（必填）** + 分钟数（可选）。
- 保存：`events(kind='log', text, payload{logKind, minutes})`，当天推动日 +1。
- 同一天多笔只算 1 天。
- **文本为空不允许保存**——这是这个功能的全部意义。

#### 加入会话（从会话 → 任务，反向挂载）

两个入口，同一个弹窗：

1. 插件内：会话栏底部「＋ 从工作区加入会话」。
2. DSH 工作区：会话右键/「…」→「加入任务…」（见 §5.3 的 Slot）。

弹窗：

- 左：工作区里**还没归任务**的会话。
- 右：任务列表，**今日任务置顶并默认选中第 1 件**，下面是其他叶子任务。
- 确认：写 `executors(taskId, sessionId)` + `attach` 事件 + 一条 `log`；有周期则当天 +1。
- **不新建会话、不改会话标题、不复制会话、不打断正在进行的会话。**

#### 回执（从会话 → 任务）

- 三种来源：会话结束/人点完成、agent 调 `task_report`、人手动补。
- 写入 `events(kind='receipt')`，任务进入**待判断**（派生，不是状态）。
- 人的四个判断：接受 / 追加指令 / 打回 / 关闭。
- **任何情况下不自动把任务改成 `done`。**

### 3.8 明确不做（勿加回）

- ❌ 态势灯、六种漂移、判断数、主线锚、今日一句话
- ❌ 战区/迷雾/哨兵/战报（原"沙盘"）
- ❌ 自动生成今日、自动排期、自动延期
- ❌ AI 自动拆解任务
- ❌ 席位/权限/审计/run 状态机/产物版本
- ❌ 提醒、通知、推送、日报
- ❌ 多人、云同步
- ❌ 画布
- ❌ 列表内聊天、展示会话正文/token

---

## 4. 数据模型（当前有效版）

> 完整字段说明见 `DATA-MODEL.md`，但**忽略它的"态势灯 / 六种漂移 / 沙盘 / session_turns / signal_acks"章节**（已废弃）。

### 4.1 七张表

```ts
type Graph = {
  id: string
  name: string
  kind: 'goal' | 'area'
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}

type Task = {
  id: string
  graphId: string | null            // null = 收集箱
  parentId: string | null           // 唯一主父；null = 图根
  title: string
  body: string                      // 上下文包主载体
  acceptance: string
  status: 'todo' | 'doing' | 'done' | 'dropped'
  conclusion: string                // 关闭时的一句话（可空）
  parkedAt: number | null           // 分支暂停（挂在分支根上）
  parkReason: string
  revisitAt: number | null
  startAt: number | null
  dueAt: number | null
  reviewedAt: number | null         // 处理回执的时间（用于"待判断"）
  sortKey: string                   // 同级排序（lexo rank）
  collapsed: boolean
  createdAt: number
  updatedAt: number
  closedAt: number | null

  // 缓存（可从 events 重建）
  lastTouchedAt: number | null
  touchDays: number
  lastOutcomeAt: number | null
}

type TaskLink = {
  id: string
  fromTaskId: string
  toTaskId: string
  kind: 'depends' | 'relates'       // depends: from 等 to；relates 无向
  createdAt: number
}

type Executor = {
  id: string
  taskId: string
  kind: 'session' | 'human'
  sessionId: string | null
  personId: string | null
  label: string                     // 这一条挂载在干什么（不是会话标题）
  labelSource?: 'title' | 'manual'  // 可选；title 跟随会话改名，manual 不覆盖（旧记录可缺省）
  archived?: boolean                // 执行者归档（按任务挂载，可逆）；缺省/false = 活跃
  archivedAt?: number | null        // 归档时间；活跃为 null
  intent: string
  state: 'running' | 'waiting' | 'failed' | 'idle'
  note: string
  orphaned: boolean
  lastActiveAt: number | null
  createdAt: number
  updatedAt: number
}

type Focus = {
  id: string
  date: string                      // YYYY-MM-DD
  taskId: string
  intent: string                    // 今天推到哪一步
  order: number                     // **今天里的优先级，1 开头**
  state: 'planned' | 'done' | 'dropped'
  source: 'carry' | 'pick' | 'manual' | 'review'
  createdAt: number
}

type Event = {
  id: string
  taskId: string
  at: number
  day: string                       // 本地时区 YYYY-MM-DD
  kind:
    | 'created' | 'status' | 'close'
    | 'attach' | 'detach' | 'delegate' | 'archive' | 'unarchive'
    | 'log' | 'answer' | 'accept' | 'reject'
    | 'receipt' | 'park' | 'unpark'
    | 'focus_add' | 'note'
  actor: 'human' | 'session' | 'system'
  refId: string | null
  text: string | null               // kind='log' 时必填
  payload: { minutes?: number; logKind?: 'think'|'talk'|'read'|'chase'|'other' } | null
}

type Person = { id: string; name: string; color: string; note: string }
```

### 4.2 推动日的白名单

```
delegate / attach / log / answer / accept / reject / receipt / focus_add
```

- 每任务每天最多算 1 天（`count(distinct day)`）。
- `archive` / `unarchive`（执行者归档/恢复）计入时间线，不计入推动日。
- `tasks.touchDays` 是可重建缓存，必须能通过事件重算校验。

### 4.3 不变量

1. `focus(date, taskId)` 唯一；不能把 `done/dropped` 拉进今天。
2. 父子同图、无环；`depends` 同图、无自环、无环。
3. 终态（done/dropped）不可回退；重做 = 新任务 + `relates(supersedes)`。
4. `executors(taskId, sessionId)` 唯一；一条会话可挂多个任务。
5. `events` 只追加；修正用新事件。
6. `log` 的 text 不能为空。
7. 删除任务只删 `focus/executors/events`，**不删会话**。
8. park 覆盖整棵子树：折叠、灰显、不进候选；但任务 status 不变。

### 4.4 派生事实（只显示，不落库）

| 名字 | 判定 |
|---|---|
| 阻塞 | 存在 `depends` 上游且上游非 `done` |
| 逾期 | `dueAt < 今天` 且未关闭 |
| 待判断 | 存在 `receipt` 事件，且 `at > reviewedAt` |
| 任务级聚合状态 | 终态 `done`/`dropped` 优先显示已完成/已关闭；否则只统计活跃（未归档）会话执行者，见 GLOSSARY |

**没有"停滞 / 离轴 / 空转 / 暗推 / 综合评分"。** 不要再加。

### 4.5 进度

- 叶子 = 无子任务的任务。
- 进度 = `done 叶子 / (全部叶子 − dropped 叶子)`。
- 容器显示 `2/5`；叶子不显示百分比，显示推动天数。

---

## 5. 与 DSH 的集成（已核对 0.4.0-rc.2）

> 以下来自本机安装包的 `.d.ts`，不是猜的。新版本请重新核对。

### 5.1 会话

```ts
// 建壳（不带内容）
ctx.sessionController.create({
  workspaceId?, cwd?, sessionId?, agentPreset?
}) // → { sessionId, agentPreset? }

// 投首条消息（上下文包）
ctx.sessionController.prompt({
  requestId, sessionId,
  mode: 'queue' | 'steer',
  content,               // PromptContentPart[]
  clientTimeZone?
})

// 列会话：拿 updatedAt / running / blank / cwd / parentSessionId
ctx.sessionController.list({}, signal) // → { items: SessionSummary[] }

// 历史（v1 不用）
ctx.sessionController.events() / page()

// 改名：不要用（会话标题归 DSH）
ctx.sessionController.rename()
```

`SessionSummary` 没有 `title`/`displayTitle` 字段，标题在 `row.projections?.values?.title`（`string | null`）；**展示名必须存在我们自己的 `executor.label`**，自动标签从该投影标题派生（手动 label 不被覆盖）。

DSH 0.4 移除了 `Workspace.path`：工作区目录从 `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)` 读取；旧 Host 的 `workspace.path` 只作兜底。Cordis 关联服务键用 `:`（如 `uiSession:sessionStatus`），属性访问仍是 `ctx.uiSession.sessionStatus`。

`workspaceRegistry.archivedSessionIds` 是 DSH 原生归档会话集合（只读）；插件只读取它做执行者归档的单向传播，从不调用 DSH 的归档/取消归档接口（issue #56）。

### 5.2 存储

```ts
const domain = await ctx.storageDomain.open(defineDomain({ /* zod tables */ }))
```

- 域名必须匹配 `^[a-z][a-z0-9_]*$`（**不能带点**，已在 `dsh-storage` 源码核对）。
- 建议三个逻辑域：
  - `maingraph_core`：graphs / tasks / task_links
  - `maingraph_run`：executors / events
  - `maingraph_focus`：focus / people
- 实际用 `defineDomain` + `domainTable` 声明；表记录用 zod 校验。

### 5.3 客户端 Slot：会话菜单 / 会话行动作

这是"从工作区把会话加入任务"的入口。

**菜单项**：`sidebar.workspaces.session.menu.item`

- 类型：list；每次渲染一条 `role="menuitem"` 的 button。
- Owner props：`{ sessionId, displayTitle }`。
- 注册：

```ts
ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
  { name: 'sidebar.workspaces.session.menu.item', id: 'goalgraph-attach', order: 500 },
  ({ sessionId, displayTitle, useMenuOpenState }) => {
    const [, setMenuOpen] = useMenuOpenState()
    return React.createElement('button', {
      type: 'button',
      role: 'menuitem',
      onClick: () => { setMenuOpen(false); openAttachDialog(sessionId, displayTitle) },
    }, '加入任务…')
  },
))
```

**会话行 hover 按钮**：`sidebar.workspaces.session.row.action`（同类 list slot，按钮不需要处理冒泡；触屏设备隐藏，所以菜单项也要加一份）。

> `displayTitle` 可能为空（会话还没标题），弹窗里要用 `sessionId` 或「未命名会话」兜底。

> 官方 slot 目录：`<dsh>/node_modules/@deepseek-ai/dsh-cordis-client-runner/src/client/slot-catalog.ts`，
> 搜 `sidebar.workspaces.session.menu.item`。里面还有完整示例。

### 5.4 给 agent 的工具（v1 最小集）

| 工具 | 作用 |
|---|---|
| `task_context_get` | 读上下文包 |
| `task_report` | 写回执（结论/证据/待决策/下一步） |
| `task_note` | 追加一句进展 |
| `task_state_set` | 改自己的执行者状态（running/waiting/failed） |
| `focus_today_get` | 读今日顺序 |

**禁止**：agent 关闭任务、改依赖、改今日顺序、写 `done`。

### 5.5 边界

- DSH 自带 `agentTeams`（给 agent 用的共享任务板）。**不要重复实现**，也不要做桥（v1）。
- 不修改 prompt 模板、模型路由、工具 schema。
- 不读会话正文、token、工具调用。
- 数据在 `$DSH_HOME` 独立 domain；删插件不丢会话。

### 5.6 插件形态

- Cordis bundle：`package.json` + `cordis.patch.yml` + host + client。
- 侧栏一级入口（暂用「主线」，名字待定）→ 整页应用。
- 客户端用 React（slot 里用 `React.createElement`）。
- 先读 `<dsh>/docs/cordis-tutorial/01-first-plugin.zh.md` 和 `07-into-the-harness.zh.md`。

---

## 6. 实现顺序

### v0.1 骨架（先把结构跑起来）

- [ ] 插件 bundle 能加载，侧栏出现入口，整页能打开
- [ ] 三个 domain 打开成功
- [ ] 图的创建 / 切换
- [ ] 任务 CRUD、父子、同级排序（sortKey）
- [ ] `depends` 增删 + 环检测 + 阻塞显示（🔒）
- [ ] 结构树视图（缩进、进度、折叠）
- [ ] 执行者添加（人类 / 已有会话 / 新建会话）+ 跳会话

**过关**：新建一张图、拆三层、添加一个已有会话执行者、重启全在。

### v0.2 闭环（能连续用 7 天）

- [ ] 今日聚焦：加入 / 移出 / 上移下移 / intent 编辑
- [ ] 会话栏（按状态分组，回答 / 看结果 / 打开）
- [ ] 新建会话：上下文包生成 + 编辑 + create/prompt + 添加执行者 + 事件
- [ ] 记一笔（文本必填、类型、分钟、时间线）
- [ ] 回执：写入 / 待判断 / 接受 / 打回 / 关闭
- [ ] 任务抽屉 + 时间线
- [ ] 加入会话弹窗 + 会话菜单 slot
- [ ] park / unpark

**过关**：连续 7 天真用，不靠意志力维护。

### v0.3 一眼

- [ ] 依赖页（今日 tab + 上下游 + 下一步 + 相关 + 链上会话）
- [ ] 收集箱捕获 / 安置
- [ ] 搜索、筛选
- [ ] agent 工具
- [ ] 空态、快捷键

### v1.0

- [ ] 导出 / 导入 JSON
- [ ] 1000 任务不卡
- [ ] 键盘操作、焦点管理
- [ ] 主题跟随 DSH

---

## 7. 验收清单

1. 建图、建任务、拖拽改父子；重启后结构/排序/折叠保持。
2. 设 A 为 B 上游；A 未完成 B 显示 🔒；A 完成后自动解锁。
3. 建环依赖被拒绝并指出环路径。
4. 同一会话挂两个任务：两处都出现，label 可不同，状态独立。
5. 从任务新建会话：上下文包可编辑 → 新会话首条消息含标题/正文/验收/上游结论 → 出现执行者（running）→ 当天推动日 +1。
6. 回执后任务进"待判断"；接受后执行者变 idle、任务状态不变；关闭才变 done。
7. 今日可加入 3 件、调顺序、写 intent；第 1 件显示「主要」，第 2 件「次要」。
8. 会话栏按四态（待确认 / 进行中 / 未读 / 空闲）分组；待确认可直接回答；有回执可看结果；其余可打开；无挂载回执在独立回执区域可达。
9. 记一笔：空文本不能保存；保存后进时间线、当天 +1；同一天 3 笔仍只算 1 天。
10. 从工作区加入会话：今日任务置顶默认选中；加入后出现在会话栏与任务 chip，不新建/不改名会话。
11. 依赖页：切换今日任务，看到上游/当前/下游与"下一步"。
12. park 一个分支：子树灰显折叠、不进候选；恢复后回来。
13. 收集箱：全局快捷键一句话入库；可安置到任意图任意父。
14. 搜索命中保留祖先路径。
15. 删除任务不删会话；会话被删后挂载灰显 `orphaned`。
16. 数据可导出 JSON 并重新导入。
17. agent 调用工具无法关闭任务、改依赖、改今日顺序、写 done。
18. 执行者归档/恢复按任务挂载独立、可逆、不删挂载、不停止或修改 DSH 会话；任务抽屉与会话栏仍显示已归档执行者及其真实四态并标「已归档」，任务会话弹层隐藏已归档且只按未归档会话计数，已归档不参与任务徽标；任务已完成/已关闭时徽标终端优先；DSH 原生归档只单向传播，取消会话归档不自动恢复执行者，需手动恢复。

---

## 8. 已知坑

1. **不要再加判断。** 态势灯、漂移、判断数、"你停滞了"——用户明确讨厌。看到这类需求先回到 §1.3。
2. **`log` 文本必填。** 空文本要拦住；否则退化成匿名打卡。
3. **加入会话不是移动会话。** 只加一条 executor；不打断、不改标题、不复制。
4. **委派只建壳 + 投一条 prompt。** 不要轮询等结果，不要自己实现 agent 循环。
5. **不要自动完成。** 回执只产生"待判断"。
6. **不要多主父。** 需要"也在"就用 `relates`，不参与进度。
7. **终态不可回退。** 重做新建任务 + `supersedes`。
8. **会话标题归 DSH。** 我们只有 `executor.label`。
9. **domain 名不能带点。**
10. **slot 菜单必须自己 `setMenuOpen(false)`**，按钮用 `role="menuitem"`。
11. **原型只是交互参考。** 不要抄它的内联 CSS / 全局变量 / `document` 事件代理；生产用 React + 组件状态。
12. **DSH 0.2.3-alpha.x 有插件 OOM 的先例**（v2 文档提到另一个插件）。第一周就要在真机上加载测试，别等做完。
13. **性能**：树视图只读 `tasks` + `executors`，不要扫 events；`touchDays` 用缓存。
14. **执行者归档 ≠ 会话归档。** 归档只改任务挂载行，绝不调用 DSH 归档/取消归档接口；DSH 原生归档只读同步是单向的，取消会话归档后须手动恢复执行者。

---

## 9. 待拍板（都有默认值，先按默认做）

| # | 问题 | 默认 |
|---|---|---|
| 1 | 今日要不要设上限？ | **不设硬上限**，只显示件数 |
| 2 | 会话栏按状态还是按任务分组？ | **按状态**（待确认/进行中/未读/空闲） |
| 3 | 加入会话时，如果任务不在今天，要不要顺手排进今天？ | **不自动排**，提示一句 |
| 4 | 优先级用「1/2/3 + 主要/次要/其次」够不够？ | **够**，不引入 P0–P3 |
| 5 | 极简/完整两档密度要不要进产品？ | **原型专用**，v1 不做 |
| 6 | 每晚复盘要做吗？ | **v1 不做** |

---

## 10. 给新会话的启动 prompt（直接复制）

```text
你在 /home/zzz/dsh_plugin/dsh-goal-graph 工作。

先读：
1. docs/HANDOFF.md（唯一权威）
2. docs/PROTOTYPE-NOTES.md（最近一轮决策）
3. prototype/README.md，并打开 prototype/v4-sandbox.html 对照交互

目标：实现 v0.1 骨架（见 HANDOFF §6）。
- Cordis 插件 bundle：host + client，侧栏入口（暂用「主线」），整页应用
- 三个 storage domain：maingraph_core / maingraph_run / maingraph_focus
- 图、任务树（父子 + sortKey）、depends（环检测 + 阻塞）、执行者挂载、跳会话
- 结构树视图

硬约束：
- 不要实现态势灯/漂移/判断数/主线锚/沙盘（已被否决）
- 会话不是节点；执行者只是挂载记录，不改会话标题
- 不做多主父；终态不可回退
- 先核对当前 DSH 版本的插件 API（<dsh>/docs/cordis-tutorial、docs/upgrade-guide + dsh-doc skill）

工作方式：每完成一个可验证的小步，就在本机 DSH 里加载一次；先跑通再加功能。
```

---

## 11. 文档可信度地图

| 文档 | 状态 |
|---|---|
| `HANDOFF.md` | ✅ 权威 |
| `PROTOTYPE-NOTES.md` | ✅ 最近决策 |
| `prototype/v4-sandbox.html` | ✅ 交互标准（不是生产代码） |
| `REQUIREMENT-v4.md` | ⚠️ 产品框架有效；§1.3/§1.6/§4.3/§5.1/§6.1 已过期（态势/漂移/主线） |
| `DATA-MODEL.md` | ⚠️ 表结构有效；态势/漂移/沙盘/session_turns/signal_acks 已废弃 |
| `DIMENSIONS.md` | 📚 历史思路（判断回路 vs 交付流水线），部分结论已被简化 |
| `INDUSTRY-LANDSCAPE.md` | ✅ 竞品调研，仍然有效 |
| `archive/REQUIREMENT-v2/v3.md`、`archive/REQUIREMENT.md` | 📚 历史，不要照做 |

---

## 12. 一句话

> **今日是一个有序列表；每条任务知道自己的上下游；右侧看得到所有会话。**
> 别的都是辅助。做多了就是错。
