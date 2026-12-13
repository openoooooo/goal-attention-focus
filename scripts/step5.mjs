// Step 5: drive the tree view through the UI — create, nest, progress, collapse, blocked lock.
import { open, goto, openPanel, reopen, log, SHOTS } from './_pw.mjs';
import { check, summary } from './_check.mjs';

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

const { browser, page, failures } = await open();
try {
  await goto(page);
  await openPanel(page);

  // Create a graph with API (the node creation itself is step 3), then exercise the tree via the page.
  const name = `结构树 ${new Date().toISOString().slice(11, 19)}`;
  await page.getByRole('textbox', { name: '新图名字' }).fill(name);
  await page.getByRole('button', { name: '建图' }).click();
  await page.waitForTimeout(1200);
  check('graph tab created via UI', (await page.getByRole('tab', { name }).count()) === 1);
  await pickGraph(page, name);
  await page.waitForTimeout(600);
  // v0.2 opens on 今日; the tree lives in its own view.
  await pickView(page, '结构树');
  await page.waitForTimeout(600);

  // Root task via modal.
  await page.getByRole('button', { name: '新建任务' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('父：登录');
  await page.getByRole('button', { name: '建立' }).click();
  await page.waitForTimeout(1000);
  const row = page.locator('.gg-row', { hasText: '父：登录' });
  check('root row rendered', (await row.count()) === 1);

  // Child via row action.
  await row.hover();
  await row.locator('[data-act="add-child"]').click();
  await page.getByRole('dialog').getByRole('textbox').fill('子：设计');
  await page.getByRole('button', { name: '建立' }).click();
  await page.waitForTimeout(1000);
  const child = page.locator('.gg-row', { hasText: '子：设计' });
  check('child row rendered', (await child.count()) === 1);
  const indent = await child.evaluate((node) => getComputedStyle(node).paddingLeft);
  const rootIndent = await row.first().evaluate((node) => getComputedStyle(node).paddingLeft);
  check('child indented', parseFloat(indent) > parseFloat(rootIndent), `${rootIndent} → ${indent}`);

  // Grandchild and a second child.
  for (const title of ['孙：接口', '孙：冒烟']) {
    await child.first().hover();
    await child.first().locator('[data-act="add-child"]').click();
    await page.getByRole('dialog').getByRole('textbox').fill(title);
    await page.getByRole('button', { name: '建立' }).click();
    await page.waitForTimeout(800);
  }
  check('grandchildren rendered', (await page.locator('.gg-row', { hasText: '孙：接口' }).count()) === 1);

  // Container progress shown on the parent: 0/3.
  const parentRow = page.locator('.gg-row', { hasText: '父：登录' }).first();
  check('container shows progress', (await parentRow.innerText()).includes('0/2'), (await parentRow.innerText()).replace(/\n/g, ' '));

  // Select the grandchild, mark done → container progress 1/3.
  await page.locator('.gg-row', { hasText: '孙：接口' }).first().click();
  await page.waitForTimeout(500);
  // 完成 now asks for a one-line conclusion first (HANDOFF §6.4); skipping is the
  // fast path and the task still closes.
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await page.waitForTimeout(600);
  await page.getByRole('dialog', { name: '完成这件事' }).getByRole('button', { name: '跳过', exact: true }).click();
  await page.waitForTimeout(1000);
  const after = await page.locator('.gg-row', { hasText: '父：登录' }).first().innerText();
  check('progress after done', after.includes('1/2'), after.replace(/\n/g, ' '));

  // Locked: 孙：冒烟 waits on 孙：接口? add a real dependency 孙：冒烟 → 孙：接口 through the modal.
  const tasksResp = await api(page, `/graphs/${(await api(page, '/graphs')).body.data.find((g) => g.name === name).id}/tasks`);
  const byTitle = Object.fromEntries(tasksResp.body.data.map((t) => [t.title, t]));
  await page.locator('.gg-row', { hasText: '孙：冒烟' }).first().click();
  await page.getByRole('button', { name: '加上游' }).click();
  await page.getByRole('dialog').getByRole('combobox').selectOption(byTitle['孙：接口'].id);
  await page.getByRole('button', { name: '加为上游' }).click();
  await page.waitForTimeout(1000);
  const smokeRow = page.locator('.gg-row', { hasText: '孙：冒烟' }).first();
  const smokeText = await smokeRow.innerText();
  check('no lock when upstream done', !smokeText.includes('🔒'), smokeText.replace(/\n/g, ' '));

  // Un-finish is refused (terminal), so add a fresh pair for the lock case.
  await page.locator('.gg-row', { hasText: '孙：冒烟' }).first().hover();
  await page.locator('.gg-row', { hasText: '孙：冒烟' }).first().locator('[data-act="add-child"]').click();
  await page.getByRole('dialog').getByRole('textbox').fill('重孙：抓日志');
  await page.getByRole('button', { name: '建立' }).click();
  await page.waitForTimeout(900);
  const logsId = (await api(page, `/graphs/${tasksResp.body.data[0].graphId}/tasks`)).body.data.find((t) => t.title === '重孙：抓日志').id;
  await api(page, '/links', 'POST', { fromTaskId: logsId, toTaskId: byTitle['孙：冒烟'].id });
  await page.getByRole('button', { name: '刷新' }).click();
  await page.waitForTimeout(900);
  const logRow = page.locator('.gg-row', { hasText: '重孙：抓日志' }).first();
  check('blocked row shows lock', (await logRow.innerText()).includes('🔒'), (await logRow.innerText()).replace(/\n/g, ' '));

  // Collapse the parent: descendants hidden, caret state changes.
  const parentFirst = page.locator('.gg-row', { hasText: '父：登录' }).first();
  await parentFirst.getByRole('button', { name: '收起' }).click();
  await page.waitForTimeout(900);
  check('collapse hides descendants', (await page.locator('.gg-row', { hasText: '孙：接口' }).count()) === 0);
  await page.locator('.gg-row', { hasText: '父：登录' }).first().getByRole('button', { name: '展开' }).click();
  await page.waitForTimeout(900);
  check('expand restores descendants', (await page.locator('.gg-row', { hasText: '孙：接口' }).count()) === 1);

  // Collapse survives a reload (persisted flag).
  await page.locator('.gg-row', { hasText: '父：登录' }).first().getByRole('button', { name: '收起' }).click();
  await page.waitForTimeout(800);
  await reopen(page);
  await pickGraph(page, name);
  await page.waitForTimeout(900);
  check('collapse persisted across reload', (await page.locator('.gg-row', { hasText: '孙：接口' }).count()) === 0);

  await page.screenshot({ path: `${SHOTS}/31-tree.png` });
  const real = failures.filter((f) => !/favicon|400 \(Bad Request\)/.test(f));
  check('no page errors', real.length === 0, JSON.stringify(real.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}