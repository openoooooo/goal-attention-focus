/**
 * Resolve the shared Harness packages (zod + the storage-domain package) from
 * the running installation instead of this bundle's own `node_modules`.
 *
 * The domains must come from the same Cordis context that mounts
 * `storageDomain`, and record schemas must use that installation's zod, so the
 * anchor is the harness CLI's global install directory
 * (`<prefix>/lib/node_modules/@deepseek-ai/dsh`). It is found from the running
 * launcher's path; the fallbacks cover a source launch and a `require`-bearing
 * context.
 */
import fs from 'node:fs';
import path from 'node:path';

const STORAGE_PACKAGE = '@deepseek-ai/dsh-storage-domain';
const HARNESS_PACKAGE = '@deepseek-ai/dsh';

/**
 * Absolute directory of the harness CLI package, from the running launcher:
 * `<prefix>/lib/node_modules/@deepseek-ai/dsh/lib/bin.js` → its package dir.
 * @returns {string|undefined} the package directory.
 */
function installDir() {
  const entry = process.argv[1];
  if (typeof entry !== 'string' || entry.length === 0) return undefined;
  try {
    let cursor = path.dirname(fs.realpathSync(entry));
    for (let hop = 0; hop < 6; hop++) {
      const manifest = path.join(cursor, 'package.json');
      if (fs.existsSync(manifest)) {
        try {
          if (JSON.parse(fs.readFileSync(manifest, 'utf8')).name === HARNESS_PACKAGE) return cursor;
        } catch {
          /* unreadable manifest: keep walking */
        }
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  } catch {
    /* unreadable launcher path */
  }
  return undefined;
}

/**
 * Candidate `node_modules` trees, nearest first, each mapped to its zod and
 * storage-domain entries when present.
 * @returns {Array<{nodeModules: string, storage: string, zod: string}>} resolvable trees.
 */
function trees() {
  const out = [];
  const add = (nodeModules) => {
    const storage = path.join(nodeModules, ...STORAGE_PACKAGE.split('/'), 'lib', 'index.js');
    const zod = path.join(nodeModules, 'zod', 'index.js');
    if (fs.existsSync(storage) && fs.existsSync(zod)) out.push({ nodeModules, storage, zod });
  };
  const install = installDir();
  if (install) add(path.join(install, 'node_modules'));
  const entry = process.argv[1];
  if (typeof entry === 'string' && entry.length > 0) {
    try {
      let cursor = path.dirname(fs.realpathSync(entry));
      for (let hop = 0; hop < 6; hop++) {
        add(path.join(cursor, 'node_modules'));
        const parent = path.dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
      }
    } catch {
      /* ignore */
    }
  }
  return out;
}

/**
 * Load the storage bindings through the Harness module table or the installation.
 * @param {any} [ctx] - plugin context; `ctx.require` is used when DSH supplies one.
 * @returns {Promise<{z: any, defineDomain: Function, domainTable: Function}>} the storage bindings.
 */
export async function loadHostDeps(ctx) {
  const req = ctx?.require ?? ctx?.get?.('require');
  if (typeof req === 'function') {
    const mod = req(STORAGE_PACKAGE);
    return { z: req('zod').z, defineDomain: mod.defineDomain, domainTable: mod.domainTable };
  }
  for (const tree of trees()) {
    const mod = await import(tree.storage);
    const zmod = await import(tree.zod);
    if (mod.defineDomain && (zmod.z ?? zmod.default)) {
      return { z: zmod.z ?? zmod.default, defineDomain: mod.defineDomain, domainTable: mod.domainTable };
    }
  }
  throw new Error('dsh-goal-graph: cannot resolve @deepseek-ai/dsh-storage-domain from the Harness installation');
}