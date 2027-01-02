// Sidebar footer 「今日任务」 card (issue #46):
//   - the Host `/sidebar-today` snapshot carries plugin-owned today data only
//     (order, titles, session executors) and never reads DSH sessions/titles;
//   - the client model: session primary state priority, task aggregate state,
//     counts, tooltips, no-session, human exclusion, catalog title resolution;
//   - the real TodayFooterCard component over a tiny React stand-in: default
//     collapsed/expand, badges and tooltips, the single-level popover above the
//     card, switching/closing (close, outside, Escape, collapse), session open
//     through uiWorkspace.openSession, 当前 marker, live status/catalog updates
//     without another host read, and the collapsed rail chip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const { GoalGraphService } = await import('../host/service.mjs');
const { FocusService } = await import('../host/focus.mjs');
const { ExecutorService } = await import('../host/executors.mjs');
const { SidebarToday } = await import('../host/sidebar-today.mjs');
const { createApiHandler } = await import('../host/routes.mjs');
const { fakeDomains } = await import('./fake-domain.mjs');

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const realFetch = globalThis.fetch;

const rawSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => {
  const timer = rawSetTimeout(fn, ms, ...args);
  if (typeof timer?.unref === 'function') timer.unref();
  return timer;
};
const recordedIntervals = [];
const rawSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...args) => {
  recordedIntervals.push({ fn, ms });
  const timer = rawSetInterval(fn, ms, ...args);
  if (typeof timer?.unref === 'function') timer.unref();
  return timer;
};
const tick = () => new Promise((resolve) => rawSetTimeout(resolve, 0));

// ---------------------------------------------------------------------------
// Host snapshot (/sidebar-today)
// ---------------------------------------------------------------------------

async function makeHost(day = '2027-01-01', options = {}) {
  let clock = 1_800_000_000_000;
  const now = () => (clock += 1000);
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now });
  service.metaTable = () => domains.days.table('meta');
  const at = { day };
  const focus = new FocusService(service, { today: () => at.day, now });
  await service.attachFocus(focus);
  const reads = { sessions: 0, live: 0, titles: 0 };
  const executors = new ExecutorService(service, {
    listSessions: async () => { reads.sessions += 1; throw new Error('snapshot must not read the session list'); },
    listLiveSessions: async () => { reads.live += 1; throw new Error('snapshot must not read live sessions'); },
    listWorkspaces: () => [],
    listArchivedSessionIds: options.listArchivedSessionIds,
    titlesFor: async () => { reads.titles += 1; throw new Error('snapshot must not read titles'); },
  });
  const sidebarToday = new SidebarToday(executors, focus);
  const graph = await service.createGraph({ name: 'G' });
  let seq = 0;
  /** Seed one mount directly in the plugin's own table (no DSH reads). */
  const putExecutor = async (taskId, fields) => {
    seq += 1;
    const record = {
      id: `e${seq}`, taskId, kind: 'session', sessionId: null, personId: null, label: '',
      labelSource: 'title', intent: '', state: 'idle', note: '', orphaned: false,
      lastActiveAt: null, createdAt: seq, updatedAt: seq, ...fields,
    };
    await service.executors.put(record.id, record);
    return record;
  };
  return { service, focus, executors, sidebarToday, reads, graph, at, putExecutor };
}

test('host snapshot: today order, task titles, session-only executors, no DSH session/title reads', async () => {
  const host = await makeHost();
  const a = await host.service.createTask({ graphId: host.graph.id, title: '甲任务' });
  const b = await host.service.createTask({ graphId: host.graph.id, title: '乙任务' });
  const c = await host.service.createTask({ graphId: host.graph.id, title: '丙任务无会话' });
  await host.focus.add({ taskId: a.id });
  await host.focus.add({ taskId: b.id });
  await host.focus.add({ taskId: c.id });
  // Put 丙 first in today's order (order bigger = earlier).
  await host.focus.move(c.id, { date: '2027-01-01', position: 1 });
  // Mounts on 甲: two session executors, one human, one malformed session without an id.
  await host.putExecutor(a.id, { sessionId: 's1', label: '自动名', labelSource: 'title' });
  await host.putExecutor(a.id, { sessionId: 's2', label: '手写名', labelSource: 'manual' });
  await host.putExecutor(a.id, { kind: 'human', sessionId: null, label: '小王', labelSource: 'manual' });
  await host.putExecutor(a.id, { kind: 'session', sessionId: '', label: '无会话' });
  // An executor on a task not in today is not listed either.
  const outside = await host.service.createTask({ graphId: host.graph.id, title: '今天之外' });
  await host.putExecutor(outside.id, { sessionId: 's9', label: '外' });

  const snapshot = await host.sidebarToday.snapshot();
  const expectedRows = await host.focus.list();
  const expectedOrder = expectedRows.map((row) => row.task.id);
  assert.equal(snapshot.date, '2027-01-01');
  assert.deepEqual(snapshot.tasks.map((task) => task.taskId), expectedOrder, 'keeps GET /today order');
  assert.deepEqual(snapshot.tasks.map((task) => task.title), expectedRows.map((row) => row.task.title));
  const byTask = new Map(snapshot.tasks.map((task) => [task.taskId, task]));
  assert.deepEqual(byTask.get(c.id).executors, [], 'a today task without mounts still shows');
  assert.deepEqual(byTask.get(b.id).executors, []);
  assert.deepEqual(byTask.get(a.id).executors.map((executor) => ({
    id: executor.id, kind: executor.kind, sessionId: executor.sessionId,
    label: executor.label, labelSource: executor.labelSource,
  })), [
    { id: 'e1', kind: 'session', sessionId: 's1', label: '自动名', labelSource: 'title' },
    { id: 'e2', kind: 'session', sessionId: 's2', label: '手写名', labelSource: 'manual' },
  ]);
  assert.deepEqual(host.reads, { sessions: 0, live: 0, titles: 0 }, 'no host session-list/title/live read');
});

test('host snapshot sweeps earlier unfinished days like GET /today, and the route serves it', async () => {
  const host = await makeHost('2027-01-01');
  const carried = await host.service.createTask({ graphId: host.graph.id, title: '昨天没做完' });
  await host.focus.add({ taskId: carried.id });
  // Reopen on the next day with a fresh FocusService (same stored watermark).
  host.at.day = '2027-01-02';
  host.focus = new FocusService(host.service, { today: () => host.at.day, now: () => 1_800_000_100_000 });
  host.focus.sweptDay = null;
  host.focus.seenDay = null;
  host.sidebarToday = new SidebarToday(host.executors, host.focus);
  const snapshot = await host.sidebarToday.snapshot();
  assert.equal(snapshot.date, '2027-01-02');
  assert.deepEqual(snapshot.tasks.map((task) => task.taskId), [carried.id], 'the carry sweep runs before the list');

  const handler = createApiHandler(host.service, {
    executors: host.executors,
    extras: { sidebarToday: host.sidebarToday },
  });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const response = await realFetch(`http://127.0.0.1:${port}/goal-graph/api/sidebar-today`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.deepEqual(body.data, snapshot);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// Tiny React stand-in (same shape as test/session-catalog.test.mjs)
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
};

class Rendered {
  constructor(component, props = {}) {
    this.component = component;
    this.props = props;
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
    if (typeof node.type === 'function') {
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
        output = node.type(node.props);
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
    const tree = this.renderNode({ type: this.component, props: this.props }, 'root');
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
    for (let pass = 0; pass < 40; pass += 1) {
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

  click(node) {
    assert.ok(node && typeof node.props?.onClick === 'function', 'node is clickable');
    node.props.onClick({ target: node, preventDefault() {}, stopPropagation() {} });
    this.render();
  }
}

function within(root, predicate) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) { stack.push(...node); continue; }
    if (predicate(node)) return node;
    if (node.props?.children) stack.push(node.props.children);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Fake DSH client services and fetch
// ---------------------------------------------------------------------------

function makeDocument() {
  const listeners = new Map();
  const key = (type, options) => `${type}:${options === true || options?.capture ? 'c' : 'b'}`;
  return {
    baseURI: 'http://127.0.0.1:8050/',
    hidden: false,
    addEventListener(type, fn, options) {
      const k = key(type, options);
      if (!listeners.has(k)) listeners.set(k, new Set());
      listeners.get(k).add(fn);
    },
    removeEventListener(type, fn, options) {
      listeners.get(key(type, options))?.delete(fn);
    },
    dispatch(type, event = {}, capture = true) {
      for (const fn of [...(listeners.get(key(type, capture)) ?? [])]) fn(event);
    },
    listenerCount(type, capture = true) {
      return listeners.get(key(type, capture))?.size ?? 0;
    },
    querySelector: () => null,
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { append() {} },
  };
}

function makeWindow() {
  const listeners = new Map();
  return {
    __ModuleLoader__: { load(value) { this.entry = value; } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type) { for (const fn of [...(listeners.get(type) ?? [])]) fn(); },
  };
}

function makeCatalog(initial = {}) {
  let snapshot = {
    ids: Object.keys(initial),
    byId: Object.fromEntries(Object.entries(initial).map(([id, row]) => [id, { id, running: false, blank: false, updatedAt: 1, ...row }])),
    phase: 'ready',
    projectionsBySession: {},
  };
  const listeners = new Set();
  const publish = () => { for (const fn of [...listeners]) fn(); };
  const list = {
    getSnapshot: () => snapshot,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    listenerCount: () => listeners.size,
    set(id, patch) {
      const next = { ...snapshot.byId, [id]: { ...(snapshot.byId[id] ?? { id, running: false, blank: false, updatedAt: 1 }), ...patch } };
      snapshot = { ...snapshot, ids: Object.keys(next), byId: next };
      publish();
    },
    remove(id) {
      const next = { ...snapshot.byId };
      delete next[id];
      snapshot = { ...snapshot, ids: Object.keys(next), byId: next };
      publish();
    },
    setProjection(parentId, projection) {
      const next = { ...snapshot.projectionsBySession };
      if (projection === undefined) delete next[parentId];
      else next[parentId] = projection;
      snapshot = { ...snapshot, projectionsBySession: next };
      publish();
    },
  };
  return {
    list,
    set: (id, patch) => list.set(id, patch),
    remove: (id) => list.remove(id),
    setProjection: (parentId, projection) => list.setProjection(parentId, projection),
  };
}

function makeSessionStatus(initial = {}) {
  const normalize = (value) => ({
    running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false, ...value,
  });
  let snapshot = new Map(Object.entries(initial).map(([id, value]) => [id, normalize(value)]));
  const listeners = new Set();
  const publish = () => { for (const fn of [...listeners]) fn(); };
  return {
    getSnapshot: () => snapshot,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    listenerCount: () => listeners.size,
    set(sessionId, patch) {
      const next = new Map(snapshot);
      next.set(sessionId, normalize({ ...(next.get(sessionId) ?? {}), ...patch }));
      snapshot = next;
      publish();
    },
  };
}

function makeCurrentSession(initialId = null) {
  let id = initialId;
  const listeners = new Set();
  const source = {
    getSnapshot: () => ({
      key: id ?? undefined,
      props: id ? { sessionId: id } : {},
      hooks: {},
      keyedHooks: {},
    }),
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
  return {
    adapter: { current: source },
    current: source,
    set(nextId) {
      id = nextId;
      for (const fn of [...listeners]) fn();
    },
  };
}

function makeWorkspaces(initialArchived = []) {
  let archived = [...initialArchived];
  let snapshot = { items: [], archivedSessionIds: archived, pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null };
  const listeners = new Set();
  const publish = () => {
    snapshot = { ...snapshot, archivedSessionIds: archived };
    for (const fn of [...listeners]) fn();
  };
  return {
    list: {
      getSnapshot: () => snapshot,
      subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
      listenerCount: () => listeners.size,
    },
    setArchived(ids) { archived = Array.isArray(ids) ? [...ids] : []; publish(); },
    archive(id) { if (!archived.includes(id)) { archived = [...archived, id]; publish(); } },
    unarchive(id) { if (archived.includes(id)) { archived = archived.filter((item) => item !== id); publish(); } },
  };
}

const respond = (data) => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, data }),
});

function fakeFetch(world) {
  return async (url, init = {}) => {
    await tick();
    const parsed = new URL(String(url), 'http://127.0.0.1:8050/');
    const path = parsed.pathname.replace(/^\/goal-graph\/api/, '');
    const method = String(init.method ?? 'GET').toUpperCase();
    world.calls.push({ path, method });
    if (path === '/sidebar-today') {
      if (world.snapshotError) {
        return { ok: false, status: 500, json: async () => ({ ok: false, message: 'boom' }) };
      }
      return respond(world.snapshot);
    }
    return respond(null);
  };
}

/**
 * Load client.js with fake services and capture the footer slot registration.
 * @param {{snapshot: any, calls?: any[]}} world - mutable fetch fixture.
 * @param {{status?: any, catalog?: any, current?: any, layout?: any, openSession?: Function, workspaces?: any, unarchiveSession?: Function}} [options] - services.
 */
async function loadPlugin(world, options = {}) {
  world.calls = world.calls ?? [];
  const win = makeWindow();
  const doc = makeDocument();
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.fetch = fakeFetch(world);
  new Function('window', 'document', 'globalThis', clientSource)(globalThis.window, globalThis.document, globalThis);
  const entry = win.__ModuleLoader__.entry;
  assert.ok(entry, 'client.js registers itself');
  const module = entry.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  const registered = [];
  const slots = {
    register(meta, value) {
      registered.push({ meta, value });
      return () => {};
    },
    inject(name, fn) {
      const returned = fn();
      if (name === 'main' && returned?.next) returned.next();
    },
  };
  const opened = [];
  const handlers = {};
  const layout = options.layout ?? { toggleSidebar() { layout.toggled += 1; }, toggled: 0 };
  const uiWorkspace = {
    openSession(sessionId) { opened.push(sessionId); },
    ...(options.openSession ? { openSession: options.openSession } : {}),
    ...(options.unarchiveSession ? { unarchiveSession: options.unarchiveSession } : {}),
  };
  const scope = {};
  module.apply({
    slots,
    get: (name) => {
      if (name === 'uiWorkspace') return uiWorkspace;
      if (name === 'layout') return layout;
      return null;
    },
    effect: (fn) => { const out = fn(); return typeof out === 'function' ? out : () => {}; },
    inject: (deps, fn) => {
      const ctx = {};
      if (Array.isArray(deps) && deps.includes('sessions')) ctx.sessions = options.catalog;
      if (Array.isArray(deps) && deps.includes('workspaces')) {
        handlers.workspaces = fn;
        ctx.workspaces = options.workspaces;
      }
      if (Array.isArray(deps) && deps.includes('uiSession:sessionStatus')) {
        ctx.uiSession = {
          ...(options.status ? { sessionStatus: options.status } : {}),
          ...(options.current ? { adapter: options.current.adapter } : {}),
        };
      }
      return fn(ctx);
    },
  });
  const footer = registered.find((entry) => entry.meta?.name === 'sidebar.footer.action');
  assert.ok(footer, 'the card registers in the official sidebar.footer.action slot');
  return {
    module,
    model: module.__ggTodayCardModel,
    footer,
    registered,
    opened,
    layout,
    window: win,
    document: doc,
    scope,
    handlers,
  };
}

async function mountCard(env, props = { wide: true }) {
  const card = new Rendered(env.footer.value, props);
  await settle(card, 8);
  return card;
}

const settle = async (page, turns = 10) => {
  for (let turn = 0; turn < turns; turn += 1) {
    await tick();
    page.render();
  }
  return page;
};

const sleep = (ms) => new Promise((resolve) => rawSetTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Client model (pure)
// ---------------------------------------------------------------------------

function loadModelOnly() {
  const win = makeWindow();
  globalThis.window = win;
  globalThis.document = makeDocument();
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.fetch = async () => respond(null);
  new Function('window', 'document', 'globalThis', clientSource)(globalThis.window, globalThis.document, globalThis);
  const module = win.__ModuleLoader__.entry.factory(() => React);
  return module.__ggTodayCardModel;
}

const model = loadModelOnly();

test('session primary state: 待确认 > 进行中 > 失败 > 未读 > 空闲, only visible pending kinds', () => {
  for (const kind of ['approval', 'plan-review', 'question']) {
    assert.equal(model.sidebarPrimaryState({
      pendingInteraction: { kind }, running: true, completionUnread: true, completionFailed: true,
    }), 'pending', `${kind} is 待确认`);
  }
  assert.equal(model.sidebarPrimaryState({ pendingInteraction: { kind: 'other' }, running: true }), 'running');
  assert.equal(model.sidebarPrimaryState({ pendingInteraction: 'approval' }), 'pending', 'a string kind also counts');
  assert.equal(model.sidebarPrimaryState({ running: true, completionUnread: true, completionFailed: true }), 'running');
  assert.equal(model.sidebarPrimaryState({ completionUnread: true, completionFailed: true }), 'failed');
  assert.equal(model.sidebarPrimaryState({ completionUnread: true, completionFailed: false }), 'unread');
  assert.equal(model.sidebarPrimaryState({ completionUnread: false, completionFailed: true }), 'idle', 'a read failure is not 失败');
  assert.equal(model.sidebarPrimaryState({ completionUnread: false }), 'idle');
  assert.equal(model.sidebarPrimaryState(undefined), 'idle');
  assert.equal(model.sidebarPrimaryState(null), 'idle');
  // Declared waiting/failed/receipt in the plugin snapshot never enter this table:
  // the function reads only the DSH status row.
  assert.equal(model.sidebarPrimaryState({ state: 'waiting', receipt: { id: 'r1' } }), 'idle');
});

test('task aggregate: priority, counts, failed tint and tooltip composition', () => {
  const pendingMix = model.taskAggregateState([
    { status: 'pending' }, { status: 'pending' }, { status: 'running' }, { status: 'idle' },
  ]);
  assert.equal(pendingMix.status, 'pending');
  assert.equal(pendingMix.count, 2);
  assert.equal(pendingMix.failed, false);
  assert.equal(pendingMix.tooltip, '待确认 2 · 进行中 1 · 空闲 1');
  assert.deepEqual(pendingMix.counts, { pending: 2, running: 1, failed: 0, unread: 0, idle: 1 });

  const unreadMix = model.taskAggregateState([
    { status: 'unread' }, { status: 'failed' }, { status: 'idle' },
  ]);
  assert.equal(unreadMix.status, 'unread', 'failed unread is part of the 未读 outer state');
  assert.equal(unreadMix.count, 2, 'the badge counts unread + failed sessions');
  assert.equal(unreadMix.failed, true, 'marks the red tint');
  assert.equal(unreadMix.tooltip, '失败 1 · 未读 1 · 空闲 1');

  const failedOnly = model.taskAggregateState([{ status: 'failed' }]);
  assert.equal(failedOnly.status, 'unread');
  assert.equal(failedOnly.count, 1);
  assert.equal(failedOnly.failed, true);

  const allRunning = model.taskAggregateState([{ status: 'running' }, { status: 'running' }]);
  assert.equal(allRunning.status, 'running');
  assert.equal(allRunning.count, null, '进行中 carries no count');
  assert.equal(allRunning.tooltip, '进行中 2');

  const allIdle = model.taskAggregateState([{ status: 'idle' }, { status: 'idle' }]);
  assert.equal(allIdle.status, 'advance');
  assert.equal(allIdle.count, null);

  const partial = model.taskAggregateState([{ status: 'running' }, { status: 'idle' }]);
  assert.equal(partial.status, 'advance', 'partly running is not "the whole task is moving"');
  assert.equal(partial.tooltip, '进行中 1 · 空闲 1');

  const none = model.taskAggregateState([]);
  assert.equal(none.status, 'advance');
  assert.equal(none.count, null);
  assert.equal(none.total, 0);
  assert.equal(none.tooltip, '暂无会话');
});

test('card model: today order, session executors only, catalog titles vs pinned manual labels', () => {
  const built = model.buildTodayCardModel({
    data: {
      tasks: [
        {
          taskId: 't1', title: '任务一',
          executors: [
            { id: 'e1', kind: 'session', sessionId: 's1', label: '旧短名', labelSource: 'title' },
            { id: 'e2', kind: 'session', sessionId: 's2', label: '手写名', labelSource: 'manual' },
            { id: 'e3', kind: 'human', sessionId: null, label: '小王' },
            { id: 'e4', kind: 'session', sessionId: '', label: '无会话' },
            { id: 'e5', kind: 'session', sessionId: 'ghost', label: '幽灵旧标签', labelSource: 'title' },
          ],
        },
        { taskId: 't2', title: '任务二无会话', executors: [] },
      ],
    },
    catalog: {
      phase: 'ready',
      ids: ['s1', 's2'],
      byId: {
        s1: { id: 's1', title: '完整会话标题', running: true },
        s2: { id: 's2', title: '目录里的新标题', running: false },
      },
    },
    statusBySession: new Map([
      ['s1', { running: true }],
      ['s2', { pendingInteraction: { kind: 'plan-review' }, running: true }],
    ]),
  });
  assert.deepEqual(built.tasks.map((task) => task.taskId), ['t1', 't2'], 'today order kept');
  assert.equal(built.count, 2);
  assert.deepEqual(built.tasks[0].sessions.map((row) => row.sessionId), ['s1', 's2', 'ghost'],
    'only kind:session executors with a session id; no human / empty id');
  assert.equal(built.tasks[0].sessions[0].title, '完整会话标题', 'auto label follows the DSH catalog title');
  assert.equal(built.tasks[0].sessions[0].status, 'running');
  assert.equal(built.tasks[0].sessions[1].title, '手写名', 'manual label stays pinned');
  assert.equal(built.tasks[0].sessions[1].status, 'pending');
  assert.equal(built.tasks[0].sessions[2].title, '幽灵旧标签', 'an unknown session keeps its stored label');
  assert.equal(built.tasks[0].sessions[2].status, 'idle');
  assert.equal(built.tasks[0].aggregate.status, 'pending');
  assert.equal(built.tasks[0].aggregate.count, 1);
  assert.equal(built.tasks[1].aggregate.status, 'advance');
  assert.equal(built.tasks[1].aggregate.tooltip, '暂无会话');
  assert.deepEqual(built.counts, { pending: 1, unread: 0, running: 0, advance: 1 });
});

// ---------------------------------------------------------------------------
// Component: collapsed/expanded, badges, popover, realtime, rail
// ---------------------------------------------------------------------------

const LONG_TITLE = '把 DSA 插件都本地维护一版，使用 superagent Agent 来维护，并且验证非常非常长的任务标题在两行之后被省略掉';

function fixture() {
  return {
    snapshotError: false,
    calls: [],
    snapshot: {
      date: '2027-01-01',
      tasks: [
        {
          taskId: 't1', title: LONG_TITLE,
          executors: [
            { id: 'e1', kind: 'session', sessionId: 's1', label: '旧短名', labelSource: 'title' },
            { id: 'e2', kind: 'session', sessionId: 's2', label: '手写名', labelSource: 'manual' },
          ],
        },
        {
          taskId: 't2', title: '未读任务',
          executors: [
            { id: 'e3', kind: 'session', sessionId: 's3', label: '未读会话', labelSource: 'title' },
            { id: 'e4', kind: 'session', sessionId: 's4', label: '空闲会话', labelSource: 'title' },
          ],
        },
        { taskId: 't3', title: '无会话任务', executors: [] },
      ],
    },
  };
}

function fixtureServices({ currentId = 's1' } = {}) {
  const catalog = makeCatalog({
    s1: { title: '侧栏交互方案' },
    s2: { title: '问题提交' },
    s3: { title: '未读结果会话' },
    s4: { title: '空闲会话标题' },
  });
  const status = makeSessionStatus({
    s1: { running: true },
    s2: { pendingInteraction: { kind: 'approval' }, running: true },
    s3: { completionUnread: true, completionFailed: false },
    s4: { completionUnread: false },
  });
  const current = makeCurrentSession(currentId);
  return { catalog, status, current };
}

const cardCalls = (world) => world.calls.filter((call) => call.path === '/sidebar-today').length;
const taskRows = (page) => page.byTestId('gg-ft-task');
const badgeOf = (page, row) => within(row, (node) => node.props?.['data-testid'] === 'gg-ft-badge');

test('footer slot registration, default collapsed, expand/collapse and task-row content', async () => {
  recordedIntervals.length = 0;
  const world = fixture();
  const status = makeSessionStatus({
    s1: { running: true },
    s2: { pendingInteraction: { kind: 'approval' }, running: true },
    s3: { completionUnread: true, completionFailed: false },
    s4: { completionUnread: false },
  });
  const env = await loadPlugin(world, {
    status,
    catalog: makeCatalog({
      s1: { title: '侧栏交互方案' },
      s2: { title: '问题提交' },
      s3: { title: '未读结果会话' },
      s4: { title: '空闲会话标题' },
    }),
    current: makeCurrentSession('s1'),
  });
  assert.equal(env.footer.meta.id, 'goal-graph-today');
  assert.equal(env.footer.meta.order, 20);
  assert.equal(env.registered.some((entry) => entry.meta?.name === 'sidebar.panellist'), true);

  const page = await mountCard(env, { wide: true });
  assert.equal(cardCalls(world), 1, 'one snapshot read on mount');
  assert.equal(recordedIntervals.length, 0, 'the card starts no timer of its own');

  const head = page.byTestId('gg-ft-head')[0];
  assert.ok(head, 'collapsed header exists');
  assert.equal(head.props['aria-expanded'], 'false');
  assert.equal(page.text(head), '今日3 个任务', 'collapsed shows 今日 + N 个任务 + chevron (icon has no text)');
  assert.equal(page.byTestId('gg-ft-list').length, 0, 'list is not rendered while collapsed');
  assert.equal(page.byTestId('gg-ft-task').length, 0);

  page.click(head);
  assert.equal(page.byTestId('gg-ft-head')[0].props['aria-expanded'], 'true');
  const list = page.byTestId('gg-ft-list')[0];
  assert.ok(list, 'expanded list is rendered');
  const rows = taskRows(page);
  assert.deepEqual(rows.map((row) => row.props['data-task-id']), ['t1', 't2', 't3'], 'today order kept');
  assert.equal(rows.length, 3, 'all today tasks, including the session-less one');
  assert.equal(page.text(list).includes('侧栏交互方案'), false, 'task rows never show session names');
  assert.equal(page.text(list).includes('推到'), false, 'no pushed sentence');
  assert.equal(page.text(list).includes('todo'), false, 'no task own status');
  assert.equal(page.text(list).includes('筛选'), false, 'no filter tabs');

  // Long title: full text in title attrs, row title element for 2-line clamp CSS.
  const longTitle = within(rows[0], (node) => String(node.props?.className ?? '').includes('gg-ft-task-title'));
  assert.ok(longTitle);
  assert.equal(longTitle.props.title, LONG_TITLE);
  assert.equal(rows[0].props.title, LONG_TITLE);

  // Badges: 待确认 1 / 未读 1 / 待推进 (no count), tooltips show composition.
  const b1 = badgeOf(page, rows[0]);
  assert.equal(b1.props['data-status'], 'pending');
  assert.equal(b1.props['data-count'], '1');
  assert.equal(page.text(b1), '待确认 1');
  assert.equal(b1.props.title, '待确认 1 · 进行中 1');
  const b2 = badgeOf(page, rows[1]);
  assert.equal(b2.props['data-status'], 'unread');
  assert.equal(b2.props['data-count'], '1');
  assert.equal(page.text(b2), '未读 1');
  assert.equal(b2.props.title, '未读 1 · 空闲 1');
  const b3 = badgeOf(page, rows[2]);
  assert.equal(b3.props['data-status'], 'advance');
  assert.equal(b3.props['data-count'], undefined, '待推进 carries no count');
  assert.equal(page.text(b3), '待推进');
  assert.equal(b3.props.title, '暂无会话');

  // Remaining aggregate cases (all running, partial running, failed unread) drive the badge too.
  status.set('s2', { running: true, pendingInteraction: undefined });
  status.set('s3', { completionUnread: false, completionFailed: false });
  status.set('s4', { running: true });
  page.render();
  assert.equal(badgeOf(page, taskRows(page)[0]).props['data-status'], 'running', 'both sessions running');
  assert.equal(page.text(badgeOf(page, taskRows(page)[0])), '进行中', '进行中 carries no count');
  assert.equal(badgeOf(page, taskRows(page)[0]).props['data-count'], undefined);
  assert.equal(badgeOf(page, taskRows(page)[1]).props['data-status'], 'advance', 'unread cleared → all idle → 待推进');

  status.set('s1', { running: false });
  page.render();
  assert.equal(badgeOf(page, taskRows(page)[0]).props['data-status'], 'advance', 'part running / part idle is 待推进');
  assert.equal(badgeOf(page, taskRows(page)[0]).props.title, '进行中 1 · 空闲 1');

  status.set('s3', { completionUnread: true, completionFailed: true });
  status.set('s4', { running: false });
  page.render();
  const failedBadge = badgeOf(page, taskRows(page)[1]);
  assert.equal(failedBadge.props['data-status'], 'unread');
  assert.equal(failedBadge.props['data-count'], '1');
  assert.equal(failedBadge.props.className.includes('failed'), true, 'unread failure gets the red tint class');
  assert.equal(failedBadge.props.title, '失败 1 · 空闲 1');

  // Collapse hides the list again.
  page.click(page.byTestId('gg-ft-head')[0]);
  assert.equal(page.byTestId('gg-ft-head')[0].props['aria-expanded'], 'false');
  assert.equal(page.byTestId('gg-ft-list').length, 0);
});

test('popover: one level above the card, header/sessions/empty state, switch, close paths and session open', async () => {
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const env = await loadPlugin(world, { status, catalog, current });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);

  // Click task t1: dialog opens above the card, header + 2 session rows.
  page.click(taskRows(page)[0]);
  let pop = page.byTestId('gg-ft-pop');
  assert.equal(pop.length, 1, 'exactly one popover');
  assert.equal(pop[0].props.role, 'dialog');
  assert.equal(pop[0].props['data-task-id'], 't1');
  assert.equal(taskRows(page)[0].props['aria-expanded'], 'true');
  assert.equal(taskRows(page)[0].props['aria-controls'], pop[0].props.id);
  assert.match(page.text(pop[0]), /任务会话 · 2 个会话/);
  const popTitle = within(pop[0], (node) => node.props?.className === 'gg-ft-pop-title');
  assert.equal(page.text(popTitle), LONG_TITLE);
  assert.equal(popTitle.props.title, LONG_TITLE);
  assert.ok(within(pop[0], (node) => node.props?.['data-testid'] === 'gg-ft-pop-close'), 'close button present');

  let sessionRows = page.byTestId('gg-ft-session');
  assert.deepEqual(sessionRows.map((row) => row.props['data-session-id']), ['s1', 's2']);
  assert.deepEqual(sessionRows.map((row) => row.props['data-status']), ['running', 'pending']);
  assert.equal(page.text(sessionRows[0]).includes('侧栏交互方案'), true);
  assert.equal(page.text(sessionRows[0]).includes('进行中'), true);
  assert.equal(page.text(sessionRows[1]).includes('手写名'), true, 'manual label is shown for the second session');
  assert.equal(page.text(sessionRows[1]).includes('问题提交'), false);
  assert.equal(page.text(sessionRows[1]).includes('待确认'), true);
  assert.equal(page.byTestId('gg-ft-current').length, 1, 'only the current session carries 当前');
  assert.equal(page.text(page.byTestId('gg-ft-current')[0]), '当前');
  assert.equal(within(sessionRows[0], (node) => node.props?.['data-testid'] === 'gg-ft-current') !== null, true);
  // No second-level popover exists inside the popover.
  assert.equal(within({ props: { children: pop[0].props.children } }, (node) => node.props?.['data-testid'] === 'gg-ft-pop'), null);

  // Click another task: same single popover switches content.
  page.click(taskRows(page)[1]);
  pop = page.byTestId('gg-ft-pop');
  assert.equal(pop.length, 1, 'switching keeps a single popover');
  assert.equal(pop[0].props['data-task-id'], 't2');
  assert.match(page.text(pop[0]), /任务会话 · 2 个会话/);
  assert.equal(taskRows(page)[0].props['aria-expanded'], 'false');
  assert.equal(taskRows(page)[1].props['aria-expanded'], 'true');

  // Session-less task: empty state, and its task-row badge says 待推进.
  page.click(taskRows(page)[2]);
  pop = page.byTestId('gg-ft-pop');
  assert.equal(pop[0].props['data-task-id'], 't3');
  assert.match(page.text(pop[0]), /任务会话 · 0 个会话/);
  assert.equal(page.text(page.byTestId('gg-ft-pop-empty')[0]), '这个任务暂时没有关联会话');
  assert.equal(page.byTestId('gg-ft-session').length, 0);
  assert.equal(badgeOf(page, taskRows(page)[2]).props['data-status'], 'advance');

  // Clicking the same task row again closes the popover (card stays expanded).
  page.click(taskRows(page)[2]);
  assert.equal(page.byTestId('gg-ft-pop').length, 0);
  assert.equal(page.byTestId('gg-ft-head')[0].props['aria-expanded'], 'true');

  // Close button.
  page.click(taskRows(page)[0]);
  assert.equal(page.byTestId('gg-ft-pop').length, 1);
  page.click(page.byTestId('gg-ft-pop-close')[0]);
  assert.equal(page.byTestId('gg-ft-pop').length, 0);
  assert.equal(page.byTestId('gg-ft-head')[0].props['aria-expanded'], 'true');

  // Escape closes the popover first, then collapses the card on the second press.
  page.click(taskRows(page)[0]);
  assert.equal(env.document.listenerCount('keydown'), 1, 'Escape listener installed while open');
  env.document.dispatch('keydown', { key: 'Escape', target: { tagName: 'DIV' }, stopPropagation() {} });
  page.render();
  assert.equal(page.byTestId('gg-ft-pop').length, 0, 'first Escape closes the popover');
  assert.equal(page.byTestId('gg-ft-head')[0].props['aria-expanded'], 'true', 'card stays expanded');
  env.document.dispatch('keydown', { key: 'Escape', target: { tagName: 'DIV' } });
  page.render();
  assert.equal(page.byTestId('gg-ft-head')[0].props['aria-expanded'], 'false', 'second Escape collapses the card');
  assert.equal(page.byTestId('gg-ft-list').length, 0);

  // Collapsing the card closes an open popover too.
  page.click(page.byTestId('gg-ft-head')[0]);
  page.click(taskRows(page)[0]);
  assert.equal(page.byTestId('gg-ft-pop').length, 1);
  page.click(page.byTestId('gg-ft-head')[0]);
  assert.equal(page.byTestId('gg-ft-pop').length, 0, 'collapse closes the popover');

  // Click outside closes the popover.
  page.click(page.byTestId('gg-ft-head')[0]);
  page.click(taskRows(page)[0]);
  assert.equal(env.document.listenerCount('pointerdown'), 1, 'outside pointerdown listener installed');
  env.document.dispatch('pointerdown', { target: {} });
  page.render();
  assert.equal(page.byTestId('gg-ft-pop').length, 0, 'outside click closes the popover');
  assert.equal(page.byTestId('gg-ft-head')[0].props['aria-expanded'], 'true');

  // Clicking a session row closes the popover and opens that DSH session through uiWorkspace.openSession.
  page.click(taskRows(page)[0]);
  const row = page.byTestId('gg-ft-session')[0];
  page.click(row);
  assert.deepEqual(env.opened, ['s1'], 'the existing openSession path opens the session');
  assert.equal(page.byTestId('gg-ft-pop').length, 0, 'session click closes the popover');
  assert.equal(page.byTestId('gg-ft-head')[0].props['aria-expanded'], 'true');

  // 当前 marker follows the current main-view session.
  page.click(taskRows(page)[0]);
  current.set('s2');
  page.render();
  const rowsAfter = page.byTestId('gg-ft-session');
  assert.equal(within(rowsAfter[0], (node) => node.props?.['data-testid'] === 'gg-ft-current') !== null, false);
  assert.equal(within(rowsAfter[1], (node) => node.props?.['data-testid'] === 'gg-ft-current') !== null, true);

  // Moving current session marker uses the same adapter subscription, no host read.
  assert.equal(cardCalls(world), 1, 'no extra snapshot read for popover interactions');
});

test('live status and catalog subscriptions repaint task badges and popover rows without a host read', async () => {
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const env = await loadPlugin(world, { status, catalog, current });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);
  page.click(taskRows(page)[0]);
  const initialCalls = cardCalls(world);
  assert.equal(initialCalls, 1);

  // running starts → badge/session row switch to 进行中 instantly through the subscription.
  status.set('s1', { running: true });
  assert.equal(page.dirty, true, 'status subscription marked the card dirty');
  page.render();
  assert.equal(badgeOf(page, taskRows(page)[0]).props['data-status'], 'pending', 'pending still outranks running');
  assert.equal(page.byTestId('gg-ft-session')[0].props['data-status'], 'running');

  // pendingInteraction appears → outer badge 待确认 with count, session row 待确认.
  status.set('s2', { pendingInteraction: { kind: 'question' }, running: false });
  page.render();
  status.set('s1', { pendingInteraction: { kind: 'plan-review' } });
  page.render();
  assert.equal(badgeOf(page, taskRows(page)[0]).props['data-status'], 'pending');
  assert.equal(badgeOf(page, taskRows(page)[0]).props['data-count'], '2');
  assert.equal(page.text(badgeOf(page, taskRows(page)[0])), '待确认 2');
  assert.equal(page.byTestId('gg-ft-session')[0].props['data-status'], 'pending');

  // pendingInteraction disappears → running; completionUnread + completionFailed → 失败 / 未读.
  status.set('s1', { pendingInteraction: undefined, running: false });
  status.set('s2', { pendingInteraction: undefined, running: false });
  status.set('s1', { completionUnread: true, completionFailed: true });
  status.set('s2', { completionUnread: true, completionFailed: false });
  page.render();
  const badge = badgeOf(page, taskRows(page)[0]);
  assert.equal(badge.props['data-status'], 'unread');
  assert.equal(badge.props['data-count'], '2');
  assert.equal(badge.props.className.includes('failed'), true);
  const sess = page.byTestId('gg-ft-session');
  assert.equal(sess[0].props['data-status'], 'failed');
  assert.equal(page.text(sess[0]).includes('失败'), true, 'session row labels a failed unread as 失败');
  assert.equal(sess[1].props['data-status'], 'unread');
  assert.equal(page.text(sess[1]).includes('未读'), true);

  // Catalog title rename repaints the popover row; manual label stays pinned.
  catalog.set('s1', { title: '改名后的会话标题' });
  catalog.set('s2', { title: '目录里改的手写名' });
  page.render();
  const renamed = page.byTestId('gg-ft-session');
  assert.equal(page.text(renamed[0]).includes('改名后的会话标题'), true);
  assert.equal(page.text(renamed[1]).includes('手写名'), true, 'manual label stays pinned');
  assert.equal(page.text(renamed[1]).includes('目录里改的手写名'), false);

  assert.equal(cardCalls(world), initialCalls, 'no host snapshot read for live status/catalog changes');
  assert.equal(recordedIntervals.length, 0, 'no timer created for live updates');
});

test('a running direct subagent flips the card task badge and popover row to 进行中 live', async () => {
  const world = fixture();
  // t2 has one idle mounted session s4, so its outer badge starts at 待推进.
  world.snapshot.tasks[1].executors = [
    { id: 'e4', kind: 'session', sessionId: 's4', label: '空闲会话', labelSource: 'title' },
  ];
  const { catalog, status, current } = fixtureServices();
  const env = await loadPlugin(world, { status, catalog, current });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);
  const rowOf = () => taskRows(page).find((row) => page.text(row).includes('未读任务'));
  assert.ok(rowOf(), 't2 row renders');
  assert.equal(badgeOf(page, rowOf()).props['data-status'], 'advance');
  page.click(rowOf());
  assert.equal(page.byTestId('gg-ft-session').length, 1);
  assert.equal(page.byTestId('gg-ft-session')[0].props['data-status'], 'idle');

  // Parent idle, direct child running -> both the task badge and session row switch to 进行中.
  catalog.setProjection('s4', { values: { subagentCatalog: [{ id: 'child-running' }] } });
  status.set('child-running', { running: true });
  assert.equal(page.dirty, true);
  page.render();
  assert.equal(badgeOf(page, rowOf()).props['data-status'], 'running');
  assert.equal(page.byTestId('gg-ft-session')[0].props['data-status'], 'running');
  assert.equal(page.text(page.byTestId('gg-ft-session')[0]).includes('进行中'), true);

  // Child stops -> back to 待推进 / 空闲 without reading the host snapshot again.
  status.set('child-running', { running: false });
  page.render();
  assert.equal(badgeOf(page, rowOf()).props['data-status'], 'advance');
  assert.equal(page.byTestId('gg-ft-session')[0].props['data-status'], 'idle');
  assert.equal(cardCalls(world), 1);
});

test('snapshot refresh on focus/visibility and invalidateTodayCard, no hidden polling', async () => {
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const env = await loadPlugin(world, { status, catalog, current });
  const page = await mountCard(env, { wide: true });
  assert.equal(cardCalls(world), 1);

  // Main-line refresh invalidates the card snapshot.
  world.snapshot = {
    date: '2027-01-01',
    tasks: [{ taskId: 't9', title: '新加入今天的任务', executors: [] }],
  };
  env.model.invalidateTodayCard();
  await settle(page, 6);
  assert.equal(cardCalls(world), 2, 'invalidateTodayCard re-reads once');
  assert.equal(page.text(page.byTestId('gg-ft-head')[0]), '今日1 个任务');

  // Window focus re-reads; full refresh by visibility catches up.
  world.snapshot = {
    date: '2027-01-01',
    tasks: [
      { taskId: 't9', title: '新加入今天的任务', executors: [] },
      { taskId: 't10', title: '聚焦后出现', executors: [] },
    ],
  };
  env.window.dispatch('focus');
  await settle(page, 6);
  assert.equal(cardCalls(world), 3);
  assert.equal(page.text(page.byTestId('gg-ft-head')[0]), '今日2 个任务');

  // Hidden page ignores visibility changes; becoming visible refreshes.
  env.document.hidden = true;
  env.document.dispatch('visibilitychange', {}, false);
  await settle(page, 4);
  assert.equal(cardCalls(world), 3, 'a hidden page does not read');
  env.document.hidden = false;
  env.document.dispatch('visibilitychange', {}, false);
  await settle(page, 6);
  assert.equal(cardCalls(world), 4, 'becoming visible catches up');

  // A removed task closes its popover once the snapshot refreshes.
  page.click(page.byTestId('gg-ft-head')[0]);
  page.click(taskRows(page)[0]);
  assert.equal(page.byTestId('gg-ft-pop').length, 1);
  world.snapshot = {
    date: '2027-01-01',
    tasks: [{ taskId: 't10', title: '聚焦后出现', executors: [] }],
  };
  env.model.invalidateTodayCard();
  await settle(page, 6);
  assert.equal(page.byTestId('gg-ft-pop').length, 0, 'a task leaving today closes its popover');
  assert.equal(taskRows(page).length, 1);
});

test('collapsed rail renders a compact chip without the card/popover and expands the sidebar', async () => {
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const layout = { toggled: 0, toggleSidebar() { layout.toggled += 1; } };
  const env = await loadPlugin(world, { status, catalog, current, layout });
  const page = await mountCard(env, { wide: false });
  assert.equal(page.byTestId('gg-ft-card').length, 0, 'no wide card in the rail');
  assert.equal(page.byTestId('gg-ft-head').length, 0);
  assert.equal(page.byTestId('gg-ft-list').length, 0);
  assert.equal(page.byTestId('gg-ft-pop').length, 0);
  const rail = page.byTestId('gg-ft-rail')[0];
  assert.ok(rail, 'rail chip rendered');
  const button = within(rail, (node) => node.type === 'button');
  assert.ok(button);
  assert.equal(button.props.title, '今日任务 · 3 个任务');
  assert.equal(button.props['aria-label'], '今日任务 · 3 个任务');
  const dot = within(rail, (node) => node.props?.className === 'gg-ft-rail-dot');
  assert.equal(dot?.props['data-status'], 'pending', 'rail dot reflects the most urgent state');
  page.click(button);
  assert.equal(layout.toggled, 1, 'clicking the rail chip expands the sidebar');
  assert.equal(cardCalls(world), 1);
});

test('main bar and sidebar card share the single four-state judgment and labels', () => {
  const statusBySession = new Map([
    ['p', { pendingInteraction: { kind: 'question' }, running: true }],
    ['r', { running: true }],
    ['u', { completionUnread: true }],
    ['f', { completionUnread: true, completionFailed: true }],
    ['i', {}],
  ]);
  const catalog = {
    phase: 'ready',
    ids: ['p', 'r', 'u', 'f', 'i'],
    byId: {
      p: { id: 'p', running: true },
      r: { id: 'r', running: true },
      u: { id: 'u', running: false },
      f: { id: 'f', running: false },
      i: { id: 'i', running: false },
    },
  };
  const executors = [
    { id: 'e-p', kind: 'session', sessionId: 'p', label: 'P' },
    { id: 'e-r', kind: 'session', sessionId: 'r', label: 'R' },
    { id: 'e-u', kind: 'session', sessionId: 'u', label: 'U' },
    { id: 'e-f', kind: 'session', sessionId: 'f', label: 'F' },
    { id: 'e-i', kind: 'session', sessionId: 'i', label: 'I' },
    { id: 'e-w', kind: 'session', sessionId: 'w', label: 'W', state: 'waiting' },
    { id: 'e-f2', kind: 'session', sessionId: 'f', label: '声明失败', state: 'failed' },
  ];
  const expected = ['pending', 'running', 'unread', 'failed', 'idle', 'idle', 'failed'];
  assert.deepEqual(
    executors.map((executor) => model.sessionStateOfExecutor(executor, statusBySession, catalog)),
    expected,
  );
  const built = model.buildTodayCardModel({
    data: { tasks: [{ taskId: 't', title: 'T', executors }] },
    catalog,
    statusBySession,
  });
  assert.deepEqual(built.tasks[0].sessions.map((row) => row.status), expected, 'the card uses the same rule');
  assert.deepEqual(
    executors.map((executor) => model.sessionStateLabel(model.sessionStateOfExecutor(executor, statusBySession, catalog))),
    ['待确认', '进行中', '未读', '失败', '空闲', '空闲', '失败'],
  );
  // Declared waiting/failed + receipt never decide a session's state.
  assert.equal(model.sessionStateOfExecutor({ id: 'x', kind: 'session', sessionId: 'w', state: 'waiting', receipt: { id: 'r1' } }, statusBySession, catalog), 'idle');
  assert.equal(model.sessionStateOfExecutor({ id: 'y', kind: 'session', sessionId: 'i', state: 'failed' }, statusBySession, catalog), 'idle');
  // Without the status table the catalog running bit still feeds 进行中 on both.
  assert.equal(model.sessionStateOfExecutor(executors[1], null, catalog), 'running');
  const builtFromCatalog = model.buildTodayCardModel({
    data: { tasks: [{ taskId: 't', title: 'T', executors: [executors[1]] }] },
    catalog,
    statusBySession: null,
  });
  assert.equal(builtFromCatalog.tasks[0].sessions[0].status, 'running');
  assert.equal(model.sidebarPrimaryState, model.sessionPrimaryState);
});

test('direct subagent running lifts the parent to 进行中 with the Workspace tree rule', () => {
  const stateOf = (statusBySession, catalog, sessionId = 'p') => model.sessionStateOfExecutor(
    { id: `e-${sessionId}`, kind: 'session', sessionId, label: sessionId }, statusBySession, catalog,
  );
  const projectionOf = (...children) => ({ p: { values: { subagentCatalog: children.map((id) => ({ id })) } } });
  const makeCatalog = (extra = {}) => ({
    phase: 'ready',
    ids: ['p', 'c', 'i', 'u', 'grandchild'],
    byId: {
      p: { id: 'p', running: false },
      c: { id: 'c', running: false },
      i: { id: 'i', running: false },
      u: { id: 'u', running: false },
      grandchild: { id: 'grandchild', running: true },
    },
    projectionsBySession: projectionOf('c'),
    ...extra,
  });

  // Parent not running, direct child status running -> 进行中.
  assert.equal(stateOf(new Map([['p', { running: false }], ['c', { running: true }]]), makeCatalog()), 'running');
  // Child status row missing, catalog summary running: true -> fallback 进行中.
  const catalogChildRunning = makeCatalog({
    byId: { ...makeCatalog().byId, c: { id: 'c', running: true } },
  });
  assert.equal(stateOf(new Map([['p', { running: false }]]), catalogChildRunning), 'running');
  // A defined status running: false wins over the catalog summary (same ?? rule as DSH).
  assert.equal(stateOf(new Map([['p', { running: false }], ['c', { running: false }]]), catalogChildRunning), 'idle');

  // Child idle, missing from the catalog, or projection missing -> keep the parent's own state.
  const parentUnread = new Map([['p', { running: false, completionUnread: true }]]);
  assert.equal(stateOf(parentUnread, makeCatalog()), 'unread');
  assert.equal(stateOf(new Map([...parentUnread, ['c', { running: false }]]), makeCatalog()), 'unread');
  assert.equal(stateOf(new Map([['p', { running: false }], ['c', { running: false }]]), makeCatalog()), 'idle');
  assert.equal(stateOf(parentUnread, makeCatalog({ projectionsBySession: projectionOf('missing') })), 'unread');
  assert.equal(stateOf(parentUnread, makeCatalog({ projectionsBySession: {} })), 'unread');
  assert.equal(stateOf(parentUnread, null), 'unread');

  // Parent pending outranks a running child.
  assert.equal(stateOf(new Map([
    ['p', { running: false, pendingInteraction: { kind: 'approval' } }],
    ['c', { running: true }],
  ]), makeCatalog()), 'pending');

  // A child's pending/unread/failed is never lifted to the parent.
  assert.equal(stateOf(new Map([
    ['p', { running: false }],
    ['c', { running: false, pendingInteraction: { kind: 'question' }, completionUnread: true, completionFailed: true }],
  ]), makeCatalog()), 'idle');
  assert.equal(stateOf(new Map([
    ['p', { running: false }],
    ['c', { pendingInteraction: { kind: 'question' }, running: undefined }],
  ]), makeCatalog()), 'idle');
  assert.equal(stateOf(new Map([
    ['p', { running: false, completionUnread: true }],
    ['c', { running: false, completionUnread: true, completionFailed: true }],
  ]), makeCatalog()), 'unread');

  // Only direct children count: a running grandchild does not lift the parent.
  assert.equal(stateOf(new Map([
    ['p', { running: false }],
    ['c', { running: false }],
    ['grandchild', { running: true }],
  ]), makeCatalog({
    projectionsBySession: {
      p: { values: { subagentCatalog: [{ id: 'c' }] } },
      c: { values: { subagentCatalog: [{ id: 'grandchild' }] } },
    },
  })), 'idle');

  // A not-ready catalog keeps the prior behaviour.
  assert.equal(stateOf(new Map([['p', { running: false }], ['c', { running: true }]]),
    makeCatalog({ phase: 'pending', ids: [], byId: {} })), 'idle');

  // Malformed catalog/projection/child shapes never throw and fall back.
  const malformed = [
    { phase: 'ready', ids: ['p'], byId: { p: { id: 'p', running: false } }, projectionsBySession: null },
    { phase: 'ready', ids: ['p'], byId: { p: { id: 'p', running: false } }, projectionsBySession: [] },
    { phase: 'ready', ids: ['p'], byId: { p: { id: 'p', running: false } }, projectionsBySession: { p: null } },
    { phase: 'ready', ids: ['p'], byId: { p: { id: 'p', running: false } }, projectionsBySession: { p: {} } },
    { phase: 'ready', ids: ['p'], byId: { p: { id: 'p', running: false } }, projectionsBySession: { p: { values: null } } },
    { phase: 'ready', ids: ['p'], byId: { p: { id: 'p', running: false } }, projectionsBySession: { p: { values: { subagentCatalog: 'nope' } } } },
    { phase: 'ready', ids: ['p'], byId: { p: { id: 'p', running: false } }, projectionsBySession: { p: { values: { subagentCatalog: [null, 1, 'x', {}, { id: '' }] } } } },
    { phase: 'ready', ids: ['p'], byId: null, projectionsBySession: { p: { values: { subagentCatalog: [{ id: 'c' }] } } } },
    { phase: 'ready', ids: [], byId: { p: { id: 'p', running: false } }, get projectionsBySession() { throw new Error('boom'); } },
  ];
  for (const shape of malformed) {
    const parentStatus = new Map([['p', { running: false }]]);
    assert.doesNotThrow(() => stateOf(parentStatus, shape));
    assert.equal(stateOf(parentStatus, shape), 'idle');
  }
  assert.doesNotThrow(() => stateOf('not-a-map', makeCatalog()));

  // Task aggregation: the lone active session being a running child counts as 进行中;
  // another idle session on the same task still follows the existing 待推进 rule.
  const aggregateCatalog = makeCatalog();
  const aggregateStatus = new Map([
    ['p', { running: false }],
    ['c', { running: true }],
    ['i', { running: false }],
    ['u', { running: false, completionUnread: true }],
  ]);
  const exec = (sessionId) => ({ id: `e-${sessionId}`, kind: 'session', sessionId, label: sessionId });
  const card = model.buildTodayCardModel({
    data: {
      tasks: [
        { taskId: 't-only', title: '唯一会话', executors: [exec('p')] },
        { taskId: 't-mixed', title: '还有空闲会话', executors: [exec('p'), exec('i')] },
        { taskId: 't-unread', title: '还有未读会话', executors: [exec('p'), exec('u')] },
      ],
    },
    catalog: aggregateCatalog,
    statusBySession: aggregateStatus,
  });
  const byTask = new Map(card.tasks.map((task) => [task.taskId, task]));
  assert.deepEqual(byTask.get('t-only').sessions.map((row) => row.status), ['running']);
  assert.equal(byTask.get('t-only').aggregate.status, 'running');
  assert.deepEqual(byTask.get('t-mixed').sessions.map((row) => row.status), ['running', 'idle']);
  assert.equal(byTask.get('t-mixed').aggregate.status, 'advance');
  assert.deepEqual(byTask.get('t-unread').sessions.map((row) => row.status), ['running', 'unread']);
  assert.equal(byTask.get('t-unread').aggregate.status, 'unread');
  assert.equal(model.taskAggregateState(['running']).status, 'running');
  assert.equal(model.taskAggregateState(['running', 'idle']).status, 'advance');
});

test('popover session title falls back to catalog / manual / stored label without a titleCache', () => {
  const auto = { id: 'e', kind: 'session', sessionId: 's1', label: '存储名', labelSource: 'title' };
  assert.equal(model.todaySessionTitle(auto, { id: 's1', title: '目录标题' }, 's1'), '目录标题');
  assert.equal(model.todaySessionTitle({ ...auto, labelSource: 'manual' }, { id: 's1', title: '目录标题' }, 's1'), '存储名');
  assert.equal(model.todaySessionTitle(auto, null, 's1'), '存储名');
  assert.equal(model.todaySessionTitle({ ...auto, label: '' }, null, 's1'), 's1');
  assert.equal(model.todaySessionTitle({ ...auto, label: '' }, null, ''), '会话');
  // buildTodayCardModel has no titleCache parameter: a stray map is ignored.
  const built = model.buildTodayCardModel({
    data: { tasks: [{ taskId: 't', title: 'T', executors: [auto] }] },
    catalog: null,
    statusBySession: new Map(),
    titleCache: new Map([['s1', { title: '缓存标题' }]]),
  });
  assert.equal(built.tasks[0].sessions[0].title, '存储名');
});

test('optional DSH service subscriptions handle absent, late, replaced and unsubscribed services', async () => {
  const world = fixture();
  const win = makeWindow();
  const doc = makeDocument();
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.fetch = fakeFetch(world);
  new Function('window', 'document', 'globalThis', clientSource)(globalThis.window, globalThis.document, globalThis);
  const entry = win.__ModuleLoader__.entry;
  const module = entry.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  const registered = [];
  const slots = {
    register(meta, value) {
      registered.push({ meta, value });
      return () => {};
    },
    inject(name, fn) {
      const returned = fn();
      if (name === 'main' && returned?.next) returned.next();
    },
  };
  const handlers = {};
  module.apply({
    slots,
    get: (name) => (name === 'uiWorkspace' ? { openSession() {} } : name === 'layout' ? { toggleSidebar() {} } : null),
    effect: (fn) => { const out = fn(); return typeof out === 'function' ? out : () => {}; },
    inject: (deps, fn) => {
      if (Array.isArray(deps) && deps.includes('sessions')) handlers.sessions = fn;
      if (Array.isArray(deps) && deps.includes('uiSession:sessionStatus')) handlers.status = fn;
    },
  });
  const footer = registered.find((entry) => entry.meta?.name === 'sidebar.footer.action');
  assert.ok(footer);
  assert.equal(typeof handlers.sessions, 'function');
  assert.equal(typeof handlers.status, 'function');

  const card = new Rendered(footer.value, { wide: true });
  await settle(card, 8);
  card.click(card.byTestId('gg-ft-head')[0]);
  card.click(taskRows(card)[0]);
  let sessionRows = card.byTestId('gg-ft-session');
  assert.deepEqual(sessionRows.map((row) => row.props['data-status']), ['idle', 'idle'],
    'without the optional services every session is 空闲');

  // Late arrival: the services activate after mount; listeners attach and repaint.
  const catalog1 = makeCatalog({ s1: { title: '晚到的标题', running: true }, s2: { title: '问题提交' } });
  const status1 = makeSessionStatus({ s1: { running: true }, s2: { pendingInteraction: { kind: 'approval' }, running: true } });
  const current1 = makeCurrentSession('s1');
  let currentListeners = 0;
  const originalSubscribe = current1.current.subscribe;
  current1.current.subscribe = (fn) => {
    currentListeners += 1;
    const off = originalSubscribe(fn);
    return () => { currentListeners -= 1; off(); };
  };
  const sessionsCleanup1 = handlers.sessions({ sessions: catalog1 });
  const statusCleanup1 = handlers.status({ uiSession: { sessionStatus: status1, adapter: current1.adapter } });
  assert.equal(catalog1.list.listenerCount(), 1, 'catalog listener attached on late arrival');
  assert.equal(status1.listenerCount(), 1, 'status listener attached on late arrival');
  assert.equal(currentListeners, 1, 'current-session listener attached on late arrival');
  card.render();
  sessionRows = card.byTestId('gg-ft-session');
  assert.equal(sessionRows[0].props['data-status'], 'running');
  assert.equal(card.text(sessionRows[0]).includes('晚到的标题'), true);
  assert.equal(sessionRows[1].props['data-status'], 'pending');
  assert.equal(card.text(sessionRows[1]).includes('手写名'), true);
  assert.equal(card.byTestId('gg-ft-current').length, 1, '当前 marker follows the late current adapter');

  // Replacement: the old services are unsubscribed and the new ones subscribed.
  const catalog2 = makeCatalog({ s1: { title: '替换后的标题' }, s2: { title: '问题提交' } });
  const status2 = makeSessionStatus({ s1: {}, s2: { completionUnread: true } });
  handlers.sessions({ sessions: catalog2 });
  assert.equal(catalog1.list.listenerCount(), 0, 'old catalog service unsubscribed on replacement');
  assert.equal(catalog2.list.listenerCount(), 1, 'new catalog service subscribed on replacement');
  statusCleanup1();
  const statusCleanup2 = handlers.status({ uiSession: { sessionStatus: status2 } });
  assert.equal(status1.listenerCount(), 0, 'old status service unsubscribed on disposal');
  assert.equal(status2.listenerCount(), 1, 'new status service subscribed on replacement');
  assert.equal(currentListeners, 0, 'old current adapter unsubscribed on disposal');
  card.render();
  sessionRows = card.byTestId('gg-ft-session');
  assert.equal(sessionRows[0].props['data-status'], 'idle');
  assert.equal(card.text(sessionRows[0]).includes('替换后的标题'), true);
  assert.equal(sessionRows[1].props['data-status'], 'unread');

  // Disposal: every optional service is unsubscribed and the card keeps rendering.
  sessionsCleanup1();
  statusCleanup2();
  assert.equal(catalog2.list.listenerCount(), 0);
  assert.equal(status2.listenerCount(), 0);
  card.render();
  sessionRows = card.byTestId('gg-ft-session');
  assert.deepEqual(sessionRows.map((row) => row.props['data-status']), ['idle', 'idle']);
});


// ---------------------------------------------------------------------------
// DSH native archived-session open protection (issue #55)
// ---------------------------------------------------------------------------

test('archived session helpers: native archive set membership and prompt view follow changes', () => {
  assert.deepEqual(model.archivedSessionIdsOf({ archivedSessionIds: ['s1', 's2'] }), ['s1', 's2']);
  assert.deepEqual(model.archivedSessionIdsOf(null), []);
  assert.equal(model.isSessionArchived('s1', ['s1']), true);
  assert.equal(model.isSessionArchived('s1', []), false);
  assert.equal(model.isSessionArchived('', ['']), false);

  const prompt = { sessionId: 's1', phase: 'idle', error: null };
  const archivedView = model.archivedSessionPromptView(prompt, ['s1']);
  assert.equal(archivedView.sessionId, 's1');
  assert.equal(archivedView.archived, true);
  assert.equal(archivedView.title, '会话已归档');
  assert.equal(archivedView.actionLabel, '取消归档并打开');
  assert.equal(archivedView.actionDisabled, false);
  assert.equal(archivedView.error, null);

  const readyView = model.archivedSessionPromptView(prompt, []);
  assert.equal(readyView.archived, false);
  assert.equal(readyView.title, '会话已取消归档');
  assert.equal(readyView.actionLabel, '打开会话');
  assert.equal(readyView.actionDisabled, false);

  const busyView = model.archivedSessionPromptView({ sessionId: 's1', phase: 'unarchiving', error: null }, ['s1']);
  assert.equal(busyView.busy, true);
  assert.equal(busyView.actionDisabled, true);
  assert.equal(busyView.actionLabel, '正在取消归档…');

  const failedView = model.archivedSessionPromptView(
    { sessionId: 's1', phase: 'error', error: '取消归档并打开失败：boom' },
    ['s1'],
  );
  assert.equal(failedView.error, '取消归档并打开失败：boom');
  assert.equal(failedView.actionLabel, '取消归档并打开');
  assert.equal(model.archivedSessionPromptView(null, ['s1']), null);
});

test('archived open: protected open refuses archived sessions and missing workspaces keeps old behavior', async () => {
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const workspaces = makeWorkspaces(['s1']);
  const env = await loadPlugin(world, { catalog, status, current, workspaces });
  assert.equal(env.model.openSessionOutcome('s1'), 'archived');
  assert.equal(env.model.openSessionById('s1'), false);
  assert.deepEqual(env.opened, [], 'archived session never reaches uiWorkspace.openSession');
  assert.deepEqual(env.model.readArchivedSessionIds(), ['s1']);
  assert.equal(env.model.isSessionArchived('s1', env.model.readArchivedSessionIds()), true);

  assert.equal(env.model.openSessionOutcome('s2'), 'opened');
  assert.deepEqual(env.opened, ['s2'], 'unarchived session opens directly like before');
  assert.equal(env.model.openSessionById('s2'), true);
  assert.deepEqual(env.opened, ['s2', 's2']);
  assert.equal(env.model.openSessionOutcome(''), 'ignored');

  // Archive snapshot changes are read live through the reusable helper.
  workspaces.setArchived([]);
  assert.deepEqual(env.model.readArchivedSessionIds(), []);
  assert.equal(env.model.openSessionById('s1'), true);
  assert.deepEqual(env.opened, ['s2', 's2', 's1']);

  // Missing service: old direct-open behavior, no throw, no archived notice.
  const world2 = fixture();
  const services2 = fixtureServices();
  const env2 = await loadPlugin(world2, services2);
  assert.equal(env2.model.readArchivedSessionIds().length, 0);
  assert.equal(env2.model.openSessionOutcome('s1'), 'opened');
  assert.equal(env2.model.openSessionById('s1'), true);
  assert.deepEqual(env2.opened, ['s1', 's1']);
  const page2 = await mountCard(env2, { wide: true });
  page2.click(page2.byTestId('gg-ft-head')[0]);
  page2.click(taskRows(page2)[0]);
  page2.click(page2.byTestId('gg-ft-session')[0]);
  assert.deepEqual(env2.opened, ['s1', 's1', 's1']);
  assert.equal(page2.byTestId('gg-archived-session').length, 0);
});

test('archived open: late workspaces service intercepts, cleanup restores direct open', async () => {
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const env = await loadPlugin(world, { catalog, status, current });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);
  page.click(taskRows(page)[0]);
  page.click(page.byTestId('gg-ft-session')[0]);
  assert.deepEqual(env.opened, ['s1'], 'without workspaces the session opens directly');

  const workspaces = makeWorkspaces(['s1']);
  const cleanup = env.handlers.workspaces({ workspaces });
  assert.equal(workspaces.list.listenerCount(), 1, 'archive snapshot subscribed on late arrival');
  page.render();
  page.click(taskRows(page)[0]);
  page.click(page.byTestId('gg-ft-session')[0]);
  assert.deepEqual(env.opened, ['s1'], 'late archive service now intercepts the archived session');
  assert.equal(page.byTestId('gg-archived-session').length, 1);

  cleanup();
  assert.equal(workspaces.list.listenerCount(), 0, 'archive subscription torn down with the service');
  page.render();
  assert.equal(page.byTestId('gg-archived-session').length, 1, 'an already open notice stays visible');
  const dialog = page.byTestId('gg-archived-session')[0];
  const cancel = within(dialog, (node) => node.type === 'button' && page.text(node) === '取消');
  page.click(cancel);
  assert.equal(page.byTestId('gg-archived-session').length, 0, 'notice can be dismissed');
  page.click(taskRows(page)[0]);
  page.click(page.byTestId('gg-ft-session')[0]);
  assert.deepEqual(env.opened, ['s1', 's1'], 'after service disposal old direct-open behavior returns');
});

test('archived open: footer card intercepts archived session, unarchive then waits for snapshot then opens', async () => {
  recordedIntervals.length = 0;
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const workspaces = makeWorkspaces(['s1']);
  const unarchiveCalls = [];
  let releaseUnarchive;
  const unarchiveGate = new Promise((resolve) => { releaseUnarchive = resolve; });
  const env = await loadPlugin(world, {
    catalog, status, current, workspaces,
    unarchiveSession: async (sessionId) => {
      unarchiveCalls.push(sessionId);
      await unarchiveGate;
    },
  });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);
  page.click(taskRows(page)[0]);
  page.click(page.byTestId('gg-ft-session')[0]);

  assert.deepEqual(env.opened, [], 'archived click never calls openSession');
  let dialog = page.byTestId('gg-archived-session')[0];
  assert.ok(dialog, 'archived notice is rendered');
  assert.equal(dialog.props['data-state'], 'archived');
  assert.equal(page.text(dialog).includes('会话已归档'), true);
  let action = page.byTestId('gg-archived-action')[0];
  assert.equal(page.text(action), '取消归档并打开');
  assert.equal(action.props.disabled, false);
  assert.deepEqual(unarchiveCalls, [], 'ordinary open click never auto-unarchives');

  page.click(action);
  page.render();
  assert.deepEqual(unarchiveCalls, ['s1'], 'the explicit action starts unarchive once');
  assert.deepEqual(env.opened, [], 'open waits for unarchive to finish and the archive snapshot to update');
  dialog = page.byTestId('gg-archived-session')[0];
  assert.equal(dialog.props['data-state'], 'unarchiving');
  assert.equal(page.byTestId('gg-archived-action')[0].props.disabled, true);
  assert.equal(page.text(page.byTestId('gg-archived-action')[0]), '正在取消归档…');

  // Unarchive promise settles, but DSH's archive snapshot still lists s1: keep waiting.
  releaseUnarchive();
  await settle(page, 3);
  assert.deepEqual(env.opened, [], 'still waiting while archivedSessionIds contains s1');

  // Archive snapshot drops s1: open the same original session and close the notice.
  workspaces.setArchived([]);
  await settle(page, 5);
  assert.deepEqual(env.opened, ['s1']);
  assert.equal(page.byTestId('gg-archived-session').length, 0);
  assert.equal(workspaces.list.listenerCount(), 1, 'one archive subscription, no polling');
  assert.equal(recordedIntervals.length, 0, 'no polling timer created');
});

test('archived open: unarchive failure shows a visible error and never opens a blank session', async () => {
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const workspaces = makeWorkspaces(['s1']);
  let unarchiveCalls = 0;
  const env = await loadPlugin(world, {
    catalog, status, current, workspaces,
    unarchiveSession: async () => {
      unarchiveCalls += 1;
      throw new Error('network down');
    },
  });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);
  page.click(taskRows(page)[0]);
  page.click(page.byTestId('gg-ft-session')[0]);
  page.click(page.byTestId('gg-archived-action')[0]);
  await settle(page, 4);

  assert.equal(unarchiveCalls, 1);
  assert.deepEqual(env.opened, [], 'failed unarchive must not call openSession');
  const dialog = page.byTestId('gg-archived-session')[0];
  assert.ok(dialog, 'archived notice stays visible');
  assert.equal(dialog.props['data-state'], 'archived');
  const error = page.byTestId('gg-archived-error')[0];
  assert.ok(error, 'failure is visible in the notice');
  assert.equal(error.props.role, 'alert');
  assert.equal(page.text(error).includes('取消归档并打开失败'), true);
  assert.equal(page.text(error).includes('network down'), true);
  assert.equal(page.byTestId('gg-archived-action')[0].props.disabled, false, 'the action can be retried');
});

test('archived open: archive snapshot changes update the notice state and button without unarchiving', async () => {
  const world = fixture();
  const { catalog, status, current } = fixtureServices();
  const workspaces = makeWorkspaces(['s1']);
  let unarchiveCalls = 0;
  const env = await loadPlugin(world, {
    catalog, status, current, workspaces,
    unarchiveSession: async () => { unarchiveCalls += 1; },
  });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);
  page.click(taskRows(page)[0]);
  page.click(page.byTestId('gg-ft-session')[0]);
  assert.equal(page.byTestId('gg-archived-session')[0].props['data-state'], 'archived');

  // Someone unarchives it in DSH's own workspace UI while the notice is open.
  workspaces.setArchived([]);
  assert.equal(page.dirty, true, 'archive subscription repaints immediately');
  page.render();
  let dialog = page.byTestId('gg-archived-session')[0];
  assert.equal(dialog.props['data-state'], 'ready');
  assert.equal(page.text(dialog).includes('会话已取消归档'), true);
  let action = page.byTestId('gg-archived-action')[0];
  assert.equal(page.text(action), '打开会话');
  assert.equal(action.props.disabled, false);

  page.click(action);
  await settle(page, 2);
  assert.equal(unarchiveCalls, 0, 'opening a no-longer-archived session does not unarchive');
  assert.deepEqual(env.opened, ['s1']);
  assert.equal(page.byTestId('gg-archived-session').length, 0);

  // Re-archive: the next click intercepts again (no stale unarchived assumption).
  workspaces.setArchived(['s1']);
  page.render();
  page.click(taskRows(page)[0]);
  page.click(page.byTestId('gg-ft-session')[0]);
  dialog = page.byTestId('gg-archived-session')[0];
  assert.equal(dialog.props['data-state'], 'archived');
  assert.equal(page.text(dialog).includes('会话已归档'), true);
  assert.equal(page.text(page.byTestId('gg-archived-action')[0]), '取消归档并打开');
});


// ---------------------------------------------------------------------------
// Executor archive and terminal-task priority (issue #56)
// ---------------------------------------------------------------------------

test('host snapshot carries task status and per-mount archive state and syncs DSH archive one way', async () => {
  const native = { ids: [] };
  const host = await makeHost('2027-01-01', { listArchivedSessionIds: () => native.ids });
  const active = await host.service.createTask({ graphId: host.graph.id, title: '进行中任务' });
  const done = await host.service.createTask({ graphId: host.graph.id, title: '已完成任务' });
  const closed = await host.service.createTask({ graphId: host.graph.id, title: '已关闭任务' });
  for (const task of [active, done, closed]) await host.focus.add({ taskId: task.id });
  const eActive = await host.putExecutor(active.id, { sessionId: 's1', label: '活跃分支' });
  const eManual = await host.putExecutor(active.id, { sessionId: 's2', label: '手动归档分支' });
  await host.putExecutor(done.id, { sessionId: 's3', label: '完成分支' });
  // Seed terminal statuses directly so the tasks remain in today's snapshot:
  // normal closing removes the today slot, while the snapshot still has to
  // carry whatever status the task record holds.
  await host.service.tasks.put(done.id, { ...host.service.tasks.get(done.id), status: 'done' });
  await host.service.tasks.put(closed.id, { ...host.service.tasks.get(closed.id), status: 'dropped' });
  await host.executors.update(eManual.id, { archived: true });
  // DSH natively archives s1: the snapshot read propagates it and persists it.
  native.ids = ['s1'];
  const snapshot = await host.sidebarToday.snapshot();
  const byTask = new Map(snapshot.tasks.map((task) => [task.taskId, task]));
  assert.equal(byTask.get(active.id).status, 'todo');
  assert.equal(byTask.get(done.id).status, 'done');
  assert.equal(byTask.get(closed.id).status, 'dropped');
  const executors = byTask.get(active.id).executors;
  assert.deepEqual(executors.map((row) => [row.id, row.archived]), [[eActive.id, true], [eManual.id, true]]);
  assert.equal(executors.every((row) => typeof row.archivedAt === 'number'), true);
  assert.equal(host.service.executors.get(eActive.id).archived, true, 'auto archive persisted');
  assert.deepEqual(host.reads, { sessions: 0, live: 0, titles: 0 }, 'archive sync never reads sessions/titles');

  // Canceling the DSH archive leaves the executor archived until manual restore.
  native.ids = [];
  const after = await host.sidebarToday.snapshot();
  assert.equal(after.tasks.find((task) => task.taskId === active.id).executors.every((row) => row.archived), true);
  const restored = await host.executors.update(eActive.id, { archived: false });
  assert.equal(restored.archived, false);
  const final = await host.sidebarToday.snapshot();
  assert.deepEqual(
    final.tasks.find((task) => task.taskId === active.id).executors.map((row) => [row.id, row.archived]),
    [[eActive.id, false], [eManual.id, true]],
    'manual archive/restore are per mount',
  );
});

test('task aggregate: archived executors are excluded from badges, counts and tooltips', () => {
  assert.equal(model.isExecutorArchived({ archived: true }), true);
  assert.equal(model.isExecutorArchived({ archivedAt: 123 }), true);
  assert.equal(model.isExecutorArchived({ archived: false, archivedAt: null }), false);
  assert.equal(model.isExecutorArchived(null), false);

  // Archived pending/unread never count, even when they outrank active sessions.
  const pendingArchived = model.taskAggregateState([
    { status: 'pending', archived: true },
    { status: 'unread', archivedAt: 10 },
    { status: 'running' },
  ]);
  assert.equal(pendingArchived.status, 'running');
  assert.equal(pendingArchived.count, null);
  assert.equal(pendingArchived.total, 1);
  assert.equal(pendingArchived.counts.pending, 0);
  assert.equal(pendingArchived.counts.unread, 0);
  assert.equal(pendingArchived.tooltip, '进行中 1', 'tooltip composition excludes archived rows');

  // Active pending counts only the active rows, tooltip lists active composition.
  const mixed = model.taskAggregateState([
    { status: 'pending' }, { status: 'pending', archived: true }, { status: 'idle' },
  ]);
  assert.equal(mixed.status, 'pending');
  assert.equal(mixed.count, 1);
  assert.equal(mixed.total, 2);
  assert.equal(mixed.tooltip, '待确认 1 · 空闲 1');

  // All archived (no active session) with a non-terminal task → 待推进.
  const allArchived = model.taskAggregateState([
    { status: 'pending', archived: true }, { status: 'running', archivedAt: 5 },
  ]);
  assert.equal(allArchived.status, 'advance');
  assert.equal(allArchived.count, null);
  assert.equal(allArchived.total, 0);
  assert.equal(allArchived.tooltip, '会话都已归档');

  // No executors at all → 待推进 (unchanged).
  const none = model.taskAggregateState([], 'doing');
  assert.equal(none.status, 'advance');
  assert.equal(none.tooltip, '暂无会话');

  // Partial running + idle (active) stays 待推进; running only when all active run.
  assert.equal(model.taskAggregateState([{ status: 'running' }, { status: 'idle', archived: true }]).status, 'running');
  assert.equal(model.taskAggregateState([{ status: 'running' }, { status: 'running', archived: true }]).status, 'running');
  assert.equal(model.taskAggregateState([{ status: 'running' }, { status: 'idle' }]).status, 'advance');
  const failedArchived = model.taskAggregateState([{ status: 'failed', archived: true }, { status: 'idle' }]);
  assert.equal(failedArchived.status, 'advance');
  assert.equal(failedArchived.failed, false);
});

test('task aggregate: terminal task status wins over sessions and archived rows', () => {
  for (const [taskStatus, label, tooltip] of [['done', '已完成', '任务已完成'], ['dropped', '已关闭', '任务已关闭']]) {
    const agg = model.taskAggregateState([{ status: 'pending' }, { status: 'unread' }], taskStatus);
    assert.equal(agg.status, taskStatus);
    assert.equal(agg.count, null);
    assert.equal(agg.failed, false);
    assert.equal(agg.total, 0);
    assert.equal(agg.counts.pending, 0);
    assert.equal(agg.tooltip, tooltip);
    assert.equal(model.TODAY_AGG_LABEL[taskStatus], label);
  }
  assert.equal(model.TODAY_AGG_LABEL.done, '已完成');
  assert.equal(model.TODAY_AGG_LABEL.dropped, '已关闭');
});

test('card model: archived sessions stay listed with real state while aggregate ignores them; task status wins', () => {
  const built = model.buildTodayCardModel({
    data: {
      tasks: [
        {
          taskId: 't1', title: '活跃任务', status: 'todo',
          executors: [
            { id: 'e-run', kind: 'session', sessionId: 's-run', label: '跑' },
            { id: 'e-arch', kind: 'session', sessionId: 's-arch', label: '已归档', archived: true, archivedAt: 5 },
          ],
        },
        {
          taskId: 't2', title: '全部归档', status: 'doing',
          executors: [{ id: 'e-p', kind: 'session', sessionId: 's-pending', label: '归档待确认', archived: true }],
        },
        {
          taskId: 't3', title: '完成', status: 'done',
          executors: [{ id: 'e-done', kind: 'session', sessionId: 's-pending', label: '完成会话' }],
        },
        {
          taskId: 't4', title: '关闭', status: 'dropped',
          executors: [{ id: 'e-drop', kind: 'session', sessionId: 's-run', label: '关闭会话' }],
        },
      ],
    },
    catalog: {
      phase: 'ready',
      ids: ['s-run', 's-arch', 's-pending'],
      byId: {
        's-run': { id: 's-run', title: '运行中会话' },
        's-arch': { id: 's-arch', title: '空闲归档会话' },
        's-pending': { id: 's-pending', title: '待确认会话' },
      },
    },
    statusBySession: new Map([
      ['s-run', { running: true }],
      ['s-arch', { running: false }],
      ['s-pending', { pendingInteraction: { kind: 'question' } }],
    ]),
  });
  const byId = new Map(built.tasks.map((task) => [task.taskId, task]));
  assert.equal(byId.get('t1').status, 'todo');
  assert.deepEqual(byId.get('t1').sessions.map((row) => [row.sessionId, row.archived, row.status]), [
    ['s-run', false, 'running'],
    ['s-arch', true, 'idle'],
  ]);
  assert.equal(byId.get('t1').aggregate.status, 'running', 'only the active running session counts');
  assert.equal(byId.get('t1').aggregate.tooltip, '进行中 1');
  assert.equal(byId.get('t2').sessions[0].archived, true);
  assert.equal(byId.get('t2').sessions[0].status, 'pending', 'real DSH state stays visible');
  assert.equal(byId.get('t2').aggregate.status, 'advance');
  assert.equal(byId.get('t2').aggregate.tooltip, '会话都已归档');
  assert.equal(byId.get('t3').aggregate.status, 'done');
  assert.equal(byId.get('t4').aggregate.status, 'dropped');
  assert.deepEqual(built.counts, { pending: 0, unread: 0, running: 1, advance: 1 });
});

function archiveFixture() {
  return {
    snapshotError: false,
    calls: [],
    snapshot: {
      date: '2027-01-01',
      tasks: [
        {
          taskId: 't-active', title: '活跃任务', status: 'todo',
          executors: [
            { id: 'e-run', kind: 'session', sessionId: 's-run', label: '正在跑', labelSource: 'title' },
            { id: 'e-arch', kind: 'session', sessionId: 's-arch', label: '已归档空闲', labelSource: 'title', archived: true, archivedAt: 5 },
          ],
        },
        {
          taskId: 't-all-archived', title: '全部归档任务', status: 'doing',
          executors: [
            { id: 'e-pending-arch', kind: 'session', sessionId: 's-pending', label: '归档待确认', labelSource: 'title', archived: true, archivedAt: 6 },
          ],
        },
        {
          taskId: 't-done', title: '已完成任务', status: 'done',
          executors: [{ id: 'e-done', kind: 'session', sessionId: 's-pending', label: '完成会话', labelSource: 'title' }],
        },
        {
          taskId: 't-dropped', title: '已关闭任务', status: 'dropped', executors: [],
        },
      ],
    },
  };
}

test('footer card: archived rows are hidden from the popover and excluded from its count; badges ignore them, terminal labels win', async () => {
  recordedIntervals.length = 0;
  const world = archiveFixture();
  const catalog = makeCatalog({
    's-run': { title: '运行中会话' },
    's-arch': { title: '归档空闲会话' },
    's-pending': { title: '待确认会话' },
  });
  const status = makeSessionStatus({
    's-run': { running: true },
    's-arch': { running: false },
    's-pending': { pendingInteraction: { kind: 'question' } },
  });
  const env = await loadPlugin(world, { catalog, status, current: makeCurrentSession('s-arch') });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);
  const rows = taskRows(page);
  assert.deepEqual(rows.map((row) => row.props['data-task-id']), ['t-active', 't-all-archived', 't-done', 't-dropped']);

  const bActive = badgeOf(page, rows[0]);
  assert.equal(bActive.props['data-status'], 'running', 'archived idle session no longer makes the task 待推进');
  assert.equal(page.text(bActive), '进行中');
  assert.equal(bActive.props.title, '进行中 1', 'archived rows are not in the tooltip composition');
  assert.equal(bActive.props['data-count'], undefined);

  const bArchived = badgeOf(page, rows[1]);
  assert.equal(bArchived.props['data-status'], 'advance', 'all archived but task not ended → 待推进');
  assert.equal(page.text(bArchived), '待推进');
  assert.equal(bArchived.props.title, '会话都已归档');

  const bDone = badgeOf(page, rows[2]);
  assert.equal(bDone.props['data-status'], 'done');
  assert.equal(page.text(bDone), '已完成');
  assert.equal(bDone.props.title, '任务已完成');
  const bDropped = badgeOf(page, rows[3]);
  assert.equal(bDropped.props['data-status'], 'dropped');
  assert.equal(page.text(bDropped), '已关闭');
  assert.equal(bDropped.props.title, '任务已关闭');

  // Popover: only the active session is listed and counted; the archived row
  // disappears along with its 已归档 tag and archived styling.
  page.click(rows[0]);
  let pop = page.byTestId('gg-ft-pop')[0];
  assert.match(page.text(pop), /任务会话 · 1 个会话/);
  let sessionRows = page.byTestId('gg-ft-session');
  assert.deepEqual(sessionRows.map((row) => [row.props['data-session-id'], row.props['data-status']]), [
    ['s-run', 'running'],
  ]);
  assert.equal(sessionRows[0].props['data-archived'], undefined);
  assert.equal(page.byTestId('gg-ft-sess-archived').length, 0);
  assert.equal(page.text(pop).includes('已归档'), false);
  assert.equal(page.text(pop).includes('归档空闲会话'), false, 'the archived session is not rendered at all');
  page.click(sessionRows[0]);
  assert.deepEqual(env.opened, ['s-run'], 'active session row still opens the session');

  // All-archived task popover: no archived rows, zero count, explicit empty state.
  page.click(taskRows(page)[1]);
  pop = page.byTestId('gg-ft-pop')[0];
  assert.match(page.text(pop), /任务会话 · 0 个会话/);
  assert.equal(page.byTestId('gg-ft-session').length, 0);
  assert.equal(page.byTestId('gg-ft-sess-archived').length, 0);
  assert.equal(page.text(page.byTestId('gg-ft-pop-empty')[0]), '没有未归档的关联会话');

  // Task with no associated sessions keeps the original empty state.
  page.click(taskRows(page)[3]);
  pop = page.byTestId('gg-ft-pop')[0];
  assert.match(page.text(pop), /任务会话 · 0 个会话/);
  assert.equal(page.byTestId('gg-ft-session').length, 0);
  assert.equal(page.text(page.byTestId('gg-ft-pop-empty')[0]), '这个任务暂时没有关联会话');
  assert.equal(recordedIntervals.length, 0, 'no timer added for archive state');
});

test('footer card popover hides both manually archived and DSH-native propagated archived sessions', async () => {
  const native = { ids: [] };
  const host = await makeHost('2027-01-01', { listArchivedSessionIds: () => native.ids });
  const mixed = await host.service.createTask({ graphId: host.graph.id, title: '混合归档任务' });
  const allArchived = await host.service.createTask({ graphId: host.graph.id, title: '全部归档任务' });
  for (const task of [mixed, allArchived]) await host.focus.add({ taskId: task.id });
  await host.putExecutor(mixed.id, { sessionId: 's-active', label: '活跃会话', labelSource: 'title' });
  const mixedManual = await host.putExecutor(mixed.id, { sessionId: 's-manual', label: '手动归档会话', labelSource: 'title' });
  await host.putExecutor(mixed.id, { sessionId: 's-native', label: '原生归档会话', labelSource: 'title' });
  const allManualOnly = await host.putExecutor(allArchived.id, { sessionId: 's-manual-only', label: '手动归档会话', labelSource: 'title' });
  const allManual = await host.putExecutor(allArchived.id, { sessionId: 's-manual-two', label: '另一个手动归档会话', labelSource: 'title' });
  const allNative = await host.putExecutor(allArchived.id, { sessionId: 's-native-only', label: '原生归档会话', labelSource: 'title' });
  // Manual archive and DSH native archive (propagated one way on snapshot read).
  await host.executors.update(mixedManual.id, { archived: true });
  await host.executors.update(allManualOnly.id, { archived: true });
  await host.executors.update(allManual.id, { archived: true });
  native.ids = ['s-native', 's-native-only'];
  const snapshot = await host.sidebarToday.snapshot();
  assert.equal(host.service.executors.get(mixedManual.id).archived, true, 'manual archive persisted');
  assert.equal(host.service.executors.get(allNative.id).archived, true, 'DSH native archive propagated');
  const mixedRows = snapshot.tasks.find((task) => task.taskId === mixed.id).executors;
  assert.deepEqual(mixedRows.map((row) => [row.sessionId, row.archived]), [
    ['s-active', false], ['s-manual', true], ['s-native', true],
  ]);
  assert.equal(snapshot.tasks.find((task) => task.taskId === allArchived.id).executors.every((row) => row.archived), true);

  const world = { snapshotError: false, calls: [], snapshot };
  const catalog = makeCatalog({
    's-active': { title: '活跃会话' },
    's-manual': { title: '手动归档会话' },
    's-native': { title: '原生归档会话' },
    's-manual-only': { title: '手动归档会话' },
    's-manual-two': { title: '另一个手动归档会话' },
    's-native-only': { title: '原生归档会话' },
  });
  const status = makeSessionStatus({
    's-active': { running: true },
    's-manual': { pendingInteraction: { kind: 'question' } },
    's-native': { completionUnread: true },
    's-manual-only': { running: false },
    's-manual-two': { completionFailed: true, completionUnread: true },
    's-native-only': { pendingInteraction: { kind: 'approval' } },
  });
  const env = await loadPlugin(world, { catalog, status, current: makeCurrentSession('s-native') });
  const page = await mountCard(env, { wide: true });
  page.click(page.byTestId('gg-ft-head')[0]);
  const rowOf = (taskId) => taskRows(page).find((row) => row.props['data-task-id'] === taskId);
  assert.ok(rowOf(mixed.id));
  assert.ok(rowOf(allArchived.id));

  // Outer badges still ignore every archived row (including pending/unread ones).
  assert.equal(badgeOf(page, rowOf(mixed.id)).props['data-status'], 'running');
  assert.equal(badgeOf(page, rowOf(mixed.id)).props.title, '进行中 1');
  assert.equal(badgeOf(page, rowOf(allArchived.id)).props['data-status'], 'advance');
  assert.equal(badgeOf(page, rowOf(allArchived.id)).props.title, '会话都已归档');

  // Mixed task popover: only the active session remains, and the count is 1.
  page.click(rowOf(mixed.id));
  let pop = page.byTestId('gg-ft-pop')[0];
  assert.match(page.text(pop), /任务会话 · 1 个会话/);
  let sessionRows = page.byTestId('gg-ft-session');
  assert.deepEqual(sessionRows.map((row) => [row.props['data-session-id'], row.props['data-status']]), [
    ['s-active', 'running'],
  ]);
  assert.equal(page.byTestId('gg-ft-sess-archived').length, 0);
  assert.equal(page.text(pop).includes('已归档'), false);
  assert.equal(page.text(pop).includes('手动归档会话'), false);
  assert.equal(page.text(pop).includes('原生归档会话'), false);
  page.click(sessionRows[0]);
  assert.deepEqual(env.opened, ['s-active']);

  // All-archived task (manual + native) popover: empty state, no archived rows.
  page.click(rowOf(allArchived.id));
  pop = page.byTestId('gg-ft-pop')[0];
  assert.match(page.text(pop), /任务会话 · 0 个会话/);
  assert.equal(page.byTestId('gg-ft-session').length, 0);
  assert.equal(page.byTestId('gg-ft-sess-archived').length, 0);
  assert.equal(page.text(page.byTestId('gg-ft-pop-empty')[0]), '没有未归档的关联会话');
});

test('collapsed rail: terminal or fully-archived tasks never light the reminder dot', async () => {
  const world = {
    snapshotError: false,
    calls: [],
    snapshot: {
      date: '2027-01-01',
      tasks: [
        { taskId: 't-done', title: '完成', status: 'done', executors: [{ id: 'e1', kind: 'session', sessionId: 's1', label: 'a' }] },
        { taskId: 't-drop', title: '关闭', status: 'dropped', executors: [] },
        { taskId: 't-arch', title: '归档', status: 'todo', executors: [{ id: 'e2', kind: 'session', sessionId: 's2', label: 'b', archived: true }] },
        { taskId: 't-active', title: '活跃', status: 'todo', executors: [{ id: 'e3', kind: 'session', sessionId: 's3', label: 'c' }] },
      ],
    },
  };
  const catalog = makeCatalog({ s1: { title: 'a' }, s2: { title: 'b' }, s3: { title: 'c' } });
  const status = makeSessionStatus({
    s1: { pendingInteraction: { kind: 'approval' } },
    s2: { completionUnread: true },
    s3: { running: false },
  });
  const env = await loadPlugin(world, { catalog, status, current: makeCurrentSession(null) });
  const page = await mountCard(env, { wide: false });
  const rail = page.byTestId('gg-ft-rail')[0];
  assert.ok(rail);
  const dot = within(rail, (node) => node.props?.className === 'gg-ft-rail-dot');
  assert.equal(dot, null, 'terminal and fully-archived tasks do not trigger the rail reminder dot');

  // An active pending session still lights it (the archived row never does).
  status.set('s3', { pendingInteraction: { kind: 'question' } });
  page.render();
  const activeDot = within(page.byTestId('gg-ft-rail')[0], (node) => node.props?.className === 'gg-ft-rail-dot');
  assert.ok(activeDot);
  assert.equal(activeDot.props['data-status'], 'pending');
});

test('archive and card code adds no polling timer (client keeps only the existing bar refresh)', () => {
  const intervals = clientSource.match(/setInterval\s*\(/g) ?? [];
  assert.equal(intervals.length, 1, 'only the pre-existing session-bar refresh uses setInterval');
  assert.equal(clientSource.includes('syncWorkspaceArchives'), false, 'client never polls the Host archive sync');
});
