/**
 * 「今日任务」侧栏快照：今日列表（当天 slots 按今日顺序）的每个任务标题与
 * 挂在它上面的会话执行者。
 *
 * 只返回插件自有数据（focus / executors），不新增表、不写会话状态；不读取
 * DSH 会话列表、标题或状态，也不做 decorateExecutors / liveSessions。会话
 * 标题与四态（待确认 / 进行中 / 未读 / 空闲，失败是未读的红色变体）全部
 * 由浏览器从 DSH 客户端会话目录 + `uiSession:sessionStatus` 读取
 * （issue #46 / #48）。
 *
 * 每日结转：和 `GET /today` 一样，当天首次读取时会调用 `focus.scan()` 做
 * carry 扫描（写插件自己的 slots / lastSeen），保留这个行为；它只碰插件
 * 自己的数据，不读取 DSH 会话数据。
 */
export class SidebarToday {
  /**
   * @param {import('./executors.mjs').ExecutorService} executors - mounts.
   * @param {import('./focus.mjs').FocusService} focus - today's list.
   */
  constructor(executors, focus) {
    this.executors = executors;
    this.focus = focus;
  }

  /**
   * One read of today's sidebar snapshot.
   * @returns {Promise<{date: string|null, tasks: object[]}>} snapshot.
   */
  async snapshot() {
    // One-way DSH native archive propagation is checked on this executor read
    // (issue #56): no timer, and it only updates plugin-owned mount rows.
    await this.executors.syncWorkspaceArchives?.();
    // Same projection as GET /today: the carry sweep runs before today's list
    // so a fresh sitting sees yesterday's leftovers once per day.
    await this.focus.scan();
    const rows = await this.focus.list();
    const tasks = [];
    for (const row of rows) {
      const task = row?.task;
      if (!task || typeof task.id !== 'string' || task.id === '') continue;
      const executors = [];
      for (const executor of this.executors.ofTask(task.id)) {
        // Only session executors with a session id are associated sessions:
        // humans are names on the task, never sidebar sessions.
        if (!executor || executor.kind !== 'session') continue;
        if (typeof executor.sessionId !== 'string' || executor.sessionId === '') continue;
        const archived = executor.archived === true || typeof executor.archivedAt === 'number';
        executors.push({
          id: executor.id,
          kind: 'session',
          sessionId: executor.sessionId,
          label: typeof executor.label === 'string' ? executor.label : '',
          labelSource: executor.labelSource ?? null,
          archived,
          archivedAt: archived && typeof executor.archivedAt === 'number' ? executor.archivedAt : null,
        });
      }
      tasks.push({
        taskId: task.id,
        title: typeof task.title === 'string' ? task.title : '',
        // Task status drives the terminal badge priority on the card (issue #56).
        status: typeof task.status === 'string' ? task.status : 'todo',
        executors,
      });
    }
    return {
      date: typeof this.focus.dayOf === 'function' ? this.focus.dayOf() : null,
      tasks,
    };
  }
}
