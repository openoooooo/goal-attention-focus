# Agent 任务协议与人机协同模式

> 2026-12-12 调研。状态以 A2A v1.0 `a2a.proto` 原样为准；无法核实的标“未确认”。

## 结论先行

**任务状态借 A2A 三分法，但只取其中 7 值（弃 `UNSPECIFIED`、并 `CANCELED`）。** A2A `TaskState` 共 9 值，分**活跃**（`SUBMITTED`/`WORKING`）、**中断**（`INPUT_REQUIRED`/`AUTH_REQUIRED`）、**终止**（`COMPLETED`/`FAILED`/`CANCELED`/`REJECTED`）、**未指定**。可抄的规则只两条：**“等人”是中断态不是活跃态**；**终止即不可变，重启须开新任务**[LOT](https://a2a-protocol.org/latest/topics/life-of-a-task/)。映射：`WORKING`→`doing`，`COMPLETED`→`done`，`CANCELED`∪`REJECTED`→`dropped`；`todo` 是自有的“未承诺”位（A2A 无对应），`INPUT_REQUIRED` 留作派生信号、不升级为任务态。

**不抄的两处**：A2A **没有**父子与依赖边，DAG 靠客户端在 `contextId` 内自己跟 `referenceTaskIds` 与“前置完成”（官方例：Task2“基于 Task 1 订酒店”）；我们的树 + `depends` 更细，别为对齐协议削平。

**HITL 抄两家**：共享任务表抄 Claude Code agent teams（三态 + blocked），审批门抄 LangGraph 四分法。

## 标准模型

**A2A 状态机**。规范**无转换表**，只给定义与归类；硬约束是终止态再收消息或取消会抛 `UnsupportedOperationError`[SPEC](https://a2a-protocol.org/latest/specification/)。原样转录 proto 注解：

| 值 | 注解 | 归类 |
|---|---|---|
| `UNSPECIFIED` | unknown or indeterminate | — |
| `SUBMITTED` | successfully submitted and acknowledged | 活跃 |
| `WORKING` | actively being processed | 活跃 |
| `COMPLETED` | finished successfully. **terminal** | 终止 |
| `FAILED` | finished with an error. **terminal** | 终止 |
| `CANCELED` | canceled before completion. **terminal** | 终止 |
| `INPUT_REQUIRED` | requires additional user input. **interrupted** | 中断 |
| `REJECTED` | agent decided not to perform. **terminal** | 终止 |
| `AUTH_REQUIRED` | authentication required. **interrupted** | 中断 |

`TaskStatus` = `state`（必需）+ `message` + `timestamp`：**状态自带“为什么”与“何时”**。`Task` = `id`/`context_id`/`status`/`artifacts`/`history`/`metadata`。对象边界可直借：`Message` 是交互轮次，`Artifact` 是**可交付物**（`artifact_id`+`name`+`parts`），与消息分离；**同名 artifact + 新 id = 同一产物新版本，且“客户端/人决定接不接受”，服务端不追踪版本链**[LOT](https://a2a-protocol.org/latest/topics/life-of-a-task/)——与 v3“验收是人的判断”同构。

**MCP：不适合承载任务上下文。** 官方控制分层：Prompts=**用户控制**、Resources=**应用控制**、Tools=**模型控制**[MCPP](https://modelcontextprotocol.io/specification/2025-11-25/server/index.md)。A2A 的定位最可引：**“MCP 垂直，A2A 水平”**[AM](https://a2a-protocol.org/latest/topics/a2a-and-mcp/)。MCP 无生命周期/依赖/审批门（推断），当任务总线会把“人的承诺”降格成 Resource。合适角色是**把本插件暴露给会话**：查任务与写回执=tools，任务树快照=resource，上下文包模板=prompt。**别用 Elicitation 做审批**——它是“向用户要信息”，不是批决策。

**AG-UI：适合会话活动回流，不是任务状态机。** 事件分 Lifecycle/Text/ToolCall/State/Activity/Subagent/Special/Reasoning[AG](https://docs.ag-ui.com/concepts/events)。最有价值的是中断：`RUN_FINISHED{outcome:{type:"interrupt",interrupts[]}}`，`Interrupt` 含 `reason`（分类路由）、`responseSchema`（校验回复）、`expiresAt`（过期恢复报 `RunError`）、`subagentRunId`；恢复用新 run 的 `resume[{interruptId,status,payload}]`，**必须覆盖全部未决中断**[AGI](https://docs.ag-ui.com/concepts/interrupts)。`subagentRunId` 标识**一次调用而非定义**，`SubagentFinished.outcome` 可为 `suspended`。→ **会话可 suspended/终止而节点态不受影响**，正是 v3“会话=一次性现场、节点=长期居所”的协议化。

**OpenAI SDK：handoff ≠ 挂载。** 官方二分：**agents as tools**（manager 用 `Agent.as_tool()` 调专家、保留对话与最终答复）vs **handoffs**（triage 转交，专家“成为本轮剩余部分的活跃 agent”）；选择规则是“bounded subtask 且不该接管对话 → as tools；路由本身是工作流且要专家拥有本轮 → handoff”[ORCH](https://openai.github.io/openai-agents-python/multi_agent/)，且 **handoffs stay within a single run**[OH](https://openai.github.io/openai-agents-python/handoffs/)。→ handoff 是**控制权转移**，非并行责任挂载，**别用它建模多执行者**。嵌套 `as_tool()` 的中断**仍冒泡到外层 run**[OHITL](https://openai.github.io/openai-agents-python/human_in_the_loop/)。护栏用**阻塞**模式（并行模式可能在判定前已耗 token 并执行工具）[OG](https://openai.github.io/openai-agents-python/guardrails/)。

**Anthropic**。研究系统为 **orchestrator-worker**；BrowseComp 上 **token 用量单独解释 80% 方差**（+工具调用数+模型=95%）；**每个子任务需“目标、输出格式、工具与来源指引、清晰边界”**，早期只给一句话时子 agent 会误解且**重复搜索**撞车；跨多轮改状态的任务应**按终态而非逐轮评估**[AMR](https://www.anthropic.com/engineering/multi-agent-research-system)。Claude Code agent teams（实验特性，需 `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`）即我们要的形态：**任务三态 pending/in progress/completed，依赖未完成显示 blocked；队友不自领 blocked，但 lead 仍可指派**；领取用文件锁防并发重复；并明确“顺序任务、同文件编辑、依赖多的活用单会话更有效”[CCA](https://code.claude.com/docs/en/agent-teams)。→ 印证 v3 的 `blocked` 派生信号与强制指派站得住。

## HITL 模式对比

| 框架 | 中断原语 | 恢复 | 人工决策粒度 | 超时 |
|---|---|---|---|---|
| **LangGraph** | 节点内 `interrupt(payload)`，checkpointer 落盘 | `Command` 重调，返回值即 `interrupt()` 返回 | **approve/edit/reject/respond**（可改参数再跑） | 无内置 |
| **Temporal** | `wait_condition()`/`AwaitWithTimeout()` 阻塞 | **Signal** 带 `APPROVED`/`REJECTED`/`ESCALATED` | 决策+审批人+理由+时间戳 | 内建，超时走拒绝/升级 |
| **Inngest** | `step.waitForEvent()` 带 `match`+`timeout` | 匹配 `approvalId` 的事件 | approved+reason | 内建；自动拒/过/升级/重发 |
| **AG-UI** | `RUN_FINISHED{outcome.interrupt}` | 新 run 的 `resume[]`，须覆盖全部未决 | resolved（payload 受 schema 约束）/cancelled | `expiresAt` |
| **OpenAI SDK** | 工具 `needs_approval`，待决项为 `interruptions` | `RunState` 序列化→决策→`approve()`/`reject()`→续跑 | approve/reject | 未确认 |
| **HumanLayer** | POST 请求→路由到人 | 回传决策 | 决策+理由，**签名+时间戳** | 未确认 |

LangGraph 两个坑：**恢复时节点从头重跑**，`interrupt()` 前的副作用须幂等；同节点多个 `interrupt()` 按**严格下标**匹配[LGI](https://docs.langchain.com/oss/python/langgraph/interrupts)。Temporal 点出不用它的代价：**被迫轮询、手搓状态机、处理超时与审批到达的竞态、丢审批上下文、自造审计日志**[TA](https://docs.temporal.io/design-patterns/approval)——故“审批人/理由/时间戳”是必填。

## 研究结论

1. **预期价值规则**：Horvitz 原话“自动化动作只有在 agent 认为其期望价值高于不行动时才应采取”，并要求考虑用户**目标不确定性**、**注意力状态**来择时（含“打扰成本”）、支持高效直接发起与终止[HC](https://www.cl.cam.ac.uk/teaching//1718/R230/IWML-Lecture-3.pdf)。→ 今日聚焦就是“限打扰预算”。
2. **HITL/HOTL 是分层而非二元**：AAAI 论文指出研究与政策**通常只定义两种**（HITL 要求人机都主动参与系统才运转；HOTL 是人类监督下的自主系统），这会**掩盖复杂度**，应按“谁的动作、在哪个环节”细分[PS](https://ojs.aaai.org/index.php/AAAI-SS/article/download/35571/37726/39642)；经典做法是 Parasuraman 等的**四阶段×多等级**（信息获取/分析/决策与行动选择/行动执行）[PSW](https://ieeexplore.ieee.org/document/844354/keywords)。→ 人按环节分级：规划人主、执行 AI 主、验收人主。
3. **瓶颈是判断次数不是 agent 数**：MIT 实测“五 agent 市场放慢到人类节奏仍每分钟 132 条事件”，结论是“**限制人的是每分钟判断次数**，完美层级能把 132 条折叠成约 1.3 次判断”[WW](https://www.media.mit.edu/publications/who-watches-the-swarm/)。→ 聚合器价值 = 把 N 条事件压成极少的待判断点。
4. **层次分解可形式化**：HTN 的 UMCP 给出形式化语法/语义并证明 **sound and complete**[UMCP](https://cdn.aaai.org/AIPS/1994/AIPS94-042.pdf)。→ 子任务写成“可检验前置 + 可验收终态”，即 `acceptance` 的学理依据。
5. **“任务图 + 人机混编分配”已是明确议程**：Manager Agent 论文称其能力为“**分解成任务图、分配给人与 AI、监控进度、适应变化**”，MA-Gym 上 GPT-5 系 Agent **难以同时优化目标完成、约束遵守、流程耗时**，“工作流管理仍是难题”[MA](https://arxiv.org/abs/2510.02557)。→ 别指望模型自动编排好树；结构给人，执行给会话。

## 对本产品的建议

**① 状态分两层，互不推导。** 任务态（人裁决）`todo→doing→done|dropped`，采纳**终止不可变**——重开须新建任务。执行态（会话自报+系统观测）：v3 的 `waiting`↔`INPUT_REQUIRED`、`aborted`↔`CANCELED`/`FAILED`。**补一条**：`REJECTED`（决定不做）须与 `FAILED`（做了出错）分开——前者回人改目标/改分配，后者只需重试。不推导的理由：中断/终止是**执行方视角事实**，`done` 是**人视角验收**；AG-UI 同样“run 结束 ≠ 任务完成”。

**② 上下文包 = 四件套 + 产物引用。** `objective`（可验收终态）、`output_format`、`tools_and_sources`、`boundaries`，加 `acceptance`、`artifact_refs`、`decisions`（防重复推演）。依据是官方“没有详细任务描述，agent 会重复劳动、留空洞、找不到必要信息”[AMR](https://www.anthropic.com/engineering/multi-agent-research-system)。形态：包本身是 `Message`（`text`+`data` Part），回执是 `Artifact`（`name` 稳定、`artifact_id` 每版新发）。

**③ 审批门挂在“执行者边”上。** 同一任务不同执行者风险不同（推断），故门是挂载关系的属性。门用四分法，**必须支持 `edit`**，否则只有过/不过，退化成橡皮章[LH](https://docs.langchain.com/oss/python/langchain/human-in-the-loop)。必填 `requested_by`/`reason`/`expires_at`/`approver`/`decided_at`/`decision`/`comment`，且要能“序列化—离线决定—恢复”。超时默认**不放行**（仅低风险可配自动过）[IG](https://www.inngest.com/docs/ai-patterns/human-in-the-loop)；放行后动作须幂等（upsert 而非 append）[LGI](https://docs.langchain.com/oss/python/langgraph/interrupts)。

**④ 回流只存四类事件**：`run.started`、`run.finished(outcome)`、`interrupt(opened/resolved/expired)`、`artifact.delta`，按**挂载实例**而非会话编号。事件只喂回执、更新执行态、算 `last_activity`，**不进推动天数**。

**⑤ 今日聚焦 = 判断预算**：上限是“可判断项”数而非任务数；每项只暴露一个问题，并标注“为什么现在提”。

## 检索任务清单

- [x] A2A [spec](https://a2a-protocol.org/latest/specification/) / [llms-full.txt（含 proto）](https://a2a-protocol.org/latest/llms-full.txt) / [Life of a Task](https://a2a-protocol.org/latest/topics/life-of-a-task/) / [与 MCP](https://a2a-protocol.org/latest/topics/a2a-and-mcp/)
- [x] MCP [server 原语](https://modelcontextprotocol.io/specification/2025-11-25/server/index.md)、[spec](https://modelcontextprotocol.io/specification/2025-11-25/index.md)
- [x] AG-UI [events](https://docs.ag-ui.com/concepts/events)、[interrupts](https://docs.ag-ui.com/concepts/interrupts)
- [x] OpenAI SDK [multi_agent](https://openai.github.io/openai-agents-python/multi_agent/)、[handoffs](https://openai.github.io/openai-agents-python/handoffs/)、[guardrails](https://openai.github.io/openai-agents-python/guardrails/)、[tracing](https://openai.github.io/openai-agents-python/tracing/)、[HITL](https://openai.github.io/openai-agents-python/human_in_the_loop/)
- [x] Anthropic [multi-agent](https://www.anthropic.com/engineering/multi-agent-research-system)；Claude Code [sub-agents](https://code.claude.com/docs/en/sub-agents)、[agent-teams](https://code.claude.com/docs/en/agent-teams)
- [x] LangGraph [interrupts](https://docs.langchain.com/oss/python/langgraph/interrupts)、[HITL](https://docs.langchain.com/oss/python/langchain/human-in-the-loop)；Temporal [approval](https://docs.temporal.io/design-patterns/approval)；Inngest [HITL](https://www.inngest.com/docs/ai-patterns/human-in-the-loop)
- [x] [Horvitz](https://www.cl.cam.ac.uk/teaching//1718/R230/IWML-Lecture-3.pdf)、[PS](https://ojs.aaai.org/index.php/AAAI-SS/article/download/35571/37726/39642)、[PSW](https://ieeexplore.ieee.org/document/844354/keywords)、[WW](https://www.media.mit.edu/publications/who-watches-the-swarm/)、[UMCP](https://cdn.aaai.org/AIPS/1994/AIPS94-042.pdf)、[MA](https://arxiv.org/abs/2510.02557)
- [ ] HumanLayer 仅 API 概要页，**路由与超时未确认**；[ ] Temporal `Update` 与 Signal 分工未核实
- [ ] **未找到**专讲 “shared task list between agents” 的论文，只有 Claude Code 与 Manager Agent 两处

## 不确定项

1. **A2A 无官方转换图**：`SUBMITTED` 能否直入 `INPUT_REQUIRED`、中断态能否转 `CANCELED` 等边**未确认**，实现需自定并标为本地扩展。
2. v0.2.x 文档已 deprecated；对外导协议以 v1.0 `a2a.proto` 为准。
3. **Horvitz 用 Blackwell 讲义转述**（ACM 原文 403），非论文原句。
4. 推送/Activity 事件在“多会话同推一任务”时的去重语义未验证。
5. **“推动天数”在协议层无对应物**，是产品自有指标（推断）。
6. Inngest 四种超时策略是建议非规范；我们选“高风险超时即拒”是取舍。