// Session-bar plugin data (issues #10 / #43 / #48).
//
// The host /sessionbar endpoint carries plugin-owned facts only: mount rows,
// task titles, stored executor state and pending receipts. Live four-state
// (待确认 / 进行中 / 未读 / 空闲, with failed as a red variant of 未读) is derived
// in the browser from the subscribed DSH client session catalog +
// `uiSession:sessionStatus` table. The host never groups by receipt or
// declared waiting/failed and never touches the Host session list, title
// reader or status.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { GoalGraphService } = await import('../host/service.mjs');
const { ExecutorService } = await import('../host/executors.mjs');
const { ReceiptService } = await import('../host/receipts.mjs');
const { SessionBar } = await import('../host/sessionbar.mjs');
const { DelegateService } = await import('../host/delegate.mjs');
const { fakeDomains } = await import('./fake-domain.mjs');

const T0 = 1_700_000_000_000;

/** One Host session-list row; only fields attach/summarize reads. */
const sessionRow = (sessionId, running, updatedAt = 1, extra = {}) => ({
  sessionId,
  running,
  updatedAt,
  blank: false,
  ...extra,
});

/**
 * A graph service with a mutable session list, counting every read.
 * @param {{sessions?: object[], fail?: boolean, titlesFor?: Function}} [options] - initial live list / read failure.
 * @returns {object} service, mounts, receipts, bar, live list box, calls, domains.
 */
function make({ sessions = [], fail = false, titlesFor, listArchivedSessionIds } = {}) {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => T0 });
  const live = { rows: sessions, fail };
  const calls = { sessions: 0, live: 0, titles: 0 };
  const read = async () => {
    if (live.fail) throw new Error('session list unavailable');
    return live.rows;
  };
  const executors = new ExecutorService(service, {
    listSessions: async () => { calls.sessions += 1; return read(); },
    listLiveSessions: async () => { calls.live += 1; return read(); },
    listWorkspaces: () => [],
    listArchivedSessionIds,
    titlesFor: async (ids, signal) => {
      calls.titles += 1;
      return titlesFor ? titlesFor(ids, signal) : new Map();
    },
  });
  const receipts = new ReceiptService(service);
  const bar = new SessionBar(service, executors, receipts);
  return { service, executors, receipts, bar, live, calls, domains };
}

/** A graph with task A and task B, for independent mounts. */
async function twoTasks(service, name = 'G') {
  const graph = await service.createGraph({ name });
  const a = await service.createTask({ graphId: graph.id, title: 'A' });
  const b = await service.createTask({ graphId: graph.id, title: 'B' });
  return { graph, a, b };
}

/** One mounted row of the bar. */
const rowOf = (listed, taskId) => listed.rows.find((row) => row.taskId === taskId);

test('a bar read is plugin data only and never reads the Host session list or titles', async () => {
  const { service, executors, bar, calls } = make({ sessions: [sessionRow('s1', true, 5, { title: '会话一' })] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1' });
  calls.sessions = 0;
  calls.live = 0;
  calls.titles = 0;
  const listed = await bar.list({ graphId: graph.id });
  assert.deepEqual(calls, { sessions: 0, live: 0, titles: 0 }, 'a poll never pays for a session-list or title read');
  const row = rowOf(listed, a.id);
  assert.ok(row);
  assert.equal(row.liveRunning, null, 'live running is unknown on the host and derived by the browser');
  assert.equal(row.liveExists, null);
  assert.equal(row.label, '会话一');
  assert.equal(row.displayLabel, '会话一');
  assert.equal(row.labelSource, 'title');
  assert.equal(row.state, 'idle');
  assert.equal(listed.rows.length, 1);
  assert.deepEqual(listed.receipts, []);
  assert.equal('groups' in listed, false, 'the host no longer answers with session groups');
  assert.equal('counts' in listed, false, 'the host no longer counts primary states');
});

test('stored running stays plugin data and the host never assigns a session group', async () => {
  const { service, executors, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'running' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowOf(listed, a.id);
  assert.ok(row);
  assert.equal(row.state, 'running', 'the stored declaration survives as plugin data');
  assert.equal(row.liveRunning, null);
  assert.equal(listed.groups, undefined);
  assert.equal(listed.counts, undefined);
});

test('a declared waiting/failed state never creates a waiting group on the host', async () => {
  for (const state of ['waiting', 'failed']) {
    const { service, executors, bar } = make({ sessions: [] });
    const { graph, a } = await twoTasks(service);
    await executors.attach(a.id, { sessionId: 's1', state: 'running' });
    await executors.update(executors.ofTask(a.id)[0].id, { state });
    const listed = await bar.list({ graphId: graph.id });
    const row = rowOf(listed, a.id);
    assert.ok(row);
    assert.equal(row.state, state, `${state} stays a stored declaration`);
    assert.equal(listed.groups, undefined, 'the host assigns no primary group');
    assert.deepEqual(listed.receipts, []);
  }
});

test('an unjudged receipt stays on its mounted row and never changes host grouping', async () => {
  const { service, executors, receipts, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'running' });
  await receipts.record(a.id, { text: '结论：等我判断' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowOf(listed, a.id);
  assert.ok(row);
  assert.equal(row.receipt.text, '结论：等我判断');
  assert.equal(row.state, 'running');
  assert.equal(listed.rows.length, 1, 'the receipt does not duplicate the mounted row');
  assert.deepEqual(listed.receipts, [], 'a mounted task has no receipt-only row');
  assert.equal(listed.groups, undefined);
});

test('one session on several tasks is listed per mount, not per session', async () => {
  const { service, executors, bar } = make({ sessions: [] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'waiting' });
  await executors.attach(b.id, { sessionId: 's1' });
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(listed.rows.length, 2);
  assert.equal(rowOf(listed, a.id).state, 'waiting');
  assert.equal(rowOf(listed, b.id).state, 'idle');
});

test('several sessions in one graph are listed with their own stored declarations', async () => {
  const { service, executors, bar } = make({ sessions: [] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's-run', state: 'running' });
  await executors.attach(b.id, { sessionId: 's-idle' });
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(rowOf(listed, a.id).state, 'running');
  assert.equal(rowOf(listed, b.id).state, 'idle');
  assert.equal(listed.rows.length, 2);
});

test('graphId filtering still limits the bar to one graph', async () => {
  const { service, executors, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service, 'one');
  const other = await service.createGraph({ name: 'two' });
  const c = await service.createTask({ graphId: other.id, title: 'C' });
  await executors.attach(a.id, { sessionId: 's1' });
  await executors.attach(c.id, { sessionId: 's2' });
  const only = await bar.list({ graphId: graph.id });
  assert.deepEqual(only.rows.map((row) => row.taskId), [a.id]);
  const all = await bar.list();
  assert.equal(all.rows.length, 2);
});

test('an auto label keeps the stored title on the plugin bar; the browser follows renames', async () => {
  const { service, executors, bar } = make({
    sessions: [{ sessionId: 's1', running: false, updatedAt: 1, title: '旧标题' }],
  });
  const { graph, a } = await twoTasks(service);
  const mount = await executors.attach(a.id, { sessionId: 's1' });
  assert.equal(mount.labelSource, 'title');
  assert.equal(mount.label, '旧标题');
  const stored = executors.ofTask(a.id)[0];
  const listed = await bar.list({ graphId: graph.id });
  const row = rowOf(listed, a.id);
  assert.equal(row.label, '旧标题');
  assert.equal(row.displayLabel, '旧标题');
  assert.equal(executors.ofTask(a.id)[0], stored, 'a bar read never writes the executor row');
});

test('a manual label stays pinned on the bar', async () => {
  const { service, executors, bar } = make({
    sessions: [{ sessionId: 's1', running: false, updatedAt: 1, title: '旧标题' }],
  });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', label: '我来写文档' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowOf(listed, a.id);
  assert.equal(row.label, '我来写文档');
  assert.equal(row.displayLabel, '我来写文档');
  assert.equal(row.labelSource, 'manual');
});

test('a synthetic receipt row is reachable with no mount and has no executor display name', async () => {
  const { service, receipts, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  await receipts.record(a.id, { text: '结论：完成' });
  const listed = await bar.list({ graphId: graph.id });
  assert.deepEqual(listed.rows, [], 'a receipt-only task is not a mounted session row');
  const row = listed.receipts.find((item) => item.taskId === a.id);
  assert.equal(row.id, `receipt:${a.id}`);
  assert.equal(row.label, '回执 · A');
  assert.equal(row.displayLabel, undefined);
  assert.equal(row.sessionId, null);
  assert.equal(row.liveRunning, null);
});

test('a human mount is not a bar row; a receipt on that task still shows in 回执', async () => {
  const { service, executors, receipts, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  const human = await executors.attach(a.id, { kind: 'human', label: '我', state: 'running' });
  let listed = await bar.list({ graphId: graph.id });
  assert.deepEqual(listed.rows, []);
  assert.deepEqual(listed.receipts, []);
  await receipts.record(a.id, { text: '结论：完成' });
  listed = await bar.list({ graphId: graph.id });
  assert.equal(listed.rows.length, 0);
  assert.equal(listed.receipts[0].id, `receipt:${a.id}`);
  assert.equal([...listed.rows, ...listed.receipts].some((row) => row.id === human.id), false);
});

test('rows are sorted by latest activity first', async () => {
  const { service, executors, bar } = make({
    sessions: [
      sessionRow('s-old', false, 10),
      sessionRow('s-new', false, 20),
    ],
  });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's-old' });
  await executors.attach(b.id, { sessionId: 's-new' });
  const listed = await bar.list({ graphId: graph.id });
  assert.deepEqual(listed.rows.map((row) => row.taskId), [b.id, a.id]);
});

test('a delegated session mounts idle with no stored running claim and no host live read', async () => {
  const { service, executors, bar, calls } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  const controller = {
    async create() { return { sessionId: 's-new' }; },
    async prompt() { return { accepted: true }; },
  };
  const delegate = new DelegateService(service, executors, () => controller);
  await delegate.run(a.id, { label: '委托：A' });
  assert.equal(executors.ofTask(a.id)[0].state, 'idle');
  calls.sessions = 0;
  calls.live = 0;
  calls.titles = 0;
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(listed.rows.length, 1);
  assert.equal(listed.rows[0].state, 'idle');
  assert.equal(listed.rows[0].liveRunning, null);
  assert.deepEqual(calls, { sessions: 0, live: 0, titles: 0 });
});

test('a failing Host session list does not affect the plugin bar answer', async () => {
  const { service, executors, bar, live } = make({ sessions: [sessionRow('s1', true)] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'waiting' });
  await executors.attach(b.id, { sessionId: 's1', state: 'running' });
  live.fail = true;
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(listed.rows.length, 2);
  assert.equal(rowOf(listed, a.id).state, 'waiting');
  assert.equal(rowOf(listed, b.id).state, 'running');
  assert.equal(rowOf(listed, a.id).liveRunning, null);
  assert.equal(rowOf(listed, b.id).liveRunning, null);
});


test('archived mounts stay on the bar with their real state; DSH archive propagates one way on read', async () => {
  const native = { ids: [] };
  const { service, executors, bar, calls } = make({
    sessions: [sessionRow('s1', true, 5, { title: '会话一' })],
    listArchivedSessionIds: () => native.ids,
  });
  const { graph, a, b } = await twoTasks(service);
  const mountA = await executors.attach(a.id, { sessionId: 's1' });
  const mountB = await executors.attach(b.id, { sessionId: 's1' });
  calls.sessions = 0;
  calls.live = 0;
  calls.titles = 0;

  // DSH natively archives s1: the next bar read propagates it to every mount
  // and still answers plugin-only data (no session list/title read).
  native.ids = ['s1'];
  const listed = await bar.list({ graphId: graph.id });
  const rowA = rowOf(listed, a.id);
  const rowB = rowOf(listed, b.id);
  assert.equal(rowA.archived, true);
  assert.equal(typeof rowA.archivedAt, 'number');
  assert.equal(rowB.archived, true);
  assert.equal(rowA.label, '会话一', 'archived rows keep their label and stored facts');
  assert.equal(rowA.state, 'idle');
  assert.deepEqual(calls, { sessions: 0, live: 0, titles: 0 });
  assert.equal(service.executors.get(mountA.id).archived, true, 'auto archive persisted');
  assert.equal(service.executors.get(mountB.id).archived, true);
  assert.equal(service.eventsOf(a.id).some((event) => event.kind === 'archive' && event.actor === 'system'), true);

  // Canceling the DSH archive leaves mounts archived (one way).
  native.ids = [];
  const after = await bar.list({ graphId: graph.id });
  assert.equal(rowOf(after, a.id).archived, true);
  assert.equal(rowOf(after, b.id).archived, true);

  // Manual restore touches only that one mount.
  await executors.update(mountA.id, { archived: false });
  const restored = await bar.list({ graphId: graph.id });
  assert.equal(rowOf(restored, a.id).archived, false);
  assert.equal(rowOf(restored, a.id).archivedAt, null);
  assert.equal(rowOf(restored, b.id).archived, true);
  assert.deepEqual(calls, { sessions: 0, live: 0, titles: 0 });
});
