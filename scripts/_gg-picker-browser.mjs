/**
 * Real-browser regression for issue #21: the session picker on a home with
 * 200+ sessions must paint its rows before any title is folded.
 *
 * The test drives the real plugin page in a real Chromium against a throwaway
 * DSH instance (AGENTS.md has the recipe). It never needs a 200-session corpus:
 * it serves the host's two picker endpoints from a fixture —
 *   - `GET /sessions` answers 200 metadata rows with no titles, immediately;
 *   - `GET /sessions/titles` answers folded titles in bounded batches, with the
 *     first batch deliberately late so the pending state is observable.
 * The second phase makes the title read fail outright: rows must stay usable
 * and stop saying 标题读取中… instead of waiting forever.
 *
 * Expects a running test profile that loads THIS checkout:
 *
 *   GG_PORT=<port> GG_LOG=<boot log> node scripts/_gg-picker-browser.mjs
 *
 * Exits non-zero when rows take over 2 s, the workspace count stays 0, search
 * by id / workspace / title misses, a re-open is slow or refetches, or a failed
 * title read leaves the dialog spinning.
 */
import assert from 'node:assert/strict';
import { open, goto, openPanel, openView, reloadGraphs, log } from './_pw.mjs';
import { mkdirSync } from 'node:fs';

const SHOTS = process.env.GG_SHOTS || '/tmp/gg-shots/picker';
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ROW_LIMIT_MS = 2000;

const API_PATH = '/goal-graph/api';
const isApi = (url, path) => new URL(url).pathname.endsWith(`${API_PATH}${path}`);

/** Wait until a condition over the page becomes true, or throw at the deadline. */
async function until(label, check, { timeout = 10000, every = 50 } = {}) {
  const started = Date.now();
  for (;;) {
    if (await check()) return Date.now() - started;
    if (Date.now() - started > timeout) throw new Error(`timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
  }
}

/** The fixture: 200 sessions, six workspaces, newest first. */
const WORKSPACES = Array.from({ length: 6 }, (_, index) => ({
  id: `fixture-ws${index}`, title: `测试工作区 ${index}`, path: `/fixture/ws${index}`,
}));
const SESSIONS = Array.from({ length: 200 }, (_, index) => {
  const number = String(200 - index).padStart(3, '0');
  const workspace = index % WORKSPACES.length;
  return {
    sessionId: `session-fixture-${number}`,
    running: index % 7 === 0,
    blank: false,
    updatedAt: Date.now() - index * 60_000,
    cwd: `/fixture/ws${workspace}/project-${number}`,
    workspaceId: WORKSPACES[workspace].id,
    workspace: WORKSPACES[workspace].title,
    outsideWorkspaces: false,
    workspacePath: `/fixture/ws${workspace}/project-${number}`,
    attachedHere: false,
  };
});
const TITLES = new Map(SESSIONS.map((session, index) => [session.sessionId, `真实会话 ${String(200 - index).padStart(3, '0')}`]));

/** Click a graph tab by its exact name (the menu may cover it first). */
const pickGraph = async (page, name) => {
  await page.evaluate((label) => {
    const menuButton = document.querySelector('.gg-graphs-btn');
    if (menuButton && menuButton.getAttribute('aria-expanded') !== 'true') menuButton.click();
    const tab = [...document.querySelectorAll('.gg-graph-tab')].find((node) => node.textContent === label);
    tab?.click();
  }, name);
  await page.evaluate(() => {
    const menuButton = document.querySelector('.gg-graphs-btn');
    if (menuButton && menuButton.getAttribute('aria-expanded') === 'true') menuButton.click();
  });
  await page.waitForTimeout(300);
};

const { browser, page, failures } = await open();
const calls = { sessions: 0, titles: 0 };
let failTitles = false;
let failSessions = 0;
try {
  // The two picker reads only; the rest of the API is the real host.
  await page.route((url) => isApi(url, '/sessions'), async (route) => {
    calls.sessions += 1;
    if (failSessions > 0) {
      failSessions -= 1;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'sessions-unavailable', message: '会话列表读取失败' }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, data: { sessions: SESSIONS, workspaces: WORKSPACES, titlesPending: true } }),
    });
  });
  await page.route((url) => isApi(url, '/sessions/titles'), async (route) => {
    calls.titles += 1;
    if (failTitles) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'titles-unavailable', message: '标题读取失败' }) });
      return;
    }
    const ids = (new URL(route.request().url()).searchParams.get('ids') ?? '').split(',').filter(Boolean);
    // The first batch is late enough to observe 「标题读取中…」 on the rows;
    // later batches land quickly so the fill settles inside the test budget.
    if (calls.titles === 1) await sleep(1500);
    const titles = Object.fromEntries(ids.filter((id) => TITLES.has(id)).map((id) => [id, TITLES.get(id)]));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, data: { titles, pending: [] } }),
    });
  });

  await goto(page);
  await openPanel(page);
  const graph = (await page.evaluate(async () => {
    const response = await fetch(new URL('goal-graph/api/graphs', document.baseURI), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `选择器回归 ${Date.now() % 100000}` }),
    });
    return (await response.json()).data;
  }));
  await page.evaluate(async (graphId) => {
    await fetch(new URL('goal-graph/api/tasks', document.baseURI), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ graphId, title: '挑一个会话' }),
    });
  }, graph.id);
  await reloadGraphs(page);
  await pickGraph(page, graph.name);
  await openView(page, '结构树');
  await page.waitForTimeout(500);
  await page.locator('.gg-row', { hasText: '挑一个会话' }).first().click();
  await page.waitForTimeout(400);

  const dialog = page.getByRole('dialog', { name: '添加执行者' });
  // -- Phase 1: rows land from metadata alone --------------------------------
  const openedAt = Date.now();
  await page.getByRole('button', { name: '＋ 添加执行者' }).click();
  const firstRowMs = await until('the first picker row', async () => (await dialog.getByTestId('gg-session-row').count()) > 0, { timeout: ROW_LIMIT_MS });
  const rows = await dialog.getByTestId('gg-session-row').count();
  const countLine = await page.getByTestId('gg-session-count').innerText();
  const workspaceOption = await page.getByTestId('gg-session-workspace').locator('option:checked').innerText();
  log(`first row after ${Date.now() - openedAt}ms: rows=${rows}, count=${JSON.stringify(countLine)}, workspace=${JSON.stringify(workspaceOption)}`);
  assert.ok(firstRowMs <= ROW_LIMIT_MS, `rows must paint within ${ROW_LIMIT_MS}ms, took ${firstRowMs}ms`);
  assert.equal(rows, 200, 'every session is listed, not just a recent window');
  assert.match(countLine, /200 个匹配/, `the count line must report the rows, got ${countLine}`);
  assert.doesNotMatch(workspaceOption, /（0 个会话）/, `the workspace count must not stay 0, got ${workspaceOption}`);
  assert.match(workspaceOption, /200 个会话/);
  await page.screenshot({ path: `${SHOTS}/01-rows-before-titles.png` });

  // Pending titles are labelled, and search still works by id / workspace.
  assert.match(await page.getByTestId('gg-session-count').innerText(), /标题读取中…/);
  const firstName = (await dialog.getByTestId('gg-session-row').first().locator('.gg-sr-name').innerText()).trim();
  assert.equal(firstName, '（标题读取中…）', 'a row without a title says it is still being read');

  const firstSessionId = await dialog.getByTestId('gg-session-row').first().getAttribute('data-session-id');
  const idTerm = firstSessionId.replace(/^session-/, '');
  await dialog.getByTestId('gg-session-search').fill(idTerm);
  await until('search by session id', async () => (await dialog.getByTestId('gg-session-row').count()) === 1);
  assert.match(await page.getByTestId('gg-session-count').innerText(), /1 个匹配/);
  await page.screenshot({ path: `${SHOTS}/02-search-by-id.png` });

  await dialog.getByTestId('gg-session-search').fill('测试工作区 3');
  const workspaceRows = await until('search by workspace', async () => {
    const count = await dialog.getByTestId('gg-session-row').count();
    return count > 0 ? count : 0;
  });
  assert.ok(workspaceRows > 0, 'a workspace title finds its sessions');
  await page.screenshot({ path: `${SHOTS}/03-search-by-workspace.png` });

  // -- Phase 1b: titles land in place, then title search works ---------------
  await dialog.getByTestId('gg-session-search').fill('');
  await until('the first title to fill', async () => !(await dialog.getByTestId('gg-session-row').first().locator('.gg-sr-name').innerText()).includes('标题读取中'), { timeout: 15000 });
  const filledName = (await dialog.getByTestId('gg-session-row').first().locator('.gg-sr-name').innerText()).trim();
  assert.match(filledName, /^真实会话 \d+$/, `a filled title replaces the pending label, got ${filledName}`);
  await dialog.getByTestId('gg-session-search').fill(filledName);
  await until('search by filled title', async () => (await dialog.getByTestId('gg-session-row').count()) >= 1);
  assert.equal(await dialog.getByTestId('gg-session-row').first().locator('.gg-sr-name').innerText(), filledName);
  await page.screenshot({ path: `${SHOTS}/04-search-by-title.png` });

  // -- Phase 1c: a repeat open is instant and does not refetch --------------
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.waitForTimeout(200);
  const reopenStarted = Date.now();
  await page.getByRole('button', { name: '＋ 添加执行者' }).click();
  const reopenMs = await until('rows on reopen', async () => (await dialog.getByTestId('gg-session-row').count()) > 0, { timeout: ROW_LIMIT_MS });
  log(`reopen rows after ${Date.now() - reopenStarted}ms (session reads: ${calls.sessions})`);
  assert.ok(reopenMs <= 500, `a repeat open must paint within 500ms, took ${reopenMs}ms`);
  assert.equal(calls.sessions, 1, 'a repeat open must not read the session list again');
  await page.getByRole('dialog', { name: '添加执行者' }).getByRole('button', { name: '取消', exact: true }).click();
  await page.waitForTimeout(200);

  // -- Phase 2: a failing title read never leaves the dialog spinning -------
  failTitles = true;
  calls.sessions = 0;
  calls.titles = 0;
  await reloadGraphs(page);
  await pickGraph(page, graph.name);
  await openView(page, '结构树');
  await page.waitForTimeout(500);
  await page.locator('.gg-row', { hasText: '挑一个会话' }).first().click();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: '＋ 添加执行者' }).click();
  const failedRowMs = await until('rows when title reads fail', async () => (await dialog.getByTestId('gg-session-row').count()) > 0, { timeout: ROW_LIMIT_MS });
  log(`rows with failing title reads after ${failedRowMs}ms`);
  assert.ok(failedRowMs <= ROW_LIMIT_MS);
  // The fill gives up after its bounded attempts: the label settles instead of
  // saying 标题读取中… forever.
  await until('the pending label to settle', async () => !(await page.getByTestId('gg-session-count').innerText()).includes('标题读取中'), { timeout: 15000 });
  assert.equal((await dialog.getByTestId('gg-session-row').first().locator('.gg-sr-name').innerText()).trim(), '（无标题会话）');
  assert.ok(calls.titles > 0, 'the client did try the bounded title read');
  await page.screenshot({ path: `${SHOTS}/05-titles-failed.png` });

  // -- Phase 3: a failed session-list read retries on the next open ----------
  // The dialog is marked for its task before the request; a failed read must
  // not leave that mark behind, or reopening would never retry.
  failTitles = false;
  failSessions = 1;
  calls.sessions = 0;
  await reloadGraphs(page);
  await pickGraph(page, graph.name);
  await openView(page, '结构树');
  await page.waitForTimeout(500);
  await page.locator('.gg-row', { hasText: '挑一个会话' }).first().click();
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: '＋ 添加执行者' }).click();
  await until('the picker error', async () => (await dialog.getByTestId('gg-add-error').count()) > 0, { timeout: 5000 });
  assert.equal(await dialog.getByTestId('gg-session-row').count(), 0, 'a failed metadata read has no rows to show');
  await page.screenshot({ path: `${SHOTS}/06-session-read-failed.png` });
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: '＋ 添加执行者' }).click();
  const retryMs = await until('rows after retrying', async () => (await dialog.getByTestId('gg-session-row').count()) > 0, { timeout: ROW_LIMIT_MS });
  assert.ok(retryMs <= ROW_LIMIT_MS, `the retry must paint within ${ROW_LIMIT_MS}ms, took ${retryMs}ms`);
  assert.equal(calls.sessions, 2, 'one failed read and one retry, not a silent dead end');
  log(`retry after a failed session read: rows after ${retryMs}ms, ${calls.sessions} reads`);

  const real = failures.filter((item) => !/favicon|400 \(Bad Request\)|401|500 \(Internal Server Error\)|remote\.mux|CONNECTION_REFUSED/.test(item));
  // Phase 2 intentionally fails the title endpoint: its 500s are expected.
  assert.deepEqual(real, [], 'the page reported no errors beyond the mocked title failure');
  log(`PASS picker: ${rows} rows in ${firstRowMs}ms, reopen ${reopenMs}ms, failed-list retry ${retryMs}ms`);
} catch (error) {
  log('FAIL', error?.stack || String(error));
  await page.screenshot({ path: `${SHOTS}/99-failure.png` }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
