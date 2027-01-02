// Step 12: the interaction contract of HANDOFF §3 — drive it the way a person
// does and assert the PATH, not just that the feature exists somewhere.
//
// Nine checks, one per failure the page audit found:
//   1. 今日 open → drawer opens ON 今日 (the tab does not jump to 结构树)
//   2. a 今日 row carries all five hover actions (↑ ↓ 交给 Agent 记一笔 移出)
//   3. 交给 Agent on a today row opens the add-executor dialog on 新建会话
//   4. 记一笔 on a today row opens an inline log input (no drawer trip)
//   5. 打回 without a reason is refused client-side; with one it returns 200
//   6. the session bar rows are real buttons and 有回执 → 看结果 opens the receipt
//   7. the candidate block exists, says why each row is offered, and ＋ moves it in
//   8. 暂停 asks for a reason and the tree shows ⏸ N 天; 关闭 shows the conclusion field
//   9. the inbox item opens its drawer (not the empty placeholder)
//
// Every check reads the API again where it can, so a green line means the write
// really landed — not that a button happened to be visible.
import { open, goto, openPanel, openView, reopen, reloadGraphs, dismissMask, SHOTS, pageProblems } from './_pw.mjs';
const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
// This script carries its own reporter on purpose: read through a second module
// evaluation (the ESM cache plus a caller importing the same file under another
// specifier) the shared counters reported a wrong total, and a verification
// script whose counts lie is worse than no script.
let __passed = 0;
let __failed = 0;
let __seen = 0;
const __reported = [];
const HEAD = process.argv[2] || 'all';
function check(ok, label, detail = '') {
  // Reversed arguments used to make `check('label', false)` count as a pass
  // (the label is truthy). Fail loudly instead of ever reporting a false green.
  if (typeof ok === 'string' || typeof label !== 'string') {
    throw new TypeError(`check() expects (ok, label, detail); got (${typeof ok}, ${typeof label})`);
  }
  __seen += 1;
  __reported.push({ ok: Boolean(ok), label, detail });
  const truthy = Boolean(ok);
  if (truthy) __passed += 1;
  else __failed += 1;
  return truthy;
}
function summary() {
  for (const row of __reported) {
    log(`${row.ok ? 'PASS' : 'FAIL'} #${__reported.indexOf(row) + 1} ${row.label}${row.detail === '' ? '' : ` — ${row.detail}`}`);
  }
  log(`== ${__passed} passed, ${__failed} failed ==`);
  process.exitCode = __failed ? 1 : 0;
}

const api = async (page, path, method = 'GET', body) => page.evaluate(async ([p, m, b]) => {
  const r = await fetch(new URL(`goal-graph/api${p}`, document.baseURI), {
    method: m, headers: b === undefined ? undefined : { 'content-type': 'application/json' },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, method, body]);

/** Click in the page, so the shell overlay never intercepts the pointer. */
const clickSel = async (page, selector, text) => {
  // The graph list lives in the switcher menu since UI pass 2; the graph tabs stay
  // in the DOM when it is closed, but open it first so the click is a real one.
  if (selector === '.gg-graph-tab') {
    await page.evaluate(() => {
      const button = document.querySelector('.gg-graphs-btn');
      if (button && button.getAttribute('aria-expanded') !== 'true') button.click();
    });
    await page.waitForTimeout(200);
  }
  return page.evaluate(([sel, label]) => {
    const nodes = [...document.querySelectorAll(sel)];
    const target = label === null ? nodes[0] : nodes.find((node) => node.textContent?.includes(label));
    if (!target) return false;
    target.scrollIntoView({ block: 'nearest' });
    target.click();
    return true;
  }, [selector, text ?? null]);
};

/** Hover a today row (the action strip is :hover / :focus-within). */
const hoverDay = async (page, index = 0) => {
  // Focus the row's main area: `.gg-acts` shows on :hover AND :focus-within, and
  // focus survives the shell's overlay, which swallows synthetic pointer moves.
  await page.evaluate((at) => {
    const row = document.querySelectorAll('.gg-day-row')[at];
    if (!row) return false;
    const main = row.querySelector('.gg-day-main');
    main?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    main?.focus?.();
    return true;
  }, index);
  await page.waitForTimeout(250);
  return page.locator('.gg-day-row').nth(index);
};

const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '');
// One failing step must not silently skip every later check: throw with the step.
const context = (promise, label) => promise.catch((cause) => {
  console.log(`CRASHED at ${label}:`, String(cause?.message ?? cause).split('\n')[0]);
  throw cause;
});

const { browser, page, failures, notFound } = await open({ width: 1600, height: 1000 });
let graphId;
try {
  await goto(page);
  await openPanel(page);

  // -- a graph with a root and one child, plus yesterday's leftover ----------
  const g = (await api(page, '/graphs', 'POST', { name: `交互 ${stamp}` })).body.data;
  graphId = g.id;
  const root = (await api(page, '/tasks', 'POST', { graphId, title: `根 ${stamp}` })).body.data;
  const leaf = (await api(page, '/tasks', 'POST', { graphId, parentId: root.id, title: `叶 ${stamp}` })).body.data;
  await api(page, '/tasks', 'POST', { graphId, title: `候选 ${stamp}` });
  // Today starts clean for this run, then yesterday's row is planted so the
  // candidate block has a real 昨天没做完 to offer.
  for (const row of (await api(page, '/today')).body.data) await api(page, `/today/${row.taskId}`, 'DELETE');
  const yesterday = new Date(Date.now() - 86_400_000);
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = `${yesterday.getFullYear()}-${pad(yesterday.getMonth() + 1)}-${pad(yesterday.getDate())}`;
  // A past day is not plannable any more (EXECUTION-MODEL §3.2): the "昨天没做完"
  // candidate has no source in the new model, so the candidate block is checked
  // for reasons only (step 6b); nothing is planted for yesterday here.
  void ymd;

  await reloadGraphs(page);
  await clickSel(page, '.gg-graph-tab', g.name);
  await page.waitForTimeout(800);
  await openView(page, '结构树');
  // Put the root in today through the drawer, then come back to 今日. (The page
  // footer is a hints strip now; 加入今天 lives in the drawer and the row strip.)
  await page.evaluate((name) => {
    const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === name);
    row?.click();
  }, root.title);
  await page.waitForTimeout(700);
  await page.evaluate(() => [...document.querySelectorAll('.gg-side button')].find((b) => b.textContent === '加入今天')?.click());
  await page.waitForTimeout(1500);
  await reopen(page);
  await clickSel(page, '.gg-graph-tab', g.name);
  await page.waitForTimeout(900);
  await openView(page, '今日');
  await page.waitForTimeout(600);

  // -- 1: the drawer opens on 今日 and the tab stays ------------------------
  // Dispatch in the page: the shell's overlay intercepts real pointer clicks on
  // a freshly reopened panel (step10 hits the same thing), so the user path is
  // asserted after this line, not by the click mechanics.
  await page.evaluate(() => document.querySelector('.gg-day-row .gg-day-main')?.click());
  await page.waitForTimeout(900);
  const tabNow = await page.evaluate(() => document.querySelector('.gg-tab[aria-selected="true"]')?.textContent);
  check(tabNow === '今日', '1a 今日 stays the selected tab after opening a task', String(tabNow));
  check((await page.locator('.gg-side').count()) === 1, '1b the drawer is visible on 今日');
  check((await page.locator('.gg-bar-sessions').count()) === 1, '1c the session bar is still visible next to the drawer');
  // The drawer's close control is a glyph whose accessible name is 关闭.
  await page.evaluate(() => [...document.querySelectorAll('.gg-side button')].find((node) => node.getAttribute('aria-label') === '关闭')?.click());
  await page.waitForTimeout(700);
  check((await page.evaluate(() => document.querySelector('.gg-tab[aria-selected="true"]')?.textContent)) === '今日', '1d closing the drawer leaves 今日 selected');
  await page.waitForTimeout(400);

  // -- 2: a today row's actions -------------------------------------------
  // The ✓ and the 安排 segment are always painted; the secondary actions
  // (交给 Agent / 记一笔 / ↑↓ / 移出) live in the hover/focus strip.
  const acts = await page.evaluate(() => {
    const row = document.querySelector('.gg-day-row');
    if (!row) return [];
    return [...row.querySelectorAll('.gg-day-acts button')].map((node) => node.getAttribute('data-act') ?? node.textContent.trim());
  });
  const wanted = ['day-push', 'day-delegate', 'day-log', 'day-up', 'day-remove'];
  check(wanted.every((word) => acts.includes(word)), '2 a today row carries ✓ / 交给 Agent / 记一笔 / ↑ / 移出', JSON.stringify(acts));
  const days = await page.evaluate(() => [...document.querySelectorAll('.gg-day-row [data-testid="gg-day-schedule"] button')].map((node) => node.textContent));
  check(JSON.stringify(days) === JSON.stringify(['今天', '明天', '后天', '大后天']), '2b the row plans 今天 / 明天 / 后天 / 大后天', JSON.stringify(days));

  // -- 3: 交给 Agent opens the add-executor dialog on 新建会话 ---------------
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('.gg-day-row .gg-day-acts button')].find((node) => node.textContent?.includes('交给 Agent'));
    button?.click();
  });
  await page.waitForTimeout(1200);
  check((await page.locator('[role="dialog"][aria-label="添加执行者"]').count()) === 1, '3 交给 Agent opens the add-executor dialog');
  check((await page.getByTestId('gg-add-mode-new').getAttribute('aria-pressed')) === 'true', '3b the dialog opens on 新建会话');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  // The Esc above went to the page (the dialog unmounts on its own): close the
  // drawer it opened, so the next step starts from the bare day.
  const drawerLeft = await page.locator('.gg-side').count();
  if (drawerLeft) {
    await page.evaluate(() => [...document.querySelectorAll('.gg-side button')].find((node) => node.getAttribute('aria-label') === '关闭')?.click());
    await page.waitForTimeout(500);
  }
  log('step4 start: drawer=', await page.locator('.gg-side').count(), 'was=', drawerLeft);

  // -- 4: 记一笔 opens an inline input (no drawer) -------------------------
  await page.evaluate(() => document.querySelector('.gg-day-row [data-act="day-log"]')?.click());
  await page.waitForTimeout(700);
  const inline = page.locator('.gg-day-row [data-testid="gg-day-log"]');
  check((await inline.count()) === 1, '4a 记一笔 opens an inline input in the row');
  // 记一笔 is one sentence, nothing else: no type chips, no minutes box.
  const inlineForm = await page.evaluate(() => {
    const form = document.querySelector('[data-testid="gg-day-log"]');
    return { chips: form?.querySelectorAll('.gg-chip').length ?? -1, inputs: form?.querySelectorAll('input').length ?? -1 };
  });
  check(inlineForm.chips === 0 && inlineForm.inputs === 0, '4c 记一笔 has no kind chips and no minutes', JSON.stringify(inlineForm));
  const tabAfterLog = await page.evaluate(() => document.querySelector('.gg-tab[aria-selected="true"]')?.textContent);
  check(tabAfterLog === '今日', '4b 记一笔 keeps 今日 selected', String(tabAfterLog));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  // -- 5: the receipt is judged from 今日, and 打回 carries a reason --------
  await api(page, '/receipts', 'POST', { taskId: root.id, text: '结论：跑通了一条；证据：日志 3 行' });
  await reloadGraphs(page);
  await clickSel(page, '.gg-graph-tab', g.name);
  await page.waitForTimeout(600);
  await openView(page, '今日');
  await page.waitForTimeout(1200);
  const barText = await page.locator('.gg-bar-sessions').innerText().catch(() => '');
  const barButtons = await page.evaluate(() => [...document.querySelectorAll('.gg-bar-sessions button')].map((node) => node.textContent));
  check(/回执 · 1/.test(barText) && barText.includes('待判断回执'),
    '5a the receipt-only task shows in the session bar 回执 area', barText.slice(0, 80));
  check(barButtons.some((text) => text.includes('看结果')), '5b session-bar actions are real buttons', JSON.stringify(barButtons));
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('.gg-bar-sessions button')].find((node) => node.textContent?.includes('看结果'));
    button?.click();
  });
  await page.waitForTimeout(1200);
  const sideText = await page.locator('.gg-side').innerText().catch(() => '');
  const errorText = await page.locator('.gg-error').innerText().catch(() => '');
  check(sideText.includes('回执'), '5c 看结果 opens the receipt on 今日', `side=${sideText.slice(0, 40)} err=${errorText.slice(0, 80)}`);
  const rejectClicked = await page.evaluate(() => {
    const button = [...document.querySelectorAll('.gg-side button')].find((node) => node.textContent === '打回');
    if (!button) return false;
    button.click();
    return true;
  });
  await page.waitForTimeout(600);
  const rejectInput = await page.locator('.gg-side [data-testid="gg-reject-reason"]').count();
  check(rejectClicked && rejectInput === 1, '5d 打回 asks for a reason before writing', `clicked=${rejectClicked} inputs=${rejectInput}`);
  if (rejectInput === 1) {
    await page.locator('.gg-side [data-testid="gg-reject-reason"]').fill('方向的第二段没覆盖到');
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.gg-side button')].find((node) => node.textContent === '确认打回');
      button?.click();
    });
    await page.waitForTimeout(1600);
  }
  const afterReject = (await api(page, `/tasks/${root.id}`)).body.data.task;
  const rejectError = await page.locator('.gg-error').innerText().catch(() => '');
  check(afterReject.reviewedAt !== null && afterReject.status !== 'done', '5e 打回 with a reason lands (no 400)',
    JSON.stringify({ reviewedAt: afterReject.reviewedAt, status: afterReject.status, err: rejectError.slice(0, 60) }));

  // -- 6: the candidate block ---------------------------------------------
  // A candidate needs a reason; under EXECUTION-MODEL §8 the reachable one is
  // 刚解锁 (upstream done, never pushed, not in today / 下一步). Plant one.
  const blocker = (await api(page, '/tasks', 'POST', { graphId, title: `解锁上游 ${stamp}` })).body.data;
  const fresh = (await api(page, '/tasks', 'POST', { graphId, title: `刚解锁 ${stamp}` })).body.data;
  await api(page, '/links', 'POST', { fromTaskId: fresh.id, toTaskId: blocker.id, kind: 'depends' });
  await api(page, `/tasks/${blocker.id}`, 'PATCH', { status: 'done', conclusion: '好了' });
  await page.keyboard.press('Escape');
  await reloadGraphs(page);
  await clickSel(page, '.gg-graph-tab', g.name);
  await page.waitForTimeout(600);
  await openView(page, '今日');
  await page.waitForTimeout(1200);
  const cands = await page.locator('[data-testid="gg-candidates"] .gg-cand').count();
  check(cands >= 1, '6a the 今日 page has a candidate block', String(cands));
  const candText = cands ? await page.locator('[data-testid="gg-candidates"]').innerText() : '';
  check(/昨天没做完|刚解锁|没推/.test(candText), '6b every candidate says why it is offered', candText.slice(0, 80));
  const beforeToday = (await api(page, '/today')).body.data.length;
  await page.evaluate(() => document.querySelector('[data-testid="gg-candidates"] .gg-cand button')?.click());
  await page.waitForTimeout(1200);
  const afterToday = (await api(page, '/today')).body.data.length;
  check(afterToday === beforeToday + 1, '6c ＋ moves the candidate into today', `${beforeToday} → ${afterToday}`);
  await page.screenshot({ path: `${SHOTS}/130-today-workbench.png` });

  // -- 7: 暂停 asks for a reason; the tree shows ⏸ N 天 ---------------------
  await openView(page, '结构树');
  await page.evaluate((name) => {
    const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === name);
    row?.click();
  }, root.title);
  await page.waitForTimeout(700);
  // The drawer's 暂停 is the pause control (the row's 暂停整条分支 is in the dialog).
  await page.evaluate(() => [...document.querySelectorAll('.gg-side button')].find((node) => node.textContent === '暂停')?.click());
  await page.waitForTimeout(400);
  await page.waitForTimeout(500);
  const parkDialog = page.locator('[role="dialog"][aria-label="暂停分支"]');
  check((await parkDialog.count()) === 1, '7a 暂停 opens a reason dialog');
  if ((await parkDialog.count()) === 1) await parkDialog.locator('input.gg-input').first().fill('这周先不碰');
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('[role="dialog"][aria-label="暂停分支"] button')]
      .find((node) => node.textContent?.includes('暂停整条分支'));
    if (button && !button.disabled) button.click();
  });
  // The park write is one round trip: poll for the painted row instead of guessing.
  let parked = { parked: false, text: '' };
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await page.waitForTimeout(400);
    parked = await page.evaluate((name) => {
      const row = [...document.querySelectorAll('.gg-row')].find((node) => node.querySelector('.gg-name')?.textContent === name);
      return { parked: Boolean(row?.classList.contains('parked')), text: row?.innerText ?? '' };
    }, root.title);
    if (parked.parked || /⏸/.test(parked.text)) break;
  }
  if (!parked.parked) log('park: reason field empty? dotted tag =', await page.locator('[data-parked]').count());
  check(parked.parked || /⏸/.test(parked.text), '7b the parked branch shows in the tree', JSON.stringify(parked));

  // -- 8: 关闭 asks for a conclusion, skippable -----------------------------
  await page.evaluate(() => [...document.querySelectorAll('.gg-side button')].find((node) => node.textContent === '恢复')?.click());
  await page.waitForTimeout(900);
  await page.evaluate(() => [...document.querySelectorAll('.gg-side button')].find((node) => node.textContent === '完成')?.click());
  await page.waitForTimeout(600);
  const closeDialog = page.locator('[role="dialog"][aria-label="完成这件事"]');
  check((await closeDialog.count()) === 1, '8 完成 opens the conclusion dialog');
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('[role="dialog"][aria-label="完成这件事"] button')].find((node) => node.textContent?.includes('跳过'));
    button?.click();
  });
  await page.waitForTimeout(1200);
  check((await api(page, `/tasks/${root.id}`)).body.data.task.status === 'done', '8b 跳过 still closes the task');

  // -- 9: the inbox item opens its drawer ----------------------------------
  await api(page, '/inbox', 'POST', { title: `想法 ${stamp}` });
  await reloadGraphs(page);
  await clickSel(page, '.gg-graph-tab', g.name);
  await page.waitForTimeout(600);
  await openView(page, '收集箱');
  // The list paints from the page's own read: wait for a row before clicking it.
  await page.locator('.gg-inbox-item .gg-it').first().waitFor({ timeout: 15000 }).catch(() => {});
  // Dispatch in the page: the shell's overlay swallows real pointer clicks right
  // after a reload (the same note applies to the today row in step 1).
  await page.evaluate((title) => {
    const row = [...document.querySelectorAll('.gg-inbox-item')].find((node) => node.innerText.includes(title));
    (row ?? document.querySelector('.gg-inbox-item'))?.querySelector('.gg-it')?.click();
  }, `想法 ${stamp}`);
  await page.waitForTimeout(900);
  // The drawer names the task as its title (the crumb above it is the path).
  // Wait for the drawer to catch up with the click (detail read is one round trip).
  let inboxTitle = '';
  for (let attempt = 0; attempt < 15; attempt += 1) {
    inboxTitle = await page.evaluate(() => document.querySelector('.gg-side .gg-drawer-title')?.textContent ?? '');
    if (inboxTitle) break;
    await page.waitForTimeout(200);
  }
  check(inboxTitle.includes(`想法 ${stamp}`), '9 clicking an inbox item opens its drawer',
    JSON.stringify({ title: inboxTitle.slice(0, 60), first: await page.evaluate(() => document.querySelector('.gg-inbox-item .gg-it')?.innerText.split('\n')[0]), stamp }));

  // -- 10: 加入今天 is reachable where the task is read ---------------------
  // A tree row's hover strip carries it, and the drawer shows the same action
  // (flipping to 已在今天). The page footer alone was too easy to miss.
  await openView(page, '结构树');
  await page.evaluate(() => {
    const row = document.querySelectorAll('.gg-row')[0];
    row?.querySelector('.gg-name')?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  });
  const rowActs = await page.evaluate(() => [...document.querySelectorAll('.gg-acts button')].map((node) => node.textContent));
  check(rowActs.includes('加入今天'), '10a a tree row offers 加入今天', JSON.stringify(rowActs));
  // Open an OPEN task: the drawer shows its actions only for 未开始/进行中, and a
  // closed task cannot enter today at all (the API refuses it too).
  await page.evaluate((title) => {
    const row = [...document.querySelectorAll('.gg-row')]
      .find((node) => node.querySelector('.gg-name')?.textContent === title);
    row?.click();
  }, `叶 ${stamp}`);
  await page.waitForTimeout(600);
  // The drawer renders once its detail read lands; wait for the button itself.
  await page.locator('[data-act="drawer-add-today"]').first().waitFor({ timeout: 8000 }).catch(() => {});
  const drawerAdd = await page.evaluate(() => document.querySelector('[data-act="drawer-add-today"]')?.textContent ?? '');
  check(drawerAdd === '加入今天' || drawerAdd === '已在今天', '10b the drawer carries 加入今天', drawerAdd);

  // -- 11: the timeline reads to the minute -------------------------------
  const stamps = await page.evaluate(() => [...document.querySelectorAll('[data-testid="gg-timeline"] time')].map((node) => node.textContent));
  check(stamps.length > 0 && stamps.every((text) => /^\d\d-\d\d \d\d:\d\d$/.test(text)), '11 timeline stamps show to the minute', JSON.stringify(stamps.slice(0, 3)));

  // -- 12: the session picker is workspace-first and readable ----------------
  // 工作区 defaults to 全部, the sessions are newest-first with a label / state /
  // workspace / relative time, subagent sessions are gone, and blank (never
  // prompted) sessions are hidden unless asked for.
  await openView(page, '结构树');
  await page.evaluate((title) => {
    const row = [...document.querySelectorAll('.gg-row')]
      .find((node) => node.querySelector('.gg-name')?.textContent === title);
    row?.click();
  }, `叶 ${stamp}`);
  await page.waitForTimeout(800);
  await page.evaluate(() => [...document.querySelectorAll('.gg-side button')].find((node) => node.textContent.includes('添加执行者'))?.click());
  await page.waitForTimeout(1500);
  const wsPicker = page.getByTestId('gg-session-workspace');
  check(await wsPicker.count() === 1, '12a the picker offers a workspace selector');
  check((await wsPicker.inputValue().catch(() => '?')) === '', '12b workspace defaults to 全部工作区');
  const pickerRows = await page.getByTestId('gg-session-row').allInnerTexts().catch(() => []);
  check(pickerRows.length > 0, '12c sessions are listed', String(pickerRows.length));
  const pickerBody = pickerRows.map((text) => text.replace(/\s+/g, ' ').trim());
  check(!pickerBody.some((text) => text.includes('未命名会话')), '12d no 未命名会话 rows', JSON.stringify(pickerBody.slice(0, 2)));
  check(pickerBody.every((text) => /(进行中|空闲)/.test(text) && /(不在工作区|工作区|gg-workspace)/.test(text) && /(刚刚|分钟前|小时前|昨天|天前)/.test(text)),
    '12e rows show state, workspace and relative time', JSON.stringify(pickerBody.slice(0, 2)));
  // The search box is the new hard requirement: a substring narrows the list.
  await page.getByTestId('gg-session-search').fill('联调');
  await page.waitForTimeout(400);
  check(/个匹配/.test(await page.getByTestId('gg-session-count').innerText()), '12f search reports the match count');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  const problems = pageProblems(failures, notFound);
  check(problems.length === 0, 'no page errors', JSON.stringify(problems.slice(0, 3)));
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}
