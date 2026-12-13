# AI 原生项目管理调研

> 调研日期 2026-12-12。仅采用实际打开过的页面（链接见各条），未打开即写"未查到"；推断统一标注"推断"。

## 结论先行

1. **"执行者能挂到任务上"已是共识，"多对多"只有少数做到。** Jira 把 agent 放进 assignee 字段、ClickUp 把 agent 建模成真实用户、Taskade 明确"一个任务可指派多人或 AI agent"；Linear 则拆分：`assignee` 是人，`delegate` 才是 agent。我们更激进，须补"谁是最终负责人"消歧。
2. **过程可见性正从"活动流"升级为带类型的结构化会话。** Linear 的 AgentSession 有 6 状态 + 5 类 activity + 可演进 plan；Jira 有 sessions 视图按"下一个该你"分组。过程应是**可被系统读取的状态机**，非自由文本日志。
3. **验收的主流做法是把闸门挂在工作流转移上。** Jira 的 approval step、ClickUp 的 Approval 节点、monday 的 HITL approval、Fibery 的"人 approve/reject 产出"同构，共同点：**agent 不能自己把任务标为完成**。
4. **"今天该做什么"几乎全由系统自动排，无人把"人工挑选"当一等公民。** 这正是「今日聚焦」的空白，也是唯一必须我们自建的东西。
5. **个人可用且本地的产品不存在。** 被调研产品全是云 SaaS，按 seat 或按 AI 请求计费，仅 Linear Free 对个人友好。反面教训：Height 押注"自主 PM"，2025-09-24 关停，$6.99/user 撑不起推理成本（推断）——提醒我们让 agent 成本对人可见。

## 对比表

| 产品 | 任务↔执行者模型 | 过程可见性 | 验收方式 | 今天怎么来 | 与我们的差异 |
|---|---|---|---|---|---|
| Linear | `assignee`=人，`delegate`=agent；也可仅 @mention；一 issue 多会话 | 6 状态 + 5 类 activity + plan + PR 链接 + Diffs | PR 评审，人 approve 后合并；会话归组织 | Cycles + Triage 自动化 | 我方可多对多、无 PR 载体、要"推动天数" |
| Asana | Teammate 占席位可被指派，有角色+技能 | 建子任务/留言/推进，活动流可见；审计日志 | 请求进审批流；复杂请求转人工 | 系统按 deadline/依赖/负载排 | 我们无席位概念，会话是临时执行者 |
| Jira | agent 在 assignee 下拉、可按 transition 指派 | activity 在 work item 内 + sessions 视图 | approval step 卡转移；escalation 路由给人 | 未查到独立推荐 | 我们要状态机 + 人工挑今天 |
| ClickUp | agent 建模为真实用户，可指派/@/DM | 审计日志；Workflows 画布 Steps/People/Outputs | Approval 节点停在 Waiting | Brain² 主动推"什么卡了" | 我们工作流是任务图本身，非画布 |
| monday | agent 有角色+知识库，跨 board 行动，改 owner/状态 | 动作可追溯；simulation mode 试跑 | HITL approval + 权限 | agent 主动面 | 我方 agent 是会话，非驻留岗位 |
| Notion 3.0 | 无 agent 席位，只"指派任务给 Agent" | 产物变页面/数据库；最多 20 分钟自主 | 人看产物，无内建门 | 未查到 | 我们多了依赖图与阻塞派生 |
| Height 2.0 | 2025-09-24 已关停，无法验证 | — | — | — | 反面样本，见结论 5 |
| Taskade | 一任务可指派多人 + AI agent；agent 也可仅作知识源 | 项目当记忆，项目内留反向链接 | 未查到显式审批 | 未查到 | 最接近多对多，无阻塞派生 |
| Fibery | agent 为一等用户、有独立访问权 | 聊天含 Thinking，执行前要求确认 | 人 approve/reject 产出 | 未查到 | 我们是它更小的关系型子集 |
| Smartsheet/Wrike/Hive/Motion | 未查到（时间不足未展开） | — | — | — | — |

## 逐个产品要点

**Linear**
- 双通道绑定：assignee 是人、`delegate` 是 agent，agent 也可仅靠 @mention 进入（[interaction](https://linear.app/developers/agent-interaction)）。
- AgentSession 随委派/提及自动创建，6 状态 `pending/active/awaitingInput/error/complete/stale` **由最后一条 activity 自动推导**（同上）。
- 5 类 activity：thought / action / elicitation（反问人）/ response / error；另有实验性 plan（同上）。
- 硬约束：created 后 10 秒内须发首条 thought 否则判无响应；30 分钟无活动转 stale 且可恢复；自动化委派的 issue 保留 triage，**指派权留给人**（[best practices](https://linear.app/developers/agent-best-practices)）。
- 2026-06-11 起 coding sessions：委派→读 issue+讨论→改码→开 PR→人审查或接管，会话归组织（[Now](https://linear.app/now/coding-sessions-for-linear-agent)）；Free 计划即含 Agent platform（[pricing](https://linear.app/pricing)）。

**Asana AI Teammates**
- Teammate 在项目"占一个席位"，可被任何人指派，具备身份/权限/审计三件套（[研究文](https://asana.com/inside-asana/ai-teammates-research)）。
- 30+ 预置角色 + 160+ 技能库；别人可在任务评论追加请求、Teammate 处理并 resolve——**"多入口挂同一任务"的现实版**（同上）。
- 指派分流：上下文清晰自动派，复杂请求 flagged for human review；今日排序由系统跨 deadline/依赖/负载完成（[AI task mgmt](https://asana.com/uses/ai-task-management)）。
- 定价：Personal 免费（仅 2 人）、Starter $10.99/user/mo，AI 请求 $0.50 预付 / $0.60 按量（[pricing](https://asana.com/pricing)）。

**Jira（Rovo / Jira agents）**
- agent 是 assignee 字段的一等公民，可指派可提及，动作落在 work item 历史（[blog](https://www.atlassian.com/blog/ai-at-work/your-jira-board-just-got-a-new-kind-of-teammate)）。
- 介入三模式：**approval（不可逆动作前）、review（产出上屏前）、escalation（低置信转人）**；权限分"agent 拥有 / 提案人拍板 / 人拥有"（[HITL 指南](https://www.atlassian.com/software/jira/guides/agentic-engineering/human-in-the-loop)）。
- **复用已有 workflow 的 approval step 与 transition condition**，不另建审批系统；并警告闸门过多会变橡皮图章，宜按风险采样审计（同上）。

**ClickUp Brain² / Super Agents**
- Super Agents"本质上是建模成真实用户"，可指派、@、DM；高危动作前停下找人批准，每步进实时审计日志（[Super Agents](https://clickup.com/news/introducing-super-agents)）。
- Agent Workflows 画布 Steps 分 Agent/People/Flow，含显式 **Approval 节点**（[workflows](https://clickup.com/brain/workflows)）；Brain² 已知"谁负责什么、什么卡了两周"（[Brain²](https://clickup.com/news/brain-2-the-coming-wave)）。
- 定价：Free $0、Core $9、Business $17 /user/mo（年付）（[pricing](https://clickup.com/pricing)）。

**monday AI agents**
- agent 有"角色+知识库"，主动改 owner、改时间线、建后续任务、置 At Risk（[blog](https://monday.com/blog/ai-agents/how-project-management-teams-use-monday-ai-agents/)）。
- 五能力：Knowledge/Actions/Integrations/24×7/**Guardrails（权限 + simulation mode + HITL approval）**；强调动作可见可追溯而非只看结果（同上）。
- 定价为 seat 叠加 credits（10 seats 档 $12/seat + credits），典型 SaaS（[pricing](https://monday.com/pricing)）。

**Notion 3.0 Agents**
- 定位"指派任务给它，它去做"，一次最多自主 20 分钟、跨数百页面（[Notion 3.0](https://www.notion.com/blog/introducing-notion-3-0)）。
- Custom Agents 由触发器/计划驱动、后台运行，可把部分工作交给其他 Custom Agent（[help](https://www.notion.com/help/custom-agents)）；未查到状态机与审批门。

**Height 2.0**
- 2024-10 发布，主打"自主 PM"：推理引擎、自动 triage、整理 backlog（[Product Hunt](https://www.producthunt.com/products/height)）。
- 2025-03-20 宣布关停、2025-09-24 下线、数据 30 天内删除；实测 height.app 已不可达（[记录页](https://productgrowth.in/tools/product-management/height/)）。

**Taskade**
- 一个任务**可指派多人，也可指派 AI agent**——最接近我们的多对多（[assign-task](https://www.taskade.com/learn/projects/assign-task)）。
- 项目是 agent 的活记忆，每次回复重读，并在项目内留反向链接说明"哪些 agent 在用"（[connect-memory](https://www.taskade.com/learn/projects/connect-memory-to-agents)）；Autopilot 可一句话生成项目+agents 无人值守运行，未查到审批门（[autopilot](https://www.taskade.com/learn/projects/taskade-autopilot)）。

**Fibery**
- 立场是"做人和 agent 共处的最好环境"，承诺给 agent 与人同等能力（[fibery.io/ai](https://fibery.io/ai)）。
- agent 为一等用户、有独立访问权；人审阅其工作并 approve 或 reject，"和任何同事一样"；AI Agent 先给执行计划、修改前请求确认（[User Guide](https://the.fibery.io/@public/User_Guide/Guide/AI-Agent-(new)-333)）。

## 对本产品的可借鉴点

**P0**
- **抄 Linear 的 AgentSession 状态机**：状态**由最后一条活动事件派生，不手填**。落模型：`session(state, last_activity_at, plan)`；任务卡状态 = f(其下 session 状态)，不另存字段。
- **抄 Jira 的 approval-on-transition**：闸门做成**状态机上的一条人工转移规则**（`doing → done` 须有人的 approve 事件），不新建审批模块。落模型：`transition(requires: human|any)`，保证 agent 不能自标完成。
- **抄 Fibery/Asana 的"agent 是一等参与者"**：会话有独立身份与权限边界，动作记在其名下。落模型：执行者表 `type: human|session`，任务↔执行者中间表挂 `role` 与 `assigned_at`——后者正是"推动天数"的唯一事实来源。

**P1**
- **抄 Jira 的三档责任**作为任务级属性，界面用徽标区分，避免"agent 完成的"与"人完成的"混淆。
- **抄 Linear 的 activity 类型化**，尤其保留 `elicitation`（agent 反问人），界面落实为今日聚焦中的"等你回话"栏。
- **抄 monday 的 simulation mode**：新接入会话先设"只看不动"，观察若干次推动后再给写权限。

**P2**
- **抄 Linear 的 plan**：会话内可演进的多步清单，比流式文本可读。它是 session 子级，与任务子图并存但**不要合并**。
- **反向借鉴 Asana 的自动排序**：今日聚焦必须人工挑，但可给**只读"候选建议"**（未被阻塞 + 今日有变化 + 长期停滞），绝不自动写入。

## 检索任务清单

| query | 一句话结论 |
|---|---|
| Linear Agent Sessions issues delegate to agent | 命中官方 Now 博文与开发者文档，最完整的一手材料 |
| Linear agents documentation agent session status | 得到 6 状态 / 5 activity / 10 秒与 30 分钟超时 |
| Asana AI Teammates assign tasks to AI | multiplayer 默认 + 身份/权限/审计三件套 |
| Atlassian Rovo Jira agents assign issue | HITL 三模式 + 三档所有权 |
| ClickUp Agents Brain 2.0 | Super Agents 建模为真实用户；Brain² 为上下文引擎 |
| ClickUp Super Agents assign task to agent | 可指派/@/DM，高危动作前请人批准 |
| monday AI agents simulation mode | 五能力 + simulation mode + HITL approval |
| Notion 3.0 Agents assign task | 可指派、20 分钟自主；无状态机与审批门 |
| Height 2.0 AI agent task | 确认 2024-10 发布、2025-09-24 关停，域名实测不可达 |
| Taskade AI agents task project agents | 一任务可指派多人或 agent；项目即 agent 记忆 |
| Fibery AI agents entities | agent 为一等用户，人 approve/reject 其产出 |
| Linear pricing free plan | Free 含 Agent platform，250 issues / 2 teams |

## 不确定项

- **Linear**：Plan API 仍为 technology preview；"一个 issue 能否同时有多个活跃 AgentSession"未明确，**并发上限未确认**。
- **Smartsheet / Wrike / Hive / Motion 未查**（时间不足），不能据此认为它们无相关能力。
- **Jira 的"今日"**：仅查到 sessions 视图按"下一个该你"分组，是否为独立优先级排序未查到。
- **Notion / Taskade 的审批门**：页面未见，但未穷尽帮助文档，标"未查到"而非"没有"。
- **多执行者并发**：能否真并行推进同一任务**未实测**。
- **定价**均为 2026-12-12 抓取时的展示价。"推断"仅两处：Height 停运成本成因、个人本地产品空白。
