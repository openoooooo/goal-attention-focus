// Host-side rules, exercised without a running DSH.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The service and executor layers do not touch zod or the storage package, so
// they load in plain Node; only `host/domains.mjs` needs the installation.
const { GoalGraphService } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/host/service.mjs');
const { ExecutorService } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/host/executors.mjs');
const { fakeDomains } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/test/fake-domain.mjs');
const { between } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/host/util.mjs');

let clock = 1_700_000_000_000;
const now = () => (clock += 1000);

function make(extra = {}) {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now, ...extra });
  return { service, domains };
}

test('sort keys insert between siblings without touching them', () => {
  const first = between(null, null);
  const last = between(first, null, 'after');
  const middle = between(first, last);
  assert.ok(first < middle && middle < last, `${first} < ${middle} < ${last}`);
  assert.ok(last.startsWith('1'), 'an appended key stays inside the head slot');
  // A key placed after an anchor sits below it; one placed before sits above it.
  const afterFirst = between(first, last, 'after');
  const beforeLast = between(first, last, 'before');
  assert.ok(first < afterFirst && afterFirst < last);
  assert.ok(first < beforeLast && beforeLast < last);
});

test('creating tasks appends siblings and records a created event', async () => {
  const { service } = make();
  const graph = await service.createGraph({ name: 'G' });
  const a = await service.createTask({ graphId: graph.id, title: 'a' });
  const b = await service.createTask({ graphId: graph.id, title: 'b' });
  assert.ok(a.sortKey < b.sortKey);
  const events = service.eventsOf(a.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'created');
});

test('cross-graph parents and links are refused', async () => {
  const { service } = make();
  const g1 = await service.createGraph({ name: 'G1' });
  const g2 = await service.createGraph({ name: 'G2' });
  const a = await service.createTask({ graphId: g1.id, title: 'a' });
  const b = await service.createTask({ graphId: g2.id, title: 'b' });
  await assert.rejects(service.createTask({ graphId: g1.id, parentId: b.id, title: 'x' }), { code: 'cross-graph' });
  await assert.rejects(service.addLink({ fromTaskId: a.id, toTaskId: b.id }), { code: 'cross-graph' });
});

test('moving a task under its own descendant is refused with the path', async () => {
  const { service } = make();
  const g = await service.createGraph({ name: 'G' });
  const root = await service.createTask({ graphId: g.id, title: 'root' });
  const child = await service.createTask({ graphId: g.id, parentId: root.id, title: 'child' });
  const grand = await service.createTask({ graphId: g.id, parentId: child.id, title: 'grand' });
  await assert.rejects(service.moveTask(root.id, { parentId: grand.id }), (error) => {
    assert.equal(error.code, 'cycle');
    assert.ok(Array.isArray(error.details.cycle));
    return true;
  });
});

test('dependency cycles are refused and the path is named', async () => {
  const { service } = make();
  const g = await service.createGraph({ name: 'G' });
  const a = await service.createTask({ graphId: g.id, title: 'A' });
  const b = await service.createTask({ graphId: g.id, title: 'B' });
  const c = await service.createTask({ graphId: g.id, title: 'C' });
  await service.addLink({ fromTaskId: a.id, toTaskId: b.id });
  await service.addLink({ fromTaskId: b.id, toTaskId: c.id });
  await assert.rejects(service.addLink({ fromTaskId: c.id, toTaskId: a.id }), (error) => {
    assert.equal(error.code, 'cycle');
    assert.deepEqual(error.details.cycle, ['A', 'B', 'C']);
    return true;
  });
  await assert.rejects(service.addLink({ fromTaskId: a.id, toTaskId: a.id }), { code: 'cycle' });
});

test('blocked follows unfinished upstream and clears when it finishes', async () => {
  const { service } = make();
  const g = await service.createGraph({ name: 'G' });
  const up = await service.createTask({ graphId: g.id, title: 'up' });
  const down = await service.createTask({ graphId: g.id, title: 'down' });
  await service.addLink({ fromTaskId: down.id, toTaskId: up.id });
  assert.equal(service.isBlocked(service.requireTask(down.id)), true);
  await service.updateTask(up.id, { status: 'done' });
  assert.equal(service.isBlocked(service.requireTask(down.id)), false);
});

test('terminal status never reverts and writes close + status events', async () => {
  const { service } = make();
  const g = await service.createGraph({ name: 'G' });
  const t = await service.createTask({ graphId: g.id, title: 't' });
  await service.updateTask(t.id, { status: 'doing' });
  await service.updateTask(t.id, { status: 'done', conclusion: '发了' });
  const record = service.requireTask(t.id);
  assert.equal(record.status, 'done');
  assert.equal(record.conclusion, '发了');
  assert.ok(record.closedAt);
  const kinds = service.eventsOf(t.id).map((event) => event.kind);
  assert.ok(kinds.includes('status') && kinds.includes('close'));
  await assert.rejects(service.updateTask(t.id, { status: 'todo' }), { code: 'terminal' });
  await assert.rejects(service.updateTask(t.id, { status: 'dropped' }), { code: 'terminal' });
});

test('executor mounts are unique per task and session, and never touch sessions', async () => {
  const { service, domains } = make();
  const g = await service.createGraph({ name: 'G' });
  const t1 = await service.createTask({ graphId: g.id, title: 't1' });
  const t2 = await service.createTask({ graphId: g.id, title: 't2' });
  const executors = new ExecutorService(service, {
    listSessions: async () => [{ sessionId: 's1', updatedAt: 5, running: true, blank: false }],
    listWorkspaces: () => [],
  });
  const e1 = await executors.attach(t1.id, { sessionId: 's1', label: '跑 t1' });
  assert.equal(e1.label, '跑 t1');
  assert.equal(e1.state, 'idle');
  await assert.rejects(executors.attach(t1.id, { sessionId: 's1' }), { code: 'duplicate' });
  const e2 = await executors.attach(t2.id, { sessionId: 's1', label: '跑 t2' });
  assert.equal(executors.ofTask(t1.id).length, 1);
  assert.equal(executors.ofTask(t2.id).length, 1);
  const updated = await executors.update(e1.id, { state: 'running' });
  assert.equal(updated.state, 'running');
  assert.equal(service.requireTask(t1.id).touchDays, 1);
  const attach = service.eventsOf(t1.id).filter((event) => event.kind === 'attach');
  assert.equal(attach.length, 1);
  await executors.detach(e1.id);
  assert.equal(executors.ofTask(t1.id).length, 0);
  assert.equal(domains.run.maps.executors.get(e2.id).state, 'idle');
});

test('touch days count distinct local days only', async () => {
  const { service } = make();
  const g = await service.createGraph({ name: 'G' });
  const t = await service.createTask({ graphId: g.id, title: 't' });
  await service.appendEvent(t.id, 'log', { text: '一', at: 1_700_000_000_000 });
  await service.appendEvent(t.id, 'log', { text: '二', at: 1_700_000_060_000 });
  await service.appendEvent(t.id, 'log', { text: '三', at: 1_700_000_120_000, });
  await service.appendEvent(t.id, 'log', { text: '四', at: 1_700_000_120_000 });
  const days = new Set(service.eventsOf(t.id).filter((e) => e.kind === 'log').map((e) => e.day));
  assert.equal(service.requireTask(t.id).touchDays, days.size);
});

test('deleting a task removes our rows only and refuses a parent', async () => {
  const { service, domains } = make();
  const g = await service.createGraph({ name: 'G' });
  const parent = await service.createTask({ graphId: g.id, title: 'p' });
  const child = await service.createTask({ graphId: g.id, parentId: parent.id, title: 'c' });
  await assert.rejects(service.deleteTask(parent.id), { code: 'has-children' });
  await service.deleteTask(child.id);
  assert.equal(domains.core.maps.tasks.has(child.id), false);
  assert.equal(domains.run.maps.events.size > 0, true);
});

test('progress counts leaves, not containers', async () => {
  const { service } = make();
  const g = await service.createGraph({ name: 'G' });
  const root = await service.createTask({ graphId: g.id, title: 'root' });
  const c1 = await service.createTask({ graphId: g.id, parentId: root.id, title: 'c1' });
  await service.createTask({ graphId: g.id, parentId: root.id, title: 'c2' });
  await service.updateTask(c1.id, { status: 'done' });
  const progress = service.progressOf(g.id);
  assert.deepEqual(progress, { done: 1, total: 2 });
});
