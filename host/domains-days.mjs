/**
 * v0.2 domain additions: the day log (one row per local day) and the title
 * event a delegation can carry.
 *
 * `days` holds the one-line review note of a day and when that day's receipts
 * were last looked at; `tasks.reviewedAt` stays the per-task marker.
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

export const daysDomain = defineDomain({
  name: 'maingraph_days',
  version: 1,
  tables: {
    days: domainTable(DayRecord),
  },
});