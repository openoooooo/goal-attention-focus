// Step 13c: `startAt` is where a `start` slot comes from (EXECUTION-MODEL §3.2).
//
// The 开始日 field in the task drawer writes `tasks.startAt`; the host turns that
// edit into a slot in the same action: today → today's list, tomorrow → that
// day's list, a past day → no slot, beyond 3 days → no slot (change startAt).
import { open, goto, openPanel, openView, log } from './_pw.mjs';
import { check, summary } from './_check.mjs';
import { api, pickGraph, reloadGraphs, seedGraph, clearDay, dayFromToday } from './_exectest.mjs';

const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
const DAYS = [0, 1, 2, 3, 20].map((offset) => dayFromToday(offset));
const { browser, page, failures } = await open({ width: 1600, height: 1000 });

/**
 * Write the drawer's 开始日 for a task and wait for the host to answer.
 * @param {string} title - the task row in the tree.
 * @param {string} day - `YYYY-MM-DD` or '' (clear).
 * @returns {Promise<boolean>} whether the field was found and filled.
 */
const setStartDay = async (title, day) => {
  await openView(page, '结构树');
  await page.evaluate((text) => {
    const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === text);
    row?.click();
  }, title);
  await page.waitForTimeout(900);
  const field = page.getByLabel('开始日');
  if (!(await field.count())) return false;
  await field.fill(day);
  await field.blur();
  await page.waitForTimeout(1200);
  return true;
};

const slotsOf = async (taskId) => {
  const out = [];
  for (const day of [DAYS[0], DAYS[1], DAYS[2], DAYS[3], DAYS[4]]) {
    const rows = (await api(page, `/today?date=${day}`)).body.data.filter((row) => row.taskId === taskId);
    for (const row of rows) out.push([row.day, row.source]);
  }
  return out;
};

try {
  await goto(page);
  await openPanel(page);
  const seeded = await seedGraph(page, stamp);
  const { graph, task } = seeded;
  await clearDay(page, { keep: { graphId: graph.id, task } });
  await reloadGraphs(page);
  await pickGraph(page, graph.name);
  await page.waitForTimeout(600);

  const found = await setStartDay(task.login.title, DAYS[1]);
  check('1 the drawer has a 开始日 field', found);
  let record = (await api(page, `/tasks/${task.login.id}`)).body.data.task;
  check('2 开始日 is saved on the task (startAt)', typeof record.startAt === 'number', JSON.stringify(record.startAt));
  let slots = await slotsOf(task.login.id);
  check('3 startAt = 明天 writes one start slot for 明天', JSON.stringify(slots) === JSON.stringify([[DAYS[1], 'start']]), JSON.stringify(slots));

  await setStartDay(task.pay.title, DAYS[0]);
  slots = await slotsOf(task.pay.id);
  check('4 startAt = 今天 puts it in today at once', JSON.stringify(slots) === JSON.stringify([[DAYS[0], 'start']]), JSON.stringify(slots));

  await setStartDay(task.report.title, dayFromToday(-1));
  record = (await api(page, `/tasks/${task.report.id}`)).body.data.task;
  slots = await slotsOf(task.report.id);
  check('5 startAt in the past writes no slot (no backfilled history)', typeof record.startAt === 'number' && slots.length === 0, JSON.stringify(slots));

  await setStartDay(task.upstream.title, DAYS[4]);
  record = (await api(page, `/tasks/${task.upstream.id}`)).body.data.task;
  slots = await slotsOf(task.upstream.id);
  check('6 startAt beyond 3 days writes no slot (the start date is only a date)', typeof record.startAt === 'number' && slots.length === 0, JSON.stringify(slots));

  // Clearing the start date takes the start slots it planted away.
  await setStartDay(task.login.title, '');
  record = (await api(page, `/tasks/${task.login.id}`)).body.data.task;
  slots = await slotsOf(task.login.id);
  check('7 clearing 开始日 removes its start slots', record.startAt === null && slots.length === 0, JSON.stringify([record.startAt, slots]));

  const real = failures.filter((f) => !/favicon|400 \(Bad Request\)|remote\.mux|CONNECTION_REFUSED/.test(f));
  check('8 no page errors', real.length === 0, JSON.stringify(real.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
