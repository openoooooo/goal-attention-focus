// Session-bar grouping over the Host's live session list (issue #10).
//
// The bar is derived at read time: `running` comes from the Host session list,
// while a receipt or a declared waiting/failed still wins. These tests use a
// mutable fake list so every transition (start, stop, delete, throw) is a real
// read of the same bar, exactly like the client's refresh loop does.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { GoalGraphService } = await import('../host/service.mjs');
const { ExecutorService } = await import('../host/executors.mjs');
const { ReceiptService } = await import('../host/receipts.mjs');
const { SessionBar } = await import('../host/sessionbar.mjs');
const { DelegateService } = await import('../host/delegate.mjs');
const { fakeDomains } = await import('./fake-domain.mjs');

const T0 = 1_700_000_000_000;

/** One Host session-list row; only the fields the bar reads. */
const sessionRow = (sessionId, running, updatedAt = 1) => ({
  sessionId,
  running,
  updatedAt,
  blank: false,
});

/**
 * A graph service with a mutable live session list.
 * @param {{sessions?: object[], fail?: boolean}} [options] - initial live list / read failure.
 * @returns {object} service, mounts, receipts, bar, live list box, domains.
 */
function make({ sessions = [], fail = false, titlesFor, liveTitleCacheTtlMs, now, titleBudgetMs } = {}) {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => T0 });
  const live = { rows: sessions, fail };
  const calls = { live: 0, titles: 0 };
  const read = async () => {
    if (live.fail) throw new Error('session list unavailable');
    return live.rows;
  };
  const executors = new ExecutorService(service, {
    listSessions: read,
    // Counted separately: the bar may only pay for a live read when a session is mounted.
    listLiveSessions: async () => { calls.live += 1; return read(); },
    listWorkspaces: () => [],
    titlesFor: async (ids, signal) => {
      calls.titles += 1;
      return titlesFor ? titlesFor(ids, signal) : new Map();
    },
    liveTitleCacheTtlMs,
    titleBudgetMs,
    now,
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

test('a session already running shows 在跑 as soon as it is mounted, with no state passed', async () => {
  const { service, executors, bar, live } = make({ sessions: [sessionRow('s1', true)] });
  const { graph, a } = await twoTasks(service);
  const mount = await executors.attach(a.id, { sessionId: 's1' });
  // The mount itself claims nothing: running is live, not written.
  assert.equal(mount.state, 'idle');
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'running', a.id);
  assert.ok(row, 'the running group holds the mount');
  assert.equal(row.liveRunning, true);
  assert.equal(row.liveExists, true);
  assert.equal(row.state, 'idle', 'the persisted state is kept as-is');
  assert.equal(listed.counts.running, 1);
  assert.equal(listed.counts.idle, 0);
  assert.equal(live.rows.length, 1);
});

test('a session that is not running is 空闲', async () => {
  const { service, executors, bar } = make({ sessions: [sessionRow('s1', false)] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'idle', a.id);
  assert.ok(row);
  assert.equal(row.liveRunning, false);
  assert.equal(row.liveExists, true);
  assert.equal(listed.counts.running, 0);
});

test('the same mount moves 空闲 → 在跑 → 空闲 on later reads, without a write', async () => {
  const { service, executors, bar, live } = make({ sessions: [sessionRow('s1', false)] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1' });
  const before = executors.ofTask(a.id)[0];
  assert.equal((await bar.list({ graphId: graph.id })).counts.idle, 1);

  // A message starts the turn (what the browser's refresh loop then reads).
  live.rows = [sessionRow('s1', true, 2)];
  const started = await bar.list({ graphId: graph.id });
  assert.equal(started.counts.running, 1);
  assert.equal(started.counts.idle, 0);

  // The turn ends: the row must fall back to 空闲, not stay 在跑.
  live.rows = [sessionRow('s1', false, 3)];
  const stopped = await bar.list({ graphId: graph.id });
  assert.equal(stopped.counts.running, 0);
  assert.equal(stopped.counts.idle, 1);
  // Read-time derivation never rewrites the mount (no write storm on polling).
  assert.equal(executors.ofTask(a.id)[0], before);
});

test('a delegated session runs, then falls back to 空闲 without a stored running state', async () => {
  const { service, executors, bar, live } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  const controller = {
    async create() { return { sessionId: 's-new' }; },
    async prompt() { return { accepted: true }; },
  };
  const delegate = new DelegateService(service, executors, () => controller);
  await delegate.run(a.id, { label: '委托：A' });
  // No `state: 'running'` residue: the bar reads the live list instead.
  assert.equal(executors.ofTask(a.id)[0].state, 'idle');
  assert.equal((await bar.list({ graphId: graph.id })).counts.idle, 1);

  live.rows = [sessionRow('s-new', true, 2)];
  assert.equal((await bar.list({ graphId: graph.id })).counts.running, 1);

  live.rows = [sessionRow('s-new', false, 3)];
  const done = await bar.list({ graphId: graph.id });
  assert.equal(done.counts.running, 0);
  assert.equal(done.counts.idle, 1);
  assert.equal(executors.ofTask(a.id)[0].state, 'idle');
});

test('a declared waiting/failed state is not overridden by a running session', async () => {
  for (const state of ['waiting', 'failed']) {
    const { service, executors, bar } = make({ sessions: [sessionRow('s1', true)] });
    const { graph, a } = await twoTasks(service);
    await executors.attach(a.id, { sessionId: 's1', state });
    const listed = await bar.list({ graphId: graph.id });
    const row = rowIn(listed, 'waiting', a.id);
    assert.ok(row, `${state} stays in 等你`);
    assert.equal(row.liveRunning, true);
    assert.equal(listed.counts.running, 0);
    assert.equal(listed.counts.waiting, 1);
  }
});

test('an unjudged receipt wins even while the session runs, and is never also 在跑', async () => {
  const { service, executors, receipts, bar } = make({ sessions: [sessionRow('s1', true)] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1' });
  await receipts.record(a.id, { text: '结论：等我判断' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'waiting', a.id);
  assert.ok(row);
  assert.equal(row.receipt.text, '结论：等我判断');
  assert.equal(row.liveRunning, true);
  assert.equal(listed.counts.waiting, 1);
  assert.equal(listed.counts.running, 0);
  assert.equal(listed.groups.running.some((item) => item.taskId === a.id), false);
});

test('one session on several tasks is judged per mount, not per session', async () => {
  const { service, executors, bar } = make({ sessions: [sessionRow('s1', true)] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'waiting' });
  await executors.attach(b.id, { sessionId: 's1' });
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(rowIn(listed, 'waiting', a.id).liveRunning, true);
  assert.equal(rowIn(listed, 'running', b.id).liveRunning, true);
  assert.equal(listed.counts.waiting, 1);
  assert.equal(listed.counts.running, 1);
});

test('several sessions in one graph are judged by each one\'s own live state', async () => {
  const { service, executors, bar } = make({ sessions: [sessionRow('s-run', true), sessionRow('s-idle', false)] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's-run' });
  await executors.attach(b.id, { sessionId: 's-idle' });
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(rowIn(listed, 'running', a.id).liveRunning, true);
  assert.equal(rowIn(listed, 'idle', b.id).liveRunning, false);
  assert.equal(listed.counts.running, 1);
  assert.equal(listed.counts.idle, 1);
});

test('a session that is gone from the live list is 空闲, never an error or a stuck 在跑', async () => {
  const { service, executors, bar, live } = make({ sessions: [sessionRow('s1', true)] });
  const { graph, a } = await twoTasks(service);
  // A legacy mount that stored running (the old delegate wrote this).
  await executors.attach(a.id, { sessionId: 's1', state: 'running' });
  live.rows = [];
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'idle', a.id);
  assert.ok(row);
  assert.equal(row.liveRunning, false);
  assert.equal(row.liveExists, false);
  assert.equal(listed.counts.running, 0);
});

test('graphId filtering still limits the live-derived bar to one graph', async () => {
  const { service, executors, bar } = make({ sessions: [sessionRow('s1', false), sessionRow('s2', true)] });
  const { graph, a } = await twoTasks(service, 'one');
  const other = await service.createGraph({ name: 'two' });
  const c = await service.createTask({ graphId: other.id, title: 'C' });
  await executors.attach(a.id, { sessionId: 's1' });
  await executors.attach(c.id, { sessionId: 's2' });
  const only = await bar.list({ graphId: graph.id });
  assert.deepEqual(only.groups.idle.map((row) => row.taskId), [a.id]);
  assert.equal(only.groups.running.length, 0);
  const all = await bar.list();
  assert.equal(all.counts.idle + all.counts.running, 2);
});

test('a failed live read falls back to the stored state instead of throwing (the route still answers 200)', async () => {
  const { service, executors, bar, live } = make({ sessions: [sessionRow('s1', true)] });
  const { graph, a, b } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'waiting' });
  await executors.attach(b.id, { sessionId: 's1', state: 'running' });
  live.fail = true;

  // `/sessionbar` only wraps this call, so a resolved list is a 200 with the
  // old grouping; a throw here is the only way the route could answer 500.
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(listed.counts.waiting, 1);
  assert.equal(listed.counts.running, 1, 'the old stored running state is the fallback');
  assert.equal(rowIn(listed, 'running', b.id).liveRunning, null, 'unknown, not false');
  assert.equal(rowIn(listed, 'running', b.id).liveExists, null);
  // The bar does not blank out either: the row is still there with its label.
  assert.equal(rowIn(listed, 'waiting', a.id).taskId, a.id);
});

test('an empty or human-only bar does not pay for a live session-list read', async () => {
  const { service, executors, bar, calls } = make();
  const { graph, a } = await twoTasks(service);
  calls.live = 0;
  // Nothing mounted at all.
  assert.equal((await bar.list({ graphId: graph.id })).counts.idle, 0);
  assert.equal(calls.live, 0);
  // A human mount has no session row to look up, and the bar does not list a
  // human at all: it is a name on the task, not a conversation.
  await executors.attach(a.id, { kind: 'human', label: '我', state: 'running' });
  const listed = await bar.list({ graphId: graph.id });
  assert.equal(calls.live, 0);
  assert.equal(listed.counts.running, 0);
  assert.deepEqual(listed.counts, { waiting: 0, running: 0, idle: 0 });
  assert.deepEqual(Object.values(listed.groups).flat(), []);
});

test('bar rows show the current session title for auto labels without rewriting the mount', async () => {
  const { service, executors, bar, live } = make({
    sessions: [{ sessionId: 's1', running: false, updatedAt: 1, title: '旧标题' }],
  });
  const { graph, a } = await twoTasks(service);
  const mount = await executors.attach(a.id, { sessionId: 's1' });
  assert.equal(mount.labelSource, 'title');
  assert.equal(mount.label, '旧标题');
  const stored = executors.ofTask(a.id)[0];

  live.rows = [{ sessionId: 's1', running: false, updatedAt: 2, title: '头脑风暴技能优化' }];
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'idle', a.id);
  assert.equal(row.label, '头脑风暴技能优化');
  assert.equal(row.displayLabel, '头脑风暴技能优化');
  assert.equal(executors.ofTask(a.id)[0], stored, 'polling never writes the executor row');
});

test('the bar follows a rename supplied only by the bounded title reader after the cache TTL', async () => {
  let clock = 1000;
  let title = '旧名';
  const { service, executors, bar, calls } = make({
    sessions: [{ sessionId: 's1', running: false, updatedAt: 1 }],
    titlesFor: async (ids) => new Map(ids.map((id) => [id, title])),
    now: () => clock,
    liveTitleCacheTtlMs: 10_000,
  });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1' });
  // The first bar read returns the stored label and fills the live cache in
  // the background; the next poll sees the cached title.
  assert.equal(rowIn(await bar.list({ graphId: graph.id }), 'idle', a.id).label, '旧名');
  await executors.waitForLiveTitleRefresh();
  assert.equal(rowIn(await bar.list({ graphId: graph.id }), 'idle', a.id).label, '旧名');
  const readsBefore = calls.titles;

  // A rename inside the TTL keeps the cached title and starts no read.
  title = '新名';
  clock += 4_000;
  assert.equal(rowIn(await bar.list({ graphId: graph.id }), 'idle', a.id).label, '旧名');
  assert.equal(calls.titles, readsBefore, 'polling within the TTL does not reread titles');

  // Past the TTL the stale title answers while one refresh runs; the next
  // poll after it settled shows the rename.
  clock += 8_000;
  assert.equal(rowIn(await bar.list({ graphId: graph.id }), 'idle', a.id).label, '旧名');
  assert.equal(calls.titles, readsBefore + 1, 'expiry starts exactly one background read');
  await executors.waitForLiveTitleRefresh();
  assert.equal(rowIn(await bar.list({ graphId: graph.id }), 'idle', a.id).label, '新名');
});

test('a manual label stays on the bar through a rename', async () => {
  const { service, executors, bar, live } = make({
    sessions: [{ sessionId: 's1', running: false, updatedAt: 1, title: '旧标题' }],
  });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', label: '我来写文档' });
  live.rows = [{ sessionId: 's1', running: false, updatedAt: 2, title: '新标题' }];
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'idle', a.id);
  assert.equal(row.label, '我来写文档');
  assert.equal(row.displayLabel, '我来写文档');
});

test('the bar keeps the stored label when the session is orphaned or its title read fails', async () => {
  for (const mode of ['orphaned', 'title-fails', 'empty-title', 'list-fails']) {
    const failTitle = mode === 'title-fails';
    const { service, executors, bar, live } = make({
      sessions: [{ sessionId: 's1', running: false, updatedAt: 1, title: '旧标题' }],
      titlesFor: async () => {
        if (failTitle) throw new Error('title corpus unavailable');
        return new Map();
      },
    });
    const { graph, a } = await twoTasks(service);
    await executors.attach(a.id, { sessionId: 's1' });
    if (mode === 'orphaned') live.rows = [];
    if (mode === 'list-fails') live.fail = true;
    if (mode === 'empty-title' || mode === 'title-fails') {
      live.rows = [{ sessionId: 's1', running: false, updatedAt: 2, title: '   ' }];
    }
    const listed = await bar.list({ graphId: graph.id });
    const row = listed.groups.idle.find((item) => item.taskId === a.id);
    assert.equal(row?.label, '旧标题', mode);
    assert.equal(row?.displayLabel, '旧标题', mode);
  }
});

test('a synthetic receipt row is not decorated with an executor name', async () => {
  const { service, receipts, bar } = make({ sessions: [] });
  const { graph, a } = await twoTasks(service);
  await receipts.record(a.id, { text: '结论：完成' });
  const listed = await bar.list({ graphId: graph.id });
  const row = rowIn(listed, 'waiting', a.id);
  assert.equal(row.id, `receipt:${a.id}`);
  assert.equal(row.label, '回执 · A');
  assert.equal(row.displayLabel, undefined);
});

test('a row without a running flag keeps the old state meaning, while a human mount is not a bar row', async () => {
  const { service, executors, bar } = make({ sessions: [{ sessionId: 's1', updatedAt: 1 }] });
  const { graph, a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1' });
  const sessionListed = await bar.list({ graphId: graph.id });
  assert.equal(rowIn(sessionListed, 'idle', a.id).liveRunning, false);

  // A human mount has no session; it also has no row of its own. The session
  // mount already on the task still groups by its live flag.
  const human = await executors.attach(a.id, { kind: 'human', label: '我', state: 'running' });
  const humanListed = await bar.list({ graphId: graph.id });
  assert.equal(rowIn(humanListed, 'running', a.id), undefined, 'a human is not a bar row');
  assert.equal([...Object.values(humanListed.groups).flat()].some((row) => row.id === human.id), false);
  assert.equal(rowIn(humanListed, 'idle', a.id).liveRunning, false, 'the session row is still there');
  assert.equal(humanListed.counts.running, 0);
  assert.equal(humanListed.counts.idle, 1);
});
