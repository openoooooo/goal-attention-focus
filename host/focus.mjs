/**
 * 执行层：执行日（slots）、队列顺序（queue_rows）、今日与下一步。
 *
 * The authority for what this file must do is `docs/EXECUTION-MODEL.md` (v3):
 *
 *   §2.2 slots       one row per (task, day); `intent` belongs to that day;
 *                    `source` ∈ start / carry / manual / plan; `pushed` is the ✓.
 *   §2.3 queue_rows  order per queue (`next` or a day); bigger is earlier,
 *                    `1` is the lowest; one row per (queue, task).
 *   §3   where a day comes from: setting `startAt` writes a `start` slot right
 *        there; the carry sweep rolls unfinished earlier days into today once
 *        per "last seen" day; 加入今天 / 排到某天 write `manual` / `plan`.
 *   §4   today = the slots of today, ordered by `queue_rows.order` (descending,
 *        same order by title with `localeCompare`), a missing row counts as 1.
 *   §5   dragging rewrites one queue to 1..n and only writes rows that changed.
 *   §6   next is a queue without dates; giving a next row a date turns that same
 *        row into the day's queue (`queue` changes, nothing is copied).
 *   §7   the ✓ flips `pushed` only; it never touches the task's status.
 *   §9   blocked rows keep their place and are marked; nothing is moved.
 *
 * Nothing here adds `order`/`state` to a slot, a priority to a task, or reads
 * task attributes for ordering.
 */
import { ApiError, wallDay, needString } from './util.mjs';

/** Statuses that can stand in a day's list. */
const TERMINAL = new Set(['done', 'dropped']);
/** The standby queue. Any other queue name is a `YYYY-MM-DD` day. */
export const NEXT_QUEUE = 'next';
/** Slots may not be planted more than 3 days ahead (§2.5: 明天 / 后天 / 大后天). */
export const MAX_DAYS_AHEAD = 3;
/** The sources a slot may carry, in the order §3 lists them. */
const SOURCES = ['start', 'carry', 'manual', 'plan'];
/** Low end of orders: a queue of `n` rows is numbered 1..n, bigger = earlier. */
const LOW = 1;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The host's calendar day of an instant (the same day the page prints).
 * @param {number} at - epoch ms.
 * @returns {string} `YYYY-MM-DD`.
 */
const dayOf = (at) => wallDay(at);

/**
 * Local midnight of a day, or `undefined` when the string is not a real day.
 * @param {string} day - `YYYY-MM-DD`.
 * @returns {number|undefined} epoch ms of local midnight.
 */
export function dayStart(day) {
  if (typeof day !== 'string' || !DAY_RE.test(day)) return undefined;
  const [year, month, date] = day.split('-').map(Number);
  const at = new Date(year, month - 1, date).getTime();
  return dayOf(at) === day ? at : undefined;
}

/**
 * Add whole days to a day string, staying on local midnights (DST-safe).
 * @param {string} day - `YYYY-MM-DD`.
 * @param {number} delta - days to add.
 * @returns {string} the shifted day.
 */
export function addDays(day, delta) {
  const at = dayStart(day);
  if (at === undefined) throw new ApiError('invalid', `不是合法日期：${day}`);
  const date = new Date(at);
  date.setDate(date.getDate() + delta);
  return dayOf(date.getTime());
}

/**
 * Whole days from `from` to `to` (`to` later → positive).
 * @param {string} from - `YYYY-MM-DD`.
 * @param {string} to - `YYYY-MM-DD`.
 * @returns {number} the difference in days.
 */
export function daysBetween(from, to) {
  const a = dayStart(from);
  const b = dayStart(to);
  if (a === undefined || b === undefined) throw new ApiError('invalid', '不是合法日期');
  return Math.round((b - a) / 86_400_000);
}

/**
 * The §4 order: bigger `order` first, then the task title with `localeCompare`.
 * @param {{order: number, title: string}} left - a row.
 * @param {{order: number, title: string}} right - a row.
 * @returns {number} comparator result.
 */
export function byOrderThenTitle(left, right) {
  if (left.order !== right.order) return right.order - left.order;
  return String(left.title ?? '').localeCompare(String(right.title ?? ''));
}

export class FocusService {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service.
   * @param {{today?: () => string, now?: () => number}} [deps] - clock.
   *   `today` is the current local day (`YYYY-MM-DD`); `now` may be shared with
   *   the graph service so fake clocks stay in step.
   */
  constructor(service, { today, now } = {}) {
    this.service = service;
    this.now = now ?? service?.now ?? (() => Date.now());
    this.dayOf = () => today?.() ?? dayOf(this.now());
    /**
     * Session state of the carry sweep (§3.1): `seenDay` is the 上次扫描 day this
     * session saw (null before the first read); `sweptDay` is the day the sweep
     * last ran *in this session*. Both are written synchronously in the
     * same call that starts the sweep, so two sweeps in one session can never
     * both see the old watermark. `seenDay` is durable through the service's
     * own `meta` (`focus.lastSeen`); `sweptDay` deliberately is not — "移出后当天
     * 不再自动塞回" is about this sitting (a page reopened tomorrow carries
     * yesterday's leftovers again).
     */
    this.seenDay = null;
    this.sweptDay = null;
  }

  /** The slot table. */
  get slots() { return this.service.slots; }

  /** The queue-order table. */
  get queueRows() { return this.service.queueRows; }

  // -- reads ----------------------------------------------------------------

  /**
   * Every slot record (snapshot).
   * @returns {object[]} the slots.
   */
  slotRecords() {
    const out = [];
    for (const [, slot] of this.slots.entries()) out.push(slot);
    return out;
  }

  /**
   * Every queue row record (snapshot).
   * @returns {object[]} the rows.
   */
  queueRowRecords() {
    const out = [];
    for (const [, row] of this.queueRows.entries()) out.push(row);
    return out;
  }

  /**
   * A day a caller only *reads*. Reads accept any valid day (a `start` slot can
   * sit beyond the 3-day write window); the 3-day limit belongs to writes.
   * @param {string|undefined} day - requested day; absent = today.
   * @returns {string} the day.
   */
  readDay(day) {
    if (day === undefined || day === null || day === '') return this.dayOf();
    if (dayStart(day) === undefined) throw new ApiError('invalid', `不是合法日期：${day}`);
    return day;
  }

  /**
   * The slot of one task on one day.
   * @param {string} taskId - task.
   * @param {string} day - `YYYY-MM-DD`.
   * @returns {object|undefined} the slot record.
   */
  slotOf(taskId, day) {
    return this.slots.get(`${day}:${taskId}`);
  }

  /**
   * The slot of one task on today.
   * @param {string} taskId - task.
   * @returns {object|undefined} the slot record.
   */
  todaySlot(taskId) {
    return this.slotOf(taskId, this.dayOf());
  }

  /**
   * Every slot of one task, any day, oldest day first.
   * @param {string} taskId - task.
   * @returns {object[]} the slots.
   */
  slotsOfTask(taskId) {
    return this.slotRecords()
      .filter((slot) => slot.taskId === taskId)
      .sort((left, right) => (left.day < right.day ? -1 : left.day > right.day ? 1 : 0));
  }

  /**
   * One queue's rows, earliest first (the way the page paints them).
   * @param {string} queue - `next` or a day.
   * @returns {object[]} queue rows.
   */
  queueOf(queue) {
    return this.queueRowRecords()
      .filter((row) => row.queue === queue)
      .sort((left, right) => right.order - left.order || left.createdAt - right.createdAt);
  }

  /**
   * Order for every task of one day: `queue_rows.order`, a missing row counts as 1.
   * @param {string} day - the day.
   * @returns {Map<string, number>} taskId → order.
   */
  orderMap(day) {
    const map = new Map();
    for (const row of this.queueOf(day)) map.set(row.taskId, row.order);
    return map;
  }

  /**
   * A day's list, assembled the way §4 says: the day's slots, each with its
   * task, ordered by the day's queue (order descending, then title). Rows whose
   * task is gone are skipped; closed tasks stay where they are (their status
   * says so — the list is the day's record, not a filter).
   * @param {string} day - `YYYY-MM-DD`.
   * @returns {object[]} `{...slot, task}` rows in order.
   */
  dayList(day) {
    if (dayStart(day) === undefined) throw new ApiError('invalid', `不是合法日期：${day}`);
    const orders = this.orderMap(day);
    const rows = [];
    for (const slot of this.slotRecords()) {
      if (slot.day !== day) continue;
      const task = this.service.tasks.get(slot.taskId);
      if (!task) continue;
      rows.push({ ...slot, order: orders.get(slot.taskId) ?? LOW, task: this.service.publicTask(task), blocked: this.service.isBlocked(task) });
    }
    return rows.sort((left, right) => byOrderThenTitle(
      { order: left.order, title: left.task.title },
      { order: right.order, title: right.task.title },
    ));
  }

  /**
   * Today's list (the page's main list).
   * @returns {object[]} today's rows in order.
   */
  async list() {
    return this.dayList(this.dayOf());
  }

  /**
   * The standby queue: its tasks in order (§6). A closed task keeps its row but
   * is reported as closed; a task already planted on one of the next 3 days
   * says which day (it left `next` for that day when it was given the date).
   * @returns {object[]} `{taskId, order, task, plannedOn}` rows.
   */
  async next() {
    const today = this.dayOf();
    const ahead = new Set([addDays(today, 1), addDays(today, 2), addDays(today, 3)]);
    const out = [];
    for (const row of this.queueOf(NEXT_QUEUE)) {
      const task = this.service.tasks.get(row.taskId);
      // A closed task keeps its row (the plan stays), but it is no longer next work.
      if (!task || TERMINAL.has(task.status)) continue;
      const plannedOn = this.slotRecords()
        .filter((slot) => slot.taskId === row.taskId && ahead.has(slot.day))
        .map((slot) => slot.day)
        .sort()[0] ?? null;
      out.push({ ...row, task: this.service.publicTask(task), plannedOn });
    }
    return out;
  }

  /**
   * The blocked rows of today, in today's order (§9: they stay in place and
   * also show under 下一步 — this is that second list).
   * @returns {object[]} today's blocked rows.
   */
  blockedToday() {
    return this.dayList(this.dayOf()).filter((row) => row.blocked);
  }

  /**
   * The days this task is planned for, and the days it really pushed (§2.2 stats).
   * @param {string} taskId - task.
   * @returns {{planned: string[], pushed: string[], missed: string[]}} day sets.
   */
  history(taskId) {
    const slots = this.slotsOfTask(taskId);
    const planned = slots.map((slot) => slot.day);
    const pushed = slots.filter((slot) => slot.pushed).map((slot) => slot.day);
    return { planned, pushed, missed: planned.filter((day) => !pushed.includes(day)) };
  }

  // -- carry (§3.1) -----------------------------------------------------------

  /**
   * The 上次扫描 day: this run's in-memory watermark, else the stored one.
   * @returns {Promise<string|null>} `YYYY-MM-DD`, or null before the first sweep.
   */
  async lastSeen() {
    if (this.seenDay) return this.seenDay;
    const stored = await this.service.storedDay('focus.lastSeen');
    // A missing value is remembered as '' so the read happens once per session.
    this.seenDay = stored || null;
    return this.seenDay;
  }

  /**
   * Record the watermark (memory now, durable through the service).
   * @param {string} day - the day scanned.
   * @returns {Promise<void>} resolves when memory holds it.
   */
  async setLastSeen(day) {
    this.seenDay = day;
    await this.service.storeDay('focus.lastSeen', day);
  }

  /**
   * The carry sweep (§3.1). Reads 上次扫描, collects every unfinished slot of
   * `lastSeen … 昨天`, and for each task not already in today writes one
   * `carry` slot (one row per task, empty days are not backfilled), then moves
   * the watermark to today. It runs once per calendar day, so a row the user
   * removes today is not pushed back in.
   * @returns {Promise<{ran: boolean, from: string|null, added: string[]}>} what it did.
   */
  async scan() {
    const today = this.dayOf();
    const last = await this.lastSeen();
    // Once per calendar day *per sitting*: the watermark alone would also stop a
    // second sweep tomorrow, and yesterday's leftovers must roll in then.
    if (this.sweptDay === today) return { ran: false, from: last, added: [] };
    // `sweptDay` moves before any await: two sweeps in one session would see it stale.
    this.sweptDay = today;
    const yesterday = addDays(today, -1);
    // With no watermark there is no earlier day to look at (first run after a
    // fresh install): everything before today is out of scope by definition.
    const from = last && last < today ? last : yesterday;
    if (from > yesterday) {
      await this.setLastSeen(today);
      return { ran: true, from: last ?? null, added: [] };
    }
    const carried = [];
    for (const slot of this.slotRecords()) {
      if (slot.day < from || slot.day > yesterday) continue;
      if (slot.source === 'carry' && slot.day !== last) continue;
      const task = this.service.tasks.get(slot.taskId);
      if (!task || TERMINAL.has(task.status)) continue;
      if (carried.includes(task.id)) continue;
      if (this.todaySlot(task.id)) continue;
      carried.push(task.id);
    }
    const titleOf = (id) => this.service.tasks.get(id)?.title ?? '';
    carried.sort((left, right) => titleOf(left).localeCompare(titleOf(right)));
    for (const taskId of carried) await this.writeSlot({ taskId, day: today, source: 'carry' });
    await this.setLastSeen(today);
    return { ran: true, from: last ?? null, added: carried };
  }

  /**
   * Read-only view of what the next sweep will do (the page's hint).
   * @returns {{ran: boolean, from: string|null, added: object[]}} the preview.
   */
  async pendingCarry() {
    const today = this.dayOf();
    const last = await this.lastSeen();
    if (this.sweptDay === today) return { ran: false, from: last, added: [] };
    const yesterday = addDays(today, -1);
    const from = last && last < today ? last : yesterday;
    const added = this.scanCandidates(from, yesterday, last).map((taskId) => this.service.tasks.get(taskId));
    return { ran: true, from: last ?? null, added };
  }

  /**
   * Task ids the sweep `from … to` would carry (pure; no writes).
   * @param {string} from - first day scanned.
   * @param {string} to - last day scanned (yesterday).
   * @param {string|null} last - the watermark, for the nested-carry guard.
   * @returns {string[]} task ids, title-sorted.
   */
  scanCandidates(from, to, last) {
    const picked = [];
    for (const slot of this.slotRecords()) {
      if (slot.day < from || slot.day > to) continue;
      if (slot.source === 'carry' && slot.day !== last) continue;
      const task = this.service.tasks.get(slot.taskId);
      if (!task || TERMINAL.has(task.status)) continue;
      if (picked.includes(task.id)) continue;
      if (this.todaySlot(task.id)) continue;
      picked.push(task.id);
    }
    return picked.sort((left, right) => (this.service.tasks.get(left)?.title ?? '').localeCompare(this.service.tasks.get(right)?.title ?? ''));
  }

  // -- writes -----------------------------------------------------------------

  /**
   * Validate a day a caller wants to plant something on (§2.5 / §13).
   * @param {string|undefined} day - requested day; absent = today.
   * @returns {string} the day.
   */
  requireDay(day) {
    if (day === undefined || day === null || day === '') return this.dayOf();
    const at = dayStart(day);
    if (at === undefined) throw new ApiError('invalid', `不是合法日期：${day}`);
    const today = this.dayOf();
    const offset = daysBetween(today, day);
    if (offset < 0) throw new ApiError('past-day', '排期只排今天和往后 3 天：更早的日期不补历史');
    if (offset > MAX_DAYS_AHEAD) throw new ApiError('too-far', '只排到往后 3 天（明天 / 后天 / 大后天）；更远请改开始日');
    return day;
  }

  /**
   * 加入今天 / 排到某天 (§3 manual / plan) — or plant a `start` slot without
   * touching today's list (`startSlot`).
   * @param {{taskId: string, date?: string, intent?: string, source?: string}} input - request.
   * @returns {Promise<object>} the slot (with its task and order), or the date's queue row.
   */
  async add(input) {
    const taskId = needString(input, 'taskId');
    const task = this.service.requireTask(taskId);
    const day = this.requireDay(input?.date);
    // A `start` slot is planted for *another* day than today: today's list is
    // owned by the today / plan actions (and the sweep), never by a date field.
    if (input?.source === 'start' && day !== this.dayOf()) {
      await this.writeSlot({ taskId, day, source: 'start', intent: input.intent });
      return this.slotOf(taskId, day);
    }
    if (TERMINAL.has(task.status)) throw new ApiError('terminal', '已完成/已关闭的任务不能排进某天');
    if (this.slotOf(taskId, day)) throw new ApiError('duplicate', day === this.dayOf() ? '这件事已经在今天的列表里' : '这件事已经排在那一天了');
    const slot = await this.writeSlot({ taskId, day, source: input?.source === 'plan' || day !== this.dayOf() ? 'plan' : 'manual', intent: input?.intent });
    // A new row joins at the bottom (`order = 1`) unless a position is asked for.
    const position = Number.isInteger(input?.position) ? input.position : undefined;
    await this.enqueue(day, taskId, position);
    await this.service.appendEvent(taskId, 'focus_add', {
      actor: 'human',
      text: slot.intent || null,
      payload: null,
    });
    const list = this.dayList(day);
    return list.find((row) => row.taskId === taskId) ?? slot;
  }

  /**
   * Move one task out of a day (`DELETE /today/:taskId?date=`).
   * @param {string} taskId - task.
   * @param {{date?: string}} [input] - the day; absent = today.
   * @returns {Promise<{removed: boolean, slot?: object}>} what was removed.
   */
  async remove(taskId, input = {}) {
    const day = this.requireDay(input?.date);
    const slot = this.slotOf(taskId, day);
    if (!slot) return { removed: false };
    await this.slots.delete(slot.id);
    await this.dropFromQueue(day, taskId);
    return { removed: true, slot };
  }

  /**
   * The day's sentence, "推到：____" (§2.2 / §13). Blank clears it.
   * @param {string} taskId - task.
   * @param {{date?: string, intent?: string}} input - request.
   * @returns {Promise<object>} the updated slot (with its task).
   */
  async setIntent(taskId, input) {
    const day = this.requireDay(input?.date);
    const slot = this.slotOf(taskId, day);
    if (!slot) throw new ApiError('not-found', day === this.dayOf() ? '这件事不在今天的列表里' : '这件事不在那一天的列表里');
    const intent = typeof input?.intent === 'string' ? input.intent.trim() : '';
    const next = { ...slot, intent, updatedAt: this.now() };
    await this.slots.put(next.id, next);
    return this.dayList(day).find((row) => row.taskId === taskId) ?? next;
  }

  /**
   * The ✓: mark (or unmark) that the day really pushed the task (§7). It never
   * changes the task's status and closes nothing.
   * @param {string} taskId - task.
   * @param {{date?: string, pushed?: boolean}} input - request; `pushed` flips when absent.
   * @returns {Promise<object>} the updated slot (with its task).
   */
  async setPushed(taskId, input = {}) {
    const day = this.requireDay(input?.date);
    const slot = this.slotOf(taskId, day);
    if (!slot) throw new ApiError('not-found', day === this.dayOf() ? '这件事不在今天的列表里' : '这件事不在那一天的列表里');
    const pushed = typeof input?.pushed === 'boolean' ? input.pushed : !slot.pushed;
    const next = { ...slot, pushed, updatedAt: this.now() };
    await this.slots.put(next.id, next);
    return this.dayList(day).find((row) => row.taskId === taskId) ?? next;
  }

  /**
   * Drag: put `taskId` at 1-based `position` in a day's list (§5). The whole
   * queue is renumbered 1..n; only rows whose order really changes are written.
   * @param {string} taskId - the dragged row.
   * @param {{date?: string, position: number}} input - request.
   * @returns {Promise<object[]>} the list after the move.
   */
  async move(taskId, input) {
    const day = this.requireDay(input?.date);
    if (!this.slotOf(taskId, day)) throw new ApiError('not-found', day === this.dayOf() ? '这件事不在今天的列表里' : '这件事不在那一天的列表里');
    if (!Number.isInteger(input?.position)) throw new ApiError('invalid', 'position 必须是整数');
    const ids = this.dayList(day).map((row) => row.taskId);
    this.applyPosition(ids, taskId, input.position);
    await this.rewriteQueue(day, ids);
    return this.dayList(day);
  }

  /**
   * 下一步 (§6): put a task in the standby queue.
   * @param {{taskId: string, position?: number}} input - request.
   * @returns {Promise<object>} the row.
   */
  async addNext(input) {
    const taskId = needString(input, 'taskId');
    const task = this.service.requireTask(taskId);
    if (TERMINAL.has(task.status)) throw new ApiError('terminal', '已完成/已关闭的任务不能放进下一步');
    if (this.queueRows.get(`${NEXT_QUEUE}:${taskId}`)) throw new ApiError('duplicate', '这件事已经在下一步里');
    await this.enqueue(NEXT_QUEUE, taskId, Number.isInteger(input?.position) ? input.position : undefined);
    return (await this.next()).find((row) => row.taskId === taskId);
  }

  /**
   * Take a task out of 下一步 (the row is deleted; the rest renumber).
   * @param {string} taskId - task.
   * @returns {Promise<{removed: boolean}>} whether a row existed.
   */
  async removeNext(taskId) {
    return { removed: await this.dropFromQueue(NEXT_QUEUE, taskId) };
  }

  /**
   * Reorder 下一步 the way a drop does (§5, 1..n).
   * @param {string} taskId - the dragged row.
   * @param {{position: number}} input - request.
   * @returns {Promise<object[]>} the queue after the move.
   */
  async moveNext(taskId, input) {
    if (!this.queueRows.get(`${NEXT_QUEUE}:${taskId}`)) throw new ApiError('not-found', '这件事不在下一步里');
    if (!Number.isInteger(input?.position)) throw new ApiError('invalid', 'position 必须是整数');
    const ids = this.queueOf(NEXT_QUEUE).map((row) => row.taskId);
    this.applyPosition(ids, taskId, input.position);
    await this.rewriteQueue(NEXT_QUEUE, ids);
    return this.next();
  }

  /**
   * Give a 下一步 row a date (§6): write the slot (`plan`) and move the very
   * same queue row from `next` into that day, keeping its position there.
   * @param {string} taskId - task.
   * @param {{date: string}} input - the day.
   * @returns {Promise<object>} `{slot, queue}` after the move.
   */
  async scheduleNext(taskId, input) {
    if (!this.queueRows.get(`${NEXT_QUEUE}:${taskId}`)) throw new ApiError('not-found', '这件事不在下一步里');
    const task = this.service.requireTask(taskId);
    if (TERMINAL.has(task.status)) throw new ApiError('terminal', '已完成/已关闭的任务不能排进某天');
    const day = this.requireDay(input?.date);
    if (this.slotOf(taskId, day)) throw new ApiError('duplicate', day === this.dayOf() ? '这件事已经在今天的列表里' : '这件事已经排在那一天了');
    const row = this.queueRows.get(`${NEXT_QUEUE}:${taskId}`);
    await this.writeSlot({ taskId, day, source: 'plan', intent: input?.intent });
    // Write the day's row first, then drop the next row: a failure in between
    // leaves the task in next (re-schedulable), never with no row at all.
    const id = `${day}:${taskId}`;
    await this.queueRows.put(id, { ...row, id, queue: day });
    if (row.id !== id) await this.queueRows.delete(row.id);
    await this.service.appendEvent(taskId, 'focus_add', { actor: 'human', text: (input?.intent ?? '') || null, payload: null });
    return { slot: this.dayList(day).find((item) => item.taskId === taskId) ?? null, queue: id };
  }

  // -- hooks from the graph service --------------------------------------------

  /**
   * `startAt` was set (§3 `start`, §3.2): today and the next 3 days get a
   * `start` slot; an earlier day writes nothing (no backfilled history); null
   * clears the start day and the `start` slots it planted.
   * @param {string} taskId - task.
   * @param {number|null} startAt - the new start instant.
   * @returns {Promise<void>} resolves after the writes.
   */
  async onStartAt(taskId, startAt) {
    if (startAt === null || startAt === undefined) {
      const stale = this.slotRecords().filter((slot) => slot.taskId === taskId && slot.source === 'start');
      for (const slot of stale) await this.remove(taskId, { date: slot.day });
      return;
    }
    const day = dayOf(startAt);
    const today = this.dayOf();
    const offset = daysBetween(today, day);
    if (offset < 0 || offset > MAX_DAYS_AHEAD) return;
    if (this.slotOf(taskId, day)) return;
    await this.writeSlot({ taskId, day, source: 'start' });
    await this.enqueue(day, taskId);
  }

  /**
   * A task became `done`/`dropped`: its today row leaves today's list (a closed
   * task is not today's work). Nothing else is touched — later planned days and
   * the 下一步 row stay as the plan; `next()` simply stops listing closed work and
   * everything that schedules refuses it.
   * @param {string} taskId - the closed task.
   * @returns {Promise<void>} resolves after the writes.
   */
  async onTaskClosed(taskId) {
    if (this.slotOf(taskId, this.dayOf())) await this.remove(taskId, { date: this.dayOf() });
  }

  /**
   * A task is being deleted: every slot and queue row it owns goes with it.
   * @param {string} taskId - the task.
   * @returns {Promise<void>} resolves after the writes.
   */
  async onTaskDeleted(taskId) {
    const slots = this.slotRecords().filter((slot) => slot.taskId === taskId);
    if (slots.length) await this.slots.deleteMany(slots.map((slot) => slot.id));
    const rows = this.queueRowRecords().filter((row) => row.taskId === taskId);
    if (rows.length) await this.queueRows.deleteMany(rows.map((row) => row.id));
  }

  // -- internals ----------------------------------------------------------------

  /**
   * Write one slot record (id = `${day}:${taskId}`).
   * @param {{taskId: string, day: string, source: string, intent?: string}} input - fields.
   * @returns {Promise<object>} the stored slot.
   */
  async writeSlot({ taskId, day, source, intent }) {
    if (!SOURCES.includes(source)) throw new ApiError('invalid', `未知来源 ${source}`);
    const at = this.now();
    const slot = {
      id: `${day}:${taskId}`,
      taskId,
      day,
      intent: typeof intent === 'string' ? intent.trim() : '',
      source,
      pushed: false,
      createdAt: at,
      updatedAt: at,
    };
    await this.slots.put(slot.id, slot);
    return slot;
  }

  /**
   * Put `taskId` at `position` (1-based, from the top) inside an ordered id list.
   * @param {string[]} ids - current order, earliest first (mutated).
   * @param {string} taskId - the row.
   * @param {number} position - 1 = top; clamped into the list.
   * @returns {string[]} the list.
   */
  applyPosition(ids, taskId, position) {
    const from = ids.indexOf(taskId);
    if (from >= 0) ids.splice(from, 1);
    const target = Math.max(1, Math.min(position, ids.length + 1));
    ids.splice(target - 1, 0, taskId);
    return ids;
  }

  /**
   * Renumber one queue from a list of ids (earliest first): the top row gets
   * `n`, the last `1`. Only rows whose order changes are written.
   *
   * The changes are decided from a snapshot taken up front, not while writing:
   * stored records are immutable data whatever the medium does, so a later
   * `top(ids)` cannot see an earlier write of the same pass.
   * @param {string} queue - `next` or a day.
   * @param {string[]} ids - the queue in display order.
   * @returns {Promise<void>} resolves after the writes.
   */
  async rewriteQueue(queue, ids) {
    const total = ids.length;
    const changes = [];
    for (let index = 0; index < total; index += 1) {
      const wanted = total - index;
      const key = `${queue}:${ids[index]}`;
      const row = this.queueRows.get(key);
      if (!row) {
        changes.push({ id: key, queue, taskId: ids[index], order: wanted, createdAt: this.now() });
      } else if (row.order !== wanted) {
        changes.push({ ...row, order: wanted });
      }
    }
    for (const record of changes) await this.queueRows.put(record.id, record);
  }

  /**
   * Add one task to a queue at a position (default: the bottom, `order = 1`),
   * then rewrite the whole queue (§5).
   * @param {string} queue - `next` or a day.
   * @param {string} taskId - task.
   * @param {number} [position] - 1 = top.
   * @returns {Promise<void>} resolves after the writes.
   */
  async enqueue(queue, taskId, position) {
    const key = `${queue}:${taskId}`;
    if (!this.queueRows.get(key)) {
      await this.queueRows.put(key, { id: key, queue, taskId, order: LOW, createdAt: this.now() });
    }
    if (position === undefined) return;
    const ids = this.queueOf(queue).map((row) => row.taskId);
    this.applyPosition(ids, taskId, position);
    await this.rewriteQueue(queue, ids);
  }

  /**
   * Delete one queue row and rewrite the rest to 1..n (§5.1).
   * @param {string} queue - queue name.
   * @param {string} taskId - task.
   * @returns {Promise<boolean>} whether a row existed.
   */
  async dropFromQueue(queue, taskId) {
    const key = `${queue}:${taskId}`;
    if (!this.queueRows.get(key)) return false;
    await this.queueRows.delete(key);
    await this.rewriteQueue(queue, this.queueOf(queue).map((row) => row.taskId));
    return true;
  }
}
