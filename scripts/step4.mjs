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
  check(l1.status === 200 && l1.body.data.kind === 'depends', 'depends 接口→设计');
  const l2 = await api(page, '/links', 'POST', { fromTaskId: smoke.id, toTaskId: api_.id });
  const l3 = await api(page, '/links', 'POST', { fromTaskId: ship.id, toTaskId: smoke.id });
  check(l2.status === 200 && l3.status === 200, 'chain design→接口→冒烟→上线');

  const detail = async (id) => (await api(page, `/tasks/${id}`)).body.data;
  check((await detail(api_.id)).blocked === true, '接口 is blocked while 设计 todo');
  check((await detail(design.id)).blocked === false, '设计 is not blocked');

  // Cycle: design depends on ship (ship→…→design already exists).
  const cyc = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: ship.id });
  check(cyc.status === 400 && cyc.body.error === 'cycle', 'cycle refused', JSON.stringify(cyc.body));
  const path = cyc.body.cycle ?? [];
  check(path[0] === '上线' && path.includes('设计') && path.length >= 3, 'cycle names the path', JSON.stringify(path));

  // Self-link and cross-graph.
  const self = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: design.id });
  check(self.status === 400 && self.body.error === 'cycle', 'self link refused');
  const g2 = (await api(page, '/graphs', 'POST', { name: '另一张' })).body.data.id;
  const foreign = (await api(page, '/tasks', 'POST', { graphId: g2, title: '外图' })).body.data;
  const cross = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: foreign.id });
  check(cross.status === 400 && cross.body.error === 'cross-graph', 'cross-graph link refused');

  // Duplicate edge is idempotent.
  const dup = await api(page, '/links', 'POST', { fromTaskId: api_.id, toTaskId: design.id });
  check(dup.body.data.id === l1.body.data.id, 'duplicate edge idempotent');

  // Upstream chain order: nearest first.
  const chain = (await detail(ship.id)).upstream.map((t) => t.title);
  check(JSON.stringify(chain) === JSON.stringify(['冒烟', '接口', '设计']), 'upstream nearest first', JSON.stringify(chain));

  // Finish 设计 → 接口 unblocks; 冒烟 still waits on 接口.
  await api(page, `/tasks/${design.id}`, 'PATCH', { status: 'done' });
  check((await detail(design.id)).task.status === 'done', '设计 done');
  check((await detail(api_.id)).blocked === false, '接口 unblocked');
  check((await detail(smoke.id)).blocked === true, '冒烟 still blocked');

  // Terminal is final.
  const back = await api(page, `/tasks/${design.id}`, 'PATCH', { status: 'doing' });
  check(back.status === 400 && back.body.error === 'terminal', 'done cannot revert', JSON.stringify(back.body));

  // Remove an edge.
  const removed = await api(page, `/links/${l3.body.data.id}`, 'DELETE');
  check(removed.body.data.deleted === true, 'edge removed');
  check((await detail(ship.id)).blocked === false, '上线 no longer blocked');

  // relates is undirected and idempotent.
  const r1 = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: foreign.id, kind: 'relates' });
  check(r1.status === 400 && r1.body.error === 'cross-graph', 'relates refused across graphs');
  const r2 = await api(page, '/links', 'POST', { fromTaskId: design.id, toTaskId: smoke.id, kind: 'relates' });
  const r3 = await api(page, '/links', 'POST', { fromTaskId: smoke.id, toTaskId: design.id, kind: 'relates' });
  check(r2.body.data?.id === r3.body.data?.id, 'relates undirected idempotent');

  const links = (await api(page, `/links?graphId=${g}`)).body.data;
  check(links.length === 3, 'graph links listed', JSON.stringify(links.map((l) => l.kind)));

  log('OK');
} catch (error) {
  log('ERR', error?.stack || String(error));
} finally {
  await browser.close();
  summary();
}