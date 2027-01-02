// Tiny assertion helpers shared by the verification scripts.
import { log } from './_pw.mjs';

// Counters live on `globalThis` on purpose: several call sites do
// `const check = (...) => ...` around this module, and a module-local counter
// can be read through a second evaluation of the module (ESM cache + a caller
// that imported the same file under another specifier). One global record keeps
// "N passed / M failed" honest whatever the import graph looks like.
const KEY = Symbol.for('dsh-goal-graph.check-counters');
const counters = (globalThis[KEY] ??= { passed: 0, failed: 0, seen: 0 });

/**
 * Record one assertion result.
 * @param {boolean} ok - outcome.
 * @param {string} label - what is being checked.
 * @param {string} [detail] - shown after the label (values, error bodies).
 * @returns {boolean} `ok`.
 */
export function check(ok, label, detail = '') {
  // Reversed arguments used to make `check('label', false)` count as a pass
  // (the label is truthy). Fail loudly instead of ever reporting a false green.
  if (typeof ok === 'string' || typeof label !== 'string') {
    throw new TypeError(`check() expects (ok, label, detail); got (${typeof ok}, ${typeof label})`);
  }
  counters.seen += 1;
  const truthy = Boolean(ok);
  if (truthy) counters.passed += 1;
  else counters.failed += 1;
  const suffix = detail === '' ? '' : ` — ${detail}`;
  log(`${truthy ? 'PASS' : 'FAIL'} #${counters.seen} ${label}${suffix}`);
  return truthy;
}

/**
 * Print the counters. A script that repeats this call in its error path after the
 * happy path would otherwise count everything twice: the summary is printed once.
 * @returns {void}
 */
export function summary() {
  if (counters.summarized) return;
  counters.summarized = true;
  log(`== ${counters.passed} passed, ${counters.failed} failed ==`);
  process.exitCode = counters.failed ? 1 : 0;
}

export const counts = () => ({ ...counters });