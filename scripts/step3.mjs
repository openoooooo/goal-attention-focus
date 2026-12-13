// Step 3: graph switching + task CRUD, parent/child, sibling order.
import { open, goto, openPanel, log } from './_pw.mjs';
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

  const stamp = new Date().toISOString().slice(11, 19);
  const nameA = `图 A ${stamp}`;
  const nameB = `图 B ${stamp}`;
  const g1 = (await api(page, '/graphs', 'POST', { name: nameA })).body.data.id;
  const g2 = (await api(page, '/graphs', 'POST', { name: nameB, kind: 'area' })).body.data.id;
  check('create two graphs', Boolean(g1 && g2));

  const a = (await api(page, '/tasks', 'POST', { graphId: g1, title: '父 A' })).body.data;
  const b = (await api(page, '/tasks', 'POST', { graphId: g1, parentId: a.id, title: '子 1' })).body.data;
  const c = (await api(page, '/tasks', 'POST', { graphId: g1, parentId: a.id, title: '子 2' })).body.data;
  const d = (await api(page, '/tasks', 'POST', { graphId: g1, parentId: b.id, title: '孙 1' })).body.data;
  check('three levels', a.parentId === null && b.parentId === a.id && d.parentId === b.id);
  check('sibling order by sortKey', b.sortKey < c.sortKey, `${b.sortKey} < ${c.sortKey}`);

  // Insert before child 2 → between child 1 and 2.
  const e = (await api(page, '/tasks', 'POST', { graphId: g1, parentId: a.id, title: '子 1.5', afterTaskId: b.id })).body.data;
  check('insert after first', b.sortKey < e.sortKey && e.sortKey < c.sortKey);

  const list = (await api(page, `/graphs/${g1}/tasks`)).body.data;
  const kids = list.filter((t) => t.parentId === a.id).sort((x, y) => (x.sortKey < y.sortKey ? -1 : 1)).map((t) => t.title);
  check('child order', JSON.stringify(kids) === JSON.stringify(['子 1', '子 1.5', '子 2']), JSON.stringify(kids));

  // Move 孙 1 under 子 2 at the head.
  const moved = (await api(page, `/tasks/${d.id}/move`, 'POST', { parentId: c.id, beforeTaskId: null })).body.data;
  check('move reparents', moved.parentId === c.id);

  // Cross-graph parent is refused.
  const other = (await api(page, '/tasks', 'POST', { graphId: g2, title: '别的图的根' })).body.data;
  const bad = await api(page, '/tasks', 'POST', { graphId: g1, parentId: other.id, title: '错跨图' });
  check('cross-graph refused', bad.status === 400 && bad.body.error === 'cross-graph', JSON.stringify(bad.body));

  // Cycle through re-parent is refused.
  const cyc = await api(page, `/tasks/${a.id}/move`, 'POST', { parentId: d.id });
  check('move into own descendant refused', cyc.status === 400 && cyc.body.error === 'cycle', JSON.stringify(cyc.body));

  // Rename + collapse.
  const ren = (await api(page, `/tasks/${c.id}`, 'PATCH', { title: '子 2 改名', collapsed: true, body: '目标正文' })).body.data;
  check('patch title/collapsed/body', ren.title === '子 2 改名' && ren.collapsed === true && ren.body === '目标正文');

  // Graph switch shows only its tasks.
  const tasksB = (await api(page, `/graphs/${g2}/tasks`)).body.data;
  check('graph isolation', tasksB.length === 1 && tasksB[0].id === other.id);

  // Delete refuses a parent with children, allows a leaf.
  const delParent = await api(page, `/tasks/${c.id}`, 'DELETE');
  check('delete with children refused', delParent.status === 400 && delParent.body.error === 'has-children');
  const delLeaf = await api(page, `/tasks/${d.id}`, 'DELETE');
  check('delete leaf', delLeaf.status === 200 && delLeaf.body.data.deleted[0] === d.id);

  // Events: creation appended per task.
  const detailRes = await api(page, `/tasks/${a.id}`); log('DETAIL', JSON.stringify(detailRes).slice(0, 300)); const detail = detailRes.body.data ?? {};
  check('created event recorded', detail.events.some((ev) => ev.kind === 'created'));

  // Page reflects graphs: both tabs are present and switching shows each tree.
  await page.getByRole('button', { name: '刷新', exact: true }).click().catch(() => {});
  await page.waitForTimeout(800);
  check('page lists both graphs', (await page.getByRole('tab', { name: nameA, exact: true }).count()) === 1
    && (await page.getByRole('tab', { name: nameB, exact: true }).count()) === 1);
  await pickGraph(page, nameA);
  await page.waitForTimeout(900);
  check('graph A tree renders', (await page.locator('.gg-row', { hasText: '父 A' }).count()) === 1);
  await pickGraph(page, nameB);
  await page.waitForTimeout(900);
  check('graph B tree renders its own tasks', (await page.locator('.gg-row', { hasText: '别的图的根' }).count()) === 1
    && (await page.locator('.gg-row', { hasText: '父 A' }).count()) === 0);

  const real = failures.filter((f) => !/favicon|400 \(Bad Request\)/.test(f));
  check('no page errors', real.length === 0, JSON.stringify(real.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}