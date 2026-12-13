# DSH 原生能力：写一个"监听其他会话并触发规则"的管家插件

> 2026-12-12 一手调研。对象：本机已安装 **@deepseek-ai/dsh 0.2.3-alpha.4**（`/home/zzz/.nvm/.../node_modules/@deepseek-ai/dsh`）。
> 证据一律指到包名 + `src/*.ts` 符号或 `README.md` 章节；`docs/` 指安装目录下 `dsh/docs/`。标"未确认"的是读代码推断但没跑通的。
> 只读调研，未修改 DSH 安装目录。

## 一句话结论

**能做，而且不需要任何新内核 API**：DSH 的 Host 侧事件是全局 Cordis emitter，`ctx.on('session/event' | 'turn/end' | 'approval/asked' | 'agent/status' | 'agent/error' | 'api-session/*' | 'goal/changed')` 天然对所有**在进程内驻留**的会话广播（`dsh-session-store` 对已 attach 的 session 逐个 emit，`dsh-agent` 的 `agent/*` 由 registry 全局 dispatch）——"订阅别人的会话"这件事是现成的。**缺的只有三块拼接料**：① 冷会话（未驻留）不能 push 监听，只能 `sessionController.wait()`/`list()` 轮询，或我先把它 `resolveAgent()` 唤醒；② "等用户输入/等审批"没有专用事件，要用 `sessionController.state().pendingInput`（`'approval' | 'question' | 'other'`，从网关 pending Remote Events 采样）拼，且 `observeState` 不会因 pendingInput 变化而重发；③ 没有任何 hook/规则系统，规则引擎、空闲超时计时器、动作分发全要自己写。`dsh-schedule` 已经示范了"跨会话投递消息"的完整正确姿势，可直接抄。

## 一、事实表（能力需求 ↔ DSH 现有接口）

| 能力需求 | DSH 现有接口 | 包/文件 | 可用度 |
|---|---|---|---|
| 订阅**任意**会话的事件流 | `ctx.on('session/event', (session, event) => …)`、`ctx.on('session/created' / 'session/disposed')` | `dsh-session` README「Use this package」示例；声明在 `docs/subsystems/session.md` §`session/event` — emit；实现 `dsh-session-store/src/index.ts` `invokeContainedSessionObservers()` / `SessionStore.announce()` / `#appendEvents()` | **现成**（但只对 store 内已 attach 的会话） |
| 会话级"正在跑/空闲" | `ctx.on('agent/status', ({ agent, status }) => …)`，`AgentStatus = 'idle' \| 'running'` | `dsh-agent/src/runtime-types.ts` L136、L310 | **现成** |
| 回合结束 + 结束原因 | `SessionEvent 'turn/end' { turn, reason }`，`reason.kind ∈ completed/aborted/blocked/error/max-tokens/interrupted/forked` | `dsh-session/src/types.ts` L193–290 `TurnEndReasonMap` | **现成** |
| 回合失败（含无落点失败） | `ctx.on('agent/error', { agent, turn, step, error })`；durable 失败在 `turn/end.reason.kind='error'` 带 `LlmFailure` | `dsh-agent/src/runtime-types.ts` L430；`dsh-session/src/types.ts` `TurnEndReasonMap['error']` | **现成** |
| 人工插话（用户打断） | `turn/end.reason.kind='aborted'` + `AgentCancelCause { kind: 'user' \| 'parent' \| 'hook' \| 'disposed' }` | `dsh-session/src/types.ts` L181–185、`TurnEndReasonMap['aborted']` | **现成**（需自己判定"用户主动发新消息"也看 `user/message`） |
| 等审批 | durable 审计对 `approval/asked` / `approval/decided`（log-only，非 surface） | `dsh-user-approval/src/types.ts` L34–59 | **需拼接**（asked 有、decided 前无 push 事件；见第四节） |
| 等用户回答问题 | durable `userQuestions` 投影（open/continued/settled）；`user-questions/request` waterfall | `dsh-user-questions/src/projection.ts` L317 `userQuestionProjectionDefinition`；`src/types.ts` L145–176 | **需拼接** |
| "有人在等输入"的聚合信号 | `sessionController.state().pendingInput: ('approval'\|'question'\|'other')[]`；`wait().reason: 'idle' \| 'input-required' \| 'timeout'` | `dsh-api-session-controller/src/state/controller.ts` L164 `pendingInput()`、L192 `computeWaitAction()`；`src/types.ts` L538–579 | **需拼接**（采样自 `typertGateway.getPendingRemoteEvents()`，`observeState` 不因它变而重发） |
| 会话列表 / 状态快照 | `sessionController.list({}, signal) → { items: SessionSummary[] }`：`sessionId, agentAvailable, running, blank, updatedAt, parentSessionId?, origin?, cwd?, formatStatus?, projections?` | `dsh-api-session-controller/src/list.ts` L99–112；`src/index.ts` L215 `@Remote('list')` | **现成**（含 `running`，**不含** waiting/approval 字段） |
| 可订阅的单会话状态流 | `sessionController.observeState({sessionId})` (AsyncIterable)、`observeEvent`、`observeProjections`、`follow`、`control` | `dsh-api-session-controller/src/index.ts` L369–435 | **现成**（Host 侧直调需 `AsyncIterable` 消费；`control` 是全局 live 控制帧） |
| 全局 live 事件（Host 内可直接 `ctx.on`） | `api-session/added` `api-session/removed` `api-session/status(sessionId, running)` `api-session/activity` `api-session/error(sessionId, message)` | `dsh-api-session-controller/src/types.ts` L607–653，emit 点 `src/index.ts` L160–180 | **现成**（API 层已把这些**转发给 Client**：`src/remote-events.ts`） |
| 跨会话发一条消息 | `Agent.followup(msg)` / `Agent.steer(msg)`；或 `sessionController.resolveAgent(id)` 取 Agent 再发；或 Remote `session.prompt` | `dsh-agent/README.md`「Drive an agent's conversation」；`dsh-schedule/src/runtime.ts` L383 `send()`；`dsh-api-session-controller/src/index.ts` L204 `resolveAgent()`、L283 `prompt()` | **现成**（抄 schedule 的 followup+flush） |
| 唤醒冷会话（未驻留） | `sessionController.resolveAgent(sessionId)`（共享一次冷恢复、恢复后常驻） | `dsh-api-session-controller/src/index.ts` L204；`dsh-tool-session-control` 用法 | **现成** |
| 起新会话 | `sessionController.create({ sessionId?, cwd?, agentPreset? })` + `resolveAgent()` | `dsh-api-session-controller/src/index.ts` L240；`dsh-schedule/src/runtime.ts` L502 `createAgent()` | **现成** |
| 跑脚本 | `ctx.shell` / `dsh-subprocess`（`plugin_manager` 之外；也可 `dsh-jobs-local` 起后台作业） | `dsh-shell` / `dsh-subprocess-local` | **需拼接** |
| 目标阻塞 | `SessionEvent 'goal/change'`；`ctx.on('goal/changed', { agent, change })`；`GoalPhase = 'active'\|'paused'\|'blocked'\|'complete'`；`blockedReason { code, message }` | `dsh-goal/src/domain.ts` L66、L115；`src/types.ts` L45–67 | **现成**（`goal/changed` 是 emit，可全局监听） |
| 空闲超时 | Cordis `ctx.setTimeout`（`cordis-plugin-timer`）；`agent/whenIdle()` | `dsh-agent/src/runtime-types.ts` L221 | **缺失**（无内建"空闲 N 分钟"事件，须自己计时） |
| 事件过滤：只要"别的会话" | `SessionHeader.origin?: 'subagent'\|'side'`、`parentSession`、`delegationDepth` | `dsh-session/src/types.ts` L97–146 | **现成** |
| 显示在界面上提醒 | `ctx.webServer.register({ kind:'prefix', path, auth:'required', handler })` + Client 半（`dsh.client`）；或复用 `ctx.typertGateway.registerRemoteEvents` / 自己的 `@Remote` 服务 | `dsh-host-webserver/src/index.ts` L520 `register()`；`dsh-api-gateway/src/index.ts` L319 | **需拼接** |
| 规则/钩子系统 | **不存在**。全仓只有 `agent/*` waterfall 拦截点（`agent/pre-step`、`agent/turn-stopping`、`agent/request-error`、`approval/request`、`user-questions/request`、`workspace/session-activity`、`schedule/resolve-agent`）。`hook/invoked`、`hook/result` 只是**会话日志里**的外部 hook 审计事件（`dsh-session/src/known-event-types.ts`），不是可注册的 hook API | `dsh-agent/src/runtime-types.ts` L340–430；`docs/agent-lifecycle.md` | **缺失** |

### 关键细节（别踩）

- **`session/event` 是"后提交、fire-and-forget"**：listener 异常只被 log，不会让 append 失败（`docs/subsystems/session.md` §`session/event`）。因此规则触发**不能阻塞**会话，要在自己的异步队列里跑。
- **`session/event` 只对 store 内会话发**：`dsh-session-store/src/index.ts` `#appendEvents()`/`commit()` 只有 `attachments.get(this)` 命中（即 `enter()`+`announce()` 过）才 `session/event`。冷会话（未驻留、外部进程写的）**不会有**这个事件——这是"监听别人会话"最大的坑。
- **`agent/*` 事件是 scope-filtered dispatch**（`dsh-scope`）：不带 scope 的 listener 收全部；`agent.ctx.on(...)` 只收那一个。所以管家插件用**根 ctx** `ctx.on('agent/status'|'agent/error'|'goal/changed')` 就是全量。
- **`goal/changed` 是 `agentEvents(...).emit(...)`**（`dsh-goal/src/index.ts` L625），同 `agent/status` 一样全局可听。
- **`session/disposed` 的语义**：`dsh-session-store/src/index.ts` L724 + `docs/subsystems/session.md` L1654 —— 会话**离开 store** 时发（不等于“会话被删除”）。监听会话生命周期的正确样板是 `dsh-session-auto-resume/src/index.ts` L126：`ctx.on('session/event', (session, event) => this.observe(session, event))`，再在 `observe()` 里只看 `turn/start` / `turn/end`。
- **`turn/end` 只在回合关闭时一条**，成功/失败/中断都通过 `reason.kind` 区分；"失败但无 durable 位置"的走 `agent/error`。两条都要听才不漏。

## 二、跨会话发消息 / 会话控制工具

| 工具 | 包 | 作用 | 我对"监听"的判断 |
|---|---|---|---|
| `session_send_message({ session_id, message })` → `{ message_id }` | `dsh-tool-session-control`（`src/index.ts` L70；**默认关闭**，需 profile patch 打开 `tool-session-control` 行） | 给**另一条普通会话**发消息：运行中下次输入边界读；空闲则起一轮；未驻留先恢复。回执只代表"收件箱接受"，**不代表收到回复**。自己 / subagent-owned / 归档会话会报 `SESSION_MESSAGE_*` | 它是"**发**"的原语，不是"观察"。要"发完等对方答完"得自己 `whenIdle()`/听 `turn/end` |
| `session_search` / `session_event_search` / `session_trace` / `session_event_trace` / `session_event_read` | `dsh-tool-session-query`（`src/index.ts` L67–114，5 个只读工具，opt-in） | 只读历史检索/关系追踪/事件读取；跨会话授权要求 **cwd 完全一致** | 纯事后检索，无实时性 |

**关于 OpenClaw 式 `sessions_send(watch:true)`：DSH 没有等价物。**
- 最接近的是 `SessionController.wait()`（`src/state/controller.ts` L51–120）：`{ sessionId, timeoutMs, afterSeq, maxMessages }` → `{ reason: 'idle'|'input-required'|'timeout', state, output }`，**一次只等一个会话、有超时、会返回 bounded 助手输出**——可以每 N 秒对 N 个会话轮询，但那不是 push。
- 真正的近似物是 **`resolveAgent()` 唤醒 + `ctx.on('session/event')`**：只要目标会话驻留在本进程，`turn/end` 就是 push 的；不驻留就只能冷读（`ctx.sessionQuery.readSession()` / `sessionQuery.listSessions()` 带 `live`/`persisted` 标记）或轮询 `sessionController.list()` 的 `running`。

## 三、已有近似能力清单（能覆盖哪一段、不能覆盖哪一段）

- **`dsh-agent-team`**（`README.md`「Shared task board」「Waiting and interruption」；`src/journal.ts`、`src/projection.ts`、`src/types.ts` L177–185 `team/mode`、`team/task`、`team/message/*`）：给**同一棵 subagent 树**加 durable 共享任务板（CAS 认领、依赖、写区冲突告警），任务变更写进 Lead 的会话日志。**能**：作为"监听规则要写回的分发对象/状态表"的参考；`team/*` 事件可从 `session/event` 里顺带看到。**不能**：它只服务一棵树（root+descendants），不是任意会话；而且明确"任务变化不结束 wait、不给 inbox 塞输入、不唤醒空闲 Agent"——没有事件触发动作。
- **`dsh-subagent` + `dsh-tool-subagent-control`**：`startActivation({ …, delivery: 'parent' })` 在子代理结束时给**父**一条完成通知（`dsh-subagent/README.md`「Local and external children」）；`wait_agent` 只等**调用者自己的**下一步 inbox（`dsh-tool-subagent-control/README.md` §wait_agent）；`list_agents` 返回 `{ running, limit, agents }`。**能**：这是 DSH 唯一的"父观察子"现成链路，可作事件模型样板。**不能**：只沿父子边、只对"我 spawn 的"生效；`wait_agent` 等的是 inbox 而不是子代理状态，且不消费输入。
- **`dsh-goal` + `dsh-goal-round-driver`**：goal 是"同一会话内"一条长任务（`README.md`「What each round does」）；driver 在 `agent/status`→`idle` + goal `active`+`armed` + 还有余量时塞一轮 goal prompt（`src/index.ts` L274 `ctx.on('agent/status')`、L338 `ctx.on('session/event')` 只看 `user/message`/`turn/end`）。**能**：这是**最像"监听→触发"的现成参照**（idle 驱动 + `turn/end.max-tokens`/`aborted.disposed` 的停止规则 + revision fence 防重复触发），`goal/changed`、`GoalPhase='blocked'` 是我要的"目标阻塞"信号。**不能**：只管自己的会话；不跨会话；没有"规则"概念。
- **`dsh-schedule`**（`src/runtime.ts` L383 `send()`、L498 `activate()`、L502 `createAgent()`；`README.md`「Delivery targets」）：定时/重复投递到 `session`（复用既有）、`new_once`、`new` 三种目标；投递= `createUserMessage({ source: { kind: 'schedule' } })` + `agent.followup()` + `await ctx.sessions.flush()`；未驻留目标走 `resolveAgent()`（`sessionController`）。**能**：**跨会话投递的标准写法直接可抄**（消息 source、flush 校验、唤醒、`new` 目标建会话）。**不能**：触发条件是时间，不是事件；它自己的 `schedule/changed` 也不是通用事件总线。
- **`dsh-jobs`**（`src/types.ts` L304 `JobEvents.subscribe(filter, listener)`；durable `job/registered` / `job/settled`）：后台作业有真正的事件流 subscribe，且结算时由 `dsh-tool-jobs` 变成**会话内通知**。**能**：作为"事件订阅 API 设计"的样板；也能当我的"跑脚本"动作的执行后端。**不能**：作业**归属于发起它的会话**，别的 agent "不能读也不能停"（README「The ownership boundary」）；不是会话级状态。
- **`dsh-workflow`**（`README.md`「The model-facing path」）：模型写的 JS 脚本 fan-out subagent 并返回一个 JSON。**能**：多步动作编排（"跑脚本"动作可以实现成 workflow）。**不能**：运行期屏蔽中间过程、阻塞父回合到结束，没有任何"监听/等待外部会话"的钩子。
- **`dsh-session-reference`**（`README.md`「What the agent gets」）：把别的会话的**有界只读快照**作为不可信上下文塞进当前会话（`@[label](dsh-session:…)`）。**能**：让我在触发时"把对方上下文带给下一个动作"。**不能**：快照不可变、只在发消息那一刻捕获，不是订阅。
- **`dsh-session-auto-resume`**（`src/index.ts` L126 `ctx.on('session/event', …)`；`domain.ts` 的 `session_auto_resume` 存储域 + host-only 投影 `sessionAutoResumeTurn`；`gateway` 的 Remote `watch`/`decide`）：启动扫描 + 监听 `turn/start`/`turn/end` 写标记 + 恢复队列 + Web 卡片。**能**：**这就是"如何监听会话生命周期"的官方样板**——`session/event` 收 `turn/end`、用 storage domain 持久化、用 `resolveAgent()` + `followup()` + `flush()` 续上、用 Remote stream 推 UI。**不能**：只管重启恢复，不做规则。

## 四、用户输入 / 审批类事件的可感知性

| 场景 | 有无公开 push 事件 | 细节 |
|---|---|---|
| **等审批** | **半有**：`approval/asked` 是 durable 事件，能从 `ctx.on('session/event')` 收到；**没有** "这条审批被答复/撤回"的独立 emit（只有后来的 `approval/decided` 落日志，`dsh-user-approval/src/index.ts` L240 `request()` 里 asked → `decide()` → decided） | 想**介入**审批：注册 `approval/request` waterfall（`src/types.ts` L87–91，`@mode waterfall`，agent-scoped）。但注意政策 `'never'` 在 `decide()` 里**先于一切 listener** 直接拒绝（L300 注释），所以 listener 不能"广泛接管"。`ctx.userApproval` 也没有公开的"在途请求列表" |
| **等用户回答** | **半有**：`user-questions/request` waterfall（`dsh-user-questions/src/types.ts` L168–176）；答案通过 Remote `answer` 进入（`README.md`「Ask a question」）；`userQuestions` 投影持久化 open/continued/settled | 投影可从 `ctx.sessionProjections` 的 handle 读，但投影注册是**包私有的**（`projection.ts` L317 未导出到服务方法），第三方要自己写 `sessionProjections.register()` 一个同源折叠去重算 |
| **"有人在等"的聚合态** | **有间接的**：`sessionController.state().pendingInput` 返回 `'approval' \| 'question' \| 'other'`，来源是 `ctx.typertGateway.getPendingRemoteEvents()`（`dsh-api-gateway/src/index.ts` L319）——即"本进程里**已转发给某个 Client 且尚未结算**的 Remote 事件" | 三个限制：① `pendingInput` 变**不会**让 `observeState` 重发（`types.ts` L547–549 注释原话）；② 它统计的是 forwarded events，**没有 Client 连着的 Host 可能看不到**；③ `computeWaitAction` 只在 `wait()` 轮询时采样，所以实用做法是"事件驱动 + 低频 `wait({timeoutMs})` 兜底" |
| **通用拦截点** | `agent/pre-step`、`agent/turn-stopping`、`agent/request-error`（`dsh-agent/src/runtime-types.ts` L340–418） | 是给**一个 agent 自己**做拦截的，不是给"别人会话"做广播的；要按 agent 装就得 `agent.ctx`，即必须在那 agent setup 时介入（我做不到事后给别人挂） |

**结论**：等审批 / 等回答**没有干净的第三方 push 事件**。可行方案 = "durable 事件（asked、tool call 开始）+ `state().pendingInput` 采样 + `wait()` 兜底"三件拼起来，并在 UI 上标注"可能延迟一个轮询周期"。

## 五、落点：怎么写这个插件

### 挂载方式（与现有 `goal-graph` 一致）

1. 包声明 `dsh.bundle.patch = ./cordis.patch.yml`，patch 里 `- insert: [{ id: session-steward, name: '@local/dsh-session-steward' }]`。
2. `index.mjs` 导出 `name`、`inject`、`apply(ctx, config)`；用 `ctx.inject([...], cb)` 延迟绑定可选服务（`sessionController`、`agents`、`sessions`、`goal`、`sessionQuery`、`webServer`），**返回 disposer**。
3. 事件监听一律挂在 `ctx.on(...)`/`ctx.effect(...)` 上，插件卸载自动解绑。

### 最小可行接入路径（5 步）

```js
// 1) 硬依赖：会话存储 + 事件源
export const inject = ['sessions']            // ctx.sessions 提供 session/event、session/created、session/disposed
export function apply(ctx, config) {
  const rules = loadRules(config)             // 用户预设规则：on + match + action
  const queue = createSerialQueue()           // 规则必须在异步队列里跑，不能阻塞 session/event（fire-and-forget）

  // 2) 全局监听：不需要"订阅别人"，根 ctx 天然收全部
  ctx.on('session/event', (session, event) => {
    const who = session.id
    if (isMine(who)) return                    // 排除自己 spawn 的 / 当前会话
    switch (event.type) {
      case 'turn/start':        return armIdleTimer(who, event.time)      // 空闲超时计时器起点
      case 'turn/end':          return emit({ kind: 'turn-' + event.data.reason.kind, who, event })
      case 'approval/asked':    return emit({ kind: 'needs-approval', who, event })
      case 'goal/change':       return emit({ kind: 'goal-' + event.data.phase, who, event })
      case 'user/message':      return emit({ kind: 'human-input', who, event })
    }
  })
  ctx.on('agent/status', ({ agent, status }) => { if (status === 'idle') armIdleTimer(agent.id) })
  ctx.on('agent/error', ({ agent, error }) => emit({ kind: 'failed', who: agent.id, error }))

  // 3) 兜底轮询（冷会话 + “等输入”状态，事件都不覆盖）：低频 wait()
  let ctl
  ctx.inject(['sessionController'], (c) => {
    ctl = c.sessionController
    const ac = new AbortController()
    const timer = ctx.setInterval(() => { void poll(ac.signal) }, 15_000)
    async function poll(signal) {
      for (const row of (await ctl.list({}, signal)).items) {      // SessionSummary: sessionId/agentAvailable/running
        if (!watchSet.has(row.sessionId)) continue
        const w = await ctl.wait({ sessionId: row.sessionId, timeoutMs: 1 }, signal)  // reason: idle|input-required|timeout
        if (w.reason === 'input-required') emit({ kind: 'needs-input', who: row.sessionId, state: w.state })  // state.pendingInput: 'approval'|'question'|'other'
      }
    }
    return () => { ac.abort(); ctx.clearTimer(timer) }
  })

  // 4) 动作：全部走同一条“发消息”原语（抄 dsh-schedule/src/runtime.ts send()）
  async function send(sessionId, text) {
    const found = await ctl.resolveAgent(brandString(sessionId))   // 驻留就复用，冷会话共享一次恢复
    if ('error' in found) return found.error
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'session-steward' } })
    found.agent.followup(message)
    await ctx.sessions.flush(found.agent.session)                  // durability barrier（schedule 同款）
    return { messageId: message.id }
  }
  // 动作分发：greet / sendText / newSession(ctl.create()+resolveAgent()) / runScript(ctx.shell) / notifyUI(见 5)
}
```

```js
// 5) UI 提醒：Host 侧开路由，Client 侧轮询或 SSE；最小实现
ctx.inject(['webServer'], (w) => {
  const off = w.webServer.register({ kind: 'prefix', path: '/session-steward', auth: 'required', handler })
  return () => off()
})
// Client 半：package.json `dsh.client.{platform:'web', inject:[...]}`，由 dsh-client-modules 发现（同 goal-graph）
```

### 必须自己做的四件"内核没有"的事

1. **规则引擎**：`{ on: 'turn-completed' | 'turn-error' | 'needs-approval' | 'needs-input' | 'idle-timeout' | 'goal-blocked' | 'human-interrupt', match: { origin?: 'subagent', cwd?, sessionId? }, action: { type: 'greet' | 'send' | 'new-session' | 'script' | 'notify', payload } }` —— 没有内建 schema，全部自定义并持久化到自己的 storage domain。
2. **空闲超时**：没有内建事件。计时器必须在 `turn/start`/`agent/status=running` 时重置，在 `turn/end` 时取消；且**要判"是否真的空闲"**（`ctx.agents.get(id)?.status`），因为 `turn/end` 之后可能马上有排队输入。
3. **防自激**：我的 `send()` 会在目标会话里产生 `user/message` → 触发 `turn/start` → 又触发规则。必须给自己的消息打 `source.kind: 'session-steward'`（merge-extensible `MessageSourceMap`，如 `dsh-schedule/src/runtime.ts` L6–10 的做法），并在规则匹配时忽略。
4. **冷会话策略**：要么明确"只监听驻留会话"（简单、靠 `agent/status`），要么"监听就唤醒"（`resolveAgent()`，代价是会话变成 live 且常驻）。**不能**两者都要而不付代价。

## 六、未确认项

1. **`ctx.typertGateway.getPendingRemoteEvents()` 在无 Client 连接时是否为空** —— `pendingInput` 依赖它，若为空则"等审批/等回答"在纯 CLI/headless 下完全看不到。未实验验证。
2. **`sessionController.state()` 对冷会话** 走的是 `historyController.usingObservation(...)`（`state/controller.ts` L146–160），冷会话的 `cursor` 是否每次读都追加"中断回合修复"事件、是否污染会话日志：未验证。
3. **`observeState` 的唤醒条件**：`types.ts` 注释明确"pendingInput 变化不触发"，但 `state/listener.ts` L42–45 监听了 `session/event` 与 `agent/status`——是否还会被工具事件（如 `tool/call` 开始的 ask_user）唤醒，未逐条核对。
4. **`goal/changed` 从根 ctx 监听时是否真能收到全部 agent 的变更**：`agentEvents(this.ctx, agent).emit('goal/changed', …)`（`dsh-goal/src/index.ts` L625）用的是哪个 ctx 决定 scope。`agentEvents` 默认 `agentCarrier(agent)`，理论上全局可听，但没跑通。
5. **`session/disposed` 是否等价于"会话关闭"**：代码是"离开 store"；一个从不驻留的冷会话永远不发它。所以"会话结束"这个规则维度**可能根本不存在**，只能用"最后一条 turn/end + 时间"推断。
6. **`approval/request` waterfall 能否"观察但不决定"**：`next()` 传递可行（`dsh-user-approval/README.md`「Composing answerers」），但 listener 拿不到"请求已悬挂多久"；且顺序不是优先级。
7. **`dsh-tool-session-control` 打开的 patch 写法**：README 给的是 `- id: tool-session-control / disabled: false`，未在本机 profile 验证该行的确切 id。
8. **`ctx.webServer` 路由 + Client 半的最小提醒**：`goal-graph` 已有同构实现（`index.mjs` 的 `webServer.register({kind:'prefix', …})`），但"浮层/角标"这类全局提醒需要 `shell.overlay` slot（见 `dsh-session-auto-resume/README.md`「Recovery card」），未验证第三方插件能否注册该 slot。
9. 未逐条核对 `dsh-session-stats` / `dsh-timeline`：前者只有 `sessionStats` 投影（turn/step 计数与耗时，`README.md`「Summary」），后者是单会话任务树 UI（实验特性，默认关），**均不提供跨会话事件订阅**——只能作展示，不作触发源。