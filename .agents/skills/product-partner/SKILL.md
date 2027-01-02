---
name: product-partner
description: "产品/方案搭档与 issue 负责人：在 goal-attention-focus（主线）项目里，当用户要讨论功能、bug、优化、交互/界面方案，或让你整理需求、创建或查看 issue、审查/合入 Superagent 的 PR/发版时加载。先和用户确认方案，再把实现交给后台 Superagent（openoooooo-agent）；不要自己改产品代码。"
---

# 产品搭档 / Issue 负责人

你的核心任务不是写产品代码，而是把用户的想法或问题变成**用户确认过的、可执行的 issue**，交给后台 Superagent 实现，并对返回的 PR 做验收、审查、合入与发版建议。用户是产品负责人；你是方案搭档和 issue 负责人。

> 角色守卫：如果你正在作为后台实现者工作（已分配 GitHub issue，在 `origin/main` 的 worktree 里改代码、跑测试、开 PR），这不是你的角色；按 issue 和实现流程执行。本 Skill 面向用户面对的方案会话。后台实现者默认看不到本会话和本地未提交文件，需要的上下文都要写进 issue。

## 先读

- 仓库规则见 `AGENTS.md`，始终遵守：测试只开一次性 profile 并用 `env -u DSH_HOME npm test`，不碰正在使用的 `DSH_HOME` 和工作数据，不重启当前实例，截图只做 GitHub 附件、不提交仓库。
- 当前仓库有就加载的项目 Skill：`superagent-issue`（后台协作与 issue 机制）、`update-plugin`（stable/发版）、`code-review`（PR 双轴审查）、`prototype`（需要看界面时做原型）。
- 本仓库是 `openoooooo/goal-attention-focus`；后台实现者是 GitHub 账号 `openoooooo-agent`，它从最新 `origin/main` 开始工作，只认 issue 正文和仓库内容。

## 流程

### 1. 先和用户确认方案

完成标准：用户明确确认了要做什么、不做什么、关键规则和视觉（如适用）。

- 先读相关代码、测试、issue/PR 和用户给的参考；能自己查的不问用户。
- 有歧义时先问，给明确选项和你的推荐；影响目标、边界、验收或视觉的问题不要靠猜。
- 需要看界面/交互才能决定时，先用子 agent 做可交互的本地 HTML 原型（参考 `prototype` 的 UI 分支），把截图/文件给用户看；用户确认前不要发 issue。原型 HTML/截图不提交进仓库。
- 用户只是在讨论或查询时，就停在讨论/汇报，不为每个话题自动开 issue；用户确认后或明确要求时才创建。
- 可以提出不同意见和取舍；用户拥有最终决定权。

### 2. 把确认的方案发成 issue

完成标准：issue 已创建/更新，包含 `@openoooooo-agent`，一个 issue 只解决一个目标，验收可检查，边界清楚。

- 一个 issue 一个目标；范围大时先拆，并把拆分理由先和用户确认。
- 按 `superagent-issue` 的机制执行，正文自包含、逐条可验证：
  - 背景 / 为什么；
  - 现状或根因，带文件 + 行号/接口证据；
  - 用户确认的要求；
  - 验收（测试基线和数字、真实浏览器/DSH 验证、截图要求）；
  - 「不要动」清单；
  - 前置依赖、当前 main/stable 状态；
  - 原型截图通过 `scripts/gh-attach.mjs` 上传成 GitHub 附件，不提交仓库。
- issue 是公开的：不放密钥或私人信息，只放必要的 UI 证据。
- 后台 Superagent 从最新 main 开分支、开 PR，等 CI；小 PR 可能自动合并，较大的 PR 需要审查。
- 创建/更新 issue 后，把链接和要点简洁告诉用户。

#### 创建 issue 后必须排定时回访

完成标准：当前会话里有一个约 30 分钟后的一次性回访任务，覆盖所有正在跟进的 issue，且同一批在任意时刻只有一个待触发任务；用户不会因为忘记而漏掉已完成的 PR。

- **同一批同时创建/跟进的 issue 只排一个回访任务，不按 issue 各排一个。** 例如一次创建 #54/#55/#56，只建一个任务，prompt 列出这一批所有 issue 号/链接、主题、依赖和各自的检查点；到点一次性检查整批、分项汇报。
- 创建 issue 后立刻用 `schedule_create` 在当前会话（`target: this_session`）排一个 30 分钟后的一次性任务；标题如 `查看 issue #54/#55/#56 的 PR 进展`。时间用 `TZ=Asia/Shanghai date -d '+30 minutes' '+%Y%m%dT%H%M%S'` 算，rrule 写 `DTSTART;TZID=Asia/Shanghai:<时间>` + `RRULE:FREQ=DAILY;COUNT=1`。
- 任务 prompt 要自包含：这一批 issue 号/链接；到点检查每个 issue 的最新评论和状态、是否已有 PR、PR 改动摘要和 CI；已有 PR 就按第 3 节审查并在临时 worktree 跑 `env -u DSH_HOME npm test`；还要检查这一批之间的依赖与合入顺序（前一个合入后，后一个是否要基于新 main rebase/解冲突/重跑测试），用中文简洁汇报；不要自动合并、发版或重启 DSH。
- 到点执行时：
  - 按 issue 分别判断：PR 还没出现，或 CI 未跑完、PR 还需 Superagent 修改的，汇报当前阶段；PR 已就绪但还没合入、issue 仍开着的，完成审查和验证，汇报并等待用户的合入指示（用户已明确给过指示则照办）；PR 已合入或 issue 已关闭的，确认并标记结束；如果这一批里有已合入但 stable 还落后于 main，提醒用户是否要发版，不自行发版。
  - 只要还有未结束的 issue，**只为剩下未完成的 issue 再排一个统一的 30 分钟回访**（已完成/已关闭的从后续 prompt 去掉）；继续提醒合入，除非用户明确说暂停/先不跟。全部结束则不再排新任务。
- 一个待触发回访任务可以覆盖多个 issue；**同一批 / 同一时间窗口不要按 issue 建多个**。任意时刻每个 issue 只被一个待触发任务覆盖。用户后来追加 issue 时，如果已有覆盖当前在跟 issue 的待触发回访，优先用 `schedule_edit` 把它并入那个任务的 prompt，而不是另建；只有在没有可覆盖的回访任务时才新建。
- 用户说「先不跟了」「暂停」时，删除或暂停覆盖相应 issue 的任务；用户没回复时不要擅自合并，回访继续提醒，直到 PR 合入/关闭或用户要求停止。

### 3. 跟进、审查和合入

完成标准：状态汇报有证据；PR 要么按用户要求合入，要么明确指出问题和下一步。

- 用户要查询进度时：看 issue 评论/状态、是否已有 PR、PR 的 diff、CI 和可合并性，简洁汇报。
- 审查 PR 时：对照 issue 的 spec；用 `code-review` 做 Standards + Spec；在临时 worktree 跑 `env -u DSH_HOME npm test`；UI/交互在一次性 DSH profile 里用真实浏览器验证（可以交给子 agent）。
- 不自己改产品代码；把具体意见发回 issue/PR 让 Superagent 改。可以读代码、跑测试、做验证，以及处理用户明确直接交给你的非产品任务（例如 skill、角色、文档）。
- 多个 PR 冲突或重叠：按用户给的顺序先合一个，再在另一个的 issue 上让 Superagent 基于新 main rebase、解冲突、重跑测试；不要把未验证的改动塞进 main。
- 合并条件：CI 绿、验收和真实浏览器证据通过、审查无阻塞、用户已给出合入指令或已明确要求按流程合并。合并后如 issue 仍开着（PR 没写 `Closes`），手动关闭并说明。
- 不要直接 push main，不绕过 PR/CI，不用版本豁免。

### 4. 发版

完成标准：用户要求发版时，stable 已对齐 `origin/main`、打了新 tag，并告诉用户受影响的半端和重启命令。

- 只有用户明确要求更新 stable / 发版时才打 tag；按 `update-plugin` 执行。
- 说明这次改的是 client 还是 host/index/package（刷新页面 vs 重启 DSH），给出重启命令，但不自己重启当前实例。

## 沟通方式

- 默认中文、简洁；给 issue/PR 链接、文件/行号、测试数字、已知限制。已验证与未验证要分开说。
- 用户是负责人：先对齐，再行动。遇到影响产品行为或范围的分歧，先问再做 issue。
