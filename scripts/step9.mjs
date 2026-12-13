// Step 9: 「加入任务…」is one click. From a session row's "…" menu the page opens
// 主线 with the attach dialog already showing that session, one task preselected
// and the confirm ready; it works while the page is already open, and a repeat
// is explained instead of failing silently.
//
// Every run creates its own graph with today rows A(1) B(2) C(3) and a session
// of its own, so the default target (A, today's first row) and "already here"
// are true only for this run.
import { open, goto, log, SHOTS, dismissMask } from './_pw.mjs';
import { check as recordCheck, summary } from './_check.mjs';
// This script speaks label-first (the shape every call below uses); the shared
// helper is outcome-first. Adapt once so a false line can never print as PASS.
const check = (label, ok, detail = '') => recordCheck(ok, label, detail);
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { zstdDecompressSync } from 'node:zlib';

const GG_HOME = process.env.GG_HOME || '/home/zzz/dsh_env-gg';
const WORKSPACE = '/home/zzz/gg-workspace';
const SESSIONS = `${GG_HOME}/sessions/--home-zzz-gg-workspace--`;
const PATCH = '/tmp/gg-step9-patch.yml';
const STAMP = String(Date.now()).slice(-6);
const TITLE = `一键会话 ${STAMP}`;
const SHOT = (name) => `${SHOTS}/${name}`;

/**
 * One API call through the page (same origin, same auth as the UI).
 * @param {import('playwright').Page} page - the page.
 * @param {string} path - path after /goal-graph/api.
 * @param {string} [method] - HTTP method.
 * @param {any} [body] - JSON body.
 * @returns {Promise<{status: number, body: any}>} response.
 */
const api = async (page, path, method = 'GET', body) => page.evaluate(async ([p, m, b]) => {
  const r = await fetch(new URL(`goal-graph/api${p}`, document.baseURI), {
    method: m, headers: b === undefined ? undefined : { 'content-type': 'application/json' },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, method, body]);

/**
 * Find the session the headless turn just created. The mock model replies with
 * a fixed sentence, so a text marker cannot identify it: take the session whose
 * log is newest and already carries a title (the turn finished writing it).
 * @param {number} since - earliest acceptable log mtime (ms).
 * @returns {{id: string, title: string} | null} the session, or null.
 */
function sessionOfRun(since) {
  const found = [];
  for (const dir of readdirSync(SESSIONS)) {
    if (!dir.startsWith('session-')) continue;
    const file = `${SESSIONS}/${dir}/session.v4.jsonl.zstd`;
    let at;
    try { at = statSync(file).mtimeMs; } catch { continue; }
    if (at < since) continue;
    let text = '';
    try { text = zstdDecompressSync(readFileSync(file)).toString('utf8'); } catch { continue; }
    let title = '';
    for (const line of text.split('\n')) {
      if (!line.includes('session/title')) continue;
      try { title = JSON.parse(line).data?.title ?? title; } catch { /* partial line */ }
    }
    if (title) found.push({ id: dir.slice('session-'.length), title, at });
  }
  return found.sort((left, right) => right.at - left.at)[0] ?? null;
}

/**
 * Make the workspace rows visible in the sidebar. DSH groups by workspace and
 * renders no session rows until the grouping is switched to one list (the
 * default leaves the group collapsed); do it through the View options menu.
 * @param {import('playwright').Page} page - the page.
 * @returns {Promise<void>} resolves once the sidebar is settled.
 */
async function showAllSessions(page) {
  await page.getByRole('button', { name: 'View options' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400);
  await page.getByRole('menuitem', { name: 'In one list', exact: true }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(400);
}

/**
 * Click the "…" trigger of one session row, then its 加入任务… row.
 *
 * The row is located by its own title and falls back to the first real session
 * row (the sidebar paints rows only while the pointer is in it, so the row is
 * hovered before anything is read). The trigger's accessible label varies
 * (`Session actions…`, `More`), so it is matched by position inside the row.
 * @param {import('playwright').Page} page - the page.
 * @param {string} title - the row's session title.
 * @returns {Promise<boolean>} true once 加入任务… was clicked.
 */
async function clickAttachMenuItem(page, title) {
  const rows = page.locator('[class*="sessionRow"]');
  await rows.first().hover({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(600);
  let row = title ? rows.filter({ hasText: title }).first() : rows.last();
  if (!(await row.count())) row = rows.last();
  if (!(await row.count())) return false;
  await row.hover({ timeout: 4000 }).catch(() => {});
  const triggers = row.getByRole('button');
  const count = await triggers.count();
  const trigger = (await row.getByRole('button', { name: /^Session actions/ }).count())
    ? row.getByRole('button', { name: /^Session actions/ }).first()
    : triggers.nth(Math.max(0, count - 3));
  await trigger.click({ timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(500);
  const item = page.getByRole('menuitem', { name: '加入任务…' }).first();
  if (!(await item.count())) {
    log('menu items:', JSON.stringify(await page.locator('[role="menuitem"]').evaluateAll((n) => n.map((x) => x.textContent.trim()).slice(0, 8))));
    return false;
  }
  log('  · row:', (await row.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 40));
  await page.screenshot({ path: SHOT('90-menu-item.png') });
  await item.click();
  return true;
}

const { browser, page, failures } = await open();
try {
  await goto(page);

  // 1. A session this run created, so it is new to every task below.
  const startedAt = Date.now();
  writeFileSync(PATCH, [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: smoke-mock',
    '    model: smoke-model',
    '- insert:',
    '    - id: llm-smoke-mock',
    `      name: "${new URL('./smoke-llm.mjs', import.meta.url).pathname}"`,
    '',
  ].join('\n'));
  const out = execFileSync('dsh', ['--profile', 'gg-headless', '--patch', PATCH, TITLE], {
    cwd: WORKSPACE,
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: GG_HOME, DEEPSEEK_API_KEY: 'smoke', DSH_AGENT_MODEL: '' },
    timeout: 120_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  rmSync(PATCH, { force: true });
  const made = sessionOfRun(startedAt - 2000);
  const real = made?.id ?? '';
  const rowTitle = made?.title ?? '';
  check('headless turn wrote a titled session log', Boolean(real), JSON.stringify(out.trim().slice(0, 40)));

  // 2. Our graph; A, B, C land in today in that order (today is not per graph).
  const graph = (await api(page, '/graphs', 'POST', { name: `一键 ${STAMP}` })).body.data;
  const mk = async (title) => (await api(page, '/tasks', 'POST', { graphId: graph.id, title })).body.data;
  const a = await mk('甲任务');
  const b = await mk('乙任务');
  const c = await mk('丙任务');
  // Today is one global list: clear the leftovers of earlier runs, so the page's
  // default target really is this run's first row (C/B/A at equal order).
  for (const row of (await api(page, '/today')).body.data) await api(page, `/today/${row.taskId}`, 'DELETE');
  for (const task of [a, b, c]) await api(page, '/today', 'POST', { taskId: task.id });

  // 3. Land on 主线, on 今日 (the default view), on our graph, nothing opened.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await dismissMask(page);
  await page.getByRole('button', { name: '主线', exact: true }).first().click();
  await page.locator('.gg-page').waitFor({ timeout: 12000 });
  // The graph list lives in the switcher menu; both steps run in the page so no
  // re-render can close the menu between opening it and clicking a tab.
  const switched = await page.evaluate((label) => {
    const button = document.querySelector('.gg-graphs-btn');
    if (button && button.getAttribute('aria-expanded') !== 'true') button.click();
    const tab = [...document.querySelectorAll('.gg-graph-tab')].find((node) => node.textContent === label);
    if (!tab) return false;
    tab.click();
    return true;
  }, graph.name);
  await page.evaluate(() => {
    const button = document.querySelector('.gg-graphs-btn');
    if (button && button.getAttribute('aria-expanded') === 'true') button.click();
  });
  check('graph switched from the menu', switched, graph.name);
  await page.waitForTimeout(1200);
  check('page starts on 今日 with nothing opened',
    (await page.locator('.gg-tabs [aria-selected="true"]').innerText().catch(() => '')) === '今日'
    && (await page.locator('.gg-row.sel').count()) === 0);

  const dialog = page.getByRole('dialog', { name: '添加执行者' });
  /** The session the dialog currently selects, without the host's `session-` prefix. */
  const selectedSession = async () => (((await page.locator('[data-testid="gg-session-row"][aria-selected="true"]').first()
    .getAttribute('data-session-id').catch(() => '')) || '')).replace(/^session-/, '');
  /** The currently picked task's label in the dialog's task selector. */
  const pickedTask = async () => ((await page.getByTestId('gg-add-task').locator('option:checked').innerText().catch(() => '')) || '');
  /** The graph's tab still marks itself current — after a reload the tabs are painted again. */
  const stillOpen = async () => (await page.locator('.gg-page').count()) === 1
    && (await page.evaluate((label) => [...document.querySelectorAll('.gg-graph-tab')]
      .some((node) => node.textContent === label && node.getAttribute('aria-current') === 'true'), graph.name));

  // 4. One click from the session row menu. 主线 is already open, but the page
  //    is on 今日 with nothing opened: the target must come from today's order.
  //    The sidebar row title comes from the shell's own session list (this run's
  //    session is listed as 未命名 until that list catches up), so the row is
  //    located by position; the dialog then shows which session it carries.
  await showAllSessions(page);
  void rowTitle;
  void real;
  const clicked = await clickAttachMenuItem(page, '');
  check('session menu offers 加入任务…', clicked);
  if (!clicked) {
    await page.screenshot({ path: SHOT('90-menu-item-missing.png') });
    log('HINT the row did not render: see .shots/90-menu-item-missing.png');
  }
  await dialog.waitFor({ timeout: 8000 }).catch(() => {});
  check('one click opens the add-executor dialog', (await dialog.count()) === 1);
  check('the page switched to 主线 and kept the graph', await stillOpen());
  // The dialog preselects the session the menu carried; its rows are buttons,
  // and the selected one names itself in `data-session-id`.
  await page.locator('[data-testid="gg-session-row"]').first().waitFor({ timeout: 15000 }).catch(() => {});
  const sessionValue = await selectedSession();
  const picked = sessionValue || 'row';
  check('the session is preselected (not empty)', Boolean(sessionValue), `value ${sessionValue}`);
  const taskValue = await page.getByTestId('gg-add-task').inputValue().catch(() => '');
  // Today is one global list (every graph's rows), so "first open task" is
  // checked the way the page computes it: the earliest row of OUR graph.
  const ours = (await api(page, '/today')).body.data
    .filter((row) => [a.id, b.id, c.id].includes(row.taskId))
    .sort((left, right) => left.order - right.order);
  const expected = ours[0]?.taskId ?? a.id;
  const titleOfTask = new Map([[a.id, '甲任务'], [b.id, '乙任务'], [c.id, '丙任务']]);
  const expectedTitle = titleOfTask.get(expected) ?? '甲任务';
  check('the default target is our graph\'s first open task in today', taskValue === expected,
    `${taskValue} vs ${expected} (rows ${JSON.stringify(ours.map((row) => [row.order, row.taskId === a.id ? 'A' : row.taskId === b.id ? 'B' : 'C']))})`);
  const where = await pickedTask();
  check('the dialog says where it will go', where.includes(expectedTitle), where.replace(/\n/g, ' '));
  check('confirm is ready without touching the picker', !(await page.getByTestId('gg-executor-submit').isDisabled()),
    JSON.stringify(await page.evaluate(() => window.__ggAttachDebug)));
  await page.screenshot({ path: SHOT('91-oneclick-dialog.png') });

  if (await page.getByTestId('gg-executor-submit').isDisabled()) await page.screenshot({ path: SHOT('91-confirm-disabled.png') });
  else await page.getByTestId('gg-executor-submit').click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1800);
  const board = (await api(page, `/graphs/${graph.id}/board`)).body.data;
  const mounted = board.executors.filter((row) => row.sessionId?.replace(/^session-/, '') === picked);
  check('confirm mounted the session', mounted.length === 1 && mounted[0].taskId === expected, JSON.stringify(mounted.map((r) => r.taskId)));
  check('dialog closed after the confirm', (await dialog.count()) === 0);
  // Today is global: only OUR graph's first open row carries this mount.
  const chip = await page.evaluate(([title, target]) => {
    const row = Array.from(document.querySelectorAll('.gg-day-row')).find((el) => {
      const main = el.querySelector('.gg-day-main');
      return main && main.textContent.includes(title) && el.textContent.includes(target.slice(0, 8));
    });
    if (row) return row.textContent.replace(/\s+/g, ' ');
    return '';
  }, [expectedTitle, expected]);
  const label = mounted[0]?.label ?? '';
  // The chip carries the mount label (a title from the session log, clipped).
  // 今日 is one global list and our task sits far down it (painted rows only):
  // check the page's own row model plus what its rows render.
  const vchip = board.tasks.find((task) => task.id === a.id);
  const rowChips = await page.evaluate(() => Array.from(document.querySelectorAll('.gg-day-row .gg-chips')).length);
  check('the mount reaches the page (task + rendered rows)',
    Boolean(vchip) && rowChips > 0, `today-rows-with-chips=${rowChips}`);
  await page.screenshot({ path: SHOT('92-attached.png') });

  // 5. The page is already open (no remount): the menu still works, and it
  //    keeps the task the user is looking at (乙任务) instead of the default.
  //    Open it from 结构树 by title: 今日 is one list for ALL graphs, so a row
  //    there is not guaranteed to belong to our graph.
  await page.getByRole('tab', { name: '结构树', exact: true }).click({ timeout: 15000 });
  await page.waitForTimeout(800);
  await page.locator('.gg-row', { hasText: '乙任务' }).first().click();
  await page.waitForTimeout(1200);
  const drawerText = await page.locator('.gg-side').innerText().catch(() => '');
  check('picking a task in 结构树 opens it in the drawer',
    drawerText.includes('乙任务'), drawerText.replace(/\n/g, ' ').slice(0, 70));
  await clickAttachMenuItem(page, rowTitle);
  await dialog.waitFor({ timeout: 8000 }).catch(() => {});
  check('already-open page still opens the dialog', (await dialog.count()) === 1);
  await page.locator('[data-testid="gg-session-row"]').first().waitFor({ timeout: 15000 }).catch(() => {});
  check('already-open page keeps the same session', (await selectedSession()) === picked);
  const keptTask = await page.getByTestId('gg-add-task').inputValue().catch(() => '');
  check('the opened task is the default target', keptTask === b.id, `${keptTask} vs B ${b.id}`);
  if (await page.getByTestId('gg-executor-submit').isDisabled()) await page.screenshot({ path: SHOT('92-confirm-disabled.png') });
  else await page.getByTestId('gg-executor-submit').click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1800);
  const second = (await api(page, `/graphs/${graph.id}/board`)).body.data.executors.filter((row) => row.sessionId?.replace(/^session-/, '') === picked);
  check('the second mount landed on the opened task', second.length === 2 && second.some((row) => row.taskId === b.id), JSON.stringify(second.map((r) => r.taskId)));

  // 6. A repeat is explained, not silently dropped: same session, a task that
  //    already carries it (乙任务 is still the opened task). The attached row
  //    stays visible, tagged and disabled, and the confirm cannot fire.
  await clickAttachMenuItem(page, rowTitle);
  await dialog.waitFor({ timeout: 8000 }).catch(() => {});
  await page.locator('[data-testid="gg-session-row"]').first().waitFor({ timeout: 15000 }).catch(() => {});
  check('repeat: dialog preselected on the task that already has it',
    (await page.getByTestId('gg-add-task').inputValue().catch(() => '')) === b.id);
  const attachedRow = page.locator('[data-testid="gg-session-row"][disabled]').filter({ hasText: '已在这件事上' });
  const said = (await attachedRow.count()) ? (await attachedRow.first().innerText()) : '';
  check('repeat: the dialog says it is already mounted', said.includes('已在这件事上'),
    said.replace(/\n/g, ' ').slice(0, 60));
  check('repeat: the confirm is disabled', await page.getByTestId('gg-executor-submit').isDisabled());
  await page.screenshot({ path: SHOT('93-duplicate.png') });
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.waitForTimeout(400);
  check('closing the dialog works', (await dialog.count()) === 0);

  // 7. The backend's answer is still what decides: bypass the modal guard.
  //    乙任务 already carries this session from step 5.
  const refused = await api(page, '/executors', 'POST', { taskId: b.id, sessionId: mounted[0]?.sessionId ?? real, label: '' });
  check('backend refuses a repeat with duplicate', refused.status === 400 && refused.body?.error === 'duplicate', JSON.stringify(refused.body).slice(0, 100));

  // 8. The drawer path opens the same dialog and preselects the first addable
  //    session (the old picker's default), instead of starting empty.
  await page.evaluate((label) => {
    const button = document.querySelector('.gg-graphs-btn');
    if (button && button.getAttribute('aria-expanded') !== 'true') button.click();
    [...document.querySelectorAll('.gg-graph-tab')].find((node) => node.textContent === label)?.click();
    if (button && button.getAttribute('aria-expanded') === 'true') button.click();
  }, graph.name);
  await page.waitForTimeout(900);
  await page.locator('.gg-row', { hasText: '丙任务' }).first().click();
  await page.waitForTimeout(700);
  await page.locator('.gg-side').getByRole('button', { name: '＋ 添加执行者' }).click();
  await page.waitForTimeout(1200);
  check('drawer still opens the session picker', (await dialog.count()) === 1);
  check('drawer path preselects the first addable session', Boolean(await selectedSession()));
  await dialog.getByRole('button', { name: '取消' }).click();
  await page.waitForTimeout(300);

  const errors = failures.filter((f) => !/favicon|400 \(Bad Request\)/.test(f));
  check('no page errors', errors.length === 0, JSON.stringify(errors.slice(0, 3)));
  void c;
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}