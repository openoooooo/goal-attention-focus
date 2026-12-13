// Step 6: attach a session to a task in the UI, label it, jump to it, detach —
// using a session the user created through DSH when one exists.
import { open, goto, openPanel, reloadGraphs, log, SHOTS } from './_pw.mjs';
import { check, summary } from './_check.mjs';
import { readdirSync, statSync } from 'node:fs';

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


const SESSIONS = '/home/zzz/dsh_env-gg/sessions/--home-zzz-gg-workspace--';

const api = async (page, path, method = 'GET', body) => page.evaluate(async ([p, m, b]) => {
  const r = await fetch(new URL(`goal-graph/api${p}`, document.baseURI), {
    method: m, headers: b === undefined ? undefined : { 'content-type': 'application/json' },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, method, body]);

/** Byte-level snapshot of every session log, to prove nothing touched them. */
function sessionSnapshot() {
  const out = {};
  for (const dir of readdirSync(SESSIONS)) {
    const file = `${SESSIONS}/${dir}/session.v4.jsonl.zstd`;
    try { out[dir] = [statSync(file).size, statSync(file).mtimeMs]; } catch { /* no log */ }
  }
  return out;
}

const { browser, page, failures } = await open();
try {
  await goto(page);
  await openPanel(page);

  // A fresh page reads the picker asynchronously; a zero/partial list would pick a
  // session the dialog never offers. Wait for at least a few sessions.
  let listed = await api(page, '/sessions');
  for (let attempt = 0; attempt < 20 && ((listed.body?.data?.sessions ?? []).length < 3); attempt++) {
    await page.waitForTimeout(500);
    listed = await api(page, '/sessions');
  }
  // The picker answers `{ sessions, workspaces }`: rows for the dialog, the
  // workspace records for its filter.
  const sessions = listed.body?.data?.sessions ?? [];
  check('picker answers with sessions and workspaces', Array.isArray(sessions) && Array.isArray(listed.body?.data?.workspaces),
    JSON.stringify(listed.body?.data?.workspaces ?? listed.body).slice(0, 120));
  const target = sessions.find((session) => session.title) ?? sessions[0];
  if (!target) {
    log('SKIP executor mount: the Host reports no sessions in this workspace');
    log('HINT create one: open a session in gg-workspace, send one message, then rerun');
  }

  const g = (await api(page, '/graphs', 'POST', { name: `执行者 ${new Date().toISOString().slice(11, 19)}` })).body.data.id;
  const t1 = (await api(page, '/tasks', 'POST', { graphId: g, title: '联调' })).body.data;
  const t2 = (await api(page, '/tasks', 'POST', { graphId: g, title: '写文档' })).body.data;
  const sessionId = target?.sessionId ?? 'verification-session';
  const before = sessionSnapshot();

  // Mount through the UI when the host offers the session; otherwise exercise
  // the same rules over the API with a synthetic id.
  // Switching to the new graph from the UI (it is the most recently active tab).
  const graphName = (await api(page, '/graphs')).body.data.find((item) => item.id === g).name;
  await reloadGraphs(page);
  await pickGraph(page, graphName);
  await pickView(page, '结构树');
  await page.waitForTimeout(900);
  await page.locator('.gg-row', { hasText: '联调' }).first().click();
  await page.waitForTimeout(500);
  if (target) {
    await page.getByRole('button', { name: '＋ 挂一个会话' }).click();
    // The picker needs its session read; on a slow first load that lands after 500ms.
    await page.getByRole('dialog', { name: '挂一个会话' }).waitFor({ timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const dialog = page.getByRole('dialog', { name: '挂一个会话' });
    check('attach dialog opens', (await dialog.count()) === 1, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[data-testid="gg-attach-session"] option')].length)));
    // 挂一个会话 has two comboboxes (工作区 first, 会话 second): pick by test id.
    const select = dialog.getByTestId('gg-attach-session');
    // The session list fills when the picker's session read lands: wait for the row.
    await select.locator(`option[value="${sessionId}"]`).first().waitFor({ timeout: 15000 }).catch(() => {});
    // The <select> is controlled: if the option is not in the list, say so instead
    // of spending 30 s inside Playwright's retry loop.
    const visible = await select.evaluate((node, value) => [...node.options].some((option) => option.value === value), sessionId);
    log(`attach picker: ${await select.evaluate((node) => node.options.length)} sessions, target visible=${visible}`);
    log('DIAG', JSON.stringify(await page.evaluate(() => {
      const d = document.querySelector('[role=dialog][aria-label="挂一个会话"]');
      const s = d?.querySelector('[data-testid="gg-attach-session"]');
      return { inner: s ? s.options.length : 'no-select', close: d?.innerText.slice(0, 120).replace(/\n/g, '|') };
    })));
    await page.screenshot({ path: `${SHOTS}/zz-diag-step6.png` });
    if (visible) await select.selectOption(sessionId);
    await dialog.getByRole('textbox').fill('跑联调');
    await dialog.getByRole('button', { name: '挂上' }).click();
    await page.waitForTimeout(1500);
  } else {
    await api(page, '/executors', 'POST', { taskId: t1.id, sessionId, label: '跑联调' });
    await page.getByRole('button', { name: '刷新' }).click();
    await page.waitForTimeout(1200);
  }
  const panel = await page.locator('.gg-side').innerText();
  check('panel lists the mount', panel.includes('跑联调'), panel.replace(/\n/g, ' | ').slice(0, 140));
  await page.screenshot({ path: `${SHOTS}/60-executor.png` });

  const e2 = await api(page, '/executors', 'POST', { taskId: t2.id, sessionId, label: '顺手记文档' });
  check('same session on a second task', e2.status === 200);
  const dup = await api(page, '/executors', 'POST', { taskId: t1.id, sessionId });
  check('duplicate mount refused', dup.status === 400 && dup.body.error === 'duplicate');

  const board = (await api(page, `/graphs/${g}/board`)).body.data;
  check('board carries both mounts', board.executors.length === 2, JSON.stringify(board.executors.map((e) => e.label)));
  check('labels are ours', board.executors.every((e) => e.label !== target?.title));
  const attaches = (await api(page, `/tasks/${t1.id}`)).body.data.events.filter((ev) => ev.kind === 'attach');
  check('attach event written', attaches.length === 1, JSON.stringify(attaches[0]?.text));
  check('touch day counted', (await api(page, `/tasks/${t1.id}`)).body.data.task.touchDays === 1);

  const e1 = board.executors.find((e) => e.taskId === t1.id);
  const st = await api(page, `/executors/${e1.id}`, 'PATCH', { state: 'running' });
  check('state per mount', st.body.data.state === 'running');
  const after = (await api(page, `/graphs/${g}/board`)).body.data;
  check('other mount unchanged', after.executors.find((e) => e.taskId === t2.id).state === 'idle');

  if (target) {
    await page.getByRole('button', { name: '打开', exact: true }).first().click();
    await page.waitForTimeout(2500);
    const opened = await page.evaluate(() => ({
      url: location.href,
      panel: document.querySelector('[data-slot="main"]')?.getAttribute('data-plugin') ?? null,
      hasComposer: Boolean(document.querySelector('[data-slot="conversation.composer"]')),
    }));
    check('jump leaves the plugin page for the session', !opened.url.includes('goal-graph')
      && (opened.hasComposer || !String(opened.panel).includes('goal-graph')), JSON.stringify(opened));
    await page.screenshot({ path: `${SHOTS}/61-jump.png` });
    await openPanel(page);
    await pickGraph(page, graphName);
    await pickView(page, '结构树');
    await page.waitForTimeout(900);
    await page.locator('.gg-row', { hasText: '联调' }).first().click();
    await page.waitForTimeout(500);
  }
  await page.locator('.gg-side').getByRole('button', { name: '摘下' }).first().click();
  await page.waitForTimeout(1400);
  const left = (await api(page, `/graphs/${g}/board`)).body.data;
  check('detach removes only that mount', left.executors.length === 1 && left.executors[0].taskId === t2.id);

  const later = sessionSnapshot();
  check('no session log bytes changed', JSON.stringify(before) === JSON.stringify(later));
  const real = failures.filter((f) => !/favicon|400 \(Bad Request\)/.test(f));
  check('no page errors', real.length === 0, JSON.stringify(real.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
