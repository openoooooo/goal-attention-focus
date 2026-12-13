/**
 * The session bar: every mounted session with the state it is in right now.
 *
 * Groups follow HANDOFF §3.2: **等你** (a receipt, or the session is blocked on
 * the human), **在跑**, **空闲**. A session with an unread receipt is never
 * listed as running (the prototype fixed that bug); its receipt comes first.
 */
const GROUPS = ['waiting', 'running', 'idle'];

export class SessionBar {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service.
   * @param {import('./executors.mjs').ExecutorService} executors - mounts.
   * @param {import('./receipts.mjs').ReceiptService} receipts - receipts.
   */
  constructor(service, executors, receipts) {
    this.service = service;
    this.executors = executors;
    this.receipts = receipts;
  }

  /**
   * Every mount of one graph (default: every graph), grouped and sorted.
   * @param {{graphId?: string}} [filter] - limit to one graph.
   * @returns {Promise<{groups: Record<string, object[]>, counts: Record<string, number>}>} the bar.
   */
  async list(filter = {}) {
    const rows = [];
    for (const [, executor] of this.service.executors.entries()) {
      const task = this.service.tasks.get(executor.taskId);
      if (!task) continue;
      if (filter.graphId && task.graphId !== filter.graphId) continue;
      const receipt = this.receipts.pendingOf(task.id);
      rows.push({
        ...executor,
        taskTitle: task.title,
        taskStatus: task.status,
        graphId: task.graphId,
        receipt: receipt ? { id: receipt.id, at: receipt.at, text: receipt.text } : null,
      });
    }
    // A receipt is a reason to look at the bar even when nothing is mounted on
    // the task (a receipt can be written by the human, by a tool, or after the
    // session was detached). HANDOFF §3.2: "有回执 → 看结果" must always work.
    const covered = new Set(rows.filter((row) => row.receipt).map((row) => row.taskId));
    for (const [, task] of this.service.tasks.entries()) {
      if (filter.graphId && task.graphId !== filter.graphId) continue;
      if (covered.has(task.id)) continue;
      if (task.status === 'done' || task.status === 'dropped') continue;
      const receipt = this.receipts.pendingOf(task.id);
      if (!receipt) continue;
      rows.push({
        id: `receipt:${task.id}`,
        taskId: task.id,
        kind: 'session',
        sessionId: null,
        personId: null,
        label: `回执 · ${task.title}`,
        intent: '',
        state: 'idle',
        note: '',
        orphaned: false,
        lastActiveAt: receipt.at,
        createdAt: receipt.at,
        updatedAt: receipt.at,
        taskTitle: task.title,
        taskStatus: task.status,
        graphId: task.graphId,
        receipt: { id: receipt.id, at: receipt.at, text: receipt.text },
      });
    }
    const groups = { waiting: [], running: [], idle: [] };
    for (const row of rows) {
      const group = row.receipt
        ? 'waiting'
        : row.state === 'waiting' || row.state === 'failed'
          ? 'waiting'
          : row.state === 'running'
            ? 'running'
            : 'idle';
      groups[group].push(row);
    }
    for (const group of GROUPS) {
      groups[group].sort((left, right) => (right.lastActiveAt ?? right.createdAt) - (left.lastActiveAt ?? left.createdAt));
    }
    const counts = Object.fromEntries(GROUPS.map((group) => [group, groups[group].length]));
    return { groups, counts };
  }
}