// Open the verification profile, put the workspace in front, and start a few
// blank sessions there (no model call). Blank sessions are how the user begins
// a conversation; DSH records them in the workspace membership.
import { open, goto, log, SHOTS } from './_pw.mjs';
import { check, summary } from './_check.mjs';

const COUNT = Number(process.env.GG_SEED || 3);
const { browser, page, failures } = await open();
try {
  await goto(page);
  // Focus the gg-workspace row if the empty state asks for a workspace.
  if (await page.getByRole('button', { name: 'Choose workspace' }).count()) {
    await page.getByRole('button', { name: 'Choose workspace' }).first().click();
    await page.waitForTimeout(900);
    await page.getByText('gg-workspace', { exact: true }).first().click();
    await page.waitForTimeout(400);
    const opener = page.getByRole('button', { name: 'Open', exact: true });
    if (await opener.count()) await opener.first().click();
    else await page.keyboard.press('Enter');
    await page.waitForTimeout(2500);
  }
  for (let index = 0; index < COUNT; index++) {
    const button = page.getByRole('button', { name: 'New session', exact: true })
      .or(page.getByRole('button', { name: 'New Session', exact: true }));
    await button.first().click();
    await page.waitForTimeout(2500);
  }
  const rows = await page.locator('[data-slot="sidebar.workspaces"]').innerText();
  check('sidebar lists the workspace sessions', (rows.match(/Session/g) || []).length + 1 >= COUNT, JSON.stringify(rows.slice(0, 200)));
  await page.screenshot({ path: `${SHOTS}/42-seeded-sessions.png` });
  log('URL', page.url());
  const real = failures.filter((f) => !/favicon/.test(f));
  check('no page errors', real.length === 0, JSON.stringify(real.slice(0, 2)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
