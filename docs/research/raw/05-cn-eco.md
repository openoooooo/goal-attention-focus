# 中文生态调研

## 结论先行

1. **「任务 = 状态 + 单一负责人 + 独立会话」已成中文 agent 共识最小单元**。但**无一家把阻塞依赖显式化**，都交给 AI 自判（TRAE 宝原话「根据依赖安排联调与验证」）。
2. **主视图两极**：TRAE SOLO、CodeBuddy 用左侧任务面板；钉钉 One、豆包工作伙伴走「事找人」推送。**过程可见靠会话流**，回放非第一公民。
3. **介入动词已标准化**：暂停/终止、等待确认、追加消息不打断输出、接管/交还。**「验收」弱于「介入」**，多为人点完成，无独立验收态。
4. **「今天」在个人任务侧成熟，agent 侧刚起步**：滴答按日期规则自动聚合；钉钉 One 由 AI 推「当下最重要的事」。**「推动天数（停滞 N 天）」全行业无对标**。
5. **数据几乎全在云**；MindOS 少见本地优先（纯文本+MCP），滴答有 MCP/CLI。

## 对比表

| 产品 | 任务对象 | 任务↔执行 | 并行主视图 | 过程可见 | 人介入 | 今天 | 数据 |
|---|---|---|---|---|---|---|---|
| Manus | 是 | 1任务=1会话 | 项目侧栏+主任务统筹 | 会话流+产物 | 停止/续跑/确认卡 | 无官方 | 云 |
| Flowith | 画布卡片 | 卡片=Agent调用 | 无限画布分支 | 画布上可见 | 任意卡重开 | 无 | 云 |
| 扣子空间/轻量版 | 是 | 会话=执行 | 多会话（文件共享、上下文隔离） | 后台任务列表含状态耗时 | 可终止；规划先确认 | 无 | 云 |
| Genspark GenTeam | 是（强） | 1任务=1负责人+专属对话 | 任务看板 | 详情+对话 | 分配/接受/转交/退出队列 | 无 | 云 |
| MiniMax Code | 会话≈任务 | 1会话=1执行 | 侧栏置顶/项目/任务 | 逐动作+接管 | 暂停、接管、点选回答 | 无 | 本地为主 |
| 豆包工作伙伴 | 是（飞书任务） | 基于任务的多智能体协同 | 飞书聊天内 | 会话+产物写回 | 补充要求、查看进展、验收 | 事件触发 | 云 |
| 钉钉 One/悟空 | 是（待办） | 悟空任务=执行 | 信息流卡片 | 任务侧栏文件、可暂停 | 暂停 | **AI 自动排优先级** | 云 |
| 滴答清单 | 是（含子任务） | 无 AI 执行绑定 | 清单/日历/四象限 | 不适用 | 人工勾选 | **按日期规则** | 云 |
| Trae SOLO | 是 | 任务=独立会话 | 左侧任务面板 | 工具面板实时跟随 | 确认计划、权限审批 | 无 | 本地/云 |
| Qoder Quest | 是 | 1 Quest=1 Agent 团队 | 跨项目统一面板 | 状态标签+Summary 清单 | 等待确认 | 无 | 本地/Worktree |
| CodeBuddy | 是 | 任务由 CLI 执行 | 工作台多任务 | 产物/文件/变更/预览视图 | 追加消息不打断 | 定时任务 | 本地 |
| MindOS | 否（笔记/SOP） | 经 MCP 共享上下文 | 本地知识工作台 | Agent 运行审查入口 | 人工审查 | 无 | **本地优先** |

## 逐个产品要点

**通用 agent**

- **Manus**（[并行任务](https://manus.im/docs/zh-cn/features/parallel-tasks)）：任务为独立对象，主任务统筹并「读取每个任务结果、向各任务发修改」，反馈只留本任务；停止后可被后续消息唤起，`waiting` 需人确认（[Lifecycle](https://open.manus.ai/docs/v2/task-lifecycle)）。回放官方无条目，未确认。
- **Flowith 3.0**（[官网](https://flowith.io/zh/home/)）：无限画布多模型分支，任意卡片可交给 Claude Code / Codex；无任务树。
- **扣子空间**（现 TRAE 轻量版，[项目协作](https://docs.coze.cn/cozespace_collaborate_on_projects.md)）：人类 @Agent 下任务、Agent 不能 @Agent；后台任务列表展示执行者/状态/耗时；[规划模式](https://www.latepost.com/news/dj_detail?id=2932)先计划后执行。
- **Genspark GenTeam**（[帮助中心](https://www.genspark.ai/helpcenter/genteam)）：最接近我们。任务有状态、**单一负责人**（避免同一件事被做两遍）、专属对话；看板含「等待你处理/进行中/跟进中/已完成」。
- **MiniMax**（[Agent](https://www.minimax.io/news/minimax-agent)、[Code 日志](https://code.minimax.cn/docs/changelog.md)）：侧栏分置顶/项目/任务；后台任务可停；有「接管」按钮；会话标「需要用户输入」。
**钉钉悟空**（[新任务](https://wukong.dingtalk.com/docs/core-features/new-tasks/)）任务可暂停。

**办公协作**

- **飞书**（[豆包工作伙伴，原 aily](https://aily.feishu.cn/hc/1u7kleqg_2t3efrzi)）：聊天中安排任务、补充要求、查看进展并**验收**；「多智能体并行+协作」；但**单 Agent 过程与状态不互通**，仅产物互通。[字段捷径](https://www.feishu.cn/hc/zh-CN/articles/182197102682)由**字段变更自动触发智能体执行**。
- **钉钉**（[ONE](http://mp.weixin.qq.com/s?__biz=MjM5NDkwMTgxNw==&mid=2650869972&idx=1&sn=63ce9974bdf36ec526af4c7ef5f46dcc)）：汇总聊天/文档/日历/待办，自动推送「当下最重要的事」。

- **企业微信**（[智能助理](https://open.work.weixin.qq.com/help2/pc/21755)）：定时任务**同时最多 4 个**，超出排队；单任务 5 次后暂停。
- **语雀**（[Tbox](https://www.yuque.com/yuque/blog/kqlzbel2l4yoy6pb)）无任务对象。**FlowUs/wolai** 仅第三方选型文（[ONES](https://ones.cn/blog/tools-guides/ai-tools-review-221)），任务能力未确认。

**编码 agent**

- **TRAE**（[多任务](https://docs.trae.cn/ide_task-management?lang=zh)、[TRAE 宝](https://docs.trae.cn/ide_personal-assistant.md)）：左侧任务面板列任务与状态；项目助理「根据依赖安排联调与验证」，云端可「我来接管/交还」。
- **Qoder**（通义灵码 2026-05-20 更名）：[Quest](https://www.alibabacloud.com/help/zh/lingma/lingma-quest-quickstart) 多任务并行+Worktree 隔离；[1.0](http://mp.weixin.qq.com/s?__biz=MzA4NjI4MzM4MQ==&mid=2660260719&idx=1&sn=a1c5e264ba09ba96b0e3bc40a49406da) 每任务有「运行中/等待确认/已完成」标签，完成生成 Summary 交付清单。
- **CodeBuddy**（[概述](https://www.codebuddy.cn/docs/ide/User-guide/Overview)）：工作台多任务四视图，「追加此消息，不中断模型输出」；[Agent Teams](https://www.tencentcloud.com/zh/document/product/1316/84445) 用共享任务列表认领。**CodeGeeX 未查到**。

**个人任务**

- **滴答清单**（[指南](https://help.dida365.com/articles/6950689598586486784)、[AI](https://help.dida365.com/articles/7444671678778441728)）：「今天/最近 7 天」按日期规则自动聚合；有子任务、四象限、番茄；**AI 不驱动执行**。
- **幕布 3.0**（[发布](http://mp.weixin.qq.com/s?__biz=Mzg5MDk3MDk0Mg==&mid=2247493441&idx=1&sn=5c4e3ed2f78a01189991867907825c57)）：大纲节点加 checkbox 即待办——任务与上下文绑在同一树节点。
- **MindOS**（[GitHub](https://github.com/GeminiLight/MindOS/blob/main/README_zh.md)）：本地优先+纯文本+MCP，有「Agent 运行、文件变更和工具活动的审查入口」；无任务对象。

## 可借鉴点

**P0**

- 对齐 GenTeam 四元组：状态+唯一负责人+独立会话+只看默认视图；负责人扩为「AI 会话或人」，即覆盖其未做的多对多。
- 「等待你处理」做一级指标（红角标/需要用户输入/等待确认三处收敛），今日聚焦让**待人介入任务自动置顶**。
- 借鉴飞书字段捷径：**状态变更驱动执行者挂载**。

**P1**

- 过程可见只需「逐动作显示+接管/交还」；补充要求分「排队/打断」；**阻塞依赖显式化是差异点**。

**P2**

- **推动天数**：无对标。建议「聚焦天数+停滞告警」。
- 参考企业微信并发上限，提示「同时推进 N 个易失焦」。

## 检索任务清单

Manus 并行任务✅、Lifecycle✅、回放⚠️；Flowith✅；扣子空间✅；GenTeam✅（摘要）；超级智能体✅；MiniMax✅；Skywork⚠️；飞书豆包工作伙伴✅；飞书字段捷径✅；钉钉 ONE✅；悟空✅；企业微信✅；语雀✅；FlowUs/wolai⚠️；TRAE✅；Qoder✅；CodeBuddy✅；CodeGeeX❌；滴答✅；幕布✅；MindOS✅。共 24 项。

## 不确定项

- **Manus 回放**仅第三方提及，官方无条目，未确认。
- **GenTeam 帮助中心为 JS 渲染**，fetch 只得壳页，看板细节取自搜索返回的同一页面摘要。
- **扣子空间与 TRAE 轻量版边界**未确认：docs.coze.cn 现以「TRAE 轻量版（原扣子编程）」为主体。
- **Skywork** 页面为空，任务对象未查到。
- 语雀/幕布/MindOS「无 AI 执行绑定」是官方文档的**负面结论**。
- 「推动天数无对标」基于本次 24 项检索，不排除小众内测产品存在。