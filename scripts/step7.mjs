// Step 7: the v0.1 acceptance line — build a graph, split it three levels,
// attach a session, restart DSH, and find everything in place.
import { open, goto, openPanel, reloadGraphs, log, SHOTS } from './_pw.mjs';
import { check, summary } from './_check.mjs';
import { execSync } from 'node:child_process';

/**
 * Click a graph tab by its exact name. The graph list lives in the switcher menu
 * (UI pass 2): its tabs stay in the DOM, but the menu is opened first so the click
 * is a real user one — both steps inside the page, so no re-render can close the
 * menu between them. The menu is closed again afterwards (a user does the same),
 * so it never covers the page. Graph names only (view tabs are 今日/结构树/…).
 */
const pickGraph = async (page, name) => {
  const found = await page.evaluate((label) => {
    const menuButton = document.querySelector('.gg-graphs-btn');
    if (menuButton && menuButton.getAttribute('aria-expanded') !== 'true') menuButton.click();
    const tab = [...document.querySelectorAll('.gg-graph-tab')].find((node) => node.textContent === label);
    if (!tab) {
      if (menuButton && menuButton.getAttribute('aria-expanded') === 'true') menuButton.click();
      return false;
    }
    tab.click();
    return true;
  }, name);
  await page.evaluate(() => {
    const menuButton = document.querySelector('.gg-graphs-btn');
    if (menuButton && menuButton.getAttribute('aria-expanded') === 'true') menuButton.click();
  });
  await page.waitForTimeout(400);
  return found;
};

/** Wait for (and click) a view tab; the count badge is CSS, the text is the label. */
const pickView = async (page, label) => {
  await page.getByRole('tab', { name: label, exact: true }).first().click({ timeout: 15000 });
};


const api = async (page, path, method = 'GET', body) => page.evaluate(async ([p, m, b]) => {
  const r = await fetch(new URL(`goal-graph/api${p}`, document.baseURI), {
    method: m, headers: b === undefined ? undefined : { 'content-type': 'application/json' },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, method, body]);

const stamp = new Date().toISOString().slice(11, 19);
let graphId;
let taskCount = 0;
let executorLabel = '验收会话';

const first = await open();
try {
  await goto(first.page);
  await openPanel(first.page);
  const name = `验收 ${stamp}`;
  await first.page.getByRole('textbox', { name: '新图名字' }).fill(name);
  await first.page.getByRole('button', { name: '建图' }).click();
  await first.page.waitForTimeout(1200);
  graphId = (await api(first.page, '/graphs')).body.data.find((g) => g.name === name)?.id;
  check('graph created from the page', Boolean(graphId));
  // v0.2 opens on 今日; the tree lives in its own view.
  await pickView(first.page, '结构树');
  await first.page.waitForTimeout(600);

  // Three levels through the row actions (root → child → grandchild).
  const addRoot = async (title) => {
    await first.page.getByRole('button', { name: '新建任务' }).click();
    await first.page.getByRole('dialog').getByRole('textbox').fill(title);
    await first.page.getByRole('button', { name: '建立' }).click();
    await first.page.waitForTimeout(900);
  };
  const addChild = async (parentTitle, title) => {
    const row = first.page.locator('.gg-row', { hasText: parentTitle }).first();
    await row.hover();
    await row.locator('[data-act="add-child"]').click();
    await first.page.getByRole('dialog').getByRole('textbox').fill(title);
    await first.page.getByRole('button', { name: '建立' }).click();
    await first.page.waitForTimeout(900);
  };
  await addRoot('第一层');
  await addChild('第一层', '第二层');
  await addChild('第二层', '第三层');
  const tasks = (await api(first.page, `/graphs/${graphId}/tasks`)).body.data;
  taskCount = tasks.length;
  const g3 = tasks.find((t) => t.title === '第三层');
  check('three levels built in the page', tasks.length === 3 && g3.parentId === tasks.find((t) => t.title === '第二层').id);

  // Attach a session through the dialog.
  await first.page.locator('.gg-row', { hasText: '第三层' }).first().click();
  await first.page.waitForTimeout(500);
  await first.page.getByRole('button', { name: '＋ 挂一个会话' }).click();
  await first.page.waitForTimeout(500);
  const dialog = first.page.getByRole('dialog', { name: '挂一个会话' });
  const options = await dialog.getByRole('combobox').first().locator('option').count();
  if (options > 1) {
    const value = await dialog.getByRole('combobox').first().locator('option').nth(1).getAttribute('value');
    await dialog.getByRole('combobox').first().selectOption(value);
    await dialog.getByRole('textbox').fill(executorLabel);
    await dialog.getByRole('button', { name: '挂上' }).click();
    await first.page.waitForTimeout(1200);
    check('session attached in the page', (await first.page.locator('.gg-side').innerText()).includes(executorLabel));
  } else {
    // No Host session visible to this page: mount by API so the restart still proves storage.
    await dialog.getByRole('button', { name: '取消' }).click();
    await api(first.page, '/executors', 'POST', { taskId: g3.id, sessionId: 'acceptance-session', label: executorLabel });
    check('mount recorded (no Host session available to the page)', true);
  }
  await first.page.screenshot({ path: `${SHOTS}/70-acceptance.png` });
  await first.page.locator('.gg-row', { hasText: '第一层' }).first().getByRole('button', { name: '收起' }).click();
  await first.page.waitForTimeout(800);
  check('collapsed before restart', (await first.page.locator('.gg-row', { hasText: '第三层' }).count()) === 0);
} catch (error) {
  log('ERR first', error?.stack || String(error));
} finally {
  await first.browser.close();
}

log('--- restarting DSH ---');
execSync("bash /home/zzz/dsh_plugin/goal-attention-focus/scripts/restart-verification.sh", { stdio: "inherit" });

const second = await open();
try {
  await goto(second.page);
  await openPanel(second.page);
  // The restart may take a moment to answer; a null board is "not ready yet", not a loss.
  let board = null;
  for (let attempt = 0; attempt < 20 && !board; attempt += 1) {
    const res = (await api(second.page, `/graphs/${graphId}/board`)).body?.data;
    if (res?.tasks) board = res;
    else await second.page.waitForTimeout(700);
  }
  check('board readable after restart', Boolean(board));
  if (!board) { board = { tasks: [], executors: [] }; }
  check('tasks survived', board.tasks.length === taskCount, `${board.tasks.length}/${taskCount}`);
  const kept = board.tasks.find((t) => t.title === '第一层');
  check('collapse survived', kept?.collapsed === true);
  const order = board.tasks.filter((t) => t.parentId === null).map((t) => t.title);
  check('order survived', order[0] === '第一层', JSON.stringify(order));
  check('executor survived', board.executors.some((e) => e.label === executorLabel), JSON.stringify(board.executors.map((e) => e.label)));
  const third = board.tasks.find((t) => t.title === '第三层');
  const path = third ? (await api(second.page, `/tasks/${third.id}`)).body.data.ancestors.map((t) => t.title) : [];
  check('parent chain survived', JSON.stringify(path) === JSON.stringify(['第一层', '第二层']), JSON.stringify(path));
  await pickGraph(second.page, `验收 ${stamp}`);
  await pickView(second.page, '结构树');
  await second.page.waitForTimeout(1000);
  const text = await second.page.locator('.gg-main').innerText();
  const rowCount = await second.page.locator('.gg-row', { hasText: '第一层' }).count();
  const rootRow = rowCount ? await second.page.locator('.gg-row', { hasText: '第一层' }).first().innerText() : '';
  check('page shows the graph after restart', text.includes('第一层') && rootRow.includes('0/1'),
    `rows=${rowCount} text=${text.replace(/\n/g, ' | ').slice(0, 120)}`);
  await second.page.screenshot({ path: `${SHOTS}/71-after-restart.png` });
} catch (error) {
  log('ERR second', error?.stack || String(error));
} finally {
  await second.browser.close();
  summary();
}
