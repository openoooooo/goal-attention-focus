// Shared Playwright launcher for the goalgraph verification profile.
// Logs into the verification DSH (token from its boot log) and returns { browser, ctx, page }.
import pw from '/home/zzz/dsh_plugin/.tools/node_modules/playwright/index.js';
import { readFileSync } from 'node:fs';

export const PORT = Number(process.env.GG_PORT || 8040);
export const BASE = `http://127.0.0.1:${PORT}`;
export const SHOTS = '/home/zzz/dsh_plugin/goal-attention-focus/.shots';
export const LOG = process.env.GG_LOG || '/tmp/gg-dsh.log';

export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

export async function open({ width = 1600, height = 1000, isMobile = false, hasTouch = false, deviceScaleFactor = 1 } = {}) {
  const browser = await pw.chromium.launch({
    headless: true,
    executablePath: process.env.GG_CHROME || '/home/zzz/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  });
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile, hasTouch, deviceScaleFactor });
  const text = readFileSync(LOG, 'utf8');
  const all = [...text.matchAll(/token=([A-Za-z0-9_-]+)/g)];
  if (all.length) {
    const token = all[all.length - 1][1];
    const res = await fetch(`${BASE}/?token=${token}`, { redirect: 'manual' });
    const pair = (res.headers.get('set-cookie') ?? '').split(';')[0];
    const at = pair.indexOf('=');
    if (at > 0) await ctx.addCookies([{ name: pair.slice(0, at), value: pair.slice(at + 1), domain: '127.0.0.1', path: '/', httpOnly: true }]);
  }
  const page = await ctx.newPage();
  const failures = [];
  const notFound = [];
  page.on('pageerror', (e) => failures.push('PAGEERR ' + String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') failures.push('CONSOLE ' + m.text().slice(0, 300)); });
  page.on('response', (response) => { if (response.status() === 404) notFound.push(response.url()); });
  return { browser, ctx, page, failures, notFound };
}

/**
 * Response 404s a verification page may see: dsh-usage probes a sibling plugin
 * route that is not installed in this profile. Any other 404 — and especially
 * anything under /goal-graph — is a real failure (issue #51).
 */
export const ALLOWED_EXTERNAL_404_PATHS = new Set(['/api/dsh-chatgpt-subscription/hub/overview']);

/**
 * Turn collected page failures and 404 responses into the list that should fail
 * a verification run. A console 404 line carries no URL, so it is tolerated only
 * when the matching response was one of the allowed external paths; PAGEERR and
 * /goal-graph 404s are always reported.
 * @param {string[]} failures - pageerror / console error entries from open().
 * @param {string[]} notFound - 404 response URLs from open().
 * @returns {string[]} problems to show in the `no page errors` check.
 */
export function pageProblems(failures, notFound) {
  const noise = /favicon|400 \(Bad Request\)|remote\.mux|CONNECTION_REFUSED/;
  const pathnameOf = (url) => {
    try { return new URL(url).pathname; } catch { return url; }
  };
  const allFailures = failures ?? [];
  const pageErrors = allFailures.filter((item) => item.startsWith('PAGEERR'));
  const consoleRelevant = allFailures.filter((item) => !item.startsWith('PAGEERR') && !noise.test(item));
  const console404 = consoleRelevant.filter((item) => /^CONSOLE Failed to load resource: the server responded with a status of 404/.test(item));
  const otherConsole = consoleRelevant.filter((item) => !/^CONSOLE Failed to load resource: the server responded with a status of 404/.test(item));
  const bad404 = (notFound ?? []).filter((url) => {
    const pathname = pathnameOf(url);
    return pathname.startsWith('/goal-graph') || !ALLOWED_EXTERNAL_404_PATHS.has(pathname);
  });
  const allowed404Seen = (notFound ?? []).some((url) => ALLOWED_EXTERNAL_404_PATHS.has(pathnameOf(url)));
  return [
    ...pageErrors,
    ...bad404.map((url) => `404 ${url}`),
    ...otherConsole,
    ...(console404.length && !allowed404Seen ? console404 : []),
  ];
}

/** Open the shell and dismiss the first-run dialogs (Get started / workspace hint). */
export async function goto(page) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3500);
  for (const name of ['Close', 'Close dialog', 'Continue']) {
    const b = page.getByRole('button', { name, exact: true });
    for (let i = await b.count(); i > 0; i--) { await b.nth(0).click({ timeout: 2000 }).catch(() => {}); await page.waitForTimeout(300); }
  }
  // Dismiss any first-run overlay (Get started / workspace hint): its own close
  // button in the corner, else Escape.
  for (let i = 0; i < 4; i++) {
    const mask = await page.locator('[aria-hidden="true"][class*="mask"]').count();
    const getStarted = await page.getByText('Get started', { exact: true }).count();
    if (mask === 0 && getStarted === 0) break;
    const closer = page.locator('button[aria-label="Close"], button[aria-label="关闭"]').last();
    if (await closer.count()) await closer.click({ timeout: 2000 }).catch(() => {});
    else await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(400);
  }
}

/** Click the 主线 sidebar entry and wait for the page. */
export async function openPanel(page) {
  if (await page.locator('.gg-page').count()) return;
  await page.getByRole('button', { name: '主线', exact: true }).first().click();
  await page.locator('.gg-page').waitFor({ timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(800);
}

/** Reload the page, go straight to the plugin panel again, and wait for its tree. */
export async function reopen(page) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await dismissMask(page);
  // The shell restores the last panel, but the click is what the user does.
  await openPanel(page);
  await page.waitForTimeout(1500);
  // The page always opens on 今日; callers that need the tree switch views.
}

/**
 * Switch the page to one of 今日 / 结构树 / 依赖 / 收集箱.
 *
 * The panel mounts after the shell restores it, so the tab may not exist yet when
 * a caller arrives right after a reload: wait for it instead of silently skipping
 * the click (a skipped click left every later step on the wrong view). The tab's
 * name is its label; a count badge may follow it, so the match is by prefix.
 */
export async function openView(page, name) {
  const tab = page.getByRole('tab', { name: new RegExp(`^${name}(\\s|$|\\d)`) });
  await tab.first().waitFor({ timeout: 15000 }).catch(() => {});
  if (await tab.count()) await tab.first().click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(800);
  const selected = await page.evaluate(() => document.querySelector('.gg-tab[aria-selected="true"]')?.textContent ?? '');
  if (!selected.startsWith(name)) log(`openView(${name}): still on ${selected || 'nothing'}`);
  return selected;
}

/**
 * Make the page pick up graphs created over the API: reload, return to the panel.
 * (The panel lists graphs once on mount; "刷新" only refreshes the current graph.)
 * @param {import('playwright').Page} page - the page.
 */
export async function reloadGraphs(page) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  await dismissMask(page);
  await openPanel(page);
  await page.waitForTimeout(1000);
}

/**
 * Close any overlay that covers the shell: DSH masks plus the plugin's own modal.
 * @param {import('playwright').Page} page - the page.
 */
export async function dismissMask(page) {
  for (let i = 0; i < 6; i++) {
    const mask = await page.locator('[aria-hidden="true"][class*="mask"]').count();
    if (mask === 0) return;
    const closers = page.locator('button[aria-label="Close"], button[aria-label="关闭"]');
    let clicked = false;
    for (let index = (await closers.count()) - 1; index >= 0; index--) {
      const before = await page.locator('[aria-hidden="true"][class*="mask"]').count();
      await closers.nth(index).click({ timeout: 1500 }).catch(() => {});
      await page.waitForTimeout(350);
      if ((await page.locator('[aria-hidden="true"][class*="mask"]').count()) < before) { clicked = true; break; }
    }
    if (!clicked) {
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(350);
    }
  }
}
