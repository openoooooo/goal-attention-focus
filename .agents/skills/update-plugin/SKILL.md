---
name: update-plugin
description: 把 main 的最新改动同步到 DSH 实际加载的插件目录（stable worktree）并打一个 tag。当用户说「更新插件」「同步到 stable」「发布」「出新版本」「打个 tag」「让它生效」「切到 stable」时使用。
---

# 更新插件版本（stable）

两处目录，各管一件事：

| 目录 | 作用 |
|---|---|
| `~/dsh_plugin/goal-attention-focus` | 开发仓。改动合并进 `main`，CI 在 main 上跑 `npm test`。 |
| `~/dsh_plugin/stable-goal-attention-focus` | DSH profile 的 `link:` 指向这里，**实际加载的就是它**。它只是 main 的一份检出。 |

发版就是：让 stable 跟上 main，打个 tag。不审内容、不改 `package.json`、不跑额外验证。

## 步骤

```bash
# 1. 开发仓：改动已经在 main 上（agent 的 PR 也在这里）
cd ~/dsh_plugin/goal-attention-focus
git pull --ff-only
git push

# 2. stable 目录拉最新 main（branch stable 跟踪 origin/main）
cd ~/dsh_plugin/stable-goal-attention-focus
git pull --ff-only
git status --short                 # 空

# 3. 打 tag
git tag -a v0.1.6 -m "v0.1.6: <一句话>"
git push origin v0.1.6
git describe --tags                # v0.1.6
```

版本号递增：修 bug / 小改用 `v0.1.x`，新功能用 `v0.2.0`。stable 分支不用推到远端。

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

- 在 stable 里改代码、commit、`git checkout main`
- `git tag -f` 覆盖已推送的 tag：发错了就发新版本号
- 用户没说要发，就不打 tag
