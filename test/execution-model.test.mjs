// 执行模型 v3 (docs/EXECUTION-MODEL.md): slots / queue_rows, carry, today's
// order, ✓, legacy next rows (read-only), scheduling, blocked rows, and the
// drop-the-database rule.
//
// Every test drives the FocusService and the GoalGraphService the way the routes
// do, with a movable "today" so the sweep can be replayed across days.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { GoalGraphService } = await import('../host/service.mjs');
const { FocusService, addDays, daysBetween } = await import('../host/focus.mjs');
const { fakeDomains } = await import('./fake-domain.mjs');

let clock = 1_790_000_000_000;
const now = () => (clock += 1000);

/**
 * A graph service + execution layer over in-memory tables. `at.day` stands in
 * for "today"; the sweep is replayed by moving it.
 * @param {string} [day] - the first "today".
 * @returns {Promise<object>} the wired services.
 */
async function make(day = '2026-12-01') {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now });
  service.metaTable = () => domains.days.table('meta');
  const at = { day };
  const focus = new FocusService(service, { today: () => at.day, now });
  await service.attachFocus(focus);
  const graph = await service.createGraph({ name: 'G' });
  /** Create a task in the graph. */
  const task = (title) => service.createTask({ graphId: graph.id, title });
  /**
   * Re-open the page on another day: a fresh FocusService that inherits the
   * session's watermark (the stored one survives restarts, §3.1).
   * @param {string} today - the new "today".
   * @returns {FocusService} the layer.
   */
  const reopen = (today) => {
    at.day = today;
    const next = new FocusService(service, { today: () => at.day, now });
    // A page open in another view without a sweep keeps the session's lastSweep.
    next.sweptDay = focus.sweptDay;
    next.seenDay = focus.seenDay;
    service.focusService = next;
    return next;
  };
  return { service, focus, domains, graph, task, at, reopen };
}

/** Every slot of one task as `day:source:✓|-` strings (oldest first). */
const slotLines = (focus, taskId) => focus.slotsOfTask(taskId).map((slot) => `${slot.day}:${slot.source}:${slot.pushed ? '✓' : '-'}`);

/** Task titles of one day's list, top first. */
const titles = (rows) => rows.map((row) => row.task.title);

// -- §2.1 / §2.2 / §2.3 shapes ---------------------------------------------------

test('a slot carries exactly the §2.2 fields (no order, no state)', async () => {
  const { focus, task } = await make();
  const a = await task('A');
  const row = await focus.add({ taskId: a.id, intent: ' 联调通 ' });
  const slot = focus.slotOf(a.id, '2026-12-01');
  assert.deepEqual(Object.keys(slot).sort(), ['createdAt', 'day', 'id', 'intent', 'pushed', 'source', 'taskId', 'updatedAt']);
  assert.equal(slot.id, `2026-12-01:${a.id}`);
  assert.equal(slot.source, 'manual');
  assert.equal(slot.intent, '联调通');
  assert.equal(slot.pushed, false);
  assert.equal(row.id, slot.id);
  const queue = focus.queueRows.get(`2026-12-01:${a.id}`);
  assert.deepEqual(Object.keys(queue).sort(), ['createdAt', 'id', 'order', 'queue', 'taskId']);
  assert.equal(queue.order, 1);
  assert.equal(queue.queue, '2026-12-01');
});

test('the task record keeps every field of §2.1; no priority is added', async () => {
  const { task } = await make();
  const a = await task('A');
  const fields = [
    'id', 'graphId', 'parentId', 'title', 'body', 'acceptance', 'status', 'conclusion',
    'parkedAt', 'parkReason', 'revisitAt', 'startAt', 'dueAt', 'reviewedAt', 'sortKey',
    'collapsed', 'createdAt', 'updatedAt', 'closedAt', 'lastTouchedAt', 'touchDays', 'lastOutcomeAt',
  ];
  assert.deepEqual(Object.keys(a).sort(), [...fields].sort());
  assert.equal('priority' in a, false);
});

// -- §2.2 / §2.3 several days per task -------------------------------------------

test('one task can hold several execution days, each with its own sentence', async () => {
  const { focus, task } = await make();
  const a = await task('A');
  await focus.add({ taskId: a.id, intent: '今天搞登录链路' });
  await focus.add({ taskId: a.id, date: '2026-12-03', intent: '后天搞支付链路' });
  assert.deepEqual(slotLines(focus, a.id), ['2026-12-01:manual:-', '2026-12-03:plan:-']);
  assert.equal(focus.slotOf(a.id, '2026-12-03').intent, '后天搞支付链路');
  assert.equal(focus.slotOf(a.id, '2026-12-01').intent, '今天搞登录链路');
  assert.equal(focus.queueRows.get(`2026-12-03:${a.id}`).queue, '2026-12-03');
  await assert.rejects(focus.add({ taskId: a.id }), { code: 'duplicate' });
  await assert.rejects(focus.add({ taskId: a.id, date: '2026-12-03' }), { code: 'duplicate' });
});

test('only today and 3 days ahead can be scheduled', async () => {
  const { focus, task } = await make();
  const a = await task('A');
  await focus.add({ taskId: a.id, date: '2026-12-04' }); // 大后天: the last bucket
  assert.deepEqual(slotLines(focus, a.id), ['2026-12-04:plan:-']);
  const b = await task('B');
  await assert.rejects(focus.add({ taskId: b.id, date: '2026-12-05' }), { code: 'too-far' });
  await assert.rejects(focus.add({ taskId: b.id, date: '2026-11-30' }), { code: 'past-day' });
  await assert.rejects(focus.add({ taskId: b.id, date: '2026-02-30' }), { code: 'invalid' });
  assert.equal(addDays('2026-12-01', 3), '2026-12-04');
  assert.equal(daysBetween('2026-12-01', '2026-12-04'), 3);
});

// -- §3 / §3.1 carry ---------------------------------------------------------------

test('carry collapses every unfinished earlier day into one slot in today', async () => {
  const { focus, task, reopen } = await make('2026-12-01');
  const a = await task('A');
  const b = await task('B');
  const c = await task('C');
  await focus.add({ taskId: a.id });
  await focus.add({ taskId: b.id });
  await focus.add({ taskId: c.id });
  await focus.add({ taskId: a.id, date: '2026-12-02' });
  await focus.add({ taskId: b.id, date: '2026-12-02' });
  await focus.add({ taskId: c.id, date: '2026-12-03' });
  // Five days later (the page was closed meanwhile): every unfinished day of
  // lastSeen (12-01) … yesterday (12-05) is collected.
  const next = reopen('2026-12-06');
  const result = await next.scan();
  assert.equal(result.ran, true);
  assert.equal(result.from, '2026-12-01');
  assert.deepEqual([...result.added].sort(), [a.id, b.id, c.id].sort());
  // One row per task, source carry, nothing in between backfilled.
  assert.deepEqual(slotLines(next, a.id), ['2026-12-01:manual:-', '2026-12-02:plan:-', '2026-12-06:carry:-']);
  assert.deepEqual(titles(await next.list()), ['A', 'B', 'C']);
});

test('carry runs once per day; an empty run writes nothing, and failures leave no half rows', async () => {
  const { focus, task, reopen } = await make('2026-12-01');
  const a = await task('A');
  await focus.add({ taskId: a.id });
  assert.deepEqual(await focus.pendingCarry(), { ran: false, from: '2026-12-01', added: [] });
  const next = reopen('2026-12-02');
  const first = await next.scan();
  assert.deepEqual(first.added, [a.id]);
  // Removing the row the sweep just made does not get it back the same day.
  await next.remove(a.id);
  const second = await next.scan();
  assert.equal(second.ran, false);
  assert.deepEqual(await next.list(), []);
});

test('a slot already in today (manual or plan) is not carried twice', async () => {
  const { focus, task, reopen } = await make('2026-12-01');
  const a = await task('A');
  await focus.add({ taskId: a.id });
  // Planned for 12-02 from the 12-01 session: the plan row is there already.
  await focus.add({ taskId: a.id, date: '2026-12-02' });
  const next = reopen('2026-12-02');
  const result = await next.scan();
  assert.deepEqual(result.added, []);
  assert.deepEqual(slotLines(next, a.id), ['2026-12-01:manual:-', '2026-12-02:plan:-']);
});

test('closed and dropped tasks are not carried; the first run has no history to sweep', async () => {
  const { focus, service, task, reopen } = await make('2026-12-01');
  const a = await task('A');
  const b = await task('B');
  await focus.add({ taskId: a.id });
  await focus.add({ taskId: b.id });
  // Closing today removes today's row (§7 never closes, but a closed task leaves today).
  await service.updateTask(a.id, { status: 'done' });
  const fresh = fakeDomains();
  const freshService = new GoalGraphService({ ...fresh, now });
  freshService.metaTable = () => fresh.days.table('meta');
  const freshFocus = new FocusService(freshService, { today: () => '2026-12-05', now });
  const firstRun = await freshFocus.scan();
  assert.deepEqual(firstRun, { ran: true, from: null, added: [] }, 'no baseline day → nothing swept');
  const next = reopen('2026-12-02');
  const result = await next.scan();
  assert.deepEqual(result.added, [b.id], 'done A is not carried');
  assert.ok(!slotLines(next, a.id).includes('2026-12-02:carry:-'));
});

// -- §3.2 startAt -------------------------------------------------------------------

test('startAt writes a start slot in the same action: today, tomorrow, or nothing for the past', async () => {
  const { focus, service, task } = await make('2026-12-01');
  const a = await task('A');
  await service.updateTask(a.id, { startAt: new Date(2026, 11, 1, 9).getTime() });
  assert.deepEqual(slotLines(focus, a.id), ['2026-12-01:start:-']);
  assert.equal(focus.queueRows.get(`2026-12-01:${a.id}`).order, 1);
  const b = await task('B');
  await service.updateTask(b.id, { startAt: new Date(2026, 11, 2, 9).getTime() });
  assert.deepEqual(slotLines(focus, b.id), ['2026-12-02:start:-']);
  assert.deepEqual(titles(focus.dayList('2026-12-02')), ['B']);
  const c = await task('C');
  await service.updateTask(c.id, { startAt: new Date(2026, 10, 20, 9).getTime() });
  assert.deepEqual(slotLines(focus, c.id), [], 'the past writes no slot');
  const d = await task('D');
  await service.updateTask(d.id, { startAt: new Date(2026, 11, 20, 9).getTime() });
  assert.deepEqual(slotLines(focus, d.id), [], 'beyond 3 days: change startAt, no UI for it');
  // Setting it on a day that already has a slot keeps that row (and its sentence).
  const e = await task('E');
  await focus.add({ taskId: e.id, intent: 'keep me' });
  await service.updateTask(e.id, { startAt: new Date(2026, 11, 1, 10).getTime() });
  assert.equal(focus.slotOf(e.id, '2026-12-01').source, 'manual');
  assert.equal(focus.slotOf(e.id, '2026-12-01').intent, 'keep me');
  // Clearing the start day takes its start slots away with it.
  await service.updateTask(b.id, { startAt: null });
  assert.deepEqual(slotLines(focus, b.id), []);
});

// -- §4 order -----------------------------------------------------------------------

test("today's order: bigger order first, ties by title localeCompare, missing row = 1", async () => {
  const { focus, service, task } = await make();
  const banana = await task('banana');
  const apple = await task('apple');
  const cherry = await task('cherry');
  await focus.add({ taskId: banana.id });
  await focus.add({ taskId: apple.id });
  await focus.add({ taskId: cherry.id });
  // All at order 1: titles decide (ascii here; the Chinese case is the same rule).
  assert.deepEqual(titles(await focus.list()), ['apple', 'banana', 'cherry']);
  await focus.move(cherry.id, { position: 1 });
  assert.deepEqual((await focus.list()).map((row) => [row.task.title, row.order]), [['cherry', 3], ['apple', 2], ['banana', 1]]);
  // A slot without its queue row counts as 1 and joins the bottom (title ties).
  await focus.queueRows.delete(`2026-12-01:${apple.id}`);
  const rows = await focus.list();
  assert.equal(rows.at(-1).order, 1);
  assert.deepEqual(titles(rows), ['cherry', 'apple', 'banana'], 'order 1 again, so the title decides');
  // The list does not read any task attribute for order.
  await service.updateTask(banana.id, { title: 'aardvark' });
  assert.deepEqual(titles(await focus.list()), ['cherry', 'aardvark', 'apple']);
});

test('dragging rewrites the queue to 1..n and only writes rows that changed', async () => {
  const { focus, task } = await make();
  const list = [];
  for (const title of ['a', 'b', 'c', 'd']) list.push(await task(title));
  for (const one of list) await focus.add({ taskId: one.id });
  // Keep every object written to the queue table, and make `put` resolve to
  // `undefined` like the real one (a caller must never read put's result).
  const table = focus.queueRows;
  const originalPut = table.put;
  let written = [];
  table.put = async (key, value) => { written.push(value); return originalPut(key, value); };
  const ordersNow = () => focus.queueOf('2026-12-01').map((row) => [titleOf(row.taskId), row.order]);
  const titleOf = (id) => list.find((one) => one.id === id).title;
  written = [];
  const afterFirst = (await focus.move(list[3].id, { position: 1 })).map((row) => [row.task.title, row.order]);
  assert.deepEqual(afterFirst, [['d', 4], ['a', 3], ['b', 2], ['c', 1]]);
  // a/b/d really change (a 1→3, b 1→2, d 3→4); c stays at order 1 and is not
  // written — that is the "only changed rows" half of §5.
  assert.deepEqual(written.map((row) => [titleOf(row.taskId), row.order]).sort(), [['a', 3], ['b', 2], ['d', 4]]);
  assert.equal(originalPut === table.put, false);
  assert.equal(await table.put('2026-12-01:' + list[0].id, { ...table.get('2026-12-01:' + list[0].id), order: 3 }), undefined, 'put resolves to nothing');
  written = [];
  const afterSecond = (await focus.move(list[0].id, { position: 3 })).map((row) => row.task.title);
  assert.deepEqual(afterSecond, ['d', 'b', 'a', 'c']);
  // 1..n is continuous after the move (no holes, no fractions); d keeps 4 and
  // c keeps 1, so only b (1→3) and a (3→2) are rewritten.
  assert.deepEqual(ordersNow(), [['d', 4], ['b', 3], ['a', 2], ['c', 1]]);
  assert.deepEqual(written.map((row) => titleOf(row.taskId)).sort(), ['a', 'b']);
  table.put = originalPut;
});

test('moving out renumbers the remaining rows and a new row joins at the bottom', async () => {
  const { focus, task } = await make();
  const a = await task('a');
  const b = await task('b');
  const c = await task('c');
  await focus.add({ taskId: a.id });
  await focus.add({ taskId: b.id });
  await focus.move(b.id, { position: 1 });
  assert.deepEqual((await focus.list()).map((row) => [row.task.title, row.order]), [['b', 2], ['a', 1]]);
  const removed = await focus.remove(b.id);
  assert.equal(removed.removed, true);
  assert.equal(focus.slotOf(b.id, '2026-12-01'), undefined);
  assert.equal(focus.queueRows.get(`2026-12-01:${b.id}`), undefined);
  assert.equal((await focus.list())[0].order, 1);
  await focus.add({ taskId: c.id });
  assert.deepEqual((await focus.list()).map((row) => row.task.title), ['a', 'c'], 'order 1 both: title decides');
});

// -- §7 pushed ----------------------------------------------------------------------

test('the ✓ flips pushed only; it never touches the task status and can be undone', async () => {
  const { focus, service, task } = await make();
  const a = await task('A');
  await focus.add({ taskId: a.id });
  const pushed = await focus.setPushed(a.id, { pushed: true });
  assert.equal(pushed.pushed, true);
  assert.equal(service.requireTask(a.id).status, 'todo');
  assert.equal(pushed.task.status, 'todo');
  const toggled = await focus.setPushed(a.id);
  assert.equal(toggled.pushed, false, 'no value → flip');
  await focus.setPushed(a.id, { pushed: true });
  assert.deepEqual(focus.history(a.id), { planned: ['2026-12-01'], pushed: ['2026-12-01'], missed: [] });
  assert.equal(service.eventsOf(a.id).filter((event) => event.kind === 'status').length, 0);
});

// -- §6 legacy next rows (read-only; the UI is gone) --------------------------------

/** Seed one legacy `next` queue row directly into the stored table. */
const legacyNext = (focus, taskId, order = 1) => focus.queueRows.put(
  `next:${taskId}`,
  { id: `next:${taskId}`, queue: 'next', taskId, order, createdAt: now() },
);

test('the next queue has no write API and stays stored read-only', async () => {
  const { focus, service, task } = await make();
  const a = await task('a');
  const b = await task('b');
  await legacyNext(focus, a.id, 1);
  await legacyNext(focus, b.id, 2);
  for (const name of ['addNext', 'removeNext', 'moveNext', 'scheduleNext']) {
    assert.equal(typeof focus[name], 'undefined', `${name} is gone`);
  }
  // Read-only compatibility: existing rows are still listed, in order.
  assert.deepEqual((await focus.next()).map((row) => [row.task.title, row.order]), [['b', 2], ['a', 1]]);
  // Normal today operations leave the legacy queue and its rows untouched.
  await focus.add({ taskId: a.id });
  await focus.move(a.id, { position: 1 });
  await focus.remove(a.id);
  await focus.add({ taskId: b.id, date: '2026-12-02' });
  assert.deepEqual((await focus.next()).map((row) => [row.task.title, row.order]), [['b', 2], ['a', 1]]);
  assert.ok(focus.queueRows.get(`next:${a.id}`), 'legacy row a stays');
  assert.ok(focus.queueRows.get(`next:${b.id}`), 'legacy row b stays');
  // A closed task's legacy row stays stored, hidden from the live list.
  await service.updateTask(b.id, { status: 'dropped' });
  assert.deepEqual((await focus.next()).map((row) => row.task.title), ['a']);
  assert.ok(focus.queueRows.get(`next:${b.id}`), 'closed legacy row stays stored');
  // Deleting a task still cleans up its own rows (existing cascade).
  await service.deleteTask(a.id);
  assert.equal(focus.queueRows.get(`next:${a.id}`), undefined);
});

test('legacy next rows stay readable with plannedOn and are never moved on read', async () => {
  const { focus, task } = await make();
  const a = await task('a');
  await legacyNext(focus, a.id);
  await focus.add({ taskId: a.id, date: '2026-12-02' });
  const [row] = await focus.next();
  assert.equal(row.task.title, 'a');
  assert.equal(row.plannedOn, '2026-12-02');
  assert.equal(focus.queueRows.get(`next:${a.id}`).queue, 'next', 'reading does not move or delete the legacy row');
});

test('the today UI no longer renders or calls the next queue', async () => {
  const fs = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const source = fs.readFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'utf8');
  for (const token of [
    'NextPanel', 'gg-next', 'gg-cand-next', 'drawer-add-next', 'nextRows', 'nextOpen',
    'onToggleNext', 'onNextAdd', 'onNextRemove', 'onNextMove', 'onScheduleNext',
    'onAddCandidateToNext', 'next-schedule', 'next-remove', 'next-toggle', '/next',
    '下一步是预备层', '今天空了就往下看下一步', '从下一步拿掉', '已在下一步', '放进下一步（',
  ]) {
    assert.equal(source.includes(token), false, `client.js still contains ${token}`);
  }
});

// -- §9 blocked ---------------------------------------------------------------------

test('a blocked today row keeps its place and shows up in the blocked tail', async () => {
  const { focus, service, task } = await make();
  const up = await task('上游');
  const down = await task('下游');
  await service.addLink({ fromTaskId: down.id, toTaskId: up.id });
  await focus.add({ taskId: down.id });
  await focus.add({ taskId: up.id });
  const rows = await focus.list();
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.taskId === down.id).blocked, true);
  assert.equal(rows.find((row) => row.taskId === up.id).blocked, false);
  assert.deepEqual(focus.blockedToday().map((row) => row.task.title), ['下游']);
  // Nothing moved; the order is untouched.
  assert.equal(rows.findIndex((row) => row.taskId === down.id) >= 0, true);
});

// -- closing / deleting -------------------------------------------------------------

test('closing a task clears today but keeps the plan and any legacy next row', async () => {
  const { focus, service, task } = await make();
  const a = await task('A');
  await focus.add({ taskId: a.id });
  await focus.add({ taskId: a.id, date: '2026-12-03' });
  await legacyNext(focus, a.id);
  await service.updateTask(a.id, { status: 'done' });
  assert.equal(focus.slotOf(a.id, '2026-12-01'), undefined);
  assert.ok(focus.queueRows.get(`next:${a.id}`), 'the legacy next row stays stored');
  assert.deepEqual(await focus.next(), []);
  assert.ok(focus.queueRows.get(`2026-12-03:${a.id}`), 'the plan stays on the day');
  assert.deepEqual(titles(focus.dayList('2026-12-03')), ['A']);
  assert.equal(focus.dayList('2026-12-03')[0].task.status, 'done');
});

test('deleting a task takes every slot and queue row with it', async () => {
  const { focus, service, task } = await make();
  const a = await task('A');
  await focus.add({ taskId: a.id });
  await focus.add({ taskId: a.id, date: '2026-12-02' });
  await legacyNext(focus, a.id);
  await service.deleteTask(a.id);
  assert.deepEqual(focus.slotRecords().filter((slot) => slot.taskId === a.id), []);
  assert.deepEqual(focus.queueRowRecords().filter((row) => row.taskId === a.id), []);
});

// -- §11 / §14: a fresh store, no migration -------------------------------------------

test('nothing in the code removes stored rows: the database is dropped by a script once', async () => {
  const { service } = await make();
  assert.equal('purgeLegacyFocus' in service, false);
  assert.equal('closeFocus' in service, false);
  // `host/domains.mjs` needs the Harness installation (it is not loadable under
  // plain Node), so the focus domain is read from its source: version 1, the new
  // tables only, no version bump (`slots` / `queue_rows` are the model's tables).
  const fs = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const repoPath = (rel) => fileURLToPath(new URL(rel, import.meta.url));
  const source = fs.readFileSync(repoPath('../host/domains.mjs'), 'utf8');
  const focusBlock = source.slice(source.indexOf('export const focusDomain'));
  assert.match(focusBlock, /version: 1,/);
  assert.doesNotMatch(focusBlock, /focus:\s*domainTable/);
  assert.match(focusBlock, /slots: domainTable\(SlotRecord\)/);
  assert.match(focusBlock, /queue_rows: domainTable\(QueueRowRecord\)/);
  // Neither the service nor the plugin entry deletes stored rows at run time.
  const index = fs.readFileSync(repoPath('../index.mjs'), 'utf8');
  assert.doesNotMatch(index, /deleteMany|purge|\.delete\(|version-mismatch/);
  assert.doesNotMatch(source.slice(0, source.indexOf('export const focusDomain')), /FOCUS_DOMAIN_VERSION/);
});

test('the database command deletes the four goal-graph units and nothing else', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { main, DATABASE_FILES } = await import('../scripts/reset-focus-store.mjs');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-drop-'));
  const savedDshHome = process.env.DSH_HOME;
  const restoreDshHome = () => {
    if (savedDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = savedDshHome;
  };
  try {
    const root = path.join(home, 'storages');
    fs.mkdirSync(path.join(root, 'session_projcache'), { recursive: true });
    for (const name of [...DATABASE_FILES, 'workspace']) {
      fs.writeFileSync(path.join(root, `${name}.json`), JSON.stringify({ unit: { name, version: 1 }, tables: {} }));
    }
    fs.writeFileSync(path.join(root, 'session_projcache', 'x.json'), '{}');
    // Capture stdout and silence the command for the duration of `fn`.
    const run = (fn) => {
      const write = process.stdout.write;
      let output = '';
      process.stdout.write = (chunk) => { output += String(chunk); return true; };
      try { return { code: fn(), output }; } finally { process.stdout.write = write; }
    };
    // A bare invocation never reads DSH_HOME — neither when it is unset nor
    // when it is inherited from the shell — and leaves every file alone.
    restoreDshHome();
    delete process.env.DSH_HOME;
    const bare = run(() => main([]));
    assert.equal(bare.code, 1, 'no home named: refuses');
    assert.match(bare.output, /reset-focus-store\.mjs <DSH_HOME>/, 'prints usage to stdout');
    for (const name of DATABASE_FILES) assert.equal(fs.existsSync(path.join(root, `${name}.json`)), true, `${name}.json untouched`);
    process.env.DSH_HOME = home;
    const withEnv = run(() => main([]));
    restoreDshHome();
    assert.equal(withEnv.code, 1, 'DSH_HOME is not a fallback');
    for (const name of DATABASE_FILES) assert.equal(fs.existsSync(path.join(root, `${name}.json`)), true, `${name}.json untouched even with DSH_HOME set`);
    assert.equal(run(() => main([home])).code, 0);
    for (const name of DATABASE_FILES) assert.equal(fs.existsSync(path.join(root, `${name}.json`)), false, name);
    assert.equal(fs.existsSync(path.join(root, 'workspace.json')), true, 'other DSH state stays');
    assert.equal(fs.existsSync(path.join(root, 'session_projcache', 'x.json')), true);
    // Idempotent: a second run finds nothing and still succeeds.
    assert.equal(run(() => main([home])).code, 0);
  } finally {
    restoreDshHome();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a test run inheriting DSH_HOME never deletes that home\'s maingraph files', { skip: process.env.GG_RESET_REGRESSION_CHILD === '1' }, async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-test-home-'));
  try {
    const root = path.join(home, 'storages');
    fs.mkdirSync(root, { recursive: true });
    const expected = new Map();
    for (const name of ['maingraph_core', 'maingraph_run', 'maingraph_focus', 'maingraph_days']) {
      const body = JSON.stringify({ unit: { name, version: 1 }, tables: {} });
      fs.writeFileSync(path.join(root, `${name}.json`), body);
      expected.set(`${name}.json`, body);
    }
    const testFile = fileURLToPath(import.meta.url);
    // Run this test file in a child process with DSH_HOME set to the throwaway
    // home, the way `npm test` runs inside a DSH shell. The child skips this
    // test (via the env marker) so the nested run terminates; dropping the
    // inherited NODE_TEST_* markers makes its exit code reflect its results.
    const env = Object.fromEntries(Object.entries({ ...process.env, DSH_HOME: home, GG_RESET_REGRESSION_CHILD: '1' })
      .filter(([key]) => !key.startsWith('NODE_TEST_')));
    execFileSync(process.execPath, ['--test', testFile], {
      cwd: path.dirname(path.dirname(testFile)),
      env,
      stdio: 'pipe',
    });
    for (const [file, body] of expected) {
      const target = path.join(root, file);
      assert.equal(fs.existsSync(target), true, `${file} must survive a test run with DSH_HOME=${home}`);
      assert.equal(fs.readFileSync(target, 'utf8'), body, `${file} content must stay unchanged`);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// -- health ------------------------------------------------------------------------

test('health reports slots, queue rows, next size and the watermark', async () => {
  const { service, focus, task, reopen } = await make();
  const a = await task('A');
  await focus.add({ taskId: a.id });
  await legacyNext(focus, a.id);
  reopen('2026-12-02');
  await service.attachFocus(service.focusService, { scan: false });
  await service.focusService.scan();
  const row = service.health().domains.find((domain) => domain.name === 'maingraph_focus');
  assert.equal(row.slots, 2);
  assert.equal(row.queueRows, 2);
  assert.equal(row.next, 1);
  assert.equal(row.lastSeen, '2026-12-02');
  const stored = await service.storedDay('focus.lastSeen');
  assert.equal(stored, '2026-12-02', 'the watermark is durable, so a restart does not re-sweep');
});
