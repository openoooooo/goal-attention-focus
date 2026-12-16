#!/usr/bin/env node
/**
 * Delete the goal-graph database of one DSH home.
 *
 * The execution model (docs/EXECUTION-MODEL.md §11 / §14) does not migrate the
 * v0.1 `focus` table. This is the one-time step that drops the database: after
 * it the project starts again from an empty store. It is a plain command, no
 * version checking and no preview:
 *
 *   node scripts/reset-focus-store.mjs /path/to/DSH_HOME
 *
 * The home must be passed explicitly. There is deliberately no fallback to the
 * DSH_HOME environment variable: a test or script running inside a DSH shell
 * inherits it, and a bare invocation must never silently delete the active
 * profile's database (issue #31).
 *
 * It can run while the instance is up (the plugin holds the old data in memory;
 * restart the instance afterwards). It deletes the plugin's four storage units
 * from `<home>/storages` — `maingraph_core`, `maingraph_run`, `maingraph_focus`
 * and `maingraph_days` — and nothing else. Other DSH state (sessions, workspace
 * registry) stays.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Units this plugin owns; deleting them is "deleting the database". */
export const DATABASE_FILES = ['maingraph_core', 'maingraph_run', 'maingraph_focus', 'maingraph_days'];

/** Print one line. */
const say = (line = '') => process.stdout.write(`${line}\n`);

/**
 * Remove the plugin's storage units from one DSH home.
 * @param {string} home - DSH home (the directory holding `storages/`).
 * @returns {string[]} what was removed.
 */
export function dropDatabase(home) {
  const root = path.join(path.resolve(home), 'storages');
  const removed = [];
  for (const name of DATABASE_FILES) {
    // The JSON backend (single document) and the per-record form, if used.
    for (const target of [path.join(root, `${name}.json`), path.join(root, name)]) {
      if (!fs.existsSync(target)) continue;
      fs.rmSync(target, { recursive: true, force: true });
      removed.push(path.relative(path.resolve(home), target));
    }
  }
  return removed;
}

/**
 * Run the command.
 * @param {string[]} argv - arguments after the script name (one optional home).
 * @returns {number} exit code.
 */
export function main(argv) {
  const home = argv?.[0];
  if (!home) {
    say('没有指定 DSH_HOME：用法 `node scripts/reset-focus-store.mjs <DSH_HOME>`（必须显式传入 home 路径，不读取环境变量）。');
    return 1;
  }
  const root = path.join(path.resolve(home), 'storages');
  if (!fs.existsSync(root)) {
    say(`${root} 不存在：这份 home 还没有数据库，不用删。`);
    return 0;
  }
  say(`删掉 ${root} 里主线（goal-graph）的数据库：`);
  const removed = dropDatabase(home);
  if (removed.length === 0) say('  （没有找到 maingraph_* 文件，可能已经删过了）');
  else for (const file of removed) say(`  - ${file}`);
  say('其它文件（会话、工作区等）没有动。重启实例后，主线会是一份空库。');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  process.exitCode = main(process.argv.slice(2));
}
