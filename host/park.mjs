/**
 * Park / unpark: a paused branch.
 *
 * `parkedAt` sits on the branch root; every descendant inherits it, so the tree
 * view greys out and folds the whole subtree while the tasks keep their own
 * status. Parked work leaves every candidate list (today, next steps).
 */
import { ApiError, needString } from './util.mjs';

export class ParkService {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service.
   */
  constructor(service) {
    this.service = service;
  }

  /**
   * Park one task or branch.
   * @param {string} taskId - branch root.
   * @param {{reason?: string, revisitAt?: number|null}} input - why and when.
   * @returns {Promise<object>} the updated task.
   */
  async park(taskId, input = {}) {
    const task = this.service.requireTask(taskId);
    const at = this.service.now();
    const next = {
      ...task,
      parkedAt: at,
      parkReason: typeof input.reason === 'string' ? input.reason : '',
      revisitAt: Number.isFinite(input.revisitAt) ? input.revisitAt : null,
      updatedAt: at,
    };
    await this.service.tasks.put(taskId, next);
    await this.service.appendEvent(taskId, 'park', {
      actor: 'human',
      at,
      text: next.parkReason || null,
    });
    return { task: this.service.publicTask(next) };
  }

  /**
   * Resume a parked branch.
   * @param {string} taskId - branch root.
   * @returns {Promise<object>} the updated task.
   */
  async unpark(taskId) {
    const task = this.service.requireTask(taskId);
    if (!task.parkedAt) throw new ApiError('not-parked', '这件事没有暂停');
    const at = this.service.now();
    const next = { ...task, parkedAt: null, parkReason: '', revisitAt: null, updatedAt: at };
    await this.service.tasks.put(taskId, next);
    await this.service.appendEvent(taskId, 'unpark', { actor: 'human', at });
    return { task: this.service.publicTask(next) };
  }

  /**
   * The nearest parked ancestor of a task (or itself), with the park date.
   * @param {string} taskId - task.
   * @returns {{root: string, parkedAt: number}|undefined} park info.
   */
  parkedAncestor(taskId) {
    const chain = [...this.service.ancestorsOf(taskId), this.service.tasks.get(taskId)];
    for (const item of chain.reverse()) {
      if (item?.parkedAt) return { root: item.id, parkedAt: item.parkedAt };
    }
    return undefined;
  }
}