/**
 * Real-browser regression for issue #23: the dependency view distinguishes
 * parent-child (vertical decomposition) from depends (soft horizontal hint).
 *
 * It drives the real plugin page in a real Chromium against a throwaway DSH
 * profile that loads THIS checkout, seeds its own graph through the page API,
 * and checks:
 *   - 可推进 lists leaves only; containers sit in their own section with
 *     「N 子任务 · M 未完成」(direct children only; done/dropped excluded from M);
 *   - a blocked leaf stays in place with a soft 「等 <upstream>」 hint, no
 *     separate 等上游 group; an unlocked leaf can show 上游已完成;
 *   - 下一波 lists unblocked leaves only (no containers, no blocked/today ones)
 *     and adds exactly those leaves to today;
 *   - the right-hand 「下一步」 card and its 「放进下一步」 button are gone,
 *     相关 / 这条链上的执行者 stay;
 *   - a container scheduled in 今日 shows its child count on the row;
 *   - the middle node shows a clickable 「属于：父任务路径」 and a container mark,
 *     and the drawer shows the container count and clickable 属于.
 *
 * Screenshots go to /tmp/gg-shots/deps (AGENTS.md: never commit them). Use
 * GG_CAPTURE_ONLY=1 to only seed + capture the before/after evidence views.
 *
 * Prerequisites: a throwaway DSH profile that loads this checkout (see AGENTS.md).
 *   GG_PORT=<port> GG_LOG=<boot log> node scripts/_gg-deps-browser.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { open, goto, openPanel, openView, log } from './_pw.mjs';

const SHOTS = process.env.GG_SHOTS || '/tmp/gg-shots/deps';
mkdirSync(SHOTS, { recursive: true });
const CAPTURE_ONLY = process.env.GG_CAPTURE_ONLY === '1';

const GRAPH = '依赖视图演示';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One plugin API call from inside the logged-in page. */
const api = (page, path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
  const response = await fetch(`/goal-graph/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}, { path, method, body });

/** Same call, but a fixture write fails loudly instead of limping on a 4xx. */
async function write(page, path, method, body) {
  const result = await api(page, path, method, body);
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${path} -> ${result.status} ${JSON.stringify(result.json)}`);
  return result.json?.data;
}

/** Seed one deterministic graph and return its task ids. */
async function seed(page) {
  const oldRows = (await api(page, '/today')).json?.data ?? [];
  for (const row of oldRows) await write(page, `/today/${row.taskId}`, 'DELETE');
  const graph = await write(page, '/graphs', 'POST', { name: GRAPH });
  assert.ok(graph?.id, 'create the fixture graph');
  const task = async (title, parentId = null) => {
    const made = await write(page, '/tasks', 'POST', { graphId: graph.id, parentId, title });
    assert.ok(made?.id, `create task ${title}`);
    return made;
  };
  const status = (id, value) => write(page, `/tasks/${id}`, 'PATCH', { status: value });
  const c1 = await task('产品上线');
  const c2 = await task('需求梳理', c1.id);
  const l1 = await task('用户调研', c2.id);
  const l2 = await task('竞品分析', c2.id);
  const l3 = await task('废弃方案', c2.id);
  const l4 = await task('开发联调', c1.id);
  const l5 = await task('上线公告', c1.id);
  const l6 = await task('今日必做', c1.id);
  const l7 = await task('已完成子项', c1.id);
  const l8 = await task('已关闭子项', c1.id);
  await status(l1.id, 'done');
  await status(l3.id, 'dropped');
  await status(l7.id, 'done');
  await status(l8.id, 'dropped');
  // depends only: l2 waits on done l1 (unlocked); l4 waits on todo l2 (blocked).
  await write(page, '/links', 'POST', { fromTaskId: l2.id, toTaskId: l1.id, kind: 'depends' });
  await write(page, '/links', 'POST', { fromTaskId: l4.id, toTaskId: l2.id, kind: 'depends' });
  // today: leaves + a container, plus the blocked leaf (soft hint stays).
  for (const row of [l6, c1, l4]) await write(page, '/today', 'POST', { taskId: row.id });
  return {
    graphId: graph.id, c1: c1.id, c2: c2.id, l1: l1.id, l2: l2.id, l3: l3.id,
    l4: l4.id, l5: l5.id, l6: l6.id, l7: l7.id, l8: l8.id,
  };
}

/** Pick the fixture graph by name through the header switcher. */
async function pickGraph(page) {
  await page.locator('.gg-graphs-btn').click();
  await page.waitForTimeout(400);
  const tab = page.getByRole('tab', { name: new RegExp(GRAPH) });
  await tab.waitFor({ timeout: 8000 });
  await tab.click();
  await page.waitForTimeout(1200);
}

async function shot(page, name) {
  await page.evaluate(() => { document.querySelector('.gg-main')?.scrollTo(0, 0); window.scrollTo(0, 0); });
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** Click one left-side task row by its exact title (lock hints may name it too). */
async function pickLeft(page, title) {
  const row = page.locator('.gg-dep-item')
    .filter({ has: page.locator('.gg-dn', { hasText: new RegExp(`^${title}$`) }) })
    .first();
  await row.waitFor({ timeout: 6000 });
  await row.click();
  await page.waitForTimeout(350);
}

/** Close the task drawer if it is open. */
async function closeDrawer(page) {
  const close = page.locator('.gg-side .gg-drawer-head button[aria-label="关闭"]');
  if (await close.count()) {
    await close.click();
    await page.locator('.gg-side').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(250);
  }
}

/** The before/after evidence views: dependency view, today, and the drawer. */
async function captureShots(page) {
  await openView(page, '依赖');
  await pickLeft(page, '竞品分析');
  await shot(page, 'deps');
  await openView(page, '今日');
  await shot(page, 'today');
  await openView(page, '依赖');
  await pickLeft(page, '需求梳理');
  await page.locator('.gg-dep-node.current').click();
  await page.locator('.gg-side').waitFor({ timeout: 6000 });
  await page.waitForTimeout(350);
  await shot(page, 'drawer');
  await closeDrawer(page);
}

async function runChecks(page, ids) {
  await openView(page, '依赖');
  await pickLeft(page, '竞品分析');
  await page.waitForTimeout(250);

  // --- left list: leaves and containers in two sections --------------------
  const sections = await page.locator('.gg-dep-sec').allInnerTexts();
  assert.ok(sections.some((text) => text.includes('可推进的 4 件')), `可推进 count: ${JSON.stringify(sections)}`);
  assert.ok(sections.some((text) => text.includes('容器 · 不能开工，只作为分组参考')), `容器 heading: ${JSON.stringify(sections)}`);
  assert.equal(await page.locator('.gg-dep-item[data-group="leaf"]').count(), 4, '可推进 has the 4 usable leaves');
  assert.equal(await page.locator('.gg-dep-item[data-group="container"]').count(), 2, '容器 section has c1 and c2');
  const leafIds = await page.locator('.gg-dep-item[data-group="leaf"]').evaluateAll((nodes) => nodes.map((node) => node.dataset.taskId));
  assert.deepEqual(new Set(leafIds), new Set([ids.l2, ids.l4, ids.l5, ids.l6]), 'only leaves in 可推进');
  const containerIds = await page.locator('.gg-dep-item[data-group="container"]').evaluateAll((nodes) => nodes.map((node) => node.dataset.taskId));
  assert.deepEqual(new Set(containerIds), new Set([ids.c1, ids.c2]), 'containers listed separately');

  const containerTexts = await page.locator('.gg-dep-item[data-group="container"]').allInnerTexts();
  assert.ok(containerTexts.some((text) => text.includes('6 子任务 · 4 未完成')), `c1 count: ${JSON.stringify(containerTexts)}`);
  assert.ok(containerTexts.some((text) => text.includes('3 子任务 · 1 未完成')), `c2 count (dropped excluded): ${JSON.stringify(containerTexts)}`);

  // Today's leaves appear in 可推进 with a today rank; the blocked one stays put.
  const rowOf = (id) => page.locator(`.gg-dep-item[data-task-id="${id}"]`);
  assert.match((await rowOf(ids.l6).locator('.gg-rank').innerText()).trim(), /^\d+$/, 'today leaf l6 keeps its rank');
  assert.match((await rowOf(ids.l4).locator('.gg-rank').innerText()).trim(), /^\d+$/, 'today blocked leaf l4 keeps its rank');
  assert.match(await rowOf(ids.l4).innerText(), /等 竞品分析/, 'blocked leaf carries soft hint with upstream title');
  assert.equal(await page.locator('.gg-dep-item [data-testid="gg-dep-blocked"]').count(), 1, 'only l4 is blocked (parent-child does not block)');
  assert.match(await rowOf(ids.l2).innerText(), /上游已完成/, 'unlocked leaf can show 上游已完成');
  const leftText = await page.locator('.gg-dep-list').innerText();
  assert.equal(leftText.includes('等上游'), false, 'no separate 等上游 group in the left list');
  assert.equal((await page.locator('.gg-dep-sec').allInnerTexts()).some((text) => text.includes('等上游')), false, 'no 等上游 section');

  // --- middle: belongs link + container mark --------------------------------
  const belongs = page.locator('.gg-dep-belongs [data-act="deps-open-parent"]');
  await belongs.waitFor({ timeout: 5000 });
  assert.equal((await belongs.innerText()).trim(), '产品上线 / 需求梳理', 'belongs shows the parent path');
  await belongs.click();
  await page.locator('.gg-side').waitFor({ timeout: 6000 });
  await page.waitForTimeout(300);
  assert.equal((await page.locator('.gg-drawer-title').innerText()).trim(), '需求梳理', '属于 opens the parent task');
  assert.equal((await page.locator('[data-testid="gg-drawer-container"]').innerText()).trim(), '3 子任务 · 1 未完成');
  // Drawer 属于 is clickable and opens the grandparent container.
  const drawerParent = page.locator('[data-act="drawer-open-parent"]');
  assert.match(await drawerParent.innerText(), /产品上线/, 'drawer 属于 names the parent path');
  await drawerParent.click();
  await page.waitForTimeout(500);
  assert.equal((await page.locator('.gg-drawer-title').innerText()).trim(), '产品上线', 'drawer 属于 opens the parent');
  assert.equal((await page.locator('[data-testid="gg-drawer-container"]').innerText()).trim(), '6 子任务 · 4 未完成');
  await closeDrawer(page);

  // Selecting a container shows the small N 子任务 mark on the current node.
  await pickLeft(page, '需求梳理');
  assert.equal((await page.locator('.gg-dep-node.current [data-testid="gg-dep-node-combo"]').innerText()).trim(), '3 子任务');
  // Selecting the blocked leaf is still allowed (dependency is a soft hint).
  await pickLeft(page, '开发联调');
  assert.match(await page.locator('.gg-dep-node.current').innerText(), /开发联调/);

  // --- right: no 下一步 card; 下一波 lists leaves only ------------------------
  const sideText = await page.locator('.gg-deps-side').innerText();
  assert.equal(sideText.includes('做完它之后'), false, 'old 下一步 card is gone');
  assert.equal(await page.locator('[data-act="wave-to-next"]').count(), 0, 'no wave-to-next button');
  assert.equal(await page.locator('.gg-deps-side h3', { hasText: /^下一步$/ }).count(), 0, 'no 下一步 heading');
  assert.equal(await page.locator('.gg-deps-side h3', { hasText: /^相关$/ }).count(), 1, '相关 card stays');
  assert.equal(await page.locator('.gg-deps-side h3', { hasText: /^这条链上的执行者$/ }).count(), 1, 'executors card stays');
  const wave = page.locator('[data-testid="gg-wave"]');
  const waveText = await wave.innerText();
  assert.match(waveText, /有 2 件叶子/, `wave count: ${waveText}`);
  assert.ok(waveText.includes('竞品分析') && waveText.includes('上线公告'), 'wave lists the unblocked leaves');
  for (const absent of ['产品上线', '需求梳理', '开发联调', '今日必做', '废弃方案']) {
    assert.equal(waveText.includes(absent), false, `wave must not list ${absent}`);
  }

  // Wave button adds exactly those two leaves — no container.
  await page.locator('[data-act="wave-to-today"]').click();
  await page.waitForTimeout(1200);
  const todayAfter = (await api(page, '/today')).json?.data ?? [];
  const todayIds = todayAfter.map((row) => row.taskId);
  assert.ok(todayIds.includes(ids.l2) && todayIds.includes(ids.l5), 'wave added its leaves to today');
  assert.equal(todayIds.includes(ids.c2), false, 'wave never adds a container');

  // --- today view: container row count + soft blocked hint -------------------
  await openView(page, '今日');
  const dayRow = (title) => page.locator('.gg-day-row')
    .filter({ has: page.locator('.gg-day-name', { hasText: new RegExp(`^${title}$`) }) })
    .first();
  const containerBadge = dayRow('产品上线').locator('[data-testid="gg-day-container"]');
  assert.equal((await containerBadge.innerText()).trim(), '6 子任务 · 4 未完成', 'today container row carries child counts');
  assert.equal((await dayRow('开发联调').locator('[data-testid="gg-day-blocked"]').innerText()).trim(), '等上游', 'blocked today row keeps soft hint');

  log('PASS deps view: leaf/container grouping, soft hints, wave leaves, today/drawer container counts, belongs links');
}

const { browser, page, failures } = await open({ width: 1600, height: 1000 });
page.setDefaultTimeout(12000);
try {
  await goto(page);
  const ids = await seed(page);
  log(`seeded ${GRAPH}`);
  // The graph list is read on mount: reload, then answer the shell overlay.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await page.locator('button[aria-label="Close"]').first().click({ timeout: 1500 }).catch(() => {});
  await openPanel(page);
  await pickGraph(page);
  assert.ok(await page.locator('.gg-page').count(), 'the 主线 panel did not open');

  await captureShots(page);
  log(`captured before/after evidence views in ${SHOTS}`);
  if (!CAPTURE_ONLY) {
    await runChecks(page, ids);
  }
  assert.deepEqual(failures.filter((item) => !/404/.test(item)), [], 'the page reported errors');
} finally {
  await browser.close();
}
