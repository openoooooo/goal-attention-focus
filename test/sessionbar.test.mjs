// Session-bar plugin data (issues #10 / #43).
//
// The host /sessionbar endpoint now carries plugin-owned facts only: mounts,
// task titles, pending receipts and the stored fallback state. Live running,
// unread/failed and current session titles are derived in the browser from the
// subscribed DSH client session catalog + `uiSession:sessionStatus` table, so a
// bar read must never touch the Host session list or title reader.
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
function make({ sessions = [], fail = false, titlesFor } = {}) {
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

/** The bar row of one task in one group. */
const rowIn = (listed, group, taskId) => listed.groups[group].find((row) => row.taskId === taskId);

test('a bar read is plugin data only and never reads the Host session list or titles', async () => {
  const { service, executors, bar, calls } = make({ sessions: [sessionRow('s1', true, 5, { title: '会话一' })] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1' });
  calls.sessions = 0;
  calls.live = 0;
  calls.titles = 0;
  const listed = await bar.list({ graphId: graph.id });
  assert.deepEqual(calls, { sessions: 0, live: 0, titles: 0 }, 'a poll never pays for a session-list or title read');
  const row = rowIn(listed, 'idle', a.id);
  assert.ok(row);
  assert.equal(row.liveRunning, null, 'live running is unknown on the host and derived by the browser');
  assert.equal(row.liveExists, null);
  assert.equal(row.label, '会话一');
  assert.equal(row.displayLabel, '会话一');
  assert.equal(row.labelSource, 'title');
  assert.equal(row.state, 'idle');
});

test('stored running is the fallback running group when no live state is known', async () => {
  const { service, executors, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'running' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'running', a.id);
  assert.ok(row);
  assert.equal(row.liveRunning, null);
  assert.equal(listed.counts.running, 1);
  assert.equal(listed.counts.idle, 0);
});

test('a declared waiting/failed state stays 等你 and outranks stored running', async () => {
  for (const state of ['waiting', 'failed']) {
    const { service, executors, bar } = make({ sessions: [] });
    const { graph, a } = await twoTasks(service);
    await executors.attach(a.id, { sessionId: 's1', state: 'running' });
    await executors.update(executors.ofTask(a.id)[0].id, { state });
    const listed = await bar.list({ graphId: graph.id });
    assert.ok(rowIn(listed, 'waiting', a.id), `${state} is in 等你`);
    assert.equal(listed.counts.running, 0);
  }
});

test('an unjudged receipt wins over the stored state and is never also 在跑', async () => {
  const { service, executors, receipts, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'running' });
  await receipts.record(a.id, { text: '结论：等我判断' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'waiting', a.id);
  assert.ok(row);
  assert.equal(row.receipt.text, '结论：等我判断');
  assert.equal(listed.counts.waiting, 1);
  assert.equal(listed.counts.running, 0);
  assert.equal(listed.groups.running.some((item) => item.taskId === a.id), false);
});

test('one session on several tasks is listed per mount, not per session', async () => {
  const { service, executors, bar } = make({ sessions: [] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'waiting' });
  await executors.attach(b.id, { sessionId: 's1' });
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(rowIn(listed, 'waiting', a.id).taskId, a.id);
  assert.equal(rowIn(listed, 'idle', b.id).taskId, b.id);
  assert.equal(listed.counts.waiting, 1);
  assert.equal(listed.counts.idle, 1);
});

test('several sessions in one graph are listed with their own stored fallback state', async () => {
  const { service, executors, bar } = make({ sessions: [] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's-run', state: 'running' });
  await executors.attach(b.id, { sessionId: 's-idle' });
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(rowIn(listed, 'running', a.id).taskId, a.id);
  assert.equal(rowIn(listed, 'idle', b.id).taskId, b.id);
  assert.equal(listed.counts.running, 1);
  assert.equal(listed.counts.idle, 1);
});

test('graphId filtering still limits the bar to one graph', async () => {
  const { service, executors, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service, 'one');
  const other = await service.createGraph({ name: 'two' });
  const c = await service.createTask({ graphId: other.id, title: 'C' });
  await executors.attach(a.id, { sessionId: 's1' });
  await executors.attach(c.id, { sessionId: 's2' });
  const only = await bar.list({ graphId: graph.id });
  assert.deepEqual(only.groups.idle.map((row) => row.taskId), [a.id]);
  const all = await bar.list();
  assert.equal(all.counts.idle + all.counts.running, 2);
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
  const row = rowIn(listed, 'idle', a.id);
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
  const row = rowIn(listed, 'idle', a.id);
  assert.equal(row.label, '我来写文档');
  assert.equal(row.displayLabel, '我来写文档');
  assert.equal(row.labelSource, 'manual');
});

test('a synthetic receipt row is reachable with no mount and has no executor display name', async () => {
  const { service, receipts, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  await receipts.record(a.id, { text: '结论：完成' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'waiting', a.id);
  assert.equal(row.id, `receipt:${a.id}`);
  assert.equal(row.label, '回执 · A');
  assert.equal(row.displayLabel, undefined);
  assert.equal(row.sessionId, null);
  assert.equal(row.liveRunning, null);
});

test('a human mount is not a bar row; a receipt on that task still shows', async () => {
  const { service, executors, receipts, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  const human = await executors.attach(a.id, { kind: 'human', label: '我', state: 'running' });
  let listed = await bar.list({ graphId: graph.id });
  assert.deepEqual(listed.counts, { waiting: 0, running: 0, idle: 0 });
  assert.deepEqual(Object.values(listed.groups).flat(), []);
  await receipts.record(a.id, { text: '结论：完成' });
  listed = await bar.list({ graphId: graph.id });
  assert.equal(rowIn(listed, 'waiting', a.id).id, `receipt:${a.id}`);
  assert.equal([...Object.values(listed.groups).flat()].some((row) => row.id === human.id), false);
});

test('each group is sorted by latest activity first', async () => {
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
  assert.deepEqual(listed.groups.idle.map((row) => row.taskId), [b.id, a.id]);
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
  assert.equal(listed.counts.idle, 1);
  assert.equal(listed.counts.running, 0);
  assert.equal(rowIn(listed, 'idle', a.id).liveRunning, null);
  assert.deepEqual(calls, { sessions: 0, live: 0, titles: 0 });
});

test('a failing Host session list does not affect the plugin bar answer', async () => {
  const { service, executors, bar, live } = make({ sessions: [sessionRow('s1', true)] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'waiting' });
  await executors.attach(b.id, { sessionId: 's1', state: 'running' });
  live.fail = true;
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(listed.counts.waiting, 1);
  assert.equal(listed.counts.running, 1, 'the stored fallback answers');
  assert.equal(rowIn(listed, 'waiting', a.id).liveRunning, null);
  assert.equal(rowIn(listed, 'running', b.id).liveRunning, null);
});
