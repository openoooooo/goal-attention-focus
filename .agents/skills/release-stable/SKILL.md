---
name: release-stable
description: 把 goal-attention-focus 仓库的改动发布成新版本，更新到本机 DSH profile 实际加载的插件（stable worktree）。当用户说「发布」「出新版本」「更新插件」「切到 stable」「让它生效」「打个 tag」，或开发完成准备让改动真正跑起来时使用。
---

# 发布到 stable（更新实际使用的插件）

本机有三份同一个仓库，装在不同位置，职责互不重叠。**搞混这三处是这个流程唯一的事故来源**，
先认清再动手。

## 三份代码，各是什么

| 路径 | 是什么 | 谁用 | 能不能随便改 |
|---|---|---|---|
| `~/dsh_plugin/goal-attention-focus` | **主仓库**（唯一有 `.git` 全量历史的那个之外的 worktree 根） | 人和 AI 一起开发 | ✅ 正常开发 |
| `~/dsh_plugin/stable-goal-attention-focus` | **worktree**，内容固定在某个 tag | **DSH profile 实际加载它** | ❌ 只读使用，只切版本 |
| `~/dsh_agent_workspaces/goal-attention-focus` | Superagent 的专用克隆 | agent 干活 | ❌ 人不要碰 |

profile 里是这么写的（`DSH_HOME/profiles/<name>/package.json`）：

```json
"@local/goal-attention-focus": "link:/home/zzz/dsh_plugin/stable-goal-attention-focus"
```

`link:` 只能指向**目录**，指不了 tag。所以 stable 是一个 **`git worktree`**：
同一个仓库的另一个检出，`HEAD` 停在某个 tag 上。DSH 读它的时候完全不知道 git 的存在，
只看目录里的 `package.json` 和 `index.mjs`。

**哪些 profile 加载了它**（当前 3 个）：

```bash
grep -l "stable-goal-attention-focus" \
  /home/zzz/dsh_env/work02/profiles/*/package.json \
  /home/zzz/dsh_env-gg/profiles/*/package.json 2>/dev/null | grep -v '\.bak'
```

## 发布流程

以下命令都在**主仓库**里执行，除非写明切目录。

### 1. 先确认改的是对的、测试是过的

```bash
cd ~/dsh_plugin/goal-attention-focus
git status                     # 应干净，或确认改动都是想要的
npm test                       # 56+ 个测试，纯逻辑，必须全过
```

`npm test` 不依赖 DSH，CI 也是跑它。**没过就不要发。**

### 2. 提交并推送到 main

```bash
git add -A
git commit -m "<type>: <一句话>"
git push
```

多人/多 agent 并发时先 `git pull --rebase` 再推。

> agent 也会往 main 合并 PR。发布前 `git pull` 一下，把它的东西一起带上，
> 否则你发的 tag 不含 agent 已经完成的改动。

### 3. 打 tag 并推送

版本号用语义化，`v0.1.0` 之后是 `v0.1.1`（修 bug / 小改），新功能走 `v0.2.0`。

```bash
git tag -a v0.1.1 -m "v0.1.1: <这一版改了什么>"
git push origin v0.1.1
```

`package.json` 里的 `version` 建议同步改掉，和 tag 对齐（不是强制，但对齐了好排查）。

### 4. 让 stable worktree 切到新 tag

**这一步才是"插件真正更新"**，前面几步只是把代码推进了仓库。

```bash
cd ~/dsh_plugin/stable-goal-attention-focus
git fetch --tags
git checkout v0.1.1
git describe --tags          # 必须输出 v0.1.1
git status --short           # 必须为空；有改动说明有人在 stable 里改过东西
```

出现 `detached HEAD` 是**正常的**，worktree 停 tag 就长这样，不要去建分支。

### 5. 重启 DSH 让它生效

profile 的模块加载发生在启动时，**改文件不会热更新插件本体**。重启加载了它的 profile：

```bash
# 你正在用的（8030）
DSH_HOME=/home/zzz/dsh_env/work02 dsh web --host 127.0.0.1 --port 8030 --no-open --trusted-host <原来的参数>
```

重启会中断进行中的会话，**挑时间做，不要替用户擅自重启**。
如果只是想让用户自己去重启，就告诉他"重启后生效"。

### 6. 验证

```bash
# 侧栏应出现「主线」入口；或者直接打 API：
# 打开 http://127.0.0.1:8030/?token=<日志里的 token> 拿 cookie，然后：
curl -sS -b <cookie> "http://127.0.0.1:8030/goal-graph/api/graphs"
# 期望 {"ok":true,"data":[...]}
```

要更彻底的验证（不想动正在跑的实例），起一个一次性 profile 加载 stable，
测完停掉并删目录：

```bash
TESTHOME=/home/zzz/dsh_env/relcheck && rm -rf "$TESTHOME" && mkdir -p "$TESTHOME/profiles/relcheck"
printf '{\n "name":"p","private":true,\n "dependencies":{"@local/goal-attention-focus":"link:/home/zzz/dsh_plugin/stable-goal-attention-focus"},\n "dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","@local/goal-attention-focus"]}}\n}\n' > "$TESTHOME/profiles/relcheck/package.json"
printf '[]\n' > "$TESTHOME/profiles/relcheck/cordis.patch.yml"
cd ~/dsh_plugin/goal-attention-focus && DSH_HOME="$TESTHOME" dsh plugin --profile relcheck install
DSH_HOME="$TESTHOME" dsh --profile relcheck --no-open --port 8052   # 另开
# 验证后：停进程、rm -rf "$TESTHOME"
```

## 回滚

**只回滚插件版本**（最常见，秒级）：

```bash
cd ~/dsh_plugin/stable-goal-attention-focus
git checkout v0.1.0
```

然后重启 DSH。**主仓库、main、agent 的工作都不受影响。**

**回滚代码本身**（这次改动确实是错的）：

```bash
cd ~/dsh_plugin/goal-attention-focus
git revert <sha>     # 保留历史，比 reset 安全
git push
git tag -a v0.1.2 -m "v0.1.2: 回滚 ..." && git push origin v0.1.2
# 再把 stable 切到 v0.1.2
```

## 常见错误

| 现象 | 原因 | 处理 |
|---|---|---|
| stable 里 `git status` 不干净 | 有人在 stable 里直接改文件了 | **不要直接 commit**。先 `git checkout -- .` 丢弃，改动放回主仓库 |
| `fatal: not a git repository` 指向旧路径 | 主仓库目录改过名，worktree 的 `.git` 文件里还是旧路径 | 把 `stable-.../.git` 内容改成 `gitdir: /新路径/.git/worktrees/stable-goal-attention-focus` |
| profile 说找不到 `@local/goal-attention-focus` | 软链或 `package.json` 里的 link 路径不对 | 检查 `<profile>/node_modules/@local/goal-attention-focus` 指向 stable，且 `package.json` 里 `link:` 路径一致 |
| 重启了但没变化 | 改的不是 stable，或没重启 | `git describe` 确认 stable 在正确的 tag |
| 切了 tag 但 DSH 加载的还是旧代码 | 没重启，或重启的是别的 profile | 确认端口、确认 `DSH_HOME` |

## 边界

- **不要在 stable 目录里开发、提交、切分支。** 它只有一个用途：给 profile 提供某个固定版本。
- **不要删 stable 这个 worktree**，除非同时改掉所有 profile 的 link。
- **不要 `git tag -f` 覆盖已推送的 tag**，会让别人/别处拿到的版本对不上。发错了就发新版本号。
- **tag 推送后**，agent 的目录执行 `git fetch --tags` 才能看到。
- 发布是用户的决定。**测试没过、或用户没说要发，就不要打 tag、不要切 stable。**
