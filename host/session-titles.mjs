/**
 * Fold session titles for one page read, with bounded work.
 *
 * A DSH home can hold hundreds of sessions, and folding one title means reading
 * that session's persisted log. Asking `sessionQuery.readTitle` once per id (as
 * this plugin used to) fans those reads out without a limit: every call lists
 * the persisted sessions again and reads a whole log, so one `/sessions` request
 * could hold hundreds of decompressed logs in memory at once. On a profile with
 * a large session corpus that spiked the host into heap OOM.
 *
 * The query service can fold the same list in one observation
 * (`readTitleSnapshots`), whose persisted reads are bounded by its own
 * `persistedReadConcurrency`. Use that; when it is unavailable (an older DSH),
 * fall back to small sequential batches of `readTitle` instead of `Promise.all`.
 */

/**
 * Session-title reader: a list of session ids in, a title map out.
 *
 * The optional signal bounds the whole read: a batch observation aborts with
 * it, and the per-session fallback checks it between batches. A caller with a
 * deadline must always pass one — a title read that outlives its picker is
 * wasted work on the host.
 * @typedef {(sessionIds: string[], signal?: AbortSignal) => Promise<Map<string, string>>} TitleReader
 */

/** How many single-session reads the fallback runs at once. */
const FALLBACK_BATCH = 4;

/**
 * A title of one batch observation result, if the read produced a usable one.
 * `value.title` is the folded title snapshot, whose own `title` is the text (a
 * plain string is tolerated too, so a newer service shape still reads).
 * @param {{status?: string, value?: {title?: {title?: unknown}|string}}|any} result - one settled projection.
 * @returns {string|undefined} the folded title.
 */
function titleOfResult(result) {
  if (!result || result.status !== 'fulfilled') return undefined;
  const snapshot = result.value?.title;
  const title = typeof snapshot === 'string' ? snapshot : snapshot?.title;
  return typeof title === 'string' && title !== '' ? title : undefined;
}

/**
 * Read one title through the single-session API, keeping the same tolerance the
 * page had (a failed session is just a row without a folded title).
 * @param {any} query - the session query service.
 * @param {string} sessionId - session to read.
 * @returns {Promise<string|undefined>} the title, when there is one.
 */
async function readOne(query, sessionId) {
  try {
    const snapshot = await query.readTitle(sessionId);
    const title = typeof snapshot === 'string' ? snapshot : snapshot?.title;
    return typeof title === 'string' && title !== '' ? title : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build a bounded title reader for one session query service.
 * @param {any} query - the session query service (`readTitleSnapshots`, else `readTitle`).
 * @returns {TitleReader} the reader.
 */
export function createTitleReader(query) {
  return async function readTitles(sessionIds, signal) {
    const unique = [...new Set(sessionIds ?? [])].filter((id) => typeof id === 'string' && id !== '');
    const titles = new Map();
    if (unique.length === 0) return titles;
    if (typeof query?.readTitleSnapshots === 'function') {
      try {
        const results = await query.readTitleSnapshots(unique, signal);
        if (!Array.isArray(results)) throw new Error('readTitleSnapshots returned no result list');
        unique.forEach((sessionId, index) => {
          const title = titleOfResult(results[index]);
          if (title) titles.set(sessionId, title);
        });
        return titles;
      } catch {
        // An aborted observation must not start the per-session path: those
        // reads would ignore the caller's deadline entirely.
        if (signal?.aborted) return titles;
        /* fall through to the bounded per-session path */
      }
    }
    if (typeof query?.readTitle !== 'function') return titles;
    for (let index = 0; index < unique.length; index += FALLBACK_BATCH) {
      if (signal?.aborted) break;
      const batch = unique.slice(index, index + FALLBACK_BATCH);
      const pairs = await Promise.all(batch.map(async (sessionId) => [sessionId, await readOne(query, sessionId)]));
      for (const [sessionId, title] of pairs) if (title) titles.set(sessionId, title);
    }
    return titles;
  };
}

export { FALLBACK_BATCH };
