/**
 * Receipts: the session's answer, and the human's four judgements on it.
 *
 * A receipt is `events(kind='receipt')`. A task is **待判断** when its newest
 * receipt is newer than `tasks.reviewedAt` — derived, never a status. The human
 * answers with accept / reject / close / an extra instruction; **no path here
 * ever sets a task to `done`** except the explicit close the human chooses.
 */
import { ApiError, needString } from './util.mjs';

/** Kinds counted as an answer from a session. */
const RECEIPT_KINDS = new Set(['receipt']);

export class ReceiptService {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service.
   */
  constructor(service) {
    this.service = service;
  }

  /**
   * Newest unjudged receipt of a task, or undefined.
   * @param {string} taskId - task.
   * @returns {object|undefined} the receipt event.
   */
  pendingOf(taskId) {
    const task = this.service.tasks.get(taskId);
    if (!task) return undefined;
    const reviewedAt = task.reviewedAt ?? 0;
    let newest;
    for (const [, event] of this.service.events.entries()) {
      if (event.taskId !== taskId) continue;
      if (!RECEIPT_KINDS.has(event.kind)) continue;
      if (event.at <= reviewedAt) continue;
      if (!newest || event.at > newest.at) newest = event;
    }
    return newest;
  }

  /** Whether a task is 待判断. */
  pending(taskId) {
    return this.pendingOf(taskId) !== undefined;
  }

  /**
   * Write a receipt for one task.
   * @param {string} taskId - task.
   * @param {{text: string, refId?: string|null, actor?: string}} input - conclusion text.
   * @returns {Promise<object>} the stored event.
   */
  async record(taskId, input) {
    this.service.requireTask(taskId);
    const text = needString(input, 'text', { max: 4000 });
    return this.service.appendEvent(taskId, 'receipt', {
      actor: input.actor === 'session' ? 'session' : 'human',
      refId: input.refId ?? null,
      text,
    });
  }

  /**
   * The human's judgement on the pending receipt.
   *
   * - `accept`: mark reviewed, the executor goes idle; the task status is unchanged.
   * - `reject`: mark reviewed, write a `reject` event with the reason; the executor
   *   goes back to running; the task status is unchanged.
   * - `close`: mark reviewed and close the task (`status='done'` through the
   *   normal close path, which also writes `close`); conclusion = the receipt text.
   * - `instruct`: mark reviewed and append an `answer` event with the next instruction.
   * @param {string} taskId - task.
   * @param {{action: 'accept'|'reject'|'close'|'instruct', text?: string, executorId?: string}} input - judgement.
   * @returns {Promise<{task: object, receipt: object|null}>} the task after judging.
   */
  async judge(taskId, input) {
    const task = this.service.requireTask(taskId);
    const action = input?.action;
    if (!['accept', 'reject', 'close', 'instruct'].includes(action)) throw new ApiError('invalid', '未知判断');
    const receipt = this.pendingOf(taskId);
    if (!receipt) throw new ApiError('no-receipt', '没有待判断的回执');
    if (action === 'reject' || action === 'instruct') {
      needString(input, 'text', { max: 4000 });
    }
    const at = this.service.now();
    await this.service.tasks.put(taskId, { ...task, reviewedAt: at, updatedAt: at });

    if (action === 'reject') {
      await this.service.appendEvent(taskId, 'reject', { actor: 'human', at, refId: receipt.id, text: input.text });
      await this.setExecutorState(taskId, input.executorId, 'running');
    } else if (action === 'instruct') {
      await this.service.appendEvent(taskId, 'answer', { actor: 'human', at, refId: receipt.id, text: input.text });
    } else if (action === 'accept') {
      await this.service.appendEvent(taskId, 'accept', { actor: 'human', at, refId: receipt.id, text: null });
      await this.setExecutorState(taskId, input.executorId, 'idle');
    } else {
      await this.service.appendEvent(taskId, 'accept', { actor: 'human', at, refId: receipt.id, text: null });
      await this.setExecutorState(taskId, input.executorId, 'idle');
      await this.service.updateTask(taskId, { status: 'done', conclusion: receipt.text ?? '' });
    }
    return { task: this.service.publicTask(this.service.requireTask(taskId)), receipt: receipt ?? null };
  }

  /**
   * Set one mount's state (or every mount of the task when no id is given).
   * @param {string} taskId - task.
   * @param {string|undefined} executorId - mount to change.
   * @param {string} state - new state.
   */
  async setExecutorState(taskId, executorId, state) {
    for (const [, executor] of this.service.executors.entries()) {
      if (executor.taskId !== taskId) continue;
      if (executorId && executor.id !== executorId) continue;
      await this.service.executors.put(executor.id, { ...executor, state, updatedAt: this.service.now() });
    }
  }
}