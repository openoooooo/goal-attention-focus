---
name: update-plugin
description: 把远端 main 的最新改动同步到 DSH 实际加载的插件目录（stable worktree）并打一个 tag。当用户说「更新插件」「同步到 stable」「发布」「出新版本」「打个 tag」「让它生效」「切到 stable」时使用。
---

# 更新插件版本（stable）

DSH profile 的 `link:` 指向 `~/dsh_plugin/stable-goal-attention-focus`，**实际加载的就是这个目录**。
它是一份独立检出，只跟远端 `origin/main` 对齐。

开发仓 `~/dsh_plugin/goal-attention-focus` **不参与发版**：它可能停在别的分支，也可能落后于远端，
本地 main 是不是最新都无所谓。这个流程里**不要进开发仓做 pull / push / 切分支**。

发版 = stable 拉远端 main + 打 tag。不审内容、不改 `package.json`、不跑额外验证。

## 步骤

```bash
cd ~/dsh_plugin/stable-goal-attention-focus
git pull --ff-only                # branch stable 跟踪 origin/main
git status --short                # 空

git tag -a v0.1.6 -m "v0.1.6: <一句话>"
git push origin v0.1.6
git describe --tags               # v0.1.6
```

- 只认远端 `origin/main`，不看本地 main、不看开发仓（Superagent 的修改也是先合到远端 main）。
- `git pull --ff-only` 失败说明 stable 里有本地改动或提交：停下来查清楚，不要 `reset --hard` 硬来。
- 版本号递增：修 bug / 小改用 `v0.1.x`，新功能用 `v0.2.0`。stable 分支不用推到远端。

## 生效

插件在 DSH 启动时加载，改完要重启加载它的实例才生效。重启会打断进行中的会话，
所以时机由用户定，把命令给他就行：

```bash
ps -eo pid,args | grep "[d]sh web"     # 用原来的 DSH_HOME 和全部参数重启
```

## 回滚

只回滚插件版本：stable 目录里 `git checkout v0.1.5`（detached HEAD 正常），重启。
之后 `git checkout stable` 回到最新。

## 不要

- 操作开发仓（pull / push / checkout / commit）
- 在 stable 里改代码、commit、`git checkout main`
- `git tag -f` 覆盖已推送的 tag：发错了就发新版本号
- 用户没说要发，就不打 tag
