---
name: superagent-issue
description: 把讨论好的工作交给后台的 Superagent（GitHub 账号 openoooooo-agent）执行，或查看它的执行状态与产出。当用户说「让 agent 去做」「开个 issue 交给它」「后台跑」「批量交给 AI」「看看 agent 干得怎么样」，或讨论完一个需求准备落地时使用。
---

# 交给 Superagent 执行

这个仓库 `openoooooo/goal-attention-focus` 上有一个**独立的 Superagent 进程**在后台工作。
它不属于当前 DSH 会话，而是一个单独的 DSH profile，跑在端口 3082 上。

## 它是什么

| 项 | 值 |
|---|---|
| 仓库 | `openoooooo/goal-attention-focus` |
| 智能体账号 | `openoooooo-agent`（不是你自己的 `openoooooo`） |
| 触发方式 | issue / PR / 评论里 **@openoooooo-agent** |
| 并发 | **1**，严格串行；一次只跑一个 issue |
| 分支 | 自己从最新 `main` 开 `agent/<ticket>` |
| 合并 | **自己开 PR、等 CI、自己合并进 main**（2026-12 后按用户要求） |
| 轮询间隔 | 60 秒 |
| 面板 | `http://127.0.0.1:3082/?token=<见日志>` |
| 本机路径 | 插件 `/home/zzz/dsh_plugin/dsh-superagent-prototype`；profile `DSH_HOME=/home/zzz/dsh_env/work02` 下的 `profiles/superagent`；状态 `state/superagent-main` |

## 什么时候用它

用户想把一批确定的工作交给后台跑，自己去干别的。典型：晚上丢 15 个 issue，早上看结果。

**不适合**：需求还在讨论中、边界不清、要边看边改的活 —— 那留在当前会话里做。

## 怎么写 issue（三件事必须做对）

1. **正文里必须出现 `@openoooooo-agent`。** 不 @ 它不会接单，只会当作背景信息。
2. **资料必须完整。** 它看不到这个会话、也看不到本地未提交的文件。它在独立 worktree 里工作，
   只能读到 `main` 上的内容（以及 issue 正文）。**讨论产生的文档，要么先提交进仓库再在 issue 里引用
   路径，要么把关键内容直接贴进 issue。**
3. **范围要收敛。** 明确说改哪些、**不改哪些**。范围模糊时它要么过度发挥，要么只观察不动手。
4. **截图不要进仓库。** 让它把 UI 证据上传成 issue/PR 的 GitHub 附件
   （`node scripts/gh-attach.mjs <png...>`），PR 正文/评论用 `user-attachments` URL；
   不要提交 `docs/evidence/`，也不要嵌 `raw.githubusercontent.com` 的图片。

### 模板

```bash
gh issue create --repo openoooooo/goal-attention-focus \
  --title "<一句话说清要什么>" \
  --label enhancement \
  --body '<背景 / 现状 / 为什么>

<具体要求，逐条列出，可验证>

**不要动**：<明确排除的范围>

@openoooooo-agent 请按上面要求执行。'
```

要点：
- 标题用结果描述，不用「请改一下」这种
- 具体到文件、行号、字段名更好
- 写清「不要动什么」比写清「要动什么」更能约束它
- 如果要求它能自己合并，说明「按流程合并」即可
- 证据截图要求上传到 issue/PR 附件，不 commit 到仓库

### 一次交多个

直接连开多个 issue 就行，它会**串行**依次处理。每个 issue 独立回复，互不干扰。
不要在一个 issue 里塞多个不相关的任务 —— 一个 issue 一个 Ticket，范围和验收都更清楚。

## 怎么知道它做完了（不用守着）

它在 issue 下依次留言：

1. `收到：<它理解的任务>` —— 接单，说明它怎么理解需求
2. `This is by an automated agent...` + `[PR #N]` —— 提交了 PR，CI 过后自动合并
3. 合并完成后的收尾消息

**它不主动推送到你的 DSH 会话**（独立进程，互相隔离）。要看结果就查 GitHub。

## 查看状态与产出

```bash
# 所有 issue 的状态
gh issue list --repo openoooooo/goal-attention-focus --state all --json number,title,state,updatedAt \
  --jq '.[] | "#\(.number) [\(.state)] \(.title)"'

# 它开的 PR 和合并情况
gh pr list --repo openoooooo/goal-attention-focus --state all --json number,title,mergedAt,author \
  --jq '.[] | select(.author.login=="openoooooo-agent") | "#\(.number) \(.title) merged=\(.mergedAt)"'

# 只看它写的提交
git pull
git log --oneline --author=openoooooo-agent -15

# 看它具体改了什么
git show <sha>
```

## 审查与回退

它合并进 main 的改动**没有经过人工审批**，所以要靠事后审查：

```bash
git log -p --author=openoooooo-agent -3    # 看最近 3 个它的提交
git revert <sha> && git push               # 不对就整体回退，保留历史
```

也可以直接在 GitHub 上对 merge commit 点 **Revert**。

## 同步它的面板状态

服务如果没起来（机器重启、tmux 被杀），下面这条能看状态：

```bash
cd /home/zzz/dsh_plugin/dsh-superagent-prototype
DSH_HOME=/home/zzz/dsh_env/work02 scripts/dsh-superagent --profile superagent status
```

> 这个 `status` 命令有时会误报 exit=1（读不到自身进程），**以面板能否打开为准**。
> 面板打不开就 `start`；token 每次重启都变，在最新日志里：
> `ls -t .artifacts/*.log | head -1 | xargs grep -o 'token=[^ ]*'`

## 禁忌

- **不要改 Superagent 的配置**（`profiles/superagent`、端口 3082、`stateDir`）。它和当前工作环境是隔开的，改坏了要人工排查。
- **不要撤销 `openoooooo-agent` 的仓库权限**，也不要把它改成只读 —— 它就干不了活了。
- **不要让它在 issue 里合并到非 `main` 分支**，流程是固定的。
- **不要在 issue 正文里放密钥或私人信息** —— issue 是公开仓库的一部分。
- 它合并后**不会知会当前会话**；如果需要提醒用户，自己去看结果再转述。
