/**
 * Five tools for the agent working on a delegated task.
 *
 * Deliberately narrow (HANDOFF §5.4): an agent may read the task, write what it
 * did, and move **its own** mount's state. It cannot close a task, touch
 * dependencies, change today's order, or write `done` — those refusals are
 * structural, there is no code path for them here.
 *
 * The definition objects are built by hand in the plain shape the tool
 * registry accepts, so the plugin keeps using the running installation's
 * `dsh-tools` registry without importing the package.
 */

/** Where the tools belong: only sessions mounted on a task. */
async function resolveMount(executors, sessionId) {
  if (!sessionId) return undefined;
  for (const [, executor] of executors.executors.entries()) {
    if (executor.sessionId === sessionId) return executor;
  }
  return undefined;
}

/**
 * Build the five tool definitions.
 * @param {object} services - { graph, focus, executors, receipts }
 * @returns {object[]} registry-ready definitions.
 */
export function buildAgentTools({ graph, focus, executors, receipts }) {
  /** Text result helper. */
  const text = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];

  return [
    {
      name: 'task_context_get',
      description: '读当前会话挂着的任务：标题、路径、目标、验收、上游、今日位置。',
      parameters: {},
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(_args, exec) {
        const mount = await resolveMount(executors, exec?.sessionId);
        if (!mount) return { error: '这个会话没有挂任务' };
        const { task, path, upstream } = contextOf(graph, mount.taskId);
        const today = await focus.list();
        return {
          task: { id: task.id, title: task.title, status: task.status, body: task.body, acceptance: task.acceptance },
          path,
          upstream,
          executors: executors.ofTask(task.id).map((row) => ({ id: row.id, state: row.state, sessionId: row.sessionId })),
          inToday: today.some((row) => row.taskId === task.id),
        };
      },
    },
    {
      name: 'task_report',
      description: '写回执：结论 / 证据 / 待决策 / 下一步。写入后任务进入「待判断」，由人接受或打回。',
      parameters: {
        text: { type: 'string', required: true, description: '四段式回执正文' },
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        const mount = await resolveMount(executors, exec?.sessionId);
        if (!mount) return { error: '这个会话没有挂任务' };
        const event = await receipts.record(mount.taskId, {
          text: String(args?.text ?? ''),
          refId: mount.id,
          actor: 'session',
        });
        await receipts.setExecutorState(mount.taskId, mount.id, 'idle');
        return { ok: true, receipt: event.id, note: '已写回执，等人在「主线」里判断' };
      },
    },
    {
      name: 'task_note',
      description: '追加一句进展（进时间线，算一个推动日）。',
      parameters: {
        text: { type: 'string', required: true, description: '一句话进展' },
        minutes: { type: 'number', description: '花了多少分钟（可空）' },
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        const mount = await resolveMount(executors, exec?.sessionId);
        if (!mount) return { error: '这个会话没有挂任务' };
        const note = String(args?.text ?? '').trim();
        if (!note) return { error: '记一笔必须有文字' };
        const event = await graph.appendEvent(mount.taskId, 'log', {
          actor: 'session',
          text: note,
          payload: Number.isFinite(args?.minutes) ? { minutes: args.minutes, logKind: 'other' } : { logKind: 'other' },
        });
        return { ok: true, event: event.id };
      },
    },
    {
      name: 'task_state_set',
      description: '记录自己这条挂载的声明状态：running（进行中）/ waiting（等上游或等人）/ failed（失败）。这只是执行者的声明，不决定会话主状态（会话主状态由 DSH 的待确认 / 进行中 / 未读 / 空闲状态驱动）。',
      parameters: {
        state: { type: 'string', required: true, description: 'running / waiting / failed（仅声明，不决定会话主状态）' },
        note: { type: 'string', description: '为什么（可空）' },
      },
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        const mount = await resolveMount(executors, exec?.sessionId);
        if (!mount) return { error: '这个会话没有挂任务' };
        const state = String(args?.state ?? '');
        if (!['running', 'waiting', 'failed'].includes(state)) return { error: 'state 只能是 running / waiting / failed' };
        const next = await executors.update(mount.id, { state, note: String(args?.note ?? '') });
        return { ok: true, state: next.state };
      },
    },
    {
      name: 'focus_today_get',
      description: '读今天的顺序（1 在最前；order 越大越靠前）与这件事今天推到哪一步。',
      parameters: {},
      output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
      async execute() {
        const rows = await focus.list();
        return rows.map((row) => ({
          order: row.order,
          title: row.task?.title ?? row.taskId,
          intent: row.intent,
          pushed: row.pushed,
          blocked: row.blocked,
        }));
      },
    },
  ];
}

/** Task plus its path and finished upstream, for `task_context_get`. */
function contextOf(graph, taskId) {
  const task = graph.publicTask(graph.requireTask(taskId));
  return {
    task,
    path: graph.ancestorsOf(taskId).map((item) => item.title),
    upstream: graph.upstreamOf(taskId)
      .map((id) => graph.tasks.get(id))
      .filter((item) => item && item.status === 'done')
      .map((item) => ({ title: item.title, conclusion: item.conclusion })),
  };
}
