# 会话管家：监听他人 AI 会话并在状态变化时自动触发动作

> 2026-12-12 调研。范围：2026-12 前已存在的产品/插件/协议。
> 标注约定：**【一手核实】**= 我实际抓取并阅读了该页面（多为官方 docs 或源码）；**【二手】**= 仅见搜索摘要或第三方整理；**【推断】**= 我的分析，非原文。

---

## 结论先行

**有整机，但都不在 DSH 上；且"跨会话自动行动"在 2026-12 已是两家头部工具的正式能力。**

- **最接近整机的是 Claude Code**：`ListAgents` + `SendMessage` + **`notify_when_idle`** 让你派生的会话监听**你在本机开的任意其他会话**，被监听方 idle 时**自动起一个新的 turn**；官方文档明确把"另一个 supervisor 会话监督后台工作"写成合法用法，并提供 `claude agents --json` 作为脚本化状态源[CCX](https://code.claude.com/docs/en/cross-session-messaging)、[CAV](https://code.claude.com/docs/en/agent-view)。这是**通知/行动合一**的，不是仅通知。
- **把"状态 → 动作"做成配置化产品的是 Shoal 的 Robo supervisor 和 Multica 的 issue wakeups**：Shoal 是"轮询 status + 自动批准 safe prompt + 模糊则升级给人"的常驻监督循环，且有 TOML 配置与 fish event hook[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)；Multica 是"条件（时间/评论/字段变化/某 run 结束/子任务关闭/PR CI/另一 issue 状态/25 个原始事件）→ 唤醒某 agent 并执行一段指令"的声明式规则[WU](https://www.multica.ai/docs/issue-wakeups)。
- **状态机与事件词表**不要自创：A2A 给 9 值 `TaskState` + `SubscribeToTask` 第三方订阅[PROTO](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)；AG-UI 给 `RunFinished{outcome:{type:"interrupt"}}` + `reason` 三分法（`tool_call`/`input_required`/`confirmation`）[AGUI-I](https://docs.ag-ui.com/concepts/interrupts)；OpenClaw 给了一套**信号日志 + watcher 游标 + `changesSince` 对账**的完整实现范式[OCS](https://docs.openclaw.ai/concepts/session-state)。
- **DSH 侧**：**没有任何现成的管家插件**。但一等公民原语**已经齐了两半**——`session/event` 事件总线、`agent/turn-stopping` 可介入钩子、`session_send_message` 跨会话投递、`steer()` 注入。**唯一真缺的是"watcher 注册表 + 规则引擎 + 跨会话状态词表"**，而 DSH 的 `AgentStatus` 目前只有 `'idle' | 'running'`，**没有 `blocked` / `needs_input`** —— 这正是管家最想要的信号。

**一句话**：整机在别家（Claude Code 最完整，Shoal/Multica 最像"规则引擎"），DSH 上是**自建**，且工作量集中在"状态词表 + watcher 注册表"两块，机制层几乎不用造。

---

## 对比总表

| 产品 | 监听对象 | 监听来源 | 触发后能做什么 | 与"管家"的差距 | 链接 |
|---|---|---|---|---|---|
| **Claude Code**（cross-session messaging） | **你在本机开的任意其他 session**（含 background session），不含云/远端（仅"发消息"可用） | 事件（per-session socket）+ `notify_when_idle` 一次性订阅 | **发消息**；目标 idle 时**自动起新 turn**；**订阅 idle 通知**（通知方 idle 也会被起 turn） | 无"规则文件"；一次只订一条通知且 12h 过期；不能批处理/无持久裁决 | [CCX](https://code.claude.com/docs/en/cross-session-messaging) |
| **Claude Code**（hooks） | 自己这个 session（+ 其 teammate/subagent） | hook 回调（同步，可 block） | **续跑 turn**（`Stop` exit 2 / `decision:"block"` + `reason` 变成新一轮 user prompt）；**拦住 teammate 变 idle**；跑任意脚本 | 作用域是"自己 + 自己的 team"，**看不到非 team 的外来 session** | [CCH](https://code.claude.com/docs/en/hooks) |
| **Claude Code**（agent view） | 本机全部 background sessions | **`claude agents --json` 轮询**（官方支持） | 仅展示 + 跳转/peek；`--json` 供"另一个 supervisor 会话"消费 | 本身不自动行动；状态机只到 `blocked` 粒度 | [CAV](https://code.claude.com/docs/en/agent-view) |
| **Codex**（hooks） | 自己这个 thread | hook 回调 | **`Stop` hook 自动新建 continuation prompt 续跑**；`notify` 数组跑任意命令 | 同上，无跨会话 | [CXH](https://learn.chatgpt.com/docs/hooks) |
| **Shoal**（robo supervisor） | **它管理的整个 fleet**（它自己 spawn 的 worktree 会话） | **轮询** status（regex 解析 tmux pane）+ **lifecycle hook 事件** `session_created`/`session_killed`/`status_changed` | **自动批准** safe prompt、路由下一任务、升级给人、macOS 通知；fish `__shoal_on_waiting` 事件 | 只管自己 spawn 的会话；"safe"判断靠 LLM 读 pane，非规则表 | [ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md) |
| **Multica**（issue wakeups） | issue 上的 agent run，以及**另一 issue 的状态**、PR、子任务 | **轮询/条件评估**（约 30s 一次）+ 事件（comment.created 等 25 个原始事件） | **唤醒 agent 起新 run 并执行预设指令**；超时也会有动作（wake 或静默结束）；带触发历史 | 对象是 issue 不是 session；无"任意 session 监听"；LLM 有自激风险（见反模式） | [WU](https://www.multica.ai/docs/issue-wakeups) |
| **OpenClaw**（session-state） | **任意 agent-qualified session**，显式 `sessions_send watch: true`；**包括它没 spawn 的** | **持久信号日志**（30天/5万行）+ watcher 游标，**事件驱动 + 对账** | 给 watcher 发**一条**内部通知（模型可见上下文）→ watcher 自己决定行动；可配 `standing-orders` 授权动作 | **只通知不行动**（行动靠 agent 自己读规则）；v1 无 unwatch、不跨 Gateway 进程 | [OCS](https://docs.openclaw.ai/concepts/session-state) |
| **OpenClaw**（codex supervision） | **接管的原生 Codex/Claude 会话**（catalog → adopt） | 轮询上游 transcript（按 cadence） | 接管后在 OpenClaw 里继续对话；纳入 session-state 监听 | 接管 ≠ 只观察；会 fork/resume 原生 thread | [OCS](https://docs.openclaw.ai/concepts/session-state)、[OCSX](https://docs.openclaw.ai/plugins/codex-supervision) |
| **Conductor** | 它自己建的 cloud workspace/session | **HTTP API 轮询** `/v0/sessions/{id}/status` + `messages?after=` | **向 agent 发消息/prompt**，运行中发消息会被 steer 进当前 turn | 纯 API，无规则引擎；"管 Conductor 自己" | [COND](https://www.conductor.build/docs/api) |
| **Cline**（hub-spoke） | 同一 hub 下的所有 session（多客户端共享） | hub daemon 的 session state + event routing over WebSocket | session 跨客户端存活、可被多客户端观看/控制；可调度 agent | 是**传输/托管层**，没做"条件→动作" | [CLINE](https://docs.cline.bot/sdk/architecture/hub-spoke) |
| **Vibe Kanban** | 它自己 spawn 的 workspace session | UI 状态 / MCP 工具 | 看板拖拽改状态 → 建 worktree 起 agent；MCP `vk_move_card`/`vk_retry_card` | 无"状态→自动动作"规则；无跨会话 [二手] | [VK](https://github.com/BloopAI/vibe-kanban) |
| **A2A**（协议） | 任意 task | **`SubscribeToTask` 流式订阅**（非参与方也可） | 只是状态流；动作由客户端决定 | 是协议不是产品；无规则层 | [PROTO](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto) |
| **AG-UI**（协议） | 任意 run | SSE 事件流 | 客户端可据 `interrupt.reason` 路由；恢复靠新 run 的 `resume[]` | 同上 | [AGUI](https://docs.ag-ui.com/concepts/events) |
| **Inngest / Temporal** | 任意业务事件 | 事件 / Signal | **durable 等待**：`step.waitForEvent(event, timeout, match/if)`；Temporal `Signal` | 通用工作流引擎，不认"AI 会话"语义 | [ING](https://www.inngest.com/docs/reference/functions/step-wait-for-event)、[TEMP](https://docs.temporal.io/encyclopedia/workflow-message-passing) |
| **LangGraph** | 自己的 graph run | `interrupt()` + checkpointer | 暂停在 `interrupt()`，`Command(resume=…)` 恢复 | 单图内；无跨图观察 | [LG](https://docs.langchain.com/oss/python/langgraph/interrupts) |
| **DSH（现状）** | **任意 session**（`session/event` 全局总线） | 事件总线（`@mode emit/waterfall`）+ 持久 event log | 已有：`session_send_message`→`steer()`；`agent/turn-stopping` 可 veto/续跑；`dsh-goal-round-driver` 续轮；`dsh-schedule` 投递 | **无 watcher 注册表、无规则引擎、无 `blocked` 状态** | 本地源码（见下） |

---

## 逐家拆解

### 1. Claude Code cross-session messaging —— 唯一"监听非自己 spawn 的会话 + 自动起 turn"的正式能力【一手核实】

这是全调研中**最直接命中需求**的东西。要点：

1. 目标发现与投递：`ListAgents` 列目标，`SendMessage` 投递；文档称 *"Claude discovers the target with `ListAgents` and sends with `SendMessage`"*，且目标包括 *"**Your other local sessions**: Claude Code sessions running on the same machine, including background sessions"*[CCX](https://code.claude.com/docs/en/cross-session-messaging)。
2. **监听原语**：*"Claude can ask one of your sessions on this machine to send back **one notice when that session next goes idle or exits**. Idle here means the session finished a turn with nothing queued."* 实现是 `SendMessage` 的 **`notify_when_idle`** 输入；单独订阅时 *"Claude Code subscribes **without starting a turn or spending tokens** in the watched session"*[CCX](https://code.claude.com/docs/en/cross-session-messaging)。
3. **自动行动的临界点**：*"**If the asking session is idle, Claude Code starts a new turn with the notice.**"* —— 即 watch 方的状态变化**会自动拉起 watcher 的一轮推理**，watcher 再据 prompt 里的规则行动。这就是"状态变化 → 自动执行下一步"的完整闭环，缺的只是"规则"要写在 watcher 的 system prompt/CLAUDE.md 里，而非独立规则文件。
4. 投递语义：*"The receiving Claude reads the message between tool calls during an active turn. **When the receiving session is idle, Claude Code starts a new turn with the message.**"*[CCX](https://code.claude.com/docs/en/cross-session-messaging)
5. 安全边界（重要，值得抄）：*"**It can't approve anything**: a message from another session never counts as your consent, so it can't answer a pending permission prompt on your behalf."* 且 *"Commands don't run: a command in the message's text, such as `/compact`, arrives as plain text."* 入站可用 `crossSessionInbound` = `accept`/`hold`/`refuse` 三态控制[CCX](https://code.claude.com/docs/en/cross-session-messaging)。
6. **限制**：12 小时无通知则订阅失效；**"Only the Claude in your main conversation can subscribe"**，且只对本机 session，对 teammate/subagent/远端会话会**整次拒绝**；每条订阅只回一次通知[CCX](https://code.claude.com/docs/en/cross-session-messaging)。

### 2. Claude Code hooks —— "状态 → 行动"最强的机制，但作用域限自己【一手核实】

1. **`Stop` 可续跑**：*"`Stop` | Yes | **Prevents Claude from stopping, continues the conversation**"*（exit 2 一列）[CCH](https://code.claude.com/docs/en/hooks)。这就是"一轮结束 = 一个状态事件，规则可把它变回'继续干'"。
2. **`TeammateIdle` 是天然的跨 agent 监听**：*"Runs when an agent team teammate is about to go idle after finishing its turn."* 入参带 `teammate_name`；决策可 `{"decision":"block","reason":"…"}` 让 teammate **继续工作**，或 `{"continue":false}` 放它 idle[CCH](https://code.claude.com/docs/en/hooks)。**但**它只在**你自己的 team 内**生效。
3. **`TaskCompleted` / `TaskCreated` 可拦截**：能阻止任务被标记完成 —— 天然的验收门。
4. 旁路可观测事件：`Notification`（无决策权）、`FileChanged`（matcher 指定监听的文件）、`SubagentStop`。事件词表共 30+ 个，见对照表。
5. **观察 vs 行动**：文档有专门表格 *"Can block?"* —— `Stop`/`SubagentStop`/`TeammateIdle`/`TaskCompleted`/`PostToolBatch`/`PreToolUse` 可 block；`Notification`/`StopFailure`/`Interrupt`/`SessionEnd` 等**只能观察，输出被丢弃**[CCH](https://code.claude.com/docs/en/hooks)。
6. 观察者身份：hook 是**进程内回调**，没有"第三方订阅另一个 session 的 hook"的机制 —— 这是它与 cross-session messaging 的分工。

### 3. Claude Code agent view —— 官方认可的"supervisor 会话"消费模式【一手核实】

1. 状态词表（**最接近管家所需**）：`working` / `blocked` / `done` / `failed` / `stopped`，另有 `status` = `busy`/`waiting`/`idle` 与 **`waitingFor`** = `permission prompt` / `input needed` / `sandbox request` / `worker request` / `dialog open`[CAV](https://code.claude.com/docs/en/agent-view)。
2. **明确定义了 blocked 与 done 的边界**（值得直接抄）：*"A session that finished its turn and is waiting for your next instruction reads `done`, not `blocked`. `blocked` always means the session needs something from you before it can continue."*[CAV](https://code.claude.com/docs/en/agent-view)
3. **官方的管家用法**：*"`claude agents --json` is the supported way to read session state from outside Claude Code, for example from a status bar, a scheduler, or **another Claude session that supervises background work**."* 轮询 `claude agents --json --all`[CAV](https://code.claude.com/docs/en/agent-view)。
4. 通知联动 hook：*"…fire the `Notification` hook with the **`agent_needs_input`** or **`agent_completed`** type."*[CAV](https://code.claude.com/docs/en/agent-view)
5. **反例警告**：*"The files under `~/.claude/jobs/<id>/` are **not a stable interface**."* —— 别去读内部状态文件，走 `--json`[CAV](https://code.claude.com/docs/en/agent-view)。

### 4. Codex hooks + notify —— 机制同构，缺跨会话【一手核实】

1. 事件集与 Claude Code 高度同构：`PreModelRequest`/`PostModelRequest`/`PreToolUse`/`PermissionRequest`/`PostToolUse`/`PreCompact`/`PostCompact`/`SessionStart`/`SessionEnd`/`SubagentStart`/`SubagentStop`/`UserPromptSubmit`/`Stop`/`Interrupt`[CXREF](https://developers.openai.com/codex/config-reference)。
2. **`Stop` 的续跑语义写得最清楚**：*"For this event, `decision: "block"` doesn't reject the turn. Instead, it tells Codex to continue and **automatically creates a new continuation prompt that acts as a new user prompt**, using your `reason` as that prompt text."*[CXH](https://learn.chatgpt.com/docs/hooks) —— 这是"状态→动作"的教科书级定义。
3. `notify`：*"Command invoked for notifications; receives a JSON payload from Codex."*[CXREF](https://developers.openai.com/codex/config-reference) —— 仅通知出口。
4. 有 `stop_hook_active` 字段防续跑死循环，以及 `continue: false` 一票否决[CXH](https://learn.chatgpt.com/docs/hooks)。
5. **没有**跨会话观察：事件全部属于"当前 thread"。

### 5. OpenClaw session-state —— **架构最值得抄**，但只通知不行动【一手核实】

1. 三件套：*"1. A durable signal log… 2. Watchers hold per-target cursors and receive one coalesced stale-state notice. 3. Reconciliation pulls the exact delta via `session_status` with `changesSince`."*[OCS](https://docs.openclaw.ai/concepts/session-state)
2. **监听"别人的"会话是显式支持的第一等公民**：*"**Explicit (`sessions_send watch: true`).** Any coordinator can watch a target **it did not spawn**: passing `watch: true` in `sessions_send` registers the sender as a watcher of the session that actually received the message. Registration starts at the target's current state version — **earlier history never produces a notice**."*[OCS](https://docs.openclaw.ai/concepts/session-state)
3. 事件是**带类型 + 带 actor**的：`human_direct_message`/`upstream_missing`/`goal_changed` 会通知 watcher；`child_spawned`（播种游标）/`run_completed`/`run_failed`/`compacted`/`adopted` **只记日志不通知**。*"Each event names its actor (`human`, `agent`, or `system`)."*[OCS](https://docs.openclaw.ai/concepts/session-state)
4. **防骚扰协议（全篇最有价值的工程细节）**：每个 watcher/target 对**最多一条待处理通知**、文本**字节稳定**以便去重、**冻结水位**、**drain 时确认**、**自我抑制**（*"A watcher never gets notified about events it caused itself."*）、重启后从持久游标恢复。原文概括 *"Twenty rapid changes to the same target still produce a single line in the watcher's prompt."*[OCS](https://docs.openclaw.ai/concepts/session-state)
5. 通知文本即指令：*"Session "…" changed (other actor). **Reconcile before acting**: session_status sessionKey "…" changesSince 12."* 且 *"These notices are **model-only context**, not chat messages or new human requests."*[OCS](https://docs.openclaw.ai/concepts/session-state)
6. 对账 API 带 `historyGap` 精确信号：*"`historyGap: true` means the requested version predates retained history — refresh the whole session state… instead of treating the response as an exact delta."*[OCS](https://docs.openclaw.ai/concepts/session-state)
7. **行动能力**：session-state 本身**只通知**；真正的"规则→动作"靠 `standing-orders`（AGENTS.md 里的 **Scope / Triggers / Approval gates / Escalation rules** 四段式）[SO](https://docs.openclaw.ai/automation/standing-orders) + automations。`session-state` 文档自己说 *"There is no unwatch verb in v1"*，且 v1 不跨 Gateway 进程推送通知[OCS](https://docs.openclaw.ai/concepts/session-state)。
8. 另有 hooks 体系（`session:*`/`agent:bootstrap`/`message:received` 等），但多为观察型（异步通知）[OCH](https://docs.openclaw.ai/automation/hooks/event-types)。

### 6. shoal-cli Robo supervisor —— 唯一"常驻 + 自动批准 + 升级给人"的产品【一手核实】

1. 定位：*"**Robo supervisor** runs an autonomous supervision loop that **polls agent status, auto-approves known-safe prompts, and escalates ambiguous cases to an LLM agent session**. Run it as a foreground process or a background daemon."*[SHOAL](https://github.com/TheShoal/shoal-cli/blob/main/README.md)
2. 状态词表：*"reports each agent's state: **Thinking, Waiting, Error, or Idle**"*；来源是 *"watches runtime output"*（tmux pane regex 解析，`~/.config/shoal/tools/<name>.toml` 里配 `status_provider` 和 detection patterns）[SHOAL](https://github.com/TheShoal/shoal-cli/blob/main/README.md)。
3. **事件出口**：*"Lifecycle hooks emit events (`session_created`, `session_killed`, `status_changed`) to **async Python callbacks and fish shell events**."* 另有 fish 的 `__shoal_on_waiting` / `__shoal_on_error`[SHOAL](https://github.com/TheShoal/shoal-cli/blob/main/README.md)。
4. **配置就是规则**（原文 TOML）：`[robo] auto_approve = false`、`[monitoring] poll_interval = 10; waiting_timeout = 300`、`[escalation] notify = true; auto_respond = false`[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)。
5. **明确的行动接口**：`shoal robo approve <session>` = *"Send 'Enter' to approve a waiting agent"*；`shoal robo send <session> <keys>` = 发任意按键[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)。
6. **行业里最诚实的一句警告**（反模式素材）：*"**Waiting state does not mean 'safe to approve'.** The robo must read the pane output before approving. **Auto-approving based on status alone is how destructive operations get rubber-stamped.**"* 以及 *"`shoal robo approve` sends Enter to the waiting pane. **It does not parse the prompt**."*[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)
7. 第二条警告：*"**Do not auto-retry**. An agent in error state may have partially executed a destructive step. Retrying blindly can compound the damage."*[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)
8. 局限：只能管 **Shoal 自己 spawn 的 worktree 会话**（它给每个 session 发 git worktree + tmux），不能接管已存在的任意会话；`poll_interval` 官方建议 6+ session 时提到 30–60s，说明**轮询成本是它的硬伤**。

### 7. Multica issue wakeups —— 声明式"条件 → 唤醒 agent 做某事"，最像规则引擎【一手核实】

1. 定义：*"A **wakeup** is a rule on the issue that says '**when this happens, wake this agent and have it do that**'. When the condition is met, the agent starts an ordinary run on the issue, reads where things stand, and posts its result as a comment as usual."*[WU](https://www.multica.ai/docs/issue-wakeups)
2. **可直接抄的条件分组**：Time（at a time / check regularly）、Collaboration（someone replies / **a field changes to a value**）、Runs and sub-issues（**an agent's run ends** — succeeds/fails/cancelled / sub-issues finish）、Linked（**a linked PR's CI finishes** / another issue's status）、以及 *"**Custom events**: Pick from the **25 raw events**"*[WU](https://www.multica.ai/docs/issue-wakeups)。
3. 规则自带**超时与次数**语义：`Trigger once` / `Repeat wakeups`（Up to 5/10/20/50）、`Wait up to` 1/3/7/30 天、`Then` = 到点唤醒（告知未发生）或 `End without a run`[WU](https://www.multica.ai/docs/issue-wakeups)。
4. **"没事就不出声"**：*"When a regular check finds nothing that needs a reply, the agent can end with a **silent check**: no comment, only a note in the issue timeline"*；连续 silent check 会折叠 —— 直接呼应本项目"把 N 条事件压缩成 2–3 个判断"的目标[WU](https://www.multica.ai/docs/issue-wakeups)。
5. **agent 自我调度**：*"During a run, an agent uses `multica issue wakeup` to arrange the next run on the issue, then finishes the current run."* 例如 `--event comment.created --filter-actor-type member --expires-in 72h --on-timeout wake`[WU](https://www.multica.ai/docs/issue-wakeups)。
6. **内建防自激**（事后加固，见反模式）：*"An agent's own comments and its own changes to the issue never wake it."*；*"Waiting rules are also paused when they trigger each other… (the trigger chain passes through the rule a third time with no person in between), or when they fire **more than 12 times in an hour**."* 上限：每 issue 32 条、每 workspace 1000 条[WU](https://www.multica.ai/docs/issue-wakeups)。
7. run 状态机：`deferred` → `queued` → `dispatched` → `waiting_local_directory` → `running` → `completed`/`failed`/`cancelled`[MT](https://www.multica.ai/docs/tasks)。

### 8. Conductor —— "把 OpenClaw 变成 fleet 管理器"的官方指引【一手核实】

1. API：`GET /v0/sessions/{id}/status` → *"Whether the agent is `idle`, `working`, or errored."*；`GET /v0/sessions/{sessionId}/messages?after=<id>` 增量读转录[COND](https://www.conductor.build/docs/api)。
2. 官方监督循环：*"poll `GET /v0/sessions/{sessionId}/status` every ~15 seconds… If the implementer stalls, drifts from the brief, or asks a question, answer or course-correct it with another message — **messages sent while it works are steered into the running turn**."*[COND](https://www.conductor.build/docs/api)
3. **一条极好的竞态警告**（见反模式）：*"**Wait for `working` before trusting `idle`.** A queued prompt hasn't started a turn yet, and the session reports `idle` until it does… A very fast turn can start and finish between polls, so if `idle` persists, check the transcript for the reply directly."*[COND](https://www.conductor.build/docs/api)

### 9. Cline hub-spoke / Vibe Kanban / 其他【二手为主】

- **Cline hub-spoke**：*"A background daemon (**the hub**) coordinates **session state and event routing**, spoke workers execute the agent loop, and clients attach as peers over WebSocket."* 动机包括 *"Multiple clients viewing and controlling the same session"* 与 *"Scheduled agents that run when no client is connected"*[CLINE](https://docs.cline.bot/sdk/architecture/hub-spoke)。是**托管层**，没有"条件→动作"规则层。
- **Cline agent teams**：`/team` 起协调者 + 共享 task board，形态贴近本项目但不含跨会话监听[CLINET](https://docs.cline.bot/cli/agent-teams)。
- **Vibe Kanban**：看板拖拽 → 建 worktree 起 agent；MCP 有 `vk_list_cards`/`vk_move_card`/`vk_retry_card`。**无状态→自动动作规则**，也可能没有可编程状态出口。【二手，来自技能文档摘要，未在官方 docs 核实】
- **Conductor v0.95.0**（2026-11-15）：*"Agents in local workspaces can now start and manage other agents… create a workspace for a task, start a chat with another agent, **wait for its reply**, and send follow-ups."*【二手，来自 changelog 搜索摘要】

---

## 事件词表对照表

统一命名（建议）← 各家原始标识符。**加粗**是我建议采纳进本项目的。

| 统一名 | 含义 | Claude Code | Codex | OpenClaw | Shoal | Multica | A2A | AG-UI | DSH（现状） |
|---|---|---|---|---|---|---|---|---|---|
| **`session.started`** | 会话诞生 | `SessionStart`；`agent view` 行出现 | `SessionStart` | `created` | `session_created` | run 创建 | `SUBMITTED` | `RUN_STARTED` | `agent/created` |
| **`run.started`** | 一轮开始 | `UserPromptSubmit` | `UserPromptSubmit` | — | →`Thinking` | `running` | `WORKING` | `RUN_STARTED` | `turn/start`、`agent/status:running` |
| `step.boundary` | 步边界（留作节流点） | `PostToolBatch` | `PostToolUse` | — | — | — | — | `StepStarted`/`StepFinished` | `step/start`、`step/end` |
| **`run.completed`** | 一轮正常结束 | `Stop`；通知类型 `agent_completed`；`state:done` | `Stop` | `run_completed`（仅日志）、`goal_changed` | →`Idle` | `completed` | `COMPLETED` | `RUN_FINISHED`(success) | `turn/end{reason:'completed'}` |
| **`run.failed`** | 失败 | `StopFailure`（error type 枚举）、`state:failed` | — | `run_failed`（带 `cancelled`/`timeout`/`error`） | →`Error` | `failed` | `FAILED` | `RUN_ERROR` | `turn/end{reason:'error'}` |
| **`run.aborted`** | 人/系统中断 | `Interrupt`、`state:stopped` | `Interrupt` | — | `session_killed` | `cancelled` | `CANCELED` | — | `turn/end{reason:'aborted'}` |
| **`needs_approval`** | 等权限决定 | `PermissionRequest`；`waitingFor:"permission prompt"` / `"sandbox request"` | `PermissionRequest` | — | →`Waiting` | — | `AUTH_REQUIRED` | `interrupt{reason:"tool_call"}` | `approval/asked` 🔶 |
| **`needs_input`** | 等人回话 | `Elicitation`；`waitingFor:"input needed"`；通知类型 `agent_needs_input` | — | `human_direct_message` | →`Waiting` | — | `INPUT_REQUIRED` | `interrupt{reason:"input_required"}` | `dsh-user-questions` 🔶 |
| **`blocked`** | 需要人才能继续（**上两者之并**） | `state:blocked` | — | — | →`Waiting` | — | `INPUT_REQUIRED` ∪ `AUTH_REQUIRED` | `RUN_FINISHED`(interrupt) | ❌ **无** |
| **`idle`** | 干完且无排队，等你 | `state:done`、`status:idle`、`notify_when_idle` 触发 | — | 通知的落点 | →`Idle` | — | — | — | `agent/status:idle` |
| `goal.changed` | 目标被改 | — | — | `goal_changed` | — | 字段变化 | — | — | `goal/change` |
| `context.compacted` | 上下文压缩 | `PreCompact`/`PostCompact` | `PreCompact`/`PostCompact` | `compacted` | — | — | — | — | `compaction/*` |
| `child.spawned` / `child.done` | 子 agent | `SubagentStart`/`SubagentStop` | `SubagentStart`/`SubagentStop` | `child_spawned` / `run_completed` | — | 子 issue | — | `SubagentStarted/Finished` | `subagent/*`、`tool-workflow/agent-start/end` |
| `teammate.idle` | 队友即将空转 | **`TeammateIdle`**（可 veto） | — | — | — | — | — | — | `team/*` 🔶 |
| `task.completed` | 任务被标记完成（可拦） | **`TaskCompleted`** | — | — | — | sub-issues finish | — | — | `todo/write` 🔶 |
| `artifact.ready` | 产物就绪 | — | — | — | — | — | `Artifact`（非状态） | — | `deliverables/presented` |
| `source.missing` | 上游源消失 | — | — | **`upstream_missing`** | — | — | — | — | — |
| `session.terminated` | 会话终结 | `SessionEnd` | `SessionEnd` | — | `session_killed` | — | `REJECTED` | — | `agent/disposed` |
| `state.changed`（通用） | 兜底心跳 | — | — | 每条信号 | **`status_changed`** | — | `TaskStatus` 变更 | `STATE_SNAPSHOT`/`STATE_DELTA` | `session/event`（全部） |

**两条来自协议的设计铁律**（上一份调研已论证，这里复述以便对齐）：
- **"等人"是中断态，不是活跃态**；**终止即不可变**（A2A：终态再收消息抛 `UnsupportedOperationError`）[PROTO](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)。
- **不要用 MCP Elicitation 做审批** —— 它是"向用户要信息"，不是批决策。AG-UI 把 `tool_call`（绑工具调用的审批）与 `input_required` 分开，正因如此[AGUI-I](https://docs.ag-ui.com/concepts/interrupts)。

**AG-UI 的 `reason` 三分法直接可用作"为什么被阻塞"的枚举**：`tool_call`（需 `toolCallId`）| `input_required`（需 `responseSchema`）| `confirmation`（无绑定对象的自由 yes/no）；自定义须命名空间化成 `<framework>:<name>`，`core:` 前缀保留给规范[AGUI-I](https://docs.ag-ui.com/concepts/interrupts)。

---

## DSH 现状：有的和缺的

**结论：机制层几乎齐了，缺"状态词表 + watcher 注册表 + 规则引擎"。**

已有的（一手核实，路径在 DSH 安装目录 `node_modules/@deepseek-ai/` 下）：

| 原语 | 签名 / 事实 | 文件 |
|---|---|---|
| 全局事件总线 | `'session/event'(this: Scoped<Session>, session: Session, event: SessionEvent): void` —— **能收到所有 session 的事件，不只自己的** | `dsh-session/lib/types/index.d.ts:68` |
| 事件词表 | `turn/start`、`turn/end{turn, reason: TurnEndReason}`、`step/*`、`tool/call`、`tool/result`、`approval/asked`、`approval/decided`、`goal/change`、`todo/write`、`team/task`、`subagent/*`、`deliverables/presented`、`job/settled`、`schedule/change` …… | `dsh-session/lib/types/known-event-types.js` |
| **回合关闭钩子（可介入）** | `'agent/turn-stopping'`，`@mode serial`，注释：*"a listener that objects steers (`agent.steer(...)`) and the machine re-reads its inbox: **fresh steering runs another step, none closes the turn**"* —— 即 `Stop` hook 的 DSH 等价物 | `dsh-agent/lib/types/runtime-types.d.ts:423` |
| 状态事件 | `'agent/status'`，但 `export type AgentStatus = 'idle' \| 'running'` —— **只有两态** | `dsh-agent/lib/types/runtime-types.d.ts:115,280` |
| 注入 | `agent.steer(message)`：*"An idle driver starts a turn; a running driver consumes it at its next step boundary."* | `dsh-agent/lib/types/runtime-types.d.ts:228` |
| **跨会话投递** | 工具 `session_send_message{session_id, message}` → 构造 `source:{kind:'agent-message', form:'relay', senderSessionId}` 后 `agent.steer(message)`；**拒绝** `SESSION_MESSAGE_SELF` / `SESSION_MESSAGE_ARCHIVED` / **`SESSION_MESSAGE_SUBAGENT_OWNED`** | `dsh-tool-session-control/lib/index.js` |
| 团队任务板 | `TeamTaskBoard.create/get/list/update`，`update` 是 compare-and-set（带 `expected revision`） | `dsh-agent-team/lib/types/task-board.d.ts` |
| 续轮驱动 | `dsh-goal-round-driver`：*"Race-fenced same-session goal-round driver"* | `dsh-goal-round-driver/package.json` |
| 定时投递 | `dsh-schedule`：*"durable reminders … delivery to existing or **new** Sessions"* | `dsh-schedule/package.json` |

**缺的三块**：
1. **没有 `blocked`/`needs_approval`/`needs_input` 的会话级状态**。`AgentStatus` 只有 `idle|running`；`approval/asked` 是**事件**而非**状态**，且没有"此会话当前正卡在审批上"的聚合视图。→ 这是最该补的一块，参照 Claude Code 的 `state` + `waitingFor` 双层设计[CAV](https://code.claude.com/docs/en/agent-view)。
2. **没有 watcher 注册表**。`session/event` 是**全局广播给所有监听者**，没有"某 watcher 对某 target 持有游标"的持久化对象，因而没有游标、没有 delta、没有防重复。→ 直接照抄 OpenClaw 的 `session_watch_cursors` + `stateVersion` + `changesSince` + `historyGap`[OCS](https://docs.openclaw.ai/concepts/session-state)。
3. **没有规则引擎**。触发条件是散落在 agent 的 prompt 里的。→ 参照 Multica 的条件分组 + 超时/次数语义，参照 Shoal 的 TOML 形态[WU](https://www.multica.ai/docs/issue-wakeups)、[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)。

**注意一个 DSH 特有的硬约束**：`session_send_message` 对 `SESSION_MESSAGE_SUBAGENT_OWNED` 的目标会拒绝 —— 即**无法直接向"被别人拥有的 subagent"投递**。管家若要驱动子会话，要么让父会话转达，要么用 `steer` 的更高权限路径。【后者未在源码中确认可用，标记为推断】

---

## 我们能抄什么

1. **抄 OpenClaw 的"信号日志 + 游标 + 对账"三件套**，特别是**防骚扰六条**：单条待处理、文本字节稳定去重、冻结水位、drain 时确认、自我抑制、重启从持久游标恢复[OCS](https://docs.openclaw.ai/concepts/session-state)。这是"一个观察者监听多个目标"能落地的**唯一**可扩展方案 —— 否则 10 个会话 × 每步一个事件会把管家自身的上下文冲爆。
2. **抄 Claude Code 的 `blocked` vs `done` 定义**：*"finished its turn and is waiting for your next instruction reads `done`, not `blocked`"*[CAV](https://code.claude.com/docs/en/agent-view)。这一条能挡住我们最容易犯的错 —— 把"空闲"当成"有事找你"。
3. **抄 AG-UI 的 `reason` 三分法**做"为什么被阻塞"：`tool_call` / `input_required` / `confirmation`，并强制自定义 reason 命名空间化[AGUI-I](https://docs.ag-ui.com/concepts/interrupts)。我们的 `needs_approval` 与 `needs_input` 就是前两者。
4. **抄 Multica 的规则语义**：条件分组（时间/协作/上游 run/关联产物）+ 三个正交旋钮（`Trigger once|Repeat`、`Wait up to`、`Then: wake | end without a run`）+ **silent check**（没事就不出声）[WU](https://www.multica.ai/docs/issue-wakeups)。silent check 是本项目"压缩成 2–3 个判断"的直接实现。
5. **抄 Conductor 的 steering 语义**：*"messages sent while it works are steered into the running turn"*[COND](https://www.conductor.build/docs/api) —— DSH 的 `agent.steer()` 已经是这个语义（*"a running driver consumes it at its next step boundary"*），可直接对齐。
6. **抄 Claude Code 的入站三态 `crossSessionInbound`**：`accept` / `hold` / `refuse`，且**跨会话消息永远不能代你批准权限**[CCX](https://code.claude.com/docs/en/cross-session-messaging)。管家自动发出的动作必须**不构成人的授权**。
7. **抄 A2A `SubscribeToTask` 的边界**：*"Subscribes to task updates for tasks **not in a terminal state**"*，终态后订阅直接报错[PROTO](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto) —— 订阅要对终态**显式失败**而不是静默挂起。

## 别人的反模式

1. **自激循环**（最惨烈）。Multica 官方 issue #1049：agent 带 `on_comment` 触发器时，*"a single audit-style task spawned **~677 follow-up tasks** for the same issue over ~10 hours, peaking at ~9 tasks/minute, until the daemon's workspace volume **ran out of disk space**"*。教训：**观察者自己的动作必须被自己的规则忽略**（Multica 事后加了三重：own comments never wake it / 触发链过同一规则三次即 pause / 每小时 >12 次即 pause）[M1049](https://github.com/multica-ai/multica/issues/1049)、[WU](https://www.multica.ai/docs/issue-wakeups)。
2. **只凭状态批准 = 橡皮图章**。Shoal：*"Auto-approving based on status alone is how destructive operations get rubber-stamped"*，且 `approve` 只是"往 pane 里送 Enter"，**不解析 prompt 内容**[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)。我们的"自动执行下一步"绝不能是"看到非 idle 就继续"。
3. **盲目自动重试**。Shoal：*"An agent in error state may have **partially executed a destructive step**. Retrying blindly can compound the damage."*[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)
4. **轮询的状态竞态**。Conductor：*"**Wait for `working` before trusting `idle`** … A very fast turn can start and finish between polls"*；而 Shoal 自己承认 `poll_interval=10` 在 6+ 会话时要提到 30–60s[COND](https://www.conductor.build/docs/api)、[ROBO](https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md)。→ **轮询做不了低延迟，事件驱动 + 对账才行**（这正是 OpenClaw 的架构理由）。
5. **读内部状态文件**。Claude Code 明说 `~/.claude/jobs/<id>/` 下 *"not a stable interface"*，并给出 `--json` 作为**唯一受支持**出口[CAV](https://code.claude.com/docs/en/agent-view)。→ 我们对外暴露的状态也要有"受支持出口"与"内部实现"之分。
6. **通知洪水**。OpenClaw 的整个 anti-spam 协议就是为防这个；"Twenty rapid changes to the same target still produce a single line"[OCS](https://docs.openclaw.ai/concepts/session-state)。
7. **订阅无期限**。Claude Code 12 小时无通知即丢弃订阅；A2A 终态即失败[CCX](https://code.claude.com/docs/en/cross-session-messaging)、[PROTO](https://github.com/a2aproject/A2A/blob/main/specification/a2a.proto)。→ 每条 watcher 都必须有 TTL 与显式失效。

---

## 未确认项与没查到的

- **DSH 生态里没有任何管家/watcher 类插件**。我检查了本机 `~/dsh_plugin/` 下的 7 个项目（`dsh-super-kanban`、`moki-taskboard-for-dsh`、`dsh-synapse`、`dsh-talk-map`、`dsh-memory-evolve`、`dsh-superagent-prototype`、`dsh-goal-graph`）与 DSH 自带的 `dsh-plugin-recommendations`、`dsh-plugin-market-index`：**无一处搜索命中 `watch|monitor|supervis|butler|overseer|notify` 的规则层**。`dsh-super-kanban` 只做"从会话提取任务 + 看板"，`dsh-talk-map` 做"会话即卡片 + idle 后生成 digest"，都**不是**"状态→自动动作"。**但我没有联网搜索 DSH 社区市场索引**（`plugin_market` 未列出第三方索引源），所以"社区里也没有"是**未完全核实**的。
- **`shoal-cli` 是否能接管它没 spawn 的会话**：README 显示它给每个 session 创建 git worktree + tmux，倾向于"只能管自己的"。**未找到"attach 已有 tmux 会话"的文档**，标记未确认。
- **Vibe Kanban / Cline** 的状态出口（是否有 webhook/event API 供外部监听）：未在官方 docs 核实，仅有技能文档二手描述。
- **Multica "Autopilot"** 的完整语义（"firing on a schedule or from an external event"）只见于 `tasks.md` 一句，**未抓取其专门文档**。
- **Claude Code `notify_when_idle` 是否能同时监多个 session**：文档说 *"One notice"* 且 *"Only the Claude in your main conversation can subscribe"*，我理解为**一条订阅对一个目标、一次通知**，但**"能否并行挂多条订阅"未明确**，标记未确认。
- **`AgentStatus` 之外 DSH 是否在别处已有"等待中"的概念**（如 `dsh-user-approval`/`dsh-user-questions` 内部状态）：我只看了事件词表，**未逐个读这两个包的 service 定义**，可能已有可复用的"待决"聚合。
- **OpenClaw `standing-orders` 的"Triggers: schedule, event, or condition"** 中 "event/condition" 具体能否触发**跨会话动作**：文档以 schedule 为主，未找到 event 触发的配置例子。
- **未查**：GitHub Agent HQ、Cursor background agent 通知、Codex App 的多会话通知 UI（时间不够，且它们大概率是"仅通知"）。**建议补查**，若确认均为仅通知，可强化"能行动者只有 Claude Code stop-hook / Shoal robo / Multica wakeup / Conductor API 四家"这一结论。

---

## 附：一句话回答"要不要自己写"

**要，但只写三样东西**：(1) 会话级状态投影 `working|blocked|needs_approval|needs_input|done|failed|stopped` + `waitingFor`（DSH 事件词表已够推）；(2) watcher 注册表 + 游标 + `changesSince` 对账（照抄 OpenClaw）；(3) 规则表 `when <event类> [if <条件>] → <action>`，其中 action 只会用到 DSH 已有的 `steer` / `session_send_message` / `dsh-schedule` / 起新会话。**不需要**自己造事件总线、投递通道、续轮机制。
