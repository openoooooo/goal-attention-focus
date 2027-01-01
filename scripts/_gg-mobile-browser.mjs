/**
 * Real-browser phone regression for issue #15: the four views, the task drawer
 * and 添加执行者 must be usable at 390×844 and 360×800, and the page itself must
 * never scroll sideways.
 *
 * The bug: the stylesheet only had 1440/1240px breakpoints. On a phone the
 * 今日 session column kept its 272px width (leaving the list ~60px and wrapping
 * titles one character per line), tree rows could not show the task name, the
 * header overflowed, and the drawer/actions assumed a mouse and a wide screen.
 *
 * This script drives the real UI against a throwaway DSH profile that loads THIS
 * checkout (see AGENTS.md) and seeds its own graph through the page's API. It
 * checks, for both viewports:
 *   - no horizontal page scroll in 今日 / 结构树 / 依赖 / 收集箱;
 *   - the 今日 list owns the full width, titles stay readable, 会话 starts as a
 *     one-line bottom strip and expands into a sheet with its actions;
 *   - every tree row shows its name and always-visible touch actions;
 *   - the 视图 tabs scroll, and 图切换器 / ＋新图 / 新建任务 stay reachable;
 *   - the task drawer is full-screen with a pinned close button;
 *   - 添加执行者 fits the viewport, keeps its footer reachable, uses 16px fields
 *     and can actually submit a human executor.
 *
 * Screenshots are review evidence, not repository content: they go to
 * /tmp/gg-mobile-shots by default and are never committed (AGENTS.md).
 *
 * Prerequisites: a throwaway DSH profile that loads this checkout and has a
 * workspace (see AGENTS.md). Run:
 *
 *   GG_PORT=<port> GG_LOG=<boot log> node scripts/_gg-mobile-browser.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { open, goto, openView, dismissMask, log } from './_pw.mjs';

const SHOTS = process.env.GG_SHOTS || '/tmp/gg-mobile-shots';
mkdirSync(SHOTS, { recursive: true });

const stamp = Date.now() % 1_000_000;
const token = `M${stamp}`;
const GRAPH = `手机适配 ${token}`;
const HUMAN = `手机测试人${stamp}`;
/** One plugin API call from inside the logged-in page. */
const api = (page, path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
  const response = await fetch(`/goal-graph/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}, { path, method, body });

/** Same call, but the fixture fails loudly instead of limping on a 4xx. */
async function write(page, path, method, body) {
  const result = await api(page, path, method, body);
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${path} -> ${result.status}`);
  return result.json?.data;
}

/** Seed the graph the phone checks read. Returns the fixture facts. */
async function seed(page) {
  // 今日 is a projection over the whole home, not per graph: clear rows left by
  // earlier runs so this fixture's three rows are the ones the checks read
  // (and the first row — the drawer's default task — is ours).
  const oldRows = (await api(page, '/today')).json?.data ?? [];
  for (const row of oldRows) await write(page, `/today/${row.taskId}`, 'DELETE');
  const graph = await write(page, '/graphs', 'POST', { name: GRAPH });
  assert.ok(graph?.id, 'create the phone fixture graph');
  const task = async (title, parentId = null) => {
    const made = await write(page, '/tasks', 'POST', { graphId: graph.id, parentId, title });
    assert.ok(made?.id, `create task ${title}`);
    return made;
  };
  const root = await task('上线新版官网');
  const price = await task('补齐定价页文案与截图', root.id);
  const pay = await task('联调支付回调', root.id);
  const retry = await task('处理超时重试与兜底提示', pay.id);
  const notice = await task('准备发布公告与客服话术', root.id);
  const long = await task('调研竞品首页改版（这条标题故意写得长一些，用来验证窄屏下的两行省略行为）', root.id);
  // Deep enough to need the capped phone indent and its 「更深」 hint.
  const deep3 = await task('处理完重试后补一条复盘', retry.id);
  const deep4 = await task('复盘里再拆一个跟进项', deep3.id);
  for (const row of [price, pay, notice]) await write(page, '/today', 'POST', { taskId: row.id });
  await write(page, `/today/${price.id}/pushed`, 'POST', { pushed: true });
  await write(page, `/today/${price.id}/intent`, 'POST', { intent: '把定价页三段文案定稿' });
  await write(page, '/executors', 'POST', { taskId: price.id, kind: 'human', label: '小王' });
  // A real workspace session keeps 会话's groups/actions meaningful. A profile
  // with no session still exercises the collapsed/expanded sheet itself.
  const sessions = (await api(page, '/sessions')).json?.data?.sessions ?? [];
  const idle = sessions.find((session) => !session.running) ?? sessions[0];
  if (idle?.sessionId) {
    const mounted = await api(page, '/executors', 'POST', { taskId: pay.id, sessionId: idle.sessionId, label: '支付联调' });
    assert.ok(mounted.status >= 200 && mounted.status < 300, `mount session ${mounted.status}`);
  }
  return { graph, taskIds: [root, price, pay, retry, notice, long, deep3, deep4].map((row) => row.id), hasSession: Boolean(idle?.sessionId) };
}

/** Open the 主线 panel on a phone: the shell's sidebar is an overlay there. */
async function openPanelMobile(page) {
  if (await page.locator('.gg-page').count()) return;
  const openSidebar = page.getByRole('button', { name: 'Open sidebar' });
  if (await openSidebar.count()) {
    await openSidebar.first().click({ timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(900);
  }
  const entry = page.getByRole('button', { name: '主线', exact: true });
  await entry.first().waitFor({ timeout: 15000 });
  await entry.first().click({ timeout: 5000 });
  await page.locator('.gg-page').waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  // The overlay sidebar has no close button of its own; Esc closes the shell
  // layer without touching the plugin (nothing is open in it yet).
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(500);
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

/** Assert the page itself does not scroll sideways. */
async function noHorizontalScroll(page, context) {
  const box = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert.ok(box.doc <= box.innerWidth, `${context}: document scrolls horizontally (${box.doc} > ${box.innerWidth})`);
  assert.ok(box.body <= box.innerWidth, `${context}: body scrolls horizontally (${box.body} > ${box.innerWidth})`);
  return box;
}

/** Assert one element is visible and fully inside the viewport. */
async function insideViewport(page, locator, label, { minWidth = 1, minHeight = 1 } = {}) {
  const box = await locator.boundingBox();
  assert.ok(box, `${label}: no box`);
  const size = page.viewportSize();
  assert.ok(box.width >= minWidth, `${label}: width ${box.width} < ${minWidth}`);
  assert.ok(box.height >= minHeight, `${label}: height ${box.height} < ${minHeight}`);
  assert.ok(box.x >= -0.5 && box.x + box.width <= size.width + 0.5, `${label}: horizontally outside ${size.width}px (${box.x}..${box.x + box.width})`);
  assert.ok(box.y >= -0.5 && box.y + box.height <= size.height + 0.5, `${label}: vertically outside ${size.height}px (${box.y}..${box.y + box.height})`);
  return box;
}

/** Scroll the plugin's own main column back to the top between checks. */
async function top(page) {
  await page.evaluate(() => {
    document.querySelector('.gg-main')?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(150);
}

async function shot(page, name) {
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** The phone checks for one viewport. */
async function checkViewport(page, width, height, fixture) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(450);
  await top(page);
  log(`viewport ${width}x${height}`);
  await noHorizontalScroll(page, `${width}px`);

  // --- 今日 ---------------------------------------------------------------
  await openView(page, '今日');
  await top(page);
  const main = await page.locator('.gg-main').boundingBox();
  assert.ok(main && main.width >= width - 2, `${width}: 今日 list is not full-width (${main?.width})`);
  await insideViewport(page, page.locator('.gg-day-main').first(), `${width}: 今日 row tap area`, { minHeight: 44 });
  await insideViewport(page, page.locator('[data-testid="gg-day-push"]').first(), `${width}: 推动`, { minWidth: 32, minHeight: 44 });
  const barMode = await page.locator('.gg-bar-sessions').getAttribute('data-open');
  assert.equal(barMode, 'false', `${width}: 会话 must start collapsed`);
  const sessionsBody = page.locator('#gg-sessions-body');
  assert.equal(await sessionsBody.isVisible(), false, `${width}: collapsed 会话 paint must stay hidden`);

  const toggle = page.locator('.gg-sessions-toggle');
  await insideViewport(page, toggle, `${width}: 会话 strip`, { minHeight: 44 });

  const dayNames = page.locator('.gg-day-name');
  assert.ok((await dayNames.count()) >= 3, `${width}: expected the seeded 今日 rows`);
  for (let index = 0; index < 3; index += 1) {
    const name = dayNames.nth(index);
    await name.scrollIntoViewIfNeeded();
    const box = await insideViewport(page, name, `${width}: 今日 title ${index + 1}`, { minWidth: 60 });
    assert.ok(box.height <= 70, `${width}: 今日 title ${index + 1} wraps into ${box.height}px (one char per line)`);
  }
  await top(page);
  const switches = page.locator('.gg-dayswitch .gg-seg-b');
  assert.equal(await switches.count(), 4, `${width}: four day switches`);
  for (let index = 0; index < 4; index += 1) {
    await insideViewport(page, switches.nth(index), `${width}: day switch ${index + 1}`, { minWidth: 24, minHeight: 28 });
  }
  const more = page.locator('.gg-day-acts .gg-more').first();
  assert.equal(await more.evaluate((node) => getComputedStyle(node).opacity), '1', `${width}: 交给 Agent/记一笔/移出 still need hover`);
  // Every day switch is a real click: tomorrow shows its own (empty) list, today returns.
  await switches.nth(1).click();
  await page.waitForTimeout(500);
  assert.ok(((await page.locator('[data-testid="gg-today-date"]').innerText()) ?? '').includes('明天'), `${width}: 明天 did not switch the list`);
  await switches.nth(0).click();
  await page.waitForTimeout(500);
  await top(page);
  await noHorizontalScroll(page, `${width}: 今日`);
  await shot(page, `today-${width}`);

  // 会话 starts as a strip and opens into a sheet; its rows keep their action.
  await toggle.click();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.gg-bar-sessions').getAttribute('data-open'), 'true', `${width}: 会话 did not expand`);
  assert.equal(await sessionsBody.isVisible(), true, `${width}: expanded 会话 body is hidden`);
  await insideViewport(page, page.locator('.gg-bar-sessions'), `${width}: 会话 sheet`, { minWidth: width - 2 });
  if (fixture.hasSession) {
    const groupLabels = await page.locator('.gg-group h4').allInnerTexts();
    assert.ok(groupLabels.some((text) => /(待确认|进行中|未读|空闲)/.test(text)), `${width}: 会话 groups are missing`);
    const row = page.locator('.gg-srow').first();
    await row.waitFor({ timeout: 5000 });
    await insideViewport(page, row, `${width}: 会话 row`, { minHeight: 44 });
    const action = row.locator('button', { hasText: /打开|回答|看结果/ });
    assert.ok(await action.count(), `${width}: 会话 row has no 打开/回答/看结果 action`);
    await insideViewport(page, action.first(), `${width}: 会话 row action`, { minHeight: 44 });
  }
  await noHorizontalScroll(page, `${width}: 会话 sheet`);
  await shot(page, `sessions-${width}`);
  await toggle.click();
  await page.waitForTimeout(350);

  // --- 结构树 -------------------------------------------------------------
  await openView(page, '结构树');
  await top(page);
  const rows = page.locator('.gg-row');
  assert.ok((await rows.count()) >= 5, `${width}: seeded tree rows are missing`);
  for (let index = 0; index < 5; index += 1) {
    const row = rows.nth(index);
    const name = row.locator('.gg-name');
    await row.scrollIntoViewIfNeeded();
    await insideViewport(page, row, `${width}: tree row ${index + 1}`, { minHeight: 44 });
    await insideViewport(page, name, `${width}: tree name ${index + 1}`, { minWidth: 80 });
    const acts = row.locator('.gg-acts');
    await insideViewport(page, acts, `${width}: tree actions ${index + 1}`);
    assert.equal(await acts.evaluate((node) => getComputedStyle(node).opacity), '1', `${width}: tree actions depend on hover`);
    const addToday = row.locator('[data-act="add-today"][aria-label="加入今天"]');
    assert.ok(await addToday.count(), `${width}: 加入今天 is not touch reachable`);
    await insideViewport(page, addToday, `${width}: tree 加入今天`, { minWidth: 32, minHeight: 44 });
  }
  // A 4-level-deep row keeps a usable title: the indent stops at three levels.
  const deep = page.locator('.gg-row[data-depth="4"]').first();
  await deep.waitFor({ timeout: 5000 });
  await deep.scrollIntoViewIfNeeded();
  await insideViewport(page, deep.locator('.gg-name'), `${width}: deep tree name`, { minWidth: 80 });
  await insideViewport(page, deep.locator('.gg-deep'), `${width}: 更深 hint`, { minWidth: 20, minHeight: 16 });
  await noHorizontalScroll(page, `${width}: 结构树`);
  await top(page);
  await shot(page, `tree-${width}`);

  // --- 依赖 / 收集箱 ------------------------------------------------------
  await openView(page, '依赖');
  await top(page);
  await noHorizontalScroll(page, `${width}: 依赖`);
  await shot(page, `deps-${width}`);
  await openView(page, '收集箱');
  await top(page);
  await noHorizontalScroll(page, `${width}: 收集箱`);
  await shot(page, `inbox-${width}`);

  // --- header -------------------------------------------------------------
  const graphButton = page.locator('.gg-graphs-btn');
  await insideViewport(page, graphButton, `${width}: graph switcher`, { minHeight: 44 });
  const newTask = page.locator('.gg-bar > .gg-btn.primary');
  await insideViewport(page, newTask, `${width}: 新建任务`, { minWidth: 44, minHeight: 44 });
  const tabs = page.locator('.gg-tabs');
  const tabMetrics = await tabs.evaluate((node) => ({ scroll: node.scrollWidth, client: node.clientWidth }));
  assert.ok(tabMetrics.scroll >= tabMetrics.client, `${width}: tab strip does not scroll`);
  await tabs.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
  await page.waitForTimeout(250);
  await insideViewport(page, page.locator('.gg-tab').last(), `${width}: last 视图 tab after scrolling`);
  await tabs.evaluate((node) => { node.scrollLeft = 0; });
  const newGraphToggle = page.locator('.gg-newgraph-toggle');
  await insideViewport(page, newGraphToggle, `${width}: ＋新图`, { minWidth: 32, minHeight: 44 });
  await newGraphToggle.click();
  await page.waitForTimeout(250);
  await insideViewport(page, page.locator('#gg-newgraph-box .gg-input'), `${width}: 建图 input`, { minHeight: 32 });
  await newGraphToggle.click();
  await page.waitForTimeout(200);

  // --- 任务抽屉 -----------------------------------------------------------
  await openView(page, '今日');
  await top(page);
  await page.locator(`.gg-day-row[data-task-id="${fixture.taskIds[2]}"] .gg-day-main`).click();
  const drawer = page.locator('.gg-side');
  await drawer.waitFor({ timeout: 5000 });
  // The drawer covers the phone sheet, but its scope still follows the task.
  assert.equal(await page.locator('[data-testid="gg-session-scope-task"]').getAttribute('aria-pressed'), 'true', `${width}: bar does not default to 这个任务`);
  if (fixture.hasSession) {
    assert.equal(await page.locator('.gg-bar-sessions .gg-srow').count(), 1, `${width}: task scope lists another task`);
    assert.match(await page.locator('.gg-side [data-testid="gg-exec-status"]').first().innerText(), /空闲/, `${width}: drawer status`);
  }
  await insideViewport(page, drawer, `${width}: task drawer`, { minWidth: width - 1, minHeight: height - 1 });
  const drawerClose = drawer.locator('.gg-drawer-head button[aria-label="关闭"]');
  await insideViewport(page, drawerClose, `${width}: drawer close`, { minWidth: 44, minHeight: 44 });
  await noHorizontalScroll(page, `${width}: drawer`);
  await shot(page, `drawer-${width}`);
  await drawerClose.click();
  await drawer.waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForTimeout(300);

  // --- 添加执行者 dialog --------------------------------------------------
  await page.locator('.gg-day-main').first().click();
  await drawer.waitFor();
  await page.locator('[data-testid="gg-add-executor"]').click();
  const dialog = page.getByRole('dialog', { name: '添加执行者' });
  await dialog.waitFor({ timeout: 5000 });
  const modal = await insideViewport(page, dialog, `${width}: 添加执行者`, { minWidth: 200 });
  assert.ok(modal.width <= width - 20, `${width}: dialog wider than calc(100vw - 24px) (${modal.width})`);
  const submit = dialog.locator('[data-testid="gg-executor-submit"]');
  await insideViewport(page, submit, `${width}: dialog submit`, { minHeight: 44 });
  await dialog.locator('[data-testid="gg-add-kind-human"]').click();
  await page.waitForTimeout(350); // let the selected chip finish its colour transition
  const nameInput = dialog.locator('[data-testid="gg-human-name"]');
  const humanName = `${HUMAN}-${width}`;
  await nameInput.fill(humanName);
  assert.ok(parseFloat(await nameInput.evaluate((node) => getComputedStyle(node).fontSize)) >= 16, `${width}: dialog input is under 16px`);
  await noHorizontalScroll(page, `${width}: dialog`);
  await shot(page, `add-executor-${width}`);
  await submit.click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  const human = page.locator('[data-testid="gg-exec-row-human"]', { hasText: humanName });
  await human.first().waitFor({ timeout: 8000 });
  log(`PASS ${width}x${height}: layout, tree names, sessions sheet, drawer, add-executor`);
  await drawer.locator('.gg-drawer-head button[aria-label="关闭"]').click().catch(() => {});
  await drawer.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
}

async function main() {
  // deviceScaleFactor 2 matches a real phone capture (and the before evidence).
  const { browser, page, failures } = await open({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  page.setDefaultTimeout(12000);
  try {
    await goto(page);
    const fixture = await seed(page);
    log(`seeded ${GRAPH} (session: ${fixture.hasSession ? 'yes' : 'no'})`);

    // The graph list is read on mount: reload, then answer the shell overlay.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500);
    await dismissMask(page);
    await openPanelMobile(page);
    await pickGraph(page);
    assert.ok(await page.locator('.gg-page').count(), 'the 主线 panel did not open');
    assert.ok(await page.locator('.gg-bar-sessions').count(), '今日 should carry 会话');

    await checkViewport(page, 390, 844, fixture);
    await checkViewport(page, 360, 800, fixture);

    assert.deepEqual(failures.filter((item) => !/404/.test(item)), [], 'the page reported errors');
    log(`PASS issue #15 phone regression (screenshots: ${SHOTS})`);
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
