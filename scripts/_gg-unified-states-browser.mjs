/**
 * Real-browser verification for issue #48: unified session four-state logic
 * (待确认 / 进行中 / 未读 / 空闲), receipt as a separate hint, declared waiting
 * ignored for state, and coexistence with better-workspace / cost-meter / usage.
 *
 * Prerequisites (AGENTS.md): a throwaway DSH_HOME/profile loading THIS checkout
 * plus dsh-better-workspace, dsh-cost-meter and optionally @linxin666/dsh-usage,
 * with scripts/smoke-llm.mjs mounted and GG_SMOKE_DELAY_MS >= 12000 so a turn
 * stays running long enough. The optional temporary `gg-status-fixture` client
 * plugin (not committed) must publish fake pending interactions on the window
 * event `gg-fixture-pending` (`{ action: 'set'|'clear', sessionId, kind }`) via
 * `ctx.uiSession.registerPendingInteraction`, so 待确认 is driven by DSH's real
 * status table. Screenshots go to GG_SHOTS (default /tmp/gg48-shots).
 *
 * Use GG_PHASE=before (baseline checkout) to seed the same scenario and capture
 * the before screenshot; GG_PHASE=after additionally asserts the new states.
 *   GG_PORT=<port> GG_LOG=<boot log> GG_SHOTS=<dir> GG_PHASE=after \
 *     GG_SMOKE_DELAY_MS=15000 node scripts/_gg-unified-states-browser.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { open, goto, openPanel, log } from './_pw.mjs';

const PHASE = process.env.GG_PHASE || 'after';
const SHOTS = process.env.GG_SHOTS || '/tmp/gg48-shots';
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(label, check, { timeout = 30000, every = 200 } = {}) {
  const started = Date.now();
  for (;;) {
    if (await check()) return Date.now() - started;
    if (Date.now() - started > timeout) throw new Error(`timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
  }
}

const api = (page, path, method = 'GET', body) => page.evaluate(async ({ path, method, body }) => {
  const response = await fetch(`/goal-graph/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}, { path, method, body });

async function write(page, path, method, body) {
  const result = await api(page, path, method, body);
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${path} -> ${result.status} ${JSON.stringify(result.json)}`);
  return result.json?.data;
}

/** Only this optional sibling route (dsh-usage probing an uninstalled plugin) may 404. */
const ALLOWED_EXTERNAL_404_PATHS = new Set(['/api/dsh-chatgpt-subscription/hub/overview']);

function assertPageClean(phase, failures, notFound) {
  const unexpected404 = notFound.filter((url) => !ALLOWED_EXTERNAL_404_PATHS.has(new URL(url).pathname));
  assert.deepEqual(unexpected404, [], `${phase}: unexpected 404 responses ${JSON.stringify(notFound)}`);
  assert.equal(notFound.some((url) => new URL(url).pathname.startsWith('/goal-graph/')), false,
    `${phase}: no /goal-graph 404`);
  const pageErrors = failures.filter((item) => item.startsWith('PAGEERR'));
  assert.deepEqual(pageErrors, [], `${phase}: no page errors ${JSON.stringify(pageErrors)}`);
  const non404Console = failures.filter((item) => !item.startsWith('PAGEERR')
    && !/^CONSOLE Failed to load resource: the server responded with a status of 404/.test(item));
  assert.deepEqual(non404Console, [], `${phase}: no other console errors ${JSON.stringify(non404Console)}`);
  const console404 = failures.filter((item) => /^CONSOLE Failed to load resource: the server responded with a status of 404/.test(item));
  if (console404.length) assert.ok(notFound.length > 0, `${phase}: 404 console entry without a matching response`);
}

const setPending = (page, detail) => page.evaluate((detail) => {
  window.dispatchEvent(new CustomEvent('gg-fixture-pending', { detail }));
}, detail);

async function main() {
  const { browser, page, failures } = await open({ width: 1600, height: 1000 });
  page.setDefaultTimeout(15000);
  const notFound = [];
  page.on('response', (response) => {
    if (response.status() === 404) notFound.push(response.url());
  });
  const stamp = Date.now() % 1_000_000;
  try {
    await goto(page);
    await openPanel(page);
    // Clear leftover today rows so this run's list is the whole page.
    for (const row of (await api(page, '/today')).json?.data ?? []) {
      await write(page, `/today/${row.taskId}`, 'DELETE');
    }
    const graph = await write(page, '/graphs', 'POST', { name: `统一四态 ${PHASE} ${stamp}` });
    const makeTask = (title) => write(page, '/tasks', 'POST', { graphId: graph.id, title });
    const tPending = await makeTask('确认方案');
    const tRunning = await makeTask('慢跑进行中');
    const tUnread = await makeTask('跑完未读');
    const tReceipt = await makeTask('有回执的空闲会话任务');
    const tDeclared = await makeTask('声明等待但空闲任务');
    const tReceiptOnly = await makeTask('只有回执无挂载');
    const tIdle = await makeTask('空闲会话任务');
    for (const task of [tPending, tRunning, tUnread, tReceipt, tDeclared, tReceiptOnly, tIdle]) {
      await write(page, '/today', 'POST', { taskId: task.id });
    }
    // Put the four-state rows first so the evidence screenshot shows their chips/tags.
    const desiredOrder = [tPending.id, tRunning.id, tUnread.id, tReceipt.id, tDeclared.id, tReceiptOnly.id, tIdle.id];
    for (let index = 0; index < desiredOrder.length; index += 1) {
      await write(page, `/today/${desiredOrder[index]}/move`, 'POST', { position: index + 1 });
    }

    // Fixture mounts: pending (temporary status fixture), idle, declared-waiting,
    // and an idle mount that carries an unjudged receipt.
    await write(page, '/executors', 'POST', { taskId: tPending.id, sessionId: 'fixture-pending-1', label: '待确认会话' });
    await write(page, '/executors', 'POST', { taskId: tReceipt.id, sessionId: 'fixture-idle-receipt', label: '有回执的空闲会话' });
    const declaredMount = await write(page, '/executors', 'POST', { taskId: tDeclared.id, sessionId: 'fixture-declared-wait', label: '声明等待会话' });
    await write(page, `/executors/${declaredMount.id}`, 'PATCH', { state: 'waiting' });
    await write(page, '/executors', 'POST', { taskId: tIdle.id, sessionId: 'fixture-idle-2', label: '空闲会话' });
    // Receipts: one on a mounted idle session (must not change its state), one on
    // a task with no mount at all (must live in the separate 回执 area).
    await write(page, '/receipts', 'POST', { taskId: tReceipt.id, text: '结论：请判断这个回执' });
    await write(page, '/receipts', 'POST', { taskId: tReceiptOnly.id, text: '结论：只有回执没有挂载' });

    // Reload so the page has the graph, today rows and fixture mounts.
    const dismissGuides = async (target) => {
      for (const name of ['Got it', 'Dismiss guide']) {
        const button = target.getByRole('button', { name, exact: true });
        if (await button.count()) await button.first().click({ timeout: 2000 }).catch(() => {});
        await target.waitForTimeout(200);
      }
    };
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await dismissGuides(page);
    await openPanel(page);
    await dismissGuides(page);
    await until('bar rows mounted', async () => (await page.locator('[data-testid="gg-srow"]').count()) >= 4, { timeout: 15000 });

    // Pending interaction is driven through DSH's real pending registry by the
    // temporary fixture plugin; reload does not clear it only because we set it after reload.
    await setPending(page, { action: 'set', sessionId: 'fixture-pending-1', kind: 'approval' });

    // 1) Start the turn that will finish while we are on 主线 → 未读.
    const unreadDelegate = await write(page, `/delegate/${tUnread.id}`, 'POST', { pack: '验证未读：完成后不要打开这个会话。' });
    assert.ok(unreadDelegate?.sessionId);
    const delayMs = Number(process.env.GG_SMOKE_DELAY_MS || 15000);
    await sleep(delayMs + 2500);
    // Refresh loads the new mount row and the bar; the finished unviewed turn shows 未读.
    // Baseline (GG_PHASE=before) is the only phase allowed to match the old 待读 label.
    const unreadLabel = PHASE === 'after' ? /未读/ : /(未读|待读)/;
    await page.locator('.gg-head button', { hasText: '刷新' }).first().click();
    await page.waitForTimeout(1200);
    const unreadChip = page.locator(`[data-testid="gg-day-row"][data-task-id="${tUnread.id}"] [data-testid="gg-exec-status"]`);
    await until(`t-unread chip shows ${PHASE === 'after' ? '未读' : '未读/待读'}`, async () => unreadLabel.test(await unreadChip.innerText()), { timeout: 12000 });

    // 2) Start a new slow turn for 进行中; refresh loads its mount row while it runs.
    const runningDelegate = await write(page, `/delegate/${tRunning.id}`, 'POST', { pack: '验证进行中：请慢慢做。' });
    assert.ok(runningDelegate?.sessionId);
    await page.locator('.gg-head button', { hasText: '刷新' }).first().click();
    await page.waitForTimeout(1200);
    const runningChip = page.locator(`[data-testid="gg-day-row"][data-task-id="${tRunning.id}"] [data-testid="gg-exec-status"]`);
    const runningLabel = PHASE === 'after' ? /进行中/ : /(进行中|在跑)/;
    await until(`t-running chip shows ${PHASE === 'after' ? '进行中' : '进行中/在跑'}`, async () => runningLabel.test(await runningChip.innerText()), { timeout: 8000 });
    await page.waitForTimeout(500);

    // Screenshot the 今日 main view with the session bar (same seed, viewport, light theme).
    await page.screenshot({ path: `${SHOTS}/${PHASE}-main-light.png` });
    const barText = await page.locator('.gg-bar-sessions').innerText().catch(() => '');
    log(`${PHASE} bar text:`, barText.replace(/\s+/g, ' ').slice(0, 500));

    if (PHASE === 'after') {
      // ----- Four-state bar assertions -----
      const headings = await page.locator('.gg-bar-sessions h4').evaluateAll((nodes) => nodes.map((n) => n.textContent.trim()));
      assert.deepEqual(headings, ['待确认 · 1', '进行中 · 1', '未读 · 1', '空闲 · 3', '回执 · 1']);
      assert.equal((await page.locator('[data-testid="gg-session-summary"]').innerText()).trim(), '1 待确认 · 1 进行中 · 1 未读 · 3 空闲');
      const barCount = await page.locator('.gg-bar-sessions .gg-sc').first().innerText();
      assert.equal(barCount.trim(), '6', 'receipt-only row is not counted in the four states');

      const rowFacts = (text) => page.locator('[data-testid="gg-srow"]').filter({ hasText: text }).first().evaluate((n) => ({
        group: n.dataset.group, state: n.dataset.state, cls: n.className,
        text: n.innerText.replace(/\s+/g, ' '), btn: n.querySelector('button')?.textContent?.trim(),
      }));
      const pendingRow = await rowFacts('待确认会话');
      assert.equal(pendingRow.group, 'pending');
      assert.equal(pendingRow.state, 'pending');
      assert.equal(pendingRow.btn, '回答');
      const runningRow = await rowFacts('交给：慢跑进行中');
      assert.equal(runningRow.group, 'running');
      assert.equal(runningRow.state, 'running');
      assert.equal(runningRow.btn, '打开');
      const unreadRow = await rowFacts('交给：跑完未读');
      assert.equal(unreadRow.group, 'unread');
      assert.equal(unreadRow.state, 'unread');
      assert.equal(unreadRow.btn, '打开');
      const receiptRow = await rowFacts('有回执的空闲会话');
      assert.equal(receiptRow.group, 'idle', 'receipt never changes the DSH state');
      assert.equal(receiptRow.state, 'idle');
      assert.match(receiptRow.text, /有回执/);
      assert.equal(receiptRow.btn, '看结果');
      const declaredRow = await rowFacts('声明等待会话');
      assert.equal(declaredRow.group, 'idle', 'declared waiting never changes the DSH state');
      assert.equal(declaredRow.state, 'idle');
      assert.equal(declaredRow.btn, '打开');

      // Receipt-only row: separate area, no primary data-group, still reachable.
      assert.equal(await page.locator('[data-testid="gg-receipt-group"]').count(), 1);
      const receiptOnly = page.locator('[data-testid="gg-srow-receipt"]');
      assert.equal(await receiptOnly.count(), 1);
      const receiptOnlyFacts = await receiptOnly.first().evaluate((n) => ({
        group: n.dataset.group, text: n.innerText.replace(/\s+/g, ' '), btn: n.querySelector('button')?.textContent?.trim(),
      }));
      assert.equal(receiptOnlyFacts.group, undefined, 'a receipt-only row is never a primary state');
      assert.match(receiptOnlyFacts.text, /回执 · 只有回执无挂载/);
      assert.match(receiptOnlyFacts.text, /待判断回执/);
      assert.equal(receiptOnlyFacts.btn, '看结果');

      // Today chips/tags follow the same four states.
      const chipFacts = (taskId) => page.locator(`[data-testid="gg-day-row"][data-task-id="${taskId}"] [data-testid="gg-exec-status"]`).first().evaluate((n) => ({
        text: n.textContent.trim(), group: n.dataset.group, state: n.dataset.state,
      }));
      assert.deepEqual(await chipFacts(tPending.id), { text: '待确认会话 · 待确认', group: 'pending', state: 'pending' });
      assert.match((await chipFacts(tRunning.id)).text, /进行中$/);
      assert.equal((await chipFacts(tRunning.id)).group, 'running');
      assert.deepEqual(await chipFacts(tUnread.id), { text: '交给：跑完未读 · 未读', group: 'unread', state: 'unread' });
      assert.deepEqual(await chipFacts(tReceipt.id), { text: '有回执的空闲会话 · 空闲', group: 'idle', state: 'idle' });
      assert.deepEqual(await chipFacts(tDeclared.id), { text: '声明等待会话 · 空闲', group: 'idle', state: 'idle' });
      assert.equal(await page.locator(`[data-testid="gg-day-row"][data-task-id="${tPending.id}"] [data-testid="gg-day-pending"]`).innerText(), '待确认');
      assert.equal(await page.locator(`[data-testid="gg-day-row"][data-task-id="${tUnread.id}"] [data-testid="gg-day-unread"]`).innerText(), '未读');
      assert.equal(await page.locator(`[data-testid="gg-day-row"][data-task-id="${tDeclared.id}"] [data-testid="gg-day-pending"]`).count(), 0);
      log('PASS main session bar four states + receipt-only area + declarations ignored');

      // ----- Drawer labels and receipt workflow -----
      await page.locator(`[data-testid="gg-day-row"][data-task-id="${tReceipt.id}"] .gg-day-main`).click();
      await page.locator('[data-testid="gg-drawer"]').waitFor({ timeout: 5000 });
      await page.waitForTimeout(500);
      const drawerText = await page.locator('[data-testid="gg-drawer"]').innerText();
      assert.match(drawerText, /回执 · 待判断/, 'the drawer still carries the receipt judgement card');
      const drawerStatus = await page.locator('[data-testid="gg-drawer"] [data-testid="gg-exec-status"]').first().evaluate((n) => ({
        text: n.textContent.trim(), group: n.dataset.group, state: n.dataset.state,
      }));
      assert.deepEqual(drawerStatus, { text: '空闲', group: 'idle', state: 'idle' });
      await page.screenshot({ path: `${SHOTS}/after-drawer-light.png` });
      await page.locator('.gg-drawer-head button[aria-label="关闭"]').click();
      await page.waitForTimeout(400);

      // ----- Sidebar footer card + sibling plugin coexistence -----
      const layout = await page.evaluate(() => {
        const slot = document.querySelector('[data-slot="sidebar.footer.action"]');
        const card = document.querySelector('[data-testid="gg-ft-card"]');
        const cm = document.querySelector('.cm-footer-stack');
        const settingsButton = document.querySelector('[data-slot="sidebar.settings"] button');
        const sideCol = card?.closest('[class*="sidebarCol"]');
        const r = (el) => el ? el.getBoundingClientRect().toJSON() : null;
        return {
          inSlot: Boolean(card && slot && slot.contains(card)),
          card: r(card),
          cm: r(cm),
          settings: r(settingsButton),
          side: sideCol ? { scrollWidth: sideCol.scrollWidth, clientWidth: sideCol.clientWidth } : null,
          bootEntries: (window.__DSH_BOOT__?.entries ?? []).map((entry) => entry.id),
          hasWorkspaceTree: Boolean(document.querySelector('[class*="workspace"], [class*="Workspace"]')),
        };
      });
      assert.equal(layout.inSlot, true);
      assert.equal(layout.card && layout.cm !== null, true, 'cost-meter footer card coexists');
      assert.equal(layout.card.top >= layout.cm.bottom - 1, true, 'our card sits below cost-meter without overlap');
      assert.equal(layout.card.bottom <= layout.settings.top + 1, true, 'our card sits above the Settings row');
      assert.ok(layout.side.scrollWidth <= layout.side.clientWidth + 1, 'sidebar has no horizontal scroll');
      for (const entry of ['@local/goal-attention-focus', 'dsh-better-workspace', 'dsh-cost-meter', '@linxin666/dsh-usage']) {
        assert.ok(layout.bootEntries.includes(entry), `${entry} is loaded beside us`);
      }
      const cardHead = page.locator('[data-testid="gg-ft-head"]');
      await cardHead.click();
      await page.waitForTimeout(400);
      const badgeOf = (taskId) => page.locator(`[data-testid="gg-ft-task"][data-task-id="${taskId}"] [data-testid="gg-ft-badge"]`).evaluate((n) => ({
        status: n.dataset.status, count: n.dataset.count, text: n.innerText.trim(), title: n.title, cls: n.className,
      }));
      const bp = await badgeOf(tPending.id);
      assert.equal(bp.status, 'pending');
      assert.equal(bp.text, '待确认 1');
      const bu = await badgeOf(tUnread.id);
      assert.equal(bu.status, 'unread');
      assert.equal(bu.text, '未读 1');
      const br = await badgeOf(tRunning.id);
      assert.equal(br.status, 'running');
      assert.equal(br.text, '进行中');
      await page.locator(`[data-testid="gg-ft-task"][data-task-id="${tPending.id}"]`).click();
      await page.waitForTimeout(400);
      const pop = page.locator('[data-testid="gg-ft-pop"]');
      await pop.waitFor({ timeout: 3000 });
      const popRows = await page.locator('[data-testid="gg-ft-session"]').evaluateAll((nodes) => nodes.map((n) => ({
        status: n.dataset.status, text: n.innerText.replace(/\s+/g, ' '),
      })));
      assert.equal(popRows.length, 1);
      assert.equal(popRows[0].status, 'pending');
      assert.match(popRows[0].text, /待确认会话/);
      await page.screenshot({ path: `${SHOTS}/after-card-light.png` });
      log('PASS sidebar card + cost-meter / better-workspace / dsh-usage coexistence');

      assertPageClean('after', failures, notFound);
      if (notFound.length) log('allowed external 404 responses:', JSON.stringify(notFound));
      log('PASS issue #48 browser verification');
    } else {
      // Baseline only records what the old bar showed; the screenshot is the evidence.
      log('baseline bar captured for before/after comparison');
      assertPageClean('before', failures, notFound);
    }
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
