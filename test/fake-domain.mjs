// Minimal in-memory stand-in for an open storage domain, shaped like the real
// table handles (`get`/`put`/`delete`/`deleteMany`/`update`/`entries`/`size`).
//
// Like the real domain (dsh-storage-domain `KvTable`), records are immutable
// data: `put` stores the value as given and `get`/`entries` return the stored
// object itself. Anything that mutates a record in place would corrupt the
// table in production, so it is not cloned here either — the tests see it.

/**
 * One fake table.
 * @param {Map<string, any>} records - backing map shared with siblings.
 * @returns {object} a table handle.
 */
function table(records) {
  return {
    get size() { return records.size; },
    get: (key) => records.get(key),
    entries: () => records.entries(),
    keys: () => records.keys(),
    put: async (key, value) => { records.set(key, value); },
    delete: async (key) => records.delete(key),
    deleteMany: async (keys) => {
      let count = 0;
      for (const key of keys) if (records.delete(key)) count += 1;
      return count;
    },
    update: async (key, fn) => {
      if (!records.has(key)) throw new Error('missing-key');
      const next = fn(structuredClone(records.get(key)));
      records.set(key, next);
      return next;
    },
  };
}

/**
 * A domain with the given table names.
 * @param {string[]} names - table names.
 * @returns {object} the domain.
 */
export function fakeDomain(names) {
  const maps = Object.fromEntries(names.map((name) => [name, new Map()]));
  // Stable handles, like the real facility: a caller that wraps one table handle
  // is wrapping the table everything else sees.
  const handles = Object.fromEntries(names.map((name) => [name, table(maps[name])]));
  return {
    name: names.join('+'),
    maps,
    table: (name) => {
      if (!maps[name]) throw new Error(`no table ${name}`);
      return handles[name];
    },
  };
}

/**
 * Build the domains the service expects (EXECUTION-MODEL §11: the focus domain is
 * `slots` + `queue_rows`; the pre-v3 `focus` table is not there any more).
 * @returns {{core: object, run: object, focus: object, days: object}} domains.
 */
export function fakeDomains() {
  return {
    core: fakeDomain(['graphs', 'tasks', 'task_links']),
    run: fakeDomain(['executors', 'events']),
    focus: fakeDomain(['slots', 'queue_rows', 'people']),
    days: fakeDomain(['days', 'meta']),
  };
}
