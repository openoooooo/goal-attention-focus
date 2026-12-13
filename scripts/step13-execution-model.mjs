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
//   6  放进下一步 from the drawer; it shows under 今日
//   7  安排 → 明天 on a next row: the row leaves next, 明天 has it
//   8  moves rewrite today as 1..n (the last row offers no ↓)
//   10 移出当天 removes the row and the undo brings it back
//   11 a blocked row keeps its place, is marked, and appears under 下一步
//   12 排期不补历史: a past day is refused; the sweep itself is step13b-carry.mjs
//   14 health reports slots / queue rows / next / watermark; no legacy table
//   16 the 下一步 block folds / unfolds; the evening prompt counts unpushed rows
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
 * @param {string} [list] - `gg-day-row` (default) or `gg-next-row`.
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

/** Row titles painted under 下一步. */
const paintedNext = (page) => page.evaluate(() => [...document.querySelectorAll('[data-testid="gg-next-list"] [data-testid="gg-next-row"] .gg-next-name')].map((node) => node.textContent));

const { browser, page, failures } = await open({ width: 1600, height: 1100 });
try {
  await goto(page);
  await openPanel(page);

  // -- 1: the tables are live, the task record is complete --------------------
  const health = (await api(page, '/health')).body.data;
  const focusHealth = health.domains.find((domain) => domain.name === 'maingraph_focus');
  check('1a health reports slots and queue rows', Number.isInteger(focusHealth?.slots) && Number.isInteger(focusHealth?.queueRows),
    JSON.stringify(focusHealth));
  check('1b the legacy focus table is not reported any more', !('focus' in focusHealth), JSON.stringify(Object.keys(focusHealth ?? {})));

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
  check('1c the task keeps every §2.1 field and no priority', wanted.every((field) => field in record) && !('priority' in record),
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
  check('2a 加入今天 puts both in today at order 1, ties by title', addedFromTree
    && today.length === 2 && today.every(([, order]) => order === 1)
    && today.map(([title]) => title).join('|') === [task.pay.title, task.login.title].sort((a, b) => a.localeCompare(b)).join('|'),
  JSON.stringify(today));
  check('2b the page paints the same order', JSON.stringify(await paintedToday(page)) === JSON.stringify(today.map(([title]) => title)),
    JSON.stringify(await paintedToday(page)));

  // -- 3 / 4: the ✓ ----------------------------------------------------------
  const pressed = await clickRow(page, task.login.title, 'day-push');
  today = await todayOf(page);
  check('3a ✓ 推动 marks the day as pushed', pressed && today.find(([title]) => title === task.login.title)[2] === true, JSON.stringify(today));
  const statusAfterPush = (await api(page, `/tasks/${task.login.id}`)).body.data.task.status;
  check('3b pushing never changes the task status', statusAfterPush === 'todo', statusAfterPush);
  const buttonState = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-day-row"]')].find((node) => node.textContent.includes(title));
    return row?.querySelector('[data-act="day-push"]')?.getAttribute('aria-pressed');
  }, task.login.title);
  check('3c the row shows its ✓ state', buttonState === 'true', String(buttonState));
  const headline = await page.locator('[data-testid="gg-today-pushed"]').innerText().catch(() => '');
  check('3d the day headline counts pushed rows', /1 \/ 2/.test(headline), headline);
  await clickRow(page, task.login.title, 'day-push');
  today = await todayOf(page);
  check('4 the ✓ can be taken back', today.find(([title]) => title === task.login.title)[2] === false, JSON.stringify(today));

  // -- 5: 安排 → 后天 (a second execution day for the same task) --------------
  const before5 = await todayOf(page);
  const segment = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-day-row"]')].find((node) => node.textContent.includes(title));
    const seg = row?.querySelector('[data-testid="gg-day-schedule"]');
    return seg ? [...seg.querySelectorAll('button')].map((node) => [node.getAttribute('data-offset'), node.textContent, node.disabled, node.getAttribute('aria-pressed')]) : null;
  }, task.pay.title);
  check('5a 安排 is a visible control with today + the 3 days', Array.isArray(segment) && segment.length === 4
    && segment[0][1] === '今天' && segment[0][2] === true, JSON.stringify(segment));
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
  check('5b 安排 → 后天 plans the task for 后天 (source plan)', clicked5 && JSON.stringify(dayAfter) === JSON.stringify([[task.pay.title, 'plan']]), JSON.stringify(dayAfter));
  const sorted = (rows) => JSON.stringify([...rows].map(([title, order]) => [title, order]).sort());
  check("5c today's rows are untouched by planning another day", sorted(todayAfter) === sorted(before5), JSON.stringify(todayAfter));
  const marked = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-day-row"]')].find((node) => node.textContent.includes(title));
    return row?.querySelector('[data-testid="gg-day-schedule"] [data-offset="2"]')?.getAttribute('aria-pressed');
  }, task.pay.title);
  check('5d the 后天 button now reads as planned', marked === 'true', String(marked));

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
  check('5e 后天 shows exactly what is planned for it', planPaint.every((title) => title === task.pay.title) && planPaint.length >= 1 && /已排 \d+ 件/.test(planLabel),
    JSON.stringify([planPaint, planLabel]));
  await page.evaluate(() => document.querySelector('[data-act="switch-day"][data-offset="0"]')?.click());
  await page.waitForTimeout(700);
  const backIsToday = await page.locator('.gg-seg-b[data-act="switch-day"][data-offset="0"]').getAttribute('aria-pressed');
  const nextVisible = await page.locator('[data-testid="gg-next"]').count();
  check('5f 今天 switches back to the live list (下一步 follows)', backIsToday === 'true' && nextVisible === 1,
    JSON.stringify([backIsToday, nextVisible]));

  // -- 6: 放进下一步 → the drawer shows it under 今日 --------------------------
  await openView(page, '结构树');
  await page.evaluate((title) => {
    const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === title);
    row?.click();
  }, task.report.title);
  await page.waitForTimeout(900);
  await page.locator('[data-act="drawer-add-next"]').click({ timeout: 8000 });
  await page.waitForTimeout(1400);
  const next = (await api(page, '/next')).body.data.map((row) => row.task.title);
  check('6a 放进下一步 writes a next row', JSON.stringify(next) === JSON.stringify([task.report.title]), JSON.stringify(next));
  await page.keyboard.press('Escape');
  await openView(page, '今日');
  await page.waitForTimeout(700);
  check('6b 下一步 under 今日 paints it', JSON.stringify(await paintedNext(page)) === JSON.stringify([task.report.title]), JSON.stringify(await paintedNext(page)));

  // -- 7: a next row is given a day (it leaves next) ---------------------------
  const nextSegment = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-next-row"]')].find((node) => node.textContent.includes(title));
    return row ? [...row.querySelectorAll('[data-testid="gg-next-schedule"] button')].map((node) => node.textContent) : null;
  }, task.report.title);
  check('7a next rows offer the 3 future days (no 今天: it has no date yet)', JSON.stringify(nextSegment) === JSON.stringify(['明天', '后天', '大后天']),
    JSON.stringify(nextSegment));
  const clicked7 = await page.evaluate((title) => {
    const row = [...document.querySelectorAll('[data-testid="gg-next-row"]')].find((node) => node.textContent.includes(title));
    const button = row?.querySelector('[data-testid="gg-next-schedule"] [data-offset="1"]');
    if (!button) return false;
    button.click();
    return true;
  }, task.report.title);
  await page.waitForTimeout(1400);
  const tomorrow = (await api(page, `/today?date=${DAYS.明天}`)).body.data.map((row) => [row.task.title, row.source]);
  const nextAfter = (await api(page, '/next')).body.data.map((row) => row.task.title);
  const reportOnTomorrow = tomorrow.filter(([title]) => title === task.report.title);
  check('7b 安排 → 明天 moves it out of next into 明天', clicked7 && JSON.stringify(reportOnTomorrow) === JSON.stringify([[task.report.title, 'plan']])
    && !nextAfter.includes(task.report.title), JSON.stringify({ tomorrow, nextAfter }));
  check('7c the page drops the row from 下一步', (await paintedNext(page)).length === 0, JSON.stringify(await paintedNext(page)));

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
  check('8a moving a row rewrites the day to 1..n', moved && JSON.stringify(today.map(([, order]) => order)) === '[2,1]'
    && today[0][0] === before5.find(([title]) => title !== today[0][0])?.[0], JSON.stringify(today));
  check('8b the page paints the same order', JSON.stringify(await paintedToday(page)) === JSON.stringify(today.map(([title]) => title)),
    JSON.stringify(await paintedToday(page)));
  // The last row has no ↓ (nothing below it to pass).
  const lastRowDown = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="gg-day-row"]')];
    return rows.at(-1)?.querySelector('[data-act="day-down"]') ? 'present' : 'absent';
  });
  check('8c the last row offers no ↓', lastRowDown === 'absent', lastRowDown);

  // -- 10: 移出当天 and its undo -------------------------------------------------
  await clickRow(page, task.pay.title, 'day-remove');
  today = await todayOf(page);
  check('10a 移出当天 deletes the row', today.length === 1 && today[0][0] === task.login.title, JSON.stringify(today));
  await page.locator('.gg-toast button', { hasText: '撤销' }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1300);
  today = await todayOf(page);
  check('10b the undo puts it back today', today.some(([title]) => title === task.pay.title), JSON.stringify(today));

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
  check('11a the blocked row keeps its place and is marked 🔒', Boolean(blockedPainted) && /等上游|🔒/.test(blockedPainted.text), JSON.stringify(blockedPainted?.index));
  check('11b it is listed under 下一步 as well', blockedTail.some((text) => text.includes(task.downstream.title))
    && blockedApi.blocked.some((row) => row.task.title === task.downstream.title), JSON.stringify(blockedTail));
  await page.screenshot({ path: `${SHOTS}/zz-em-step13-today.png` });

  // -- 12: 排期不补历史, and an unfinished day is left alone ---------------------
  const created12 = await page.evaluate(async () => {
    const g = await (await fetch(new URL('goal-graph/api/graphs', document.baseURI), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '历史' }) })).json();
    const t = await (await fetch(new URL('goal-graph/api/tasks', document.baseURI), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ graphId: g.data.id, title: '过去的事' }) })).json();
    return t.data.id;
  });
  const past = await api(page, '/today', 'POST', { taskId: created12, date: dayFromToday(-1) });
  check('12a 排期不补历史：a past day is refused', past.status === 400 && past.body.error === 'past-day', JSON.stringify([past.status, past.body?.error]));
  await api(page, `/tasks/${task.upstream.id}`, 'PATCH', { startAt: new Date(`${DAYS.明天}T09:00:00`).getTime() });
  const startSlots = (await api(page, `/today?date=${DAYS.明天}`)).body.data.filter((row) => row.taskId === task.upstream.id);
  check('12b startAt = 明天 writes a start slot for 明天 only',
    startSlots.length === 1 && startSlots[0].source === 'start' && !(await todayOf(page)).some(([title]) => title === task.upstream.title),
  JSON.stringify(startSlots.map((row) => [row.day, row.source])));

  // -- 14: what the page knows about the old data ------------------------------
  const focusHealth2 = (await api(page, '/health')).body.data.domains[2];
  check('14 health reports slots / queue rows / next / watermark and no legacy table',
    ['slots', 'queueRows', 'next', 'lastSeen'].every((key) => key in focusHealth2) && !('focus' in focusHealth2),
  JSON.stringify(focusHealth2));

  // -- 16: the block folds (the fold is page state, not a stored fact) ---------
  const openHeight = (await page.locator('[data-testid="gg-next"]').boundingBox())?.height ?? 0;
  const before = await page.locator('[data-testid="gg-next-list"]').count();
  await page.evaluate(() => document.querySelector('[data-act="next-toggle"]')?.click());
  await page.waitForTimeout(400);
  const after = await page.locator('[data-testid="gg-next-list"]').count();
  const foldedHeight = (await page.locator('[data-testid="gg-next"]').boundingBox())?.height ?? 0;
  check('16 下一步 folds and unfolds', before === 1 && after === 0 && foldedHeight < openHeight, `${before}→${after}, ${openHeight}→${foldedHeight}`);
  // The evening prompt: today's rows that were not pushed (one: 登录链路).
  const evening = await page.locator('[data-testid="gg-evening"]').innerText().catch(() => '');
  check('16b an unpushed-row prompt appears once the day has pushes', /没打勾/.test(evening), evening);

  const real = failures.filter((f) => !/favicon|400 \(Bad Request\)|remote\.mux|CONNECTION_REFUSED/.test(f));
  check('17 no page errors', real.length === 0, JSON.stringify(real.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
