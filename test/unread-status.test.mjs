// 会话执行者「未读」状态（issue #38 / #48）：用 DSH 自带的 uiSession:sessionStatus
// 的 completionUnread 派生未读（failed 是未读的红色变体），不另存已读状态。
//
// 这里用一个很小的 React 替身展开 client.js 的页面组件，并让
// useSyncExternalStore 真正订阅假的状态表：验证今日行 chip / 标题标签 / 抽屉 /
// 依赖链 / 会话栏的分组与汇总、优先级、人执行者、无服务降级，以及已读后经订阅
// 回到空闲。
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
const tick = () => new Promise((resolve) => rawSetTimeout(resolve, 0));

// ---------------------------------------------------------------------------
// Tiny React stand-in: expand function components and keep hooks per instance.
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

  clickable(pattern) {
    return this.nodes().find((node) => node.type === 'button' && pattern.test(Rendered.text(node)));
  }
}

/** First descendant of `root` matching `predicate`. */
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
// Fixture: one task per status, plus a running+unread, a human and an unknown session.
// ---------------------------------------------------------------------------

const respond = (data, extra = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, data, ...extra }),
});

function makeWorld() {
  const now = Date.now();
  const task = (id, title) => ({
    id, graphId: 'g1', title, status: 'todo', parentId: null, sortKey: 'a', touchDays: 0,
    parkedAt: null, collapsed: false, updatedAt: 1, createdAt: 1,
  });
  const tasks = [
    task('t1', '混合任务'),
    task('t2', '失败任务'),
    task('t3', '未读任务'),
    task('t4', '空闲任务'),
  ];
  const executor = (id, taskId, kind, sessionId, label, state) => ({
    id, taskId, kind, sessionId, personId: null, label, labelSource: 'manual', intent: '',
    state, note: '', orphaned: false, lastActiveAt: now, createdAt: now, updatedAt: now,
  });
  const executors = [
    executor('e-human', 't1', 'human', null, '张三', 'idle'),
    executor('e-unread', 't1', 'session', 's1', '跑完未读', 'idle'),
    executor('e-run2', 't1', 'session', 's6', '并行进行中', 'running'),
    executor('e-fail', 't2', 'session', 's2', '失败会话', 'idle'),
    executor('e-wait', 't3', 'session', 's3', '未读会话', 'waiting'),
    executor('e-idle', 't4', 'session', 's5', '空闲会话', 'idle'),
    executor('e-unknown', 't4', 'session', 's9', '未知会话', 'idle'),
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
    graphs: [{ id: 'g1', name: '未读测试图', kind: 'goal', createdAt: 1, updatedAt: 1, archivedAt: null }],
    tasks,
    links: [],
    executors,
    todayRows: tasks.map((item, index) => ({
      id: `row-${index}`, taskId: item.id, task: item, order: 4 - index, pushed: false, intent: '', source: 'manual',
    })),
    dayRows: {},
    // Plugin-only /sessionbar shape: mount rows + receipt-only rows; the
    // client derives the four primary states from DSH's status table.
    bar: {
      rows: [
        barRow('e-unread'),
        barRow('e-run2'),
        barRow('e-fail'),
        barRow('e-wait', { receipt: { id: 'r1', at: now, text: '看一下' } }),
        barRow('e-idle'),
        barRow('e-unknown'),
      ],
      receipts: [],
    },
    calls: [],
  };
}

function fakeFetch(world) {
  return async (url, init = {}) => {
    // Yield a macrotask per request so the test render loop can flush state
    // between sequential API reads (the real app renders during network waits).
    await tick();
    const parsed = new URL(String(url), 'http://127.0.0.1:8050/');
    const path = parsed.pathname.replace(/^\/goal-graph\/api/, '');
    const method = String(init.method ?? 'GET').toUpperCase();
    world.calls.push({ path, method, query: parsed.search });
    if (method === 'GET' && path === '/graphs') return respond(world.graphs);
    if (method === 'GET' && path === `/graphs/${world.graphId}/board`) {
      return respond({ graph: world.graphs[0], tasks: world.tasks, links: world.links, executors: world.executors, events: {} });
    }
    if (method === 'GET' && path === '/today') {
      if (parsed.searchParams.has('date')) return respond(world.dayRows?.[parsed.searchParams.get('date')] ?? []);
      return respond(world.todayRows, { next: [], blocked: [] });
    }
    if (method === 'GET' && path === '/inbox') return respond([]);
    if (method === 'GET' && path === '/workspaces') return respond({ workspaces: [] });
    if (method === 'GET' && path === '/sessions') return respond({ sessions: [], workspaces: [] });
    if (method === 'GET' && path === '/sessionbar') return respond(world.bar);
    if (method === 'GET' && /^\/tasks\/[^/]+$/.test(path)) return respond({ events: [], ancestors: [], blocked: false });
    return respond(null);
  };
}

/** A fake `uiSession:sessionStatus` service with the real snapshot shape. */
function makeSessionStatus(initial) {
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
  };
}

async function loadPage(world, { status = null } = {}) {
  let entry = null;
  globalThis.window = { __ModuleLoader__: { load: (value) => { entry = value; } } };
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.fetch = fakeFetch(world);
  globalThis.document = {
    baseURI: 'http://127.0.0.1:8050/',
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { append() {} },
  };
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
      const scope = { uiWorkspace: null, sessions: undefined };
      if (Array.isArray(deps) && deps.includes('uiSession:sessionStatus')) {
        if (!status) return () => {};
        scope.uiSession = { sessionStatus: status };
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
  for (let turn = 0; turn < 24; turn += 1) {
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

const statusNodeFor = (page, name) => page.byTestId('gg-exec-status')
  .find((node) => page.text(node).includes(name));

const makeStatus = () => makeSessionStatus({
  s1: { completionUnread: true, completionFailed: false },
  s6: { completionUnread: true, running: true },
  s2: { completionUnread: true, completionFailed: true },
  s3: { completionUnread: true },
  s5: { completionUnread: false },
});

// ---------------------------------------------------------------------------

test('unread shows 未读, running keeps priority, failed is the red variant, receipts/declarations never decide state', async () => {
  const world = makeWorld();
  const status = makeStatus();
  const page = await mount(world, { status });

  // Today chips: unread → 未读 (data-group=unread, distinct chip visual);
  // running+unread → 进行中; declared waiting + receipt + unread stays 未读;
  // failed unread is the red 失败 variant inside the unread group; idle/unknown → 空闲.
  const unread = statusNodeFor(page, '跑完未读');
  assert.equal(page.text(unread), '跑完未读 · 未读');
  assert.equal(unread.props['data-group'], 'unread');
  assert.equal(unread.props['data-state'], 'unread');
  const unreadChip = page.nodes().find((node) => node.type === 'button'
    && String(node.props?.className ?? '').split(/\s+/).includes('gg-chip')
    && page.text(node).includes('跑完未读'));
  assert.ok(unreadChip, '今日行 unread chip is a button');
  assert.match(unreadChip.props.className, /(^|\s)unread(\s|$)/, 'chip carries its own unread visual class');
  assert.match(unreadChip.props.title, /跑完未读 · 未读/);
  assert.ok(within(unreadChip, (node) => String(node.props?.className ?? '').split(/\s+/).includes('unread')
    && String(node.props?.className ?? '').includes('gg-dot')), 'unread chip dot uses the unread class');

  assert.equal(statusNodeFor(page, '并行进行中').props['data-group'], 'running');
  assert.equal(page.text(statusNodeFor(page, '并行进行中')), '并行进行中 · 进行中');
  assert.equal(statusNodeFor(page, '并行进行中').props['data-group'], 'running', 'running wins over unread');

  // Failed unread is not a fifth primary state: group unread, red 失败 variant.
  const failed = statusNodeFor(page, '失败会话');
  assert.equal(page.text(failed), '失败会话 · 失败');
  assert.equal(failed.props['data-group'], 'unread');
  assert.equal(failed.props['data-state'], 'failed');
  const failedChip = page.nodes().find((node) => node.type === 'button'
    && String(node.props?.className ?? '').split(/\s+/).includes('gg-chip')
    && page.text(node).includes('失败会话'));
  assert.ok(failedChip);
  assert.match(failedChip.props.className, /(^|\s)failed(\s|$)/, 'failed chip carries the red variant class');
  assert.ok(within(failedChip, (node) => String(node.props?.className ?? '').split(/\s+/).includes('failed')
    && String(node.props?.className ?? '').includes('gg-dot')), 'failed chip dot uses the failed class');

  // Declared waiting + receipt + unread: the DSH unread still decides 未读.
  const declared = statusNodeFor(page, '未读会话');
  assert.equal(page.text(declared), '未读会话 · 未读');
  assert.equal(declared.props['data-group'], 'unread');

  assert.equal(page.text(statusNodeFor(page, '空闲会话')), '空闲会话 · 空闲');
  assert.equal(statusNodeFor(page, '未知会话').props['data-group'], 'idle', 'a session missing from the snapshot stays idle');
  assert.equal(page.nodes().some((node) => node.props?.['data-testid'] === 'gg-day-human'
    && page.text(node).includes('未读')), false, 'a human chip never shows 未读');

  // Today title tags: the mixed row has both 进行中 and 未读, not mutually exclusive.
  const rowOf = (taskId) => page.byTestId('gg-day-row').find((node) => node.props['data-task-id'] === taskId);
  const mixedRow = rowOf('t1');
  assert.match(page.text(mixedRow), /进行中/);
  assert.match(page.text(mixedRow), /未读/);
  const unreadTag = within(mixedRow, (node) => node.props?.['data-testid'] === 'gg-day-unread');
  assert.ok(unreadTag, 'today title shows the 未读 tag');
  assert.equal(page.text(unreadTag), '未读');
  assert.match(unreadTag.props.title, /跑完还没看/);
  const failedTag = within(rowOf('t2'), (node) => node.props?.['data-testid'] === 'gg-day-unread');
  assert.ok(failedTag, 'failed unread still carries the unread tag as the red variant');
  assert.equal(page.text(failedTag), '未读');
  assert.equal(failedTag.props.title, '跑完还没看，最近一次执行失败');
  assert.match(failedTag.props.className, /(^|\s)failed(\s|$)/);
  assert.equal(within(rowOf('t3'), (node) => node.props?.['data-testid'] === 'gg-day-unread') !== null, true,
    'declared waiting + receipt + unread still shows 未读');
  assert.equal(within(rowOf('t4'), (node) => node.props?.['data-testid'] === 'gg-day-unread'), null);

  // Session bar: 进行中 → 未读 → 空闲, failed inside 未读; receipt never forces a state.
  const bar = page.nodes().find((node) => String(node.props?.className ?? '').includes('gg-bar-sessions'));
  assert.ok(bar, 'session bar is rendered');
  const headings = [];
  const collectHeadings = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(collectHeadings); return; }
    if (node.type === 'h4') headings.push(page.text(node));
    collectHeadings(node.props?.children);
  };
  collectHeadings(bar);
  assert.deepEqual(headings, ['进行中 · 1', '未读 · 3', '空闲 · 2']);
  assert.equal(page.text(page.byTestId('gg-session-summary')[0]), '1 进行中 · 3 未读 · 2 空闲');
  const barRow = (name) => page.byTestId('gg-srow').find((node) => page.text(node).includes(name));
  const unreadRow = barRow('跑完未读');
  assert.ok(unreadRow, 'unread row is in the bar');
  assert.equal(unreadRow.props['data-group'], 'unread');
  assert.equal(unreadRow.props['data-state'], 'unread');
  assert.match(page.text(unreadRow), /打开/);
  const failedRow = barRow('失败会话');
  assert.equal(failedRow.props['data-group'], 'unread', 'failed is grouped into 未读');
  assert.equal(failedRow.props['data-state'], 'failed');
  assert.match(failedRow.props.className, /(^|\s)failed(\s|$)/);
  assert.match(page.text(failedRow), /失败/);
  const receiptRow = barRow('未读会话');
  assert.equal(receiptRow.props['data-group'], 'unread',
    'a receipt + declared waiting row stays in its true DSH group 未读');
  assert.match(page.text(receiptRow), /有回执/);
  assert.match(page.text(receiptRow), /看结果/);
  assert.equal(barRow('空闲会话').props['data-group'], 'idle');
  assert.equal(barRow('未知会话').props['data-group'], 'idle');

  // Drawer executor row: 未读 text with data-group=unread; human remains 人.
  const main = within(rowOf('t1'), (node) => node.props?.className === 'gg-day-main');
  main.props.onClick();
  await settle(page);
  const drawer = page.byTestId('gg-drawer')[0];
  assert.ok(drawer, 'drawer opens');
  const drawerRow = (id) => page.nodes().find((node) => node.props?.['data-executor-id'] === id
    && String(node.props?.className ?? '').split(/\s+/).includes('gg-exec-row'));
  const drawerStatus = within(drawerRow('e-unread'), (node) => node.props?.['data-testid'] === 'gg-exec-status');
  assert.ok(drawerStatus, 'drawer renders the unread executor status');
  assert.equal(page.text(drawerStatus), '未读');
  assert.equal(drawerStatus.props['data-group'], 'unread');
  assert.equal(drawerStatus.props['data-state'], 'unread');
  const drawerRun = within(drawerRow('e-run2'), (node) => node.props?.['data-testid'] === 'gg-exec-status');
  assert.equal(page.text(drawerRun), '进行中');
  assert.equal(drawerRun.props['data-group'], 'running');
  const humanRow = drawerRow('e-human');
  assert.ok(humanRow, 'human executor row is rendered');
  assert.equal(page.text(humanRow).includes('未读'), false);

  // Dependency chain for the current leaf t1: 未读 / 进行中 / 人 all render correctly.
  page.nodes().find((node) => node.type === 'button' && node.props?.['aria-label'] === '关闭')?.props.onClick();
  page.render();
  const depsTab = page.clickable(/^依赖$/);
  assert.ok(depsTab, '依赖 tab is rendered');
  depsTab.props.onClick();
  page.render();
  const depsText = page.text(page.tree);
  assert.match(depsText, /这条链上的执行者/);
  const depsStatusFor = (name) => {
    const kv = page.nodes().find((node) => String(node.props?.className ?? '').split(/\s+/).includes('gg-kv')
      && page.text(node).includes(name));
    assert.ok(kv, `deps chain row for ${name} is rendered`);
    return within(kv, (node) => node.props?.['data-testid'] === 'gg-exec-status');
  };
  assert.equal(page.text(depsStatusFor('跑完未读')), '未读');
  assert.equal(depsStatusFor('跑完未读').props['data-group'], 'unread');
  assert.equal(page.text(depsStatusFor('并行进行中')), '进行中');
  assert.equal(depsStatusFor('并行进行中').props['data-group'], 'running');
});

test('completionUnread changing to false through DSH subscribe returns the UI to 空闲', async () => {
  const world = makeWorld();
  const status = makeStatus();
  const page = await mount(world, { status });
  assert.equal(status.listenerCount(), 1, 'Page subscribed to the DSH status service');
  assert.equal(statusNodeFor(page, '跑完未读').props['data-group'], 'unread');
  assert.ok(page.byTestId('gg-day-unread').length > 0);

  // The real service calls its listeners after the Host confirms read; no poll or reload.
  status.set('s1', { completionUnread: false });
  assert.equal(page.dirty, true, 'the subscription marks the page for a new render');
  page.render();

  assert.equal(page.text(statusNodeFor(page, '跑完未读')), '跑完未读 · 空闲');
  assert.equal(statusNodeFor(page, '跑完未读').props['data-group'], 'idle');
  const t1Row = page.byTestId('gg-day-row').find((node) => node.props['data-task-id'] === 't1');
  assert.equal(within(t1Row, (node) => node.props?.['data-testid'] === 'gg-day-unread'), null, 'the 未读 title tag disappears from t1');
  assert.equal(page.byTestId('gg-day-unread').length, 2, 't2 (failed) and t3 (unread) keep their 未读 tags');
  const unreadRow = page.byTestId('gg-srow').find((node) => page.text(node).includes('跑完未读'));
  assert.equal(unreadRow.props['data-group'], 'idle');
  assert.equal(page.text(page.byTestId('gg-session-summary')[0]), '1 进行中 · 2 未读 · 3 空闲');
  const headings = [];
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(collect); return; }
    if (node.type === 'h4') headings.push(page.text(node));
    collect(node.props?.children);
  };
  collect(page.nodes().find((node) => String(node.props?.className ?? '').includes('gg-bar-sessions')));
  assert.deepEqual(headings, ['进行中 · 1', '未读 · 2', '空闲 · 3']);
});

test('without uiSession:sessionStatus everything falls back to 空闲 and nothing throws', async () => {
  const world = makeWorld();
  const page = await mount(world, { status: null });
  const unread = statusNodeFor(page, '跑完未读');
  assert.equal(page.text(unread), '跑完未读 · 空闲');
  assert.equal(unread.props['data-group'], 'idle');
  assert.equal(page.byTestId('gg-day-unread').length, 0);
  assert.equal(page.text(statusNodeFor(page, '未读会话')), '未读会话 · 空闲');
  assert.equal(page.text(statusNodeFor(page, '空闲会话')), '空闲会话 · 空闲');
  const headings = [];
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(collect); return; }
    if (node.type === 'h4') headings.push(page.text(node));
    collect(node.props?.children);
  };
  collect(page.nodes().find((node) => String(node.props?.className ?? '').includes('gg-bar-sessions')));
  assert.deepEqual(headings, ['空闲 · 6']);
  assert.equal(page.text(page.byTestId('gg-session-summary')[0]), '全部空闲');
  assert.equal(page.text(page.byTestId('gg-session-summary')[0]).includes('未读'), false);
});

test('empty session bar names all four primary states', async () => {
  const world = makeWorld();
  world.executors = [];
  world.bar = { rows: [], receipts: [] };
  const page = await mount(world, { status: makeStatus() });
  const empty = page.byTestId('gg-session-empty')[0];
  assert.ok(empty, 'empty session bar is rendered');
  assert.match(page.text(empty), /「待确认」「进行中」「未读」「空闲」四栏/);
});
