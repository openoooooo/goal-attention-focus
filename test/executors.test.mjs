// Executor picker and mount rules, without a running DSH.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { GoalGraphService } = await import('../host/service.mjs');
const { ExecutorService } = await import('../host/executors.mjs');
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
    listWorkspaces: overrides.listWorkspaces ?? (() => WORKSPACES),
    titlesFor: overrides.titlesFor ?? (async (ids) => new Map(ids.filter((id) => TITLES.has(id)).map((id) => [id, TITLES.get(id)]))),
  });
  return { service, executors };
}

test('picker lists every session, newest first, with workspace titles', async () => {
  const { executors } = make();
  const { sessions: rows, workspaces } = await executors.workspaceSessions();
  assert.deepEqual(rows.map((row) => row.sessionId), ['s-new', 's-blank', 's-old']);
  assert.equal(rows[0].title, '真实会话 1');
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
