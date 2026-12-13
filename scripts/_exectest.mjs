// Shared helpers for the execution-model (v3) verification scripts.
//
// Seeds one graph with tasks over the API, plants a few slots directly through
// the API (manual / plan) so the day has history, and gives the scripts the
// small utilities the steps share (day strings, API call, graph switch).
import { log, reloadGraphs } from './_pw.mjs';

/** Local `YYYY-MM-DD` of one instant (the host's day convention). */
export function dayOf(at = Date.now()) {
  const d = new Date(at);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A day `offset` days from today (negative = past). */
export function dayFromToday(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return dayOf(d.getTime());
}

/**
 * One JSON call against the host half from inside the page (same cookies).
 * @param {import('playwright').Page} page - the page.
 * @param {string} path - API path after `/goal-graph/api`.
 * @param {string} [method] - HTTP method.
 * @param {any} [body] - JSON body.
 * @returns {Promise<{status: number, body: any}>} the response.
 */
export async function api(page, path, method = 'GET', body) {
  return page.evaluate(async ([p, m, b]) => {
    const r = await fetch(new URL(`goal-graph/api${p}`, document.baseURI), {
      method: m, headers: b === undefined ? undefined : { 'content-type': 'application/json' },
      body: b === undefined ? undefined : JSON.stringify(b),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [path, method, body]);
}

/**
 * Click a graph in the switcher menu (both steps inside the page, so a re-render
 * cannot close the menu between opening it and the click).
 * @param {import('playwright').Page} page - the page.
 * @param {string} name - the graph's name.
 * @returns {Promise<boolean>} whether the tab was found.
 */
export async function pickGraph(page, name) {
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
  await page.waitForTimeout(500);
  return found;
}

/**
 * Seed one graph: a root with two leaves, an independent task and a blocked
 * pair (上游 → 下游). Returns every task by title.
 * @param {import('playwright').Page} page - the page.
 * @param {string} stamp - unique suffix for this run.
 * @returns {Promise<{graph: any, task: Record<string, any>}>} the seeded records.
 */
export async function seedGraph(page, stamp) {
  const graph = (await api(page, '/graphs', 'POST', { name: `执行 ${stamp}` })).body.data;
  const make = async (title, parentId = null) => (await api(page, '/tasks', 'POST', {
    graphId: graph.id, title, ...(parentId ? { parentId } : {}),
  })).body.data;
  const root = await make(`主线 ${stamp}`);
  const task = {};
  task.root = root;
  task.login = await make('登录链路', root.id);
  task.pay = await make('支付链路', root.id);
  task.report = await make('周报', root.id);
  task.upstream = await make('接口定义', root.id);
  task.downstream = await make('联调', root.id);
  await api(page, '/links', 'POST', { fromTaskId: task.downstream.id, toTaskId: task.upstream.id, kind: 'depends' });
  return { graph, task };
}

/**
 * Clear every slot and queue row (the verification instance is reused between
 * runs, so each script starts it from an empty day).
 * @param {import('playwright').Page} page - the page.
 * @returns {Promise<void>} resolves once both lists are empty.
 */
export async function clearDay(page, { keep } = {}) {
  // Seeded tasks are titled `<name> <stamp>`: with `keep`, only this run's rows go.
  const titleOf = (row) => !keep || Object.values(keep.task).some((task) => task.title === (row.task?.title ?? ''));
  // One pass over every list that can hold a row: today, the next 3 days, 下一步.
  for (const offset of [0, 1, 2, 3]) {
    const day = dayFromToday(offset);
    const list = (await api(page, `/today?date=${day}`)).body.data;
    for (const row of Array.isArray(list) ? list : []) if (titleOf(row)) await api(page, `/today/${row.taskId}?date=${day}`, 'DELETE');
  }
  const next = (await api(page, '/next')).body.data;
  for (const row of Array.isArray(next) ? next : []) if (titleOf(row)) await api(page, `/next/${row.taskId}`, 'DELETE');
}

/**
 * Poll until `read()` satisfies `ok`, then return the last value.
 * @param {() => Promise<any>} read - read the value.
 * @param {(value: any) => boolean} ok - the condition.
 * @param {{tries?: number, gap?: number}} [opts] - polling knobs.
 * @returns {Promise<any>} the last value read.
 */
export async function until(read, ok, { tries = 15, gap = 300 } = {}) {
  let value;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    value = await read();
    if (ok(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, gap));
  }
  log('until: condition never held, last value =', JSON.stringify(value)?.slice(0, 300));
  return value;
}

export { reloadGraphs };
