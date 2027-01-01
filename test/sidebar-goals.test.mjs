// 左侧栏「今日目标」：状态优先级、目标分组与筛选、未关联可见性，
// 以及 Host 侧今日快照（今日顺序 / 推到 / 会话执行者 / 已挂载会话）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { GoalGraphService } = await import('../host/service.mjs');
const { FocusService } = await import('../host/focus.mjs');
const { ExecutorService } = await import('../host/executors.mjs');
const { SidebarGoals } = await import('../host/sidebar-goals.mjs');
const { createApiHandler } = await import('../host/routes.mjs');
const { createServer } = await import('node:http');
const { fakeDomains } = await import('./fake-domain.mjs');

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

/** Load client.js without mounting any React tree and return the pure sidebar model. */
function loadSidebarModel() {
  let entry = null;
  globalThis.window = { __ModuleLoader__: { load: (value) => { entry = value; } } };
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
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
    return { createElement: () => null };
  });
  const model = module.__ggSidebarModel;
  assert.ok(model && typeof model.sidebarPrimaryState === 'function', 'sidebar model test seam is present');
  return model;
}

const model = loadSidebarModel();
const { sidebarPrimaryState, sidebarBuildModel, sidebarFilterModel } = model;

const summary = (id, patch = {}) => ({
  id,
  title: `${id} 标题`,
  displayTitle: `${id} 显示名`,
  running: false,
  blank: false,
  updatedAt: 1,
  ...patch,
});

// ---------------------------------------------------------------------------
// 状态优先级（完全照 DSH 原生 / dsh-better-workspace）
// ---------------------------------------------------------------------------

test('primary state: visible pending kinds outrank running, then failed-unread, unread, idle', () => {
  for (const kind of ['approval', 'plan-review', 'question']) {
    assert.equal(sidebarPrimaryState({ pendingInteraction: { kind }, running: true, completionUnread: true, completionFailed: true }), 'pending');
  }
  assert.equal(sidebarPrimaryState({ pendingInteraction: { kind: 'other-kind' }, running: true }), 'running', 'an unknown pending kind stays off the sidebar');
  assert.equal(sidebarPrimaryState({ pendingInteraction: 'approval' }), 'pending', 'a string kind also works');
  assert.equal(sidebarPrimaryState({ running: true, completionUnread: true, completionFailed: true }), 'running', 'running outranks unread');
  assert.equal(sidebarPrimaryState({ running: false, completionUnread: true, completionFailed: true }), 'failed');
  assert.equal(sidebarPrimaryState({ completionUnread: true, completionFailed: false }), 'unread');
  assert.equal(sidebarPrimaryState({ completionUnread: false, completionFailed: true }), 'idle', 'a read failure is neither failed nor unread');
  assert.equal(sidebarPrimaryState({ completionUnread: false, completionFailed: false }), 'idle');
  assert.equal(sidebarPrimaryState(undefined), 'idle');
  assert.equal(sidebarPrimaryState(null), 'idle');
});

test('receipts and declared waiting/failed never enter 待处理: only DSH status counts', () => {
  const built = sidebarBuildModel({
    data: {
      goals: [{
        taskId: 't1',
        title: '回执任务',
        intent: '',
        executors: [
          { id: 'e1', kind: 'session', sessionId: 's1', label: 's1', displayLabel: 's1', orphaned: false, state: 'waiting', receipt: { id: 'r1' } },
          { id: 'e2', kind: 'session', sessionId: 's2', label: 's2', displayLabel: 's2', orphaned: false, state: 'failed' },
        ],
      }],
      mountedSessionIds: ['s1', 's2'],
    },
    catalog: { ids: ['s1', 's2'], byId: { s1: summary('s1'), s2: summary('s2') } },
    // s1 has no DSH status at all; s2 is an idle session explicitly.
    statusBySession: new Map([['s2', { running: false, pendingInteraction: undefined, completionUnread: false, completionFailed: false }]]),
    archivedSessionIds: [],
  });
  assert.deepEqual(built.goals[0].sessions.map((row) => [row.sessionId, row.status]), [['s1', 'idle'], ['s2', 'idle']]);
  assert.equal(built.counts.all, 2);
  assert.equal(built.counts.pending, 0);
  assert.equal(built.counts.failed, 0);
  assert.equal(sidebarFilterModel(built, 'pending').goals.length, 0);
});

// ---------------------------------------------------------------------------
// 目标分组、未关联可见性、计数与筛选
// ---------------------------------------------------------------------------

function sampleInput() {
  const catalog = {
    ids: ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 'blank1', 'arch1', 'sub1', 'side1', 'mounted-other'],
    byId: {
      s1: summary('s1', { title: '今日会话一', displayTitle: '今日会话一' }),
      s2: summary('s2', { title: '目标三在跑', displayTitle: '目标三在跑' }),
      s3: summary('s3', { title: '目标三待处理', displayTitle: '目标三待处理' }),
      s4: summary('s4', { title: '未关联未读', displayTitle: '未关联未读', updatedAt: 500 }),
      s5: summary('s5', { title: '未关联失败', displayTitle: '未关联失败', updatedAt: 400 }),
      s6: summary('s6', { title: '未关联待处理', displayTitle: '未关联待处理', updatedAt: 300 }),
      s7: summary('s7', { title: '', displayTitle: '显示名回退', updatedAt: 200 }),
      s8: summary('s8', { title: '未关联进行中', displayTitle: '未关联进行中', updatedAt: 100 }),
      s9: summary('s9', { title: '', displayTitle: 's9', updatedAt: 50 }),
      blank1: summary('blank1', { blank: true }),
      arch1: summary('arch1'),
      sub1: summary('sub1', { origin: 'subagent' }),
      side1: summary('side1', { origin: 'side' }),
      'mounted-other': summary('mounted-other'),
    },
  };
  const statusBySession = new Map([
    ['s1', { completionUnread: true, completionFailed: false, running: false }],
    ['s2', { completionUnread: true, completionFailed: false, running: true }],
    ['s3', { pendingInteraction: { kind: 'plan-review' }, completionUnread: true, completionFailed: false, running: true }],
    ['s4', { completionUnread: true, completionFailed: false }],
    ['s5', { completionUnread: true, completionFailed: true }],
    ['s6', { pendingInteraction: { kind: 'question' }, running: true }],
    ['s7', { completionFailed: true, completionUnread: false }],
    ['s8', { running: true }],
    ['s9', {}],
  ]);
  return {
    data: {
      goals: [
        {
          taskId: 't1', graphId: 'g1', title: '目标一', intent: '把登录调通',
          executors: [
            { id: 'e1', kind: 'session', sessionId: 's1', label: '旧短名', displayLabel: '旧短名', labelSource: 'title', orphaned: false, state: 'waiting' },
            { id: 'e2', kind: 'session', sessionId: 'ghost', label: '幽灵会话', displayLabel: '幽灵会话', labelSource: 'manual', orphaned: true },
            { id: 'e3', kind: 'human', sessionId: null, label: '我' },
          ],
        },
        { taskId: 't2', graphId: 'g1', title: '目标二无会话', intent: '', executors: [] },
        {
          taskId: 't3', graphId: 'g1', title: '目标三', intent: '推到三',
          executors: [
            { id: 'e4', kind: 'session', sessionId: 's2', label: 's2', displayLabel: 's2', labelSource: 'title', orphaned: false },
            { id: 'e5', kind: 'session', sessionId: 's3', label: 's3', displayLabel: 's3', labelSource: 'title', orphaned: false },
          ],
        },
      ],
      mountedSessionIds: ['s1', 's2', 's3', 'ghost', 'mounted-other'],
    },
    catalog,
    statusBySession,
    archivedSessionIds: ['arch1'],
  };
}

test('today goals keep order, titles/intents, session executors only, orphan labels and empty targets', () => {
  const built = sidebarBuildModel(sampleInput());
  assert.equal(built.goalCount, 3);
  assert.deepEqual(built.goals.map((goal) => goal.taskId), ['t1', 't2', 't3']);
  assert.deepEqual(built.goals.map((goal) => [goal.title, goal.intent]), [
    ['目标一', '把登录调通'],
    ['目标二无会话', ''],
    ['目标三', '推到三'],
  ]);
  // Only session executors with a sessionId; human is left out.
  assert.deepEqual(built.goals[0].sessions.map((row) => row.sessionId), ['s1', 'ghost']);
  // Live catalog title wins for a normal mount; orphaned keeps the main-line label.
  assert.equal(built.goals[0].sessions[0].title, '今日会话一');
  assert.equal(built.goals[0].sessions[0].status, 'unread', 'declared waiting/receipt never becomes pending');
  assert.equal(built.goals[0].sessions[1].title, '幽灵会话');
  assert.equal(built.goals[0].sessions[1].orphaned, true);
  assert.equal(built.goals[0].sessions[1].status, 'idle');
  assert.deepEqual(built.goals[1].sessions, []);
  // Primary states: running outranks unread; pending outranks running+unread.
  assert.deepEqual(built.goals[2].sessions.map((row) => row.status), ['running', 'pending']);
});

test('unassociated group hides mounted, non-today mounts, subagent/side, blank and archived sessions', () => {
  const built = sidebarBuildModel(sampleInput());
  const ids = built.unassociated.map((row) => row.sessionId);
  assert.deepEqual(ids, ['s4', 's5', 's6', 's7', 's8', 's9'], 'ordered by updatedAt desc; visibility follows DSH native rules');
  for (const hidden of ['blank1', 'arch1', 'sub1', 'side1', 'mounted-other', 's1', 's2', 's3']) {
    assert.equal(ids.includes(hidden), false, `${hidden} must not be in 未关联`);
  }
  assert.equal(built.unassociated.find((row) => row.sessionId === 's7').title, '显示名回退');
  assert.equal(built.unassociated.find((row) => row.sessionId === 's9').title, '（无标题会话）');
  assert.deepEqual(built.unassociated.map((row) => [row.sessionId, row.status]), [
    ['s4', 'unread'],
    ['s5', 'failed'],
    ['s6', 'pending'],
    ['s7', 'idle'],
    ['s8', 'running'],
    ['s9', 'idle'],
  ]);
});

test('filter counts cover goals + unassociated sessions; each filter narrows targets and sessions', () => {
  const built = sidebarBuildModel(sampleInput());
  assert.deepEqual(built.counts, { all: 10, unread: 2, pending: 2, running: 2, failed: 1 });

  const all = sidebarFilterModel(built, 'all');
  assert.equal(all.goals.length, 3, '全部 keeps tasks with no sessions');
  assert.equal(all.unassociated.length, 6);
  assert.deepEqual(all.goals[0].sessions.map((row) => row.sessionId), ['s1', 'ghost']);

  const unread = sidebarFilterModel(built, 'unread');
  assert.deepEqual(unread.goals.map((goal) => [goal.taskId, goal.sessions.map((row) => row.sessionId)]), [['t1', ['s1']]]);
  assert.deepEqual(unread.unassociated.map((row) => row.sessionId), ['s4']);

  const pending = sidebarFilterModel(built, 'pending');
  assert.deepEqual(pending.goals.map((goal) => [goal.taskId, goal.sessions.map((row) => row.sessionId)]), [['t3', ['s3']]]);
  assert.deepEqual(pending.unassociated.map((row) => row.sessionId), ['s6']);

  const running = sidebarFilterModel(built, 'running');
  assert.deepEqual(running.goals.map((goal) => [goal.taskId, goal.sessions.map((row) => row.sessionId)]), [['t3', ['s2']]]);
  assert.deepEqual(running.unassociated.map((row) => row.sessionId), ['s8']);

  const failed = sidebarFilterModel(built, 'failed');
  assert.deepEqual(failed.goals, [], 'a failed session only matching an unassociated row leaves goals hidden');
  assert.deepEqual(failed.unassociated.map((row) => row.sessionId), ['s5']);

  const empty = sidebarFilterModel(built, 'running');
  assert.equal(empty.counts.all, 10, 'filtering never changes the counts');
  const bogus = sidebarFilterModel(built, 'nope');
  assert.equal(bogus.filter, 'all');
  assert.equal(bogus.goals.length, 3);
});

test('manual labels stay pinned over the live session title; missing catalog falls back safely', () => {
  const built = sidebarBuildModel({
    data: {
      goals: [{
        taskId: 't1', title: 'T', intent: '', executors: [
          { id: 'm', kind: 'session', sessionId: 'sm', label: '手动名', displayLabel: '手动名', labelSource: 'manual' },
          { id: 'a', kind: 'session', sessionId: 'sa', label: '自动旧名', displayLabel: '自动旧名', labelSource: 'title' },
          { id: 'o', kind: 'session', sessionId: 'so', label: '孤儿旧名', displayLabel: '孤儿旧名', orphaned: true },
        ],
      }],
      mountedSessionIds: ['sm', 'sa', 'so'],
    },
    catalog: { ids: ['sm', 'sa'], byId: { sm: { id: 'sm', title: '新标题' }, sa: { id: 'sa', title: '新标题二' } } },
    statusBySession: null,
    archivedSessionIds: undefined,
  });
  assert.deepEqual(built.goals[0].sessions.map((row) => row.title), ['手动名', '新标题二', '孤儿旧名']);
  assert.deepEqual(built.goals[0].sessions.map((row) => row.status), ['idle', 'idle', 'idle']);
});

// ---------------------------------------------------------------------------
// Host snapshot: today order, intent, session mounts, mountedSessionIds
// ---------------------------------------------------------------------------

let clock = 1_790_000_000_000;
const now = () => (clock += 1000);

async function makeHost() {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now });
  service.metaTable = () => domains.days.table('meta');
  const focus = new FocusService(service, { today: () => '2026-12-01', now });
  await service.attachFocus(focus);
  const live = {
    rows: [
      { sessionId: 's1', title: '会话一', displayTitle: '会话一', running: false, blank: false, updatedAt: 1 },
      { sessionId: 's2', title: '会话二', displayTitle: '会话二', running: false, blank: false, updatedAt: 2 },
      { sessionId: 's3', title: '会话三', displayTitle: '会话三', running: false, blank: false, updatedAt: 3 },
    ],
  };
  const executors = new ExecutorService(service, {
    listSessions: async () => live.rows,
    listLiveSessions: async () => live.rows,
    listWorkspaces: () => [],
    titlesFor: async () => new Map(),
  });
  const sidebarGoals = new SidebarGoals(service, executors, focus);
  return { service, focus, executors, sidebarGoals, live };
}

test('host snapshot lists today tasks in today order with intent and session executors only', async () => {
  const { service, focus, executors, sidebarGoals } = await makeHost();
  const graph = await service.createGraph({ name: 'G' });
  const a = await service.createTask({ graphId: graph.id, title: '登录联调' });
  const b = await service.createTask({ graphId: graph.id, title: '灰度检查' });
  const c = await service.createTask({ graphId: graph.id, title: '无会话目标' });
  const d = await service.createTask({ graphId: graph.id, title: '明天的事' });
  await focus.add({ taskId: a.id, intent: '把 /auth/login 定下来' });
  await focus.add({ taskId: b.id });
  await focus.add({ taskId: c.id, intent: '只写目标' });
  await focus.add({ taskId: d.id, date: '2026-12-02', intent: '明天才做' });
  await focus.move(b.id, { position: 1 });
  await focus.move(a.id, { position: 2 });
  await executors.attach(a.id, { sessionId: 's1', label: '写登录' });
  await executors.attach(a.id, { kind: 'human', label: '我' });
  await executors.attach(b.id, { sessionId: 'ghost-session', label: '幽灵会话' });
  await executors.attach(d.id, { sessionId: 's2', label: '非今日' });
  // A session mounted on an inbox task (no graph) is still excluded from 未关联.
  const inbox = await service.createTask({ graphId: null, title: '收件' });
  await executors.attach(inbox.id, { sessionId: 's3', label: '收件会话' });

  const snap = await sidebarGoals.snapshot();
  assert.equal(snap.date, '2026-12-01');
  assert.deepEqual(snap.goals.map((goal) => goal.title), ['灰度检查', '登录联调', '无会话目标']);
  assert.deepEqual(snap.goals.map((goal) => goal.taskId), [b.id, a.id, c.id]);
  assert.deepEqual(snap.goals.map((goal) => goal.intent), ['', '把 /auth/login 定下来', '只写目标']);
  assert.equal(snap.goals.find((goal) => goal.taskId === c.id).executors.length, 0);

  const login = snap.goals.find((goal) => goal.taskId === a.id);
  assert.deepEqual(login.executors.map((row) => [row.sessionId, row.label, row.displayLabel, row.orphaned]), [
    ['s1', '写登录', '写登录', false],
  ], 'human mounts are not listed; session mount keeps its label');
  const gray = snap.goals.find((goal) => goal.taskId === b.id);
  assert.deepEqual(gray.executors.map((row) => [row.sessionId, row.label, row.displayLabel, row.orphaned]), [
    ['ghost-session', '幽灵会话', '幽灵会话', true],
  ]);
  // Every session mounted on any task (today, tomorrow, inbox) is in the exclusion set.
  assert.deepEqual(snap.mountedSessionIds, ['ghost-session', 's1', 's2', 's3']);
});

test('GET /sidebar-goals serves the host snapshot', async () => {
  const { service, executors, focus, sidebarGoals } = await makeHost();
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: '目标' });
  await focus.add({ taskId: task.id, intent: '推到一句' });
  await executors.attach(task.id, { sessionId: 's1', label: '会话' });
  const handler = createApiHandler(service, { executors, extras: { sidebarGoals } });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/goal-graph/api/sidebar-goals`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.data.date, '2026-12-01');
    assert.equal(body.data.goals.length, 1);
    assert.equal(body.data.goals[0].title, '目标');
    assert.equal(body.data.goals[0].intent, '推到一句');
    assert.deepEqual(body.data.goals[0].executors.map((row) => row.sessionId), ['s1']);
    assert.deepEqual(body.data.mountedSessionIds, ['s1']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// 注入节点：一份、重排后再放回、卸载清理
// ---------------------------------------------------------------------------

/** Minimal DOM node stand-in for the sidebar mount lifecycle test. */
function fakeNode(tag) {
  return {
    tagName: tag,
    children: [],
    parentNode: null,
    attrs: {},
    setAttribute(name, value) { this.attrs[name] = String(value); },
    getAttribute(name) { return this.attrs[name] ?? null; },
    get firstChild() { return this.children[0] ?? null; },
    insertBefore(child, reference) {
      if (child.parentNode) child.parentNode.removeChild(child);
      const at = reference ? this.children.indexOf(reference) : -1;
      if (at >= 0) this.children.splice(at, 0, child);
      else this.children.push(child);
      child.parentNode = this;
      return child;
    },
    removeChild(child) {
      const at = this.children.indexOf(child);
      if (at >= 0) this.children.splice(at, 1);
      child.parentNode = null;
    },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    contains(other) {
      return other === this || this.children.some((child) => child.contains?.(other) === true);
    },
  };
}

test('sidebar injection places one node above sidebar.workspaces and cleans up on dispose', () => {
  const regionArea = fakeNode('div');
  const slot = fakeNode('div');
  slot.parentElement = regionArea;
  regionArea.insertBefore(slot, null);
  const column = {
    querySelector(selector) {
      if (selector === '[data-slot="sidebar.workspaces"]') return slot;
      if (selector === '[class*="regionArea"]') return regionArea;
      return null;
    },
  };
  const body = fakeNode('body');
  body.appendChild = (child) => body.insertBefore(child, null);
  const fakeDocument = {
    baseURI: 'http://127.0.0.1:8050/',
    body,
    querySelector(selector) {
      if (selector.includes('data-pane="sidebar"')) return column;
      return null;
    },
    createElement: (tag) => fakeNode(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    head: { append() {} },
  };
  const observers = [];
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  const previousDocument = globalThis.document;
  const previousObserver = globalThis.MutationObserver;
  globalThis.document = fakeDocument;
  globalThis.MutationObserver = FakeMutationObserver;
  try {
    let entry = null;
    globalThis.window = { __ModuleLoader__: { load: (value) => { entry = value; } } };
    new Function('window', 'document', 'globalThis', clientSource)(globalThis.window, fakeDocument, globalThis);
    const roots = [];
    const renders = [];
    const module = entry.factory((name) => {
      if (name === 'react') return { createElement: (...args) => args };
      if (name === 'react-dom/client') {
        return {
          createRoot(container) {
            const root = {
              container,
              renders: 0,
              unmounted: 0,
              render(element) { this.renders += 1; renders.push([container, element]); },
              unmount() { this.unmounted += 1; },
            };
            roots.push(root);
            return root;
          },
        };
      }
      throw new Error(`unexpected require ${name}`);
    });
    const { mountSidebarGoals } = module.__ggSidebarModel;

    const dispose = mountSidebarGoals();
    assert.equal(roots.length, 1, 'one React root');
    assert.equal(regionArea.children.length, 2);
    assert.equal(renders[0][0], regionArea.children[0], 'placed above the sidebar.workspaces slot');
    assert.equal(observers.length, 1);
    assert.equal(typeof renders[0][1][0], 'function', 'renders the sidebar component');

    // A second mount replaces the previous one instead of stacking two nodes.
    const dispose2 = mountSidebarGoals();
    assert.equal(roots.length, 2);
    assert.equal(roots[0].unmounted, 1, 'the previous mount is disposed first');
    assert.equal(regionArea.children.length, 2, 'exactly one injected node remains');
    assert.equal(regionArea.children[0], roots[1].container);

    // A shell re-render that drops the node is re-seated by the observer.
    regionArea.removeChild(roots[1].container);
    assert.equal(regionArea.children.length, 1);
    observers.at(-1).callback([{ target: regionArea }]);
    assert.equal(regionArea.children.length, 2);
    assert.equal(regionArea.children[0], roots[1].container);

    // Unload cleans the node, root and observer up.
    dispose2();
    assert.equal(roots[1].unmounted, 1);
    assert.equal(regionArea.children.length, 1);
    assert.equal(regionArea.children[0], slot, 'only the untouched workspace slot remains');
    assert.equal(observers.at(-1).disconnected, true);
    assert.equal(globalThis[Symbol.for('goal-attention-focus.sidebar-today-goals.mount')], undefined);
    dispose();
    assert.equal(roots[0].unmounted, 1, 'disposing twice is a no-op');
  } finally {
    globalThis.document = previousDocument;
    globalThis.MutationObserver = previousObserver;
  }
});
