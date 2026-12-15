/**
 * The session bar: every mounted session with the state it is in right now.
 *
 * Groups follow HANDOFF §3.2: **等你** (a receipt, or the session is blocked on
 * the human), **在跑**, **空闲**. A session with an unread receipt is never
 * listed as running (the prototype fixed that bug); its receipt comes first.
 *
 * "Right now" comes from the Host session list, read once per request and never
 * stored: a mount records what the human/session declared, while `running` is a
 * live fact that changes without our participation. The live read is a hint
 * (REQUIREMENT-v4 §7): it never overrides a receipt, `waiting` or `failed`.
 */
const GROUPS = ['waiting', 'running', 'idle'];

/**
 * The group one row belongs to, by the contract in HANDOFF §3.2 / issue #10:
 * a receipt wins, then a declared `waiting`/`failed`, then live running, then
 * idle. When the live list could not be read, a stored `running` keeps its old
 * meaning so the bar never goes blank or lies about a session it cannot see.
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
      // A human is an executor of the task, not a conversation: the bar lists
      // only sessions (the receipt rows below stay reachable for either kind).
      if (executor.kind === 'human') continue;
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
    // Read the Host session list only when a mount is a session. A human mount
    // or an empty bar has no live row to ask about (and a graph with nothing
    // mounted must not pay for a session-list read on every poll). `null` means
    // the read failed: grouping then falls back to the stored state instead of
    // answering 500 or pretending every session is idle.
    const hasSession = rows.some((row) => typeof row.sessionId === 'string' && row.sessionId !== '');
    const live = hasSession ? await this.executors.liveSessions() : null;
    // Annotate only when a mount is a session; a failed read leaves
    // `liveRunning`/`liveExists` null so grouping can fall back to the stored
    // state. These fields are derived per request, never persisted.
    // Auto labels follow the current session title at read time (stored rows
    // are never rewritten by a poll). Manual labels, orphaned sessions and
    // failed/empty title reads keep the stored label.
    const displayLabels = await this.executors.displayLabels(rows, live);
    for (const row of rows) {
      const isSession = typeof row.sessionId === 'string' && row.sessionId !== '';
      const liveRow = isSession ? live?.get(row.sessionId) : undefined;
      row.liveRunning = isSession ? (live === null ? null : liveRow?.running === true) : null;
      row.liveExists = isSession ? (live === null ? null : liveRow !== undefined) : null;
      const label = displayLabels.get(row.id) ?? row.label;
      row.label = label;
      row.displayLabel = label;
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