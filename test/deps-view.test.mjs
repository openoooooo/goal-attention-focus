// 依赖视图（issue #23）：左侧只列叶子（容器单列并标直接子任务数），
// 删除右侧「下一步」卡片，下一波只含叶子；今日行与抽屉显示容器标记。
//
// client.js 通过模块工厂和 `require('react')` 画页面；这个测试用一个很小的
// React 替身把页面组件展开成可读的元素树，再从树里读出既有界面行为：
// 左侧分组、阻塞软提示留在原位、下一波、容器计数、抽屉「属于」可点。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

// Timers scheduled by the page (toast, retries) must not keep the test process alive.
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
  useSyncExternalStore: (_subscribe, get) => get(),
  useContext: () => null,
};

class Rendered {
  constructor(component) {
    this.component = component;
    this.instances = new Map();
    this.effects = [];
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

  renderTree() {
    this.effects = [];
    return this.renderNode({ type: this.component, props: {} }, 'root');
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

  /** Every node carrying one test id. */
  byTestId(id) { return this.nodes().filter((node) => node.props?.['data-testid'] === id); }

  /** First button / clickable row whose text matches. */
  clickable(pattern) {
    return this.nodes().find((node) => node.type === 'button' && pattern.test(Rendered.text(node)));
  }
}

// ---------------------------------------------------------------------------
// Fixture and fake API
// ---------------------------------------------------------------------------

const respond = (data, extra = {}) => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, data, ...extra }),
});

const respondError = (message, error = 'duplicate') => ({
  ok: false,
  status: 409,
  json: async () => ({ ok: false, error, message }),
});

/** A `YYYY-MM-DD` day `offset` days from today (the same convention as client.js). */
function dayFromToday(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function makeWorld() {
  const now = Date.now();
  const task = (id, title, status, parentId, extra = {}) => ({
    id, graphId: 'g1', title, status, parentId, sortKey: 'a', touchDays: 0,
    parkedAt: null, collapsed: false, updatedAt: 1, createdAt: 1, ...extra,
  });
  const tasks = [
    // 容器 c1 的直接子任务有 8 个（含 done/dropped/暂停分支），孙子任务不计入。
    task('c1', '产品上线', 'todo', null),
    task('c2', '需求梳理', 'doing', 'c1'),
    task('l1', '用户调研', 'done', 'c2'),
    task('l2', '竞品分析', 'todo', 'c2'),
    task('l3', '废弃方案', 'dropped', 'c2'),
    task('l4', '开发联调', 'todo', 'c1'),
    task('l5', '上线公告', 'todo', 'c1'),
    task('l6', '今日必做', 'todo', 'c1'),
    task('l7', '已完成子项', 'done', 'c1'),
    task('l8', '已关闭子项', 'dropped', 'c1'),
    task('l9', '暂停叶子', 'todo', 'c1', { parkedAt: now - 86_400_000 }),
    task('c3', '暂停分支', 'todo', 'c1', { parkedAt: now - 2 * 86_400_000 }),
    task('l10', '分支里的叶子', 'todo', 'c3'),
    task('r1', '外部叶子', 'todo', null),
  ];
  const byId = new Map(tasks.map((item) => [item.id, item]));
  const links = [
    { id: 'd1', graphId: 'g1', kind: 'depends', fromTaskId: 'l2', toTaskId: 'l1', createdAt: 1 },
    { id: 'd2', graphId: 'g1', kind: 'depends', fromTaskId: 'l4', toTaskId: 'l2', createdAt: 1 },
  ];
  const row = (id, index) => ({
    id: `row-${index}`, taskId: id, task: byId.get(id), order: 3 - index, pushed: false, intent: '', source: 'manual',
  });
  return {
    graphId: 'g1',
    graphs: [{ id: 'g1', name: '依赖视图测试图', kind: 'goal', createdAt: 1, updatedAt: 1, archivedAt: null }],
    tasks,
    links,
    executors: [],
    todayRows: [row('l6', 0), row('c1', 1), row('l4', 2)],
    /** Future-day rows by `YYYY-MM-DD` (what GET /today?date= returns). */
    dayRows: {},
    calls: [],
  };
}

function fakeFetch(world) {
  return async (url, init = {}) => {
    const parsed = new URL(String(url), 'http://127.0.0.1:8050/');
    const path = parsed.pathname.replace(/^\/goal-graph\/api/, '');
    const method = String(init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    world.calls.push({ path, method, body, query: parsed.search });
    if (method === 'GET' && path === '/graphs') return respond(world.graphs);
    if (method === 'GET' && path === `/graphs/${world.graphId}/board`) {
      return respond({ graph: world.graphs[0], tasks: world.tasks, links: world.links, executors: world.executors, events: {} });
    }
    if (method === 'GET' && path === '/today') {
      if (parsed.searchParams.has('date')) return respond(world.dayRows?.[parsed.searchParams.get('date')] ?? []);
      return respond(world.todayRows, { next: [], blocked: [] });
    }
    if (method === 'POST' && path === '/today') {
      if (world.rejectToday?.(body)) return respondError('这件事已经排在那一天了');
      if (body?.date) {
        world.dayRows ??= {};
        const rows = (world.dayRows[body.date] ??= []);
        let row = rows.find((item) => item.taskId === body.taskId);
        if (!row) {
          row = {
            id: `${body.date}:${body.taskId}`, taskId: body.taskId, day: body.date,
            task: world.tasks.find((item) => item.id === body.taskId),
            order: 1, pushed: false, intent: '', source: 'plan',
          };
          rows.push(row);
        }
        return respond(row);
      }
      return respond(null);
    }
    if (method === 'POST' && /^\/today\/[^/]+\/intent$/.test(path)) {
      const taskId = path.split('/')[2];
      const row = world.todayRows.find((item) => item.taskId === taskId);
      if (!row) return respondError('not found', 'not-found');
      // Mirror the host: a string intent is trimmed and kept; any other JSON
      // shape clears the row's sentence.
      row.intent = typeof body?.intent === 'string' ? body.intent.trim() : '';
      return respond(row);
    }
    if (method === 'GET' && path === '/inbox') return respond([]);
    if (method === 'GET' && path === '/workspaces') return respond({ workspaces: [] });
    if (method === 'GET' && path === '/sessions') return respond({ sessions: [], workspaces: [] });
    if (method === 'GET' && path === '/sessionbar') return respond({ rows: [], receipts: [] });
    if (method === 'GET' && /^\/tasks\/[^/]+$/.test(path)) return respond({ events: [], ancestors: [], blocked: false });
    if (method === 'PATCH' && /^\/executors\/[^/]+$/.test(path)) {
      const id = path.split('/').pop();
      const row = world.executors.find((item) => item.id === id);
      if (!row) return respond(null, { ok: false });
      if (body?.label !== undefined) {
        row.label = String(body.label).trim();
        row.labelSource = 'manual';
      }
      return respond(row);
    }
    return respond(null);
  };
}

async function loadPage(world) {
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
    inject: (_deps, fn) => fn({ uiWorkspace: null }),
  });
  assert.equal(typeof Page, 'function');
  return Page;
}

async function mount(world) {
  const Page = await loadPage(world);
  const page = new Rendered(Page);
  for (let turn = 0; turn < 12; turn += 1) {
    await tick();
    page.render();
  }
  return page;
}

async function openDeps(page) {
  const tab = page.clickable(/^依赖$/);
  assert.ok(tab, '依赖 tab is rendered');
  tab.props.onClick();
  page.render();
  return page;
}

// ---------------------------------------------------------------------------

test('left list groups leaves and containers; blocked leaves stay in place; wave has leaves only', async () => {
  const world = makeWorld();
  const page = await mount(world);
  await openDeps(page);

  // Two sections with the exact headings; 可推进 counts usable leaves only.
  const sections = page.nodes().filter((node) => String(node.props?.className ?? '').includes('gg-dep-sec'));
  assert.deepEqual(sections.map((node) => page.text(node)), [
    '可推进的 5 件',
    '容器 · 不能开工，只作为分组参考',
  ]);

  const rows = page.byTestId('gg-dep-item');
  const leafIds = rows.filter((node) => node.props['data-group'] === 'leaf').map((node) => node.props['data-task-id']);
  const containerIds = rows.filter((node) => node.props['data-group'] === 'container').map((node) => node.props['data-task-id']);
  // Today's leaves lead in today's order; the rest follow; paused branches are out.
  assert.deepEqual(leafIds, ['l6', 'l4', 'l2', 'l5', 'r1']);
  assert.deepEqual(containerIds, ['c1', 'c2', 'c3']);

  const rowOf = (id) => rows.find((node) => node.props['data-task-id'] === id);
  // Today's leaves keep their today rank (l6 is today #1, l4 is today #3).
  assert.match(page.text(rowOf('l6')), /^1/);
  assert.match(page.text(rowOf('l4')), /^3/);
  assert.equal(rowOf('l6').props['aria-current'], 'true', 'default current is the first leaf');

  // A blocked leaf stays in 可推进 (no separate 等上游 group) with the upstream name.
  assert.match(page.text(rowOf('l4')), /等 竞品分析/);
  const lock = page.byTestId('gg-dep-blocked');
  assert.equal(lock.length, 1, 'only the blocked leaf carries the soft lock hint');
  assert.match(page.text(lock[0]), /等 竞品分析/);
  // Parent-child does not block: l5/l6 have a todo parent but no lock.
  assert.doesNotMatch(page.text(rowOf('l5')), /等 |上游已完成/);
  assert.doesNotMatch(page.text(rowOf('l2')), /等 /);
  // l2's only upstream is done: unlocked hint, still in 可推进 and 下一波.
  assert.match(page.text(rowOf('l2')), /上游已完成/);

  // Direct child counts: c1 has 8 direct children (grandchildren excluded), 6 open;
  // c2 has 3 direct children including a dropped one, only 1 not done/dropped.
  assert.match(page.text(rowOf('c1')), /8 子任务 · 6 未完成/);
  assert.match(page.text(rowOf('c2')), /3 子任务 · 1 未完成/);
  assert.match(page.text(rowOf('c3')), /1 子任务 · 1 未完成/);

  // No separate 等上游 group and no old right-hand 下一步 card.
  assert.equal(page.text(page.tree).includes('等上游'), false);
  assert.equal(page.text(page.tree).includes('做完它之后'), false);
  assert.equal(page.nodes().some((node) => node.props?.['data-act'] === 'wave-to-next'), false);
  assert.equal(page.nodes().some((node) => node.type === 'h3' && page.text(node) === '下一步'), false);

  // 下一波 contains only usable unblocked leaves not already in today — no containers.
  const wave = page.byTestId('gg-wave')[0];
  assert.ok(wave, '下一波 card is rendered');
  const waveText = page.text(wave);
  assert.match(waveText, /下一波/);
  assert.match(waveText, /有 3 件叶子/);
  for (const title of ['竞品分析', '上线公告', '外部叶子']) assert.ok(waveText.includes(title), `wave lists ${title}`);
  for (const absent of ['产品上线', '需求梳理', '暂停分支', '开发联调', '今日必做', '暂停叶子', '分支里的叶子', '废弃方案']) {
    assert.equal(waveText.includes(absent), false, `wave must not list ${absent}`);
  }

  // One click adds exactly the wave leaves (never a container).
  const addWave = page.clickable(/把这一波加进今天/);
  assert.ok(addWave);
  addWave.props.onClick();
  for (let turn = 0; turn < 10; turn += 1) { await tick(); page.render(); }
  const posted = world.calls.filter((call) => call.method === 'POST' && call.path === '/today').map((call) => call.body.taskId);
  assert.deepEqual(posted, ['l2', 'l5', 'r1']);
});

test('middle chain: belongs link opens the parent, container badge shows on current node', async () => {
  const world = makeWorld();
  const page = await mount(world);
  await openDeps(page);

  // Default current leaf l6 belongs to c1; the line above the current node is clickable.
  const belongs = page.nodes().find((node) => node.props?.['data-act'] === 'deps-open-parent');
  assert.ok(belongs, '属于 link is rendered for the current child task');
  assert.match(page.text(belongs), /产品上线/);
  belongs.props.onClick();
  for (let turn = 0; turn < 8; turn += 1) { await tick(); page.render(); }
  const drawer = page.byTestId('gg-drawer')[0];
  assert.ok(drawer, 'clicking 属于 opens the parent in the drawer');
  assert.match(page.text(drawer), /产品上线/);
  assert.match(page.text(page.byTestId('gg-drawer-container')[0]), /8 子任务 · 6 未完成/);

  // Close the drawer, pick l2 (belongs to 产品上线 / 需求梳理), open it from the middle node.
  page.nodes().find((node) => node.type === 'button' && node.props?.['aria-label'] === '关闭').props.onClick();
  page.render();
  const l2Row = page.byTestId('gg-dep-item').find((node) => node.props['data-task-id'] === 'l2');
  l2Row.props.onClick();
  page.render();
  assert.match(page.text(page.nodes().find((node) => String(node.props?.className ?? '').includes('gg-dep-belongs'))), /属于：产品上线 \/ 需求梳理/);

  const current = page.nodes().find((node) => String(node.props?.className ?? '').includes('gg-dep-node') && String(node.props?.className ?? '').includes('current'));
  assert.ok(current, 'current node is rendered');
  current.props.onClick();
  for (let turn = 0; turn < 8; turn += 1) { await tick(); page.render(); }
  const leafDrawer = page.byTestId('gg-drawer')[0];
  assert.match(page.text(leafDrawer), /属于：产品上线 \/ 需求梳理/);
  const drawerParent = page.nodes().find((node) => node.props?.['data-act'] === 'drawer-open-parent');
  assert.ok(drawerParent, 'drawer 属于 is clickable');
  drawerParent.props.onClick();
  for (let turn = 0; turn < 8; turn += 1) { await tick(); page.render(); }
  const parentDrawer = page.byTestId('gg-drawer')[0];
  assert.match(page.text(parentDrawer), /需求梳理/);
  assert.match(page.text(page.byTestId('gg-drawer-container')[0]), /3 子任务 · 1 未完成/);

  // Selecting a container in the left group shows a small N 子任务 mark in the node.
  page.nodes().find((node) => node.type === 'button' && node.props?.['aria-label'] === '关闭').props.onClick();
  page.render();
  const c2Row = page.byTestId('gg-dep-item').find((node) => node.props['data-task-id'] === 'c2');
  c2Row.props.onClick();
  page.render();
  const combo = page.byTestId('gg-dep-node-combo')[0];
  assert.ok(combo, 'container current node carries a small badge');
  assert.equal(page.text(combo), '3 子任务');
});

test('today view shows container counts and keeps 等上游 as a soft hint', async () => {
  const world = makeWorld();
  const page = await mount(world);

  const dayRows = page.byTestId('gg-day-row');
  const namesIn = (row) => {
    const names = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (String(node.props?.className ?? '').split(/\s+/).includes('gg-day-name')) names.push(Rendered.text(node));
      walk(node.props?.children);
    };
    walk(row);
    return names;
  };
  const rowOf = (title) => dayRows.find((node) => namesIn(node).includes(title));
  const containerRow = rowOf('产品上线');
  assert.ok(containerRow, 'today container row is rendered');
  assert.match(page.text(containerRow), /8 子任务 · 6 未完成/, 'badge sits on the container row');
  const badges = page.nodes().filter((node) => node.props?.['data-testid'] === 'gg-day-container');
  assert.equal(badges.length, 1, 'only the container today row carries the count badge');
  assert.equal(page.text(badges[0]), '8 子任务 · 6 未完成');
  // A leaf today row has no container badge; a blocked leaf keeps the soft 等上游 tag.
  const blockedRow = rowOf('开发联调');
  assert.ok(blockedRow, 'blocked leaf row is rendered');
  assert.match(page.text(blockedRow), /等上游/);
  assert.equal(page.text(blockedRow).includes('子任务 ·'), false, 'a leaf today row has no container badge');
});

test('drawer executor rows rename inline with Enter/Esc, reject empty names, and sync views', async () => {
  const world = makeWorld();
  world.executors.push(
    {
      id: 'e-session', taskId: 'l6', kind: 'session', sessionId: 's1', personId: null,
      label: '自动名', labelSource: 'title', intent: '', state: 'idle', note: '',
      orphaned: false, lastActiveAt: 1, createdAt: 1, updatedAt: 1,
    },
    {
      id: 'e-human', taskId: 'l6', kind: 'human', sessionId: null, personId: null,
      label: '张三', labelSource: 'manual', intent: '', state: 'idle', note: '负责联调',
      orphaned: false, lastActiveAt: null, createdAt: 2, updatedAt: 2,
    },
  );
  const page = await mount(world);
  const settle = async (turns = 24) => {
    for (let turn = 0; turn < turns; turn += 1) { await tick(); page.render(); }
  };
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
  const rowOfTask = (title) => page.byTestId('gg-day-row').find((node) => page.text(node).includes(title));
  within(rowOfTask('今日必做'), (node) => node.props?.className === 'gg-day-main').props.onClick();
  await settle();
  const drawer = page.byTestId('gg-drawer')[0];
  assert.ok(drawer, 'drawer opens');
  assert.match(page.text(drawer), /自动名/);
  assert.match(page.text(drawer), /张三/);
  assert.equal(page.byTestId('gg-exec-rename').length, 2, 'session and human rows both offer 改名');

  const execRow = (id) => page.nodes().find((node) => node.props?.['data-executor-id'] === id && node.props?.className === 'gg-exec-row');
  // Esc cancels editing without a PATCH.
  within(execRow('e-session'), (node) => node.props?.['data-testid'] === 'gg-exec-rename').props.onClick();
  page.render();
  let input = page.byTestId('gg-exec-rename-input')[0];
  assert.equal(input.props.value, '自动名');
  input.props.onKeyDown({ key: 'Escape', preventDefault() {} });
  page.render();
  assert.equal(page.byTestId('gg-exec-rename-input').length, 0, 'Esc cancels');
  assert.equal(world.calls.some((call) => call.method === 'PATCH'), false, 'no PATCH on Esc');

  // Empty rename cannot be saved; typing a name then Enter saves via PATCH.
  within(execRow('e-session'), (node) => node.props?.['data-testid'] === 'gg-exec-rename').props.onClick();
  page.render();
  input = page.byTestId('gg-exec-rename-input')[0];
  input.props.onChange({ target: { value: '   ' } });
  page.render();
  assert.equal(page.byTestId('gg-exec-rename-hint')[0] && page.text(page.byTestId('gg-exec-rename-hint')[0]), '名字不能为空');
  assert.equal(page.byTestId('gg-exec-rename-save')[0].props.disabled, true, 'empty save is disabled');
  page.byTestId('gg-exec-rename-input')[0].props.onKeyDown({ key: 'Enter', preventDefault() {} });
  await settle(4);
  assert.equal(world.calls.some((call) => call.method === 'PATCH'), false, 'empty Enter does not save');
  page.byTestId('gg-exec-rename-input')[0].props.onChange({ target: { value: ' 手动新名 ' } });
  page.render();
  page.byTestId('gg-exec-rename-input')[0].props.onKeyDown({ key: 'Enter', preventDefault() {} });
  await settle();
  const sessionPatch = world.calls.find((call) => call.method === 'PATCH' && call.path === '/executors/e-session');
  assert.deepEqual(sessionPatch?.body, { label: '手动新名' });
  assert.equal(world.executors.find((row) => row.id === 'e-session').labelSource, 'manual');
  assert.equal(page.byTestId('gg-exec-rename-input').length, 0, 'saved row leaves edit mode');
  assert.match(page.text(page.byTestId('gg-drawer')[0]), /手动新名/);
  assert.match(page.text(rowOfTask('今日必做')), /手动新名/, 'today chip follows the rename');

  // Human executors can be renamed too.
  within(execRow('e-human'), (node) => node.props?.['data-testid'] === 'gg-exec-rename').props.onClick();
  page.render();
  const humanInput = page.byTestId('gg-exec-rename-input')[0];
  assert.equal(humanInput.props.value, '张三');
  humanInput.props.onChange({ target: { value: '李四' } });
  page.render();
  page.byTestId('gg-exec-rename-input')[0].props.onKeyDown({ key: 'Enter', preventDefault() {} });
  await settle();
  const humanPatch = world.calls.find((call) => call.method === 'PATCH' && call.path === '/executors/e-human');
  assert.deepEqual(humanPatch?.body, { label: '李四' });
  assert.match(page.text(page.byTestId('gg-drawer')[0]), /李四/);
  assert.match(page.text(rowOfTask('今日必做')), /李四/, 'human chip follows the rename');
  const other = world.calls.filter((call) => call.method === 'PATCH' && call.path === '/executors/e-human');
  assert.equal(other.length, 1, 'human saved once');
});

test('drawer schedules a task for 明天/后天/大后天 via POST /today and reads planned state from the host', async () => {
  const world = makeWorld();
  const tomorrow = dayFromToday(1);
  const afterTomorrow = dayFromToday(2);
  const bigAfter = dayFromToday(3);
  const byId = new Map(world.tasks.map((task) => [task.id, task]));
  const planRow = (id, day) => ({
    id: `${day}:${id}`, taskId: id, day, task: byId.get(id), order: 1, pushed: false, intent: '', source: 'plan',
  });
  // 竞品分析 is already planned for 后天 on the host: a page refresh must keep
  // its 后天 button marked without any in-memory plan record.
  world.dayRows[afterTomorrow] = [planRow('l2', afterTomorrow)];
  const page = await mount(world);
  const settle = async (turns = 24) => {
    for (let turn = 0; turn < turns; turn += 1) { await tick(); page.render(); }
  };
  const openTreeTask = async (title) => {
    const treeTab = page.clickable(/^结构树$/);
    assert.ok(treeTab, '结构树 tab is rendered');
    treeTab.props.onClick();
    page.render();
    const row = page.nodes().find((node) => String(node.props?.className ?? '').split(/\s+/).includes('gg-row')
      && page.text(node).includes(title));
    assert.ok(row, `tree row for ${title} is rendered`);
    row.props.onClick();
    await settle();
    const drawer = page.byTestId('gg-drawer')[0];
    assert.ok(drawer, `drawer opens for ${title}`);
    return drawer;
  };
  const dayButtons = () => page.nodes().filter((node) => node.props?.['data-act'] === 'drawer-schedule-day');
  const dayButton = (offset) => dayButtons().find((node) => node.props?.['data-offset'] === String(offset));

  // A task not in today: 加入今天 sits next to 明天 / 后天 / 大后天.
  const drawer = await openTreeTask('上线公告');
  assert.match(page.text(drawer), /上线公告/);
  assert.equal(page.text(page.nodes().find((node) => node.props?.['data-act'] === 'drawer-add-today')), '加入今天');
  assert.ok(page.byTestId('gg-drawer-schedule')[0], 'drawer renders the day-button group');
  let buttons = dayButtons();
  assert.deepEqual(buttons.map((node) => page.text(node)), ['明天', '后天', '大后天']);
  assert.deepEqual(buttons.map((node) => node.props['data-day']), [tomorrow, afterTomorrow, bigAfter]);
  for (const node of buttons) {
    assert.equal(node.props.disabled, false);
    assert.equal(node.props['aria-pressed'], 'false');
  }

  // A failed write keeps the state as it was (and surfaces the host's reason).
  world.rejectToday = (body) => body?.taskId === 'l5' && body?.date === tomorrow;
  dayButton(1).props.onClick({ stopPropagation() {} });
  await settle();
  assert.equal(world.calls.filter((call) => call.method === 'POST' && call.path === '/today').length, 1);
  assert.match(page.text(page.nodes().find((node) => node.props?.role === 'alert')), /已经排在那一天/);
  assert.equal(dayButton(1).props.disabled, false, 'a failed write does not mark the day');
  assert.equal(dayButton(1).props['aria-pressed'], 'false');
  world.rejectToday = null;

  // Clicking 明天 posts { taskId, date } through POST /today and marks it planned.
  dayButton(1).props.onClick({ stopPropagation() {} });
  await settle();
  const posts = world.calls.filter((call) => call.method === 'POST' && call.path === '/today');
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body, { taskId: 'l5', date: tomorrow });
  buttons = dayButtons();
  const tomorrowBtn = buttons.find((node) => node.props['data-offset'] === '1');
  assert.equal(page.text(tomorrowBtn), '明天');
  assert.equal(tomorrowBtn.props.disabled, true, 'the planned day is disabled');
  assert.equal(tomorrowBtn.props['aria-pressed'], 'true');
  assert.equal(page.text(page.nodes().find((node) => node.props?.role === 'status')), '已排到明天');
  // Calling the click handler again sends no duplicate POST.
  tomorrowBtn.props.onClick({ stopPropagation() {} });
  await settle(4);
  assert.equal(world.calls.filter((call) => call.method === 'POST' && call.path === '/today').length, 2);

  // The host's pre-existing plan for 竞品分析 marks 后天 (server state, no click).
  await openTreeTask('竞品分析');
  assert.match(page.text(dayButton(1)), /明天/);
  assert.equal(dayButton(1).props.disabled, false);
  assert.equal(dayButton(2).props.disabled, true, '后天 is already planned on the host');
  assert.equal(dayButton(2).props['aria-pressed'], 'true');
  assert.equal(dayButton(3).props.disabled, false);
  assert.equal(dayButton(3).props['aria-pressed'], 'false');

  // Containers keep the day buttons (allowed, like 加入今天).
  await openTreeTask('产品上线');
  assert.ok(page.byTestId('gg-drawer-schedule')[0], 'a container task also offers the day buttons');
  assert.equal(dayButtons().length, 3);

  // Closed / done tasks show neither 加入今天 nor the day-button group.
  await openTreeTask('用户调研');
  assert.equal(page.byTestId('gg-drawer-schedule').length, 0, 'a done task gets no day buttons');
  assert.equal(page.nodes().some((node) => node.props?.['data-act'] === 'drawer-add-today'), false);
});

test('今日 day switch shows the chosen day\'s planned rows read from GET /today?date=', async () => {
  const world = makeWorld();
  const tomorrow = dayFromToday(1);
  const byId = new Map(world.tasks.map((task) => [task.id, task]));
  world.dayRows[tomorrow] = [{
    id: `${tomorrow}:l5`, taskId: 'l5', day: tomorrow, task: byId.get('l5'),
    order: 1, pushed: false, intent: '写公告', source: 'plan',
  }];
  const page = await mount(world);
  const settle = async (turns = 12) => {
    for (let turn = 0; turn < turns; turn += 1) { await tick(); page.render(); }
  };

  // The page read 明天's rows directly from the host.
  assert.ok(world.calls.some((call) => call.method === 'GET' && call.path === '/today' && call.query === `?date=${tomorrow}`));
  // Today's 安排日期 segment still has its four buttons.
  const schedule = page.byTestId('gg-day-schedule')[0];
  assert.ok(schedule, 'today rows keep the 安排日期 segment');
  const scheduleButtons = schedule.props.children.flat().filter((node) => node?.type === 'button');
  assert.deepEqual(scheduleButtons.map((node) => page.text(node)), ['今天', '明天', '后天', '大后天']);

  // Switch to 明天: it shows 明天's own rows, not today's.
  const switchDay = page.nodes().find((node) => node.props?.['data-act'] === 'switch-day' && node.props?.['data-offset'] === '1');
  assert.ok(switchDay, 'day switch has a 明天 button');
  switchDay.props.onClick();
  page.render();
  const rows = page.byTestId('gg-day-row');
  assert.equal(rows.length, 1, '明天 lists only its own planned rows');
  assert.match(page.text(rows[0]), /上线公告/);
  assert.equal(page.text(rows[0]).includes('今日必做'), false, 'today rows do not leak into another day');
  assert.match(page.text(page.byTestId('gg-today-date')[0]), /已排 1 件/);

  // A row action on that day carries the day with the write.
  const push = page.nodes().find((node) => node.props?.['data-act'] === 'day-push');
  push.props.onClick({ stopPropagation() {} });
  await settle();
  const pushed = world.calls.find((call) => call.method === 'POST' && call.path === '/today/l5/pushed');
  assert.deepEqual(pushed?.body, { pushed: true, date: tomorrow });
});

test('today 推到 input: blur and Enter save the typed string, debounce still autosaves', async () => {
  const world = makeWorld();
  const page = await mount(world);
  const settle = async (turns = 12) => {
    for (let turn = 0; turn < turns; turn += 1) { await tick(); page.render(); }
  };
  const sleep = (ms) => new Promise((resolve) => rawSetTimeout(resolve, ms));
  const rowOf = (title) => page.byTestId('gg-day-row').find((node) => page.text(node).includes(title));
  const intentInput = (title) => {
    const row = rowOf(title);
    assert.ok(row, `row for ${title} is rendered`);
    const stack = [row];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { stack.push(...node); continue; }
      if (node.props?.['data-testid'] === 'gg-day-intent') return node;
      if (node.props?.children) stack.push(node.props.children);
    }
    return null;
  };
  const intentPosts = () => world.calls.filter((call) => call.method === 'POST' && call.path === '/today/l6/intent');

  // Clicking away blurs the field: the full typed text is posted as a string
  // and the row/input keep it.
  const first = intentInput('今日必做');
  first.props.onChange({ target: { value: '把冒烟跑一遍' } });
  page.render();
  assert.equal(intentInput('今日必做').props.value, '把冒烟跑一遍');
  intentInput('今日必做').props.onBlur();
  await settle();
  assert.equal(intentPosts().length, 1);
  assert.deepEqual(intentPosts()[0].body, { intent: '把冒烟跑一遍' });
  assert.equal(world.todayRows.find((row) => row.taskId === 'l6').intent, '把冒烟跑一遍');
  assert.equal(intentInput('今日必做').props.value, '把冒烟跑一遍', 'input keeps its text after blur');

  // Enter blurs the field and saves the same way.
  intentInput('今日必做').props.onChange({ target: { value: '先跑接口' } });
  page.render();
  const enter = intentInput('今日必做');
  enter.props.onKeyDown({
    key: 'Enter', stopPropagation() {},
    currentTarget: { blur: () => intentInput('今日必做').props.onBlur() },
  });
  await settle();
  assert.equal(intentPosts().length, 2);
  assert.deepEqual(intentPosts()[1].body, { intent: '先跑接口' });
  assert.equal(world.todayRows.find((row) => row.taskId === 'l6').intent, '先跑接口');
  assert.equal(intentInput('今日必做').props.value, '先跑接口');

  // Debounce auto-save remains: typing without blur saves after 600 ms.
  intentInput('今日必做').props.onChange({ target: { value: '再补一条' } });
  page.render();
  await settle(4);
  assert.equal(intentPosts().length, 2, 'not posted before the debounce elapses');
  await sleep(700);
  await settle();
  assert.equal(intentPosts().length, 3);
  assert.deepEqual(intentPosts()[2].body, { intent: '再补一条' });
  assert.equal(world.todayRows.find((row) => row.taskId === 'l6').intent, '再补一条');
  assert.equal(intentInput('今日必做').props.value, '再补一条');
});

test('today 推到 input: Enter/Space/click stay in the field and never open the row', async () => {
  const world = makeWorld();
  const page = await mount(world);
  const settle = async (turns = 12) => {
    for (let turn = 0; turn < turns; turn += 1) { await tick(); page.render(); }
  };
  const rowOf = (title) => page.byTestId('gg-day-row').find((node) => page.text(node).includes(title));
  const within = (root, predicate) => {
    const found = [];
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { stack.push(...node); continue; }
      if (predicate(node)) found.push(node);
      if (node.props?.children) stack.push(node.props.children);
    }
    return found;
  };
  const inputOf = (title) => within(rowOf(title), (node) => node.props?.['data-testid'] === 'gg-day-intent')[0];
  const mainOf = (title) => within(rowOf(title), (node) => String(node.props?.className ?? '').split(/\s+/).includes('gg-day-main'))[0];
  const intentPosts = () => world.calls.filter((call) => call.method === 'POST' && call.path === '/today/l6/intent');
  const drawerOpen = () => page.byTestId('gg-drawer').length > 0;
  const closeDrawer = async () => {
    const close = page.nodes().find((node) => node.type === 'button' && node.props?.['aria-label'] === '关闭');
    assert.ok(close, 'drawer has a close button');
    close.props.onClick();
    page.render();
    await settle();
    assert.equal(drawerOpen(), false, 'drawer closes');
  };

  // Bubble an event from the input up to the row's main handler, as the DOM
  // does; the field is expected to stop it before it reaches the row.
  let blurs = 0;
  const fireFromInput = (handler, fields) => {
    const input = inputOf('今日必做');
    const main = mainOf('今日必做');
    assert.ok(input, 'intent input is rendered');
    assert.ok(main, 'row main is rendered');
    const event = {
      ...fields,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
    };
    if (handler === 'onKeyDown') {
      event.currentTarget = { blur: () => { blurs += 1; input.props.onBlur(); } };
    }
    input.props[handler]?.(event);
    if (!event.propagationStopped) main.props[handler]?.(event);
    return event;
  };

  // Enter in the field saves through blur and never opens the row.
  inputOf('今日必做').props.onChange({ target: { value: '先跑 接口' } });
  page.render();
  const enter = fireFromInput('onKeyDown', { key: 'Enter' });
  assert.equal(blurs, 1, 'Enter still blurs the field to save');
  await settle();
  assert.equal(intentPosts().length, 1);
  assert.deepEqual(intentPosts()[0].body, { intent: '先跑 接口' }, 'the full text including the space is saved');
  assert.equal(drawerOpen(), false, 'Enter in the input does not open the task drawer');
  assert.equal(enter.propagationStopped, true, 'Enter keydown does not bubble out of the input');

  // Space keydown from the field is not swallowed or prevented by the row.
  const space = fireFromInput('onKeyDown', { key: ' ' });
  page.render();
  assert.equal(drawerOpen(), false, 'Space in the input does not open the task drawer');
  assert.equal(space.defaultPrevented, false, 'the row does not preventDefault the space typed in the input');
  assert.equal(space.propagationStopped, true, 'Space keydown does not bubble out of the input');
  assert.equal(inputOf('今日必做').props.value, '先跑 接口', 'typing keeps its text');
  inputOf('今日必做').props.onChange({ target: { value: '写到 第二步' } });
  page.render();
  inputOf('今日必做').props.onBlur();
  await settle();
  assert.equal(intentPosts().length, 2);
  assert.deepEqual(intentPosts()[1].body, { intent: '写到 第二步' });
  assert.equal(world.todayRows.find((row) => row.taskId === 'l6').intent, '写到 第二步');
  assert.equal(drawerOpen(), false, 'blur after typing a space does not open the task drawer');

  // Clicking the input itself is editing, not opening the row.
  const inputClick = fireFromInput('onClick', {});
  await settle();
  assert.equal(drawerOpen(), false, 'clicking the input does not open the task drawer');
  assert.equal(inputClick.propagationStopped, true, 'click on the input does not bubble to the row');

  // Clicking the row outside the input still opens the drawer.
  const rowClick = { propagationStopped: false, stopPropagation() { this.propagationStopped = true; } };
  const title = within(rowOf('今日必做'), (node) => String(node.props?.className ?? '').split(/\s+/).includes('gg-day-title'))[0];
  assert.ok(title, 'row title is rendered');
  title.props.onClick?.(rowClick);
  if (!rowClick.propagationStopped) mainOf('今日必做').props.onClick(rowClick);
  await settle();
  assert.equal(drawerOpen(), true, 'clicking the row outside the input opens the task drawer');
  await closeDrawer();

  // The row's own Enter/Space shortcut still opens the drawer.
  for (const key of ['Enter', ' ']) {
    const row = mainOf('今日必做');
    const event = {
      key,
      defaultPrevented: false,
      stopPropagation() { this.propagationStopped = true; },
      preventDefault() { this.defaultPrevented = true; },
    };
    row.props.onKeyDown(event);
    assert.equal(event.defaultPrevented, true, `row ${JSON.stringify(key)} prevents default`);
    await settle();
    assert.equal(drawerOpen(), true, `row ${JSON.stringify(key)} still opens the task drawer`);
    await closeDrawer();
  }
});
