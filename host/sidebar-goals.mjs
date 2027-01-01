/**
 * 「今日目标」侧栏快照：今日列表（当天 slots 按今日顺序）每个任务的目标
 * 标题、当天「推到」句子、挂在它上面的会话执行者，以及所有任务已挂载的
 * 会话 id（客户端用它把已挂在任何任务上的会话排除出「未关联」）。
 *
 * 它只读主线已持久化的规则（focus / executors），不新增表、不写状态；
 * DSH 会话状态（running / pendingInteraction / completionUnread /
 * completionFailed）由浏览器直接读 DSH 客户端的状态表，不在这里。
 */
export class SidebarGoals {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - graph service.
   * @param {import('./executors.mjs').ExecutorService} executors - mounts.
   * @param {import('./focus.mjs').FocusService} focus - today's list.
   */
  constructor(service, executors, focus) {
    this.service = service;
    this.executors = executors;
    this.focus = focus;
  }

  /**
   * One read of the sidebar snapshot.
   * @returns {Promise<{date: string|null, goals: object[], mountedSessionIds: string[]}>} snapshot.
   */
  async snapshot() {
    // Same projection as GET /today: the carry sweep runs before today's list
    // so a fresh sitting sees yesterday's leftovers once per day.
    await this.focus.scan();
    const rows = await this.focus.list();
    const mounted = new Set();
    for (const [, executor] of this.service.executors.entries()) {
      if (typeof executor?.sessionId === 'string' && executor.sessionId !== '') mounted.add(executor.sessionId);
    }
    const goalRows = rows
      .filter((row) => row?.task && typeof row.task.id === 'string')
      .map((row) => {
        const task = row.task;
        const executors = this.executors.ofTask(task.id)
          .filter((executor) => executor
            && executor.kind === 'session'
            && typeof executor.sessionId === 'string'
            && executor.sessionId !== '');
        return {
          taskId: task.id,
          title: task.title,
          graphId: task.graphId ?? null,
          status: task.status,
          blocked: row.blocked === true,
          intent: typeof row.intent === 'string' ? row.intent : '',
          executors,
        };
      });
    const flat = goalRows.flatMap((row) => row.executors);
    const decorated = flat.length ? await this.executors.decorateExecutors(flat) : [];
    const byId = new Map(decorated.map((executor) => [executor.id, executor]));
    const goals = goalRows.map((row) => ({
      taskId: row.taskId,
      title: row.title,
      graphId: row.graphId,
      status: row.status,
      blocked: row.blocked,
      intent: row.intent,
      executors: row.executors.map((executor) => {
        const live = byId.get(executor.id) ?? executor;
        return {
          id: executor.id,
          kind: executor.kind,
          sessionId: executor.sessionId,
          label: live.label ?? executor.label ?? '',
          displayLabel: live.displayLabel ?? live.label ?? executor.label ?? '',
          labelSource: executor.labelSource ?? null,
          orphaned: executor.orphaned === true,
          state: executor.state ?? 'idle',
        };
      }),
    }));
    return {
      date: this.focus.dayOf() ?? null,
      goals,
      mountedSessionIds: [...mounted].sort(),
    };
  }
}
