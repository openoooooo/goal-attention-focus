// Step 4: depends add/remove, cycle detection with a named path, blocked (🔒) display.
import { open, goto, openPanel, log } from './_pw.mjs';
import { check, summary } from './_check.mjs';

const api = async (page, path, method = 'GET', body) => page.evaluate(async ([p, m, b]) => {
  const r = await fetch(new URL(`goal-graph/api${p}`, document.baseURI), {
    method: m, headers: b === undefined ? undefined : { 'content-type': 'application/json' },
    body: b === undefined ? undefined : JSON.stringify(b),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [path, method, body]);

const { browser, page } = await open();
try {
  await goto(page);
  await openPanel(page);
  const g = (await api(page, '/graphs', 'POST', { name: '依赖图' })).body.data.id;
  const mk = async (title) => (await api(page, '/tasks', 'POST', { graphId: g, title })).body.data;
  const design = await mk('设计');
  const api_ = await mk('接口');
  const smoke = await mk('冒烟');
  const ship = await mk('上线');

  const l1 = await api(page, '/links', 'POST', { fromTaskId: api_.id, toTaskId: design.id });
  check('depends 接口→设计', l1.status === 200 && l1.body.data.kind === 'depends');
  const l2 = await api(page, '/links', 'POST', { fromTaskId: smoke.id, toTaskId: api_.id });
  const l3 = await api(page, '/links', 'POST', { fromTaskId: ship.id, toTaskId: smoke.id });
  check('chain design→接口→冒烟→上线', l2.status === 200 && l3.status === 200);

  const detail = async (id) => (await api(page, `/tasks/${id}`)).body.data;
  check('接口 is blocked while 设计 todo', (await detail(api_.id)).blocked === true);
  check('设计 is not blocked', (await detail(design.id)).blocked === false);

  // Cycle: design depends on ship (ship→…→design already exists).
  const cyc = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: ship.id });
  check('cycle refused', cyc.status === 400 && cyc.body.error === 'cycle', JSON.stringify(cyc.body));
  const path = cyc.body.cycle ?? [];
  check('cycle names the path', path[0] === '上线' && path.includes('设计') && path.length >= 3, JSON.stringify(path));

  // Self-link and cross-graph.
  const self = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: design.id });
  check('self link refused', self.status === 400 && self.body.error === 'cycle');
  const g2 = (await api(page, '/graphs', 'POST', { name: '另一张' })).body.data.id;
  const foreign = (await api(page, '/tasks', 'POST', { graphId: g2, title: '外图' })).body.data;
  const cross = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: foreign.id });
  check('cross-graph link refused', cross.status === 400 && cross.body.error === 'cross-graph');

  // Duplicate edge is idempotent.
  const dup = await api(page, '/links', 'POST', { fromTaskId: api_.id, toTaskId: design.id });
  check('duplicate edge idempotent', dup.body.data.id === l1.body.data.id);

  // Upstream chain order: nearest first.
  const chain = (await detail(ship.id)).upstream.map((t) => t.title);
  check('upstream nearest first', JSON.stringify(chain) === JSON.stringify(['冒烟', '接口', '设计']), JSON.stringify(chain));

  // Finish 设计 → 接口 unblocks; 冒烟 still waits on 接口.
  await api(page, `/tasks/${design.id}`, 'PATCH', { status: 'done' });
  check('设计 done', (await detail(design.id)).task.status === 'done');
  check('接口 unblocked', (await detail(api_.id)).blocked === false);
  check('冒烟 still blocked', (await detail(smoke.id)).blocked === true);

  // Terminal is final.
  const back = await api(page, `/tasks/${design.id}`, 'PATCH', { status: 'doing' });
  check('done cannot revert', back.status === 400 && back.body.error === 'terminal', JSON.stringify(back.body));

  // Remove an edge.
  const removed = await api(page, `/links/${l3.body.data.id}`, 'DELETE');
  check('edge removed', removed.body.data.deleted === true);
  check('上线 no longer blocked', (await detail(ship.id)).blocked === false);

  // relates is undirected and idempotent.
  const r1 = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: foreign.id, kind: 'relates' });
  check('relates refused across graphs', r1.status === 400 && r1.body.error === 'cross-graph');
  const r2 = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: smoke.id, kind: 'relates' });
  const r3 = await api(page, '/links', 'POST', { fromTaskId: smoke.id, toTaskId: design.id, kind: 'relates' });
  check('relates undirected idempotent', r2.body.data?.id === r3.body.data?.id);

  const links = (await api(page, `/links?graphId=${g}`)).body.data;
  check('graph links listed', links.length === 3, JSON.stringify(links.map((l) => l.kind)));

  log('OK');
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}