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

test('board and task detail return plugin-owned facts without reading sessions or titles', async () => {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => 1000 });
  const sessions = [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1', title: '旧名' }];
  const reads = { sessions: 0, live: 0, titles: 0 };
  const executors = new ExecutorService(service, {
    listSessions: async () => { reads.sessions += 1; return sessions; },
    listLiveSessions: async () => { reads.live += 1; return sessions; },
    listWorkspaces: () => WORKSPACES,
    titlesFor: async () => { reads.titles += 1; return new Map(); },
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const mount = await executors.attach(task.id, { sessionId: 's1' });
  assert.equal(mount.labelSource, 'title');
  reads.sessions = 0;
  reads.live = 0;
  reads.titles = 0;
  sessions[0].title = '新名';

  const handler = createApiHandler(service, { executors });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/goal-graph/api`;
  try {
    const board = await (await fetch(`${base}/graphs/${graph.id}/board`)).json();
    assert.equal(board.ok, true);
    assert.equal(board.data.executors[0].label, '旧名', 'the stored add-time label is returned; the client follows the rename');
    assert.equal(board.data.executors[0].labelSource, 'title');
    assert.equal(board.data.executors[0].displayLabel, undefined);
    const boardAttach = board.data.events[task.id].find((event) => event.kind === 'attach');
    assert.equal(boardAttach.text, '添加「旧名」');
    assert.equal(boardAttach.displayText, undefined);

    const detail = await (await fetch(`${base}/tasks/${task.id}`)).json();
    assert.equal(detail.ok, true);
    const detailAttach = detail.data.events.find((event) => event.kind === 'attach');
    assert.equal(detailAttach.text, '添加「旧名」');
    assert.equal(detailAttach.displayText, undefined);
    assert.equal(service.eventsOf(task.id).find((event) => event.kind === 'attach').text, '添加「旧名」');
    assert.deepEqual(reads, { sessions: 0, live: 0, titles: 0 }, 'board/detail never read the session list or titles');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('board, task detail and sessionbar never read the session list or fold titles', async () => {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => 1000 });
  const { ReceiptService } = await import('../host/receipts.mjs');
  const { SessionBar } = await import('../host/sessionbar.mjs');
  const sessions = Array.from({ length: 20 }, (_, index) => ({
    sessionId: `s${index}`, updatedAt: index + 1, running: false, blank: false, cwd: '/w1',
  }));
  let slow = false;
  const reads = { sessions: 0, live: 0, titles: 0, activeTitles: 0 };
  let maxActiveTitles = 0;
  const executors = new ExecutorService(service, {
    listSessions: async () => { reads.sessions += 1; return sessions; },
    listLiveSessions: async () => { reads.live += 1; return sessions; },
    listWorkspaces: () => WORKSPACES,
    titlesFor: async (ids, signal) => {
      reads.titles += 1;
      reads.activeTitles += 1;
      maxActiveTitles = Math.max(maxActiveTitles, reads.activeTitles);
      try {
        if (slow) {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 2000);
            signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          });
        }
        return new Map(ids.map((id) => [id, `原标题 ${id}`]));
      } finally {
        reads.activeTitles -= 1;
      }
    },
    titleBudgetMs: 120,
    liveTitleCacheTtlMs: 15_000,
  });
  const graph = await service.createGraph({ name: 'G' });
  const parent = await service.createTask({ graphId: graph.id, title: 'parent' });
  const child = await service.createTask({ graphId: graph.id, parentId: parent.id, title: 'child' });
  for (let index = 0; index < 20; index += 1) {
    await executors.attach(index < 10 ? parent.id : child.id, { sessionId: `s${index}` });
  }
  const manual = await executors.attach(child.id, { sessionId: 's0', label: '手动名' });
  assert.equal(manual.labelSource, 'manual');
  const receipts = new ReceiptService(service);
  const bar = new SessionBar(service, executors, receipts);
  const handler = createApiHandler(service, { executors, extras: { bar } });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/goal-graph/api`;
  const timed = async (path) => {
    const started = Date.now();
    const response = await fetch(`${base}${path}`);
    return { status: response.status, json: await response.json(), ms: Date.now() - started };
  };
  try {
    slow = true;
    reads.sessions = 0;
    reads.live = 0;
    reads.titles = 0;
    maxActiveTitles = 0;

    const board = await timed(`/graphs/${graph.id}/board`);
    assert.equal(board.status, 200);
    assert.ok(board.ms < 500, `board answered in ${board.ms} ms`);
    assert.equal(board.json.data.executors.length, 21);
    assert.equal(board.json.data.executors.find((row) => row.id === manual.id).label, '手动名');

    const detail = await timed(`/tasks/${parent.id}`);
    assert.equal(detail.status, 200);
    assert.ok(detail.ms < 500, `task detail answered in ${detail.ms} ms`);
    assert.ok(detail.json.data.events.some((event) => event.kind === 'attach'));

    const sessionbar = await timed(`/sessionbar?graphId=${graph.id}`);
    assert.equal(sessionbar.status, 200);
    assert.ok(sessionbar.ms < 500, `sessionbar answered in ${sessionbar.ms} ms`);
    const barRows = [...sessionbar.json.data.rows, ...sessionbar.json.data.receipts];
    assert.equal(barRows.length, 21);
    assert.equal(sessionbar.json.data.groups, undefined, 'the host no longer groups sessions');
    assert.equal(barRows.find((row) => row.id === manual.id).label, '手动名');
    assert.equal(barRows.every((row) => row.liveRunning === null), true, 'live running is client-derived');
    assert.deepEqual(reads, { sessions: 0, live: 0, titles: 0, activeTitles: 0 },
      'board, task detail and sessionbar never touch the session list or title reader');

    // Repeated polls stay free of Host session-list/title work.
    for (let index = 0; index < 5; index += 1) {
      const polled = await timed(`/sessionbar?graphId=${graph.id}`);
      assert.equal(polled.status, 200);
      assert.ok(polled.ms < 500);
    }
    await executors.waitForLiveTitleRefresh();
    assert.deepEqual(reads, { sessions: 0, live: 0, titles: 0, activeTitles: 0 });
    assert.equal(maxActiveTitles, 0, 'no background title read was scheduled');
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


test('PATCH /executors/:id archives and restores one mount over HTTP, leaving detach intact', async () => {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => 1000 });
  const executors = new ExecutorService(service, {
    listSessions: async () => [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }],
    listWorkspaces: () => WORKSPACES,
    titlesFor: async () => new Map(),
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const mount = await executors.attach(task.id, { sessionId: 's1' });
  const handler = createApiHandler(service, { executors });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/goal-graph/api`;
  const patch = async (body) => {
    const response = await fetch(`${base}/executors/${mount.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const archived = await patch({ archived: true });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.ok, true);
    assert.equal(archived.body.data.archived, true);
    assert.equal(typeof archived.body.data.archivedAt, 'number');
    assert.equal(service.executors.get(mount.id).archived, true);
    const restored = await patch({ archived: false });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.data.archived, false);
    assert.equal(restored.body.data.archivedAt, null);
    const attached = await (await fetch(`${base}/graphs/${graph.id}/board`)).json();
    assert.equal(attached.data.executors[0].archived, false);
    // DELETE still detaches the mount as before.
    const removed = await fetch(`${base}/executors/${mount.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    assert.equal((await removed.json()).data.deleted, true);
    assert.deepEqual(executors.ofTask(task.id), []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('board and task detail reads propagate DSH native archive to executor mounts', async () => {
  const native = { ids: [] };
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => 1000 });
  const executors = new ExecutorService(service, {
    listSessions: async () => [{ sessionId: 's1', updatedAt: 1, running: false, blank: false, cwd: '/w1' }],
    listWorkspaces: () => WORKSPACES,
    listArchivedSessionIds: () => native.ids,
    titlesFor: async () => new Map(),
  });
  const graph = await service.createGraph({ name: 'G' });
  const task = await service.createTask({ graphId: graph.id, title: 't' });
  const mount = await executors.attach(task.id, { sessionId: 's1' });
  native.ids = ['s1'];
  const handler = createApiHandler(service, { executors });
  const server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/goal-graph/api`;
  try {
    const board = await (await fetch(`${base}/graphs/${graph.id}/board`)).json();
    assert.equal(board.data.executors.find((row) => row.id === mount.id).archived, true);
    assert.ok(board.data.events[task.id].some((event) => event.kind === 'archive' && event.actor === 'system'));
    // Unarchiving in DSH and re-reading the task detail keeps the mount archived.
    native.ids = [];
    const detail = await (await fetch(`${base}/tasks/${task.id}`)).json();
    assert.equal(detail.data.events.filter((event) => event.kind === 'archive').length, 1);
    assert.equal(service.executors.get(mount.id).archived, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
