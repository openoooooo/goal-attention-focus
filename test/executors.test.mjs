// Executor picker and mount rules, without a running DSH.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { GoalGraphService } = await import('../host/service.mjs');
const { ExecutorService, TITLE_IDS_MAX, titleFromSessionRow, normalizeWorkspaces } = await import('../host/executors.mjs');
const { fakeDomains } = await import('./fake-domain.mjs');

const SESSIONS = [
  { sessionId: 's-new', updatedAt: 300, running: true, blank: false, cwd: '/w1' },
  { sessionId: 's-old', updatedAt: 100, running: false, blank: false, cwd: '/w2' },
  { sessionId: 's-blank', updatedAt: 200, running: false, blank: true, cwd: '/w1' },
];

const WORKSPACES = [
  { id: 'ws1', title: '工作一', path: '/w1', sessionIds: ['s-new', 's-blank'] },
  { id: 'ws2', title: '工作二', path: '/w2', sessionIds: ['s-old'] },
];

/** Titles arrive from the log-backed title read, not from list rows or headers. */
const TITLES = new Map([['s-new', '真实会话 1']]);

function make(overrides = {}) {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => 1000 });
  const executors = new ExecutorService(service, {
    listSessions: overrides.listSessions ?? (async () => SESSIONS),
    listLiveSessions: overrides.listLiveSessions,
    listWorkspaces: overrides.listWorkspaces ?? (() => WORKSPACES),
    listArchivedSessionIds: overrides.listArchivedSessionIds,
    titlesFor: overrides.titlesFor ?? (async (ids) => new Map(ids.filter((id) => TITLES.has(id)).map((id) => [id, TITLES.get(id)]))),
    titleBudgetMs: overrides.titleBudgetMs,
    titleReadChunk: overrides.titleReadChunk,
    titleCacheTtlMs: overrides.titleCacheTtlMs,
    liveTitleCacheTtlMs: overrides.liveTitleCacheTtlMs,
    titleCacheMaxEntries: overrides.titleCacheMaxEntries,
    now: overrides.now,
  });
  return { service, executors, domains };
}

test('picker lists every session immediately, newest first, with workspace titles', async () => {
  const { executors } = make();
  const { sessions: rows, workspaces, titlesPending } = await executors.workspaceSessions();
  assert.deepEqual(rows.map((row) => row.sessionId), ['s-new', 's-blank', 's-old']);
  // The Host list carries no folded title: rows paint without one and the page
  // fills them through the bounded title read (issue #21).
  assert.equal(rows[0].title, '');
  assert.equal(titlesPending, true);
  assert.equal(rows[0].workspace, '工作一');
  assert.equal(rows[0].workspaceId, 'ws1');
  assert.equal(rows[2].workspace, '工作二');
  assert.equal(rows[1].blank, true);
  assert.equal(rows[0].running, true);
  // The workspace list travels with the rows so the dialog can filter by it.
  assert.deepEqual(workspaces, [
    { id: 'ws1', title: '工作一', path: '/w1' },
    { id: 'ws2', title: '工作二', path: '/w2' },
  ]);
});

test('the picker fast path never folds titles', async () => {
  // Folding one title means reading one persisted log. Doing that for every
  // session is what held a 200+ session picker open for 20–40 s (issue #21).
  const { executors } = make({ titlesFor: async () => { throw new Error('the picker must not read titles'); } });
  const { sessions: rows, titlesPending } = await executors.workspaceSessions();
  assert.equal(rows.length, SESSIONS.length);
  assert.equal(titlesPending, true);
});

test('a list row that already carries a title needs no background fill', async () => {
  const sessions = [{ sessionId: 'titled', updatedAt: 100, running: false, blank: false, cwd: '/w1', title: '已有标题' }];
  const { executors } = make({ listSessions: async () => sessions, titlesFor: async () => { throw new Error('no read needed'); } });
  const { sessions: rows, titlesPending } = await executors.workspaceSessions();
  assert.equal(rows[0].title, '已有标题');
  assert.equal(titlesPending, false);
});

test('picker reads the controller list result whether array or wrapper', async () => {
  const { executors } = make({ listSessions: async () => SESSIONS });
  const { sessions } = await executors.workspaceSessions();
  assert.equal(sessions.length, 3);
});

test('picker marks sessions already mounted on the task', async () => {
  const { service, executors } = make();
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await executors.attach(task.id, { sessionId: 's-old' });
  const { sessions: rows } = await executors.workspaceSessions(task.id);
  assert.equal(rows.find((row) => row.sessionId === 's-old').attachedHere, true);
  assert.equal(rows.find((row) => row.sessionId === 's-new').attachedHere, false);
});

test('an unknown session id is flagged orphaned, and label falls back to its title', async () => {
  const { service, executors } = make();
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const orphan = await executors.attach(task.id, { sessionId: 's-gone' });
  assert.equal(orphan.orphaned, true);
  assert.equal(orphan.label, 's-gone');
  const titled = await executors.attach(task.id, { sessionId: 's-new' });
  assert.equal(titled.label, '真实会话 1');
  assert.equal(titled.orphaned, false);
});

test('picker reports a failure instead of an empty list', async () => {
  const { executors } = make({ listSessions: async () => { throw new Error('boom'); } });
  await assert.rejects(executors.workspaceSessions(), { code: 'sessions-unavailable' });
});

test('the workspace list reads the registry only, with the picker\'s title rules', () => {
  let sessionReads = 0;
  let titleReads = 0;
  const { executors } = make({
    listSessions: async () => { sessionReads += 1; return SESSIONS; },
    titlesFor: async () => { titleReads += 1; return new Map(); },
    listWorkspaces: () => [
      { id: 'ws1', title: '工作一', path: '/w1' },
      { id: 'ws2', title: '', path: '/repos/工作二' },
      { id: 'ws3', path: '/srv/三号' },
      { id: 'ws4', title: '', path: '' },
    ],
  });
  // Title falls back to the path's basename, then the id; path is passed as-is.
  assert.deepEqual(executors.workspaceList(), [
    { id: 'ws1', title: '工作一', path: '/w1' },
    { id: 'ws2', title: '工作二', path: '/repos/工作二' },
    { id: 'ws3', title: '三号', path: '/srv/三号' },
    { id: 'ws4', title: 'ws4', path: '' },
  ]);
  // A dropdown must never pay for the session list or its title folding.
  assert.equal(sessionReads, 0);
  assert.equal(titleReads, 0);
});

test('an unreadable registry is reported as such instead of an empty picker', () => {
  const { executors } = make({ listWorkspaces: () => { throw new Error('registry down'); } });
  assert.throws(() => executors.workspaceList(), { code: 'workspaces-unavailable', message: /registry down/ });
});

test('subagent sessions are never offered as executors', async () => {
  // DSH inlines subagent rows (origin 'subagent' / a parentId). They are tool
  // calls of their parent session, and they are the anonymous rows a picker
  // used to show as 未命名会话.
  const sessions = [
    { sessionId: 'parent', updatedAt: 500, running: false, blank: false, cwd: '/w1' },
    { sessionId: 'child-by-origin', updatedAt: 600, running: false, blank: false, cwd: '/w1', origin: 'subagent', displayTitle: '子任务' },
    { sessionId: 'child-by-parent', updatedAt: 700, running: false, blank: false, cwd: '/w1', parentId: 'parent' },
  ];
  const { executors } = make({ listSessions: async () => sessions });
  const { sessions: rows } = await executors.workspaceSessions();
  assert.deepEqual(rows.map((row) => row.sessionId), ['parent']);
});

test('a row without a folded title falls back to the DSH display title, never a bare id', async () => {
  const sessions = [{ sessionId: 'a-very-long-uuid', updatedAt: 100, running: false, blank: true, cwd: '/w1', displayTitle: 'gg-workspace' }];
  const { executors } = make({ listSessions: async () => sessions });
  const { sessions: rows } = await executors.workspaceSessions();
  assert.equal(rows[0].title, 'gg-workspace');
  assert.equal(rows[0].displayTitle, 'gg-workspace');
});

test('a session under a workspace subdirectory belongs to that workspace', async () => {
  const sessions = [
    { sessionId: 'inside', updatedAt: 300, running: false, blank: false, cwd: '/w1/pkg/app' },
    { sessionId: 'outside', updatedAt: 200, running: false, blank: false, cwd: '/elsewhere' },
  ];
  const { executors } = make({ listSessions: async () => sessions });
  const { sessions: rows } = await executors.workspaceSessions();
  const inside = rows.find((row) => row.sessionId === 'inside');
  const outside = rows.find((row) => row.sessionId === 'outside');
  assert.equal(inside.workspaceId, 'ws1');
  assert.equal(inside.workspace, '工作一');
  assert.equal(inside.outsideWorkspaces, false);
  assert.equal(outside.workspaceId, null);
  assert.equal(outside.outsideWorkspaces, true);
  // A row outside every workspace is labelled with a short path, not a bare uuid.
  assert.equal(outside.workspace, '/elsewhere');
});

test('a human mount is a local name on the task, never a session', async () => {
  const { service, executors } = make({ listSessions: async () => { throw new Error('human attach must not read sessions'); } });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const human = await executors.attach(task.id, {
    kind: 'human', label: ' 张三 ', note: '负责联调', state: 'running', sessionId: 's-ignored', personId: 'p1',
  });
  assert.equal(human.kind, 'human');
  assert.equal(human.sessionId, null);
  assert.equal(human.personId, null);
  assert.equal(human.label, '张三');
  assert.equal(human.note, '负责联调');
  assert.equal(human.state, 'idle');
  assert.equal(human.orphaned, false);
  assert.equal(human.lastActiveAt, null);
  // Never a delegate event: a human never creates a session.
  const events = service.eventsOf(task.id);
  assert.equal(events.some((event) => event.kind === 'delegate'), false);
  assert.equal(events.find((event) => event.kind === 'attach').text, '添加「张三」');
});

test('a human without a name is refused and writes no row', async () => {
  const { service, executors } = make();
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await assert.rejects(executors.attach(task.id, { kind: 'human', label: '   ' }), { code: 'invalid', message: '人要有名字' });
  assert.deepEqual(executors.ofTask(task.id), []);
});

test('a session attach says 添加 in the timeline', async () => {
  const { service, executors } = make();
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await executors.attach(task.id, { sessionId: 's-new' });
  assert.equal(service.eventsOf(task.id).find((event) => event.kind === 'attach').text, '添加「真实会话 1」');
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the bounded title read returns what it folded and caches it', async () => {
  let calls = 0;
  const { executors } = make({
    titlesFor: async (ids) => { calls += 1; return new Map(ids.map((id) => [id, `T ${id}`])); },
  });
  const first = await executors.titles(['a', 'b']);
  assert.deepEqual(first, { titles: { a: 'T a', b: 'T b' }, pending: [] });
  // Reopening the dialog must not fold the same logs again.
  const second = await executors.titles(['a', 'b']);
  assert.deepEqual(second, { titles: { a: 'T a', b: 'T b' }, pending: [] });
  assert.equal(calls, 1, 'a second read is served from the cache');
});

test('a session without a title is cached as such, not re-read on every open', async () => {
  let calls = 0;
  const { executors } = make({
    titlesFor: async () => { calls += 1; return new Map(); },
  });
  assert.deepEqual(await executors.titles(['untitled']), { titles: {}, pending: [] });
  assert.deepEqual(await executors.titles(['untitled']), { titles: {}, pending: [] });
  assert.equal(calls, 1);
});

test('one title request is capped', async () => {
  const { executors } = make();
  const ids = Array.from({ length: TITLE_IDS_MAX + 1 }, (_, index) => `s${index}`);
  await assert.rejects(executors.titles(ids), { code: 'invalid' });
});

test('a slow title read returns partial results at its budget', async () => {
  let calls = 0;
  const started = Date.now();
  const { executors } = make({
    titleBudgetMs: 60,
    titleReadChunk: 2,
    titlesFor: async (ids) => {
      calls += 1;
      if (calls === 1) return new Map(ids.map((id) => [id, `T ${id}`]));
      await delay(200);
      return new Map(ids.map((id) => [id, `T ${id}`]));
    },
  });
  const { titles, pending } = await executors.titles(['a', 'b', 'c', 'd']);
  assert.deepEqual(titles, { a: 'T a', b: 'T b' });
  assert.deepEqual(pending, ['c', 'd']);
  assert.ok(Date.now() - started < 500, 'the request stops at its deadline, not at the slow read');
});

test('a timed-out title read is aborted', async () => {
  let seen;
  const { executors } = make({
    titleBudgetMs: 20,
    titleReadChunk: 2,
    titlesFor: (ids, signal) => { seen = signal; return new Promise(() => {}); },
  });
  await executors.titles(['a', 'b']);
  assert.equal(seen.aborted, true, 'the host observation must not keep reading past the deadline');
});

test('a failed title read leaves rows untitled instead of failing the request', async () => {
  const { executors } = make({ titlesFor: async () => { throw new Error('corpus unavailable'); } });
  const { titles, pending } = await executors.titles(['a', 'b']);
  assert.deepEqual(titles, {});
  assert.deepEqual(pending, ['a', 'b']);
});

/** A mutable Host session list and title map for the live-label tests. */
function liveHarness(initialTitle = '旧标题') {
  const state = {
    sessions: [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1', title: initialTitle }],
    titles: new Map([['s1', initialTitle]]),
    titleFails: false,
  };
  const { service, executors, domains } = make({
    listSessions: async () => state.sessions,
    listLiveSessions: async () => state.sessions,
    titlesFor: async (ids) => {
      if (state.titleFails) throw new Error('title corpus unavailable');
      return new Map(ids.filter((id) => state.titles.has(id)).map((id) => [id, state.titles.get(id)]));
    },
  });
  return { service, executors, domains, state };
}

test('an auto label follows a rename on later reads without rewriting the stored row', async () => {
  const { service, executors, state } = liveHarness('头脑风暴');
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const mount = await executors.attach(task.id, { sessionId: 's1' });
  assert.equal(mount.label, '头脑风暴');
  assert.equal(mount.labelSource, 'title');
  const stored = executors.ofTask(task.id)[0];

  state.sessions = [{ ...state.sessions[0], title: '头脑风暴技能优化' }];
  const [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '头脑风暴技能优化');
  assert.equal(decorated.displayLabel, '头脑风暴技能优化');
  assert.equal(executors.ofTask(task.id)[0], stored, 'reading never writes the executor row');
  assert.equal(stored.label, '头脑风暴', 'the stored label stays the add-time label');
});

test('when the Host row has no title, the bounded title read supplies a fresh rename in the background', async () => {
  const { service, executors, state } = liveHarness('旧名');
  state.sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }];
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const mount = await executors.attach(task.id, { sessionId: 's1' });
  assert.equal(mount.label, '旧名');
  assert.equal(mount.labelSource, 'title');

  state.titles = new Map([['s1', '新名']]);
  // The request path never waits for the log-backed read: it returns the
  // stored label and refreshes the cache in the background (issue #36).
  const [before] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(before.label, '旧名');
  assert.equal(before.displayLabel, '旧名');
  await executors.waitForLiveTitleRefresh();
  const [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '新名');
  assert.equal(decorated.displayLabel, '新名');
});

test('the Host list displayTitle is a title fallback before the log read', async () => {
  const { service, executors, state } = liveHarness('标题');
  state.sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1', title: '标题', displayTitle: '显示标题' }];
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await executors.attach(task.id, { sessionId: 's1' });
  state.sessions = [{ ...state.sessions[0], title: undefined, displayTitle: '新显示标题' }];
  const [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '新显示标题');
});

test('DSH 0.4 projections.values.title is a row title; null and a bare id are not', () => {
  const projected = (title) => ({ sessionId: 's1', projections: { kind: 'cached', asOfSeq: 1, values: { title } } });
  assert.equal(titleFromSessionRow(projected('投影标题')), '投影标题');
  assert.equal(titleFromSessionRow(projected('  带空格的标题  ')), '带空格的标题');
  assert.equal(titleFromSessionRow(projected(null)), '', 'null is not a title');
  assert.equal(titleFromSessionRow(projected('')), '');
  assert.equal(titleFromSessionRow(projected('   ')), '');
  assert.equal(titleFromSessionRow(projected(42)), '', 'only non-empty strings count');
  assert.equal(titleFromSessionRow(projected('s1')), '', 'a session id is not a title');
  assert.equal(titleFromSessionRow({ sessionId: 's1' }), '');
  // Existing order is preserved: row.title, then displayTitle, then the projection.
  assert.equal(titleFromSessionRow({
    sessionId: 's1', title: '行标题', displayTitle: '显示标题', projections: { values: { title: '投影标题' } },
  }), '行标题');
  assert.equal(titleFromSessionRow({
    sessionId: 's1', displayTitle: '显示标题', projections: { values: { title: '投影标题' } },
  }), '显示标题');
});

test('DSH 0.4 projections.values.title feeds /sessions and mounted labels without a log read', async () => {
  const sessions = [
    {
      sessionId: 's1', updatedAt: 100, running: false, blank: false, cwd: '/w1',
      projections: { kind: 'cached', asOfSeq: 3, values: { title: '兼容性测试会话' } },
    },
    {
      sessionId: 's2', updatedAt: 90, running: false, blank: false, cwd: '/w1',
      projections: { kind: 'cached', asOfSeq: 4, values: { title: null } },
    },
  ];
  const { service, executors } = make({
    listSessions: async () => sessions,
    listLiveSessions: async () => sessions,
    titlesFor: async () => { throw new Error('the Host row title needs no log read'); },
  });
  const { sessions: rows, titlesPending } = await executors.workspaceSessions();
  assert.equal(rows.find((row) => row.sessionId === 's1').title, '兼容性测试会话');
  assert.equal(rows.find((row) => row.sessionId === 's2').title, '');
  assert.equal(titlesPending, true, 'a null projection title still waits for the bounded fill');

  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const mount = await executors.attach(task.id, { sessionId: 's1' });
  assert.equal(mount.label, '兼容性测试会话');
  assert.equal(mount.labelSource, 'title');
});

test('DSH 0.4 workspace normalization reads defaultEnvironmentId via environments.mainDirectory', () => {
  const workspaces = [
    { id: 'ws1', title: 'ws', defaultEnvironmentId: 'env1' },
    { id: 'ws2', title: '', defaultEnvironmentId: 'env2' },
  ];
  const environments = {
    mainDirectory: (id) => (id === 'env1' ? '/tmp/gg-040/ws' : id === 'env2' ? '/repos/two' : ''),
  };
  assert.deepEqual(normalizeWorkspaces(workspaces, environments), [
    { id: 'ws1', title: 'ws', path: '/tmp/gg-040/ws' },
    { id: 'ws2', title: '', path: '/repos/two' },
  ]);
});

test('workspace normalization falls back to the old Workspace.path when environments are unavailable', () => {
  assert.deepEqual(normalizeWorkspaces([{ id: 'ws1', title: '旧工作区', path: '/old/ws' }]), [
    { id: 'ws1', title: '旧工作区', path: '/old/ws' },
  ]);
  assert.deepEqual(normalizeWorkspaces([{ id: 'ws3', path: '/srv/三号' }]), [
    { id: 'ws3', title: '', path: '/srv/三号' },
  ]);
  // Environments exist but the lookup fails: the old field still wins.
  assert.deepEqual(normalizeWorkspaces(
    [{ id: 'ws1', title: '旧工作区', path: '/old/ws', defaultEnvironmentId: 'gone' }],
    { mainDirectory: () => { throw new Error('unknown environment'); } },
  ), [{ id: 'ws1', title: '旧工作区', path: '/old/ws' }]);
  // A 0.4 row whose environment is unreadable has no path at all.
  assert.deepEqual(normalizeWorkspaces(
    [{ id: 'ws2', title: '新工作区', defaultEnvironmentId: 'gone' }],
    { mainDirectory: () => { throw new Error('unknown environment'); } },
  ), [{ id: 'ws2', title: '新工作区', path: '' }]);
});

test('normalized DSH 0.4 workspaces give sessions their workspaceId and workspace title', async () => {
  const registry = {
    list: () => [{ id: 'ws1', title: 'ws', defaultEnvironmentId: 'env1' }],
    environments: { mainDirectory: (id) => (id === 'env1' ? '/tmp/gg-040/ws' : '') },
  };
  const workspaces = normalizeWorkspaces(registry.list(), registry.environments);
  const sessions = [
    {
      sessionId: 'in', updatedAt: 200, running: false, blank: false, cwd: '/tmp/gg-040/ws',
      projections: { kind: 'cached', asOfSeq: 1, values: { title: '兼容性测试会话' } },
    },
    { sessionId: 'sub', updatedAt: 100, running: false, blank: false, cwd: '/tmp/gg-040/ws/sub' },
  ];
  const { executors } = make({ listWorkspaces: () => workspaces, listSessions: async () => sessions });
  assert.deepEqual(executors.workspaceList(), [{ id: 'ws1', title: 'ws', path: '/tmp/gg-040/ws' }]);
  const { sessions: rows } = await executors.workspaceSessions();
  const inside = rows.find((row) => row.sessionId === 'in');
  assert.equal(inside.workspaceId, 'ws1');
  assert.equal(inside.workspace, 'ws');
  assert.equal(inside.outsideWorkspaces, false);
  assert.equal(inside.title, '兼容性测试会话');
  const sub = rows.find((row) => row.sessionId === 'sub');
  assert.equal(sub.workspaceId, 'ws1');
  assert.equal(sub.outsideWorkspaces, false);
});

test('a user-entered label is never overwritten by a session rename', async () => {
  const { service, executors, state } = liveHarness('旧名');
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const manual = await executors.attach(task.id, { sessionId: 's1', label: '我来联调' });
  assert.equal(manual.labelSource, 'manual');
  state.sessions = [{ ...state.sessions[0], title: '新名' }];
  let [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '我来联调');
  assert.equal(decorated.displayLabel, '我来联调');

  // Editing an auto-derived label also pins it as manual for good.
  const auto = await executors.attach(task.id, { sessionId: 's-new' });
  assert.equal(auto.labelSource, 'title');
  await executors.update(auto.id, { label: '改过的名字' });
  assert.equal(executors.ofTask(task.id).find((row) => row.id === auto.id).labelSource, 'manual');
  [decorated] = (await executors.decorateExecutors(executors.ofTask(task.id))).filter((row) => row.id === auto.id);
  assert.equal(decorated.label, '改过的名字');

  // An empty or whitespace-only rename is refused and leaves the row as it was.
  await assert.rejects(executors.update(auto.id, { label: '   ' }), { code: 'invalid', message: /不能为空/ });
  assert.equal(executors.ofTask(task.id).find((row) => row.id === auto.id).label, '改过的名字');
  assert.equal(executors.ofTask(task.id).find((row) => row.id === auto.id).labelSource, 'manual');
});

test('orphaned sessions, unreadable lists and failed title reads keep the stored label', async () => {
  const { service, executors, state } = liveHarness('原标题');
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await executors.attach(task.id, { sessionId: 's1' });

  // Host row has no title and the title read fails.
  state.sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }];
  state.titleFails = true;
  let [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '原标题');
  assert.equal(decorated.displayLabel, '原标题');

  // Empty title from the title read keeps it as well.
  state.titleFails = false;
  state.titles = new Map();
  [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '原标题');

  // The session is gone from the Host list (orphaned).
  state.sessions = [];
  [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '原标题');
  assert.equal(decorated.displayLabel, '原标题');

  // The live list itself cannot be read.
  const failing = new ExecutorService(service, {
    listSessions: async () => { throw new Error('list unavailable'); },
    listLiveSessions: async () => { throw new Error('list unavailable'); },
    listWorkspaces: () => [],
    titlesFor: async () => new Map(),
  });
  [decorated] = await failing.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '原标题');
});

test('legacy rows without labelSource follow only unmistakable title labels', async () => {
  const { service, executors, state } = liveHarness('旧标题');
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  state.sessions = [{ ...state.sessions[0], title: '旧标题' }];
  const auto = await executors.attach(task.id, { sessionId: 's1' });
  const manual = await executors.attach(task.id, { sessionId: 's-new' });
  const manualRow = await executors.attach(task.id, { sessionId: 's-old', label: '我自己写的' });
  const { labelSource: _a, ...legacyAuto } = auto;
  const { labelSource: _m, ...legacyManual } = manualRow;
  await executors.executors.put(auto.id, legacyAuto);
  await executors.executors.put(manualRow.id, { ...legacyManual, label: '我自己写的' });
  // Keep the second session untitled so only the explicit label is present.
  state.sessions = [
    { ...state.sessions[0], title: '旧标题' },
    { sessionId: 's-new', updatedAt: 1, running: false, blank: false, cwd: '/w1' },
    { sessionId: 's-old', updatedAt: 1, running: false, blank: false, cwd: '/w1' },
  ];
  let rows = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(rows.find((row) => row.id === auto.id).label, '旧标题');
  assert.equal(rows.find((row) => row.id === manual.id).label, 's-new');
  assert.equal(rows.find((row) => row.id === manualRow.id).label, '我自己写的');

  // Once recognized as title-derived, a later rename keeps following it.
  state.sessions = [
    { ...state.sessions[0], title: '新标题' },
    ...state.sessions.slice(1),
  ];
  rows = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(rows.find((row) => row.id === auto.id).label, '新标题');
  assert.equal(rows.find((row) => row.id === manualRow.id).label, '我自己写的');
  assert.equal(rows.find((row) => row.id === manual.id).label, 's-new');
});

test('the live title read stays capped and chunked like the other title reads', async () => {
  const seen = [];
  const { executors } = make({
    titlesFor: async (ids, signal) => { seen.push([ids.slice(), Boolean(signal)]); return new Map(); },
    titleReadChunk: 3,
  });
  const ids = Array.from({ length: TITLE_IDS_MAX + 2 }, (_, index) => `s${index}`);
  await executors.readLiveTitles(ids);
  assert.equal(seen.length, Math.ceil(TITLE_IDS_MAX / 3));
  assert.equal(seen.flatMap(([chunk]) => chunk).length, TITLE_IDS_MAX);
  assert.ok(seen.every(([, hasSignal]) => hasSignal), 'each observation is bounded by a deadline signal');
});

test('attach records title vs manual source and timeline display follows the latest name', async () => {
  const { service, executors, state } = liveHarness('旧名');
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await executors.attach(task.id, { sessionId: 's1' });
  state.sessions = [{ ...state.sessions[0], title: '新名' }];
  const rows = await executors.decorateExecutors(executors.ofTask(task.id));
  const labels = new Map(rows.map((row) => [row.id, row.displayLabel]));
  const stored = service.eventsOf(task.id).find((event) => event.kind === 'attach');
  assert.equal(stored.text, '添加「旧名」', 'the stored event keeps the add-time fact');
  const [displayed] = executors.decorateEvents([stored], labels);
  assert.equal(displayed.text, '添加「旧名」', 'decoration copies, never rewrites text');
  assert.equal(displayed.displayText, '添加「新名」');
});

/** A manually resolved promise for holding a slow title read open in a test. */
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('display labels never wait on a slow title read and share one background refresh', async () => {
  let slow = false;
  let calls = 0;
  let gate = null;
  const sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }];
  const { service, executors } = make({
    listSessions: async () => sessions,
    listLiveSessions: async () => sessions,
    titlesFor: async (ids) => {
      calls += 1;
      if (slow) await gate.promise;
      return new Map(ids.map((id) => [id, slow ? '慢标题' : '旧标题']));
    },
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await executors.attach(task.id, { sessionId: 's1' });
  assert.equal(calls, 1, 'attach reads the initial title once');
  // A Host list row without a title forces the log-backed reader.
  slow = true;
  gate = deferred();
  const started = Date.now();
  const [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.ok(Date.now() - started < 200, 'the request does not wait for the slow title read');
  assert.equal(decorated.label, '旧标题', 'the stored label answers immediately');
  // Concurrent reads for the same id share the in-flight refresh.
  const concurrent = await Promise.all(Array.from({ length: 5 }, () => executors.decorateExecutors(executors.ofTask(task.id))));
  assert.ok(concurrent.every(([row]) => row.label === '旧标题'));
  assert.equal(calls, 2, 'one background observation for all concurrent reads');
  gate.resolve();
  await executors.waitForLiveTitleRefresh();
  const [fresh] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(fresh.label, '慢标题');
  assert.equal(calls, 2, 'the refreshed title is served from cache');
});

test('the live title cache keeps its old value until TTL expires, then refreshes once in the background', async () => {
  let clock = 10_000;
  let title = '旧标题';
  let calls = 0;
  let gate = null;
  const sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }];
  const { service, executors } = make({
    listSessions: async () => sessions,
    listLiveSessions: async () => sessions,
    titlesFor: async (ids) => {
      calls += 1;
      if (gate) await gate.promise;
      return new Map(ids.map((id) => [id, title]));
    },
    now: () => clock,
    liveTitleCacheTtlMs: 15_000,
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await executors.attach(task.id, { sessionId: 's1' });
  const labelOf = async () => (await executors.decorateExecutors(executors.ofTask(task.id)))[0].label;
  assert.equal(await labelOf(), '旧标题');
  await executors.waitForLiveTitleRefresh();
  assert.equal(calls, 2);
  // Rename inside the TTL: the cached title stays, no new read starts.
  title = '新标题';
  clock += 10_000;
  assert.equal(await labelOf(), '旧标题');
  assert.equal(calls, 2);
  // Past the TTL: the old value answers immediately while one refresh runs.
  clock += 6_000;
  gate = deferred();
  const started = Date.now();
  assert.equal(await labelOf(), '旧标题');
  assert.ok(Date.now() - started < 200, 'an expired entry still answers without waiting');
  // Repeated polls during the slow refresh never start a second read.
  for (let index = 0; index < 5; index += 1) {
    clock += 3_000;
    assert.equal(await labelOf(), '旧标题');
  }
  assert.equal(calls, 3, 'an expired id is single-flight while the refresh runs');
  gate.resolve();
  gate = null;
  await executors.waitForLiveTitleRefresh();
  assert.equal(await labelOf(), '新标题');
  assert.equal(calls, 3);
});

test('a failed background title read keeps the stored label and backs off for the TTL', async () => {
  let clock = 5_000;
  let calls = 0;
  let fail = false;
  const sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }];
  const { service, executors } = make({
    listSessions: async () => sessions,
    listLiveSessions: async () => sessions,
    titlesFor: async (ids) => {
      calls += 1;
      if (fail) throw new Error('title corpus unavailable');
      return new Map(ids.map((id) => [id, '旧标题']));
    },
    now: () => clock,
    liveTitleCacheTtlMs: 15_000,
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  await executors.attach(task.id, { sessionId: 's1' });
  fail = true;
  const labelOf = async () => (await executors.decorateExecutors(executors.ofTask(task.id)))[0].label;
  assert.equal(await labelOf(), '旧标题');
  await executors.waitForLiveTitleRefresh();
  const readsAfterFailure = calls;
  for (let index = 0; index < 3; index += 1) {
    clock += 3_000;
    assert.equal(await labelOf(), '旧标题');
  }
  assert.equal(calls, readsAfterFailure, 'failed reads back off for the TTL instead of every 3 s poll');
  // After the TTL the next read recovers the title.
  fail = false;
  clock += 15_000;
  const entries = await Promise.all([
    executors.decorateExecutors(executors.ofTask(task.id)),
    executors.decorateExecutors(executors.ofTask(task.id)),
  ]);
  assert.ok(entries.every(([row]) => row.label === '旧标题'));
  await executors.waitForLiveTitleRefresh();
  assert.equal(await labelOf(), '旧标题');
  assert.equal(calls, readsAfterFailure + 1);
});

test('a manual label is never touched by background live-title refreshes', async () => {
  let calls = 0;
  const sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }];
  const { service, executors } = make({
    listSessions: async () => sessions,
    listLiveSessions: async () => sessions,
    titlesFor: async (ids) => {
      calls += 1;
      return new Map(ids.map((id) => [id, '改名了']));
    },
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const mount = await executors.attach(task.id, { sessionId: 's1', label: '我来联调' });
  assert.equal(mount.labelSource, 'manual');
  const before = calls;
  const [decorated] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(decorated.label, '我来联调');
  await executors.waitForLiveTitleRefresh();
  const [after] = await executors.decorateExecutors(executors.ofTask(task.id));
  assert.equal(after.label, '我来联调');
  assert.equal(after.displayLabel, '我来联调');
  assert.equal(calls, before, 'a manual label never triggers a title read');
});

test('a background live refresh stays chunked and capped at the request size', async () => {
  const seen = [];
  const { executors } = make({
    titlesFor: async (ids, signal) => {
      seen.push([ids.slice(), signal?.aborted === false]);
      return new Map(ids.map((id) => [id, `T ${id}`]));
    },
    titleReadChunk: 3,
  });
  const ids = Array.from({ length: 8 }, (_, index) => `s${index}`);
  executors.lookupLiveTitles(ids);
  await executors.waitForLiveTitleRefresh();
  assert.deepEqual(seen.map(([chunk]) => chunk.length), [3, 3, 2]);
  assert.ok(seen.every(([, live]) => live), 'every chunk carries a live AbortSignal');
  assert.equal(executors.liveTitleCache.size, 8);

  const many = Array.from({ length: TITLE_IDS_MAX + 10 }, (_, index) => `m${index}`);
  seen.length = 0;
  executors.liveTitleCache.clear();
  executors.lookupLiveTitles(many);
  await executors.waitForLiveTitleRefresh();
  assert.equal(seen.flatMap(([chunk]) => chunk).length, TITLE_IDS_MAX, 'one background observation caps at 40 ids');
  assert.equal(executors.liveTitleCache.size, TITLE_IDS_MAX, 'the next 10 wait for a later poll');
  executors.lookupLiveTitles(many);
  await executors.waitForLiveTitleRefresh();
  assert.equal(executors.liveTitleCache.size, TITLE_IDS_MAX + 10, 'a later lookup reads the remaining ids');
});

test('a background live refresh aborts at its budget and backs off', async () => {
  const signals = [];
  const { executors } = make({
    titlesFor: (ids, signal) => {
      signals.push(signal);
      return new Promise(() => {});
    },
    titleBudgetMs: 25,
    titleReadChunk: 2,
  });
  executors.lookupLiveTitles(['a', 'b', 'c', 'd']);
  await executors.waitForLiveTitleRefresh();
  assert.equal(signals.length, 1, 'a timed-out chunk stops the rest of the observation');
  assert.equal(signals[0].aborted, true, 'the timeout aborts the Host read');
  // Backoff: another request right after does not start a new slow read.
  executors.lookupLiveTitles(['a', 'b', 'c', 'd']);
  await executors.waitForLiveTitleRefresh();
  assert.equal(signals.length, 1);
});

test('the live title cache is bounded and evicts the oldest entries', async () => {
  const { executors } = make({
    titlesFor: async (ids) => new Map(ids.map((id) => [id, `T ${id}`])),
    titleCacheMaxEntries: 3,
    now: () => 1_000,
  });
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    executors.lookupLiveTitles([id]);
    await executors.waitForLiveTitleRefresh();
  }
  assert.equal(executors.liveTitleCache.size, 3);
  assert.deepEqual([...executors.liveTitleCache.keys()], ['c', 'd', 'e']);
});

test('the picker title cache is bounded too', async () => {
  const { executors } = make({
    titlesFor: async (ids) => new Map(ids.map((id) => [id, `T ${id}`])),
    titleCacheMaxEntries: 2,
    now: () => 1_000,
  });
  await executors.titles(['a', 'b', 'c']);
  assert.equal(executors.titleCache.size, 2);
  assert.deepEqual([...executors.titleCache.keys()], ['b', 'c']);
});


// ---------------------------------------------------------------------------
// Executor mount archive lifecycle (issue #56)
// ---------------------------------------------------------------------------

test('executor archive is per mount, reversible, recorded in the timeline, and detach still works', async () => {
  const { service, executors } = make();
  const graph = await service.createGraph({ name: 'G' });
  const a = await service.createTask({ graphId: graph.id, title: 'A' });
  const b = await service.createTask({ graphId: graph.id, title: 'B' });
  const mountA = await executors.attach(a.id, { sessionId: 's-old' });
  const mountB = await executors.attach(b.id, { sessionId: 's-old' });
  assert.equal(mountA.archived, false);
  assert.equal(mountA.archivedAt, null);
  assert.equal(mountB.archived, false);

  const archived = await executors.update(mountA.id, { archived: true });
  assert.equal(archived.archived, true);
  assert.equal(archived.archivedAt, 1000);
  assert.equal(service.executors.get(mountA.id).archived, true, 'persisted in the executor record');
  assert.equal(executors.ofTask(a.id)[0].archived, true);
  assert.equal(executors.ofTask(b.id)[0].archived, false, 'the same session mounted on another task is independent');
  const archiveEvent = service.eventsOf(a.id).find((event) => event.kind === 'archive');
  assert.ok(archiveEvent, 'manual archive leaves a timeline event');
  assert.equal(archiveEvent.refId, mountA.id);
  assert.equal(archiveEvent.actor, 'human');
  assert.equal(archiveEvent.text, '归档「s-old」');
  assert.equal(service.eventsOf(b.id).some((event) => event.kind === 'archive'), false);

  // Editing other fields on an archived mount keeps it archived.
  const renamed = await executors.update(mountA.id, { label: '旧分支', intent: '先归档' });
  assert.equal(renamed.archived, true);
  assert.equal(renamed.label, '旧分支');
  assert.equal(renamed.intent, '先归档');

  const restored = await executors.update(mountA.id, { archived: false });
  assert.equal(restored.archived, false);
  assert.equal(restored.archivedAt, null);
  const unarchiveEvent = service.eventsOf(a.id).find((event) => event.kind === 'unarchive');
  assert.ok(unarchiveEvent, 'manual restore leaves a timeline event');
  assert.equal(unarchiveEvent.actor, 'human');
  assert.equal(unarchiveEvent.text, '恢复「旧分支」');

  // Repeating the same state writes no duplicate archive/restore events.
  await executors.update(mountA.id, { archived: true });
  await executors.update(mountA.id, { archived: true });
  assert.equal(service.eventsOf(a.id).filter((event) => event.kind === 'archive').length, 2);

  // 移除 still deletes the mount itself, archived or not.
  assert.deepEqual(await executors.detach(mountA.id), { deleted: true });
  assert.deepEqual(executors.ofTask(a.id), []);
  assert.equal(executors.ofTask(b.id).length, 1, 'the other task mount stays');
});

test('human executors are never archived and never enter archive propagation', async () => {
  const native = { ids: ['s-old'] };
  const { service, executors } = make({ listArchivedSessionIds: () => native.ids });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 'T' });
  const human = await executors.attach(task.id, { kind: 'human', label: '小王' });
  assert.equal(human.archived, false);
  await assert.rejects(executors.update(human.id, { archived: true }), { code: 'invalid' });
  await executors.syncWorkspaceArchives();
  assert.equal(executors.ofTask(task.id)[0].archived, false);
  assert.equal(service.eventsOf(task.id).some((event) => event.kind === 'archive'), false);
});

test('DSH native archive propagates one way to every mount and new mounts start archived', async () => {
  const native = { ids: [] };
  let reads = 0;
  const { service, executors } = make({
    listArchivedSessionIds: () => {
      reads += 1;
      return native.ids;
    },
  });
  const graph = await service.createGraph({ name: 'G' });
  const a = await service.createTask({ graphId: graph.id, title: 'A' });
  const b = await service.createTask({ graphId: graph.id, title: 'B' });
  const c = await service.createTask({ graphId: graph.id, title: 'C' });
  const mountA = await executors.attach(a.id, { sessionId: 's-old' });
  const mountB = await executors.attach(b.id, { sessionId: 's-old' });
  assert.equal(mountA.archived, false);
  assert.equal(mountB.archived, false);

  // DSH archives the session: the next sync archives every mount and persists it.
  native.ids = ['s-old'];
  assert.equal(await executors.syncWorkspaceArchives(), 2);
  for (const [taskId, mountId] of [[a.id, mountA.id], [b.id, mountB.id]]) {
    const stored = service.executors.get(mountId);
    assert.equal(stored.archived, true);
    assert.equal(stored.archivedAt, 1000);
    assert.equal(executors.ofTask(taskId)[0].archived, true);
    const event = service.eventsOf(taskId).find((item) => item.kind === 'archive');
    assert.ok(event, 'auto archive leaves a timeline event');
    assert.equal(event.actor, 'system');
    assert.equal(event.refId, mountId);
    assert.match(event.text, /自动归档/);
  }
  // Repeated syncs do not duplicate writes or events.
  assert.equal(await executors.syncWorkspaceArchives(), 0);
  assert.equal(service.eventsOf(a.id).filter((event) => event.kind === 'archive').length, 1);

  // DSH unarchiving the session never restores the mount: one-way propagation.
  native.ids = [];
  assert.equal(await executors.syncWorkspaceArchives(), 0);
  assert.equal(executors.ofTask(a.id)[0].archived, true, 'canceling DSH archive keeps the executor archived');

  // A new mount on a still-natively-archived session starts archived.
  native.ids = ['s-old'];
  const mountC = await executors.attach(c.id, { sessionId: 's-old' });
  assert.equal(mountC.archived, true);
  assert.equal(mountC.archivedAt, 1000);
  assert.equal(service.eventsOf(c.id).some((event) => event.kind === 'archive' && event.actor === 'system'), true);
  const fresh = await executors.attach(c.id, { sessionId: 's-new' });
  assert.equal(fresh.archived, false, 'an unarchived session mounts active');

  // While DSH still reports the session archived, restore is refused (no bypass).
  await assert.rejects(executors.update(mountC.id, { archived: false }), { code: 'session-archived' });
  assert.equal(executors.ofTask(c.id).find((row) => row.id === mountC.id).archived, true);

  // Once DSH unarchives it, the mount stays archived until a human restores it.
  native.ids = [];
  const restored = await executors.update(mountC.id, { archived: false });
  assert.equal(restored.archived, false);
  assert.equal(restored.archivedAt, null);
  assert.ok(reads > 0, 'the DSH archive set is only read, never written');
});

test('executor reads trigger the one-way archive sync without touching the session list', async () => {
  const native = { ids: [] };
  const reads = { sessions: 0, live: 0, titles: 0, archived: 0 };
  const { service, executors } = make({
    listSessions: async () => { reads.sessions += 1; return SESSIONS; },
    listLiveSessions: async () => { reads.live += 1; return SESSIONS; },
    titlesFor: async () => { reads.titles += 1; return new Map(); },
    listArchivedSessionIds: () => { reads.archived += 1; return native.ids; },
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 'T' });
  await executors.attach(task.id, { sessionId: 's-old' });
  reads.sessions = 0;
  reads.live = 0;
  reads.titles = 0;
  reads.archived = 0;
  native.ids = ['s-old'];
  await executors.workspaceSessions(task.id);
  assert.equal(executors.ofTask(task.id)[0].archived, true, 'a picker read catches up DSH archive state');
  assert.ok(reads.archived > 0);
  // The picker's own single session-list read stays; archive sync adds none
  // and never folds titles or reads live sessions.
  assert.deepEqual({ sessions: reads.sessions, live: reads.live, titles: reads.titles }, { sessions: 1, live: 0, titles: 0 });
});

test('executor archive work adds no polling timers', async () => {
  const { readFileSync } = await import('node:fs');
  const hostFiles = ['host/executors.mjs', 'host/sidebar-today.mjs', 'host/sessionbar.mjs', 'host/routes.mjs', 'index.mjs'];
  for (const file of hostFiles) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.equal(/setInterval\s*\(/.test(source), false, `${file} adds no interval polling`);
  }
});
