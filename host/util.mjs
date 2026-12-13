/**
 * Shared helpers for the goal-graph API.
 *
 * ID generation, the local-day string, sort keys, and the small error type the
 * route layer turns into a JSON body.
 */
import { randomUUID } from 'node:crypto';

/** A request the API refuses with a specific code. */
export class ApiError extends Error {
  /**
   * @param {string} code - stable machine code, e.g. `cycle`, `conflict`.
   * @param {string} message - human sentence, shown as-is in the plugin.
   * @param {object} [details] - extra JSON merged into the response.
   */
  constructor(code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.details = details;
    this.status = 400;
  }
}

/** A new opaque record id. */
export const newId = () => randomUUID();

/**
 * Local calendar day of one instant, `YYYY-MM-DD`.
 * @param {number} [at] - epoch milliseconds, defaults to now.
 * @returns {string} the day in the host's time zone.
 */
export function localDay(at = Date.now()) {
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Local calendar day of one instant, counted on the host's wall clock.
 *
 * This is `localDay` without the process's zone offset: the server and the
 * browser read the same wall clock, so "today" is one day everywhere even when
 * the server process runs under UTC or under a fake clock (`new Date()` shifted).
 * @param {number} [at] - epoch milliseconds, defaults to now.
 * @returns {string} the day, counted on the host's own wall clock.
 */
export function wallDay(at = Date.now()) {
  const d = new Date(at);
  const shifted = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  const p = (n) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}`;
}

const RADIX = 36;
const KEY_WIDTH = 8;

/**
 * A sort key that orders strictly between `before` and `after`.
 *
 * Keys are fixed-width base-36 fractions, so inserting never rewrites siblings
 * and a plain string comparison is the sibling order.
 * @param {string|null} before - previous sibling's key, or null for "first".
 * @param {string|null} after - next sibling's key, or null for "last".
 * @returns {string} the new key.
 */
export function between(before, after, side = 'middle') {
  const lo = before == null ? 0 : parseInt(before, RADIX);
  const hi = after == null ? 2 * RADIX ** KEY_WIDTH : parseInt(after, RADIX);
  const span = hi - lo;
  if (span < 2) throw new ApiError('sort-exhausted', '排序键用尽，请重排同级任务');
  // After an anchor the new key must sit *below* it; before one, *above* it.
  // The neighbours of an exact row are its anchors, so each side keeps a margin.
  const offset = side === 'after' ? span * 0.6 : side === 'before' ? span * 0.4 : span * 0.5;
  const mid = Math.floor(lo + offset);
  if (mid <= lo || mid >= hi) throw new ApiError('sort-exhausted', '排序键用尽，请重排同级任务');
  return mid.toString(RADIX).padStart(KEY_WIDTH, '0');
}

/** First two keys of an empty sibling list. */
export const FIRST_SORT_KEY = between(null, null);

/**
 * Read a required string field.
 * @param {object} input - request body.
 * @param {string} field - field name.
 * @param {{trim?: boolean, max?: number}} [opts] - validation knobs.
 * @returns {string} the value.
 */
export function needString(input, field, opts = {}) {
  const raw = input?.[field];
  if (typeof raw !== 'string') throw new ApiError('invalid', `缺少字段 ${field}`);
  const value = opts.trim === false ? raw : raw.trim();
  if (!value) throw new ApiError('invalid', `字段 ${field} 不能为空`);
  if (opts.max && value.length > opts.max) throw new ApiError('invalid', `字段 ${field} 太长`);
  return value;
}

/**
 * Read an optional string field.
 * @param {object} input - request body.
 * @param {string} field - field name.
 * @returns {string|null} trimmed value or null when absent.
 */
export function optString(input, field) {
  const raw = input?.[field];
  if (raw == null) return null;
  if (typeof raw !== 'string') throw new ApiError('invalid', `字段 ${field} 必须是字符串`);
  return raw;
}

/**
 * Read a string that may be `null`.
 * @param {object} input - request body.
 * @param {string} field - field name.
 * @returns {string|null} the value.
 */
export function nullableString(input, field) {
  const raw = input?.[field];
  if (raw == null) return null;
  if (typeof raw !== 'string') throw new ApiError('invalid', `字段 ${field} 必须是字符串`);
  return raw;
}