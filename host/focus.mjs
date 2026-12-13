/**
 * Today: one ordered list of tasks, each with the sentence "推到：____".
 *
 * Order is priority (HANDOFF §1.3.3): 1 is the main thing, 2 secondary, the
 * rest "其次". The list has no cap; it only reports how many items it has.
 * Adding, removing, reordering and editing the intent are the only writes; no
 * completion ever moves a task's status (that is the close action's job).
 */
import { ApiError, needString } from './util.mjs';

/** Statuses that can stand in today's list. */
const TERMINAL = new Set(['done', 'dropped']);

export class FocusService {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service.
   * @param {() => string} today - current local day (`YYYY-MM-DD`).
   */
  constructor(service, { today }) {
    this.service = service;
    this.today = today ?? (() => new Date().toISOString().slice(0, 10));
  }

  get rows() { return this.service.focuses; }

  /** Today's rows in order, joined with their tasks. */
  async list(date = this.today()) {
    const rows = [];
    for (const [, row] of this.rows.entries()) {
      if (row.date === date) rows.push(row);
    }
    rows.sort((left, right) => left.order - right.order);
    const tasks = new Map();
    for (const row of rows) {
      const task = this.service.tasks.get(row.taskId);
      if (task) tasks.set(row.taskId, this.service.publicTask(task));
    }
    return rows.map((row) => ({ ...row, task: tasks.get(row.taskId) ?? null }));
  }

  /**
   * One row for (date, task), or undefined.
   * @param {string} date - local day.
   * @param {string} taskId - task.
   * @returns {object|undefined} the row.
   */
  find(date, taskId) {
    for (const [, row] of this.rows.entries()) {
      if (row.date === date && row.taskId === taskId) return row;
    }
    return undefined;
  }

  /**
   * Add a task to a day's list.
   * @param {{taskId: string, date?: string, intent?: string, source?: string, position?: number}} input - request.
   * @returns {Promise<object>} the row.
   */
  async add(input) {
    const taskId = needString(input, 'taskId');
    const date = input.date ?? this.today();
    const task = this.service.requireTask(taskId);
    if (TERMINAL.has(task.status)) throw new ApiError('terminal', '已完成/已关闭的任务不能放进今天');
    if (this.find(date, taskId)) throw new ApiError('duplicate', '这件事已经在今天的列表里');
    const rows = (await this.list(date));
    const position = Number.isInteger(input.position) && input.position > 0
      ? Math.min(input.position, rows.length + 1)
      : rows.length + 1;
    const row = {
      id: `${date}:${taskId}`,
      date,
      taskId,
      intent: (input.intent ?? '').trim(),
      order: position,
      state: 'planned',
      source: ['carry', 'pick', 'manual', 'review'].includes(input.source) ? input.source : 'manual',
      createdAt: this.service.now(),
    };
    await this.rows.put(row.id, row);
    await this.renumber(date);
    await this.service.appendEvent(taskId, 'focus_add', {
      actor: 'human',
      text: row.intent || null,
      payload: { minutes: undefined },
    });
    return this.find(date, taskId);
  }

  /**
   * Remove a task from a day's list (`done` keeps it as "done today", `dropped` removes it).
   * @param {string} taskId - task.
   * @param {{date?: string, state?: 'done'|'dropped'}} input - request.
   * @returns {Promise<{removed: boolean}>} whether a row existed.
   */
  async remove(taskId, input = {}) {
    const date = input.date ?? this.today();
    const row = this.find(date, taskId);
    if (!row) return { removed: false };
    if (input.state === 'done') {
      await this.rows.put(row.id, { ...row, state: 'done' });
      await this.renumber(date);
      return { removed: false };
    }
    await this.rows.delete(row.id);
    await this.renumber(date);
    return { removed: true };
  }

  /**
   * Change the sentence for today.
   * @param {string} taskId - task.
   * @param {{date?: string, intent: string}} input - request.
   * @returns {Promise<object>} the row.
   */
  async setIntent(taskId, input) {
    const date = input?.date ?? this.today();
    const row = this.find(date, taskId);
    if (!row) throw new ApiError('not-found', '这件事不在今天的列表里');
    const intent = typeof input.intent === 'string' ? input.intent.trim() : '';
    await this.rows.put(row.id, { ...row, intent });
    return this.find(date, taskId);
  }

  /**
   * Move one row to a new 1-based position.
   * @param {string} taskId - task.
   * @param {{date?: string, position: number}} input - request.
   * @returns {Promise<object[]>} the list after the move.
   */
  async move(taskId, input) {
    const date = input?.date ?? this.today();
    const rows = await this.list(date);
    const from = rows.findIndex((row) => row.taskId === taskId);
    if (from < 0) throw new ApiError('not-found', '这件事不在今天的列表里');
    const position = Number.isInteger(input.position) ? input.position : from + 1;
    const target = Math.max(1, Math.min(position, rows.length));
    const [row] = rows.splice(from, 1);
    rows.splice(target - 1, 0, row);
    for (let index = 0; index < rows.length; index += 1) {
      const current = rows[index];
      if (current.order !== index + 1) await this.rows.put(current.id, { ...current, order: index + 1 });
    }
    return this.list(date);
  }

  /** Rewrite `order` to 1..n for one day, preserving list order. */
  async renumber(date) {
    const rows = await this.list(date);
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      if (row.order !== index + 1) await this.rows.put(row.id, { ...row, order: index + 1 });
    }
  }
}