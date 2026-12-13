# 任务工具（给 agent 用，默认不注册）

`task_context_get` / `task_report` / `task_note` / `task_state_set` / `focus_today_get`
这五个工具从 2026-12-12 起**不再注册到普通会话**：对话里看不到「主线」的任务看板内容。
代码保留在 `host/tools.mjs`，注册入口只有一处：

```js
import { registerTaskTools } from 'dsh-goal-graph/host/tool-registrar.mjs'
```

## 两种打开方式

### 1. 整机打开（所有装了工具的会话都能看到）

在 profile 的 `cordis.patch.yml` 里给插件行加配置：

```yaml
- id: goal-graph
  name: '@local/dsh-goal-graph'
  config:
    agentTools:
      enabled: true
```

默认（不写或 `enabled: false`）就是关闭。

### 2.（推荐）只绑给一个 agent

插件把内部服务发布成了 `ctx.set('goalGraph', services)`，所以在 agent preset（或任何
能拿到同一个 cordis 上下文的插件）里这样绑：

```js
import { registerTaskTools } from 'dsh-goal-graph/host/tool-registrar.mjs'

export function apply(ctx) {
  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.effect(() => {
      const services = ctx.get('goalGraph')          // { service, executors, focus, receipts, … }
      if (!services) return () => {}                 // 插件没加载时不做任何事
      const disposers = registerTaskTools(toolCtx.tools, services)
      return () => {
        for (const release of disposers.splice(0).reverse()) release()
      }
    }, 'goalgraph: task tools for this agent')
  })
}
```

服务对象的形状：

```js
{ service, executors, focus, receipts, bar, delegate, park, days }
```

`registerTaskTools(registry, services)` 是唯一入口：注册五个工具、返回五个释放函数；
重复调用会因工具名冲突抛错（注册器会把它当失败报出来，而不是悄悄少几个工具）。

## 边界（写死在工具里，无法绕过）

- 工具只作用于**当前会话挂着的任务**；没挂任务的会话调用一律返回「这个会话没有挂任务」。
- `task_report` 只写回执（任务进「待判断」），**不会**把任务改成 `done`。
- 没有任何工具能关任务、改依赖、改今日顺序。