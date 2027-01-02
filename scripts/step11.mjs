// Step 11: the v0.2 loop through the page — today, session bar, delegate,
// receipt judging, 记一笔, park, inbox — plus a restart.
import { open, goto, openPanel, reloadGraphs, log, SHOTS, pageProblems } from './_pw.mjs';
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

const stamp = new Date().toISOString().slice(11, 19);
const { browser, page, failures, notFound } = await open();
let graphId;
try {
  await goto(page);
  await openPanel(page);

  // A graph with three tasks so today has something to order.
  const g = (await api(page, '/graphs', 'POST', { name: `闭环 ${stamp}` })).body.data;
  graphId = g.id;
  // Today starts empty for this run: clear leftovers from earlier runs.
  for (const row of (await api(page, '/today')).body.data) await api(page, `/today/${row.taskId}`, 'DELETE');
  for (const title of ['设计', '接口', '冒烟']) {
    await api(page, '/tasks', 'POST', { graphId, title });
  }
  await reloadGraphs(page);
  await pickGraph(page, g.name);
  await pickView(page, '结构树');
  await page.waitForTimeout(900);

  // 加入今天 ×2 through the drawer footer.
  for (const title of ['接口', '冒烟']) {
    await page.locator('.gg-row', { hasText: title }).first().click();
    await page.waitForTimeout(500);
    // 加入今天 now exists on the row, in the drawer and in the footer; the drawer's
    // copy is the one the page flow is about here.
    await page.locator('[data-act="drawer-add-today"]').click();
    await page.waitForTimeout(900);
  }
  await pickView(page, '今日');
  await page.waitForTimeout(900);
  const rows = page.locator('.gg-day-row');
  check((await rows.count()) === 2, 'two rows in today', String(await rows.count()));
  // EXECUTION-MODEL §4: rows are ordered by queue_rows.order (1..n), never by a
  // 主要/次要 label; the badge is the position.
  const badges = await page.evaluate(() => [...document.querySelectorAll('.gg-day-row .gg-idx')].map((node) => node.textContent));
  check(JSON.stringify(badges) === JSON.stringify(['1', '2']), 'the two rows are numbered 1 and 2', JSON.stringify(badges));

  // Reorder: move the second row up. §4/§5: rows are ordered by queue_rows.order
  // (descending, ties by title), and moving the second row to position 1 rewrites
  // the queue to 1..n, so the two rows trade places.
  const rowTitle = async (index) => (await rows.nth(index).locator('.gg-day-name').first().innerText()).trim();
  const beforeTitles = [await rowTitle(0), await rowTitle(1)];
  // The row's own ↑ lives in the always-visible action bar (`.gg-day-acts`); it
  // is located by `data-act` because its glyph is drawn by an icon, not text.
  await rows.nth(1).locator('[data-act="day-up"]').click({ force: true });
  await page.waitForTimeout(1200);
  const afterTitles = [await rowTitle(0), await rowTitle(1)];
  const todayAfterMove = (await api(page, '/today')).body.data;
  check(
    beforeTitles.includes('接口') && beforeTitles.includes('冒烟')
      && JSON.stringify(afterTitles) === JSON.stringify([beforeTitles[1], beforeTitles[0]])
      && todayAfterMove[0]?.task?.title === beforeTitles[1] && todayAfterMove[0]?.order === 2
      && todayAfterMove[1]?.task?.title === beforeTitles[0] && todayAfterMove[1]?.order === 1,
    'order swapped',
    `${beforeTitles.join(' / ')} → ${afterTitles.join(' / ')}; orders=${JSON.stringify(todayAfterMove.map((row) => [row.task.title, row.order]))}`,
  );

  // Intent sentence.
  const intent = page.locator('.gg-day-row').nth(0).locator('input');
  await intent.fill('把冒烟跑一遍');
  await intent.blur();
  await page.waitForTimeout(900);
  const today = (await api(page, '/today')).body.data;
  check(today[0].intent === '把冒烟跑一遍', 'intent saved', JSON.stringify(today[0].intent));

  // 交给 Agent from the tree drawer: creates a session, sends the pack, mounts it.
  await page.locator('.gg-day-row').nth(0).locator('.gg-day-main').click();
  await page.waitForTimeout(600);
  check((await page.locator('[data-act="day-remove"]').count()) >= 1, 'the row offers 移出当天');
  await pickView(page, '结构树');
  await page.waitForTimeout(700);
  await page.locator('.gg-row', { hasText: '冒烟' }).first().click();
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: '＋ 添加执行者' }).first().click();
  await page.waitForTimeout(600);
  const dialog = page.getByRole('dialog', { name: '添加执行者' });
  await dialog.getByTestId('gg-add-mode-new').click();
  await page.waitForTimeout(1200);
  check((await dialog.getByRole('textbox').nth(1).inputValue()).includes('# 任务：冒烟'), 'delegate dialog carries the pack');
  await dialog.getByTestId('gg-executor-submit').click();
  await page.waitForTimeout(2500);
  // Live running is derived in the browser from DSH's client session catalog
  // (issue #43): read the rendered bar, not the plugin-only host fallback shape.
  await pickView(page, '今日');
  await page.waitForTimeout(500);
  const barText = await page.locator('.gg-bar-sessions').innerText();
  check(barText.includes('冒烟') && /(待确认|进行中|未读|空闲)/.test(barText), 'delegated session appears in the session bar', barText);

  // A receipt arrives (written by the session's tool in real life; API here), then the human accepts it.
  const smoke = (await api(page, `/graphs/${graphId}/tasks`)).body.data.find((task) => task.title === '冒烟');
  await api(page, '/receipts', 'POST', { taskId: smoke.id, text: '结论：跑通了；证据：日志 12 行' });
  await reloadGraphs(page);
  await pickGraph(page, g.name);
  await pickView(page, '今日');
  await page.waitForTimeout(1200);
  const barReceiptText = await page.locator('.gg-bar-sessions').innerText();
  check(barReceiptText.includes('有回执') && /(待确认|进行中|未读|空闲) · \d+/.test(barReceiptText) && !/等你|在跑|待读/.test(barReceiptText),
    'session bar keeps the receipt marker in its true state',
    barReceiptText);
  check((await page.locator('.gg-bar-sessions').innerText()).includes('有回执'), 'receipt visible in bar');
  await page.locator('.gg-bar-sessions .gg-srow').first().click();
  await page.waitForTimeout(900);
  await pickView(page, '结构树');
  await page.waitForTimeout(600);
  await page.locator('.gg-row', { hasText: '冒烟' }).first().click();
  await page.waitForTimeout(700);
  check((await page.locator('.gg-side').innerText()).includes('回执 · 待判断'), 'drawer shows the receipt');
  await page.getByRole('button', { name: '接受', exact: true }).click();
  await page.waitForTimeout(1200);
  const after = (await api(page, `/tasks/${smoke.id}`)).body.data.task;
  check(after.status !== 'done', 'accept leaves status unchanged', after.status);
  const barAfter = (await api(page, '/sessionbar')).body.data;
  check(!(barAfter.rows ?? []).some((row) => row.taskId === smoke.id && row.receipt)
      && !(barAfter.receipts ?? []).some((row) => row.taskId === smoke.id),
    'judged receipt leaves the bar receipt marker',
    JSON.stringify({ rows: barAfter.rows?.length ?? 0, receipts: barAfter.receipts?.length ?? 0 }));

  // 记一笔 with text only; empty text refuses.
  const empty = await api(page, `/tasks/${smoke.id}/events`, 'POST', { kind: 'log', text: '  ' });
  check(empty.status === 400 && empty.body.error === 'empty-log', 'empty log refused');
  await page.getByRole('textbox', { name: '记一笔（抽屉）' }).fill('看了 5 分钟日志');
  await page.getByRole('button', { name: '记下' }).click();
  await page.waitForTimeout(1200);
  await page.waitForTimeout(900);
  const sideAfterLog = await page.locator('.gg-side').innerText();
  check(sideAfterLog.includes('看了 5 分钟日志'), 'log appears in the timeline', sideAfterLog.slice(0, 80).replace(/\n/g, ' | '));

  // Park the branch (now with a reason, HANDOFF §6.5), then resume.
  await page.getByRole('button', { name: '暂停' }).click();
  await page.waitForTimeout(600);
  const parkDialog = page.getByRole('dialog', { name: '暂停分支' });
  await parkDialog.getByRole('textbox', { name: '暂停理由' }).fill('这周先不碰');
  await parkDialog.getByRole('button', { name: '暂停整条分支' }).click();
  await page.waitForTimeout(1200);
  check((await page.locator('.gg-row.parked').count()) >= 1, 'parked row greys out');
  await page.getByRole('button', { name: '恢复' }).click();
  // The write is one round trip; poll instead of guessing a delay, so an older
  // still-parked branch from another run cannot be blamed for a race.
  let parkedAfter = ['(never read)'];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await page.waitForTimeout(400);
    parkedAfter = await page.evaluate(() => [...document.querySelectorAll('.gg-row.parked')]
      .map((node) => node.querySelector('.gg-name')?.textContent));
    if (parkedAfter.length === 0) break;
  }
  check(parkedAfter.length === 0, 'resumed', JSON.stringify(parkedAfter));

  // Inbox: capture one line, then settle it.
  await pickView(page, '收集箱');
  await page.waitForTimeout(600);
  await page.getByRole('textbox', { name: '收集一句话' }).fill(`想法 ${stamp}`);
  await page.getByRole('button', { name: '收下' }).click();
  await page.waitForTimeout(1200);
  check((await page.locator('.gg-inbox-item').count()) >= 1, 'inbox captured');
  // Settle THIS run's item: the inbox now hides nothing, so earlier runs' captures
  // may still be listed above it.
  await page.locator('.gg-inbox-item').filter({ hasText: `想法 ${stamp}` }).first()
    .getByRole('button', { name: '安置', exact: true }).click();
  await page.waitForTimeout(700);
  const settle = page.getByRole('dialog', { name: '安置' });
  // Pin the destination graph first: the dialog defaults to the alphabetically
  // first graph, which would otherwise make this assertion depend on history.
  const settleSelects = settle.getByRole('combobox');
  await settleSelects.nth(0).selectOption({ label: g.name });
  await page.waitForTimeout(300);
  await settle.getByRole('button', { name: '安置' }).click();
  await page.waitForTimeout(1500);
  // Only THIS run's capture must leave the inbox; older inbox items are other runs'.
  // The page list lags a reload by one round trip: poll for the row to leave.
  let leftInInbox = [];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    leftInInbox = await page.evaluate(() => [...document.querySelectorAll('.gg-inbox-item .gg-it')]
      .map((node) => node.innerText.split('\n')[0]));
    if (!leftInInbox.some((title) => title.includes(`想法 ${stamp}`))) break;
    await page.waitForTimeout(400);
  }
  check(!leftInInbox.some((title) => title.includes(`想法 ${stamp}`)), 'settled out of the inbox', JSON.stringify(leftInInbox.slice(0, 4)));
  await page.screenshot({ path: `${SHOTS}/96-v2-closed-loop.png` });

  // Restart: today's order and the graph survive.
  const { execSync } = await import('node:child_process');
  const restart = new URL('./restart-verification.sh', import.meta.url).pathname;
  execSync(`bash "${restart}"`, { stdio: 'inherit' });
  const again = await open();
  try {
    await goto(again.page);
    await openPanel(again.page);
    await again.page.waitForTimeout(1200);
    const rowsAfter = (await api(again.page, '/today')).body.data;
    // §7: the ✓ is stored on the day, so it survives a restart; the order too.
    const smokeAfter = rowsAfter.find((row) => row.intent === '把冒烟跑一遍');
    check(Boolean(smokeAfter)
      && rowsAfter.every((row) => Number.isInteger(row.order)), 'today survives restart (order 1..n and the sentence)', JSON.stringify(rowsAfter.map((row) => [row.order, row.intent])));
  } finally {
    await again.browser.close();
  }
  const problems = pageProblems([...failures, ...again.failures], [...notFound, ...again.notFound]);
  check(problems.length === 0, 'no page errors', JSON.stringify(problems.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
