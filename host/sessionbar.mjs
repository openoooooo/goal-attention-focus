/**
 * The session bar's plugin-owned rows: every mounted session with the state the
 * plugin itself stores, grouped for the client.
 *
 * Live running / unread / failed state is a DSH client fact now: the browser
 * reads it from the subscribed client session catalog and the
 * `uiSession:sessionStatus` table, so this endpoint never calls the Host session
 * list or title reader on each poll (issue #43). The groups here are the
 * stored-state fallback the client starts from (and keeps when the client-side
 * catalog is unavailable): a receipt wins, then a declared `waiting`/`failed`,
 * then a stored `running`, then idle.
 *
 * Receipt rows for tasks without a mount stay here too: a receipt is
 * plugin-owned data and must remain reachable from the bar (HANDOFF §3.2).
 */
const GROUPS = ['waiting', 'running', 'idle'];

/**
 * The fallback group one row belongs to when no live client state is known:
 * a receipt wins, then a declared `waiting`/`failed`, then a stored `running`,
 * then idle. The browser applies live running and unread on top of this
 * (issue #43).
 * @param {object} row - one bar row (executor or receipt-only).
 * @returns {'waiting'|'running'|'idle'} the group.
 */
function groupOf(row) {
  if (row.receipt) return 'waiting';
  if (row.state === 'waiting' || row.state === 'failed') return 'waiting';
  if (row.liveRunning === true) return 'running';
  if (row.liveRunning === null && row.state === 'running') return 'running';
  return 'idle';
}

export class SessionBar {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service.
   * @param {import('./executors.mjs').ExecutorService} _executors - kept for the
   *   composition signature; live session reads no longer happen here.
   * @param {import('./receipts.mjs').ReceiptService} receipts - receipts.
   */
  constructor(service, _executors, receipts) {
    this.service = service;
    this.receipts = receipts;
  }

  /**
   * Every mount of one graph (default: every graph), grouped and sorted.
   *
   * This is plugin-owned data only (executors, tasks, pending receipts). It
   * never awaits the Host session list or title reads: the browser merges its
   * live DSH client catalog and status table over the same rows without a
   * per-poll Host read (issue #43).
   * @param {{graphId?: string}} [filter] - limit to one graph.
   * @returns {Promise<{groups: Record<string, object[]>, counts: Record<string, number>}>} the bar.
   */
  async list(filter = {}) {
    const rows = [];
    for (const [, executor] of this.service.executors.entries()) {
      // A human is an executor of the task, not a conversation: the bar lists
      // only sessions (the receipt rows below stay reachable for either kind).
      if (executor.kind === 'human') continue;
      const task = this.service.tasks.get(executor.taskId);
      if (!task) continue;
      if (filter.graphId && task.graphId !== filter.graphId) continue;
      const receipt = this.receipts.pendingOf(task.id);
      const label = executor.label;
      rows.push({
        ...executor,
        // The stored label is the fallback; the browser derives the current
        // display name from the subscribed DSH client session catalog, and a
        // bounded `/sessions/titles` read fills any title the catalog lacks.
        label,
        displayLabel: label,
        taskTitle: task.title,
        taskStatus: task.status,
        graphId: task.graphId,
        receipt: receipt ? { id: receipt.id, at: receipt.at, text: receipt.text } : null,
        // Live existence/running is derived on the client from the DSH client
        // catalog; null means "unknown here, use live state or stored fallback".
        liveRunning: null,
        liveExists: null,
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
        liveRunning: null,
        liveExists: null,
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
      groups[groupOf(row)].push(row);
    }
    for (const group of GROUPS) {
      groups[group].sort((left, right) => (right.lastActiveAt ?? right.createdAt) - (left.lastActiveAt ?? left.createdAt));
    }
    const counts = Object.fromEntries(GROUPS.map((group) => [group, groups[group].length]));
    return { groups, counts };
  }
}
