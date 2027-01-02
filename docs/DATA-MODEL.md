# 数据模型：注意力账本（Attention Ledger）

> 配套 `REQUIREMENT-v4.md`。v4 讲产品，本文讲**存什么、怎么算、为什么这样算**。
> ⚠️ **2026-12-12 原型反馈后**：「态势灯 / 六种漂移 / 沙盘 / `session_turns` / `signal_acks`」已废弃，
> 见 `PROTOTYPE-NOTES.md`。其余表结构（tasks / links / executors / focus / events）仍然有效。

> 核心命题：**系统只有一件事要做——发现"我打算干的"和"我实际干的"之间的差。**

---

## 0. 一句话

漂移 = **意图账** 和 **行为账** 的差。
所以数据模型只需要三本账，剩下的都是派生：

```
意图账（我打算干什么）       行为账（我实际干了什么）        结果账（干出了什么）
├ days.anchor                ├ events（人的动作）            ├ tasks.status 变化
├ days.line                  ├ session_turns（人的对话轮次）  ├ tasks.conclusion
├ focus（今日承诺）           └ executors 的运行状态          └ receipt 回执
└ focus.intent
        └────────────── 对账 → 六种漂移 ──────────────┘
```

**没有第四本账。** 任务树、依赖、收集箱，都是意图账的结构部分。

---

## 1. 六种漂移（数据模型存在的理由）

每一种漂移都必须能由一个具体查询算出来，否则这个字段不该存在。

| # | 漂移 | 人话 | 需要的数据 |
|---|---|---|---|
| 1 | **离轴** | 今天推的事不在主线上 | `focus` + `days.anchor` + `events` |
| 2 | **失约** | 早上说了要推，晚上没碰 | `focus` + `events` |
| 3 | **过载** | 今天要做的判断太多 | `focus` + `需要你` 队列 |
| 4 | **遗忘** | 某个目标很久没被碰 | `tasks.lastTouchedAt` + 子树 |
| 5 | **空转** | 碰了很多次，但没有任何产出 | `events` 数量 vs 状态/结论变化 |
| 6 | **暗推** | AI 在替你干活，而你今天没安排它 | `executors.running` + `focus` |

> 前三种是"今天的漂移"，后三种是"结构性的漂移"。
> 今日页显示 1–3，周复盘显示 4–6。

---

## 2. 实体关系

```
graphs ─┬─< tasks ─┬─< task_links (depends / relates)
        │          ├─< executors >── people
        │          └─< events
        │
        └─< days ─< focus >── tasks
                    │
                    └─ anchor ──> tasks（必须是图根）

executors ── sessionId ──> DSH 会话
session_turns ── sessionId（不直接挂任务，避免多挂载歧义）
attention 快照：days 上的派生列
信号的"已读/稍后"：signal_acks
```

---

## 3. 表定义

> 存储是 DSH 的 KV domain（zod 校验），下面是逻辑类型；SQL 只是说明查询语义。
> 所有时间戳为毫秒整数；`day` 为本地时区 `YYYY-MM-DD`，**冗余存储**，因为几乎所有查询都按天。

### 3.1 `graphs` —— 战区

```ts
type Graph = {
  id: string
  name: string
  kind: 'goal' | 'area'        // 有终点 / 长期领域
  createdAt: number
  updatedAt: number
  archivedAt: number | null
}
```

### 3.2 `tasks` —— 地图上的点

```ts
type Task = {
  id: string
  graphId: string | null       // null = 收集箱
  parentId: string | null      // 唯一主父；null = 图根（可当主线锚）
  title: string
  body: string                 // 上下文包主载体
  acceptance: string
  status: 'todo' | 'doing' | 'done' | 'dropped'
  conclusion: string           // 关闭时的一句话（可空）
  weight: 'P0' | 'P1' | 'P2' | 'P3' | null

  startAt: number | null
  dueAt: number | null
  parkedAt: number | null      // 分支暂停
  parkReason: string
  revisitAt: number | null

  // ↓ 为"防漂移"而冗余的派生字段（可重建，但常读）
  lastTouchedAt: number | null // 最近一次"推"的时间
  touchDays: number            // 累计推动天数
  lastOutcomeAt: number | null // 最近一次状态变化或回执（用于空转判定）
  reviewedAt: number | null    // 最近处理回执的时间（用于"待判断"）

  sortKey: string
  collapsed: boolean
  createdAt: number
  updatedAt: number
  closedAt: number | null
}
```

**为什么有 `lastTouchedAt` / `touchDays`**：
遗忘和空转要扫全部任务；每次都从事件表现算会拖慢树视图。它们是**可重建的缓存**，
提供 `rebuildTaskStats()`，任何时候都能从 `events` 重算并校验。

### 3.3 `task_links` —— 关系

```ts
type TaskLink = {
  id: string
  fromTaskId: string
  toTaskId: string
  kind: 'depends' | 'relates'  // depends: from 等 to；relates: 无向，存一条
  createdAt: number
}
```

索引：`(fromTaskId)`、`(toTaskId)`。建环检测只在写入时做一次。

### 3.4 `executors` —— 地图上的单位

```ts
type Executor = {
  id: string
  taskId: string
  kind: 'session' | 'human'
  sessionId: string | null
  personId: string | null
  label: string                // 这条挂载在干什么（不是会话标题）
  labelSource?: 'title' | 'manual' // 可选；title 跟随会话改名，manual 不覆盖（旧记录可缺省）
  archived?: boolean           // 执行者归档（按任务挂载，可逆）；缺省/false = 活跃
  archivedAt?: number | null   // 归档时间；活跃为 null
  intent: string               // 这一轮要它做什么
  state: 'running' | 'waiting' | 'failed' | 'idle'
  note: string
  orphaned: boolean
  lastActiveAt: number | null  // 来自 SessionSummary.updatedAt
  createdAt: number
  updatedAt: number
}
```

唯一约束：`(taskId, sessionId)` 唯一（同一个人也不重复挂同一任务）。

`archived` / `archivedAt` 只标记当前任务这一条挂载：不删除挂载，不停止或修改 DSH 会话，同一会话挂到其它任务互不影响；人执行者不归档。已归档执行者在任务抽屉与会话栏仍按真实四态展示（任务会话弹层隐藏已归档），但不参与任务级徽标聚合。DSH 原生归档集合（`workspaceRegistry.archivedSessionIds`）只在 Host 启动或读取图/任务详情、会话栏、`/sidebar-today`、会话选择器时单向传播到所有相关挂载（写 `archived: true` 和一条 `system` 的 `archive` 事件），取消 DSH 归档不自动恢复；新挂到已归档会话的挂载初始即已归档；会话仍在 DSH 归档中时拒绝恢复（先「取消归档并打开」）。

### 3.5 `days` —— 一天的账本（这张表是产品的心脏）

```ts
type Day = {
  date: string                 // PK, YYYY-MM-DD
  anchorTaskId: string | null  // 主线锚：今天只认这一条线
  line: string                 // 一句话："今天把 X 推到 Y"

  state: 'open' | 'closed'
  openedAt: number
  closedAt: number | null
  note: string                 // 复盘一句话

  // ↓ 派生快照（写入时增量更新；也可整日重算）
  planned: number              // focus 条数
  plannedTouched: number       // 其中被碰过的
  touched: number              // 今天碰过的任务数
  offAxis: number              // 不在锚子树、也不在 focus 里的任务数
  switches: number             // 任务间切换次数
  judgments: number            // 判断数（focus + 需要你，按任务去重）
  sessionTurns: number         // 今天的会话轮次（只记数）
  offAxisTurns: number         // 离轴的会话轮次（挂载任务全不在今日 focus）
  light: 'steady' | 'off' | 'scattered' | 'stalled' | null
  computedAt: number
}
```

**为什么把锚、一句话、快照都放进 `days`**：
它们回答的是同一个问题——"今天是什么样的一天"。拆成三张表只会让读取变复杂。
一天一行，五年也才 1825 行。

### 3.6 `focus` —— 今天的承诺

```ts
type Focus = {
  id: string
  date: string                 // 冗余，便于按天查
  taskId: string
  intent: string               // 今天推到哪一步（必填）
  isMainline: boolean          // 是否在 anchor 子树里（可在加入时快照，之后允许改）
  order: number
  state: 'planned' | 'done' | 'dropped'
  outcome: 'kept' | 'partial' | 'missed' | null  // 复盘时填
  source: 'carry' | 'pick' | 'manual' | 'review'
  createdAt: number
}
```

唯一约束 `(date, taskId)`。
`isMainline` **在加入时按当时的树快照计算并落库**——因为树会改，事后再算会改变历史。

### 3.7 `events` —— 人的动作（行为账）

```ts
type Event = {
  id: string
  at: number
  day: string
  taskId: string
  kind:
    | 'created' | 'status' | 'close'
    | 'attach' | 'detach' | 'delegate' | 'archive' | 'unarchive'
    | 'log' | 'answer' | 'accept' | 'reject'
    | 'receipt' | 'park' | 'unpark'
    | 'focus_add' | 'note'
  actor: 'human' | 'session' | 'system'
  refId: string | null         // executorId / sessionId / linkId
  text: string | null          // 一句话；kind='log' 时必填
  payload: unknown | null      // log 时为 { minutes?, logKind? }
}
```

**计入"推动日"的白名单**：`delegate / attach / log / answer / accept / reject / receipt / focus_add`。
**不计**：`created / status / close / note / detach / park / unpark / archive / unarchive`。
每任务每天最多算 1 天（`count(distinct day)`）。

`archive` / `unarchive` 记录执行者挂载的归档/恢复（`refId` 为 executorId）：人工操作 `actor: 'human'`，DSH 原生归档自动同步或挂到已归档会话时 `actor: 'system'`。只进时间线，不计入推动日。

> **`log` 取代了原来的一键 `touch`**：文本必填，记的是"我做了什么"，
> 不是一个没有解释的打卡数字。`payload.logKind ∈ think|talk|read|chase|other`，
> `payload.minutes` 可选且不参与任何计算。
>
> 把 `answer`（回答会话的提问）也算作推动：**回答问题也是推进这件事**。
> 这解决了"我只是在会话里回了几句，算不算干活"的争议。

### 3.8 `session_turns` —— 会话里的对话轮次

```ts
type SessionTurn = {
  id: string
  sessionId: string
  at: number
  day: string
  chars: number                // 只记长度，不存内容
  mode: 'queue' | 'steer' | 'free' | null
}
```

**来源**：DSH 的 `session/event` 事件流，过滤 `user/message`（已核对 `@deepseek-ai/dsh-session` 的类型）。
**只存元数据，不存正文**——这是隐私边界，也是"不显示会话内容"原则的延续。

- **只记挂了任务的会话**：没有任何 `executors` 挂载的会话，不记录。否则日志里全是无关对话。
- `mode` 只有本插件自己发出的指令能确定（排队/打断）；用户在 DSH 原生输入框里发的是 `free`。
- 会话被删除（`session/disposed`）时，对应 `executors.orphaned = true`，历史轮次保留。

**为什么不挂 taskId**：
一个会话可能同时挂 3 个任务，一轮对话属于哪个任务是**多对多歧义**。
归因放在查询时做：
- 若该会话挂载的任一任务在今日 focus 里 → 这一轮算"在轨"
- 若全部不在 → 算"离轴轮次"
这样不会因为任务改挂而污染历史。

> 这是本模型里**唯一一条能抓到"被对话带走"的信号**。
> 光看任务事件永远发现不了：人在会话里聊了两小时，任务上可能一行记录都没有。

### 3.9 `signal_acks` —— 漂移信号的"知道了"

```ts
type SignalAck = {
  id: string                   // 稳定身份，见下
  kind: DriftKind
  subjectId: string            // 任务 ID / 目标 ID / 'day'
  scope: string                // 日期，或 'week:2026-W50'
  ackedAt: number
  snoozeUntil: number | null   // "今天别再提"
  note: string
}
```

**身份 = `hash(kind + ':' + subjectId + ':' + scope)`**。
信号本身不落库（每次从数据算），只有"已读/稍后"落库。
这样信号规则可以随便改，不会和历史数据打架。

### 3.10 `people` / `settings`

```ts
type Person = { id: string; name: string; color: string; note: string }
type Setting = { key: string; value: unknown }   // 今日上限、停滞天数、判断数阈值等
```

---

## 4. 派生公式（全部可按天重算）

记 `TOUCH = ('delegate','attach','log','answer','accept','reject','receipt','focus_add')`。

```sql
-- 1. 失约：承诺了但没碰
plannedTouched(D) =
  SELECT count(DISTINCT f.taskId)
  FROM focus f JOIN events e ON e.taskId = f.taskId AND e.day = f.date
  WHERE f.date = D AND f.state <> 'dropped' AND e.kind IN TOUCH;

-- 2. 离轴：碰了，但不在锚子树、也不在今日承诺
offAxis(D) =
  SELECT count(DISTINCT e.taskId) FROM events e
  WHERE e.day = D AND e.kind IN TOUCH
    AND e.taskId NOT IN (subtree(anchor(D)))
    AND e.taskId NOT IN (SELECT taskId FROM focus WHERE date = D);

-- 3. 切换次数：按时间排序后，相邻两个事件的任务不同
switches(D) =
  相邻 TOUCH 事件对 (e1, e2) WHERE e1.day = D AND e1.taskId <> e2.taskId 的计数;

-- 3b. 离轴轮次：这一轮对话所挂的任务，全部不在今日 focus 里
offAxisTurns(D) =
  SELECT count(*) FROM session_turns st
  WHERE st.day = D AND NOT EXISTS (
    SELECT 1 FROM executors x JOIN focus f
      ON f.taskId = x.taskId AND f.date = D
    WHERE x.sessionId = st.sessionId
  );

-- 4. 判断数
--    其中 pendingReceipt(t) = 存在 receipt 事件且其 at > t.reviewedAt
judgments(D) =
  count(DISTINCT taskId) FROM (
    SELECT taskId FROM focus WHERE date = D AND state <> 'dropped'
    UNION SELECT taskId FROM executors WHERE state IN ('waiting','failed')
    UNION SELECT id FROM tasks WHERE pendingReceipt(t) AND status <> 'done'
  );

-- 5. 遗忘：目标 N 天没被碰
neglect(G) =
  today - coalesce(max(day) over subtree(G) where kind IN TOUCH, G.createdAt) > N
  AND subtree(G) 有未关闭任务 AND 未被 park;

-- 6. 空转：碰得多、没产出
spin(T, 7d) =
  count(DISTINCT day) >= 3
  AND coalesce(T.lastOutcomeAt, T.createdAt) < today - 7d
  AND T.status = 'doing';

-- 7. 暗推：AI 在跑，但不在今天的安排里
invisible(D) =
  EXISTS executor x JOIN tasks t ON x.taskId = t.id
  WHERE x.state = 'running'
    AND t.id NOT IN (SELECT taskId FROM focus WHERE date = D)
    AND coalesce(t.lastTouchedAt, 0) < startOfDay(D);
```

### 4.1 态势灯（不做综合分）

> 拒绝加权总分：权重是拍脑袋的，会制造伪精度。
> 用四条可解释的规则，输出一个**能被一句话说明**的状态。

| 灯 | 规则（按优先级） | 一句话 |
|---|---|---|
| `stalled` | `planned > 0 AND plannedTouched = 0 AND now > 15:00` | 今天说了要做，一件都还没碰 |
| `scattered` | `switches >= 8 OR judgments > 6` | 今天切得太碎 / 要判断的太多 |
| `off` | `offAxis >= 2 OR offAxisTurns >= 5` | 今天跑偏了 |
| `steady` | 其余且 `plannedTouched > 0` | 今天在线上 |
| `null` | 一天还没开始 | — |

优先顺序：`stalled > scattered > off > steady`。
每个灯都必须能点开看到**构成它的数字**——沙盘不能黑箱。

---

## 5. 写入时机（谁在什么时候写）

| 动作 | 写什么 |
|---|---|
| 打开今日 | upsert `days`（state=open，anchor 沿用上次） |
| 设锚 / 改一句话 | update `days` |
| 加入今日 | insert `focus` + `events(focus_add)` + 重算 `days` |
| 委托 | create 会话 → prompt → insert `executors` + `events(delegate, attach)` + 重算 |
| 回答会话 | `events(answer)`；**不自动把它加进今天**，只记一次推动 |
| 记一笔 | insert `events(kind=log, text, minutes)` + 更新 `lastTouchedAt/touchDays` + 重算 `days` |
| 收到回执 | `events(receipt)` → `pendingReceipt` 为真 |
| 接受 / 打回 | `events(accept/reject)` + update `tasks.reviewedAt` |
| 关闭任务 | update `status/closedAt/conclusion` + `events(close)` |
| 归档 / 恢复执行者 | update `executors.archived/archivedAt` + `events(archive/unarchive)`；DSH 原生归档单向同步写 `archive`（`actor: 'system'`） |
| park | update `tasks.parkedAt/...` + `events(park)` |
| 会话事件流 | insert `session_turns`（仅 user/message）+ 更新 `executors.lastActiveAt` |
| 会话被删除 | update `executors.orphaned = true`（不删历史轮次） |
| 过零点 / 打开新一天 | 冻结前一天 `days`（state=closed 或 auto），生成新行 |
| 复盘 | update `days.note/closedAt` + `focus.outcome` |

**禁忌**：任何 `days` 派生列都不能手填；只能用重算函数写。手填会让历史不可信。

---

## 6. 不变量（写入时校验）

1. `focus.taskId` 必须是未关闭任务；不能把 `done/dropped` 拉进今天。
2. `days.anchorTaskId` 必须是 `parentId = null` 的图根，且未关闭。
3. `focus(date, taskId)` 唯一；`executors(taskId, sessionId)` 唯一。
4. 任务终态不可回退；重做 = 新任务 + `relates(supersedes)`。
5. `depends` 禁自环、禁成环；两端同图。
6. `park` 覆盖子树：子树内任务不再触发停滞/逾期/偏离，但仍可被搜索和手动打开。
7. `events` 只追加，不改不删；修正用新事件。
8. `touchDays` 必须等于 `count(distinct day where kind in TOUCH)`；提供校验任务。
9. `session_turns` 不存正文；`chars` 为近似值。
10. 删除任务连带删 `focus/executors/events`；**不删会话**。
11. 执行者归档只改挂载行（可逆），不删挂载、不触发 DSH 归档/取消归档；DSH 原生归档同步是单向的，取消会话归档不自动恢复执行者。

---

## 7. ~~沙盘怎么读~~（已废弃，改为任务级依赖视图）

> 2026-12-12 反馈后：战区 / 迷雾 / 哨兵 / 战报全部删除，改为「上游 → 当前 → 下游」的依赖页。
> 下表仅作历史记录。


| 沙盘元素 | 数据来源 |
|---|---|
| **战区** | `graphs` |
| **前线** | `days.anchorTaskId` 的子树里未关闭的叶子 |
| **阵地** | `days` + `focus`（今天真正站住的点） |
| **侧翼** | `offAxis` 的任务（今天碰了但不在线上） |
| **迷雾** | `parkedAt != null` 的子树 + 无周期无执行者的任务 |
| **哨兵** | `depends` 未满足的阻塞点 |
| **单位** | `executors`（颜色 = state） |
| **战报** | `days.light` + 六种漂移信号 |
| **补给** | 收集箱（`graphId = null`） |

**沙盘的三条读法**（也是 UI 的三行摘要）：

```
今天在线上：front 3 个点，2 个在动
今天偏出去：side 2 个点，其中 1 个是会话轮次带走的
明天要注意：迷雾里 3 条分支，最长 12 天没碰
```

---

## 8. 容量与生命周期

| 数据 | 五年量级 | 策略 |
|---|---|---|
| `tasks` | 3k–8k | 永久 |
| `events` | 10 万–30 万 | 永久（可导出）；超过 2 年可归档 |
| `session_turns` | 每年 1 万–3 万 | 保留 1 年，之后只留每日计数 |
| `days` | ~1825 | 永久（这是最有价值的历史） |
| `focus` | ~5000 | 永久 |

单个 KV domain 完全撑得住；树视图只需要 `tasks` + `executors`，不扫事件。

---

## 9. 明确不存的东西

| 不存 | 为什么 |
|---|---|
| 会话正文 / 工具调用 / token | 隐私 + 产品边界（要聊回 DSH） |
| 每个任务的停留时长 | v1 不做；先看动作，不看分钟。避免"计时器焦虑" |
| AI 生成的漂移评分 | 会让信号不可解释；灯必须是规则的 |
| 心情 / 情绪 | 不是这个产品的事 |
| 用户画像 | 单人本地，没有"用户"这个概念 |

---

## 10. 一句话

> **意图账、行为账、结果账——三本账对完，漂移自己就浮出来了。
> 数据结构不是为了记录任务，是为了每天能算出那一个差值。**
