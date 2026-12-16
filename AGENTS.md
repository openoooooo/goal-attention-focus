# AGENTS.md

## 测试：另起一个独立的测试 profile

要测这个插件，**不要在当前正在用的那个 DSH 里测**。`client.js` 跑在浏览器里，一个渲染错误
就能把当前页面卡死；而且重启当前 profile 会打断正在进行的对话和任务。两种情况都得等人来处理。

正确做法：**起一个新的、一次性的 profile 来测，测完直接停掉。** 它有自己的 profile 目录、
端口和进程，启停都方便，不需要人介入。比如：

```bash
DSH_HOME=/home/zzz/dsh_env-gg dsh --profile goalgraph-test --no-open --port 8040
```

- 新 profile 用 `scripts/_gg-clone-profile.sh` 生成：把某个 profile 的配置复制到一个临时
  `DSH_HOME` 里，只把 `@local/goal-attention-focus` 用 `link:` 指回本项目，这样测的就是正在改的代码
  （`GG_TEST_HOME=/tmp/ggtest GG_SRC_HOME=$DSH_HOME GG_SRC_NAME=web bash scripts/_gg-clone-profile.sh`）。
  复现**首次运行**（还没有图）的问题时，复制品的 `dsh.profile.bundles` 只留
  `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@local/goal-attention-focus`：
  实测带上别的客户端插件（例如 `dsh-context`）主线的浏览器半不会加载，见 issue #7。
- 端口换个没人用的；浏览器脚本走 `scripts/_pw.mjs`，用 `GG_PORT` / `GG_LOG` 指到新实例。
- 首次运行建图 / 会话列表很慢时的页面行为，用真实浏览器回归：
  `GG_PORT=<端口> GG_LOG=<启动日志> node scripts/_gg-oom-browser.mjs`。它要一个**还没有图**的一次性
  profile；用 `GG_ONLY=list|create` 只跑其中一段。修 issue #8 之前两段都红。
- 会话选择器在 200+ 会话下的回归：`GG_PORT=<端口> GG_LOG=<启动日志> node scripts/_gg-picker-browser.mjs`。
  它 mock `/sessions`（200 条无标题元数据）和 `/sessions/titles`，断言 2 秒内出现行、工作区计数不再是
  0、按会话 id / 工作区 / 补全后的标题都能搜到、重复打开 < 500ms 且不重读、标题读取失败后落到
  「（无标题会话）」而不是一直「标题读取中…」。
- 测完 `kill` 掉那个进程、删掉 profile 目录，下次从干净状态开始。
- 纯逻辑测试（`npm test`）和 DSH 无关，随时能跑。

不要 `kill` 当前实例，也不要改它的 `DSH_HOME`（你的环境里通常就有 `DSH_HOME`，启动新实例时
要显式指定，别让它继承）。

## 跑 `npm test` 前先去掉 `DSH_HOME`

DSH 会话里的 shell 工具会注入 `DSH_HOME=<当前实例的 DSH_HOME>`。`test/execution-model.test.mjs`
曾经（issue #30/#31 之前）在继承这个变量时调用 `reset-focus-store.mjs` 的 `main([])`，会**悄悄删掉
`$DSH_HOME/storages/maingraph_{core,run,focus,days}.json`** 而测试仍然全绿——2026-12-16 的正式数据
就是这样丢的。

所以在本项目跑纯逻辑测试时一律用：

```bash
env -u DSH_HOME npm test
```

或者确保 `DSH_HOME` 指向一个临时目录。修复（#31）合入后这条仍保留：测试永远不该碰真实 profile 的存储。

## 证据截图：上传到 issue/PR 附件，不要提交到仓库

UI 改动的 before/after 截图是**评审证据**，不是代码：不要放 `docs/evidence/`，也不要在分支里
commit。截图一旦进了 git，历史里就清不掉，仓库也会越来越大。

- 用 `node scripts/gh-attach.mjs <png...> --repo <owner/name> [--json]` 上传成 GitHub 附件，
  得到 `https://github.com/user-attachments/assets/...`；
- 把 URL 写进 issue 或 PR 的评论/正文（附件要在被引用之后才会公开可访问）；
- 临时截图放 `/tmp`，任务结束清掉；PR 合入后不要「补提交」进仓库；
- 浏览器脚本默认把截图写到 `/tmp/gg-shots/...`，不要改回仓库目录。

历史提交里已有的截图不会被这条规则清除；要彻底清历史需要单独做 rewrite，先与人确认。
