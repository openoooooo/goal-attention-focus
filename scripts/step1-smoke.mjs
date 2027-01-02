// Step 1: the bundle loads in the verification profile — sidebar entry, page, API.
import { open, goto, openPanel, log, SHOTS } from './_pw.mjs';
import { check, summary } from './_check.mjs';

const { browser, page, failures } = await open();
try {
  await goto(page);
  check((await page.getByRole('button', { name: '主线', exact: true }).count()) === 1, 'sidebar entry「主线」rendered');
  await openPanel(page);
  check((await page.locator('.gg-page').count()) === 1, 'page mounted');
  const health = await page.evaluate(async () => {
    const r = await fetch(new URL('goal-graph/api/health', document.baseURI));
    return { status: r.status, body: await r.json().catch(() => null) };
  });
  check(health.body?.data?.domains?.length === 3, 'three domains open', JSON.stringify(health.body?.data?.domains?.map((d) => d.name)));
  await page.screenshot({ path: `${SHOTS}/01-page.png` });
  const real = failures.filter((f) => !/favicon/.test(f));
  check(real.length === 0, 'no page errors', JSON.stringify(real.slice(0, 2)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
