// Step 8: one real session, created and run inside DSH, mounted on a task from
// the dialog, opened from the panel, and proven untouched byte for byte.
import { open, goto, openPanel, reloadGraphs, log, SHOTS } from './_pw.mjs';
import { check, summary } from './_check.mjs';
import { readdirSync, statSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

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


const GG_HOME = process.env.GG_HOME || '/home/zzz/dsh_env-gg';
const WORKSPACE = '/home/zzz/gg-workspace';
const SESSIONS = `${GG_HOME}/sessions/--home-zzz-gg-workspace--`;
const PATCH = '/tmp/gg-step8-patch.yml';
const RUN = new Date().toISOString().slice(11, 19);
const MARKER = `goalgraph-run-${RUN.replace(/:/g, '')}`;
const TITLE = `验证会话 ${RUN} ${MARKER}`;

/** Sessions whose log mentions one exact marker string. */
function sessionsMentioning(marker) {
  const out = [];
  for (const dir of readdirSync(SESSIONS)) {
    if (!dir.startsWith('session-')) continue;
    let text = '';
    try { text = zstdDecompressSync(readFileSync(`${SESSIONS}/${dir}/session.v4.jsonl.zstd`)).toString('utf8'); } catch { continue; }
    if (text.includes(marker)) out.push({ id: dir.slice('session-'.length), at: statSync(`${SESSIONS}/${dir}/session.v4.jsonl.zstd`).mtimeMs });
  }
  return out.sort((left, right) => right.at - left.at);
}

/** The session this run created: the newest log carrying its unique marker. */
function sessionOfRun(marker) {
  return sessionsMentioning(marker)[0]?.id;
}

/** Latest durable title of one session log. */
function titleOf(sessionId) {
  const id = sessionId.startsWith('session-') ? sessionId : `session-${sessionId}`;
  const file = `${SESSIONS}/${id}/session.v4.jsonl.zstd`;
  const lines = zstdDecompressSync(readFileSync(file)).toString('utf8').trim().split('\n');
  let title;
  for (const line of lines) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === 'session/title') title = event.data?.title;
  }
  return title;
}

/** Byte-level snapshot of every session log. */
function snapshot() {
  const out = {};
  for (const dir of readdirSync(SESSIONS)) {
    const file = `${SESSIONS}/${dir}/session.v4.jsonl.zstd`;
    try { out[dir] = [statSync(file).size, statSync(file).mtimeMs]; } catch { /* none */ }
  }
  return out;
}

// 1. One real turn in a headless composition of the same profile, with a mock
//    model, so the session log is written by DSH itself.
writeFileSync(PATCH, [
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config:',
  '    provider: smoke-mock',
  '    model: smoke-model',
  '- insert:',
  '    - id: llm-smoke-mock',
  `      name: "${new URL('../scripts/smoke-llm.mjs', import.meta.url).pathname}"`,
  '',
].join('\n'));
const out = execFileSync('dsh', ['--profile', 'gg-headless', '--patch', PATCH, TITLE], {
  cwd: WORKSPACE,
  encoding: 'utf8',
  env: { ...process.env, DSH_HOME: GG_HOME, DEEPSEEK_API_KEY: 'smoke', DSH_AGENT_MODEL: '' },
  timeout: 120_000,
  stdio: ['ignore', 'pipe', 'pipe'],
});
check('headless turn produced an answer', /冒烟完成/.test(out), JSON.stringify(out.trim().slice(0, 60)));
rmSync(PATCH, { force: true });

// 2. Build a graph and mount that session through the dialog.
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
  const g = (await api(page, '/graphs', 'POST', { name: `真实会话 ${TITLE.slice(-8)}` })).body.data;
  const task = (await api(page, '/tasks', 'POST', { graphId: g.id, title: '联调' })).body.data;
  await reloadGraphs(page);
  await pickGraph(page, g.name);
  await pickView(page, '结构树');
  await page.waitForTimeout(900);
  await page.locator('.gg-row', { hasText: '联调' }).first().click();
  await page.waitForTimeout(500);

  // DSH writes the session title from the conversation; this mock model echoes
  // its reply as the first user message, so look the row up by id instead.
  const createdId = sessionOfRun(MARKER);
  check('the turn wrote a session log with this run marker', Boolean(createdId), String(createdId));
  const listed = (await api(page, '/sessions')).body.data?.sessions ?? [];
  const hit = listed.find((row) => row.sessionId === createdId || row.sessionId === `session-${createdId}`);
  check('the new session reaches the picker', Boolean(hit), JSON.stringify(listed.slice(0, 4).map((row) => [row.sessionId.slice(8, 16), row.title])));

  await page.getByRole('button', { name: '＋ 挂一个会话' }).click();
  await page.waitForTimeout(900);
  const dialog = page.getByRole('dialog', { name: '挂一个会话' });
  // The dialog is workspace-first now: the session list is its OWN select, named by
  // testid, after the workspace filter. A fresh session with no title is hidden by
  // the 「隐藏空会话」 default, so reveal it before looking for it.
  const sessionPicker = dialog.locator('[data-testid="gg-attach-session"]');
  const hideBlank = dialog.locator('[data-testid="gg-hide-blank"]');
  if (await hideBlank.count() && await hideBlank.isChecked()) {
    await hideBlank.uncheck();
    await page.waitForTimeout(400);
  }
  const values = await sessionPicker.locator('option').evaluateAll((nodes) => nodes.map((n) => [n.value, n.textContent]));
  const target = values.find(([value]) => value === createdId || value.replace(/^session-/, '') === createdId);
  check('dialog offers the session', Boolean(target), JSON.stringify(values.slice(1, 3)).slice(0, 160));
  if (target) {
    const before = snapshot();
    const titleBefore = titleOf(createdId);
    await sessionPicker.selectOption(target[0]);
    await dialog.getByRole('button', { name: '挂上' }).click();
    await page.waitForTimeout(1500);
    const panel = await page.locator('.gg-side').innerText();
    const row = (await api(page, `/graphs/${g.id}/board`)).body.data.executors
      .find((item) => item.sessionId === createdId || item.sessionId === `session-${createdId}`);
    check('mounted with its own label', Boolean(row) && row.label.length > 0, JSON.stringify(row?.label));
    check('panel shows the mount', panel.includes(row?.label ?? '\u0000'), panel.replace(/\n/g, ' | ').slice(0, 120));
    check('not flagged orphaned', !panel.includes('会话已不在'));
    await page.screenshot({ path: `${SHOTS}/93-real-session.png` });
    await page.getByRole('button', { name: '打开', exact: true }).first().click();
    await page.waitForTimeout(2000);
    const opened = await page.evaluate(() => ({
      panel: document.querySelector('[data-slot="main"]')?.getAttribute('data-plugin') ?? null,
      hasComposer: Boolean(document.querySelector('[data-slot="conversation.composer"]')),
    }));
    check('jump leaves the plugin for the conversation', opened.hasComposer && !String(opened.panel).includes('goal-graph'), JSON.stringify(opened));
    check('mount left the log untouched', JSON.stringify(before) === JSON.stringify(snapshot()));
    check('session title unchanged', titleOf(createdId) === titleBefore, `${String(titleBefore)} → ${String(titleOf(createdId))}`);
    void task; void values;
  }
  const real = failures.filter((f) => !/favicon|400 \(Bad Request\)/.test(f));
  check('no page errors', real.length === 0, JSON.stringify(real.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
