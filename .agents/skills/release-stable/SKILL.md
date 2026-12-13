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

profile 里是这么写的（`<某个 DSH_HOME>/profiles/<name>/package.json`）。
下面的路径要用你查到的真实 DSH_HOME 替换，**本文件里不写死任何 DSH_HOME**：

```json
"@local/goal-attention-focus": "link:/home/zzz/dsh_plugin/stable-goal-attention-focus"
```

工作目录、正在跑的 profile、别的 DSH_HOME —— 这三者是**独立**的。
“当前 profile”只由运行时决定：先按上面的方法枚举运行中的进程，
不要因为环境里有个 `DSH_HOME` 就默认它是用户在用的那个。

`link:` 只能指向**目录**，指不了 tag。所以 stable 是一个 **`git worktree`**：
同一个仓库的另一个检出，`HEAD` 停在某个 tag 上。DSH 读它的时候完全不知道 git 的存在，
只看目录里的 `package.json` 和 `index.mjs`。

**哪些 profile 加载了它**：没有固定答案，也不要猜一个 `DSH_HOME` 去查。
本机同时存在多个 `DSH_HOME`（各自一套 profile），哪个装了、哪个在跑，随时会变。
先枚举出来：

```bash
# 1. 从正在跑的 dsh 进程看它在哪个 DSH_HOME、什么端口
ps -eo pid,args | grep "dsh web" | grep -v grep
for pid in $(pgrep -f "dsh web"); do
  printf '%s ' "$pid"; tr '\0' '\n' < /proc/$pid/environ | grep '^DSH_HOME=' || echo "(unset)"
done

# 2. 在这些 DSH_HOME 里找谁 link 了 stable
grep -l "stable-goal-attention-focus" \
  /path/to/any/DSH_HOME/profiles/*/package.json 2>/dev/null | grep -v '\.bak'
```

工作目录和任一进程的 `DSH_HOME` 都可以不一样；**“当前 profile”永远是运行时事实，不是路径常量。**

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

profile 的模块加载发生在启动时，**改文件不会热更新插件本体**。要重启哪一份，
取决于**用户此刻在用哪个实例**——从运行中的进程现场读，不要套用任何固定路径或端口：

```bash
# 找出每个 dsh web 进程的 DSH_HOME、端口、原有启动参数
ps -eo pid,args | grep "dsh web" | grep -v grep
```

重启命令要**原样复刻**该进程的 `DSH_HOME` 和全部参数（`--host` / `--port` /
`--trusted-host` / `--public-url` …）；漏了哪个参数，重启出来的就不是同一个实例。

重启会中断进行中的会话，**挑时间做，不要替用户擅自重启**。
如果只是想让用户自己去重启，就告诉他"重启后生效"，并把上面查到的确切命令给他。

### 6. 验证

```bash
# 侧栏应出现「主线」入口；或者直接打 API（端口用第 5 步查到的那个）：
# 打开 http://127.0.0.1:<port>/?token=<日志里的 token> 拿 cookie，然后：
curl -sS -b <cookie> "http://127.0.0.1:<port>/goal-graph/api/graphs"
# 期望 {"ok":true,"data":[...]}
```

要更彻底的验证（不想动正在跑的实例），起一个一次性 profile 加载 stable，
测完停掉并删目录：

```bash
TESTHOME=$(mktemp -d) && mkdir -p "$TESTHOME/profiles/relcheck"   # 一次性，别写死路径
printf '{\n "name":"p","private":true,\n "dependencies":{"@local/goal-attention-focus":"link:/home/zzz/dsh_plugin/stable-goal-attention-focus","@deepseek-ai/dsh-storage-domain":"<和主 profile 同版本>"},\n "dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","@local/goal-attention-focus"]}}\n}\n' > "$TESTHOME/profiles/relcheck/package.json"
printf '[]\n' > "$TESTHOME/profiles/relcheck/cordis.patch.yml"
cd ~/dsh_plugin/goal-attention-focus && DSH_HOME="$TESTHOME" dsh plugin --profile relcheck install
DSH_HOME="$TESTHOME" dsh --profile relcheck --no-open --port <挑一个没人用的>   # 另开
# 验证后：停进程、rm -rf "$TESTHOME"
```

> `@deepseek-ai/dsh-storage-domain` 不能省：`host/deps.mjs` 要从 Harness 安装目录
> 解析它，而 profile 默认 `autoInstallPeers: false`，不显式装就会报
> `cannot resolve @deepseek-ai/dsh-storage-domain`。版本和 DSH 本体对齐。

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
| 插件加载时报 `dsh-goal-graph: cannot resolve @deepseek-ai/dsh-storage-domain` | profile 是 `autoInstallPeers: false`，Harness 包没装进 profile 的 `node_modules` | 在**该 profile** 里 `dsh plugin --profile <name> install @deepseek-ai/dsh-storage-domain@<和 DSH 同版本>`，然后重启 |
| 以为装到了“当前 profile”，其实装到了另一个 | 照文档里的固定 `DSH_HOME` 操作，和用户实际在用的实例不是同一个 | 以 `ps` + `/proc/<pid>/environ` 查到的为准；装完确认目标 profile 的 `node_modules/@local/...` 指向 stable |

## 边界

- **不要在 stable 目录里开发、提交、切分支。** 它只有一个用途：给 profile 提供某个固定版本。
- **不要删 stable 这个 worktree**，除非同时改掉所有 profile 的 link。
- **不要 `git tag -f` 覆盖已推送的 tag**，会让别人/别处拿到的版本对不上。发错了就发新版本号。
- **tag 推送后**，agent 的目录执行 `git fetch --tags` 才能看到。
- 发布是用户的决定。**测试没过、或用户没说要发，就不要打 tag、不要切 stable。**
