/**
 * Plugin API service: owns the open domains and every read/write rule.
 *
 * The HTTP route layer only parses and dispatches; all invariants live here so
 * a future agent tool can call the same methods. Everything is synchronous on
 * read (domains keep validated state in memory) and awaited on write.
 *
 * Invariants enforced here (HANDOFF §4.3):
 *   1. graphs/tasks/links are bounded by one graph; no cross-graph edges.
 *   2. one primary parent; parents and children share the graph; no cycles.
 *   3. `done` / `dropped` never revert — reopening means a new task.
 *   4. `depends` has no self-loop and no cycle; the refusal names the cycle.
 *   5. `(taskId, sessionId)` is unique per session attachment.
 *   6. a `log` event requires non-empty text.
 *
 * Execution-model hooks live in `host/focus.mjs`; this class only calls them
 * (closing / deleting a task) and carries the small `meta` table the focus
 * layer uses for its 上次扫描 watermark.
 */
import { ApiError, newId, localDay, between, needString, optString } from './util.mjs';

/** Terminal statuses; nothing moves out of them. */
const TERMINAL = new Set(['done', 'dropped']);
const STATUSES = new Set(['todo', 'doing', 'done', 'dropped']);

/**
 * @typedef {{graphId: string|null, parentId: string|null, sortKey: string|null}} PlaceInput
 */

export class GoalGraphService {
  /**
   * @param {object} deps - resolved domain handles.
   * @param {import('@deepseek-ai/dsh-storage-domain').Domain<any>} deps.core - `maingraph_core`.
   * @param {import('@deepseek-ai/dsh-storage-domain').Domain<any>} deps.run - `maingraph_run`.
   * @param {import('@deepseek-ai/dsh-storage-domain').Domain<any>} deps.focus - `maingraph_focus`.
   */
  constructor({ core, run, focus, now = () => Date.now() }) {
    this.core = core;
    this.run = run;
    this.focus = focus;
    this.now = now;
    /** The execution layer (host/focus.mjs), attached by the composition. */
    this.focusService = undefined;
    /** Resolves the `meta` table (opened with `days`); set by the composition. */
    this.metaTable = undefined;
  }

  // -- tables ---------------------------------------------------------------

  get graphs() { return this.core.table('graphs'); }
  get tasks() { return this.core.table('tasks'); }
  get links() { return this.core.table('task_links'); }
  get executors() { return this.run.table('executors'); }
  get events() { return this.run.table('events'); }
  get slots() { return this.focus.table('slots'); }
  get queueRows() { return this.focus.table('queue_rows'); }
  get people() { return this.focus.table('people'); }
  /** Small key/value facts (e.g. `focus.lastSeen`); see `domains-days.mjs`. */
  get meta() { return this.metaTable?.() ?? undefined; }

  // -- health ---------------------------------------------------------------

  /** Domain status for the page header and the verification script. */
  health() {
    return {
      ok: true,
      domains: [
        { name: 'maingraph_core', graphs: this.graphs.size, tasks: this.tasks.size, links: this.links.size },
        { name: 'maingraph_run', executors: this.executors.size, events: this.events.size },
        {
          name: 'maingraph_focus',
          slots: this.slots.size,
          queueRows: this.queueRows.size,
          next: this.focusService ? this.focusService.queueOf('next').length : 0,
          lastSeen: this.focusService ? this.focusService.seenDay : null,
          people: this.people.size,
        },
      ],
    };
  }

  /**
   * Attach the execution layer and let it run its carry sweep once at start-up
   * (EXECUTION-MODEL §3: 启动 / 打开页面扫描). A sweep failure is logged, never
   * fatal: the graph must stay usable.
   * @param {import('./focus.mjs').FocusService} focusService - the execution layer.
   * @param {{scan?: boolean}} [opts] - whether to sweep now.
   * @returns {Promise<void>} resolves after the sweep.
   */
  async attachFocus(focusService, { scan = true } = {}) {
    this.focusService = focusService;
    if (!scan) return;
    try {
      const result = await focusService.scan();
      if (result.added.length) console.info(`[goal-graph] carry: ${result.added.length} 件收进今天（上次 ${result.from ?? '—'}）`);
    } catch (error) {
      console.warn(`[goal-graph] carry scan failed: ${String(error?.message ?? error)}`);
    }
  }

  /**
   * Read one stored day fact (`meta` table).
   * @param {string} key - e.g. `focus.lastSeen`.
   * @returns {Promise<string|null>} the value or null.
   */
  async storedDay(key) {
    try {
      const row = this.meta?.get(key);
      return typeof row?.value === 'string' ? row.value : null;
    } catch {
      return null;
    }
  }

  /**
   * Store one day fact; storage failures are logged, the in-memory value stays.
   * @param {string} key - e.g. `focus.lastSeen`.
   * @param {string} value - `YYYY-MM-DD`.
   * @returns {Promise<void>} resolves after the write attempt.
   */
  async storeDay(key, value) {
    try {
      if (!this.meta) return;
      await this.meta.put(key, { key, value, updatedAt: this.now() });
    } catch (error) {
      console.warn(`[goal-graph] meta write failed (${key}): ${String(error?.message ?? error)}`);
    }
  }

  // -- graphs ---------------------------------------------------------------

  /**
   * Tasks not yet placed in any graph — the inbox.
   * @returns {object[]} inbox tasks, newest first.
   */
  inboxTasks() {
    return records(this.tasks)
      .filter((task) => task.graphId === null)
      .sort((left, right) => right.createdAt - left.createdAt)
      .map(publicTask);
  }

  /**
   * Place one inbox task into a graph as a new root.
   * @param {string} id - task id.
   * @param {{graphId: string, parentId?: string|null}} input - destination.
   * @returns {Promise<object>} the task.
   */
  async settleTask(id, input) {
    const task = this.requireTask(id);
    if (task.graphId !== null) throw new ApiError('already-placed', '这件事已经有归属');
    const graphId = needString(input, 'graphId');
    this.requireGraph(graphId);
    const parentId = input.parentId ?? null;
    if (parentId !== null && !this.tasks.get(parentId)) throw new ApiError('not-found', '父任务不存在');
    const siblings = this.siblingsOf(graphId, parentId);
    const next = {
      ...task,
      graphId,
      parentId,
      sortKey: between(siblings.at(-1)?.sortKey ?? null, null),
      updatedAt: this.now(),
    };
    await this.tasks.put(id, next);
    await this.appendEvent(id, 'note', { actor: 'human', text: '已安置进图' });
    return publicTask(next);
  }

  /** Every graph, oldest first, with derived counters. */
  listGraphs() {
    const counts = new Map();
    for (const task of this.tasks.entries()) {
      const [, t] = task;
      if (TERMINAL.has(t.status)) continue;
      counts.set(t.graphId, (counts.get(t.graphId) ?? 0) + 1);
    }
    return [...this.graphs.entries()]
      .map(([id, g]) => ({ ...g, openTasks: counts.get(id) ?? 0 }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /**
   * Create a graph.
   * @param {{name: string, kind?: 'goal'|'area'}} input - name and kind.
   * @returns {Promise<object>} the record.
   */
  async createGraph(input) {
    const name = needString(input, 'name', { max: 200 });
    const kind = input.kind === 'area' ? 'area' : 'goal';
    const at = this.now();
    const record = { id: newId(), name, kind, createdAt: at, updatedAt: at, archivedAt: null };
    await this.graphs.put(record.id, record);
    return record;
  }

  /**
   * Rename a graph.
   * @param {string} id - graph id.
   * @param {{name?: string}} input - new name.
   * @returns {Promise<object>} the record.
   */
  async updateGraph(id, input) {
    const graph = this.requireGraph(id);
    const name = input?.name === undefined ? graph.name : needString(input, 'name', { max: 200 });
    const next = { ...graph, name, updatedAt: this.now() };
    await this.graphs.put(id, next);
    return next;
  }

  requireGraph(id) {
    const graph = this.graphs.get(id);
    if (!graph) throw new ApiError('not-found', '图不存在');
    return graph;
  }

  // -- tasks ----------------------------------------------------------------

  /**
   * Sibling list of one parent in a graph, sorted.
   * @param {string} graphId - graph.
   * @param {string|null} parentId - parent, null = graph roots.
   * @returns {object[]} siblings in display order.
   */
  siblingsOf(graphId, parentId) {
    const out = [];
    for (const [, t] of this.tasks.entries()) {
      if (t.graphId === graphId && t.parentId === parentId) out.push(t);
    }
    return out.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  }

  /**
   * Everything the tree view needs in one read: tasks, links, and executors of
   * one graph. Derived facts (`blocked`, progress) stay on the client, which
   * has the same records and recomputes them on every edit.
   * @param {string} graphId - graph.
   * @returns {{tasks: object[], links: object[], executors: object[]}} the board.
   */
  board(graphId) {
    if (!this.graphs.get(graphId)) throw new ApiError('not-found', '图不存在');
    const tasks = this.listTasks(graphId);
    const ids = new Set(tasks.map((task) => task.id));
    /** Newest-first events per task, capped for the tree view. */
    const grouped = {};
    for (const [, event] of this.events.entries()) {
      if (!ids.has(event.taskId)) continue;
      grouped[event.taskId] ??= [];
      if (grouped[event.taskId].length < BOARD_EVENTS_PER_TASK) grouped[event.taskId].push(event);
    }
    for (const list of Object.values(grouped)) list.sort((left, right) => right.at - left.at);
    return {
      tasks,
      links: this.listLinks(graphId),
      executors: records(this.executors).filter((executor) => ids.has(executor.taskId)),
      events: grouped,
    };
  }

  /** Every task of one graph, for the tree view. */
  listTasks(graphId) {
    if (!this.graphs.get(graphId)) throw new ApiError('not-found', '图不存在');
    return [...this.tasks.entries()]
      .filter(([, t]) => t.graphId === graphId)
      .map(([, t]) => publicTask(t));
  }

  /**
   * Create a task under a parent (or at the graph root).
   * @param {{graphId: string, parentId?: string|null, title: string, body?: string,
   *   acceptance?: string, afterTaskId?: string|null}} input - placement and text.
   * @returns {Promise<object>} the record.
   */
  async createTask(input) {
    const graphId = input?.graphId === null ? null : needString(input, 'graphId');
    if (graphId !== null) this.requireGraph(graphId);
    const parentId = input.parentId ?? null;
    if (parentId !== null) {
      const parent = this.tasks.get(parentId);
      if (!parent) throw new ApiError('not-found', '父任务不存在');
      if (parent.graphId !== graphId) throw new ApiError('cross-graph', '父子任务必须在同一张图');
    }
    const title = needString(input, 'title', { max: 500 });
    const siblings = graphId === null ? [] : this.siblingsOf(graphId, parentId);
    let sortKey;
    if (input.afterTaskId) {
      const at = siblings.findIndex((s) => s.id === input.afterTaskId);
      if (at < 0) throw new ApiError('not-found', '同级任务不存在');
      sortKey = between(siblings[at].sortKey, siblings[at + 1]?.sortKey ?? null, 'after');
    } else {
      sortKey = between(siblings.at(-1)?.sortKey ?? null, null);
    }
    const at = this.now();
    const record = {
      id: newId(),
      graphId,
      parentId,
      title,
      body: optString(input, 'body') ?? '',
      acceptance: optString(input, 'acceptance') ?? '',
      status: 'todo',
      conclusion: '',
      parkedAt: null,
      parkReason: '',
      revisitAt: null,
      startAt: null,
      dueAt: null,
      reviewedAt: null,
      sortKey,
      collapsed: false,
      createdAt: at,
      updatedAt: at,
      closedAt: null,
      lastTouchedAt: null,
      touchDays: 0,
      lastOutcomeAt: null,
    };
    await this.tasks.put(record.id, record);
    await this.appendEvent(record.id, 'created', { actor: 'human', at });
    return publicTask(record);
  }

  requireTask(id) {
    const task = this.tasks.get(id);
    if (!task) throw new ApiError('not-found', '任务不存在');
    return task;
  }

  /**
   * Edit text fields, status, and collapse state.
   *
   * Status changes follow the state rules: terminal is final, and leaving
   * `todo` for `doing` (or vice versa) is free. Setting a terminal status also
   * writes a `close` event and closes every open `focus` row of the task.
   * @param {string} id - task id.
   * @param {object} input - partial fields.
   * @returns {Promise<object>} the record.
   */
  async updateTask(id, input) {
    const task = this.requireTask(id);
    const at = this.now();
    const next = { ...task, updatedAt: at };
    for (const field of ['title', 'body', 'acceptance']) {
      if (input?.[field] !== undefined) next[field] = input[field];
    }
    if (input?.title !== undefined) next.title = needString(input, 'title', { max: 500 });
    if (input?.collapsed !== undefined) next.collapsed = Boolean(input.collapsed);
    // The date fields (EXECUTION-MODEL §2.1): `startAt` is also where a `start`
    // slot comes from (§3), so the write happens in the same action as the edit.
    for (const field of ['startAt', 'dueAt', 'revisitAt']) {
      if (input?.[field] === undefined) continue;
      const value = input[field];
      if (value !== null && !Number.isFinite(value)) throw new ApiError('invalid', `字段 ${field} 必须是时间戳或 null`);
      next[field] = value;
    }
    const startChanged = next.startAt !== task.startAt;

    if (input?.status !== undefined) {
      const status = input.status;
      if (!STATUSES.has(status)) throw new ApiError('invalid', '未知状态');
      if (TERMINAL.has(task.status) && status !== task.status) {
        throw new ApiError('terminal', '已完成/已关闭的任务不能回退；重做请新建任务');
      }
      if (!TERMINAL.has(task.status) && TERMINAL.has(status)) {
        next.status = status;
        next.closedAt = at;
        next.conclusion = input.conclusion === undefined ? task.conclusion : String(input.conclusion);
        next.lastOutcomeAt = at;
        await this.tasks.put(id, next);
        await this.appendEvent(id, 'status', { actor: 'human', at, text: status });
        await this.appendEvent(id, 'close', { actor: 'human', at, text: next.conclusion || status });
        await this.focusService?.onTaskClosed(id);
        return publicTask(next);
      }
      if (status !== task.status) {
        next.status = status;
        await this.tasks.put(id, next);
        await this.appendEvent(id, 'status', { actor: 'human', at, text: status });
        if (startChanged) await this.focusService?.onStartAt(id, next.startAt ?? null);
        return publicTask(next);
      }
    }
    await this.tasks.put(id, next);
    if (startChanged) await this.focusService?.onStartAt(id, next.startAt ?? null);
    return publicTask(next);
  }

  /**
   * Re-parent or reorder one task.
   *
   * The task and its new parent must share a graph, and the new parent may not
   * be the task itself or one of its descendants.
   * @param {string} id - task id.
   * @param {{parentId?: string|null, beforeTaskId?: string|null, afterTaskId?: string|null}} input - placement.
   * @returns {Promise<object>} the record.
   */
  async moveTask(id, input) {
    const task = this.requireTask(id);
    const parentId = input?.parentId === undefined ? task.parentId : input.parentId;
    if (parentId !== null) {
      const parent = this.tasks.get(parentId);
      if (!parent) throw new ApiError('not-found', '父任务不存在');
      if (parent.graphId !== task.graphId) throw new ApiError('cross-graph', '父子任务必须在同一张图');
      if (this.isDescendant(parentId, id)) throw new ApiError('cycle', '不能把任务移到自己的子任务下', { cycle: this.pathFrom(parentId) });
    }
    const siblings = this.siblingsOf(task.graphId, parentId).filter((s) => s.id !== id);
    let sortKey;
    if (input?.beforeTaskId) {
      const at = siblings.findIndex((s) => s.id === input.beforeTaskId);
      if (at < 0) throw new ApiError('not-found', '同级任务不存在');
      sortKey = between(siblings[at - 1]?.sortKey ?? null, siblings[at].sortKey, 'before');
    } else if (input?.afterTaskId) {
      const at = siblings.findIndex((s) => s.id === input.afterTaskId);
      if (at < 0) throw new ApiError('not-found', '同级任务不存在');
      sortKey = between(siblings[at].sortKey, siblings[at + 1]?.sortKey ?? null, 'after');
    } else if (parentId !== task.parentId) {
      sortKey = between(siblings.at(-1)?.sortKey ?? null, null);
    } else {
      sortKey = task.sortKey;
    }
    const next = { ...task, parentId, sortKey, updatedAt: this.now() };
    await this.tasks.put(id, next);
    return publicTask(next);
  }

  /** Ancestor chain of a task, root first, excluding the task itself. */
  ancestorsOf(id) {
    const chain = [];
    let cursor = this.tasks.get(id)?.parentId ?? null;
    const guard = new Set([id]);
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      const parent = this.tasks.get(cursor);
      if (!parent) break;
      chain.unshift(parent);
      cursor = parent.parentId;
    }
    return chain;
  }

  pathFrom(id) {
    return [...this.ancestorsOf(id).map((t) => t.title), this.tasks.get(id)?.title ?? id];
  }

  isDescendant(candidateId, ancestorId) {
    if (candidateId === ancestorId) return true;
    return this.ancestorsOf(candidateId).some((t) => t.id === ancestorId);
  }

  /**
   * Delete a task and, when it has children, refuse.
   *
   * Sessions are never touched: only our own records go away (HANDOFF §4.3.7).
   * @param {string} id - task id.
   * @returns {Promise<{deleted: string[]}>} removed task ids (the tree is refused, so one).
   */
  async deleteTask(id) {
    const task = this.requireTask(id);
    if (task.parentId !== null) {
      const siblings = this.siblingsOf(task.graphId, task.parentId);
      if (siblings.some((s) => s.id === id)) { /* still a child */ }
    }
    const children = [...this.tasks.entries()].filter(([, t]) => t.parentId === id);
    if (children.length) throw new ApiError('has-children', '先处理子任务，再删除');
    const links = records(this.links).filter((l) => l.fromTaskId === id || l.toTaskId === id);
    await this.links.deleteMany(links.map((l) => l.id));
    const execs = records(this.executors).filter((e) => e.taskId === id);
    await this.executors.deleteMany(execs.map((e) => e.id));
    const events = records(this.events).filter((e) => e.taskId === id);
    await this.events.deleteMany(events.map((e) => e.id));
    await this.focusService?.onTaskDeleted(id);
    await this.tasks.delete(id);
    return { deleted: [id] };
  }

  // -- dependencies ---------------------------------------------------------

  /** All `depends`/`relates` edges of one graph. */
  listLinks(graphId) {
    return records(this.links).filter((l) => {
      const from = this.tasks.get(l.fromTaskId);
      return from !== undefined && from.graphId === graphId;
    });
  }

  /**
   * Upstream chain of a task through `depends` (transitive), nearest first.
   * @param {string} id - task id.
   * @param {Map<string, string[]>} [upstream] - adjacency cache for repeated walks.
   * @returns {string[]} task ids.
   */
  upstreamOf(id, upstream = this.upstreamAdjacency()) {
    const seen = new Set();
    const order = [];
    const queue = [...(upstream.get(id) ?? [])];
    while (queue.length) {
      const next = queue.shift();
      if (seen.has(next)) continue;
      seen.add(next);
      order.push(next);
      queue.push(...(upstream.get(next) ?? []));
    }
    return order;
  }

  /** taskId → list of tasks it waits for (direct upstream). */
  upstreamAdjacency() {
    const map = new Map();
    for (const link of records(this.links)) {
      if (link.kind !== 'depends') continue;
      const list = map.get(link.fromTaskId) ?? [];
      list.push(link.toTaskId);
      map.set(link.fromTaskId, list);
    }
    return map;
  }

  /** taskId → list of tasks waiting for it (direct downstream). */
  downstreamAdjacency() {
    const map = new Map();
    for (const link of records(this.links)) {
      if (link.kind !== 'depends') continue;
      const list = map.get(link.toTaskId) ?? [];
      list.push(link.fromTaskId);
      map.set(link.toTaskId, list);
    }
    return map;
  }

  /**
   * Add a dependency or relation.
   *
   * `depends(from → to)` means `from` waits for `to`. The edge is refused when
   * it would close a cycle; the path of the existing chain is reported.
   * @param {{fromTaskId: string, toTaskId: string, kind?: 'depends'|'relates'}} input - edge.
   * @returns {Promise<object>} the link.
   */
  async addLink(input) {
    const from = this.requireTask(needString(input, 'fromTaskId'));
    const to = this.requireTask(needString(input, 'toTaskId'));
    const kind = input.kind === 'relates' ? 'relates' : 'depends';
    if (from.id === to.id) throw new ApiError('cycle', '任务不能依赖自己', { cycle: [from.title] });
    if (from.graphId !== to.graphId) throw new ApiError('cross-graph', '依赖两端必须在同一张图');
    const existing = records(this.links).find((l) => l.kind === kind
      && ((l.fromTaskId === from.id && l.toTaskId === to.id)
        || (kind === 'relates' && l.fromTaskId === to.id && l.toTaskId === from.id)));
    if (existing) return existing;
    if (kind === 'depends') {
      // Adding from → to closes a cycle when `to` already waits on `from`.
      if (this.upstreamOf(from.id).includes(to.id) || this.waitsOn(to.id, from.id)) {
        throw new ApiError('cycle', '这会形成环依赖', { cycle: [...this.pathToCycle(to.id, from.id)] });
      }
    }
    const record = { id: newId(), fromTaskId: from.id, toTaskId: to.id, kind, createdAt: this.now() };
    await this.links.put(record.id, record);
    return record;
  }

  /** Whether `candidate` is reachable downstream from `start`. */
  waitsOn(start, candidate) {
    return this.upstreamOf(start).includes(candidate);
  }

  /**
   * Title path that would close a cycle when adding `from → to`.
   * @param {string} toId - the upstream end of the new edge.
   * @param {string} fromId - the downstream end.
   * @returns {string[]} titles walking upstream from `toId` to `fromId`.
   */
  pathToCycle(toId, fromId) {
    const prev = new Map();
    const queue = [toId];
    const seen = new Set([toId]);
    while (queue.length) {
      const current = queue.shift();
      if (current === fromId) break;
      for (const up of this.upstreamAdjacency().get(current) ?? []) {
        if (seen.has(up)) continue;
        seen.add(up);
        prev.set(up, current);
        queue.push(up);
      }
    }
    const chain = [];
    let cursor = fromId;
    while (cursor !== undefined) {
      chain.unshift(this.tasks.get(cursor)?.title ?? cursor);
      if (cursor === toId) break;
      cursor = prev.get(cursor);
    }
    return chain;
  }

  /**
   * Remove one edge by id.
   * @param {string} id - link id.
   * @returns {Promise<{deleted: boolean}>} whether it existed.
   */
  async deleteLink(id) {
    const existed = await this.links.delete(id);
    return { deleted: existed };
  }

  // -- derived facts --------------------------------------------------------

  /** Whether a task waits on an unfinished upstream (`depends`). */
  isBlocked(task) {
    for (const link of records(this.links)) {
      if (link.kind !== 'depends' || link.fromTaskId !== task.id) continue;
      const upstream = this.tasks.get(link.toTaskId);
      if (upstream && upstream.status !== 'done') return true;
    }
    return false;
  }

  /** Leaf progress for one graph: done leaves / (all leaves − dropped leaves). */
  progressOf(graphId) {
    return leafProgress(records(this.tasks).filter((t) => t.graphId === graphId), (id) => this.links.has(id));
  }

  // -- events ---------------------------------------------------------------

  /**
   * Append one event and bump the task's touch-day cache for the
   * day-counting kinds (HANDOFF §4.2).
   * @param {string} taskId - task.
   * @param {string} kind - event kind.
   * @param {{actor?: string, at?: number, refId?: string|null, text?: string|null, payload?: object|null}} [opts] - event fields.
   * @returns {Promise<object>} the stored event.
   */
  async appendEvent(taskId, kind, opts = {}) {
    const at = opts.at ?? this.now();
    const record = {
      id: newId(),
      taskId,
      at,
      day: localDay(at),
      kind,
      actor: opts.actor ?? 'human',
      refId: opts.refId ?? null,
      text: opts.text ?? null,
      payload: opts.payload ?? null,
    };
    await this.events.put(record.id, record);
    if (TOUCH_KINDS.has(kind)) await this.bumpTouch(taskId, record.day, at);
    return record;
  }

  /** Recompute a task's touch cache from its events (`count(distinct day)`). */
  async bumpTouch(taskId, day, at) {
    const task = this.tasks.get(taskId);
    if (!task) return;
    const days = new Set();
    for (const [, e] of this.events.entries()) {
      if (e.taskId === taskId && TOUCH_KINDS.has(e.kind)) days.add(e.day);
    }
    const next = {
      ...task,
      touchDays: days.size,
      lastTouchedAt: at,
      updatedAt: task.updatedAt,
    };
    await this.tasks.put(taskId, next);
    void day;
  }

  /** Timeline of one task, newest first. */
  eventsOf(taskId, limit = 200) {
    return records(this.events)
      .filter((e) => e.taskId === taskId)
      .sort((a, b) => b.at - a.at)
      .slice(0, limit);
  }
}

/**
 * Records of one table as an array. A domain table exposes `entries()`; this
 * helper keeps the call sites reading as set operations.
 * @param {{entries: () => IterableIterator<[string, object]>}} table - domain table handle.
 * @returns {object[]} the stored records.
 */
function records(table) {
  const out = [];
  for (const [, value] of table.entries()) out.push(value);
  return out;
}

/** `[key, record]` pairs of one ordinary table. */
function entriesOf(table) {
  return [...table.entries()];
}

/** Events the tree view keeps per task. */
const BOARD_EVENTS_PER_TASK = 20;

/** Event kinds that count as one "push day" for a task (HANDOFF §4.2). */
const TOUCH_KINDS = new Set(['delegate', 'attach', 'log', 'answer', 'accept', 'reject', 'receipt', 'focus_add']);

/** Shape sent to the client: the record plus derived display facts. */
export function publicTask(t) {
  return { ...t };
}

/** `publicTask` as a method, for callers that hold a service instance anyway. */
Object.assign(GoalGraphService.prototype, { publicTask });

/**
 * Leaf progress of a task set.
 * @param {object[]} tasks - every task of the graph.
 * @param {(id: string) => boolean} hasChildren - whether a task has children.
 * @returns {{done: number, total: number}} done leaves over countable leaves.
 */
export function leafProgress(tasks, hasChildren) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const handled = new Set();
  for (const t of tasks) {
    let cursor = t.parentId;
    const guard = new Set();
    while (cursor && byId.has(cursor) && !guard.has(cursor)) {
      guard.add(cursor);
      handled.add(cursor);
      cursor = byId.get(cursor).parentId;
    }
  }
  let done = 0;
  let total = 0;
  for (const t of tasks) {
    if (handled.has(t.id)) continue;
    if (t.status === 'dropped') continue;
    total += 1;
    if (t.status === 'done') done += 1;
  }
  return { done, total };
}
