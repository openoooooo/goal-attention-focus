/**
 * v0.2 domain additions: the day log (one row per local day), the small `meta`
 * key/value table, and the title event a delegation can carry.
 *
 * `days` holds the one-line review note of a day and when that day's receipts
 * were last looked at; `tasks.reviewedAt` stays the per-task marker.
 * `meta` holds facts about the store itself that belong to no single record —
 * today: `focus.lastSeen`, the day the carry sweep last ran
 * (docs/EXECUTION-MODEL.md §3.1). It is an addition, not a change: existing
 * stored units simply load with the table empty.
 */
import { loadHostDeps } from './deps.mjs';

const { z, defineDomain, domainTable } = await loadHostDeps();

/** One local day: the optional review sentence and the last review instant. */
const DayRecord = z.object({
  /** `YYYY-MM-DD`. */
  date: z.string().min(10),
  note: z.string(),
  reviewedAt: z.number().nullable(),
});

/** One named fact; the value is JSON-safe. */
const MetaRecord = z.object({
  key: z.string().min(1),
  value: z.string(),
  updatedAt: z.number(),
});

export const daysDomain = defineDomain({
  name: 'maingraph_days',
  version: 1,
  tables: {
    days: domainTable(DayRecord),
    meta: domainTable(MetaRecord),
  },
});
