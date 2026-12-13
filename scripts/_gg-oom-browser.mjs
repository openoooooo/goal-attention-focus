/**
 * Real-browser regression for issue #8: a first run must be able to create its
 * first graph, and the page must say so promptly instead of sitting on a false
 * 「还没有图」 while a large session list is being folded.
 *
 * The test drives the real app (real Chromium, real clicks, real host API) and
 * only delays two host reads to reproduce the user's large-profile timing:
 *   - the first `GET /graphs` arrives late (the graph list is not loaded yet);
 *   - `GET /sessions` is slow (a big home folds many session titles).
 * It never fakes a response, so the payloads are the host's own.
 *
 * Expects a throwaway DSH instance loading THIS checkout with NO graph yet (a
 * first-run profile — AGENTS.md has the recipe). Run it with:
 *
 *   GG_PORT=<port> GG_LOG=<boot log> node scripts/_gg-oom-browser.mjs
 *
 * Exits non-zero when the page claims 「还没有图」 before the list landed, the
 * created graph does not appear within a few seconds, or the client stacks more
 * refreshes than allowed.
 */
import assert from 'node:assert/strict';
import { open, goto, openPanel, openView, log } from './_pw.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const API_PATH = '/goal-graph/api';

/** Whether one request URL is a given API endpoint (query string ignored). */
const isApi = (url, path) => new URL(url).pathname.endsWith(`${API_PATH}${path}`);

/** Wait until a condition over the page becomes true, or throw at the deadline. */
async function until(page, label, check, { timeout = 8000, every = 100 } = {}) {
  const started = Date.now();
  for (;;) {
    if (await check()) return Date.now() - started;
    if (Date.now() - started > timeout) throw new Error(`timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
  }
}

/**
 * Before the graph list has landed, the page must not claim the home is empty:
 * a false 「还没有图」 invites a duplicate graph (and the retry storm that
 * followed it). The state is still rendered as 读取中…, and the create form
 * appears only once the list is in.
 */
async function slowGraphListIsNotAnEmptyHome() {
  const graphs = { gets: 0 };
  const { browser, page, failures } = await open();
  try {
    await page.route((url) => isApi(url, '/graphs'), async (route) => {
      if (route.request().method() === 'GET') {
        graphs.gets += 1;
        // Only the first read is late: later refreshes answer immediately.
        if (graphs.gets === 1) await sleep(3000);
      }
      await route.continue();
    });
    await goto(page);
    await openPanel(page);
    await openView(page, '结构树');

    const chip = (await page.locator('.gg-cur').innerText().catch(() => '')).trim();
    assert.equal(chip, '读取中…', 'the graph chip says the list is loading, not 还没有图');
    assert.equal(await page.locator('.gg-firstgraph input').count(), 0, 'no first-graph form before the list lands');
    assert.equal(await page.getByText('还没有图', { exact: true }).count(), 0, 'an unloaded list is not an empty home');

    // The late list still arrives, and the first-run form appears with it.
    await page.locator('.gg-firstgraph input').waitFor({ timeout: 8000 });
    assert.equal(await page.locator('.gg-firstgraph button').innerText(), '建图');
    assert.deepEqual(failures.filter((item) => !/404/.test(item)), [], 'the page reported no errors');
    log(`PASS slow graph list: chip=读取中…, form appeared after ${graphs.gets} GET(s)`);
  } finally {
    await browser.close();
  }
}

/**
 * Creating the first graph while the session list is slow must show the graph
 * within a few seconds (the graph list is not allowed to wait for sessions),
 * must not be wiped when the delayed responses land, and must not stack
 * refreshes: every refresh in flight used to fire another full refresh.
 */
async function slowSessionsDoNotDelayOrMultiplyTheCreate() {
  const reads = { graphs: 0, sessions: 0 };
  const { browser, page, failures } = await open();
  const name = `真实浏览器回归 ${Date.now() % 100000}`;
  try {
    await page.route((url) => isApi(url, '/sessions'), async (route) => {
      reads.sessions += 1;
      await sleep(6000);
      await route.continue();
    });
    page.on('request', (request) => {
      if (request.method() !== 'GET') return;
      if (isApi(request.url(), '/graphs')) reads.graphs += 1;
    });
    await goto(page);
    await openPanel(page);
    await openView(page, '结构树');
    const field = page.locator('.gg-firstgraph input');
    await field.waitFor({ timeout: 8000 });
    await field.fill(name);
    const created = Date.now();
    await page.locator('.gg-firstgraph button').click();

    // The graph must be on screen well before the slow session read finishes.
    await until(page, 'the created graph in the header', async () => (await page.locator('.gg-cur').innerText().catch(() => '')).includes(name), { timeout: 4000 });
    log(`graph visible after ${Date.now() - created}ms (session reads are still in flight)`);

    // Still readable: the page never froze.
    const text = await page.evaluate(() => document.body.innerText);
    assert.ok(text.length > 0, 'the page stays responsive');
    assert.ok(!/还没有图/.test(text), 'the page no longer claims the home is empty');

    // Wait for the delayed session reads to settle: a late stale list must not
    // overwrite the newer one.
    await sleep(7000);
    const after = await page.evaluate(() => document.body.innerText);
    assert.ok(after.includes(name), 'the created graph survives the late session responses');
    assert.ok(!/还没有图/.test(after), 'the empty state does not come back');

    assert.ok(reads.graphs <= 3, `bounded graph-list reads, saw ${reads.graphs}`);
    assert.ok(reads.sessions <= 2, `bounded session-list reads, saw ${reads.sessions}`);
    assert.deepEqual(failures.filter((item) => !/404/.test(item)), [], 'the page reported no errors');
    log(`PASS create under slow sessions: GET /graphs=${reads.graphs}, GET /sessions=${reads.sessions}`);
  } finally {
    await browser.close();
  }
}

try {
  // GG_ONLY selects one scenario while debugging; the default runs both.
  if (process.env.GG_ONLY !== 'create') await slowGraphListIsNotAnEmptyHome();
  if (process.env.GG_ONLY !== 'list') await slowSessionsDoNotDelayOrMultiplyTheCreate();
  log(`PASS issue #8 browser regression (${process.env.GG_ONLY ? `scenario ${process.env.GG_ONLY}` : 'both scenarios'})`);
} catch (error) {
  log('FAIL', error?.message ?? error);
  process.exitCode = 1;
}
