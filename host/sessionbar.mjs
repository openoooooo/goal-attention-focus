/**
 * The session bar's plugin-owned data: every mounted session row plus the
 * receipt-only rows for tasks with no mount.
 *
 * Live four-state data is a DSH client fact: the browser derives each
 * session's primary state (待确认 / 进行中 / 未读 / 空闲, with failed as the red
 * variant of 未读) from the subscribed client session catalog +
 * `uiSession:sessionStatus` table, so the Host never reads the session list,
 * titles or status. The stored executor `state` (including declared
 * waiting/failed) and an unjudged receipt stay plugin data on the row and never
 * decide a grouping here.
 *
 * Receipt rows for tasks without a mount stay reachable: they are returned in
 * `receipts`, outside any primary-state group, and the browser renders them in
 * the bar's separate 回执 area (HANDOFF §3.2).
 */
export class SessionBar {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service.
   * @param {import('./executors.mjs').ExecutorService} _executors - kept for the
   *   composition signature; live session reads no longer happen here.
   * @param {import('./receipts.mjs').ReceiptService} receipts - receipts.
   */
  constructor(service, executors, receipts) {
    this.service = service;
    this.executors = executors;
    this.receipts = receipts;
  }

  /**
   * Every mount of one graph (default: every graph), plus receipt-only rows.
   *
   * This is plugin-owned data only (executors, tasks, pending receipts). It
   * never awaits the Host session list, title reads or session status: the
   * browser merges its live DSH client catalog and status table over the same
   * rows without a per-poll Host read (issue #43 / #48).
   * @param {{graphId?: string}} [filter] - limit to one graph.
   * @returns {Promise<{rows: object[], receipts: object[]}>} the bar.
   */
  async list(filter = {}) {
    // Executor reads also catch up one-way DSH native archive propagation
    // (issue #56); still plugin data only, never the session list or a timer.
    await this.executors?.syncWorkspaceArchives?.();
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
      const archived = executor.archived === true || typeof executor.archivedAt === 'number';
      rows.push({
        ...executor,
        // The stored label is the fallback; the browser derives the current
        // display name from the subscribed DSH client session catalog, and a
        // bounded `/sessions/titles` read fills any title the catalog lacks.
        label,
        displayLabel: label,
        // Archived mounts stay on the bar with their real DSH state; only the
        // task-level badge aggregation excludes them (issue #56).
        archived,
        archivedAt: archived && typeof executor.archivedAt === 'number' ? executor.archivedAt : null,
        taskTitle: task.title,
        taskStatus: task.status,
        graphId: task.graphId,
        receipt: receipt ? { id: receipt.id, at: receipt.at, text: receipt.text } : null,
        // Live existence/running is derived on the client from the DSH client
        // catalog; null means "unknown here, use live state".
        liveRunning: null,
        liveExists: null,
      });
    }
    // A receipt is a reason to look at the bar even when nothing is mounted on
    // the task (a receipt can be written by the human, by a tool, or after the
    // session was detached). It stays out of the four primary-state groups:
    // HANDOFF §3.2: "有回执 → 看结果" must always work.
    const covered = new Set(rows.filter((row) => row.receipt).map((row) => row.taskId));
    const receipts = [];
    for (const [, task] of this.service.tasks.entries()) {
      if (filter.graphId && task.graphId !== filter.graphId) continue;
      if (covered.has(task.id)) continue;
      if (task.status === 'done' || task.status === 'dropped') continue;
      const receipt = this.receipts.pendingOf(task.id);
      if (!receipt) continue;
      receipts.push({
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
        archived: false,
        archivedAt: null,
        taskTitle: task.title,
        taskStatus: task.status,
        graphId: task.graphId,
        receipt: { id: receipt.id, at: receipt.at, text: receipt.text },
      });
    }
    const byActivity = (left, right) => (
      (right.lastActiveAt ?? right.createdAt ?? 0) - (left.lastActiveAt ?? left.createdAt ?? 0)
    );
    rows.sort(byActivity);
    receipts.sort(byActivity);
    return { rows, receipts };
  }
}
