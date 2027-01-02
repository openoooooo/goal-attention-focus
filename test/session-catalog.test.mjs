// Client-side session state source (issue #43).
//
// The session bar/rows derive the four primary states (待确认 / 进行中 / 未读 /
// 空闲, with failed as the red variant of 未读) and current labels from DSH's
// subscribed client session catalog + `uiSession:sessionStatus` table. Receipts
// and executor-declared waiting/failed never decide the state; receipt-only rows
// stay in the separate 回执 area outside the four groups. These tests expand the
// real client.js with a tiny React stand-in and mutable fake services, proving:
//   - grouping follows the shared four-state priority (pending > running >
//     failed > unread > idle) with manual labels pinned;
//   - pending / running / unread / failed / rename subscriptions repaint
//     immediately and never trigger another `/sessionbar` host request;
//   - the fixed 3 s host poll is gone: only a minimized plugin-data fallback
//     remains, and a hidden page stays quiet;
//   - missing catalog titles still use the bounded `/sessions/titles` reader
//     with a per-id cache; attach display text follows current labels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

const rawSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => {
  const timer = rawSetTimeout(fn, ms, ...args);
  if (typeof timer?.unref === 'function') timer.unref();
  return timer;
};
const rawSetInterval = globalThis.setInterval;
const recordedIntervals = [];
globalThis.setInterval = (fn, ms, ...args) => {
  recordedIntervals.push({ fn, ms });
  const timer = rawSetInterval(fn, ms, ...args);
  if (typeof timer?.unref === 'function') timer.unref();
  return timer;
};
const tick = () => new Promise((resolve) => rawSetTimeout(resolve, 0));

// ---------------------------------------------------------------------------
// Tiny React stand-in (same shape as test/unread-status.test.mjs).
// ---------------------------------------------------------------------------

function element(type, props, ...children) {
  const rest = { ...(props ?? {}) };
  delete rest.children;
  const flat = children.length === 0 ? props?.children : children.length === 1 ? children[0] : children;
  return { type, props: { ...rest, children: flat } };
}

const depsEqual = (left, right) => Array.isArray(left) && Array.isArray(right)
  && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));

let active = null;

const React = {
  createElement: element,
  Fragment: 'Fragment',
  forwardRef: (render) => ({ $$forwardRef: render }),
  useState(initial) {
    const instance = active;
    const cell = instance.useCell(() => ({ value: typeof initial === 'function' ? initial() : initial }));
    return [cell.value, (next) => {
      const value = typeof next === 'function' ? next(cell.value) : next;
      if (Object.is(value, cell.value)) return;
      cell.value = value;
      instance.dirty = true;
    }];
  },
  useRef(initial) { return active.useCell(() => ({ current: initial })); },
  useMemo(fn, deps) {
    const cell = active.useCell(() => ({ deps: null, value: undefined, ready: false }));
    if (!cell.ready || deps === undefined || !depsEqual(cell.deps, deps)) {
      cell.value = fn();
      cell.deps = deps;
      cell.ready = true;
    }
    return cell.value;
  },
  useCallback(fn, deps) { return React.useMemo(() => fn, deps); },
  useEffect(fn, deps) { active.useCell(() => ({ deps: null, cleanup: null, mounted: false })); active.queueEffect(fn, deps); },
  useLayoutEffect(fn, deps) { React.useEffect(fn, deps); },
  useSyncExternalStore(subscribe, getSnapshot) {
    const cell = active.useCell(() => ({ subscribe: null, getSnapshot: null, off: null, subscribedTo: null }));
    cell.subscribe = subscribe;
    cell.getSnapshot = getSnapshot;
    active.storeCells.add(cell);
    return getSnapshot();
  },
  useContext: () => null,
};

class Rendered {
  constructor(component) {
    this.component = component;
    this.instances = new Map();
    this.effects = [];
    this.storeCells = new Set();
    this.dirty = false;
    this.current = null;
    this.cursor = 0;
    this.tree = null;
    this.render();
  }

  useCell(create) {
    const inst = this.current;
    const index = this.cursor++;
    if (!(index in inst.hooks)) inst.hooks[index] = create();
    return inst.hooks[index];
  }

  queueEffect(fn, deps) {
    const cell = this.current.hooks[this.cursor - 1];
    if (!cell.mounted || deps === undefined || !depsEqual(cell.deps, deps)) {
      cell.deps = deps;
      cell.mounted = true;
      this.effects.push({ cell, fn });
    }
  }

  renderNode(node, path) {
    if (node == null || typeof node === 'boolean') return null;
    if (typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) {
      return node.map((child, index) => this.renderNode(child, `${path}[${child?.props?.key ?? index}]`));
    }
    if (node.type === 'Fragment') return this.renderNode(node.props.children, path);
    if (typeof node.type === 'function' || node.type?.$$forwardRef) {
      let inst = this.instances.get(path);
      if (!inst) {
        inst = { hooks: [] };
        this.instances.set(path, inst);
      }
      const previousActive = active;
      active = this;
      const previousCurrent = this.current;
      const previousCursor = this.cursor;
      this.current = inst;
      this.cursor = 0;
      let output;
      try {
        output = typeof node.type === 'function'
          ? node.type(node.props)
          : node.type.$$forwardRef(node.props, null);
      } finally {
        active = previousActive;
        this.current = previousCurrent;
        this.cursor = previousCursor;
      }
      return this.renderNode(output, `${path}/out`);
    }
    const rendered = this.renderNode(node.props?.children, path);
    return { type: node.type, props: { ...node.props, children: rendered } };
  }

  syncStoreSubscriptions() {
    for (const cell of this.storeCells) {
      if (cell.off && cell.subscribedTo === cell.subscribe) continue;
      if (typeof cell.off === 'function') {
        try { cell.off(); } catch { /* ignore */ }
      }
      cell.subscribedTo = cell.subscribe;
      cell.off = cell.subscribe(() => { this.dirty = true; });
    }
  }

  renderTree() {
    this.effects = [];
    this.storeCells = new Set();
    const tree = this.renderNode({ type: this.component, props: {} }, 'root');
    this.syncStoreSubscriptions();
    return tree;
  }

  runEffects() {
    for (const { cell, fn } of this.effects.splice(0)) {
      if (typeof cell.cleanup === 'function') {
        try { cell.cleanup(); } catch { /* ignore */ }
      }
      const cleanup = fn();
      cell.cleanup = typeof cleanup === 'function' ? cleanup : null;
    }
  }

  render() {
    for (let pass = 0; pass < 60; pass += 1) {
      this.dirty = false;
      this.tree = this.renderTree();
      this.runEffects();
      if (!this.dirty) break;
    }
    return this;
  }

  nodes() {
    const out = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      out.push(node);
      walk(node.props?.children);
    };
    walk(this.tree);
    return out;
  }

  static text(node) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map((child) => Rendered.text(child)).join('');
    return Rendered.text(node.props?.children);
  }

  text(node) { return Rendered.text(node); }

  byTestId(id) { return this.nodes().filter((node) => node.props?.['data-testid'] === id); }

  clickable(pattern) {
    return this.nodes().find((node) => node.type === 'button' && pattern.test(Rendered.text(node)));
  }
}

const within = (root, predicate) => {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) { stack.push(...node); continue; }
    if (predicate(node)) return node;
    if (node.props?.children) stack.push(node.props.children);
  }
  return null;
};

// ---------------------------------------------------------------------------
// Fake DSH services (client session catalog + status table) and host API.
// ---------------------------------------------------------------------------

const respond = (data, extra = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, data, ...extra }),
});

/** Mutable fake of the DSH client `sessions.list` snapshot store. */
function makeCatalog(initial = {}, phase = 'ready') {
  const normalize = (id, value) => ({
    id, displayTitle: id, running: false, blank: false, updatedAt: 1, ...value,
  });
  const byId = Object.fromEntries(Object.entries(initial).map(([id, value]) => [id, normalize(id, value)]));
  let snapshot = { ids: Object.keys(byId), byId, phase, projectionsBySession: {} };
  const listeners = new Set();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  return {
    list: {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
    listenerCount: () => listeners.size,
    set(sessionId, patch) {
      const current = snapshot.byId[sessionId];
      const summary = normalize(sessionId, { ...(current ?? {}), ...patch });
      snapshot = {
        ...snapshot,
        ids: snapshot.ids.includes(sessionId) ? snapshot.ids : [...snapshot.ids, sessionId],
        byId: { ...snapshot.byId, [sessionId]: summary },
      };
      notify();
    },
    remove(sessionId) {
      const byId = { ...snapshot.byId };
      delete byId[sessionId];
      snapshot = { ...snapshot, ids: snapshot.ids.filter((id) => id !== sessionId), byId };
      notify();
    },
    setPhase(nextPhase) {
      snapshot = { ...snapshot, phase: nextPhase };
      notify();
    },
    setProjection(parentId, projection) {
      const next = { ...snapshot.projectionsBySession };
      if (projection === undefined) delete next[parentId];
      else next[parentId] = projection;
      snapshot = { ...snapshot, projectionsBySession: next };
      notify();
    },
  };
}

/** Mutable fake of the real `uiSession:sessionStatus` table. */
function makeSessionStatus(initial = {}) {
  const normalize = (value) => ({
    running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false, ...value,
  });
  let snapshot = new Map(Object.entries(initial).map(([id, value]) => [id, normalize(value)]));
  const listeners = new Set();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    listenerCount: () => listeners.size,
    set(sessionId, patch) {
      const next = new Map(snapshot);
      next.set(sessionId, normalize({ ...(next.get(sessionId) ?? {}), ...patch }));
      snapshot = next;
      for (const listener of [...listeners]) listener();
    },
    remove(sessionId) {
      const next = new Map(snapshot);
      next.delete(sessionId);
      snapshot = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function makeWorld() {
  const now = 1_700_000_000_000;
  const task = (id, title) => ({
    id, graphId: 'g1', title, status: 'todo', parentId: null, sortKey: id, touchDays: 0,
    parkedAt: null, collapsed: false, updatedAt: 1, createdAt: 1,
  });
  const tasks = [
    task('t-run', '进行中任务'),
    task('t-wait', '回执和声明等待任务'),
    task('t-unread', '未读任务'),
    task('t-fail', '失败任务'),
    task('t-pending', '待确认任务'),
    task('t-idle', '空闲任务'),
    task('t-manual', '手动名任务'),
    task('t-auto', '自动标题任务'),
    task('t-orphan', '孤儿会话任务'),
  ];
  const executor = (id, taskId, sessionId, label, state, labelSource = 'manual') => ({
    id, taskId, kind: 'session', sessionId, personId: null, label, labelSource,
    intent: '', state, note: '', orphaned: false, lastActiveAt: now, createdAt: now, updatedAt: now,
  });
  const executors = [
    executor('e-run', 't-run', 's2', '旧自动标签', 'idle', 'title'),
    executor('e-wait', 't-wait', 's3', '回执等待会话', 'waiting'),
    executor('e-unread', 't-unread', 's1', '跑完未读', 'idle'),
    executor('e-fail', 't-fail', 's4', '失败会话', 'idle'),
    executor('e-pending', 't-pending', 's10', '待确认会话', 'idle'),
    executor('e-idle', 't-idle', 's5', '空闲会话', 'idle'),
    executor('e-manual', 't-manual', 's7', '人工写好的名字', 'idle'),
    executor('e-auto', 't-auto', 's8', '旧标签', 'idle', 'title'),
    executor('e-orphan', 't-orphan', 's9', '孤儿旧标签', 'idle', 'title'),
  ];
  const byId = new Map(executors.map((row) => [row.id, row]));
  const barRow = (id, extra = {}) => {
    const row = byId.get(id);
    return {
      ...row,
      displayLabel: row.label,
      taskTitle: tasks.find((item) => item.id === row.taskId).title,
      taskStatus: 'todo',
      graphId: 'g1',
      receipt: null,
      liveRunning: null,
      liveExists: null,
      ...extra,
    };
  };
  return {
    graphId: 'g1',
    graphs: [{ id: 'g1', name: '状态来源测试图', kind: 'goal', createdAt: 1, updatedAt: 1, archivedAt: null }],
    tasks,
    links: [],
    executors,
    todayRows: tasks.map((item, index) => ({
      id: `row-${index}`, taskId: item.id, task: item, order: tasks.length - index, pushed: false, intent: '', source: 'manual',
    })),
    taskEvents: {
      't-auto': [{
        id: 'ev-attach', taskId: 't-auto', kind: 'attach', actor: 'human', at: now, day: '2027-01-01',
        refId: 'e-auto', text: '添加「旧标签」',
      }],
    },
    // Plugin-only /sessionbar shape: mount rows + receipt-only rows; no live reads.
    bar: {
      rows: [
        barRow('e-wait', { receipt: { id: 'r1', at: now, text: '看一下' } }),
        barRow('e-run'),
        barRow('e-unread'),
        barRow('e-fail'),
        barRow('e-pending'),
        barRow('e-idle'),
        barRow('e-manual'),
        barRow('e-auto'),
        barRow('e-orphan'),
      ],
      receipts: [],
    },
    titles: {},
    pendingTitles: [],
    calls: [],
    titleCalls: [],
  };
}

function fakeFetch(world) {
  return async (url, init = {}) => {
    await tick();
    const parsed = new URL(String(url), 'http://127.0.0.1:8050/');
    const path = parsed.pathname.replace(/^\/goal-graph\/api/, '');
    const method = String(init.method ?? 'GET').toUpperCase();
    world.calls.push({ path, method, query: parsed.search });
    if (method === 'GET' && path === '/graphs') return respond(world.graphs);
    if (method === 'GET' && path === `/graphs/${world.graphId}/board`) {
      return respond({
        graph: world.graphs[0], tasks: world.tasks, links: world.links,
        executors: world.executors, events: world.taskEvents,
      });
    }
    if (method === 'GET' && path === '/today') {
      if (parsed.searchParams.has('date')) return respond([]);
      return respond(world.todayRows, { next: [], blocked: [] });
    }
    if (method === 'GET' && path === '/inbox') return respond([]);
    if (method === 'GET' && path === '/workspaces') return respond({ workspaces: [] });
    if (method === 'GET' && path === '/sessions') {
      return respond({ sessions: world.pickerSessions ?? [], workspaces: world.pickerWorkspaces ?? [] });
    }
    if (method === 'GET' && path === '/sessions/titles') {
      const ids = (parsed.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      world.titleCalls.push(ids);
      const titles = Object.fromEntries(ids.filter((id) => typeof world.titles[id] === 'string').map((id) => [id, world.titles[id]]));
      const pending = world.pendingTitles.filter((id) => ids.includes(id));
      return respond({ titles, pending });
    }
    if (method === 'GET' && path === '/sessionbar') return respond(world.bar);
    if (method === 'GET' && /^\/tasks\/[^/]+$/.test(path)) {
      const id = path.split('/').pop();
      return respond({
        task: world.tasks.find((item) => item.id === id),
        events: world.taskEvents?.[id] ?? [],
        ancestors: [], blocked: false, upstream: [],
      });
    }
    if (method === 'GET' && /^\/tasks\/[^/]+$/.test(path)) return respond({ events: [], ancestors: [], blocked: false });
    return respond(null);
  };
}

function makeDocument() {
  const listeners = new Map();
  return {
    baseURI: 'http://127.0.0.1:8050/',
    hidden: false,
    querySelector: () => null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type) { for (const fn of [...(listeners.get(type) ?? [])]) fn(); },
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { append() {} },
  };
}

async function loadPage(world, { catalog = undefined, status = undefined } = {}) {
  let entry = null;
  globalThis.window = { __ModuleLoader__: { load: (value) => { entry = value; } } };
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.fetch = fakeFetch(world);
  globalThis.document = makeDocument();
  new Function('window', 'document', 'globalThis', clientSource)(globalThis.window, globalThis.document, globalThis);
  assert.ok(entry, 'client.js registers itself');
  const module = entry.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  let Page = null;
  const slots = {
    register: (meta, value) => {
      if (meta?.name === 'main') Page = value;
      return () => {};
    },
    inject: (name, fn) => {
      const returned = fn();
      if (name === 'main' && returned?.next) returned.next();
    },
  };
  module.apply({
    slots,
    get: () => null,
    effect: (fn) => { fn(); return () => {}; },
    inject: (deps, fn) => {
      const scope = { uiWorkspace: null };
      if (Array.isArray(deps) && deps.includes('sessions') && catalog) scope.sessions = catalog;
      if (Array.isArray(deps) && deps.includes('uiSession:sessionStatus')) {
        if (status) scope.uiSession = { sessionStatus: status };
      }
      return fn(scope);
    },
  });
  assert.equal(typeof Page, 'function');
  return Page;
}

async function mount(world, options) {
  const Page = await loadPage(world, options);
  const page = new Rendered(Page);
  for (let turn = 0; turn < 30; turn += 1) {
    await tick();
    page.render();
  }
  return page;
}

const settle = async (page, turns = 20) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await tick();
    page.render();
  }
};

const statusSnapshot = () => makeSessionStatus({
  s1: { running: false, completionUnread: true },
  s2: { running: true },
  s3: { running: true },
  s4: { running: false, completionUnread: true, completionFailed: true },
  s5: { running: false },
  s7: { running: false },
  s8: { running: false },
  s10: { pendingInteraction: { kind: 'approval' }, running: true },
});

const catalogSnapshot = () => makeCatalog({
  s1: { title: '跑完未读' },
  s2: { title: '进行中会话', running: true },
  s3: { title: '回执等待会话', running: true },
  s4: { title: '失败会话' },
  s5: { title: '空闲会话' },
  s7: { title: '改名后的标题' },
  s8: { title: '新标题。第二句' },
  s10: { title: '待确认会话', running: true },
});

const sessionbarCalls = (world) => world.calls.filter((call) => call.path === '/sessionbar').length;
const barNode = (page) => page.nodes().find((node) => String(node.props?.className ?? '').includes('gg-bar-sessions'));
const barRow = (page, name) => page.byTestId('gg-srow').find((node) => {
  const label = within(node, (child) => String(child.props?.className ?? '').split(/\s+/).includes('gg-l'));
  return Boolean(label) && page.text(label).startsWith(name);
});
const headingsOf = (page) => {
  const headings = [];
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(collect); return; }
    if (node.type === 'h4') headings.push(page.text(node));
    collect(node.props?.children);
  };
  collect(barNode(page));
  return headings;
};
const todayRowOf = (page, taskId) => page.byTestId('gg-day-row').find((node) => node.props['data-task-id'] === taskId);
const pickerSessionRow = (sessionId, title, extra = {}) => ({
  sessionId, title, displayTitle: title, running: false, blank: false, updatedAt: 10,
  cwd: '/w1', workspaceId: 'w1', workspace: '工作区一', outsideWorkspaces: false,
  workspacePath: '/w1', attachedHere: false, ...extra,
});
const pickerRowOf = (page, sessionId) => page.byTestId('gg-session-row')
  .find((node) => node.props['data-session-id'] === sessionId);
const pickerRowMeta = (page, row) => {
  assert.ok(row, 'picker row is rendered');
  const meta = within(row, (node) => node.props?.className === 'gg-sr-meta');
  assert.ok(meta, 'picker row has the status/workspace meta line');
  return page.text(meta);
};
async function openAddExecutorModal(page, taskId) {
  within(todayRowOf(page, taskId), (node) => node.props?.className === 'gg-day-main').props.onClick();
  await settle(page);
  const add = page.byTestId('gg-add-executor')[0];
  assert.ok(add, 'task drawer offers 添加执行者');
  add.props.onClick();
  await settle(page, 30);
  assert.ok(page.byTestId('gg-add-executor-modal')[0], 'add-executor modal opens');
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('initial bar derives live four states and labels from the client catalog + status table', async () => {
  recordedIntervals.length = 0;
  const world = makeWorld();
  const catalog = catalogSnapshot();
  const status = statusSnapshot();
  const page = await mount(world, { catalog, status });

  assert.equal(sessionbarCalls(world), 1, 'one plugin-data read on mount, no polling burst');
  assert.equal(catalog.listenerCount(), 1, 'Page subscribed to the DSH client session catalog');
  assert.equal(status.listenerCount(), 1, 'Page subscribed to the DSH session status table');
  assert.deepEqual(headingsOf(page), ['待确认 · 1', '进行中 · 2', '未读 · 2', '空闲 · 4']);
  assert.equal(page.text(page.byTestId('gg-session-summary')[0]), '1 待确认 · 2 进行中 · 2 未读 · 4 空闲');

  // 待确认 comes from DSH pendingInteraction and outranks running.
  const pendingRow = barRow(page, '待确认会话');
  assert.ok(pendingRow, 'pending row is in the bar');
  assert.equal(pendingRow.props['data-group'], 'pending');
  assert.equal(pendingRow.props['data-state'], 'pending');
  assert.match(page.text(pendingRow), /回答/);
  // 进行中 comes from the client catalog/status table.
  const runningRow = barRow(page, '进行中会话');
  assert.ok(runningRow, 'auto label follows the catalog title');
  assert.equal(runningRow.props['data-group'], 'running');
  // Receipt + declared waiting never beat the true DSH state (running here).
  const waitingRow = barRow(page, '回执等待会话');
  assert.equal(waitingRow.props['data-group'], 'running');
  assert.equal(waitingRow.props['data-state'], 'running');
  assert.match(page.text(waitingRow), /有回执/);
  assert.match(page.text(waitingRow), /看结果/);
  // Unread/failed is 未读 (failed is the red variant of the same group); manual label stays pinned.
  const unreadRow = barRow(page, '跑完未读');
  assert.equal(unreadRow.props['data-group'], 'unread');
  const failedRow = barRow(page, '失败会话');
  assert.equal(failedRow.props['data-group'], 'unread');
  assert.equal(failedRow.props['data-state'], 'failed');
  assert.match(failedRow.props.className, /(^|\s)failed(\s|$)/);
  assert.match(page.text(failedRow), /失败/);
  const manualRow = barRow(page, '人工写好的名字');
  assert.equal(manualRow.props['data-group'], 'idle');
  assert.equal(page.text(manualRow).includes('改名后的标题'), false, 'manual label is never overwritten');
  const autoRow = barRow(page, '新标题');
  assert.ok(autoRow, 'auto label folds the catalog title to its first sentence');
  assert.equal(autoRow.props['data-group'], 'idle');
  const orphanRow = barRow(page, '孤儿旧标签');
  assert.ok(orphanRow, 'an orphaned session keeps its stored label');
  assert.equal(orphanRow.props['data-group'], 'idle');

  // Today chips/tags use the same derived states and labels.
  assert.equal(page.text(statusOf(page, todayRowOf(page, 't-unread'))), '跑完未读 · 未读');
  assert.equal(statusOf(page, todayRowOf(page, 't-run')).props['data-group'], 'running');
  assert.equal(page.text(statusOf(page, todayRowOf(page, 't-wait'))), '回执等待会话 · 进行中');
  assert.equal(page.text(statusOf(page, todayRowOf(page, 't-pending'))), '待确认会话 · 待确认');
  assert.equal(statusOf(page, todayRowOf(page, 't-pending')).props['data-group'], 'pending');
  assert.equal(within(todayRowOf(page, 't-pending'), (node) => node.props?.['data-testid'] === 'gg-day-pending') !== null, true);
  assert.equal(page.text(statusOf(page, todayRowOf(page, 't-fail'))), '失败会话 · 失败');
  assert.equal(statusOf(page, todayRowOf(page, 't-fail')).props['data-group'], 'unread');
  assert.equal(statusOf(page, todayRowOf(page, 't-fail')).props['data-state'], 'failed');
  assert.equal(page.text(within(todayRowOf(page, 't-auto'), (node) => node.props?.['data-testid'] === 'gg-exec-status')), '新标题 · 空闲');
  const failedTag = within(todayRowOf(page, 't-fail'), (node) => node.props?.['data-testid'] === 'gg-day-unread');
  assert.ok(failedTag);
  assert.equal(failedTag.props.title, '跑完还没看，最近一次执行失败');
  assert.equal(within(todayRowOf(page, 't-unread'), (node) => node.props?.['data-testid'] === 'gg-day-unread') !== null, true);

  // The old fixed 3 s host poll is gone; only the slow plugin-data fallback remains.
  assert.equal(recordedIntervals.some((entry) => entry.ms === 3000), false, 'no fixed 3 s poll');
  assert.equal(recordedIntervals.some((entry) => entry.ms === 30_000), true, 'the minimized plugin-data fallback remains');
});

function statusOf(page, rowNode) {
  return within(rowNode, (node) => node.props?.['data-testid'] === 'gg-exec-status');
}

test('catalog and status subscriptions repaint running/unread/failed/pending immediately without another /sessionbar read', async () => {
  const world = makeWorld();
  const catalog = catalogSnapshot();
  const status = statusSnapshot();
  const page = await mount(world, { catalog, status });
  const initialCalls = sessionbarCalls(world);

  // Catalog running change (running -> idle).
  catalog.set('s2', { running: false });
  status.set('s2', { running: false });
  assert.equal(page.dirty, true);
  page.render();
  assert.equal(barRow(page, '进行中会话').props['data-group'], 'idle');
  assert.equal(headingsOf(page).some((heading) => heading === '进行中 · 1'), true, 's3 is still running');
  assert.equal(sessionbarCalls(world), initialCalls, 'live running never asks the host');

  // Status table running bit is preferred over the catalog summary (as in dsh-better-workspace).
  status.set('s5', { running: true });
  assert.equal(page.dirty, true);
  page.render();
  assert.equal(headingsOf(page).some((heading) => heading === '进行中 · 2'), true);
  assert.equal(barRow(page, '空闲会话').props['data-group'], 'running');
  status.set('s5', { running: false });
  page.render();
  assert.equal(barRow(page, '空闲会话').props['data-group'], 'idle');

  // Pending interaction appears -> 待确认 leads the bar; disappearing returns to running.
  status.set('s2', { running: true, pendingInteraction: { kind: 'question' } });
  page.render();
  assert.equal(headingsOf(page)[0], '待确认 · 2');
  assert.equal(barRow(page, '进行中会话').props['data-group'], 'pending');
  assert.equal(barRow(page, '进行中会话').props['data-state'], 'pending');
  status.set('s2', { running: true, pendingInteraction: undefined });
  page.render();
  assert.equal(barRow(page, '进行中会话').props['data-group'], 'running');
  assert.equal(headingsOf(page)[0], '待确认 · 1');

  // Unread completion acknowledged -> 未读 disappears without a host read.
  status.set('s1', { completionUnread: false });
  page.render();
  assert.equal(page.text(statusOf(page, todayRowOf(page, 't-unread'))), '跑完未读 · 空闲');
  assert.equal(within(todayRowOf(page, 't-unread'), (node) => node.props?.['data-testid'] === 'gg-day-unread'), null);
  assert.equal(barRow(page, '跑完未读').props['data-group'], 'idle');

  // Failure flag updates the 未读 tooltip and red variant; removing unread clears it.
  status.set('s1', { completionUnread: true, completionFailed: true });
  page.render();
  assert.equal(within(todayRowOf(page, 't-unread'), (node) => node.props?.['data-testid'] === 'gg-day-unread').props.title,
    '跑完还没看，最近一次执行失败');
  assert.equal(barRow(page, '跑完未读').props['data-state'], 'failed');
  assert.equal(barRow(page, '跑完未读').props['data-group'], 'unread');
  status.set('s1', { completionUnread: false, completionFailed: false });
  page.render();
  assert.equal(within(todayRowOf(page, 't-unread'), (node) => node.props?.['data-testid'] === 'gg-day-unread'), null);

  // Session removed from the catalog and status table: orphaned, idle, stored label kept.
  catalog.remove('s2');
  status.remove('s2');
  page.render();
  assert.equal(barRow(page, '旧自动标签').props['data-group'], 'idle');
  assert.equal(barRow(page, '旧自动标签') !== undefined, true);
  assert.equal(sessionbarCalls(world), initialCalls, 'zero host reads for any live state change');
});

test('catalog renames follow on the bar, today chip and timeline attach text while manual labels stay pinned', async () => {
  const world = makeWorld();
  const catalog = catalogSnapshot();
  const status = statusSnapshot();
  const page = await mount(world, { catalog, status });

  catalog.set('s8', { title: '新的会话标题。后面一句' });
  assert.equal(page.dirty, true);
  page.render();
  assert.ok(barRow(page, '新的会话标题'), 'bar row follows the new catalog title');
  assert.equal(barRow(page, '旧标签'), undefined, 'old auto label is replaced');
  assert.equal(page.text(within(todayRowOf(page, 't-auto'), (node) => node.props?.['data-testid'] === 'gg-exec-status')),
    '新的会话标题 · 空闲', 'today chip follows the rename');

  // Open the drawer: its attach event renders the read-time displayText.
  within(todayRowOf(page, 't-auto'), (node) => node.props?.className === 'gg-day-main').props.onClick();
  await settle(page);
  const drawer = page.byTestId('gg-drawer')[0];
  assert.ok(drawer, 'drawer opens');
  assert.ok(page.text(drawer).includes('添加「新的会话标题」'), 'attach display text follows the current label');
  assert.equal(page.text(drawer).includes('添加「旧标签」'), false);

  // Close the drawer (the bar stays scoped to its task while open).
  page.nodes().find((node) => node.type === 'button' && node.props?.['aria-label'] === '关闭')?.props.onClick();
  page.render();
  // Manual label survives another rename.
  catalog.set('s7', { title: '又改了一个标题' });
  page.render();
  assert.ok(barRow(page, '人工写好的名字'));
  assert.equal(barRow(page, '又改了一个标题'), undefined);
});

test('a mounted session without a catalog title uses the bounded /sessions/titles fallback once and caches it', async () => {
  const world = makeWorld();
  world.executors = [world.executors.find((row) => row.id === 'e-auto'), world.executors.find((row) => row.id === 'e-manual')];
  world.tasks = world.tasks.filter((task) => task.id === 't-auto' || task.id === 't-manual');
  world.todayRows = world.todayRows.filter((row) => row.taskId === 't-auto' || row.taskId === 't-manual');
  world.bar = {
    rows: [
      { ...world.executors[0], displayLabel: '旧标签', taskTitle: '自动标题任务', taskStatus: 'todo', graphId: 'g1', receipt: null, liveRunning: null, liveExists: null },
      { ...world.executors[1], displayLabel: '人工写好的名字', taskTitle: '手动名任务', taskStatus: 'todo', graphId: 'g1', receipt: null, liveRunning: null, liveExists: null },
    ],
    receipts: [],
  };
  world.titles = { s8: '日志标题。后一句' };
  const catalog = makeCatalog({
    s8: { title: undefined, displayTitle: 'gg-workspace-test', running: false },
    s7: { title: undefined, displayTitle: 'gg-workspace-test', running: false },
  });
  const status = makeSessionStatus({ s8: {}, s7: {} });
  const page = await mount(world, { catalog, status });

  assert.equal(world.titleCalls.length, 1, 'one bounded title read for the auto-labelled session');
  assert.deepEqual(world.titleCalls[0], ['s8'], 'manual labels and titled catalog sessions are not asked');
  assert.ok(barRow(page, '日志标题'), 'the bounded title becomes the display label');
  assert.ok(barRow(page, '人工写好的名字'), 'manual label stays');
  assert.equal(world.titleCalls.length, 1);

  // Another catalog change within the TTL does not re-ask.
  catalog.set('s8', { updatedAt: 2 });
  page.render();
  await settle(page, 5);
  assert.equal(world.titleCalls.length, 1, 'the title cache prevents repeated reads');
  assert.equal(sessionbarCalls(world), 1, 'the title fallback does not poll /sessionbar');
});

test('the minimized plugin-data fallback refreshes receipt/mount data and pauses while hidden', async () => {
  recordedIntervals.length = 0;
  const world = makeWorld();
  const catalog = catalogSnapshot();
  const status = statusSnapshot();
  const page = await mount(world, { catalog, status });
  const initialCalls = sessionbarCalls(world);
  const initialHeadings = headingsOf(page);
  const interval = recordedIntervals.find((entry) => entry.ms === 30_000);
  assert.ok(interval, 'plugin-data fallback interval exists');

  // New receipt on a mounted row + a receipt-only row: the slow fallback picks
  // both up; the mounted row keeps its true state and the receipt-only row sits
  // in the separate 回执 area, outside the four groups and counts.
  world.bar = {
    rows: world.bar.rows.map((row) => (row.taskId === 't-run'
      ? { ...row, receipt: { id: 'r2', at: 1, text: '新回执' } }
      : row)),
    receipts: [{
      id: 'receipt:t-receipt', taskId: 't-receipt', kind: 'session', sessionId: null, personId: null,
      label: '回执 · 只有回执的任务', intent: '', state: 'idle', note: '', orphaned: false,
      liveRunning: null, liveExists: null, lastActiveAt: 1, createdAt: 1, updatedAt: 1,
      taskTitle: '只有回执的任务', taskStatus: 'todo', graphId: 'g1',
      receipt: { id: 'r3', at: 1, text: '独立回执' },
    }],
  };
  const todayCallsBefore = world.calls.filter((call) => call.path === '/today').length;
  interval.fn();
  await settle(page, 8);
  assert.equal(sessionbarCalls(world), initialCalls + 1, 'the fallback refreshes only the plugin bar');
  assert.equal(world.calls.filter((call) => call.path === '/today').length, todayCallsBefore, 'no full page refresh');
  assert.deepEqual(headingsOf(page), [...initialHeadings, '回执 · 1']);
  assert.equal(barRow(page, '进行中会话').props['data-group'], 'running',
    'a receipt never moves a mounted row out of its true state');
  assert.match(page.text(barRow(page, '进行中会话')), /有回执/);
  assert.match(page.text(barRow(page, '进行中会话')), /看结果/);
  const receiptRow = page.byTestId('gg-srow-receipt')[0];
  assert.ok(receiptRow, 'receipt-only row renders in its own area');
  assert.equal(receiptRow.props['data-group'], undefined, 'a receipt-only row is never a primary state');
  assert.match(page.text(receiptRow), /回执 · 只有回执的任务/);
  assert.match(page.text(receiptRow), /待判断回执/);
  assert.match(page.text(receiptRow), /看结果/);
  assert.equal(page.text(page.byTestId('gg-session-summary')[0]), '1 待确认 · 2 进行中 · 2 未读 · 4 空闲',
    'the receipt-only row is not counted in the four states');
  const barCount = page.nodes().find((node) => String(node.props?.className ?? '').split(/\s+/).includes('gg-sc'));
  assert.equal(page.text(barCount), '9', 'the bar total stays the four-state session count');
  // The receipt-only row is reachable: clicking it opens its task.
  receiptRow.props.onClick();
  await settle(page);
  assert.ok(world.calls.some((call) => call.path === '/tasks/t-receipt'), '看结果 / row click opens the task');

  // Hidden page does not poll; becoming visible catches up immediately.
  document.hidden = true;
  interval.fn();
  await settle(page, 4);
  assert.equal(sessionbarCalls(world), initialCalls + 1, 'a hidden page stays quiet');
  document.hidden = false;
  document.dispatch('visibilitychange');
  await settle(page, 8);
  assert.equal(sessionbarCalls(world), initialCalls + 2, 'becoming visible catches up');
});

test('without the status table the client catalog still drives live running', async () => {
  const world = makeWorld();
  const catalog = catalogSnapshot();
  const page = await mount(world, { catalog, status: null });
  assert.deepEqual(headingsOf(page), ['进行中 · 3', '空闲 · 6']);
  assert.equal(barRow(page, '进行中会话').props['data-group'], 'running');
  assert.equal(barRow(page, '待确认会话').props['data-group'], 'running', 'no status table -> no pending, running from the catalog');
  catalog.set('s2', { running: false });
  page.render();
  assert.equal(barRow(page, '进行中会话').props['data-group'], 'idle');
  assert.equal(headingsOf(page)[0], '进行中 · 2');
  assert.equal(sessionbarCalls(world), 1);
});

test('a running direct subagent shows the parent as 进行中 on bar, today, drawer, chain and deps', async () => {
  const world = makeWorld();
  const catalog = catalogSnapshot();
  const status = statusSnapshot();
  const page = await mount(world, { catalog, status });
  const initialCalls = sessionbarCalls(world);
  assert.equal(barRow(page, '空闲会话').props['data-group'], 'idle');
  assert.equal(statusOf(page, todayRowOf(page, 't-idle')).props['data-group'], 'idle');

  // Same input as DSH Workspace: parent idle, direct subagent child running.
  status.set('sub-child', { running: true });
  catalog.setProjection('s5', { values: { subagentCatalog: [{ id: 'sub-child' }] } });
  assert.equal(page.dirty, true, 'status/catalog subscriptions repaint the page');
  page.render();

  assert.equal(barRow(page, '空闲会话').props['data-group'], 'running');
  assert.equal(barRow(page, '空闲会话').props['data-state'], 'running');
  assert.equal(headingsOf(page).some((heading) => heading === '进行中 · 3'), true);
  assert.equal(headingsOf(page).some((heading) => heading === '空闲 · 3'), true);
  assert.equal(page.text(statusOf(page, todayRowOf(page, 't-idle'))), '空闲会话 · 进行中');
  assert.equal(statusOf(page, todayRowOf(page, 't-idle')).props['data-group'], 'running');
  assert.equal(sessionbarCalls(world), initialCalls, 'a live child update never re-reads the host');

  // Task drawer row uses the same shared state.
  within(todayRowOf(page, 't-idle'), (node) => node.props?.className === 'gg-day-main').props.onClick();
  await settle(page);
  const drawer = page.byTestId('gg-drawer')[0];
  assert.ok(drawer, 'drawer opens');
  const execRow = within(drawer, (node) => node.props?.['data-executor-id'] === 'e-idle');
  assert.ok(execRow, 'drawer renders the mounted executor');
  const drawerStatus = within(execRow, (node) => node.props?.['data-testid'] === 'gg-exec-status');
  assert.equal(page.text(drawerStatus), '进行中');
  assert.equal(drawerStatus.props['data-group'], 'running');
  page.nodes().find((node) => node.type === 'button' && node.props?.['aria-label'] === '关闭')?.props.onClick();
  page.render();

  // Dependency chain uses the same shared state.
  const depsTab = page.clickable(/^依赖$/);
  assert.ok(depsTab, '依赖 tab is rendered');
  depsTab.props.onClick();
  page.render();
  const depItem = page.byTestId('gg-dep-item').find((node) => node.props['data-task-id'] === 't-idle');
  assert.ok(depItem, 'dependency list renders t-idle');
  depItem.props.onClick();
  page.render();
  const chainStatusFor = (name) => {
    const kv = page.nodes().find((node) => String(node.props?.className ?? '').split(/\s+/).includes('gg-kv')
      && page.text(node).includes(name));
    assert.ok(kv, `deps chain row for ${name} is rendered`);
    return within(kv, (node) => node.props?.['data-testid'] === 'gg-exec-status');
  };
  assert.equal(page.text(chainStatusFor('空闲会话')), '进行中');
  assert.equal(chainStatusFor('空闲会话').props['data-group'], 'running');

  // The child stops -> the chain, bar and today chip all return to 空闲 immediately.
  status.set('sub-child', { running: false });
  page.render();
  assert.equal(page.text(chainStatusFor('空闲会话')), '空闲');
  assert.equal(chainStatusFor('空闲会话').props['data-group'], 'idle');
  const todayTab = page.nodes().find((node) => node.type === 'button' && node.props?.role === 'tab'
    && /今日/.test(page.text(node)));
  assert.ok(todayTab, '今日 tab is rendered');
  todayTab.props.onClick();
  page.render();
  assert.equal(barRow(page, '空闲会话').props['data-group'], 'idle');
  assert.equal(statusOf(page, todayRowOf(page, 't-idle')).props['data-group'], 'idle');
  assert.equal(sessionbarCalls(world), initialCalls, 'zero host reads across live child state changes');
});

test('add-executor picker rows use the shared live primary state, including a running direct subagent', async () => {
  const world = makeWorld();
  world.pickerWorkspaces = [
    { id: 'w1', title: '工作区一', path: '/w1' },
    { id: 'w2', title: '工作区二', path: '/w2' },
  ];
  world.pickerSessions = [
    pickerSessionRow('s10', '待确认候选'),
    pickerSessionRow('s2', '自身运行候选', { running: true }),
    pickerSessionRow('s4', '失败候选'),
    pickerSessionRow('s1', '未读候选'),
    pickerSessionRow('s5', '子Agent运行候选'),
    pickerSessionRow('s8', '实时空闲候选', { running: true }),
    pickerSessionRow('s7', '空闲候选'),
    pickerSessionRow('host-run', '无实时数据运行候选', { running: true }),
    pickerSessionRow('host-idle', '无实时数据空闲候选'),
    pickerSessionRow('attached-1', '已挂载候选', {
      workspaceId: 'w2', workspace: '工作区二', workspacePath: '/w2', attachedHere: true,
    }),
  ];
  const catalog = catalogSnapshot();
  const status = statusSnapshot();
  const page = await mount(world, { catalog, status });
  const sessionCalls = () => world.calls.filter((call) => call.path === '/sessions').length;
  const callsBefore = sessionCalls();
  await openAddExecutorModal(page, 't-idle');
  assert.equal(sessionCalls(), callsBefore + 1, 'the picker still reads /sessions once');

  // Same four-state priority and labels as the main bar / today / drawer / chain.
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's10')), '待确认 · 工作区一');
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's2')), '进行中 · 工作区一');
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's4')), '失败 · 工作区一');
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's1')), '未读 · 工作区一');
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's5')), '空闲 · 工作区一');
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's8')), '空闲 · 工作区一',
    'live catalog/status data decides the state over the host running bit');
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's7')), '空闲 · 工作区一');
  // Sessions absent from catalog and status table keep the old host fallback.
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 'host-run')), '进行中 · 工作区一');
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 'host-idle')), '空闲 · 工作区一');

  // Parent idle, direct subagent running: subscribed status/catalog repaint the
  // candidate row immediately, exactly like the bar/today chip (#54/#57).
  status.set('sub-child', { running: true });
  catalog.setProjection('s5', { values: { subagentCatalog: [{ id: 'sub-child' }] } });
  assert.equal(page.dirty, true, 'the page stays subscribed to the live tables');
  page.render();
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's5')), '进行中 · 工作区一');
  status.set('sub-child', { running: false });
  page.render();
  assert.equal(pickerRowMeta(page, pickerRowOf(page, 's5')), '空闲 · 工作区一');
  assert.equal(sessionCalls(), callsBefore + 1, 'live state changes never re-read /sessions');
  assert.equal(sessionbarCalls(world), 1, 'no extra bar poll is introduced');

  // Selection, attached marking and filters are unchanged.
  assert.equal(pickerRowOf(page, 's10').props['aria-selected'], 'true', 'first addable session preselects as before');
  pickerRowOf(page, 's5').props.onClick();
  page.render();
  assert.equal(pickerRowOf(page, 's5').props['aria-selected'], 'true');
  assert.equal(pickerRowOf(page, 's10').props['aria-selected'], 'false');
  const attached = pickerRowOf(page, 'attached-1');
  assert.equal(attached.props.disabled, true);
  assert.match(page.text(attached), /已在这件事上/);

  page.byTestId('gg-session-search')[0].props.onChange({ target: { value: '子Agent' } });
  page.render();
  assert.deepEqual(page.byTestId('gg-session-row').map((node) => node.props['data-session-id']), ['s5']);
  page.byTestId('gg-session-search')[0].props.onChange({ target: { value: '' } });
  page.render();

  page.byTestId('gg-session-workspace')[0].props.onChange({ target: { value: 'w2' } });
  page.render();
  const filteredIds = page.byTestId('gg-session-row').map((node) => node.props['data-session-id']);
  assert.equal(filteredIds.includes('attached-1'), true, 'workspace filter keeps the matching row');
  assert.equal(filteredIds.includes('s5'), true, 'the selected row stays pinned when filtered out');
  assert.equal(filteredIds.includes('s7'), false, 'other workspaces are filtered out');
});

test('add-executor picker keeps the host running fallback when live DSH data is missing or not ready', async () => {
  const world = makeWorld();
  world.pickerSessions = [
    pickerSessionRow('host-run', '运行候选', { running: true }),
    pickerSessionRow('host-idle', '空闲候选'),
  ];

  // Both optional DSH services absent (a profile without status/catalog).
  const noServices = await mount(world, { catalog: null, status: null });
  await openAddExecutorModal(noServices, 't-idle');
  assert.equal(pickerRowMeta(noServices, pickerRowOf(noServices, 'host-run')), '进行中 · 工作区一');
  assert.equal(pickerRowMeta(noServices, pickerRowOf(noServices, 'host-idle')), '空闲 · 工作区一');

  // Catalog present but still not ready: live data is unavailable, no throw.
  const unreadyCatalog = makeCatalog({}, 'pending');
  const notReady = await mount(world, { catalog: unreadyCatalog, status: null });
  await openAddExecutorModal(notReady, 't-idle');
  assert.equal(pickerRowMeta(notReady, pickerRowOf(notReady, 'host-run')), '进行中 · 工作区一');
  assert.equal(pickerRowMeta(notReady, pickerRowOf(notReady, 'host-idle')), '空闲 · 工作区一');
});
