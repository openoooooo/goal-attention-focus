// Before / after shots of the 今日 page for the execution-model work.
//
// Seeds a day (two manual rows with sentences, two rows added without one), takes
// 今日 + 下一步(area) shots. Run it once before the change (saves into
// `.shots/zz-em-before-*`) and once after (`.shots/zz-em-after-*`).
import { open, goto, openPanel, dismissMask, log, SHOTS } from './_pw.mjs';
import { api, pickGraph, seedGraph, clearDay, dayFromToday } from './_exectest.mjs';

const tag = process.argv[2] === 'after' ? 'after' : 'before';
const stamp = `em${tag}`;
const { browser, page, failures } = await open({ width: 1600, height: 1000 });
try {
  await goto(page);
  await openPanel(page);
  const { graph, task } = await seedGraph(page, stamp);
  await clearDay(page, { keep: { graphId: graph.id, task } });
  // Today carries one pushed row (✓) and one not yet pushed (the evening prompt).
  // On the new code: one more row is planned for 后天 (the assignment) and one
  // waits in 下一步, so both blocks have content. The old code refuses both; the
  // shot then simply has two rows and no blocks — that is what changed.
  const rows = [
    { taskId: task.login.id, intent: '联调通，跑通 3 条用例' },
    { taskId: task.downstream.id, intent: '把接口打通到能自测' },
  ];
  for (const row of rows) {
    const res = await api(page, '/today', 'POST', row);
    if (res.status !== 200) log(`${tag}: could not add ${row.taskId.slice(0, 4)} (${res.body?.error})`);
  }
  // ✓ on one row (new code only; the old one has no push mark).
  const pushed = await api(page, `/today/${task.downstream.id}/pushed`, 'POST', { pushed: true });
  if (pushed.status !== 200) log(`${tag}: no push mark (${pushed.body?.error})`);
  // 下一步 and 后天 (new code only).
  for (const [path, body] of [['/next', { taskId: task.report.id }], ['/today', { taskId: task.pay.id, date: dayFromToday(2) }]]) {
    const res = await api(page, path, 'POST', body);
    if (res.status !== 200) log(`${tag}: ${path} refused (${res.body?.error})`);
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await dismissMask(page);
  await openPanel(page);
  await pickGraph(page, graph.name);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/zz-em-${tag}-today.png`, fullPage: true });
  log(`${tag}: today rows = ${await page.locator('.gg-day-row').count()}, next block = ${await page.locator('[data-testid="gg-next"]').count()}`);
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
}
