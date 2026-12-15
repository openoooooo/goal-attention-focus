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
