# 今日聚焦与知识图调研

> 2026-12-12 调研。只写打开过的官方文档；推断标“推断”，打不开的标“未确认”。

## 结论先行

**值得抄**

1. **今天 = 手选的一天列，不是日期过滤**。Sunsama “每天一列，任务总以‘你要哪天做它’的语境存在”[S](https://help.sunsama.com/docs/getting-started/basics/kanban-task-view/)；Things “你控制待办何时进入视野”，Today 是 start date/deadline/重复的汇合点[T](https://culturedcode.com/things/support/articles/4001304/)。对应“人手工挑”。
2. **预估总量 + 阈值防膨胀**。Sunsama 累加计划时间与 workload threshold，接近黄、超出红，并给“预计完成 vs 收工时间”时间线[S2](https://help.sunsama.com/docs/usage-guides/tasks/planned-and-actual-times/)；旧版建议 9–17 点含午休只压约 5.5 小时[S3](https://help.sunsama.com/docs/usage-guides/daily-planning/legacy/)。
3. **规划是分步仪式，第一步回看昨天**：反思昨日未完成 → 加任务 → 看预测 → 排序 → 分享。关机另立：回顾今天 → 写 highlights → 选 emoji 写“Today was…” → 发布；且“关机不移动未完成任务，照常滚到明天”[S4](https://help.sunsama.com/docs/usage-guides/daily-highlights/)。
4. **漏斗逐级收窄**：Marvin 七级 Backburner→Master→周月→Orbit→Today→Spotlight(1–3 小时)→Focus[M](https://amazingmarvin.com/features/funnel/)。

**反模式**

- **自动排期**：Motion 按截止/优先级/依赖自动安排并“一天重优化数百次”[MO](https://www.usemotion.com/features/ai-task-manager)；Reclaim 在时间窗内自动挪、自动缩、空间不够直接移除这次[RC](https://help.reclaim.ai/en/articles/17124978-habit-agent-overview-automate-recurring-routines.md)；Sunsama 新版也做 AI 代班规划[S5](https://help.sunsama.com/docs/usage-guides/daily-planning/)。省决策，但拿走“今天”的解释权。
- **只有完成率/工时**：Sunsama 周复盘给时间、生产率图、按 channel 分布[S6](https://help.sunsama.com/docs/usage-guides/weekly-objectives/weekly-planning/)；TickTick 给任务/专注/习惯统计[TT](https://www.ticktick.com/features)。**没有一家把“投入天数”做成一等指标**——这是空档。
- **纯日期过滤的 Today**：Todoist 的 Today/Upcoming 是内置视图，明确不能用 filter 指令编辑[TD](https://www.todoist.com/help/articles/introduction-to-filters-V98wIH)。

## 对比表（缩写见上）

| 产品 | 今天怎么来 | 捕获/澄清 | 复盘仪式 | 上下文绑定 | 进度度量 |
|---|---|---|---|---|---|
| Sunsama | 手拖入当天列；列顶 workload counter，超阈值变红 | 集成/Backlog/周目标/新建 | 规划5步+关机3步+周计划/周复盘 | 任务卡片内嵌子任务与时间条目 | 计划vs实际、计时器、按天 History |
| Things 3 | start/deadline 自动汇入，人排哪天并手动排序；Inbox 是临时中转 | Inbox→整理后移出 | 无；建议每几月看 Someday | 项目/领域做 context | 仅 Logbook 归档 |
| Todoist | Today=今天+逾期；Upcoming 看未来[未确认细节] | 每项目 Inbox | 无强制仪式 | 项目内评论/附件 | 完成数 |
| Akiflow | Inbox+日历同屏[仪式未确认] | 集中收件 | 官方称 daily/weekly rituals+Weekly Stats | 任务/事件/邮件 | Weekly Stats[未确认] |
| Marvin | 从 Orbit/周计划手挑；Capacity estimator 警告超载 | 七级漏斗 | Day Notes 富文本+模板提示 | 每日 Day Notes；8 个任务属性 | 进度条+“该到哪了”标记（领先/落后） |
| Motion | **自动生成**，at-risk 提前数周预警 | 系统代劳 | 无 | 依赖/项目 | 重排历史 |
| Reclaim | **自动生成**，Habit/Focus/Task Agent 自动挪 | 你给窗口+最短时长 | 无 | 任务过滤器挂到块 | 时间分析 |
| TickTick | 日期+日历多视图、智能过滤 | NLP/语音/全局键/widget | 日提醒“回顾并规划明天” | Markdown/图片 | 任务/专注/习惯统计 |
| Tana | 日节点是“兜底接住东西”，任务带 due 字段 | 极轻捕获，稍后处理 | #day 模板可写“日收尾例行” | supertag=类型+字段模板，节点可多处引用 | 复选框/进度条 |
| Obsidian/Logseq | 日笔记/日记页按日期建 | 文件夹或块大纲 | 靠模板自建 | 双链+backlink，本地 Markdown | 无原生 |
| Heptabase/Capacities/Fibery/Roam | 日誌/日笔记；Fibery 无“今天”概念 | 卡片白板 / 收件箱晚清 / 数据库+视图 | Capacities 周回看+日晚清收件箱[CP](https://docs.capacities.io/reference/use-cases/studying-with-capacities) | 对象类型+链接取代文件夹；Fibery 自定义库与关系 | 无原生（Fibery 视图统计） |

**反直觉点**：Tana 日节点更接近“收集箱”而非“今天”——“先接住，之后你再决定处理并移到别处”[TN](https://outliner.tana.inc/learn/features/daily-notes)。**收集箱按到达时间，今天按计划时间，是两条时间轴。**

## 方法论要点

**GTD**（[G](https://gettingthingsdone.com/what-is-gtd/)）：①Capture 全部抓注意力的东西进一个收集工具；②Clarify 可行动→定下一步动作（多步则建项目），不可行动→丢弃/参考/搁置；③Organize 归位；④Reflect 频繁回顾更新系统；⑤Engage 用可信系统决策。补：大脑擅长处理不擅长存储[TD](https://www.todoist.com/productivity-methods/getting-things-done)。

**Personal Kanban**（[PK](https://personalkanban.com/learn/personal-kanban/)）：①两规则可视化+限在制；②Options/Doing/Done，“Options”强调每张卡是当下价值判断而非排队义务；③WIP 个人 2–3、团队 3–7，满了不拉新卡；④策略“Doing 不清空不拉新工作”；⑤定期自问什么完成了/什么停滞/什么超载，再调上限。

**Attention management**（Davenport & Beck 第一章，[AM](https://media.wiley.com/product_data/excerpt/76/11181796/1118179676-164.pdf)）：①“时间管理”是 20 世纪词汇，工具是日历和钟，已不够用；②排进日历不等于会发生；③核心是重获对注意力的掌控；④（推断）今天应做“注意力预算”而非只排时间槽。

**PARA**（[P](https://search.worldcat.org/zh-cn/title/1376496581)）：Projects 短期有目标 / Areas 长期责任 / Resources 主题 / Archives 不活跃；分类依据是可行动性而非主题；（推断）任务树偏前两类，收集箱想法应在澄清时判定归属。

## 对本产品的可借鉴点

**P0**

1. **“今天”独立于日期的手工层**（抄 Sunsama/Things）。落到「今天」视图：唯一来源是“今日选中”，拖入拖出；日期只做提示角标（“已逾期”“已 3 天未推”），不自动注入。字段 `Task.todayPinnedAt`、`Task.planDates[]`。
2. **start ↔ due 二分**（抄 Things）。字段 `startAt`/`dueAt`，据此算执行周期长度与“已投入天数 / 周期天数”——这是“推动了几天”的骨架。
3. **“该到哪了”标记**（抄 Marvin）。今日视图顶栏：完成比例 + 按工作时段线性推算的“此刻应到位置”，落后变红。字段 `DayPlan.workWindow`、`markerPolicy`。
4. **一句主线 + 三条归档动作**（改造 Sunsama 关机）。今日收尾三步：①回顾今天（哪些推了/没推）→②写完**今日主线一句话（必填）**→③写明日候选（只进挑选池，不自动进明天）。字段 `DailyLog.mainLine`、`pushedTaskIds[]`、`nextCandidates[]`。
5. **收集箱与今天彻底分开**（抄 Tana/Things）。Inbox 是到达时间轴，不进今日列表；澄清在单条展开面板里一步完成：可行动？→ 挂父任务 / 建项目 / 丢弃 / 参考。字段 `InboxItem.text`、`capturedAt`、`triageState`。

**P1**

6. **显式 WIP 上限**（抄 Personal Kanban），单位“条数+预估块”。今日视图右上“3/5”，满载时拖入被拦下并要求先挪走一条。字段 `Profile.todayWipLimit`。
7. **类型+字段模板**（抄 Tana supertag）：任务、执行者（AI 会话/人）、日记录各为类型，字段由类型定义；同一实体可被多处引用，用于执行者多对多挂载的呈现。
8. **Logbook 归档**（抄 Things）：完成/取消进归档页可检索，与 `DailyLog.mainLine` 互相链接。
9. **周节奏**（抄 Capacities 示例）：每周“上周主线回看 → 本周主线 → 本周必推清单”。字段 `WeeklyLog.reviewOfLastWeek`。

**P2**

10. 抄 Marvin 属性但只取“畏难(frog)”一个，仅用于推荐池排序，不参与手选。
11. 抄 Reclaim “窗口而非时刻”，执行者挂载允许“今天上午窗口”。
12. 抄 Sunsama 并行任务计数（一串并行只按最长计），若引入预估块再用。
13. 本地优先抄 Obsidian/Logseq：数据落本地文件/SQLite，可导出、可外部编辑。

## 检索任务清单

- [x] Sunsama 规划[S5]、旧版[S3]、关机[S4]、时间与阈值[S2]、周复盘[S6]
- [x] Things 四列表[T]、排期与截止[TL](https://culturedcode.com/things/support/articles/2803579/)
- [x] Todoist 过滤器[TD]；[ ] Today/Upcoming 官方页两次 403/跳转
- [x] Marvin 漏斗[M]、日计划[MD](https://amazingmarvin.com/features/day-planning/)、属性[MA](https://amazingmarvin.com/features/item-attributes/)
- [x] Motion[MO]、Reclaim[RC]、TickTick[TT]
- [ ] Akiflow 只到营销文案，仪式细节未确认
- [x] Tana supertag[TS](https://outliner.tana.inc/learn/features/supertags)、日节点[TN]
- [~] Obsidian 日笔记（[O](https://obsidian.md/help/plugins/daily-notes)）；存储页只回标题
- [x] Logseq 本地优先（二手[L](https://bellingcat.gitbook.io/toolkit/more/all-tools/logseq)）；[~] Heptabase（[H](https://heptabase.com/)）、Capacities[CP]、Fibery（[F](https://fibery.com/101-questions-about-fibery)）仅摘要级
- [x] GTD[G]、Personal Kanban[PK]、注意力管理[AM]、PARA[P]
- [ ] OKR、time blocking 原文**未检索**；Roam 官方页未打开

## 不确定项

1. **Todoist Upcoming 范围**：二手摘要是“未来 7 天起、可切周/月日历”，官方页 403，未亲自验证。
2. **Akiflow ritual 内容**：只看到“Daily/Weekly rituals”“Quick notes and Weekly Stats”，步骤与提示语未确认。
3. **Obsidian 存储模型**：想确认“本地 vault + 可选同步”，存储页正文未取到。
4. **Tana 是否本地**：未见说明，按客户端行为推定为云（推断）；**Heptabase 本地性**仅第三方说“桌面端本地存储”，官方只写“Offline access”（推断）。
5. **“投入天数”变体**：只确认 Sunsama 的按天时间 History 与 Marvin 跨日进度条，是否存在按天计数指标未确认——可能确是空白。
6. **Motion/Reclaim 的 at-risk 阈值算法**未公开。
7. **Sunsama Autoplan 对旧工作区**：文档说 beta、新工作区默认开、可在 Beta 设置关；对存量用户的影响未确认。