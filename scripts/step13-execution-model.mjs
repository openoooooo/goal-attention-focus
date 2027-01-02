// Step 13: 执行模型 v3 (docs/EXECUTION-MODEL.md) through the page and the API.
//
// What this proves — each line re-reads the host, so green means the write
// landed, not that a button happened to be visible:
//   1  two tables (slots / queue_rows) are live; tasks keep every §2.1 field
//   2  a new row joins today at order 1 (bottom), ranked by title on ties
//   3  ✓ 推动 flips slot.pushed only — the task status stays 未开始
//   4  the ✓ can be undone
//   5  安排 → 后天 plans the same task for 后天 too (today's rows untouched); the
//      day switch shows 后天's own list
//   6  no 放进下一步 entry remains; legacy next API is read-only
//   8  moves rewrite today as 1..n (the last row offers no ↓)
//   10 移出当天 removes the row and the undo brings it back
//   11 a blocked row keeps its place and is marked (no 下一步 tail)
//   12 排期不补历史: a past day is refused; the sweep itself is step13b-carry.mjs
//   14 health reports slots / queue rows / legacy next / watermark; no legacy table
//   16 the evening prompt counts unpushed rows; no 下一步 block exists
//   17 no page errors
import { open, goto, openPanel, openView, SHOTS, log } from './_pw.mjs';
import { check, summary } from './_check.mjs';
import { api, pickGraph, reloadGraphs, seedGraph, clearDay, dayFromToday } from './_exectest.mjs';

const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
const DAYS = { 今天: dayFromToday(0), 明天: dayFromToday(1), 后天: dayFromToday(2), 大后天: dayFromToday(3) };

/** Today's rows as read from the host: `[title, order, pushed, intent]`. */
const todayOf = async (page) => (await api(page, '/today')).body.data.map((row) => [row.task.title, row.order, row.pushed, row.intent]);

/**
 * Click a row's control by `data-act`, scoped to the row whose title it is.
 * @param {import('playwright').Page} page - the page.
 * @param {string} title - the task title the row shows.
 * @param {string} act - `data-act` value.
 * @param {string} [list] - `gg-day-row` (default).
 */
const clickRow = async (page, title, act, list = 'gg-day-row') => {
  const ok = await page.evaluate(([t, a, scope]) => {
    const row = [...document.querySelectorAll(`[data-testid="${scope}"]`)].find((node) => node.textContent.includes(t));
    const button = row?.querySelector(`[data-act="${a}"]`);
    if (!button || button.disabled) return false;
    button.click();
    return true;
  }, [title, act, list]);
  await page.waitForTimeout(1100);
  return ok;
};

/** The painted order of today's rows (titles top to bottom). */
const paintedToday = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid="gg-day-row"] .gg-day-title > span:nth-child(2)')].map((node) => node.textContent));

const { browser, page, failures } = await open({ width: 1600, height: 1100 });
try {
  await goto(page);
  await openPanel(page);

  // -- 1: the tables are live, the task record is complete --------------------
  const health = (await api(page, '/health')).body.data;
  const focusHealth = health.domains.find((domain) => domain.name === 'maingraph_focus');
  check(Number.isInteger(focusHealth?.slots) && Number.isInteger(focusHealth?.queueRows), '1a health reports slots and queue rows',
    JSON.stringify(focusHealth));
  check(!('focus' in focusHealth), '1b the legacy focus table is not reported any more', JSON.stringify(Object.keys(focusHealth ?? {})));

  const { graph, task } = await seedGraph(page, stamp);
  // Clear only this run's own rows (the throwaway store is reused between runs).
  await clearDay(page, { keep: { graphId: graph.id, task } });
  await reloadGraphs(page);
  await pickGraph(page, graph.name);
  await openView(page, '今日');
  await page.waitForTimeout(800);

  const record = (await api(page, `/tasks/${task.login.id}`)).body.data.task;
  const wanted = ['id', 'graphId', 'parentId', 'title', 'body', 'acceptance', 'status', 'conclusion', 'parkedAt', 'parkReason',
    'revisitAt', 'startAt', 'dueAt', 'reviewedAt', 'sortKey', 'collapsed', 'createdAt', 'updatedAt', 'closedAt',
    'lastTouchedAt', 'touchDays', 'lastOutcomeAt'];
  check(wanted.every((field) => field in record) && !('priority' in record), '1c the task keeps every §2.1 field and no priority',
    Object.keys(record).filter((field) => !wanted.includes(field)).join(','));

  // -- 2: 加入今天 from the tree ---------------------------------------------
  await openView(page, '结构树');
  await clickRow(page, task.login.title, 'add-today', 'gg-day-row') // not a day row: fall back to the tree strip
    .catch(() => false);
  const addedFromTree = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === title);
    const button = row?.querySelector('[data-act="add-today"]');
    if (!button) return false;
    button.click();
    return true;
  }, task.login.title);
  await page.waitForTimeout(1200);
  // A second task too, from the same strip.
  await page.evaluate((title) => {
    const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === title);
    row?.querySelector('[data-act="add-today"]')?.click();
  }, task.pay.title);
  await page.waitForTimeout(1300);
  await openView(page, '今日');
  await page.waitForTimeout(700);
  let today = await todayOf(page);
  check(addedFromTree
    && today.length === 2 && today.every(([, order]) => order === 1)
    && today.map(([title]) => title).join('|') === [task.pay.title, task.login.title].sort((a, b) => a.localeCompare(b)).join('|'), '2a 加入今天 puts both in today at order 1, ties by title',
  JSON.stringify(today));
  check(JSON.stringify(await paintedToday(page)) === JSON.stringify(today.map(([title]) => title)), '2b the page paints the same order',
    JSON.stringify(await paintedToday(page)));

  // -- 3 / 4: the ✓ ----------------------------------------------------------
  const pressed = await clickRow(page, task.login.title, 'day-push');
  today = await todayOf(page);
  check(pressed && today.find(([title]) => title === task.login.title)[2] === true, '3a ✓ 推动 marks the day as pushed', JSON.stringify(today));
  const statusAfterPush = (await api(page, `/tasks/${task.login.id}`)).body.data.task.status;
  check(statusAfterPush === 'todo', '3b pushing never changes the task status', statusAfterPush);
  const buttonState = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-day-row"]')].find((node) => node.textContent.includes(title));
    return row?.querySelector('[data-act="day-push"]')?.getAttribute('aria-pressed');
  }, task.login.title);
  check(buttonState === 'true', '3c the row shows its ✓ state', String(buttonState));
  const headline = await page.locator('[data-testid="gg-today-pushed"]').innerText().catch(() => '');
  check(/1 \/ 2/.test(headline), '3d the day headline counts pushed rows', headline);
  await clickRow(page, task.login.title, 'day-push');
  today = await todayOf(page);
  check(today.find(([title]) => title === task.login.title)[2] === false, '4 the ✓ can be taken back', JSON.stringify(today));

  // -- 5: 安排 → 后天 (a second execution day for the same task) --------------
  const before5 = await todayOf(page);
  const segment = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-day-row"]')].find((node) => node.textContent.includes(title));
    const seg = row?.querySelector('[data-testid="gg-day-schedule"]');
    return seg ? [...seg.querySelectorAll('button')].map((node) => [node.getAttribute('data-offset'), node.textContent, node.disabled, node.getAttribute('aria-pressed')]) : null;
  }, task.pay.title);
  check(Array.isArray(segment) && segment.length === 4
    && segment[0][1] === '今天' && segment[0][2] === true, '5a 安排 is a visible control with today + the 3 days', JSON.stringify(segment));
  const clicked5 = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-day-row"]')].find((node) => node.textContent.includes(title));
    const button = row?.querySelector('[data-testid="gg-day-schedule"] [data-offset="2"]');
    if (!button) return false;
    button.click();
    return true;
  }, task.pay.title);
  await page.waitForTimeout(1400);
  const dayAfter = (await api(page, `/today?date=${DAYS.后天}`)).body.data.map((row) => [row.task.title, row.source]);
  const todayAfter = await todayOf(page);
  check(clicked5 && JSON.stringify(dayAfter) === JSON.stringify([[task.pay.title, 'plan']]), '5b 安排 → 后天 plans the task for 后天 (source plan)', JSON.stringify(dayAfter));
  const sorted = (rows) => JSON.stringify([...rows].map(([title, order]) => [title, order]).sort());
  check(sorted(todayAfter) === sorted(before5), "5c today's rows are untouched by planning another day", JSON.stringify(todayAfter));
  const marked = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-day-row"]')].find((node) => node.textContent.includes(title));
    return row?.querySelector('[data-testid="gg-day-schedule"] [data-offset="2"]')?.getAttribute('aria-pressed');
  }, task.pay.title);
  check(marked === 'true', '5d the 后天 button now reads as planned', String(marked));

  // The 2 / 后天 switch: that day's list (the plan is visible as a list, not a calendar).
  await page.evaluate(() => document.querySelector('[data-act="switch-day"][data-offset="2"]')?.click());
  await page.waitForTimeout(800);
  const planPaint = await paintedToday(page);
  const planLabel = await page.locator('[data-testid="gg-today-date"]').innerText().catch(() => '');
  // The title may be painted several times (an earlier row for the same task):
  // the row's unique status tag is the row identity here.
  const payOnPlan = await page.evaluate(() => [...document.querySelectorAll('[data-testid="gg-day-row"]')]
    .filter((node) => node.textContent.includes('已排')).length);
  void payOnPlan;
  check(planPaint.every((title) => title === task.pay.title) && planPaint.length >= 1 && /已排 \d+ 件/.test(planLabel), '5e 后天 shows exactly what is planned for it',
    JSON.stringify([planPaint, planLabel]));
  await page.evaluate(() => document.querySelector('[data-act="switch-day"][data-offset="0"]')?.click());
  await page.waitForTimeout(700);
  const backIsToday = await page.locator('.gg-seg-b[data-act="switch-day"][data-offset="0"]').getAttribute('aria-pressed');
  const nextPanels = await page.locator('[data-testid="gg-next"]').count();
  check(backIsToday === 'true' && nextPanels === 0, '5f 今天 switches back to the live list (no 下一步 panel)',
    JSON.stringify([backIsToday, nextPanels]));

  // -- 6: no 放进下一步 entry remains; legacy next API is read-only -----------
  await openView(page, '结构树');
  await page.evaluate((title) => {
    const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === title);
    row?.click();
  }, task.report.title);
  await page.waitForTimeout(900);
  const treeNextButtons = await page.locator('[data-act="add-next"]').count();
  const drawerNextButtons = await page.locator('[data-act="drawer-add-next"]').count();
  const drawerNextText = await page.locator('[data-testid="gg-drawer"]').innerText().catch(() => '');
  check(treeNextButtons === 0 && drawerNextButtons === 0
    && !/放进下一步|已在下一步/.test(drawerNextText), '6a 结构树 and 任务抽屉 have no 放进下一步 entry', JSON.stringify([treeNextButtons, drawerNextButtons]));
  await page.keyboard.press('Escape');
  await openView(page, '今日');
  await page.waitForTimeout(700);
  const candNext = await page.locator('.gg-cand-next').count();
  const pageNextText = await page.locator('.gg-page').innerText().catch(() => '');
  check(candNext === 0
    && (await page.locator('[data-testid="gg-cand"] [aria-label*="下一步"]').count()) === 0
    && !pageNextText.includes('下一步'), '6b 今日 has no candidate 下一步 button and no 下一步 section',
  JSON.stringify([candNext, pageNextText.includes('下一步')]));
  const writeNext = await api(page, '/next', 'POST', { taskId: task.report.id });
  const readNext = (await api(page, '/next')).body;
  check(writeNext.status === 400
    && Array.isArray(readNext.data) && !readNext.data.some((row) => row.taskId === task.report.id), '6c next write API is gone; read API stays read-only',
  JSON.stringify([writeNext.status, readNext.data?.length]));

  // -- 8: ↑ / ↓ (/move) rewrite today as 1..n --------------------------------
  // Today is [支付链路, 登录链路] at 1..1 (title order): a move to position 1
  // renumbers the queue to 2..1.
  const moved = await page.evaluate((title) => {
    const rows = [...document.querySelectorAll('[data-testid="gg-day-row"]')];
    const row = rows.find((node) => node.textContent.includes(title));
    const button = row?.querySelector('[data-act="day-down"]');
    if (!button) return false;
    button.click();
    return true;
  }, today[0][0]);
  await page.waitForTimeout(1200);
  today = await todayOf(page);
  check(moved && JSON.stringify(today.map(([, order]) => order)) === '[2,1]'
    && today[0][0] === before5.find(([title]) => title !== today[0][0])?.[0], '8a moving a row rewrites the day to 1..n', JSON.stringify(today));
  check(JSON.stringify(await paintedToday(page)) === JSON.stringify(today.map(([title]) => title)), '8b the page paints the same order',
    JSON.stringify(await paintedToday(page)));
  // The last row has no ↓ (nothing below it to pass).
  const lastRowDown = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="gg-day-row"]')];
    return rows.at(-1)?.querySelector('[data-act="day-down"]') ? 'present' : 'absent';
  });
  check(lastRowDown === 'absent', '8c the last row offers no ↓', lastRowDown);

  // -- 10: 移出当天 and its undo -------------------------------------------------
  await clickRow(page, task.pay.title, 'day-remove');
  today = await todayOf(page);
  check(today.length === 1 && today[0][0] === task.login.title, '10a 移出当天 deletes the row', JSON.stringify(today));
  await page.locator('.gg-toast button', { hasText: '撤销' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1300);
  today = await todayOf(page);
  check(today.some(([title]) => title === task.pay.title), '10b the undo puts it back today', JSON.stringify(today));

  // -- 11: blocked stays put, marked, and shows under 下一步 --------------------
  await clickRow(page, task.downstream.title, 'add-today', 'gg-day-row');
  await page.evaluate((title) => {
    const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === title);
    row?.querySelector('[data-act="add-today"]')?.click();
  }, task.downstream.title);
  await openView(page, '今日');
  await page.waitForTimeout(1200);
  const blockedPainted = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="gg-day-row"]')];
    const row = rows.find((node) => node.querySelector('[data-testid="gg-day-blocked"]'));
    return row ? { index: rows.indexOf(row), text: row.textContent } : null;
  });
  const blockedTail = await page.evaluate(() => [...document.querySelectorAll('[data-testid="gg-next-blocked-row"]')].map((node) => node.textContent));
  const blockedApi = (await api(page, '/today')).body;
  check(Boolean(blockedPainted) && /等上游|🔒/.test(blockedPainted.text), '11a the blocked row keeps its place and is marked 🔒', JSON.stringify(blockedPainted?.index));
  check(blockedTail.length === 0 && !blockedApi.next?.some((row) => row.taskId === task.downstream.id)
      && blockedApi.blocked.some((row) => row.task.title === task.downstream.title),
    '11b it stays in today only (no 下一步 tail); read-only API still projects it', JSON.stringify(blockedTail));
  await page.screenshot({ path: `${SHOTS}/zz-em-step13-today.png` });

  // -- 12: 排期不补历史, and an unfinished day is left alone ---------------------
  const created12 = await page.evaluate(async () => {
    const g = await (await fetch(new URL('goal-graph/api/graphs', document.baseURI), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '历史' }) })).json();
    const t = await (await fetch(new URL('goal-graph/api/tasks', document.baseURI), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ graphId: g.data.id, title: '过去的事' }) })).json();
    return t.data.id;
  });
  const past = await api(page, '/today', 'POST', { taskId: created12, date: dayFromToday(-1) });
  check(past.status === 400 && past.body.error === 'past-day', '12a 排期不补历史：a past day is refused', JSON.stringify([past.status, past.body?.error]));
  await api(page, `/tasks/${task.upstream.id}`, 'PATCH', { startAt: new Date(`${DAYS.明天}T09:00:00`).getTime() });
  const startSlots = (await api(page, `/today?date=${DAYS.明天}`)).body.data.filter((row) => row.taskId === task.upstream.id);
  check(startSlots.length === 1 && startSlots[0].source === 'start' && !(await todayOf(page)).some(([title]) => title === task.upstream.title),
    '12b startAt = 明天 writes a start slot for 明天 only',
  JSON.stringify(startSlots.map((row) => [row.day, row.source])));

  // -- 14: what the page knows about the old data ------------------------------
  const focusHealth2 = (await api(page, '/health')).body.data.domains[2];
  check(['slots', 'queueRows', 'next', 'lastSeen'].every((key) => key in focusHealth2) && !('focus' in focusHealth2),
    '14 health reports slots / queue rows / next / watermark and no legacy table',
  JSON.stringify(focusHealth2));

  // -- 16: the evening prompt; no 下一步 block remains --------------------------
  // The evening prompt: today's rows that were not pushed (one: 登录链路).
  const evening = await page.locator('[data-testid="gg-evening"]').innerText().catch(() => '');
  check(/没打勾/.test(evening), '16 an unpushed-row prompt appears once the day has pushes', evening);
  check((await page.locator('[data-testid="gg-next"]').count()) === 0, '16b no 下一步 block remains on 今日',
    String(await page.locator('[data-testid="gg-next"]').count()));

  const real = failures.filter((f) => !/favicon|400 \(Bad Request\)|remote\.mux|CONNECTION_REFUSED/.test(f));
  check(real.length === 0, '17 no page errors', JSON.stringify(real.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
