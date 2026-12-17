// The route layer over a real HTTP listener. `GET /workspaces` feeds the
// 新建会话 dropdown and must stay a registry-only read: no session list, no
// title folding (issue #8's OOM path). The route is exercised through the same
// handler the web server mounts, so the JSON envelope is the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const { GoalGraphService } = await import('../host/service.mjs');
const { ExecutorService, TITLE_IDS_MAX } = await import('../host/executors.mjs');
const { createApiHandler } = await import('../host/routes.mjs');
const { fakeDomains } = await import('./fake-domain.mjs');

const WORKSPACES = [
  { id: 'ws1', title: '工作一', path: '/w1' },
  { id: 'ws2', title: '', path: '/repos/工作二' },
];

/**
 * Serve one API handler on a loopback port and GET one path.
 * @param {(service: object) => ExecutorService} makeExecutors - builds the executor service.
 * @param {string} path - path after `/goal-graph/api`.
 * @returns {Promise<{status: number, body: any}>} the response.
 */
async function get(makeExecutors, path) {
  const service = new GoalGraphService({ ...fakeDomains(), now: () => 1000 });
  const handler = createApiHandler(service, { executors: makeExecutors(service) });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const response = await fetch(`http://127.0.0.1:${port}/goal-graph/api${path}`);
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('GET /workspaces answers the registry list without reading sessions or titles', async () => {
  const reads = { sessions: 0, titles: 0 };
  const { status, body } = await get((service) => new ExecutorService(service, {
    listSessions: async () => { reads.sessions += 1; return []; },
    listWorkspaces: () => WORKSPACES,
    titlesFor: async () => { reads.titles += 1; return new Map(); },
  }), '/workspaces');
  assert.equal(status, 200);
  assert.deepEqual(body, {
    ok: true,
    data: {
      workspaces: [
        { id: 'ws1', title: '工作一', path: '/w1' },
        { id: 'ws2', title: '工作二', path: '/repos/工作二' },
      ],
    },
  });
  assert.deepEqual(reads, { sessions: 0, titles: 0 });
});

test('GET /workspaces reports an unreadable registry and still avoids the session list', async () => {
  const reads = { sessions: 0 };
  const { status, body } = await get((service) => new ExecutorService(service, {
    listSessions: async () => { reads.sessions += 1; return []; },
    listWorkspaces: () => { throw new Error('registry down'); },
    titlesFor: async () => new Map(),
  }), '/workspaces');
  assert.equal(status, 400);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'workspaces-unavailable');
  assert.match(body.message, /registry down/);
  assert.equal(reads.sessions, 0);
});

test('GET /sessions answers metadata without folding titles and marks titles pending', async () => {
  const started = Date.now();
  const { status, body } = await get((service) => new ExecutorService(service, {
    listSessions: async () => [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }],
    listWorkspaces: () => WORKSPACES,
    titlesFor: async () => { throw new Error('/sessions must not fold titles'); },
  }), '/sessions');
  assert.equal(status, 200);
  assert.equal(body.data.sessions.length, 1);
  assert.equal(body.data.sessions[0].title, '');
  assert.equal(body.data.titlesPending, true);
  // No title folding: the old route awaited the whole batch here.
  assert.ok(Date.now() - started < 1000, 'the picker route answers without the title read');
});

test('GET /sessions/titles folds only the requested batch and returns its titles', async () => {
  const seen = [];
  const { status, body } = await get((service) => new ExecutorService(service, {
    listSessions: async () => [],
    listWorkspaces: () => WORKSPACES,
    titlesFor: async (ids) => { seen.push(ids); return new Map([['a', '标题 A']]); },
  }), '/sessions/titles?ids=a,b');
  assert.equal(status, 200);
  assert.deepEqual(seen, [['a', 'b']], 'one bounded observation of the requested ids');
  assert.deepEqual(body, { ok: true, data: { titles: { a: '标题 A' }, pending: [] } });
});

test('GET /sessions/titles refuses more ids than one request may carry', async () => {
  const ids = Array.from({ length: TITLE_IDS_MAX + 1 }, (_, index) => `s${index}`).join(',');
  const { status, body } = await get((service) => new ExecutorService(service, {
    listSessions: async () => [],
    listWorkspaces: () => WORKSPACES,
    titlesFor: async () => new Map(),
  }), `/sessions/titles?ids=${ids}`);
  assert.equal(status, 400);
  assert.equal(body.error, 'invalid');
  assert.match(body.message, /最多读/);
});

test('GET /sessions/titles with no ids is an empty answer, not a read', async () => {
  let read = false;
  const { status, body } = await get((service) => new ExecutorService(service, {
    listSessions: async () => [],
    listWorkspaces: () => WORKSPACES,
    titlesFor: async () => { read = true; return new Map(); },
  }), '/sessions/titles?ids=');
  assert.equal(status, 200);
  assert.deepEqual(body.data, { titles: {}, pending: [] });
  assert.equal(read, false);
});

test('board and task detail carry current executor names while stored attach text stays unchanged', async () => {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => 1000 });
  const sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1', title: '旧名' }];
  const executors = new ExecutorService(service, {
    listSessions: async () => sessions,
    listLiveSessions: async () => sessions,
    listWorkspaces: () => WORKSPACES,
    titlesFor: async () => new Map(),
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const mount = await executors.attach(task.id, { sessionId: 's1' });
  assert.equal(mount.labelSource, 'title');
  sessions[0].title = '新名';

  const handler = createApiHandler(service, { executors });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/goal-graph/api`;
  try {
    const board = await (await fetch(`${base}/graphs/${graph.id}/board`)).json();
    assert.equal(board.ok, true);
    assert.equal(board.data.executors[0].label, '新名');
    assert.equal(board.data.executors[0].displayLabel, '新名');
    const boardAttach = board.data.events[task.id].find((event) => event.kind === 'attach');
    assert.equal(boardAttach.text, '添加「旧名」');
    assert.equal(boardAttach.displayText, '添加「新名」');

    const detail = await (await fetch(`${base}/tasks/${task.id}`)).json();
    assert.equal(detail.ok, true);
    const detailAttach = detail.data.events.find((event) => event.kind === 'attach');
    assert.equal(detailAttach.text, '添加「旧名」');
    assert.equal(detailAttach.displayText, '添加「新名」');
    assert.equal(service.eventsOf(task.id).find((event) => event.kind === 'attach').text, '添加「旧名」');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('legacy next rows stay readable through GET but have no write route', async () => {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => 1000 });
  const { FocusService } = await import('../host/focus.mjs');
  const focus = new FocusService(service, { today: () => '2026-12-01', now: () => 1000 });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: '排队的事' });
  // Simulate a row written by an earlier version; the table/schema is unchanged.
  await domains.focus.table('queue_rows').put(
    `next:${task.id}`,
    { id: `next:${task.id}`, queue: 'next', taskId: task.id, order: 1, createdAt: 1000 },
  );
  const handler = createApiHandler(service, { extras: { focus } });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/goal-graph/api`;
  const call = async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const got = await call('GET', '/next');
    assert.equal(got.status, 200);
    assert.deepEqual(got.body.data.map((row) => [row.task.title, row.order]), [['排队的事', 1]]);
    const today = await call('GET', '/today');
    assert.equal(today.status, 200);
    assert.deepEqual(today.body.next.map((row) => row.taskId), [task.id]);
    for (const [method, path, body] of [
      ['POST', '/next', { taskId: task.id }],
      ['DELETE', `/next/${task.id}`],
      ['POST', `/next/${task.id}/schedule`, { date: '2026-12-02' }],
      ['POST', `/next/${task.id}/move`, { position: 1 }],
    ]) {
      const rejected = await call(method, path, body);
      assert.equal(rejected.status, 400, `${method} ${path}`);
      assert.equal(rejected.body.ok, false);
    }
    const rows = [...domains.focus.table('queue_rows').entries()];
    assert.deepEqual(rows.map(([id, row]) => [id, row.queue, row.order]), [[`next:${task.id}`, 'next', 1]]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
