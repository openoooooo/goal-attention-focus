// Session titles for one `/sessions` read must be folded with bounded work.
//
// Regression: the plugin read titles with one `readTitle` per session in a
// `Promise.all`. On a profile with hundreds of sessions every title folds a
// whole persisted log, so one page refresh could hold the corpus in memory at
// once and OOM the host (measured: 400 sessions, +1.4GB, 55s for one request).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTitleReader, FALLBACK_BATCH } from '../host/session-titles.mjs';

test('the batch reader folds the whole list in one observation', async () => {
  const calls = [];
  const query = {
    async readTitleSnapshots(ids) {
      calls.push(ids);
      return ids.map((id) => ({ status: 'fulfilled', value: { title: { title: `标题 ${id}` } } }));
    },
    readTitle() {
      throw new Error('the per-session path must not run when batching works');
    },
  };
  const readTitles = createTitleReader(query);
  const titles = await readTitles(['a', 'b', 'a']);
  assert.deepEqual(calls, [['a', 'b']], 'one call for the unique list');
  assert.deepEqual([...titles], [['a', '标题 a'], ['b', '标题 b']]);
});

test('rejected and title-less snapshots are just rows without a title', async () => {
  const query = {
    async readTitleSnapshots(ids) {
      return ids.map((id) => (id === 'bad'
        ? { status: 'rejected', reason: new Error('gone') }
        : { status: 'fulfilled', value: { session: { id } } }));
    },
  };
  const titles = await createTitleReader(query)(['bad', 'empty', 'titled']);
  assert.equal(titles.size, 0, 'no empty or failed title enters the map');
});

test('without a batch API, reads stay within the bounded fallback batch', async () => {
  let active = 0;
  let peak = 0;
  const query = {
    async readTitle(sessionId) {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      return sessionId === 'none' ? undefined : { title: `T ${sessionId}` };
    },
  };
  const ids = ['none', ...Array.from({ length: 8 }, (_, index) => `s${index}`)];
  const titles = await createTitleReader(query)(ids);
  assert.equal(titles.size, 8, 'one empty title is allowed to be absent');
  assert.ok(peak <= FALLBACK_BATCH, `expected at most ${FALLBACK_BATCH} concurrent reads, saw ${peak}`);
  assert.ok(peak > 1, 'the fallback still reads small batches in parallel');
});

test('a failed batch observation falls back instead of losing every title', async () => {
  const query = {
    async readTitleSnapshots() {
      throw new Error('projection failed');
    },
    async readTitle(sessionId) {
      return { title: `T ${sessionId}` };
    },
  };
  const titles = await createTitleReader(query)(['a', 'b']);
  assert.deepEqual([...titles], [['a', 'T a'], ['b', 'T b']]);
});

test('a malformed batch answer falls back instead of silently dropping titles', async () => {
  const query = {
    async readTitleSnapshots() {
      return undefined;
    },
    async readTitle(sessionId) {
      return { title: `T ${sessionId}` };
    },
  };
  const titles = await createTitleReader(query)(['a', 'b']);
  assert.deepEqual([...titles], [['a', 'T a'], ['b', 'T b']]);
});

test('no session query means no titles, never a throw', async () => {
  assert.equal((await createTitleReader(undefined)(['a'])).size, 0);
  assert.equal((await createTitleReader({})([])).size, 0);
});

test('the caller signal reaches the batch observation', async () => {
  const controller = new AbortController();
  let seen;
  const query = {
    async readTitleSnapshots(ids, signal) {
      seen = signal;
      return ids.map((id) => ({ status: 'fulfilled', value: { title: { title: `标题 ${id}` } } }));
    },
  };
  const titles = await createTitleReader(query)(['a'], controller.signal);
  assert.equal(seen, controller.signal);
  assert.deepEqual([...titles], [['a', '标题 a']]);
});

test('an aborted batch read does not fall back to per-session reads', async () => {
  // The fallback would ignore the caller's deadline: each read still folds a
  // whole log. A timed-out observation must stop here.
  const controller = new AbortController();
  controller.abort();
  let singleReads = 0;
  const query = {
    async readTitleSnapshots() {
      throw new Error('aborted');
    },
    async readTitle() {
      singleReads += 1;
      return { title: 'must not be read' };
    },
  };
  const titles = await createTitleReader(query)(['a', 'b'], controller.signal);
  assert.equal(titles.size, 0);
  assert.equal(singleReads, 0);
});

test('an aborted fallback read stops between batches', async () => {
  const controller = new AbortController();
  let reads = 0;
  const query = {
    async readTitle() {
      reads += 1;
      controller.abort();
      return { title: 'T' };
    },
  };
  const titles = await createTitleReader(query)(
    Array.from({ length: FALLBACK_BATCH * 3 }, (_, index) => `s${index}`),
    controller.signal,
  );
  assert.equal(titles.size, FALLBACK_BATCH, 'the first batch settles, nothing after the abort starts');
  assert.equal(reads, FALLBACK_BATCH);
});
