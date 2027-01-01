/**
 * Real-browser regression for issue #10: the session bar must group by the
 * session's *live* running state and refresh itself (only itself) while the page
 * stays open.
 *
 * The bug: a session mounted while it was running stayed in 空闲 forever, and
 * nothing on the page refreshed the bar until 刷新 was pressed. Since issue #43
 * the bar's live state comes from the subscribed DSH client session catalog +
 * `uiSession:sessionStatus`; `/sessionbar` is plugin data only (receipts,
 * mounts, stored fallback state) and is not polled every 3 s. This script
 * drives the real UI against a throwaway DSH instance:
 *
 *   1. starts a slow turn in a fresh session (the smoke model, GG_SMOKE_DELAY_MS);
 *   2. mounts it on a task through 「＋ 加入会话」 while it runs;
 *   3. requires 在跑 within 5s (the old code says 空闲);
 *   4. waits for the turn to end and requires 空闲 again without any refresh;
 *   5. starts another turn from a second tab and requires 在跑 within 5s;
 *   6. hides the page and requires no polling, shows it and catches up;
 *   7. makes `/sessionbar` slow and requires at most one request in flight;
 *   8. asserts the bar read rate is minimized (not one every 3 s).
 * It also counts `/today`, `/graphs` and the board: a bar tick may not reload
 * them (issue #8's OOM came from full-page refreshes).
 *
 * Prerequisites (see AGENTS.md): a throwaway DSH profile that loads THIS
 * checkout, has a workspace, and loads `scripts/smoke-llm.mjs` with
 * `GG_SMOKE_DELAY_MS` >= 15000 so a turn stays running long enough. Run:
 *
 *   GG_PORT=<port> GG_LOG=<boot log> GG_SHOTS=<dir> node scripts/_gg-sessionbar-browser.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { open, goto, openPanel, log } from './_pw.mjs';

const token = `T${Date.now() % 1_000_000}`;
// Screenshots are review evidence, not repository content: default outside the
// checkout so a run can never add images to the tree.
const SHOTS = process.env.GG_SHOTS || '/tmp/gg-shots/issue-10';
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

/** Wait until `check()` is true, or fail at the deadline. */
async function until(label, check, { timeout = 8000, every = 100 } = {}) {
  const started = Date.now();
  for (;;) {
    if (await check()) return Date.now() - started;
    if (Date.now() - started > timeout) throw new Error(`timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
  }
}

const barText = (page) => page.locator('.gg-bar-sessions').innerText().catch(() => '');
const hasGroup = async (page, group) => (await barText(page)).includes(group);

/** Send one prompt in the open conversation. */
async function sendPrompt(page, text) {
  const box = page.locator('[contenteditable="true"][role="textbox"]').first();
  await box.waitFor({ timeout: 10000 });
  await box.fill(text);
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
}

async function main() {
  const { browser, ctx, page, failures } = await open();
  page.setDefaultTimeout(12000);
  // Request accounting: only `/sessionbar` may fire during the waits.
  const counts = { sessionbar: 0, today: 0, graphs: 0, board: 0, inflight: 0, maxInflight: 0 };
  let slowBar = 0;
  await page.route((url) => apiIs(url, '/sessionbar'), async (route) => {
    counts.sessionbar += 1;
    counts.inflight += 1;
    counts.maxInflight = Math.max(counts.maxInflight, counts.inflight);
    try {
      if (slowBar) await sleep(slowBar);
      await route.continue();
    } finally {
      counts.inflight -= 1;
    }
  });
  page.on('request', (request) => {
    if (request.method() !== 'GET') return;
    const url = new URL(request.url());
    if (apiIs(url, '/today')) counts.today += 1;
    if (apiIs(url, '/graphs')) counts.graphs += 1;
    if (/\/graphs\/[^/]+\/board$/.test(url.pathname)) counts.board += 1;
  });
  try {
    await goto(page);
    const graphName = `会话栏验证 ${token}`;
    const graph = (await api(page, '/graphs', 'POST', { name: graphName })).json?.data;
    assert.ok(graph?.id, 'create a graph');
    const task = (await api(page, '/tasks', 'POST', { graphId: graph.id, title: '写一封说明' })).json?.data;
    assert.ok(task?.id, 'create a task');
    // Today is where the chip is read; the attach flow refreshes the page after mounting.
    await api(page, '/today', 'POST', { taskId: task.id });

    // The panel lists graphs once on mount: reload so the new graph is current.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3500);
    await openPanel(page);
    await page.waitForTimeout(1000);

    // 1. A real session and a slow turn (20s by default in the test profile).
    await page.getByRole('button', { name: 'New session', exact: true }).first().click();
    await page.waitForTimeout(1200);
    await sendPrompt(page, `会话栏${token}：请慢慢做，这是一条验证「在跑」的消息。`);
    log('message sent');

    // 2. Mount it while it runs, through the user's 「＋ 加入会话」 flow.
    await page.getByRole('button', { name: '主线', exact: true }).first().click();
    await page.locator('.gg-page').waitFor({ timeout: 12000 });
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: '＋ 加入会话', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '添加执行者' });
    await dialog.waitFor();
    // The picker is a listbox of real session rows, and the task select is the
    // dialog's own (issue #13): click the row by its title, then add.
    const sessionRow = dialog.locator('[data-testid="gg-session-row"]', { hasText: token });
    await sessionRow.waitFor({ timeout: 12000 });
    await sessionRow.click();
    const taskSelect = dialog.locator('[data-testid="gg-add-task"]');
    const taskOption = (await taskSelect.locator('option').evaluateAll((nodes) => nodes.map((node) => ({ value: node.value, text: node.textContent }))))
      .find((option) => (option.text ?? '').includes('写一封说明'));
    assert.ok(taskOption, 'the created task is selectable');
    await taskSelect.selectOption(taskOption.value);
    await dialog.locator('[data-testid="gg-executor-submit"]').click();
    log('mounted while running');

    // 3. The bug's core assertion: it is 在跑, not 空闲, right away.
    const appeared = await until('在跑 after mounting a running session', () => hasGroup(page, '在跑 · 1'), { timeout: 5000 });
    log(`PASS 在跑 appeared after ${appeared}ms`);
    console.log('BAR>>>\n' + await barText(page));
    // The bug was here: the chip and the drawer showed the mount's persisted
    // `idle` while the bar knew it was running. Both must read the bar's group.
    const chip = page.locator(`.gg-day-row[data-task-id="${task.id}"] [data-testid="gg-exec-status"]`);
    await chip.waitFor({ timeout: 5000 });
    assert.match(await chip.innerText(), /在跑/, 'today chip shows 在跑');
    assert.match(await page.locator('.gg-side [data-testid="gg-exec-status"]').innerText(), /在跑/, 'drawer shows 在跑');
    assert.equal(await page.locator('[data-testid="gg-session-scope-task"]').getAttribute('aria-pressed'), 'true', 'an opened task starts on 这个任务');
    assert.equal(await page.locator('.gg-bar-sessions .gg-srow').count(), 1, 'task scope lists only this task');
    const liveBar = (await api(page, `/sessionbar?graphId=${graph.id}`)).json?.data;
    const mountedSession = Object.values(liveBar.groups).flat().find((row) => row.taskId === task.id);
    assert.equal(mountedSession?.state, 'idle', 'the mount still stores idle: the display came from live running');
    assert.equal(mountedSession?.liveRunning, null, 'the host fallback carries no live running; the client derives it');
    await page.screenshot({ path: `${SHOTS}/after-running.png` });

    // Let the attach-triggered full refresh settle; afterwards only live
    // subscriptions should move the bar (no 3 s host poll).
    await sleep(1500);
    const settled = { today: counts.today, graphs: counts.graphs, board: counts.board, sessionbar: counts.sessionbar };

    // 4. The turn ends on its own: 空闲 without pressing 刷新.
    const stopped = await until('空闲 after the turn ends', async () => {
      const text = await barText(page);
      return text.includes('空闲 · 1') && !text.includes('在跑 · 1');
    }, { timeout: 40000, every: 250 });
    log(`PASS 空闲 after ${stopped}ms`);
    assert.match(await chip.innerText(), /空闲/, 'the chip follows the turn back to 空闲');
    assert.match(await page.locator('.gg-side [data-testid="gg-exec-status"]').innerText(), /空闲/, 'the drawer follows too');
    console.log('BAR>>>\n' + await barText(page));
    await page.screenshot({ path: `${SHOTS}/after-idle.png` });

    // The turn transition needs no host poll: at most the 30 s plugin-data
    // fallback may land during this window, and no full page refresh happens.
    assert.equal(counts.today, settled.today, `no /today GET while waiting for turns (${counts.today - settled.today})`);
    assert.equal(counts.graphs, settled.graphs, `no /graphs GET while waiting for turns (${counts.graphs - settled.graphs})`);
    assert.equal(counts.board, settled.board, `no board GET while waiting for turns (${counts.board - settled.board})`);
    assert.ok(counts.sessionbar - settled.sessionbar <= 1,
      `no 3 s bar polling (${counts.sessionbar - settled.sessionbar} reads in the turn window)`);

    // 5. A turn started in another tab must move this bar within 5s (subscription).
    const other = await ctx.newPage();
    await goto(other);
    let otherBox = other.locator('[contenteditable="true"][role="textbox"]').first();
    if (!(await otherBox.count())) {
      await other.getByText(new RegExp(token), { exact: false }).first().click();
      await other.waitForTimeout(1200);
      otherBox = other.locator('[contenteditable="true"][role="textbox"]').first();
    }
    await otherBox.fill(`继续${token}：再慢慢做一次。`);
    await other.waitForTimeout(400);
    const secondSend = other.getByRole('button', { name: 'Send message', exact: true });
    assert.equal(await secondSend.isDisabled(), false, 'the second tab can send');
    await secondSend.click();
    const fromOther = await until('在跑 from another tab', () => hasGroup(page, '在跑 · 1'), { timeout: 5000, every: 100 });
    log(`PASS 在跑 from another tab after ${fromOther}ms`);
    await other.close();
    await until('空闲 again', () => hasGroup(page, '空闲 · 1'), { timeout: 40000, every: 250 });

    // 6. A hidden page pauses; becoming visible catches up immediately.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const hiddenAt = counts.sessionbar;
    await sleep(7000);
    assert.equal(counts.sessionbar - hiddenAt, 0, `a hidden page must not poll (${counts.sessionbar - hiddenAt} reads)`);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await sleep(1500);
    assert.ok(counts.sessionbar > hiddenAt, 'a visible page reads the bar again');

    // 7. One in-flight bar read, even when the host answers slower than the tick.
    slowBar = 4000;
    counts.maxInflight = 0;
    await sleep(9000);
    assert.ok(counts.maxInflight <= 1, `bar requests stack: max in flight ${counts.maxInflight}`);
    slowBar = 0;

    // 全部 vs 这个任务: a second task carrying the same session must not appear
    // in the scoped list, and closing the drawer returns the bar to 全部.
    const second = (await api(page, '/tasks', 'POST', { graphId: graph.id, title: '第二个任务' })).json?.data;
    await api(page, '/executors', 'POST', { taskId: second.id, sessionId: mountedSession.sessionId, label: '同一会话另一处' });
    await page.locator('[data-testid="gg-session-scope-all"]').click();
    await until('全部 lists both mounts', async () => (await page.locator('.gg-bar-sessions .gg-srow').count()) === 2, { timeout: 8000 });
    await page.locator('[data-testid="gg-session-scope-task"]').click();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.gg-bar-sessions .gg-srow').count(), 1, '这个任务 hides the other task mount');
    await page.locator('[data-testid="gg-session-scope-all"]').click();
    await page.screenshot({ path: `${SHOTS}/after-scope-all.png` });
    await page.locator('.gg-side button[aria-label="关闭"]').click();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('[data-testid="gg-session-scope-all"]').count(), 0, 'no scope toggle without an open task');
    assert.equal(await page.locator('.gg-bar-sessions .gg-srow').count(), 2, 'closing the drawer returns to 全部');

    assert.deepEqual(failures.filter((item) => !/404/.test(item)), [], 'the page reported no errors');
    log(`PASS issue #10 browser regression (bar reads=${counts.sessionbar}, max in flight=${counts.maxInflight}, session ${token})`);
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
