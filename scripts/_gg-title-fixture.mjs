/**
 * Test-only Host fixture for the live-title regression (issue #36).
 *
 * Loaded through a disposable profile's `cordis.patch.yml` (never installed).
 * It wraps the Host `sessionQuery` title reader so a small seeded profile can
 * behave like the user's large one: title reads are slow, and the returned
 * titles are controlled by a JSON file the browser test can rewrite to simulate
 * a DSH session rename. Call stats (calls, concurrency, abort) are written to a
 * second JSON file for the test's assertions.
 *
 * Copy this file outside the plugin checkout before loading it in a profile
 * (e.g. `/tmp/gg-title-fixture.mjs`): DSH client-modules resolves a loader row
 * inside the package to `@local/goal-attention-focus` itself and would serve
 * that checkout's client bundle for the plugin, breaking A/B comparisons.
 *
 * Environment:
 *   GG_TITLE_FIXTURE_FILE   state JSON: `{ delayMs, titles: { id: title }, fail? }`
 *   GG_TITLE_FIXTURE_STATS  stats JSON output path (optional)
 */
import { readFileSync, writeFileSync } from 'node:fs';

export const name = 'gg-title-fixture';

export function apply(ctx) {
  const statePath = process.env.GG_TITLE_FIXTURE_FILE;
  const statsPath = process.env.GG_TITLE_FIXTURE_STATS;
  if (!statePath) return;
  ctx.inject(['sessionQuery'], (queryCtx) => {
    const query = queryCtx.sessionQuery;
    const originalSnapshots = typeof query.readTitleSnapshots === 'function'
      ? query.readTitleSnapshots.bind(query)
      : null;
    const originalReadTitle = typeof query.readTitle === 'function'
      ? query.readTitle.bind(query)
      : null;
    const stats = { calls: 0, active: 0, maxActive: 0, aborted: 0, batches: [] };
    const readConfig = () => {
      try {
        const value = JSON.parse(readFileSync(statePath, 'utf8'));
        return value && typeof value === 'object' ? value : {};
      } catch {
        return {};
      }
    };
    const writeStats = () => {
      if (!statsPath) return;
      try {
        writeFileSync(statsPath, JSON.stringify(stats));
      } catch {
        /* stats are best-effort test evidence */
      }
    };
    const wait = (ms, signal) => new Promise((resolve) => {
      if (!(ms > 0)) { resolve(); return; }
      if (signal?.aborted) { stats.aborted += 1; resolve(); return; }
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        stats.aborted += 1;
        resolve();
      }, { once: true });
    });
    const titlesFor = (config, ids) => {
      if (!config.titles || typeof config.titles !== 'object') return null;
      return new Map(ids.map((id) => [id, config.titles[id]]));
    };
    const begin = (ids) => {
      stats.calls += 1;
      stats.active += 1;
      stats.maxActive = Math.max(stats.maxActive, stats.active);
      stats.batches.push({ at: Date.now(), ids: ids.slice(), active: stats.active });
      if (stats.batches.length > 200) stats.batches.splice(0, stats.batches.length - 200);
      writeStats();
    };
    const end = () => {
      stats.active -= 1;
      stats.lastFinishedAt = Date.now();
      writeStats();
    };

    if (originalSnapshots) {
      query.readTitleSnapshots = async (sessionIds, signal) => {
        const ids = Array.isArray(sessionIds) ? sessionIds.slice() : [];
        begin(ids);
        const config = readConfig();
        try {
          await wait(Number(config.delayMs) || 0, signal);
          if (config.fail) throw new Error('fixture title failure');
          const controlled = titlesFor(config, ids);
          if (controlled) {
            return ids.map((sessionId) => {
              const title = controlled.get(sessionId);
              return typeof title === 'string' && title !== ''
                ? { status: 'fulfilled', value: { title: { title } } }
                : { status: 'fulfilled', value: {} };
            });
          }
          return await originalSnapshots(ids, signal);
        } finally {
          end();
        }
      };
    }
    if (originalReadTitle) {
      query.readTitle = async (sessionId, signal) => {
        begin([sessionId]);
        const config = readConfig();
        try {
          await wait(Number(config.delayMs) || 0, signal);
          if (config.fail) throw new Error('fixture title failure');
          const controlled = titlesFor(config, [sessionId]);
          if (controlled) {
            const title = controlled.get(sessionId);
            return typeof title === 'string' && title !== '' ? { title } : undefined;
          }
          return await originalReadTitle(sessionId, signal);
        } finally {
          end();
        }
      };
    }
  });
}
