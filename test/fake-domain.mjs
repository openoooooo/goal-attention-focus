// Minimal in-memory stand-in for an open storage domain, shaped like the real
// table handles (`get`/`put`/`delete`/`deleteMany`/`update`/`entries`/`size`).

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
    put: async (key, value) => { records.set(key, structuredClone(value)); },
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
  return {
    name: names.join('+'),
    maps,
    table: (name) => {
      if (!maps[name]) throw new Error(`no table ${name}`);
      return table(maps[name]);
    },
  };
}

/**
 * Build the three domains the service expects.
 * @returns {{core: object, run: object, focus: object}} domains.
 */
export function fakeDomains() {
  return {
    core: fakeDomain(['graphs', 'tasks', 'task_links']),
    run: fakeDomain(['executors', 'events']),
    focus: fakeDomain(['focus', 'people']),
  };
}
