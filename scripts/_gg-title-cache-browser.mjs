/**
 * Real-browser regression for issue #36: slow session-title reads must never
 * block the board / task detail / session bar, and the structure tree must
 * toggle collapse immediately.
 *
 * Runs in the real 主线 page against a disposable DSH profile that loads THIS
 * checkout plus scripts/_gg-title-fixture.mjs (slow/controlled title reader):
 *
 *   - builds a task tree with a done parent/open child and an open parent/done
 *     child, and mounts 20 auto-labelled sessions + 1 manual label;
 *   - measures GET /graphs/:id/board, GET /tasks/:id and GET /sessionbar while
 *     the title reader takes 2.5 s: each answers < 500 ms, with one background
 *     read at a time;
 *   - clicks the tree carets inside 1 s (expand/collapse), including with a
 *     delayed PATCH and a rapid double click, and checks the state survives a
 *     reload;
 *   - watches 10 real 3 s session-bar polls: slow title reads never overlap and
 *     do not accumulate;
 *   - renames the fixture titles: manual labels stay pinned, auto labels follow
 *     the rename after the cache TTL, and the stored attach text is unchanged.
 *
 * Prerequisites (see AGENTS.md):
 *   - a throwaway DSH_HOME with >= 21 seeded sessions (run
 *     `GG_HOME=<home> GG_WORKSPACE=<home>/workspace node scripts/seed-sessions.mjs`
 *     seven times);
 *   - a web profile loading this checkout and the title fixture in its
 *     cordis.patch.yml. Copy `scripts/_gg-title-fixture.mjs` to a path OUTSIDE
 *     this package (e.g. `/tmp/gg-title-fixture.mjs`): DSH's client-modules
 *     attributes a loader row inside the package to `@local/goal-attention-focus`
 *     and would serve that checkout's client bundle for the plugin;
 *   - the instance started with GG_TITLE_FIXTURE_FILE / GG_TITLE_FIXTURE_STATS
 *     pointing at writable JSON files, on GG_PORT with its boot log at GG_LOG.
 *
 *   GG_PORT=<port> GG_LOG=<log> GG_TITLE_FIXTURE_FILE=<json> \
 *     GG_TITLE_FIXTURE_STATS=<json> GG_SHOTS=<dir> \
 *     node scripts/_gg-title-cache-browser.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { open, goto, openPanel, openView, reloadGraphs, log } from './_pw.mjs';

const token = `C${Date.now() % 1_000_000}`;
const SHOTS = process.env.GG_SHOTS || '/tmp/gg-shots/issue-36';
const FIXTURE_FILE = process.env.GG_TITLE_FIXTURE_FILE || '/tmp/gg-title-fixture.json';
const FIXTURE_STATS = process.env.GG_TITLE_FIXTURE_STATS || '/tmp/gg-title-fixture-stats.json';
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const apiIs = (url, suffix) => new URL(url).pathname.endsWith(`/goal-graph/api${suffix}`);

/** One plugin API call from inside the logged-in page. */
const api = (page, path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
  const response = await fetch(`/goal-graph/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}, { path, method, body });

async function timedFetch(page, path) {
  return page.evaluate(async (path) => {
    const started = performance.now();
    const response = await fetch(`/goal-graph/api${path}`);
    const json = await response.json().catch(() => null);
    return { status: response.status, json, ms: Math.round(performance.now() - started) };
  }, path);
}

/** Wait until `check()` is true, or fail at the deadline. */
async function until(label, check, { timeout = 10_000, every = 100 } = {}) {
  const started = Date.now();
  for (;;) {
    if (await check()) return Date.now() - started;
    if (Date.now() - started > timeout) throw new Error(`timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
  }
}

function setFixture(state) {
  writeFileSync(FIXTURE_FILE, JSON.stringify(state));
}

function readStats() {
  try {
    return JSON.parse(readFileSync(FIXTURE_STATS, 'utf8'));
  } catch {
    return { calls: 0, active: 0, maxActive: 0, aborted: 0, batches: [] };
  }
}

/** Pick the run's graph through the header switcher (reload starts on the newest). */
async function selectGraph(page, label) {
  const found = await page.evaluate((name) => {
    const button = document.querySelector('.gg-graphs-btn');
    if (button && button.getAttribute('aria-expanded') !== 'true') button.click();
    const tab = [...document.querySelectorAll('.gg-graph-tab')].find((node) => node.textContent === name);
    if (!tab) {
      if (button && button.getAttribute('aria-expanded') === 'true') button.click();
      return false;
    }
    tab.click();
    return true;
  }, label);
  assert.equal(found, true, `the graph ${label} is listed in the switcher`);
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const button = document.querySelector('.gg-graphs-btn');
    if (button && button.getAttribute('aria-expanded') === 'true') button.click();
  });
  await page.waitForTimeout(200);
}

/** One tree row by the exact task title printed in its `.gg-name`. */
function treeRow(page, title) {
  return page.locator('.gg-row').filter({ has: page.locator('.gg-name', { hasText: title }) }).first();
}

/** Click a row's caret and wait until its child row is shown/hidden. */
async function clickCaret(page, parentTitle, childTitle, expectVisible) {
  const caret = treeRow(page, parentTitle).locator('.gg-caret');
  const child = treeRow(page, childTitle);
  const started = Date.now();
  await caret.click();
  await until(
    `${childTitle} ${expectVisible ? 'shown' : 'hidden'}`,
    async () => (expectVisible ? (await child.count()) > 0 : (await child.count()) === 0),
    { timeout: 1000, every: 25 },
  );
  return Date.now() - started;
}

async function main() {
  const { browser, page, failures } = await open();
  page.setDefaultTimeout(15_000);
  const network = { slowRequests: [] };
  const requestStarted = new Map();
  page.on('request', (request) => {
    requestStarted.set(request, Date.now());
  });
  page.on('requestfinished', (request) => {
    const started = requestStarted.get(request);
    requestStarted.delete(request);
    if (started === undefined) return;
    const url = request.url();
    if (!url.includes('/goal-graph/api/')) return;
    network.slowRequests.push({ url, method: request.method(), ms: Date.now() - started });
  });
  page.on('requestfailed', (request) => requestStarted.delete(request));

  try {
    await goto(page);
    const sessionsPayload = await api(page, '/sessions');
    const sessions = sessionsPayload.json?.data?.sessions ?? [];
    assert.ok(sessions.length >= 21, `profile needs >= 21 seeded sessions (got ${sessions.length})`);
    const sessionIds = sessions.slice(0, 21).map((row) => row.sessionId);
    const autoSessionIds = sessionIds.slice(0, 20);
    const manualSessionId = sessionIds[20];
    const initialTitles = Object.fromEntries(sessionIds.map((id, index) => [id, `初始标题 ${String(index + 1).padStart(2, '0')}`]));
    setFixture({ delayMs: 0, titles: initialTitles });

    // 1. Tree with the two required parent/child shapes and 20+ mounts.
    const graph = (await api(page, '/graphs', 'POST', { name: `标题缓存回归 ${token}` })).json.data;
    assert.ok(graph?.id, 'create a graph');
    const doneParent = (await api(page, '/tasks', 'POST', { graphId: graph.id, title: '已完成父任务' })).json.data;
    const openChild = (await api(page, '/tasks', 'POST', {
      graphId: graph.id, parentId: doneParent.id, title: '未完成的子任务',
    })).json.data;
    const parent = (await api(page, '/tasks', 'POST', { graphId: graph.id, title: '有子任务的父任务' })).json.data;
    const doneChild = (await api(page, '/tasks', 'POST', {
      graphId: graph.id, parentId: parent.id, title: '已完成的子任务',
    })).json.data;
    assert.equal((await api(page, `/tasks/${doneParent.id}`, 'PATCH', { status: 'done' })).json.data.status, 'done');
    assert.equal((await api(page, `/tasks/${doneChild.id}`, 'PATCH', { status: 'done' })).json.data.status, 'done');
    assert.equal(openChild.parentId, doneParent.id);
    assert.equal(doneChild.parentId, parent.id);

    const autoMounts = [];
    for (let index = 0; index < autoSessionIds.length; index += 1) {
      const taskId = index < 10 ? doneParent.id : parent.id;
      const mount = (await api(page, '/executors', 'POST', { taskId, sessionId: autoSessionIds[index] })).json.data;
      assert.ok(mount?.id, `mount auto session ${index}`);
      assert.equal(mount.labelSource, 'title');
      autoMounts.push(mount);
    }
    const manualMount = (await api(page, '/executors', 'POST', {
      taskId: parent.id, sessionId: manualSessionId, label: '人工写好的名字',
    })).json.data;
    assert.equal(manualMount.labelSource, 'manual');
    assert.equal(manualMount.label, '人工写好的名字');

    // Prime the live cache with this scenario's initial titles, then let the
    // 15 s TTL expire: a reused disposable instance must not leak an earlier
    // run's cached titles, and the slow fixture below must be exercised.
    setFixture({ delayMs: 0, titles: initialTitles });
    await until('initial live titles are cached', async () => {
      const board = (await api(page, `/graphs/${graph.id}/board`)).json?.data;
      const rows = (board?.executors ?? []).filter((row) => row.sessionId);
      return rows.every((row) => row.labelSource === 'manual' || row.label === initialTitles[row.sessionId]);
    }, { timeout: 6000, every: 100 });
    await sleep(16_000);

    // 2. Slow title fixture: the host list rows carry no title, so the old code
    //    awaited a 2.5 s fold on every board/detail/bar request.
    setFixture({ delayMs: 2500, titles: initialTitles });
    const slowBoard = await timedFetch(page, `/graphs/${graph.id}/board`);
    assert.equal(slowBoard.status, 200);
    assert.ok(slowBoard.ms < 500, `board must answer < 500 ms (took ${slowBoard.ms} ms)`);
    assert.equal(slowBoard.json.data.executors.length, 21);
    assert.equal(slowBoard.json.data.executors[0].label, '初始标题 01');
    assert.equal(slowBoard.json.data.executors.find((row) => row.id === manualMount.id).label, '人工写好的名字');
    const slowDetail = await timedFetch(page, `/tasks/${doneParent.id}`);
    assert.equal(slowDetail.status, 200);
    assert.ok(slowDetail.ms < 500, `task detail must answer < 500 ms (took ${slowDetail.ms} ms)`);
    const slowBar = await timedFetch(page, `/sessionbar?graphId=${graph.id}`);
    assert.equal(slowBar.status, 200);
    assert.ok(slowBar.ms < 500, `sessionbar must answer < 500 ms (took ${slowBar.ms} ms)`);
    const slowBarRows = Object.values(slowBar.json.data.groups).flat();
    assert.equal(slowBarRows.length, 21);
    assert.equal(slowBarRows.find((row) => row.id === manualMount.id).label, '人工写好的名字');
    log(`PASS hot endpoints while title read sleeps 2.5s: board ${slowBoard.ms}ms, detail ${slowDetail.ms}ms, sessionbar ${slowBar.ms}ms`);

    // 3. Open the real panel while the fixture is slow. The board/bar must paint
    //    promptly (no waiting for the title read), and the tree toggles must be
    //    immediate.
    await reloadGraphs(page);
    await selectGraph(page, graph.name);
    await openView(page, '结构树');
    await page.locator('.gg-tree').waitFor({ timeout: 6000 });
    await treeRow(page, '已完成父任务').waitFor({ timeout: 4000 });
    assert.equal(await treeRow(page, '未完成的子任务').count(), 1, 'done parent is expanded by default');
    assert.equal(await treeRow(page, '已完成的子任务').count(), 1, 'open parent is expanded by default');

    const collapseDoneParent = await clickCaret(page, '已完成父任务', '未完成的子任务', false);
    assert.ok(collapseDoneParent < 1000, `collapse must show within 1s (took ${collapseDoneParent}ms)`);
    const expandDoneParent = await clickCaret(page, '已完成父任务', '未完成的子任务', true);
    assert.ok(expandDoneParent < 1000, `expand must show within 1s (took ${expandDoneParent}ms)`);
    const boardAfterFirstToggles = (await api(page, `/graphs/${graph.id}/board`)).json.data;
    assert.equal(boardAfterFirstToggles.tasks.find((task) => task.id === doneParent.id).collapsed, false);
    log(`PASS caret toggle on done parent: collapse ${collapseDoneParent}ms, expand ${expandDoneParent}ms`);

    // 4. Optimistic toggle + rapid double click while PATCH itself is held 700 ms:
    //    the UI must answer in <1 s, and the serialized writes must end on the
    //    last clicked value.
    const collapsePatches = [];
    const patchRoute = (url) => /\/goal-graph\/api\/tasks\/[^/]+$/.test(new URL(url).pathname);
    const patchHandler = async (route) => {
      if (route.request().method() !== 'PATCH') { await route.continue(); return; }
      const body = route.request().postDataJSON?.() ?? null;
      if (!body || typeof body.collapsed !== 'boolean') { await route.continue(); return; }
      const entry = { value: body.collapsed, sent: false };
      collapsePatches.push(entry);
      await sleep(700);
      await route.continue();
      entry.sent = true;
    };
    await page.route(patchRoute, patchHandler);
    const optimisticCollapse = await clickCaret(page, '有子任务的父任务', '已完成的子任务', false);
    assert.ok(optimisticCollapse < 1000, `optimistic collapse must show within 1s (took ${optimisticCollapse}ms)`);
    assert.ok(collapsePatches.some((entry) => entry.value === true && !entry.sent),
      'the child hid before the delayed PATCH was even sent');
    const optimisticExpand = await clickCaret(page, '有子任务的父任务', '已完成的子任务', true);
    assert.ok(optimisticExpand < 1000, `second click must expand within 1s (took ${optimisticExpand}ms)`);
    await until('both serialized PATCHes are sent', async () => (
      collapsePatches.length === 2 && collapsePatches.every((entry) => entry.sent)
    ), { timeout: 5000 });
    await until('the serialized PATCHes settle on expanded', async () => {
      const board = (await api(page, `/graphs/${graph.id}/board`)).json.data;
      return board.tasks.find((task) => task.id === parent.id).collapsed === false;
    }, { timeout: 5000 });
    await page.unroute(patchRoute, patchHandler);
    assert.deepEqual(collapsePatches.map((entry) => entry.value), [true, false],
      'rapid clicks send one serialized PATCH per desired change and settle on the last click');
    assert.equal(await treeRow(page, '已完成的子任务').count(), 1, 'the final state is expanded');
    log(`PASS optimistic toggle under a 700ms PATCH hold: collapse ${optimisticCollapse}ms, expand ${optimisticExpand}ms`);

    // Collapse through the normal path, reload, and verify the tree kept it.
    const persistedCollapse = await clickCaret(page, '有子任务的父任务', '已完成的子任务', false);
    assert.ok(persistedCollapse < 1000);
    await until('collapsed state is on the server', async () => {
      const board = (await api(page, `/graphs/${graph.id}/board`)).json.data;
      return board.tasks.find((task) => task.id === parent.id).collapsed === true;
    });
    await reloadGraphs(page);
    await selectGraph(page, graph.name);
    await openView(page, '结构树');
    await page.locator('.gg-tree').waitFor({ timeout: 6000 });
    await treeRow(page, '有子任务的父任务').waitFor({ timeout: 4000 });
    assert.equal(await treeRow(page, '已完成的子任务').count(), 0, 'collapsed parent stays collapsed after reload');
    const expandAfterReload = await clickCaret(page, '有子任务的父任务', '已完成的子任务', true);
    assert.ok(expandAfterReload < 1000, `expand after reload must show within 1s (took ${expandAfterReload}ms)`);
    await page.screenshot({ path: `${SHOTS}/after-tree-expanded.png` });
    log(`PASS collapse persisted across reload; expand after reload ${expandAfterReload}ms`);

    // 5. Ten real 3 s bar polls: title reads stay sequential and bounded.
    await openView(page, '今日');
    await page.locator('.gg-bar-sessions').waitFor({ timeout: 6000 });
    const statsBeforePolls = readStats();
    const beforeBatches = statsBeforePolls.batches.length;
    let barPolls = 0;
    const offPoll = (request) => {
      if (request.method() === 'GET' && apiIs(request.url(), '/sessionbar')) barPolls += 1;
    };
    page.on('request', offPoll);
    const slowSnapshotFrom = network.slowRequests.length;
    network.slowRequests.length = 0;
    await sleep(31_000);
    page.off('request', offPoll);
    const statsAfterPolls = readStats();
    const pollBatches = statsAfterPolls.batches.slice(beforeBatches);
    const ourBatches = pollBatches.filter((batch) => batch.ids.some((id) => sessionIds.includes(id)));
    assert.ok(barPolls >= 8, `the client polled /sessionbar during the 10 poll window (${barPolls} polls)`);
    assert.ok(ourBatches.length > 0, 'the slow title reader was exercised during the poll window');
    assert.ok(ourBatches.length <= 8, `slow title reads did not accumulate over 10 polls (${ourBatches.length} batches)`);
    assert.ok(ourBatches.every((batch) => batch.active <= 1), `slow title reads never overlap: ${JSON.stringify(ourBatches.map((b) => b.active))}`);
    assert.ok(ourBatches.every((batch) => batch.ids.length > 0 && batch.ids.length <= 8), 'each observation stays within one chunk of 8 ids');
    assert.ok(ourBatches.every((batch) => batch.ids.every((id) => sessionIds.includes(id))), 'only mounted sessions are read');
    const hotDuringPolls = network.slowRequests.filter((entry) => (
      /\/graphs\/[^/]+\/board$|\/tasks\/[^/]+$|\/sessionbar$/.test(new URL(entry.url).pathname)
    ));
    const slowestHot = hotDuringPolls.reduce((max, entry) => Math.max(max, entry.ms), 0);
    assert.ok(slowestHot < 500, `hot requests stayed < 500 ms during polls (slowest ${slowestHot} ms)`);
    log(`PASS 10 poll window: ${barPolls} /sessionbar polls, ${ourBatches.length} slow title batches, max concurrency 1, slowest hot response ${slowestHot}ms`);
    void slowSnapshotFrom;

    // Wait for any background read to settle before renaming.
    await until('background title reads settle', async () => readStats().active === 0, { timeout: 8000 });

    // 6. Rename in the fixture: manual label stays, auto labels follow after TTL.
    const renamedTitles = Object.fromEntries(sessionIds.map((id, index) => [id, `改名标题 ${String(index + 1).padStart(2, '0')}`]));
    setFixture({ delayMs: 300, titles: renamedTitles });
    const labelOf = async () => {
      const bar = (await api(page, `/sessionbar?graphId=${graph.id}`)).json.data;
      return Object.fromEntries(Object.values(bar.groups).flat().map((row) => [row.id, row.label]));
    };
    const beforeRename = await labelOf();
    assert.equal(beforeRename[manualMount.id], '人工写好的名字');
    assert.ok(autoMounts.every((mount) => beforeRename[mount.id] === initialTitles[mount.sessionId]));

    const renameWait = await until('auto labels follow the rename while the manual one stays pinned', async () => {
      const labels = await labelOf();
      return labels[manualMount.id] === '人工写好的名字'
        && autoMounts.every((mount) => labels[mount.id] === renamedTitles[mount.sessionId]);
    }, { timeout: 30_000, every: 500 });
    log(`PASS auto labels followed rename after ${renameWait}ms`);

    const boardAfterRename = (await api(page, `/graphs/${graph.id}/board`)).json.data;
    for (const mount of autoMounts) {
      const row = boardAfterRename.executors.find((item) => item.id === mount.id);
      assert.equal(row.label, renamedTitles[mount.sessionId], `auto label ${mount.label} follows rename`);
      assert.equal(row.labelSource, 'title', 'following a rename does not change labelSource');
    }
    const manualAfterRename = boardAfterRename.executors.find((item) => item.id === manualMount.id);
    assert.equal(manualAfterRename.label, '人工写好的名字');
    assert.equal(manualAfterRename.labelSource, 'manual');

    // Stored attach events keep the add-time text; only the read-time display follows.
    const detail = (await api(page, `/tasks/${parent.id}`)).json.data;
    const attachManual = detail.events.find((event) => event.kind === 'attach' && event.refId === manualMount.id);
    assert.equal(attachManual.text, '添加「人工写好的名字」');
    assert.equal(attachManual.displayText, '添加「人工写好的名字」');
    const autoOnParent = autoMounts.find((mount) => mount.taskId === parent.id);
    const attachAuto = detail.events.find((event) => event.kind === 'attach' && event.refId === autoOnParent.id);
    assert.equal(attachAuto.text, `添加「${initialTitles[autoOnParent.sessionId]}」`, 'the stored event keeps its historical text');
    assert.equal(attachAuto.displayText, `添加「${renamedTitles[autoOnParent.sessionId]}」`, 'the read-time view follows the rename');

    // The visible session bar carries both the renamed auto label and the manual one.
    await until('the session bar repaints renamed and manual labels', async () => {
      const text = await page.locator('.gg-bar-sessions').innerText().catch(() => '');
      return text.includes(renamedTitles[autoOnParent.sessionId]) && text.includes('人工写好的名字');
    }, { timeout: 10_000, every: 300 });
    await page.screenshot({ path: `${SHOTS}/after-renamed-bar.png` });

    const real = failures.filter((failure) => !/favicon/.test(failure));
    assert.deepEqual(real, [], `no page errors: ${JSON.stringify(real.slice(0, 3))}`);
    log(`PASS issue #36 browser regression (graph ${graph.name}, ${autoMounts.length} auto + 1 manual mount)`);
  } finally {
    await browser.close();
  }
}

try {
  await main();
} catch (error) {
  log('FAIL', error?.stack || String(error));
  process.exitCode = 1;
}
