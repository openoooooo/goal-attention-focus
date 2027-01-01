/**
 * Real-browser verification for issue #46: the collapsible 「今日任务」 card in
 * the official `sidebar.footer.action` slot.
 *
 * Drives the real DSH web UI in a throwaway profile that loads THIS checkout
 * alongside dsh-better-workspace / dsh-cost-meter (and optionally dsh-usage),
 * with the smoke mock model and a several-second turn delay:
 *
 *   1. coexists with the other footer cards in the official slot: our card is
 *      a slot item, sits above Settings, never overlaps cost-meter, the sidebar
 *      has no horizontal overflow and the page reports no errors;
 *   2. starts collapsed (`今日` + N 个任务 + chevron), expands with today's
 *      order, 2-line title clamp with full `title`, one aggregate badge per
 *      task (待确认/未读 count, 进行中/待推进 no count, tooltip composition);
 *   3. clicking a task opens ONE popover above the card (layout not pushed),
 *      header title + N 个会话 + close, session status/title rows, empty state,
 *      switching tasks, close button/outside/Escape/collapse rules, no second
 *      level, current-session 当前 marker, and clicking a session opens it;
 *   4. live updates: pendingInteraction from the optional status fixture and a
 *      real turn finishing (running → unread) repaint within 1 s without a host
 *      snapshot read or any added timer; main-line task changes arrive on focus;
 *   5. collapsed rail chip + expand, dark theme, and a 390px mobile drawer.
 *
 * Screenshots go to GG_SHOTS (default /tmp/gg-today-card-shots), never the repo.
 *
 * Prerequisites (see AGENTS.md): a throwaway DSH_HOME/profile loading this
 * checkout with the smoke mock (`scripts/smoke-llm.mjs` loaded via the profile
 * patch, default model smoke-mock), started with GG_SMOKE_DELAY_MS >= 12000 so a
 * delegated turn stays running long enough to observe. The optional
 * `gg-status-fixture` client plugin (not committed; publishes pending
 * interactions on `window` event `gg-fixture-pending`) enables the 待确认
 * assertions; without it those checks are skipped.
 *
 *   GG_PORT=<port> GG_LOG=<boot log> GG_SHOTS=<dir> \
 *     node scripts/_gg-today-card-browser.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { open, goto, openPanel, log } from './_pw.mjs';

const SHOTS = process.env.GG_SHOTS || '/tmp/gg-today-card-shots';
mkdirSync(SHOTS, { recursive: true });

const stamp = Date.now() % 1_000_000;
const GRAPH = `今日任务卡片 ${stamp}`;
const LONG_TITLE = 'windows dsh 服务管理工具开发（这是一条故意写得很长的任务标题，用来验证任务行最多两行省略、悬停显示全文）';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until `check()` is true, or fail at the deadline. */
async function until(label, check, { timeout = 10000, every = 100 } = {}) {
  const started = Date.now();
  for (;;) {
    if (await check()) return Date.now() - started;
    if (Date.now() - started > timeout) throw new Error(`timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
  }
}

/** One plugin API call from inside the logged-in page. */
const api = (page, path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
  const response = await fetch(`/goal-graph/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}, { path, method, body });

const write = async (page, path, method, body) => {
  const result = await api(page, path, method, body);
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${path} -> ${result.status} ${JSON.stringify(result.json)}`);
  return result.json?.data;
};

const setPending = (page, detail) => page.evaluate((detail) => {
  window.dispatchEvent(new CustomEvent('gg-fixture-pending', { detail }));
}, detail);

const hasStatusFixture = (page) => page.evaluate(() =>
  (window.__DSH_BOOT__?.entries ?? []).some((entry) => entry.id === 'gg-status-fixture'));

/** Reorder today's list to the desired task ids (position 1 is the top). */
async function reorderToday(page, desiredIds) {
  for (let index = 0; index < desiredIds.length; index += 1) {
    await write(page, `/today/${desiredIds[index]}/move`, 'POST', { position: index + 1 });
  }
  const rows = (await api(page, '/today')).json?.data ?? [];
  assert.deepEqual(rows.map((row) => row.taskId), desiredIds, 'today order follows the reorder');
}

const badgeOfRow = (page, taskId) => page.locator(`[data-testid="gg-ft-task"][data-task-id="${taskId}"] [data-testid="gg-ft-badge"]`);
const badgeFacts = (page, taskId) => badgeOfRow(page, taskId).evaluate((node) => ({
  text: node.innerText.trim(),
  status: node.dataset.status,
  count: node.dataset.count,
  title: node.title,
  cls: node.className,
}));

const todayCardRequests = (page) => page.__cardRequests?.filter((url) => url.endsWith('/goal-graph/api/sidebar-today')).length ?? 0;

async function main() {
  const { browser, ctx, page, failures } = await open();
  const requestLog = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname.endsWith('/goal-graph/api/sidebar-today')) {
      requestLog.push(request.url());
    }
  });
  page.setDefaultTimeout(15000);
  const cardRequestCount = () => requestLog.length;

  /** Dismiss add-on setup guides (e.g. cost-meter's first-run card) for clean evidence. */
  const dismissGuides = async (target) => {
    for (const name of ['Got it', 'Dismiss guide']) {
      const button = target.getByRole('button', { name, exact: true });
      if (await button.count()) await button.first().click({ timeout: 2000 }).catch(() => {});
      await target.waitForTimeout(200);
    }
  };

  try {
    await goto(page);
    await dismissGuides(page);
    await openPanel(page);
    // Clear leftover today rows so this run's fixture is the whole list.
    for (const row of (await api(page, '/today')).json?.data ?? []) {
      await write(page, `/today/${row.taskId}`, 'DELETE');
    }
    const graph = await write(page, '/graphs', 'POST', { name: GRAPH });
    const makeTask = async (title) => write(page, '/tasks', 'POST', { graphId: graph.id, title });
    const t1 = await makeTask('完成发明的孵化最新的开发');
    const t2 = await makeTask('将 mattpocock/skills 引入到 专利库下并使用');
    const t3 = await makeTask('将 DSA 插件都本地维护一版，使用 superagent Agent 来维护。');
    const t4 = await makeTask(LONG_TITLE);
    const t5 = await makeTask('整理发布说明');
    for (const task of [t1, t2, t3, t4, t5]) {
      await write(page, '/today', 'POST', { taskId: task.id });
    }
    await reorderToday(page, [t1.id, t2.id, t3.id, t4.id, t5.id]);

    // t1: session-only playwright status fixture (待确认 via the fixture publisher) + an idle session.
    await write(page, '/executors', 'POST', { taskId: t1.id, sessionId: 'fixture-pending-1', label: '侧栏交互方案' });
    await write(page, '/executors', 'POST', { taskId: t1.id, sessionId: 'fixture-idle-2', label: '今天的回顾' });
    // t3: a real turn that will finish while we are not viewing it (未读), plus an idle fixture session.
    await write(page, '/executors', 'POST', { taskId: t3.id, sessionId: 'fixture-idle-3', label: '对比 dsh-cost-meter 样式' });
    await write(page, '/executors', 'POST', { taskId: t4.id, kind: 'human', label: '小王' });

    const realT2 = await write(page, `/delegate/${t2.id}`, 'POST', { pack: '验证进行中的一轮：请慢慢做。' });
    const realT3 = await write(page, `/delegate/${t3.id}`, 'POST', { pack: '验证未读的一轮：完成后先不查看。' });
    assert.ok(realT2?.sessionId && realT3?.sessionId, 'delegation created real sessions');
    log('seeded tasks and delegated sessions', realT2.sessionId, realT3.sessionId);

    // Reload for a fresh page (also clears any previous fixture pending state).
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await openPanel(page);
    const fixtureReady = await hasStatusFixture(page);
    if (fixtureReady) {
      await setPending(page, { action: 'set', sessionId: 'fixture-pending-1', kind: 'approval' });
    } else {
      log('WARN: gg-status-fixture not loaded; pendingInteraction checks use the idle session only');
    }

    // -----------------------------------------------------------------------
    // 1. Position and coexistence in the official sidebar.footer.action slot
    // -----------------------------------------------------------------------
    const layout = await page.evaluate(() => {
      const slot = document.querySelector('[data-slot="sidebar.footer.action"]');
      const card = document.querySelector('[data-testid="gg-ft-card"]');
      const cm = document.querySelector('.cm-footer-stack');
      const settingsButton = document.querySelector('[data-slot="sidebar.settings"] button');
      const sideCol = card?.closest('[class*="sidebarCol"]');
      const item = card?.closest('[data-slot-item]');
      const r = (el) => el ? el.getBoundingClientRect().toJSON() : null;
      return {
        inSlot: Boolean(card && slot && slot.contains(card)),
        slotItemName: item?.parentElement?.getAttribute('data-slot') ?? null,
        slotKind: slot?.getAttribute('data-slot') ?? null,
        card: r(card),
        cm: r(cm),
        settings: r(settingsButton),
        side: sideCol ? { rect: r(sideCol), scrollWidth: sideCol.scrollWidth, clientWidth: sideCol.clientWidth } : null,
        injectedOldSidebar: Boolean(document.querySelector('[data-gg-sidebar-goals]')),
        bootEntries: (window.__DSH_BOOT__?.entries ?? []).map((entry) => entry.id),
      };
    });
    assert.equal(layout.inSlot, true, 'the card is rendered in the official sidebar.footer.action slot');
    assert.equal(layout.card && layout.cm !== null, true, 'card and cost-meter card coexist');
    assert.equal(layout.card.top >= layout.cm.bottom - 1, true, 'our card sits below cost-meter without overlapping it');
    assert.equal(layout.card.bottom <= layout.settings.top + 1, true, 'our card sits above the Settings row');
    assert.equal(layout.injectedOldSidebar, false, 'no DOM-injected sidebar section remains');
    assert.ok(layout.bootEntries.includes('dsh-better-workspace'), 'dsh-better-workspace is loaded beside us');
    assert.ok(layout.bootEntries.includes('dsh-cost-meter'), 'dsh-cost-meter is loaded beside us');
    assert.ok(layout.side.scrollWidth <= layout.side.clientWidth + 1, 'the sidebar has no horizontal scroll');
    assert.equal(layout.card.width > 200, true, 'the card uses the wide sidebar width');
    log('PASS position/coexistence', JSON.stringify(layout.card), JSON.stringify(layout.cm));

    // -----------------------------------------------------------------------
    // 2. Default collapsed, expand, order, long title, aggregate badges
    // -----------------------------------------------------------------------
    const head = page.locator('[data-testid="gg-ft-head"]');
    assert.equal(await head.getAttribute('aria-expanded'), 'false', 'card starts collapsed');
    assert.match((await head.innerText()).replace(/\s+/g, ' '), /今日.*5 个任务/, 'collapsed header shows 今日 + 5 个任务');
    assert.equal(await page.locator('[data-testid="gg-ft-list"]').count(), 0, 'collapsed card renders no task list');
    await page.screenshot({ path: `${SHOTS}/after-collapsed-light.png` });

    await head.click();
    await page.waitForTimeout(300);
    assert.equal(await head.getAttribute('aria-expanded'), 'true', 'clicking the header expands the card');
    const rowIds = await page.locator('[data-testid="gg-ft-task"]').evaluateAll((nodes) => nodes.map((node) => node.dataset.taskId));
    const todayOrder = ((await api(page, '/today')).json?.data ?? []).map((row) => row.taskId);
    assert.deepEqual(rowIds, todayOrder, 'expanded rows follow today\'s order');
    assert.equal(await page.locator('[data-testid="gg-ft-task"]').count(), 5, 'all today tasks show, including session-less ones');
    const listText = await page.locator('[data-testid="gg-ft-list"]').innerText();
    assert.equal(/侧栏交互方案|今天的回顾|推到|todo|doing|筛选|未关联|优先级/.test(listText), false,
      'task rows do not show session names, pushed sentence, own status, filters, unassociated or priority');
    const longTitleNode = page.locator(`[data-testid="gg-ft-task"][data-task-id="${t4.id}"] .gg-ft-task-title`);
    assert.equal(await longTitleNode.getAttribute('title'), LONG_TITLE, 'long task title keeps the full title attribute');
    const clamp = await longTitleNode.evaluate((node) => {
      const style = getComputedStyle(node);
      return { clamp: style.webkitLineClamp || style.lineClamp, overflow: style.overflow, text: node.textContent };
    });
    assert.equal(String(clamp.clamp), '2', 'long title is clamped to 2 lines');
    assert.equal(clamp.text, LONG_TITLE, 'the full title is in the DOM (clamped visually)');

    await until('t2 running badge', async () => (await badgeFacts(page, t2.id)).status === 'running', { timeout: 6000 });
    let facts1 = await badgeFacts(page, t1.id);
    let facts2 = await badgeFacts(page, t2.id);
    let facts4 = await badgeFacts(page, t4.id);
    if (fixtureReady) {
      assert.equal(facts1.status, 'pending');
      assert.equal(facts1.count, '1');
      assert.equal(facts1.text, '待确认 1');
      assert.match(facts1.title, /待确认 1/);
      assert.match(facts1.title, /空闲 1/);
    }
    assert.equal(facts2.status, 'running');
    assert.equal(facts2.count, undefined, '进行中 carries no count');
    assert.equal(facts2.text, '进行中');
    assert.equal(facts2.title, '进行中 1');
    assert.equal(facts4.status, 'advance');
    assert.equal(facts4.count, undefined, '待推进 carries no count');
    assert.equal(facts4.text, '待推进');
    assert.equal(facts4.title, '暂无会话', 'a session-less task explains 暂无会话 on hover');
    log('PASS collapsed/expanded/badges');
    await page.screenshot({ path: `${SHOTS}/after-expanded-light.png` });

    // -----------------------------------------------------------------------
    // 3. Popover: above the card, single level, switch/close/open session
    // -----------------------------------------------------------------------
    const cardRectBefore = await page.locator('[data-testid="gg-ft-card"]').boundingBox();
    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t1.id}"]`).click();
    const pop = page.locator('[data-testid="gg-ft-pop"]');
    await pop.waitFor({ timeout: 3000 });
    assert.equal(await page.locator('[data-testid="gg-ft-pop"]').count(), 1, 'exactly one popover is open');
    const popRect = await pop.boundingBox();
    const cardRectAfter = await page.locator('[data-testid="gg-ft-card"]').boundingBox();
    const popBottom = popRect.y + popRect.height;
    assert.ok(popBottom <= cardRectAfter.y + 8 && popBottom >= cardRectAfter.y - 20,
      `popover sits just above the card (pop.bottom=${popBottom}, card.top=${cardRectAfter.y})`);
    assert.ok(Math.abs(cardRectAfter.height - cardRectBefore.height) < 2, 'opening the popover does not push the card/list layout');
    assert.equal(await pop.getAttribute('role'), 'dialog');
    const popText = await pop.innerText();
    assert.match(popText, /任务会话 · 2 个会话/, 'popover header shows the session count');
    assert.equal(await pop.locator('.gg-ft-pop-title').getAttribute('title'), '完成发明的孵化最新的开发', 'popover title keeps the full task title');
    assert.ok(await page.locator('[data-testid="gg-ft-pop-close"]').count(), 'close button exists');
    // No nested/second-level popover.
    assert.equal(await pop.locator('[role="dialog"], [data-testid="gg-ft-pop"]').count(), 0, 'no second-level popover inside');
    const sessionRows = page.locator('[data-testid="gg-ft-session"]');
    assert.equal(await sessionRows.count(), 2);
    const t1Sessions = await sessionRows.evaluateAll((nodes) => nodes.map((node) => ({ status: node.dataset.status, id: node.dataset.sessionId, text: node.innerText })));
    assert.equal(t1Sessions[0].id, 'fixture-pending-1');
    assert.equal(t1Sessions[0].status, fixtureReady ? 'pending' : 'idle');
    assert.match(t1Sessions[0].text, /侧栏交互方案/);
    assert.equal(t1Sessions[1].status, 'idle');
    assert.match(t1Sessions[1].text, /空闲/);
    await page.screenshot({ path: `${SHOTS}/after-popover-light.png` });

    // Switch to t2: same single popover, real running session.
    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t2.id}"]`).click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid="gg-ft-pop"]').count(), 1);
    assert.equal(await pop.getAttribute('data-task-id'), t2.id, 'clicking another task switches the popover');
    assert.match(await pop.innerText(), /任务会话 · 1 个会话/);
    const t2Sessions = await page.locator('[data-testid="gg-ft-session"]').evaluateAll((nodes) => nodes.map((node) => ({ status: node.dataset.status, text: node.innerText })));
    assert.equal(t2Sessions[0].status, 'running');
    assert.match(t2Sessions[0].text, /进行中/);
    assert.ok(t2Sessions[0].text.replace(/\s+/g, '').length > 4, 'session row shows a title');

    // Session-less task: empty state.
    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t4.id}"]`).click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid="gg-ft-pop-empty"]').innerText(), '这个任务暂时没有关联会话');
    assert.equal(await page.locator('[data-testid="gg-ft-session"]').count(), 0);
    assert.match(await pop.innerText(), /任务会话 · 0 个会话/);

    // Close button; outside click; Escape closes popover then collapses card.
    await page.locator('[data-testid="gg-ft-pop-close"]').click();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('[data-testid="gg-ft-pop"]').count(), 0, 'close button closes the popover');
    assert.equal(await head.getAttribute('aria-expanded'), 'true', 'closing the popover keeps the card expanded');

    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t1.id}"]`).click();
    await page.waitForTimeout(150);
    await page.mouse.click(900, 400); // conversation area: outside the card/popover
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid="gg-ft-pop"]').count(), 0, 'clicking outside closes the popover');
    assert.equal(await head.getAttribute('aria-expanded'), 'true');

    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t1.id}"]`).click();
    await page.waitForTimeout(150);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid="gg-ft-pop"]').count(), 0, 'Escape closes the popover first');
    assert.equal(await head.getAttribute('aria-expanded'), 'true', 'the card stays expanded after the first Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert.equal(await head.getAttribute('aria-expanded'), 'false', 'Escape with no popover collapses the expanded card');
    assert.equal(await page.locator('[data-testid="gg-ft-list"]').count(), 0);

    // Collapsing the card closes an open popover.
    await head.click();
    await page.waitForTimeout(200);
    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t1.id}"]`).click();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('[data-testid="gg-ft-pop"]').count(), 1);
    await head.click();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('[data-testid="gg-ft-pop"]').count(), 0, 'collapsing the card closes the popover');
    log('PASS popover open/switch/close rules');

    // -----------------------------------------------------------------------
    // 4. Live updates without host polling, then click a real session row
    // -----------------------------------------------------------------------
    await head.click();
    await page.waitForTimeout(200);
    const requestsBeforeLive = cardRequestCount();
    if (fixtureReady) {
      await setPending(page, { action: 'clear', sessionId: 'fixture-pending-1' });
      const cleared = await until('pendingInteraction clears → 待推进', async () => (await badgeFacts(page, t1.id)).status === 'advance', { timeout: 1000, every: 50 });
      assert.ok(cleared < 1000, `clearing pendingInteraction repainted in ${cleared}ms`);
      await setPending(page, { action: 'set', sessionId: 'fixture-pending-1', kind: 'question' });
      const shown = await until('pendingInteraction appears → 待确认', async () => (await badgeFacts(page, t1.id)).status === 'pending', { timeout: 1000, every: 50 });
      assert.ok(shown < 1000, `showing pendingInteraction repainted in ${shown}ms`);
    }
    // Wait for the real turns to finish while we are not viewing them → 未读.
    const finished = await until('real turns finish and show 未读', async () => {
      const facts = await badgeFacts(page, t3.id);
      return facts.status === 'unread';
    }, { timeout: 30000, every: 100 });
    log(`turns finished; t3 未读 appeared (waited ${finished}ms)`);
    const facts3 = await badgeFacts(page, t3.id);
    assert.equal(facts3.count, '1');
    assert.match(facts3.title, /未读 1/);
    assert.match(facts3.title, /空闲 1/);
    assert.equal(cardRequestCount(), requestsBeforeLive, 'live status updates never asked the host snapshot');

    // Open t3's popover: the real session row shows a status and title.
    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t3.id}"]`).click();
    await page.waitForTimeout(200);
    const t3Rows = page.locator('[data-testid="gg-ft-session"]');
    assert.equal(await t3Rows.count(), 2);
    const realRow = t3Rows.filter({ hasText: /未读/ }).first();
    const realRowText = await realRow.innerText();
    assert.match(realRowText, /未读/);
    await page.screenshot({ path: `${SHOTS}/after-expanded-unread.png` });

    // Click the real session row: popover closes and DSH opens the session.
    await realRow.click();
    await page.waitForTimeout(1200);
    assert.equal(await page.locator('[data-testid="gg-ft-pop"]').count(), 0, 'clicking a session row closes the popover');
    assert.equal(await head.getAttribute('aria-expanded'), 'true', 'opening a session keeps the card expanded');
    await page.locator('[contenteditable="true"][role="textbox"]').first().waitFor({ timeout: 8000 });
    // Current session marker follows uiWorkspace.openSession.
    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t3.id}"]`).click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-testid="gg-ft-current"]').count(), 1, 'the opened session is marked 当前');
    const currentRow = page.locator('[data-testid="gg-ft-session"]', { has: page.locator('[data-testid="gg-ft-current"]') });
    assert.equal(await currentRow.getAttribute('data-session-id'), realT3.sessionId, '当前 marks the opened real session');
    await page.locator('[data-testid="gg-ft-pop-close"]').click();
    await page.waitForTimeout(150);
    // Returning to 主线 and focusing catches up host-side changes.
    await page.getByRole('button', { name: '主线', exact: true }).first().click();
    await page.locator('.gg-page').waitFor({ timeout: 8000 });
    await page.waitForTimeout(500);
    const beforeFocus = cardRequestCount();
    const extra = await write(page, '/tasks', 'POST', { graphId: graph.id, title: '聚焦后新加入今天的任务' });
    await write(page, '/today', 'POST', { taskId: extra.id });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await until('focus refreshes the snapshot', async () => (await page.locator('[data-testid="gg-ft-task"]').count()) === 6, { timeout: 6000 });
    assert.ok(cardRequestCount() > beforeFocus, 'focus re-read the plugin snapshot once');
    log('PASS live updates and open-session path');

    // -----------------------------------------------------------------------
    // 5. Dark theme, collapsed rail, mobile drawer
    // -----------------------------------------------------------------------
    // The profile preference is system: emulate prefers-color-scheme and reload
    // so DSH's own theme presenter applies its dark palette (same tokens the UI
    // uses in dark mode), then capture the same collapsed/expanded/popover states.
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await dismissGuides(page);
    await openPanel(page);
    if (fixtureReady) await setPending(page, { action: 'set', sessionId: 'fixture-pending-1', kind: 'approval' });
    const darkHead = page.locator('[data-testid="gg-ft-head"]');
    await darkHead.waitFor({ timeout: 8000 });
    assert.equal(await darkHead.getAttribute('aria-expanded'), 'false');
    await page.screenshot({ path: `${SHOTS}/after-collapsed-dark.png` });
    await darkHead.click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/after-expanded-dark.png` });
    await page.locator(`[data-testid="gg-ft-task"][data-task-id="${t1.id}"]`).click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/after-popover-dark.png` });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert.equal(await darkHead.getAttribute('aria-expanded'), 'true', 'Escape closed only the dark popover');
    await darkHead.click();
    await page.waitForTimeout(200);
    // Back to light for the rail and mobile evidence.
    await page.emulateMedia({ colorScheme: 'light' });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await openPanel(page);
    await head.waitFor({ timeout: 8000 });
    assert.equal(await head.getAttribute('aria-expanded'), 'false');

    await page.locator('button[data-sidebar-toggle]').click();
    await page.waitForTimeout(900);
    assert.equal(await page.locator('[data-testid="gg-ft-card"]').count(), 0, 'the collapsed rail renders no wide card');
    const rail = page.locator('[data-testid="gg-ft-rail"]');
    await rail.waitFor({ timeout: 4000 });
    const railRect = await rail.boundingBox();
    assert.ok(railRect.width <= 40 && railRect.height <= 40, 'rail chip stays compact');
    const railButton = rail.locator('button');
    assert.match(await railButton.getAttribute('title'), /今日任务 · \d+ 个任务/);
    await page.screenshot({ path: `${SHOTS}/after-rail-light.png` });
    await railButton.click();
    await page.waitForTimeout(900);
    await page.locator('[data-testid="gg-ft-card"]').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('[data-testid="gg-ft-head"]').getAttribute('aria-expanded'), 'false',
      'expanding the sidebar shows the card collapsed by default');
    log('PASS dark theme and collapsed rail');

    // Mobile drawer at 390x844.
    await browser.close();
    const mobile = await open({ width: 390, height: 844, isMobile: true, hasTouch: true });
    try {
      await goto(mobile.page);
      await dismissGuides(mobile.page);
      const openSidebar = mobile.page.getByRole('button', { name: 'Open sidebar' });
      await openSidebar.first().click({ timeout: 5000 });
      await mobile.page.waitForTimeout(800);
      const mCard = mobile.page.locator('[data-testid="gg-ft-card"]');
      await mCard.waitFor({ timeout: 8000 });
      const mHead = mobile.page.locator('[data-testid="gg-ft-head"]');
      const overflow = await mobile.page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        card: document.querySelector('[data-testid="gg-ft-card"]')?.getBoundingClientRect().toJSON(),
        vw: innerWidth,
      }));
      assert.ok(overflow.doc <= 1, `mobile page has no horizontal scroll (${overflow.doc})`);
      assert.ok(overflow.card.left >= 0 && overflow.card.right <= overflow.vw + 1, 'mobile card fits the viewport');
      await mobile.page.screenshot({ path: `${SHOTS}/after-collapsed-mobile.png` });
      await mHead.click();
      await mobile.page.waitForTimeout(300);
      await mobile.page.locator('[data-testid="gg-ft-task"]').first().click();
      await mobile.page.waitForTimeout(300);
      const mPop = mobile.page.locator('[data-testid="gg-ft-pop"]');
      const popBox = await mPop.boundingBox();
      assert.ok(popBox.x >= 0 && popBox.x + popBox.width <= overflow.vw + 1 && popBox.y >= 0, 'mobile popover stays in the viewport');
      await mobile.page.screenshot({ path: `${SHOTS}/after-popover-mobile.png` });
      assert.deepEqual(mobile.failures.filter((item) => !/404/.test(item)), [], 'mobile page reported no errors');
    } finally {
      await mobile.browser.close();
    }
    log('PASS mobile narrow layout');

    assert.deepEqual(failures, [], 'the desktop page reported no console/page errors');
    log(`PASS issue #46 browser card regression (snapshot GETs=${cardRequestCount()})`);
  } finally {
    await browser.close().catch(() => {});
  }
}

try {
  await main();
} catch (error) {
  log('FAIL', error?.stack || String(error));
  process.exitCode = 1;
}
