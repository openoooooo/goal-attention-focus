# 业界调研：谁在做「一个人监督很多 AI 会话」这件事

> 调研日期：2026-12-12
> 方法：5 路并行检索（AI 原生项目管理 / 多 agent 控制台 / 今日聚焦与知识图 / agent 协议与人机协同 / 中文生态），
> 每条结论尽量落到官方文档或一手页面。原始报告与全部链接在 `docs/research/raw/`：
> `01-ai-pm.md`、`02-agent-console.md`、`03-focus-pkm.md`、`04-protocols.md`、`05-cn-eco.md`。
> 二手来源、推断、未确认项在各报告末尾单独列出，本文只在关键处点名。

---

## 0. 先直接回答你的问题

**问：业界有没有类似的东西？**

答：**有相似的零件，没有整机。**

- 把 agent 当"可指派的执行者"：已经是行业共识（Linear 的 `delegate`、Jira 的 assignee、ClickUp 把 Super Agent 建模成真实用户、Taskade 允许一个任务指派多人或 AI）。
- 一个任务挂多条执行记录：**Multica** 做到了（一个 issue 可产生多次 run，且"run 跑完 ≠ issue 完成"）。
- 阻塞依赖：**Claude Code agent teams** 和 **Beads** 做到了，但对象是"agent 之间共享的任务表"，不是"人维护的任务图"。
- 依赖驱动的并行分层：**Kiro** 做到了（tasks.md → 依赖图 → Wave 1..N），但执行者是同一个 agent 的工具调用。
- "今天由人手工挑"：**Sunsama / Things** 做到了，但它们不知道 AI 会话是什么。
- 中文生态里最像的整机是 **Genspark GenTeam**：任务 = 状态 + 单一负责人 + 专属对话 + 看板，但它是云 SaaS、团队向、没有依赖图。

**没有一家同时具备：可编辑的任务树 + 显式阻塞依赖 + 任务↔会话多对多 + 人工定焦的今天 + 本地单机。**

**问：那我是要做个什么东西？**

答：你的产品不是"任务管理器"，是 **一个人的 agent 控制台（personal agent ops console）**。
它的稀缺资源不是算力，是**你的判断次数**。所以它的核心不是"记录任务"，是：

> 把 N 个会话的事件流，压缩成每天 2–3 个必须由你做的判断。

**最值得抄的三个对象**：
1. **Claude Code agent view** —— 一行摘要 + 空格 peek（直接治"被对话带偏"）。
2. **Multica** —— 任务与执行分离（`issue ↔ N runs`），执行失败不等于任务失败。
3. **Sunsama / Things** —— "今天"是人工挑的一层，不是日期筛出来的。

---

## 1. 竞品地图

### 1.1 五类玩家

| 类别 | 代表 | 它解决的问题 | 它不解决我们的什么 |
|---|---|---|---|
| **AI 原生项目管理** | Linear、Asana AI Teammates、Jira + Rovo、ClickUp Super Agents、monday AI、Notion Agents、Taskade、Fibery | 团队里把任务派给 AI 并审阅 | 云 SaaS、团队席位、无个人任务树、无"我今天推什么" |
| **多 agent 并行控制台** | Antigravity、GitHub Agent HQ、Codex App、Cursor、Claude Code（subagents / agent view / teams）、Devin、Jules、Vibe Kanban、Conductor、Multica、Kiro | 同时跑很多 agent 并审结果 | 任务对象是 thread/workspace/card，不是可编辑的多层任务树；无跨天的注意力记录 |
| **个人聚焦与知识图** | Sunsama、Things 3、Amazing Marvin、Motion、Tana、Obsidian/Logseq、Heptabase、Capacities、Fibery | 每天该做什么、想法放哪里 | 完全不知道"执行者是 AI 会话" |
| **中文生态** | Genspark GenTeam、Manus、扣子空间、TRAE、Qoder、CodeBuddy、钉钉 ONE、飞书豆包工作伙伴、滴答清单 | 中文场景下的任务式 agent | 多为云、团队向；无显式依赖图；无推动天数 |
| **协议与研究** | A2A、MCP、AG-UI、LangGraph、Temporal、Horvitz 混合主动性、MIT "Who Watches the Swarm"、HTN、Manager Agent | 定义 agent 任务状态、中断、审批、人机分工 | 是标准与论文，不是产品；但它们决定了我们该抄哪套词表 |

### 1.2 定位图（我们要占的格子）

```
                     执行者 = 人
                         │
   Things / 滴答          │        Jira / Linear / Fibery
   个人清单               │        团队项目管理
                         │
  简单 ──────────────────┼────────────────── 复杂
  清单/看板              │                  树 + 依赖
                         │
   Manus / GenTeam        │        ★ 我们（空白）
   Codex / Cursor         │        任务树 + 依赖 + 多会话
                         │        + 今日承诺 + 推动天数
                     执行者 = AI 会话
```

横轴是**结构复杂度**，纵轴是**执行者是谁**。
右下角（复杂结构 + AI 执行）目前是空的——不是因为没人想到，而是因为：

1. 团队产品没动力做"个人定焦"；
2. agent 产品没耐心做"可编辑的任务结构"（它们默认任务由 agent 自己拆）；
3. 做结构化的人（Jira/Linear）把 AI 当"又一个 assignee"，没有"一个会话服务多个任务"的模型。

---

## 2. 最像我们的 8 个东西（逐个拆）

### 2.1 Genspark GenTeam（中文生态里最接近的整机）

- **模型**：任务 = 状态 + **单一负责人** + 专属对话；看板四列「等待你处理 / 进行中 / 跟进中 / 已完成」；支持分配/接受/转交/退出队列。
- **像在哪**：任务有独立对象、有负责人、有专属会话，且把"等你处理"做成一级视图。
- **差在哪**：云 SaaS、团队向、平铺看板，没有层级、没有依赖图、没有"同一个人跨天投入"的记录。
- **抄什么**：**单一负责人**（避免同一件事被做两遍）——已落到 v3 的 `isPrimary`；
  以及"等待你处理"作为一级队列。
- 来源：`05-cn-eco.md`（帮助中心为 JS 渲染，部分细节来自搜索摘要，已标注未确认）。

### 2.2 Linear（Agent Sessions / delegate）

- **模型**：`assignee` 是人，`delegate` 是 agent，两者并列；委派或 @mention 会自动创建 **AgentSession**；
  AgentSession 有 6 个状态（pending / active / awaitingInput / error / complete / stale），**由最后一条 activity 自动派生**；
  activity 分 5 类（thought / action / elicitation / response / error）；支持 coding sessions（读 issue → 改代码 → 开 PR → 人审）。
- **像在哪**：任务与 agent 会话是**多对多**（一个 issue 可以有多个会话），且过程被结构化成状态机而不是自由日志。
- **差在哪**：团队 SaaS；没有父子任务树；没有"人工挑今天"；没有投入天数。
- **抄什么**：
  1. `elicitation`（agent 反问人）当独立事件 → 我们的「需要你」队列；
  2. 状态由事件派生、人不手填 → 我们的执行者状态可以半自动；
  3. 自动化委派的 issue **保留在 triage，把指派权留给人** → 我们的"候选只建议、不自动加"。
- 来源：`01-ai-pm.md`（linear.app/developers/agent-interaction、/agent-best-practices、/now/coding-sessions-for-linear-agent）。

### 2.3 Claude Code（agent view + agent teams）

- **agent view**：一屏管所有后台会话，行 = 会话；6 态 Working / Needs input / Idle / Completed / Failed / Stopped；
  **行内一句话摘要由便宜模型生成，工作中最多 15 秒更新一次且不触发模型请求**；
  **空格 peek 显示"它在等你的那个问题"，可直接回复，不必进 transcript**；行尾挂 PR 编号。
- **agent teams**（实验特性）：共享任务列表三态 + `blocked`（派生，不满足依赖就显示 blocked）；
  **teammate 不会自领 blocked 任务，但 lead/人可以强制指派**。
- **像在哪**：blocked 的语义、强制指派、一行摘要 + peek，全部是我们需要的。
- **差在哪**：任务列表由 lead agent 生成、对人基本只读；没有跨会话的长期任务树；实验特性默认关闭。
- **抄什么**：**peek 交互**（v3 §6.6）、**一行摘要**、**blocked 派生 + 强制指派**（v3 §5.3）。
- 来源：`02-agent-console.md`（code.claude.com/docs/en/agent-view、/agent-teams）。

### 2.4 Multica（任务 ≠ 执行，最干净的对象模型）

- **模型**：Workspace → Project → **Issue → Run**；一个 issue 可产生多次 run；
  **官方原话："a finished run does not mean the issue is done"**；issue 有 7 个状态（含 blocked）；
  run 失败且无重试时 `in_progress` 自动回滚 `todo`；PR 合并后 issue 自动 done；有 Inbox 统一收口。
- **像在哪**：把"谁在做"和"做了几次"分开，正是我们 `executor` 与 `task_events` 的关系。
- **差在哪**：团队看板 + 运行在远端 runtime；无树形视图；任务是人共享而非个人。
- **抄什么**：**run 结束 ≠ 任务完成**（v3 §1.2 判断一）、**Inbox 统一收口**（v3「需要你」队列）。
- 来源：`02-agent-console.md`（multica.ai/docs/concepts、/issues）。

### 2.5 Vibe Kanban（结构最完整，但已停更）

- **模型**：`issue → workspace(=1 worktree) → N sessions`；issue 可建子 issue；列 = To do / In progress / In review / Done；
  一个 workspace 里可挂多个会话，会话共享文件但不共享对话。
- **像在哪**：任务下挂多个会话，且区分了"任务状态"和"会话状态"。
- **差在哪**：看板平铺、无依赖图；公司与社区状态（**2026-04 关停、转社区维护为二手信息，未一手核实**）。
- **抄什么**：`N sessions : 1 task` 的呈现方式；以及它证明了这个模型在工程上可行。
- 来源：`02-agent-console.md`（vibekanban.com/docs/issue-management、/workspaces/sessions）。

### 2.6 Kiro（依赖 → Wave 的调度视角）

- **模型**：`requirements.md / design.md / tasks.md` 三件套；把 tasks.md 解析成依赖图，无依赖任务进 Wave 1，逐波并发。
- **像在哪**：我们"依赖链"视图的排序依据。
- **差在哪**：执行者是同一个 agent 的工具调用，不是多个真实会话；任务来自 spec，不是人日常维护。
- **抄什么**：**Wave 分层 + "下一波可启动 N 个"**（v3 §6.3）。
- 来源：`02-agent-console.md`（kiro.dev/docs/specs）。

### 2.7 Asana AI Teammates / Jira agents（验收与责任分级的样板）

- **Asana**：AI Teammate 在项目里占席位、可被指派、有角色与技能；复杂请求 "flagged for human review"。
- **Jira**：agent 是 assignee 字段里的一等公民；人工介入被明确分成 **approval / review / escalation** 三模式；
  权限分三档：agent 拥有 / agent 提案人拍板 / 人拥有；实现方式是复用已有 workflow 的 approval step，
  **不另造审批系统**；并警告"闸门太多会变成橡皮图章"，建议按风险采样审计。
- **像在哪**：验收门、责任归属。
- **差在哪**：企业工作流，重；没有"个人今天"。
- **抄什么**：`review` 门做在状态机上（v3 §5.1）、责任分级的思路（我们简化为"负责人"一个字段）。
- 来源：`01-ai-pm.md`（asana.com/inside-asana/ai-teammates-research；atlassian.com/.../human-in-the-loop）。

### 2.8 Sunsama / Things 3 + A2A 协议（"今天"与"状态词表"）

- **Sunsama**：今天是一列，任务**手工拖进来**；列顶有 workload 阈值，超了变红；有规划五步与关机三步仪式。
- **Things 3**：`start date`（什么时候开始看）与 `deadline`（什么时候必须完成）拆成两个字段；Inbox 只是中转站。
- **A2A**：`TaskState` 9 值；关键不是值的个数，而是两条规则——**"等人"是中断态（INPUT_REQUIRED / AUTH_REQUIRED）**，
  **终止态不可变**；它没有父子与依赖边，DAG 靠 `referenceTaskIds` 自己数。
- **像在哪**：我们的 `startAt/dueAt`、今日承诺、执行者 `waiting`、终态不可回退。
- **抄什么**：手工今天 + 软上限（v3 §6.1）、start/due 二分（§4.2）、终态不可回退（§5.1）。
- 来源：`03-focus-pkm.md`、`04-protocols.md`。

---

## 3. 我们的五个空档（有证据，不是自我感觉）

| # | 空档 | 证据 | 别人为什么不做的合理猜测 |
|---|---|---|---|
| 1 | **阻塞依赖显式化** | 中文生态 24 个产品里，无一把依赖做成可编辑对象；TRAE 宝的说法是"根据依赖安排"（交给 AI 自判）；Linear/Jira 有依赖但不做个人任务树 | 团队产品把依赖当排期输入；个人产品觉得用户不会维护 |
| 2 | **一个会话服务多个任务（多对多）** | Taskade 允许一任务多指派；Vibe Kanban 是 N 会话 : 1 任务；**反向的 1 会话 : N 任务几乎没人做** | 与"会话=一次运行"的直觉冲突，产品上难解释 |
| 3 | **"今天"由人手工挑** | Asana/Linear/monday 全部系统自动排序；Sunsama/Things 是手选但不认识 AI | 团队产品要"客观"，自动排显得智能 |
| 4 | **推动天数（投入天数）** | 三份独立调研一致：没有产品把它做成一等指标；常见的是完成率、工时、连续天数 | 需要"人的动作"作为数据源，而 SaaS 只看到任务状态 |
| 5 | **本地单机 + 个人 + 多 agent** | 所调研产品几乎全是云 SaaS、按 seat/请求计费；Height 因成本关停（报道，未一手核实） | 推理成本要靠订阅摊薄，个人付费撑不住 |

> 结论：这五条里，1、3、4 是**真正的产品空白**；2 是"没人做但技术上成立"；5 是"位形空白"，也是你相对大厂唯一的结构性优势。

---

## 4. 可以抄的清单

### P0（不做就不成立）

| 借什么 | 从哪来 | 落到哪 |
|---|---|---|
| **任务 ≠ 执行**：挂载与执行轮次两层 | Multica | v3 §1.2、§4.4/4.5 |
| **一行摘要 + peek**（只显示"它在等你的问题"，可直接回） | Claude Code agent view | v3 §6.6 |
| **「需要你」合并成一个队列** | Multica Inbox + Linear elicitation + Jira "next one you" | v3 §6.1 |
| **blocked 是派生，可强制指派** | Claude Code agent teams | v3 §5.3 |
| **验收门做在状态机上（review）** | Jira approval-on-transition | v3 §5.1 |
| **今日手选 + 软上限** | Sunsama / Personal Kanban | v3 §6.1 |
| **start / due 二分** | Things 3 | v3 §4.2 |
| **单一负责人** | GenTeam | v3 §4.4 `isPrimary` |

### P1（显著提升手感）

| 借什么 | 从哪来 | 落到哪 |
|---|---|---|
| **Wave 分层 + 下一波可启动 N** | Kiro | v3 §6.3 |
| **先出计划再执行**（计划是可评论产物） | Antigravity | v3 §7.1 |
| **实时插话两档：排队 / 打断** | GitHub Agent HQ + CodeBuddy | v3 §7.6 |
| **上下文包四件套**（目标/交付形态/工具与来源/边界） | Anthropic 多 agent 研究 | v3 §7.1 |
| **终态不可回退** | A2A | v3 §5.1 |
| **状态由事件派生（执行者侧）** | Linear AgentSession | v3 §5.2 可半自动 |
| **超时即拒绝**（高风险动作） | Inngest / Temporal | 以后 |

### P2（差异化，别人没有）

| 借什么 | 说明 |
|---|---|
| **会话复用池**：一个会话挂多个任务，并显示"它当前服务哪些任务" | 业界未见到，我们独有 |
| **从成功执行反向提炼 brief 模板** | 抄 Devin Playbook 的思路，用在"这类任务的默认上下文包" |
| **Checks 聚合**：验收前把"执行者是否都 done / 验收标准是否勾完 / 产物是否齐"合成一个完成门 | 抄 Conductor Checks，简化成 3 项 |
| **只读地图**（v2 再议） | 画布类（CrewAI/Dify/n8n）证明：图适合"看一次"，不适合"每天看" |

---

## 5. 不要抄的（反模式）

| 反模式 | 谁在这么做 | 为什么不能抄 |
|---|---|---|
| **自动排期 / 自动生成今日** | Motion、Reclaim、Asana、钉钉 ONE | 省了决策，也拿走了"今天"的解释权；用户明确要"我定" |
| **把 agent 建模成数字员工/席位** | Asana、ClickUp、monday | 个人场景不需要权限、审计、席位；一个人只需要"谁在做" |
| **让 AI 自动拆解任务** | Taskade Autopilot、Notion Agents | 拆解是思考过程；Manager Agent 的研究也说明自动编排很难同时满足完成率/约束/耗时 |
| **全量审批 / 每个动作都过闸** | Jira 的自省警告 | 会退化成橡皮图章；只保留"验收"和"高危动作"两个闸 |
| **画布作为主视图** | Flowith、CrewAI Studio、Dify | 画布适合编辑一次，日常扫描效率低于列表；v1 不做 |
| **多主父** | — | 进度会重复计数；用 `relates` 表达"也在" |
| **把会话当节点** | v1 早期方案 | 会话会死，节点要长期存在；混在一起就说不清"这个节点到底是什么" |
| **过程 = 原始 transcript** | 多数 agent 产品 | 人要的是"它在等什么 / 它做完了什么"，不是全文 |

---

## 6. 检索任务清单（我们实际查了什么）

五路并行，共约 70 次检索 / 60+ 个一手页面。分主题摘要：

| 主题 | 关键 query | 最有价值的一次命中 |
|---|---|---|
| AI 原生 PM | `Linear Agent Sessions delegate`、`Jira agents approval human-in-the-loop`、`Taskade assign task to AI agent` | Linear 的 agent-interaction 文档：6 状态 + 5 activity，是"过程结构化"的最佳样本 |
| Agent 控制台 | `Claude Code agent view status`、`Multica issue run`、`Vibe Kanban sessions`、`Kiro dependencies wave` | Claude Code agent view：一行摘要 + peek 的完整交互规格 |
| 今日聚焦 | `Sunsama planned vs actual`、`Things start date deadline`、`Personal Kanban WIP` | Sunsama 的 workload 阈值 + 关机仪式 |
| 协议 / 研究 | `A2A TaskState proto`、`AG-UI interrupts`、`Who watches the swarm`、`Autonomous Manager Agent` | A2A 的"终止不可变" + MIT 的"132 事件/分钟" |
| 中文生态 | `Genspark GenTeam`、`Manus parallel tasks`、`TRAE 多任务`、`Qoder Quest` | GenTeam 的"单一负责人"与"等待你处理" |

**没查到的（诚实记录）**：
- 没有找到专门讲 "shared task list between agents" 的学术论文（只有 Claude Code 与 Manager Agent 两个工程/议程来源）。
- Antigravity 是否存在"多会话外部任务板 + 依赖"，官方文档里没有。
- Linear 一个 issue 能否同时跑多个活跃 AgentSession，文档没写清。
- Cursor 的多 agent 能力主要来自 changelog，产品现状存疑。
- 多家关停时间来自二手来源，未一手核实。

---

## 7. 三个判断（给你做决策用）

### 判断一：赛道该叫什么，决定你怎么取舍

如果你说自己在做"任务管理"，用户会拿它和 Things、滴答、Linear 比，然后问"凭什么"。
如果你说自己在做 **agent 控制台 / 个人 agent ops**，比较对象就变成 Claude Code 的 agent view、Multica、GenTeam——
而这三家都不解决"跨天、跨会话、有结构"的全局感。

**建议的产品自我描述**：

> 一个本地运行的任务图，把你的目标拆成结构，把结构交给多个 AI 会话，
> 每天只让你做 2–3 个判断。

### 判断二：护城河不在 AI，在"人的痕迹"

模型能力会趋同，prompt 模板会被抄。真正抄不走的是：

1. **你手动建立的结构**（谁属于谁、谁等谁）——这是你的思考结果；
2. **上下文沉淀**（每个节点的正文、验收、决策、产物）——越用越值钱；
3. **注意力数据**（哪天推了什么、哪些停滞了）——只有本地工具能拿到，SaaS 拿不到也不愿意展示。

所以产品设计上要**尽量让这三类数据变多、变准**，而不是去卷"AI 自动帮你规划"。

### 判断三：最大风险不是竞品，是"每天 5 分钟的维护成本"

这类工具的死法只有一种：**用两周，然后不打开**。
原因是：维护结构（拆任务、连依赖、填验收）比"直接开个会话问 AI"麻烦。

所以 v1 的硬指标不是功能多，而是：

- **捕获 ≤ 3 秒**（一个快捷键、一句话、不问归属）；
- **委托 ≤ 2 次点击**（从任务直接开带上下文的会话）；
- **打开 ≤ 60 秒能说出下一步**（一句话摘要 + 需要你队列）。

达不到这三条，功能再全也会被放弃。

---

## 8. 精选参考（按主题，完整链接见 raw/）

**AI 项目管理**
- Linear agent interaction：https://linear.app/developers/agent-interaction
- Linear coding sessions：https://linear.app/now/coding-sessions-for-linear-agent
- Asana AI Teammates 研究：https://asana.com/inside-asana/ai-teammates-research
- Jira HITL 指南：https://www.atlassian.com/software/jira/guides/agentic-engineering/human-in-the-loop
- ClickUp Super Agents：https://clickup.com/news/introducing-super-agents
- Taskade 指派：https://www.taskade.com/learn/projects/assign-task

**Agent 控制台**
- Claude Code agent view：https://code.claude.com/docs/en/agent-view
- Claude Code agent teams：https://code.claude.com/docs/en/agent-teams
- Multica 概念：https://multica.ai/docs/concepts
- Vibe Kanban workspaces/sessions：https://vibekanban.com/docs/workspaces/sessions
- Kiro specs：https://kiro.dev/docs/specs/
- Antigravity artifacts：https://antigravity.google/docs/artifacts/
- Conductor parallel agents：https://www.conductor.build/docs/concepts/parallel-agents

**今日与知识图**
- Sunsama 计划时间：https://help.sunsama.com/docs/usage-guides/tasks/planned-and-actual-times/
- Things 日期：https://culturedcode.com/things/support/articles/4001304/
- Personal Kanban：https://personalkanban.com/learn/personal-kanban/
- GTD：https://gettingthingsdone.com/what-is-gtd/

**协议与研究**
- A2A 任务生命周期：https://a2a-protocol.org/latest/topics/life-of-a-task/
- AG-UI interrupts：https://docs.ag-ui.com/concepts/interrupts
- Anthropic 多 agent 系统：https://www.anthropic.com/engineering/multi-agent-research-system
- MIT Who Watches the Swarm：https://www.media.mit.edu/publications/who-watches-the-swarm/
- Autonomous Manager Agent：https://arxiv.org/abs/2510.02557

**中文生态**
- Genspark GenTeam：https://www.genspark.ai/helpcenter/genteam
- Manus 并行任务：https://manus.im/docs/zh-cn/features/parallel-tasks
- TRAE 任务管理：https://docs.trae.cn/ide_task-management?lang=zh
- 滴答清单指南：https://help.dida365.com/articles/6950689598586486784

---

## 9. 一句话收尾

> 你不是在做一个更好的任务清单。
> 你是在做一件大厂做不了的事：**把"人怎么想、怎么拆、怎么盯"留在一个本地文件里，然后让 AI 去执行它。**
