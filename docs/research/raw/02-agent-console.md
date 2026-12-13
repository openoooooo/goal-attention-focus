# 多 Agent 并行控制台调研

> 调研时间 2026-12-12。以下只写我实际打开过的官方文档/公告；二手材料（第三方对比页、竞品调研 repo）单独标注。推断标「推断」，查不到写「未确认」。

## 结论先行

**没有一个产品同时具备「独立任务树 + 阻塞依赖 + 任务↔会话多对多」。** 最接近的是三家，各占一角：

1. **Multica** 最接近「任务 + 多会话」（任务侧最强）。Issue 是工作单元，一次指派触发一个 **Run**（执行记录），官方明说「One issue can produce multiple runs over time」。内置七状态含 `blocked`，有父子 issue、Inbox 通知、失败回写。差在哪：**没有树形视图**，看板列是 Project 维度（Spec/Build/Code review/Approve/Shipped），任务是团队共享 board 而不是个人任务图；运行不隔离工作区而是跑在连接的 runtime 上。
2. **Claude Code agent teams** 最接近「依赖图驱动执行」。共享任务列表有 pending / in progress / completed 三态，且「任务可依赖其他任务，未满足前显示为 blocked」，teammate 不会自领 blocked 任务，用户或 lead 可以强制指派。差在哪：任务由 lead agent 生成、对人只读（没有任务编辑 UI），生命周期绑定团队，无跨团队复用。
3. **Kiro specs** 最接近「任务图并行调度器」。把 `tasks.md` 解析成依赖图，无依赖任务并发跑成 Wave 1…Wave N。差在哪：执行者是同一个 agent 的工具调用，不是多个真实会话。

横轴结论：所有产品的「任务」要么是 Board 卡片（Vibe Kanban/Multica）、要么是会话本身（Cursor/Codex/Conductor 的 workspace）、要么是子 agent 私有计划（Antigravity task groups）。**「人维护的任务图 ↔ 多个人类可见的会话」这个映射，业界还是空白。**

## 对比表

| 产品 | 主视图 | 任务/会话映射 | 人工介入 | 上下文 | 产物回流 |
|---|---|---|---|---|---|
| Antigravity App | 左侧会话列表 + Agent Manager；每个会话有 Overview 面板 | 会话=1 个 agent；`/swarm` 内 1 协调者↔N worker（私有） | 产物卡片 Proceed、行内评论、权限审批 | 项目(多文件夹)+AGENTS.md+skills/rules、worktree 选择 | Artifacts：实现计划、walkthrough、截图、diff；Overview 汇总 |
| GitHub Agent HQ mission control | 任务视图（task view）+ 会话日志 | 1 任务=1 Copilot session=1 PR | 实时 steering、Files changed 里直接评论 | 仓库+issue+AGENTS.md+自定义 agent | PR + 会话日志 + Overview/Files changed 页签 |
| OpenAI Codex App | 按项目分组的 thread 列表 | 1 thread=1 agent=1 worktree | 线程内改 diff、评论、转编辑器 | skills、项目 Instructions | diff + 本地 checkout + PR |
| Cursor | Agents 侧边栏（foreground+background） | 1 agent=1 worktree/远程机；一条 prompt 可扇出 | Plan Mode 审改计划、接受/拒绝编辑、@Cursor | rules、plan 文件、AGENTS.md | diff、PR、Agent 评论 |
| Claude Code agent view | 终端表格，按状态分组，行=会话 | 行=后台会话；worktree 隐式绑定 | peek+回复、attach 接管、Ctrl+X 停 | 每会话独立 prompt/权限模式 | 行内 PR 编号链接、自动开 draft PR |
| Claude Code agent teams | agent 面板，行=teammate | 任务列表 N↔M teammate，自领或 lead 指派 | 直接和 teammate 对话、按 x 停 | lead 拆任务时写入 brief | 消息、共享目录、hooks 质量门 |
| Devin | 会话列表（Parallel Devins） | 会话=云 VM；MultiDevin 管理 N 会话 | Slack 对话、Auto-Fix PR | Playbooks、Knowledge、issue/PR | PR、session log |
| Jules | 云任务列表 | 任务=VM+分支 | 审批 plan、反馈 | AGENTS.md、环境脚本、图片 | plan→diff→branch/PR |
| Vibe Kanban | 看板（列=状态）+ Workspaces 四栏 | 1 workspace=1 issue=1 worktree；**会话 N:1 workspace** | 审批计划、Queue 追加、Review 评论 | issue 描述即 prompt、@ 文件 | diff、PR、预览浏览器 |
| Conductor | workspace 列表 | 1 workspace=1 分支/PR；可多 agent 共 1 workspace | Plan Mode、Diff 评论回传 agent、Review 动作 | 从 GitHub/Linear issue 继承上下文 | Checks 页签（CI/评论/Todos）+ PR + 归档 |
| Crystal / Terragon / Omnara | 见下文 | | | | |
| Multica | Issue board + Inbox | 1 issue ↔ N run；assignee 可为 agent/squad | 评论、改指派、审批状态 | issue 描述+子 issue+Skills+worktree | PR 链接 + run 日志 + 评论附件 |
| Kiro | 三份 spec 文件 + 任务进度 | 任务=tasks.md 条目，执行=单 agent 工具调用 | 审 requirements/design/tasks | spec 三件套 + steering | tasks.md 勾选 + diff |
| LangGraph Studio / AutoGen Studio / CrewAI / Dify / n8n | 画布（节点/边） | 节点=agent 或子流程，N 节点=1 run | 调试断点、人工审批节点 | 图配置/prompt | trace、日志 |

## 逐个产品要点

- **Google Antigravity**：核心是 [artifacts](https://antigravity.google/docs/artifacts/)，实现计划里写「agent 在改代码前请用户 review 计划，任何 review policy 下都是」，用户可对计划**行内评论**，评论以 `2 Comments` 芯片附到下一条消息（[implementation-plan](https://antigravity.google/docs/implementation-plan/)）。`/swarm` 是「1 会话当协调者，拆片给具名 worker，每个 worker 拿一份公开 brief（明确它能动什么、不能动什么、怎么算 done），板上公开沟通」，成员状态只有 Active/Waiting/Killed（[swarm](https://antigravity.google/docs/swarm/)）。`/teamwork` 增加 Sentinel / Project Orchestrator / Critic / Challenger / Auditor 验证门（[teamwork](https://antigravity.google/docs/teamwork/)）。**注意：swarm/teamwork 是会话内部机制，不是人可编排的任务图**；我未找到「多会话外部编排 + 依赖」文档。
- **GitHub Agent HQ**：[mission control 公告](https://blog.github.com/changelog/2025-10-28-a-mission-control-to-assign-steer-and-track-copilot-coding-agent-tasks/)写的是「同一视图里看会话日志 + Overview + Files changed」，**实时 steering**（agent 跑着时也能插话，等当前 tool call 结束就采纳），任务视图切换任务、状态一览、直达 PR；后续在公开的 [竞品调研](https://github.com/eltmon/overdeck/blob/main/docs/marketing/COMPETITIVE-LANDSCAPE.md) 里被称为「mission control」。（该 repo 为第三方，仅作背景标注。）
- **OpenAI Codex App**：[公告](https://openai.com/index/introducing-the-codex-app/)说 agent 跑在「按项目组织的独立 thread」里，内置 worktree；Automations 跑完的结果「落在 review queue」。没有「任务」对象，thread 就是任务。
- **Cursor**：[2.0 changelog](https://cursor.com/en-US/changelog/2-0)宣称单 prompt 最多并行 8 个 agent、用 worktree 或远程机隔离，左侧栏统一管理前台+后台 agent；[plan mode](https://cursor.com/docs/agent/plan-mode) 支持「计划可编辑，保存到 workspace」。
- **Claude Code**：三条并行路径分得很清楚（[agents](https://code.claude.com/docs/en/agents)）：subagents（同会话内、只回传摘要）、**agent view**（`claude agents`，一屏管所有后台会话）、**agent teams**（lead + 共享任务列表）。agent view 的状态模型最值得抄：6 态 Working/Needs input/Idle/Completed/Failed/Stopped，**行内一句话摘要由 Haiku 类模型生成，工作行最多 15 秒更新一次、不触发模型请求**，peek 面板默认显示「它在等你的那个问题」而非 transcript，行尾挂 `#1234` PR 链接（[agent-view](https://code.claude.com/docs/en/agent-view)）。agent teams 任务三态 + blocked（[agent-teams](https://code.claude.com/docs/en/agent-teams)）。
- **Devin**：[基准指南](https://docs.devin.ai/essential-guidelines)建议「run multiple Devins in parallel」，用 managed Devins 一次起多个会话；Playbooks 由成功会话反向提炼，Knowledge 持续维护，Auto-Fix 让开 PR 的会话自己去修 review 意见。
- **Jules**：[docs](https://jules.google/docs/)流程是「Give me a plan → 审批 → 执行 → 每步 activity feed + 每文件 mini diff → 总结 + 建分支」，自动读 AGENTS.md。
- **Vibe Kanban**：结构化最完整的产品化样本。[issue](https://vibekanban.com/docs/issue-management) 是「工作单元，创建 workspace 时变成 agent 的 prompt」，列是 To do / In progress / In review / Done（+Backlog、Cancelled），**支持 sub-issue 父子关系**；[workspace](https://vibekanban.com/docs/workspaces) = 1 任务 = 1 worktree，里面可挂**多个 session**（[sessions](https://vibekanban.com/docs/workspaces/sessions)：Running/Idle/Needs Attention，会话共享文件但不共享对话）。注意：它已是 community-maintained，公司 2026-04 关停（二手）。
- **Conductor**：[parallel agents](https://www.conductor.build/docs/concepts/parallel-agents)给出「多 workspace（独立 PR）vs 单 workspace 多 agent（共享分支）」的决策表；[review-and-merge](https://www.conductor.build/docs/guides/review-and-merge) 的 **Checks 页签**把「git 状态、PR 元数据、CI、部署、评论、Todos」聚合在一处，**未解决评论/红叉/未完成 todo 一律视为阻塞**。
- **Crystal**：Electron 桌面，按 prompt 起会话、每个会话独立 worktree、每次迭代自动提交、squash 后合并（[第三方收录](https://github.com/DavidWells/stars/blob/master/stars/stravu/crystal.md)）。原仓库已被作者放弃转商业化（二手）。
- **Terragon**：已关停；[开源快照 README](https://github.com/terragon-labs/terragon-oss) 描述「每个 agent 独立沙箱容器、任务自动分配分支、workpoint 推 PR、`terry` CLI 本地接管、MCP 可建任务」。
- **Omnara**：移动/网页指挥台，手机上看进度、审 diff、批准下一步（[App Store 描述](https://apps.apple.com/se/app/omnara-claude-codex-mobile/id6748426727)）。官方文档现已转向「托管 agent 平台」，旧定位仅存于商店页，视为转向。
- **Multica**：[core concepts](https://multica.ai/docs/concepts) 的对象模型是 Workspace → Project → Issue → Run，另有 Agent（可复用配置）、Runtime（执行机）、Skill、Squad、Inbox、Autopilot。**「One issue can produce multiple runs」，且「a finished run does not mean the issue is done」**——这句几乎就是我们想要的「任务≠执行记录」。[issues](https://multica.ai/docs/issues) 有 7 个内置状态分 4 类生命周期（backlog/todo、in_progress/in_review/blocked、done、cancelled），run 失败且无重试时 `in_progress` 自动回滚成 `todo`，PR 合并后 issue 自动 done。[compare/worktree-managers](https://multica.ai/docs/compare/worktree-managers) 自述「No in-app diff viewer or terminal per task，review 发生在 PR 上」。
- **Kiro**：[specs](https://kiro.dev/docs/specs/) 三件套 requirements/design/tasks，「Kiro 构建依赖图，把无依赖任务分进 Wave 1，随依赖满足逐波并发」。
- **Beads（Graph issue tracker）**：[README](https://github.com/steveyegge/beads) 是 CLI 图状 issue 库，`bd ready` 列出无阻塞任务、`bd update --claim` 原子认领、`bd dep add child parent` 加阻塞边、关闭后释放下游。**它是「任务图」定义最干净的一个，但只有 CLI，没有控制台。**
- **Factory / Amp / OpenHands**：Factory 定位「同一 Droid 在 App/CLI/Web/Mobile 跑，delegate→review diff→merge」（[docs 首页](https://docs.factory.ai/)）；Amp 已把重心转到云端 orb + 移动端 + 团队空间（[ampcode](https://ampcode.com/)）；OpenHands Cloud 文档我只确认到登录/仓库接入层（[cloud](https://docs.all-hands.dev/usage/cloud/openhands-cloud)），并行控制台细节未确认。
- **通用编排 UI**：LangGraph Studio / CrewAI Studio（canvas 里 agent、task 是节点，Execution 视图有事件时间线，[Crew Studio](https://docs-platform.crewai.com/platform/en/features/crew-studio)）、AutoGen Studio（Team Builder 拖拽 + Playground 消息流图，[docs](https://microsoft.github.io/autogen/stable/user-guide/autogenstudio-user-guide/index.html)）、Dify（workflow 节点 + 并行模式）、n8n（节点 + 子 workflow / AI Agent Tool 嵌套，[docs](https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.toolaiagent)）。共同点：**画布可视化的是「同一次运行的编排」，不是「多次人工委托的进度」**，所以不解决我们的全局感问题。

## 对本产品的可借鉴点

**P0（直接决定能不能用）**

1. **抄「任务≠执行」与 run 回滚语义（Multica）**：任务上挂 N 条 run 记录，每条有独立状态；run 失败且无重试才把任务退回 `todo`，否则任务保持「有过失败尝试」。落地：`Task` 与 `Run` 两张表，任务状态机只认「人/规则」的转换，run 状态机只认「会话」。这样「一个任务挂多个会话」不是特例，而是默认。
2. **抄 agent view 的「一行摘要 + peek」（Claude Code）**：列表行 = 状态色点 + 一句「它在做什么/它在等什么」+ 时长 + 产物链接；空格键 peek 出「它正在问你的那个问题」并可直接回复，不必进对话。落地：每轮结束用便宜模型生成 1 句摘要存进 run 表（复用 DSH 的摘要/压缩能力），peek 面板读最新一条待答问题。这是直接治「被对话带偏」的药。
3. **抄 Conductor Checks 的阻塞聚合**：任务卡上同时看「git 状态 / 未解决评论 / 失败测试 / 未完成子任务」，任何一项不绿就不能置 done。落地：DSH 插件里把 done 门的判定做成可插拔 checks 数组（对应我们看板已有的完成门禁）。

**P1（显著提升手感）**

4. **抄 Kiro 的 Wave 渲染**：对依赖图做一次拓扑分层，看板/列表按 Wave 着色，显示「下一波可启动 N 个」。落地：`canStart(task) = 所有 blocker 为 done`，列表排序按 (wave, priority)。
5. **抄 agent teams 的 blocked 语义**：blocked 是**派生状态而非手动状态**——blocker 未完成即显示 blocked，且**系统不会自动给 blocked 任务派 agent，但人可以强制派**（"Teammates don't self-claim a blocked task, but you or the lead can still assign it"）。落地：卡片上「强制开始」按钮，点了记一条 override 日志。
6. **抄 Antigravity 的「计划作为可评论产物」**：委托会话前先让它产出 implementation plan，人对计划行内评论再放行。落地：任务上挂 `plan` artifact 字段，评论聚合为下一轮 prompt 的前缀。
7. **抄 Multica Inbox**：把「agent 失败、任务从 blocked 解除、需要你审」统一收口成一个收件箱，而不是散在聊天里。

**P2（差异化）**

8. **会话复用池**：既然我们的卖点是 1 会话服务多任务，可在会话页显示「该会话当前服务的任务列表」，并允许把一个运行中的会话从任务 A 改挂到任务 B（业界未见到，属自研）。
9. **反向提炼**：学 Devin 的 Playbook——把一条成功 run 的 prompt+产物固化成该任务类型的默认 brief 模板。

## 检索任务清单

| 查什么 | 结论 | 来源 |
|---|---|---|
| Antigravity Manager view 多 agent 监督 | 会话列表 + Agent Manager；swarm/teamwork 为会话内机制 | antigravity.google/docs/swarm, /teamwork, /implementation-plan |
| Antigravity 外部任务图 | 未查到 | — |
| Agent HQ mission control 分派/状态/结果 | 单视图+实时 steering+任务视图 | github blog changelog 2025-10-28 |
| Codex App 任务列表形态 | 按项目 thread，无任务对象 | openai.com codex app |
| Cursor Agents 面板 | 侧栏 + worktree + plan mode | cursor.com changelog 2-0, /docs/agent/plan-mode |
| Claude Code subagents / teams / task list / agent view | 全部查到，状态机最完整 | code.claude.com/docs/en/agents, agent-view, agent-teams, sub-agents |
| Devin / Jules | sessions、playbooks、knowledge、plan 审批 | docs.devin.ai, jules.google/docs |
| Vibe Kanban | issue/workspace/session 三层 + 状态 | vibekanban.com/docs/* |
| Conductor | workspace=分支=PR，Checks 阻塞 | conductor.build/docs |
| Crystal / Terragon / Omnara | 仅有二手或商店页/归档 | 见上 |
| Multica | 对象模型与 run 语义 | multica.ai/docs/concepts, /issues, /compare/worktree-managers |
| OpenHands / Factory / Amp | 只确认到入口层 | docs.factory.ai, ampcode.com |
| LangGraph Studio | 页面重定向，**未确认** | — |
| CrewAI / AutoGen / Dify / n8n | 画布式编排，非进度控制台 | docs-platform.crewai.com, microsoft.github.io/autogen, docs.dify.ai, docs.n8n.io |

## 不确定项

- **Antigravity**：是否存在「多会话外部任务板 + 依赖」的产品级功能，官方文档未找到；`/teamwork` 的 milestone/进度是否对用户可编辑，未确认。
- **Cursor**：官方文档站似乎已改到 Grok Build 口径（cursor.com/docs/agent/overview 写的是 "Grok Build agent"），我引用的多 agent 能力主要来自 changelog 页面，**产品现状存疑**。
- **Claude Code agent teams**：官方明确是实验特性、默认关闭，且有 session 恢复/任务协调/关停的已知限制；不要照搬到「人和多个独立会话」的场景。
- **OpenHands / Factory / Amp**：并行控制台细节未打开到文档正文，未确认。
- **LangGraph Studio**：文档地址重定向，未拿到正文，只写了通用结论。
- **Terragon / Crystal / Omnara / Vibe Kanban 的公司关停时间**：来自第三方竞品调研 repo + Multica 对比页，**未用一手公告验证**，仅作背景。
- GitHub Agent HQ 我打开的是 2025-10 的 changelog；2026 年是否演进成真正的「任务图」，未确认。