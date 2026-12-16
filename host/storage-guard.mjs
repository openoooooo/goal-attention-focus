/**
 * Startup storage guard (issue #31): before the plugin opens its domains,
 * inspect `<home>/storages` read-only. Existing `maingraph_*.json` files get
 * one `*.bak` copy (never overwritten, so a later boot cannot replace a good
 * snapshot with an empty file); when none exists while other DSH storage is
 * present, warn in the boot log.
 */
import fs from 'node:fs';
import path from 'node:path';

const OWN_FILE = /^maingraph_[a-z0-9_]+\.json$/;

/**
 * @param {string|undefined} home - DSH home (the directory holding `storages/`).
 * @param {{info?: Function, warn?: Function}} [logger] - optional boot logger.
 * @returns {'unknown'|'missing'|'empty'|'present'|'missing-owned'} what was found.
 */
export function guardGoalGraphStorage(home, logger) {
  if (!home) return 'unknown';
  const root = path.join(path.resolve(home), 'storages');
  let names;
  try {
    names = fs.readdirSync(root);
  } catch {
    return 'missing';
  }
  const owned = names.filter((name) => OWN_FILE.test(name)).sort();
  if (owned.length > 0) {
    logger?.info?.(`[goal-graph] storage guard: ${owned.length} maingraph file(s) present in ${root}`);
    for (const name of owned) {
      const source = path.join(root, name);
      if (fs.existsSync(`${source}.bak`)) continue;
      try {
        fs.copyFileSync(source, `${source}.bak`, fs.constants.COPYFILE_EXCL);
        logger?.info?.(`[goal-graph] storage guard: backed up ${source} -> ${source}.bak`);
      } catch (error) {
        logger?.warn?.(`[goal-graph] storage backup failed for ${source}: ${String(error?.message ?? error)}`);
      }
    }
    return 'present';
  }
  const others = names.filter((name) => !name.startsWith('.')).sort();
  if (others.length > 0) {
    const shown = `${others.slice(0, 8).join(', ')}${others.length > 8 ? ', ...' : ''}`;
    logger?.warn?.(`[goal-graph] storage guard: no maingraph_*.json in ${root}, but other DSH storage exists (${shown}); starting with an empty graph. Restore maingraph_*.json (or *.json.bak) and restart if unexpected.`);
    return 'missing-owned';
  }
  return 'empty';
}
