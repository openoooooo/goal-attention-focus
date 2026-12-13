// Step 13b: the carry sweep (EXECUTION-MODEL §3.1) end to end.
//
// A "yesterday" instance of the one-off profile (same DSH_HOME, its own profile
// copy, its own port) writes real history: a row left unpushed on its today, a
// row planned for its tomorrow, and a row that was closed. Then this instance
// (the normal "today" one, started again so the sweep runs at start-up) is
// read: the unfinished rows must arrive once, the closed one must not.
//
// Environment: GG_OLD_PORT (default 8051), GG_OLD_PROFILE (default
// goalgraph-test-yesterday), GG_PORT / GG_LOG for the today instance.
import { open, goto, openPanel, dismissMask, log, SHOTS } from './_pw.mjs';
import { check, summary } from './_check.mjs';
import { api, pickGraph, seedGraph, clearDay } from './_exectest.mjs';

const OLD_PORT = Number(process.env.GG_OLD_PORT || 8051);
const OLD_PROFILE = process.env.GG_OLD_PROFILE || 'goalgraph-test-yesterday';
const OLD_HOME = process.env.GG_OLD_HOME || '/home/zzz/dsh_env-ggtest';
const OLD_LOG = process.env.GG_OLD_LOG || '/tmp/ggtest-yesterday.log';
const TODAY_PORT = Number(process.env.GG_PORT || 8050);
const TODAY_LOG = process.env.GG_LOG || '/tmp/ggtest.log';
const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');

/** Stop one instance by the exact port it listens on. */
const stop = async (port) => {
  const { execSync } = await import('node:child_process');
  try {
    const pids = execSync(`ss -ltnp 'sport = :${port}' | grep -o 'pid=[0-9]*' | cut -d= -f2`).toString().trim().split('\n').filter(Boolean);
    for (const pid of pids) process.kill(Number(pid), 'SIGTERM');
  } catch {
    /* already down */
  }
  await new Promise((resolve) => setTimeout(resolve, 2500));
};

/** Start the "today" instance again (its start-up runs the sweep). */
const startToday = async () => {
  const { execSync } = await import('node:child_process');
  execSync(`ss -ltnp 'sport = :${TODAY_PORT}' | grep -o 'pid=[0-9]*' | cut -d= -f2 | xargs -r kill`, { stdio: 'pipe' });
  execSync('sleep 2 && bash /home/zzz/dsh_plugin/goal-attention-focus/scripts/_gg-start.sh', {
    stdio: 'pipe',
    env: {
      ...process.env,
      GG_TEST_HOME: process.env.GG_TEST_HOME || '/home/zzz/dsh_env-ggtest',
      GG_PROFILE: 'goalgraph-test',
      GG_PORT: TODAY_PORT,
      GG_LOG: TODAY_LOG,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 2500));
};

try {
  // -- the yesterday instance writes history ---------------------------------
  const yesterday = await open({ width: 1500, height: 1000 });
  try {
    process.env.GG_PORT = String(OLD_PORT);
    process.env.GG_LOG = OLD_LOG;
    const { goto: oldGoto, openPanel: oldPanel } = await import('./_pw.mjs');
    await oldGoto(yesterday.page);
    await oldPanel(yesterday.page);
    const { graph, task } = await seedGraph(yesterday.page, stamp);
    // Its "today" is a day before ours (the instance runs with TZ=UTC+30):
    // everything planted here is yesterday's.
    await clearDay(yesterday.page, { keep: { graphId: graph.id, task } });
    await api(yesterday.page, '/today', 'POST', { taskId: task.login.id, intent: '昨天想把登录推到能自测' });
    await api(yesterday.page, '/today', 'POST', { taskId: task.upstream.id });
    await api(yesterday.page, '/today', 'POST', { taskId: task.report.id });
    await api(yesterday.page, `/tasks/${task.report.id}`, 'PATCH', { status: 'done' });
    // Only THIS run's seeded tasks (the throwaway store is reused between runs).
    const own = new Set(Object.values(task).map((item) => item.title));
    const oldRows = (await api(yesterday.page, '/today')).body.data.filter((row) => own.has(row.task.title))
      .map((row) => [row.task.title, row.pushed]);
    check('0 the "yesterday" instance holds two unfinished rows (the done one left today)',
      JSON.stringify(oldRows.map(([title]) => title).sort()) === JSON.stringify([task.login.title, task.upstream.title].sort()), JSON.stringify(oldRows));
    const oldSeen = (await api(yesterday.page, '/health')).body.data.domains[2].lastSeen;
    // Ours, in the host's local-day convention (the yesterday instance's date inputs).
    const ourDay = await yesterday.page.evaluate(() => `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`);
    check('0b its calendar day is a day before ours', oldSeen < ourDay, `${oldSeen} < ${ourDay}`);
    await yesterday.page.screenshot({ path: `${SHOTS}/zz-em-step13-yesterday.png` });
    globalThis.__seeded = { graph, task };
  } finally {
    await yesterday.browser.close();
  }
  const { graph, task } = globalThis.__seeded;
  // -- back to the today instance: its start-up sweep carries ------------------
  await stop(OLD_PORT);
  process.env.GG_PORT = String(TODAY_PORT);
  process.env.GG_LOG = TODAY_LOG;
  await startToday();
  const today = await open({ width: 1500, height: 1000 });
  try {
    await goto(today.page);
    await openPanel(today.page);
    await pickGraph(today.page, graph.name).catch(() => false);
    const rows = (await api(today.page, '/today')).body.data;
    const carried = rows.filter((row) => [task.login.id, task.upstream.id].includes(row.taskId));
    check('1 carried rows arrive with source carry', carried.length === 2 && carried.every((row) => row.source === 'carry'),
      JSON.stringify(carried.map((row) => [row.task.title, row.source])));
    check('2 the carried row keeps its shape: not pushed, own sentence empty', carried.every((row) => row.pushed === false && row.intent === ''),
      JSON.stringify(carried.map((row) => row.intent)));
    check('3 the closed yesterday row was not carried', !rows.some((row) => row.taskId === task.report.id), JSON.stringify(rows.map((row) => row.task.title)));
    check('4 the done task still owns its yesterday slot (the plan is a record)', (await api(today.page, `/tasks/${task.report.id}`)).body.data.task.status === 'done');
    await today.page.reload({ waitUntil: 'domcontentloaded' });
    await today.page.waitForTimeout(3500);
    await dismissMask(today.page);
    await openPanel(today.page);
    const again = (await api(today.page, '/today')).body.data.filter((row) => [task.login.id, task.upstream.id].includes(row.taskId));
    const lastSeen = (await api(today.page, '/health')).body.data.domains[2].lastSeen;
    const carriedToday = again.filter((row) => row.source === 'carry' && row.day === lastSeen);
    check('5 a second open does not carry twice', carriedToday.length === 2,
      JSON.stringify(again.map((row) => [row.task.title, row.source, row.day])));
    await today.page.screenshot({ path: `${SHOTS}/zz-em-step13-carry.png` });
    const real = today.failures.filter((f) => !/favicon|400 \(Bad Request\)|remote\.mux|CONNECTION_REFUSED/.test(f));
    check('6 no page errors', real.length === 0, JSON.stringify(real.slice(0, 3)));
  } finally {
    await today.browser.close();
  }
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  summary();
}
