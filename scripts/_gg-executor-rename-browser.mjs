/**
 * Real-browser regression for executor renaming (issue #27 requirement 7).
 *
 * Drives the real 主线 page in Chromium against a throwaway DSH profile that
 * loads THIS checkout:
 *   - mounts an existing titled session (auto label) and a human on one task;
 *   - opens the task drawer and requires a 改名 entry on both executor rows;
 *   - requires Esc to cancel, an empty name not to save, and Enter to save via
 *     PATCH /executors/:id {label};
 *   - requires the new name to appear in the drawer, today chip, session bar and
 *     依赖 view's 这条链上的执行者, with `labelSource: 'manual'` in the board;
 *   - renames a human executor too.
 *
 * Prerequisites (see AGENTS.md): a throwaway DSH profile with at least one
 * non-blank session carrying a title (e.g. seed the home with
 * `GG_HOME=<throwaway-home> node scripts/seed-sessions.mjs` before booting the
 * profile). Run:
 *
 *   GG_PORT=<port> GG_LOG=<boot log> node scripts/_gg-executor-rename-browser.mjs
 */
import assert from 'node:assert/strict';
import { open, goto, openPanel, openView, reloadGraphs, log } from './_pw.mjs';

const token = `R${Date.now() % 1_000_000}`;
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

/** Wait until `check()` is true, or fail at the deadline. */
async function until(label, check, { timeout = 10000, every = 150 } = {}) {
  const started = Date.now();
  for (;;) {
    if (await check()) return Date.now() - started;
    if (Date.now() - started > timeout) throw new Error(`timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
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
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const button = document.querySelector('.gg-graphs-btn');
    if (button && button.getAttribute('aria-expanded') === 'true') button.click();
  });
  await page.waitForTimeout(300);
}

/** Pick one titled, non-blank session from the profile's seeded sessions. */
async function pickTitledSession(page) {
  const sessions = (await api(page, '/sessions')).json?.data?.sessions ?? [];
  const candidates = sessions.filter((row) => row.sessionId && !row.blank && row.origin !== 'subagent');
  assert.ok(candidates.length > 0, 'profile needs a non-blank session; seed the throwaway home first');
  const ids = candidates.map((row) => row.sessionId);
  const titles = (await api(page, `/sessions/titles?ids=${encodeURIComponent(ids.join(','))}`)).json?.data?.titles ?? {};
  const titled = candidates.find((row) => titles[row.sessionId]);
  assert.ok(titled, 'profile needs a session with a title; seed the throwaway home first');
  return { sessionId: titled.sessionId, title: titles[titled.sessionId] };
}

async function main() {
  const { browser, page, failures } = await open();
  page.setDefaultTimeout(12000);
  try {
    await goto(page);
    const { sessionId } = await pickTitledSession(page);

    const graph = (await api(page, '/graphs', 'POST', { name: `执行者改名 ${token}` })).json?.data;
    assert.ok(graph?.id, 'create a graph');
    const task = (await api(page, '/tasks', 'POST', { graphId: graph.id, title: '改名验证任务' })).json?.data;
    assert.ok(task?.id, 'create a task');
    await api(page, '/today', 'POST', { taskId: task.id });
    const sessionMount = (await api(page, '/executors', 'POST', { taskId: task.id, sessionId })).json?.data;
    assert.ok(sessionMount?.id, 'mount the session with an auto label');
    assert.equal(sessionMount.labelSource, 'title', 'the initial mount is title-derived');
    const humanMount = (await api(page, '/executors', 'POST', {
      taskId: task.id, kind: 'human', label: '张三', note: '负责联调',
    })).json?.data;
    assert.ok(humanMount?.id, 'mount a human executor');

    const boardOf = async () => (await api(page, `/graphs/${graph.id}/board`)).json?.data;
    const executorOf = async (id) => (await boardOf())?.executors?.find((row) => row.id === id);

    await reloadGraphs(page);
    await selectGraph(page, graph.name);
    await openView(page, '今日');
    await until('the task is visible on 今日', async () => (await page.locator('.gg-day-row').innerText().catch(() => '')).includes('改名验证任务'));
    await page.locator(`.gg-day-row[data-task-id="${task.id}"] .gg-day-main`).click();
    await page.locator('.gg-side').waitFor({ timeout: 6000 });
    await page.waitForTimeout(500);
    assert.equal(await page.locator('.gg-side [data-testid="gg-exec-rename"]').count(), 2, 'both session and human rows offer 改名');

    const sessionRow = page.locator('.gg-side [data-testid="gg-exec-row-session"]').first();
    const humanRow = page.locator('.gg-side [data-testid="gg-exec-row-human"]').first();

    // 1. Esc cancels without a PATCH.
    await sessionRow.locator('[data-testid="gg-exec-rename"]').click();
    const input = page.locator('[data-testid="gg-exec-rename-input"]');
    await input.waitFor();
    assert.equal(await input.inputValue(), sessionMount.label);
    await input.press('Escape');
    await input.waitFor({ state: 'detached' });
    assert.equal((await executorOf(sessionMount.id)).label, sessionMount.label, 'Esc left the label unchanged');

    // 2. An empty name cannot be saved (hint + disabled save + Enter no-op).
    await sessionRow.locator('[data-testid="gg-exec-rename"]').click();
    await input.waitFor();
    await input.fill('   ');
    assert.match(await page.locator('[data-testid="gg-exec-rename-hint"]').innerText(), /名字不能为空/);
    assert.equal(await page.locator('[data-testid="gg-exec-rename-save"]').isDisabled(), true, 'empty save is disabled');
    await input.press('Enter');
    await sleep(400);
    assert.equal((await executorOf(sessionMount.id)).label, sessionMount.label, 'empty Enter did not save');
    await input.fill('手动执行者名');
    await input.press('Enter');
    await until('session rename saved on the server', async () => (await executorOf(sessionMount.id))?.label === '手动执行者名');
    const renamed = await executorOf(sessionMount.id);
    assert.equal(renamed.labelSource, 'manual', 'manual edit pins the label source');
    await until('drawer shows the new session name', async () => (await page.locator('.gg-side').innerText()).includes('手动执行者名'));
    await until('today chip shows the new session name', async () => (await page.locator('.gg-day-row [data-testid="gg-exec-status"]').first().innerText()).includes('手动执行者名'));
    await until('session bar shows the new session name', async () => (await page.locator('.gg-bar-sessions').innerText()).includes('手动执行者名'));

    // 3. A human executor can be renamed too.
    await humanRow.locator('[data-testid="gg-exec-rename"]').click();
    await input.waitFor();
    assert.equal(await input.inputValue(), '张三');
    await input.fill('李四');
    await input.press('Enter');
    await until('human rename saved on the server', async () => (await executorOf(humanMount.id))?.label === '李四');
    assert.equal((await executorOf(humanMount.id)).labelSource, 'manual');
    await until('drawer shows the new human name', async () => (await page.locator('.gg-side').innerText()).includes('李四'));
    await until('today human chip shows the new name', async () => (await page.locator('.gg-day-row .gg-chips').innerText()).includes('李四'));

    // 4. 依赖 view's 这条链上的执行者 syncs both names.
    await page.locator('.gg-side .gg-drawer-head button[aria-label="关闭"]').click();
    await page.waitForTimeout(300);
    await openView(page, '依赖');
    await until('dependency chain shows both renamed executors', async () => {
      const text = await page.locator('.gg-deps-side').innerText();
      return text.includes('手动执行者名') && text.includes('李四');
    });

    const real = failures.filter((failure) => !/favicon/.test(failure));
    assert.deepEqual(real, [], `no page errors: ${JSON.stringify(real.slice(0, 3))}`);
    log('PASS executor rename (session + human, Enter/Esc/empty, bar/chip/drawer/deps sync)');
  } finally {
    await browser.close();
  }
}

await main();
