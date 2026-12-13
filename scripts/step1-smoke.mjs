// Step 1: the bundle loads in the verification profile — sidebar entry, page, API.
import { open, goto, openPanel, log, SHOTS } from './_pw.mjs';
import { check, summary } from './_check.mjs';

const { browser, page, failures } = await open();
try {
  await goto(page);
  check('sidebar entry「主线」rendered', (await page.getByRole('button', { name: '主线', exact: true }).count()) === 1);
  await openPanel(page);
  check('page mounted', (await page.locator('.gg-page').count()) === 1);
  const health = await page.evaluate(async () => {
    const r = await fetch(new URL('goal-graph/api/health', document.baseURI));
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  check('three domains open', health.body?.data?.domains?.length === 3, JSON.stringify(health.body?.data?.domains?.map((d) => d.name)));
  await page.screenshot({ path: `${SHOTS}/01-page.png` });
  const real = failures.filter((f) => !/favicon/.test(f));
  check('no page errors', real.length === 0, JSON.stringify(real.slice(0, 2)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
