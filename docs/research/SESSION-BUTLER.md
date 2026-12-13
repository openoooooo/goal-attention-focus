# 调研：业界有没有「管家式」会话监听插件

> 调研日期：2026-12-12
> 问题：能不能有一个管家，把**别的会话**加进监听列表，那些会话状态一变，就按我预设的规则自动触发下一步，或者回我一条。
> 参照物：你贴的那条 —— **MiniMax Code 内置 AI 管家 Bunny**（「统领所有会话，替你派发任务、跟进进度、核对结果，多件事并行时只需和它一处沟通」）。
> 一手材料：`raw/06-session-butler.md`（业界 20+ 产品 / 协议）、`raw/07-dsh-native-watch.md`（DSH 装什么接口、缺什么）。
> 本文只回答三件事：**有没有 → 最像的是谁 → 在 DSH 上要不要自己写**。

---

## 0. 一句话回答

**有整机，而且不只一家；但它不在 DSH 上。**

- 你要的那层能力（**监听任意会话 → 规则判定 → 自动动作 / 回你一条**），2026-12 已经是 Claude Code 的正式能力（`notify_when_idle`）、是 MiniMax Bunny 的产品卖点、是 Multica 和 Shoal 的配置项。
- **DSH 侧没有任何现成插件**。但底座比我预期的全：全局会话事件总线、跨会话投递、可接管的「回合结束」钩子都是现成的，**缺的只有三件拼装料**（见 §4）。
- 所以这不是「有没有得装」的问题，是「**要不要在 DSH 上补这层拼装**」的问题。

---

## 1. 你贴的 Bunny 到底是什么（先对齐标尺）

Bunny 不是新模型，是 **MiniMax Code 里的一层调度**：主对话（管家）↔ 若干隔离的任务会话（工人）。MiniMax 自己的技术报告把它的设计写得很清楚（[arXiv:2612.13801 §4.1](https://arxiv.org/html/2612.13801)），四个机制值得逐条记住 —— 因为它们几乎就是你要的东西的规格书：

| 机制 | 原文要点 | 对你的意义 |
|---|---|---|
| **首席权限** | 只有管家持有任务生命周期工具（create / send / cancel / stop / summarize），**只有管家能判定任务关闭**；管家对外只能说 `send_to_user`；浏览器、电脑操作类工具**从管家的工具面里直接删掉**，所有环境交互都必须在被派发的会话里执行 | 能力边界靠「拿掉工具」实现，不靠提示词自觉 |
| **选择性打断** | **只有当进度卡在「只有你能做的决定」时才打断你**；其余等下一次自然汇报汇总。每个管家回合开头有一块**有序状态区**：等审批/等回答 > 失败/停止/验收不过 > 正在跑；卡死（重复同错、无进展、命令挂起）**只打标，不叫醒任何人** | 「回响应的」不等于「每条都报」 |
| **不阻塞 + 回合边界合并 + 崩溃恢复** | 每用户最多 20 并发，**等人回答的任务会让出并发槽**；回合中途到达的子任务完成**合并成一条**；磁盘上记投递水位，重启后未报的完成**只补投一次**，被中断的一轮**只报一次失败、不静默重跑** | 这就是「多目标监听不能把管家淹掉」的工程答案 |
| **交付前自审 + 关闭权** | 完成任务按**固定 schema** 回报（身份/发起者/状态/目标/逐条完成标准/最终回复/产物路径），回复超 4000 token 截首尾 800；验收由运行时**复制检查轮次里存的目标与标准**，不靠管家复述；**只有管家明确宣布关闭，任务才关闭** | 「核对结果」这一步有结构，不是随口说好 |

值得单独点一句：**这篇论文的 Related Work 里明说，Bunny 脱胎于 DeepSeek Harness 团队的 Super-agent 架构**（持久路由会话 + 隔离 worker 会话，直指「一个人同时只能跟进 3–5 个会话」的注意力瓶颈）[论文 §7](https://arxiv.org/html/2612.13801)。而 DSH 自己就开源了这套想法的原型 `dsh-superagent-prototype`（本地 `../dsh-superagent-prototype/`）。

**所以：Bunny 的形态对 DSH 不是舶来品，是回流。**

---

## 2. 业界对照表：谁能「听别人的、然后动手」

| 产品 | 能监听谁 | 怎么听 | 触发后能干什么 | 离「管家」还差什么 |
|---|---|---|---|---|
| **Claude Code**（cross-session messaging） | **你在本机开的任意其他会话**（含后台） | `notify_when_idle`：让某会话在**下次空闲或退出时回一条通知**，订阅本身不花 token | 被观察方变了 → **如果管家正空闲，Claude Code 直接为它起新一轮**；管家再按 prompt 里的规则行动 | 规则写在 CLAUDE.md 里，没有独立规则文件；一次订阅一条通知、12 小时失效 |
| **Claude Code**（hooks） | 自己 + 自己的 team | 进程内回调，`Stop` / `TeammateIdle` 可 block | **让快停下的会话继续干**；能拦住 teammate 变空闲 | 看不到非 team 的外部会话 |
| **MiniMax Code Bunny** | **用户全部会话**（管家主动派发的） | 主对话 ↔ 任务会话 | 拆解、派发、跟进、核对、合并汇报；只在关键决定上弹卡片 | 云产品；不能监听「不是我派发的」历史会话（文档未见） |
| **Multica**（issue wakeups） | issue 上的 run，以及**另一个 issue 的状态**、PR、子任务 | 条件轮询（约 30s）+ 25 种原始事件 | **声明式规则**：条件满足 → 唤醒 agent 跑一段预设指令 | 对象是 issue 不是会话；**自激风险有前科**（见 §5） |
| **Shoal**（robo supervisor） | 它自己 spawn 的 fleet | 轮询 status + 生命周期事件 | **自动批准安全提示**、路由下一任务、拿不准升级给人 | 只能管自己 spawn 的；靠 LLM 读 pane 判「安全」 |
| **OpenClaw**（session-state） | **任意会话，包括它没 spawn 的** | 持久信号日志 + 观察者游标 + `changesSince` 对账 | 只给观察者**一条**合并通知，由观察者自己决定动不动手 | 只通知不行动（行动靠 standing-orders 提示词） |
| **Conductor / Cline / Vibe Kanban / Agent HQ** | 各自平台内的会话 | HTTP 轮询 / WebSocket | 发消息、steer 进正在跑的一轮 | 没有「条件 → 动作」规则层 |
| **DSH**（现状） | **任意会话（全局事件总线）** | `session/event` / `agent/status` / `goal/changed` | 已有：跨会话投递、`steer` 注入、回合结束可接管 | **无 watcher 注册表、无规则引擎、无 `blocked` 状态** |

**结论：三层东西，业界已经分别做出来了，只是没有一家同时做全。**

1. **听**：OpenClaw 的「信号日志 + 游标 + 对账」是唯一能扩展到「一个管家听 N 个会话」的成熟范式。
2. **判**：Multica 的声明式规则（时间 / 协作 / 上游 run / 关联产物 四组条件 + `once|repeat` / `wait up to` / 超时后 `wake` 还是 `静默结束` 三个旋钮）。
3. **动**：Claude Code 的 `notify_when_idle`（**状态变了就自动为管家起一轮**）+ `Stop` hook（**状态变了就把会话拉回去继续干**）。

---

## 3. DSH 上到底离得有多远

以下均为对已安装包的源码级核实（细节见 `raw/07-dsh-native-watch.md`，每条可回溯到包名 + 文件 + 行号）。

### 3.1 现成的（不用造）

| 能力 | DSH 接口 | 状态 |
|---|---|---|
| 订阅**任意**会话的事件流 | `ctx.on('session/event', (session, event) => …)`，全局广播 | ✅ 现成 |
| 会话在跑 / 空闲 | `ctx.on('agent/status')`，`AgentStatus = 'idle' \| 'running'` | ✅ 现成（但见 3.2①） |
| 一轮怎么结束的 | `turn/end.reason.kind`：`completed / aborted / blocked / error / max-tokens / interrupted / forked` | ✅ 现成，**已是一台状态机** |
| 目标阻塞 | `ctx.on('goal/changed')` + `phase:'blocked'` + `blockedReason{code,message}` | ✅ 现成 |
| 跨会话发消息 | `sessionController.resolveAgent(id)` → `agent.followup(msg)` → `ctx.sessions.flush()`（`dsh-schedule` 的标准写法，可直接抄） | ✅ 现成 |
| 往正在跑的会话里插一句 | `agent.steer(msg)`，在下一个 step 边界生效 | ✅ 现成 |
| 接管「回合正要结束」 | `agent/turn-stopping`（serial）：监听器反对 → steer 一条 → **多跑一步**；不反对 → 正常结束 | ✅ 现成，**等价于 Claude Code 的 Stop hook** |
| 起新会话 / 定时 | `sessionController.create()`、`dsh-schedule` | ✅ 现成 |
| 在界面上提醒 | `ctx.webServer.register()` + 浏览器半边 | ✅ 现成 |

### 3.2 缺的（这就是全部工作量）

| # | 缺什么 | 后果 | 怎么补 |
|---|---|---|---|
| ① | **没有 `blocked` 这个会话状态** | `AgentStatus` 只有 idle/running；「在等审批」「在等你回话」只是离散事件，没有「这会话此刻卡着」的聚合视图。**而这恰恰是管家最想要的信号** | 自己做一个会话级状态投影：`working / needs_approval / needs_input / done / failed / stopped`，外加 `waitingFor`。词表照抄 Claude Code 的两层设计（见下） |
| ② | **没有 watcher 注册表** | 事件是「广播给所有人」，没有「管家 A 盯着会话 B、记着看到第几条」的持久对象 → 没有游标、没有增量、没有防重复 | 照抄 OpenClaw：`watcher × target → cursor`，配 `stateVersion` / `changesSince` / `historyGap` |
| ③ | **没有规则引擎** | 现在的「规则」全散在 agent 的提示词里，不可审阅、不可回放、不可 dry-run | 一张 `when → action` 表，动作只复用已有原语（steer / 发消息 / 起会话 / 定时 / 通知） |
| ④ | 冷会话（没驻留在本进程）**没有 push** | 非活跃会话的事件收不到 | 低频 `sessionController.wait()` / `list()` 兜底，或先 `resolveAgent()` 唤醒 —— **这是唯一躲不掉的轮询点** |
| ⑤ | 自己发的消息会触发自己 | 「状态变 → 管家发话 → 又计入状态变」**自激** | 每条消息带 `source.kind` 标记并忽略；配节流上限 |

### 3.3 一条 DSH 特有的硬约束

`session_send_message` 会**拒绝**目标是「别人拥有的 subagent」的会话（`SESSION_MESSAGE_SUBAGENT_OWNED`）。所以管家想驱动「别人挂出来的子会话」，只能走父会话转达或更低层路径 —— 别把产品设计成「我必须能直达任何子会话」。

---

## 4. 最该抄的三件事（按价值排序）

### ① Claude Code 的 `blocked` vs `done` 定义 —— 一句话挡住最大的坑

> 「一轮结束了、在等你下一句指令」的会话是 **`done`**，不是 `blocked`。`blocked` **永远**表示「会话需要你给点什么才能继续」。

配套的是它的双层状态：`state`（working / blocked / done / failed / stopped）**加** `waitingFor`（permission prompt / input needed / sandbox request / worker request / dialog open）。
→ **空闲 ≠ 有事找你。** 把「干完了」和「卡住了」分开，是管家有没有用的分水岭。

### ② OpenClaw 的防骚扰六条 —— 一个观察者听 N 个目标，唯一撑得住的方案

每个「观察者 × 目标」对**最多一条**待处理通知、通知文本**字节稳定**可去重、入队时**冻结水位**、取出时确认、**永不通知自己造成的事件**、重启后从持久游标恢复。
> 原文效果：同一目标**连着变 20 次，观察者的提示里也只有一行**。

### ③ Multica 的规则三旋钮 + 静默检查

- 三旋钮：`Trigger once | Repeat(5/10/20/50)`、`Wait up to (1/3/7/30 天)`、到点后 `wake`（告知「没发生」）或 `End without a run`。
- **silent check**：例行检查发现没事可做 → **不出声**，只在时间线里留一笔（连续几次还会折叠）。
- 内建防自激：自己的评论/改动永不唤醒自己；触发链过同一规则三次无人在中间 → 暂停；每小时超过 12 次 → 暂停。

这一条和你主线产品「把 N 个事件压缩成每天 2–3 个判断」是**同一个优化目标**。

---

## 5. 别人踩过的坑（直接列进设计约束）

| 坑 | 事实 | 约束 |
|---|---|---|
| **自激把盘写满** | Multica issue #1049：带 `on_comment` 触发器的 agent，**10 小时为一个 issue 生出约 677 个后续任务**，峰值约 9 个/分钟，直到工作区**磁盘写满** | 观察者自己的动作必须被自己的规则忽略；硬性节流上限；触发链检测 |
| **只看状态就批准 = 橡皮图章** | Shoal 原话：*"Auto-approving based on status alone is how destructive operations get rubber-stamped."*；它的 `approve` 只是往 pane 里送一个回车，**不解析提示内容** | 「自动执行下一步」绝不能是「看到非空闲就放行」；高危动作（登录/支付/提交发布）永远留给人 |
| **盲目自动重试** | Shoal：*"An agent in error state may have partially executed a destructive step."* | 失败态默认**不自动重试**，先上报 |
| **轮询读错状态** | Conductor：*"Wait for `working` before trusting `idle`"* —— 排队的 prompt 还没开跑，会话就显示 idle；很快的一轮可能在两次轮询之间**开始并结束** | 事件驱动 + 对账，轮询只做兜底 |
| **读内部文件当接口** | Claude Code 明说 `~/.claude/jobs/<id>/` 「**不是稳定接口**」，唯一受支持的出口是 `claude agents --json` | 我们对外暴露的状态要有「受支持出口」与「内部实现」之分 |
| **订阅永不过期** | Claude Code 订阅 12 小时无通知即失效；A2A 对终态任务订阅直接报错 | 每条监听都要有 TTL 和显式失效 |
| **管家变成第二个传话筒** | Claude Code 规定：**只允许「主对话里的那个 Claude」订阅**；跨会话消息**永远不算你的授权**，不能代你批准权限 | 监听权、批准权、行动权要分层 |

---

## 6. 决策建议

### 如果目标是「我现在就想用」

- **在 DSH 上：装不到。** 没有任何现成插件。
- 短期最省事的是**自己写一个薄插件**，只做 §3.2 的 ①②⑤（状态投影 + watcher 游标 + 自激防护），动作直接调现成的 `steer` / `followup` / `schedule`。**事件总线、投递通道、续轮机制都不用造** —— 这是本调研最便宜的结论。

### 如果目标是「在主线（dsh-goal-graph）里补这块」

**不要另做一整个管家。** 你的主线已经是「人的判断层」，管家是它的**执行侧**，两者接口就一条：

> **管家只负责把「N 个会话的事件流」压成「少数几个 `needs-you` 条目」写进主线的收件箱；写进来的每一条，动作只能是你已经有的那几样（挂载、委托、暂停、回执）。**

这样做的三个好处：
1. **复用你的防自激资产**：主线的「会话不是节点」不变式 + 只追加事件表，天然就是 OpenClaw 那套信号日志，不用再发明一套。
2. **复用你的注意力设计**：Multica 的 silent check 和你的「今天只做 2–3 个判断」是同一件事，两个一起做不会互相打架。
3. **范围可控**：先只支持「监听 + 投影 + 提醒」，**自动动作默认 `observe` 模式**（照抄 `dsh-superagent-prototype` 的三档：`off / observe / auto` —— observe 只记录「我本来会怎么做」，你复核后再切 auto）。这一条几乎零风险，也是官方原型验证过的路子。

### 明确不建议做的

- ❌ 别做「监听全部会话并自动批准审批/自动重试失败会话」。Shoal 与 Jira 的教训都指向同一结论：**全量闸门会退化成橡皮图章，且一次误放行代价极高。**
- ❌ 别把规则写成一段自然语言 prompt 塞给管家就完事。规则必须**可审阅、可回放、可 dry-run** —— 否则你无法回答「昨天它为什么动了那个会话」。
- ❌ 别用轮询当主通道。Shoal 自己承认 6 个以上会话就要把轮询拉到 30–60s，延迟与成本都撑不住。

---

## 7. 未确认项（诚实记录）

- **DSH 社区市场里是否有第三方管家插件**：只核对了本机 7 个插件项目和 DSH 自带的市场/推荐索引，**没有联网搜社区索引**，所以「社区也没有」未完全核实。
- **`notify_when_idle` 能否同时挂多条订阅**：文档只说「一条通知」「只有主对话里的 Claude 能订阅」，并行挂多条未明说。
- **Bunny 能否监听「不是它派发的」已有会话**：官方材料描述的都是管家自己派发的任务，未见到反向用例。
- **GitHub Agent HQ / Cursor 后台 agent 的通知能力**：时间不够未逐条核实；若确认只是通知，则「能行动」的名单收敛为 Claude Code / Shoal / Multica / Conductor 四家。
- **DSH 冷会话感知**：`getPendingRemoteEvents()` 在无客户端连接时是否为空（决定 headless 下能否感知审批）待实机验证。

---

## 附：参考来源

**一手 · 你贴的那个**
- MiniMax Code 技术报告（Bunny 架构在 §4.1）：https://arxiv.org/html/2612.13801

**一手 · 能监听 + 能行动**
- Claude Code 跨会话消息（`notify_when_idle`）：https://code.claude.com/docs/en/cross-session-messaging
- Claude Code agent view（状态词表、`blocked` vs `done`、`agents --json`）：https://code.claude.com/docs/en/agent-view
- Claude Code hooks（`Stop` / `TeammateIdle` 可 block）：https://code.claude.com/docs/en/hooks
- Codex hooks（`Stop` 生成续跑提示词）：https://learn.chatgpt.com/docs/hooks

**一手 · 规则与监督**
- Multica issue wakeups：https://www.multica.ai/docs/issue-wakeups ；自激事故 https://github.com/multica-ai/multica/issues/1049
- Shoal robo supervisor 指南：https://github.com/TheShoal/shoal-cli/blob/main/docs/ROBO_GUIDE.md
- OpenClaw 会话状态感知（信号日志 + 观察者 + 防骚扰）：https://docs.openclaw.ai/zh-CN/concepts/session-state ；会话工具（`sessions_send watch`）：https://docs.openclaw.ai/zh-CN/concepts/session-tool
- Conductor API（监督循环、`working` 先于 `idle`）：https://www.conductor.build/docs/api

**DSH 自身**
- 开源原型（Super-agent 形态、`off/observe/auto` 三档）：本地 `../dsh-superagent-prototype/`（`docs/000-philosophy.md`、`docs/002-authorization.md`、`docs/003-execution.md`）
- 装上有什么接口、缺什么：`raw/07-dsh-native-watch.md`
- 业界逐家拆解：`raw/06-session-butler.md`
