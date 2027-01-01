// v0.2 services: today, receipts, session bar, park, inbox, delegation.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { GoalGraphService } = await import('../host/service.mjs');
const { FocusService } = await import('../host/focus.mjs');
const { ReceiptService } = await import('../host/receipts.mjs');
const { SessionBar } = await import('../host/sessionbar.mjs');
const { ParkService } = await import('../host/park.mjs');
const { DelegateService, contextPack } = await import('../host/delegate.mjs');
const { ExecutorService } = await import('../host/executors.mjs');
const { buildAgentTools } = await import('../host/tools.mjs');
const { fakeDomains } = await import('./fake-domain.mjs');

const DAY = '2026-12-12';
let clock = 1_700_000_000_000;
const now = () => (clock += 1000);

function make({ day = DAY } = {}) {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now });
  service.metaTable = () => domains.days.table('meta');
  const clock = { day };
  const focus = new FocusService(service, { today: () => clock.day, now });
  service.focusService = focus;
  const receipts = new ReceiptService(service);
  const executors = new ExecutorService(service, {
    listSessions: async () => [{ sessionId: 's1', updatedAt: 5, running: true, blank: false }],
    listWorkspaces: () => [],
    titlesFor: async () => new Map([['s1', '会话一']]),
  });
  const bar = new SessionBar(service, executors, receipts);
  const park = new ParkService(service);
  return { service, focus, receipts, executors, bar, park, domains, clock };
}

async function twoTasks(service) {
  const graph = await service.createGraph({ name: 'G' });
  const a = await service.createTask({ graphId: graph.id, title: 'A' });
  const b = await service.createTask({ graphId: graph.id, title: 'B' });
  return { graph, a, b };
}

test('today is an ordered list (§4): new rows land at order 1, drag renumbers 1..n', async () => {
  const { service, focus } = make();
  const { a, b } = await twoTasks(service);
  const c = await service.createTask({ graphId: service.requireTask(a.id).graphId, title: 'C' });
  await focus.add({ taskId: a.id, intent: '推到 A' });
  await focus.add({ taskId: b.id });
  await focus.add({ taskId: c.id });
  const rows = await focus.list();
  // Every new row joins at `order = 1`; equal orders fall back to the title.
  assert.deepEqual(rows.map((row) => [row.order, row.taskId]), [[1, a.id], [1, b.id], [1, c.id]]);
  await focus.move(b.id, { position: 1 });
  const after = await focus.list();
  assert.deepEqual(after.map((row) => [row.order, row.taskId]), [[3, b.id], [2, a.id], [1, c.id]]);
  assert.equal(after[1].intent, '推到 A', "the sentence belongs to the day's slot");
  assert.equal(after.every((row) => row.pushed === false), true);
});

test('today refuses terminal tasks and duplicates', async () => {
  const { service, focus } = make();
  const { a } = await twoTasks(service);
  await focus.add({ taskId: a.id });
  await assert.rejects(focus.add({ taskId: a.id }), { code: 'duplicate' });
  await service.updateTask(a.id, { status: 'done' });
  const other = await service.createTask({ graphId: service.requireTask(a.id).graphId, title: 'D' });
  await service.updateTask(other.id, { status: 'dropped' });
  await assert.rejects(focus.add({ taskId: other.id }), { code: 'terminal' });
});

test('closing a task removes it from today', async () => {
  const { service, focus } = make();
  const { a } = await twoTasks(service);
  await focus.add({ taskId: a.id });
  await service.updateTask(a.id, { status: 'done' });
  assert.deepEqual(await focus.list(), []);
});

test('receipt makes a task 待判断; accept keeps status; close sets done', async () => {
  const { service, receipts, executors } = make();
  const { a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'running' });
  const receipt = await receipts.record(a.id, { text: '结论：做完了', actor: 'session' });
  assert.equal(receipts.pending(a.id), true);
  const accepted = await receipts.judge(a.id, { action: 'accept' });
  assert.notEqual(accepted.task.status, 'done');
  assert.equal(receipts.pending(a.id), false);
  assert.equal(executors.ofTask(a.id)[0].state, 'idle');

  await receipts.record(a.id, { text: '结论：又做完了' });
  const closed = await receipts.judge(a.id, { action: 'close' });
  assert.equal(closed.task.status, 'done');
  assert.equal(closed.task.conclusion, '结论：又做完了');
  await assert.rejects(receipts.judge(a.id, { action: 'accept' }), { code: 'no-receipt' });
});

test('judging acts on receipts only; a receipt never changes the mounted row or makes a second one', async () => {
  const { service, receipts, executors, bar } = make();
  const { a } = await twoTasks(service);
  await executors.attach(a.id, { sessionId: 's1', state: 'running' });
  let listed = await bar.list();
  assert.equal(listed.rows.length, 1);
  assert.equal(listed.rows[0].state, 'running');
  await receipts.record(a.id, { text: '结论：等我决定' });
  listed = await bar.list();
  assert.equal(listed.rows.length, 1, 'the receipt is attached to the mounted row');
  assert.equal(listed.rows[0].receipt.text, '结论：等我决定');
  assert.equal(listed.rows[0].state, 'running', 'a receipt never rewrites the stored declaration');
  assert.deepEqual(listed.receipts, [], 'no receipt-only duplicate while a mount exists');
});

test('park marks the branch and leaves statuses alone', async () => {
  const { service, park } = make();
  const graph = await service.createGraph({ name: 'G' });
  const root = await service.createTask({ graphId: graph.id, title: 'root' });
  const child = await service.createTask({ graphId: graph.id, parentId: root.id, title: 'child' });
  await park.park(root.id, { reason: '先放放' });
  assert.ok(service.requireTask(root.id).parkedAt);
  assert.equal(service.requireTask(child.id).status, 'todo');
  assert.equal(park.parkedAncestor(child.id)?.root, root.id);
  await park.unpark(root.id);
  assert.equal(park.parkedAncestor(child.id), undefined);
});

test('context pack names the task, its path, its upstream and the four receipt sections', async () => {
  const { service } = make();
  const graph = await service.createGraph({ name: '主线' });
  const root = await service.createTask({ graphId: graph.id, title: '父' });
  const up = await service.createTask({ graphId: graph.id, parentId: root.id, title: '上游' });
  const task = await service.createTask({ graphId: graph.id, parentId: root.id, title: '本任务', body: '把接口接通', acceptance: '能登录' });
  await service.addLink({ fromTaskId: task.id, toTaskId: up.id });
  await service.updateTask(up.id, { status: 'done', conclusion: '结构定了' });
  const pack = contextPack({
    task: service.requireTask(task.id),
    path: service.ancestorsOf(task.id).map((item) => item.title),
    upstream: [{ title: '上游', conclusion: '结构定了' }],
    graphName: '主线',
  });
  for (const part of ['# 任务：本任务', '路径：主线 / 父', '## 目标', '把接口接通', '## 验收', '能登录', '## 上游已完成的事', '上游：结构定了', '## 回执（结论 / 证据 / 待决策 / 下一步）']) {
    assert.ok(pack.includes(part), `missing ${part}`);
  }
});

test('delegation creates a session, sends the pack, mounts it, and writes delegate + attach', async () => {
  const { service, executors } = make();
  const { a } = await twoTasks(service);
  const calls = [];
  const controller = {
    async create(request) { calls.push(['create', request]); return { sessionId: 'session-new' }; },
    async prompt(request) { calls.push(['prompt', request]); return { accepted: true }; },
  };
  const delegate = new DelegateService(service, executors, () => controller);
  const result = await delegate.run(a.id, { label: '委托：A' });
  assert.equal(result.sessionId, 'session-new');
  assert.deepEqual(calls.map(([name]) => name), ['create', 'prompt']);
  assert.match(calls[1][1].content[0].text, /# 任务：A/);
  // Running is live state read from the session list; the mount stores no claim.
  assert.equal(executors.ofTask(a.id)[0].state, 'idle');
  const kinds = service.eventsOf(a.id).map((event) => event.kind);
  assert.ok(kinds.includes('delegate') && kinds.includes('attach'));
  assert.equal(service.requireTask(a.id).touchDays, 1);
});

test('delegation passes the chosen workspace to the Host create call, and omits the default', async () => {
  const { service, executors } = make();
  const { a } = await twoTasks(service);
  const created = [];
  const controller = {
    async create(request) {
      created.push(request);
      return { sessionId: `session-${created.length}` };
    },
    async prompt() { return { accepted: true }; },
  };
  const delegate = new DelegateService(service, executors, () => controller);
  await delegate.run(a.id, { label: '选工作区', workspaceId: 'ws1' });
  await delegate.run(a.id, { label: '用默认', workspaceId: '' });
  assert.deepEqual(created, [{ workspaceId: 'ws1' }, {}]);
  // Both mounts exist; the placement only ever reached `create`.
  assert.equal(executors.ofTask(a.id).length, 2);
});

test('agent tools move only their own mount and cannot close a task', async () => {
  const { service, focus, receipts, executors } = make();
  const { a } = await twoTasks(service);
  await focus.add({ taskId: a.id });
  const mount = await executors.attach(a.id, { sessionId: 'session-9', state: 'running' });
  const tools = Object.fromEntries(buildAgentTools({ graph: service, focus, executors, receipts }).map((tool) => [tool.name, tool]));
  assert.deepEqual(Object.keys(tools).sort(), ['focus_today_get', 'task_context_get', 'task_note', 'task_report', 'task_state_set']);

  const context = await tools.task_context_get.execute({}, { sessionId: 'session-9' });
  assert.equal(context.task.id, a.id);
  const reported = await tools.task_report.execute({ text: '结论：ok' }, { sessionId: 'session-9' });
  assert.equal(reported.ok, true);
  assert.equal(receipts.pending(a.id), true);
  const stateSet = await tools.task_state_set.execute({ state: 'waiting' }, { sessionId: 'session-9' });
  assert.equal(stateSet.state, 'waiting');
  assert.match(tools.task_state_set.description, /进行中/);
  assert.match(tools.task_state_set.description, /不决定会话主状态/);
  assert.doesNotMatch(tools.task_state_set.description, /在跑/);
  const today = await tools.focus_today_get.execute({}, { sessionId: 'session-9' });
  assert.equal(today.length, 1);
  const noted = await tools.task_note.execute({ text: '顺手记一句' }, { sessionId: 'session-9' });
  assert.equal(noted.ok, true);
  assert.equal(service.requireTask(a.id).status, 'todo', 'tools never close a task');
  const outside = await tools.task_context_get.execute({}, { sessionId: 'someone-else' });
  assert.equal(outside.error, '这个会话没有挂任务');
  assert.equal(executors.ofTask(a.id)[0].id, mount.id);
});

test('inbox tasks carry no graph until settled', async () => {
  const { service } = make();
  const item = await service.createTask({ graphId: null, title: '一个想法' });
  assert.equal(service.inboxTasks().length, 1);
  const graph = await service.createGraph({ name: 'G' });
  const settled = await service.settleTask(item.id, { graphId: graph.id });
  assert.equal(settled.graphId, graph.id);
  assert.equal(service.inboxTasks().length, 0);
  await assert.rejects(service.settleTask(item.id, { graphId: graph.id }), { code: 'already-placed' });
});
test('a receipt with nothing mounted is still reachable from the session bar', async () => {
  // HANDOFF §3.2: 有回执 → 看结果 must work even when the receipt came from the
  // human, a tool, or a session that has since been detached. It lives in the
  // separate 回执 list, never in a primary-state group.
  const { service, receipts, bar } = make();
  const { a } = await twoTasks(service);
  await receipts.record(a.id, { text: '结论：一个人补的回执' });
  const listed = await bar.list({ graphId: service.requireTask(a.id).graphId });
  assert.deepEqual(listed.rows, []);
  const row = listed.receipts.find((item) => item.taskId === a.id);
  assert.ok(row, 'the task with the receipt is in the 回执 list');
  assert.equal(row.receipt.text, '结论：一个人补的回执');
  assert.equal(row.sessionId, null);
});

test('reject needs a reason; instruct writes the answer; both mark reviewed', async () => {
  const { service, receipts } = make();
  const { a } = await twoTasks(service);
  await receipts.record(a.id, { text: '结论：跑通了' });
  await assert.rejects(receipts.judge(a.id, { action: 'reject' }), { code: 'invalid' });
  const rejected = await receipts.judge(a.id, { action: 'reject', text: '第二段没覆盖' });
  assert.notEqual(rejected.task.reviewedAt, null);
  assert.equal(rejected.task.status, 'todo');
  const answered = await receipts.record(a.id, { text: '结论：补上了第二段' });
  assert.ok(answered.id);
  await receipts.judge(a.id, { action: 'instruct', text: '再补一条失败态用例' });
  const answer = [...service.events.entries()].map(([, event]) => event).find((event) => event.kind === 'answer');
  assert.equal(answer.text, '再补一条失败态用例');
});

test('the context pack carries today\'s sentence in 你这一轮要做的', async () => {
  const { service } = make();
  const { a } = await twoTasks(service);
  const graph = service.graphs.get(service.requireTask(a.id).graphId);
  const pack = contextPack({ task: service.requireTask(a.id), path: [], upstream: [], graphName: graph.name, intent: '把联调推到能自测' });
  assert.match(pack, /你这一轮要做的[\s\S]*把联调推到能自测/);
  const plain = contextPack({ task: service.requireTask(a.id), path: [], upstream: [], graphName: graph.name });
  assert.match(plain, /把这件事推到可验收的状态/);
});

test('a task may live in the inbox (graphId null) until settled', async () => {
  const { service } = make();
  const inboxTask = await service.createTask({ graphId: null, title: '想到一个点子' });
  assert.equal(inboxTask.graphId, null);
  assert.equal(service.inboxTasks().length, 1);
  const graph = await service.createGraph({ name: 'G' });
  const settled = await service.settleTask(inboxTask.id, { graphId: graph.id });
  assert.equal(settled.graphId, graph.id);
  assert.equal(service.inboxTasks().length, 0);
});
test('a human stays out of the session bar; a receipt on that task still shows', async () => {
  const { service, receipts, executors, bar } = make();
  const { a } = await twoTasks(service);
  await executors.attach(a.id, { kind: 'human', label: '张三', note: '负责联调' });
  const empty = await bar.list({ graphId: service.requireTask(a.id).graphId });
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.receipts, []);
  await receipts.record(a.id, { text: '结论：人写的回执' });
  const listed = await bar.list({ graphId: service.requireTask(a.id).graphId });
  assert.deepEqual(listed.rows, []);
  const row = listed.receipts.find((item) => item.taskId === a.id);
  assert.ok(row, 'the receipt row is still reachable from 回执');
  assert.equal(row.sessionId, null);
});
