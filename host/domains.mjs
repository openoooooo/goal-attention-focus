/**
 * Domain declarations for dsh-goal-graph.
 *
 * Three logical domains, as fixed by HANDOFF §5.2. Domain names must match
 * `^[a-z][a-z0-9_]*$` (no dots); table records are validated by zod at the
 * durable boundary, so every schema below is the storage contract, not a
 * convenience type.
 *
 * Records are plain JSON values. Optional fields use `.optional()` rather than
 * `.nullable()` where absent and `null` are the same fact, so older records
 * keep validating when a field is added later.
 */
import { loadHostDeps } from './deps.mjs';
import { EVENT_KIND } from './events.mjs';

/*
 * The plugin package declares no runtime dependencies of its own: the Harness
 * installation carries zod and the storage packages. `loadHostDeps` prefers
 * DSH's module table when the context has one and otherwise resolves the very
 * package that defines `defineDomain`, so schemas share zod with the domain
 * implementation.
 */
const { z, defineDomain, domainTable } = await loadHostDeps();

/** A task status; `done` and `dropped` are terminal and never revert. */
export const TASK_STATUS = ['todo', 'doing', 'done', 'dropped'];

const TaskStatus = z.enum(TASK_STATUS);

/** events.kind — append-only vocabulary (HANDOFF §4.1), declared in events.mjs. */
export { EVENT_KIND };

// ---------------------------------------------------------------------------
// maingraph_core: graphs / tasks / task_links
// ---------------------------------------------------------------------------

const GraphRecord = z.object({
  id: z.string().min(1),
  name: z.string(),
  kind: z.enum(['goal', 'area']),
  createdAt: z.number(),
  updatedAt: z.number(),
  archivedAt: z.number().nullable(),
});

const TaskRecord = z.object({
  id: z.string().min(1),
  /** `null` = the inbox: captured, not yet placed in a graph (HANDOFF §3.5). */
  graphId: z.string().min(1).nullable(),
  /** Unique primary parent; `null` = root of the graph. Multi-parent is not supported. */
  parentId: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  acceptance: z.string(),
  status: TaskStatus,
  conclusion: z.string(),
  parkedAt: z.number().nullable(),
  parkReason: z.string(),
  revisitAt: z.number().nullable(),
  startAt: z.number().nullable(),
  dueAt: z.number().nullable(),
  reviewedAt: z.number().nullable(),
  /** Order among siblings; a padded base-36 fraction so inserts never rewrite siblings. */
  sortKey: z.string(),
  collapsed: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
  closedAt: z.number().nullable(),
  /** Rebuildable caches from events: every day the task moved. */
  lastTouchedAt: z.number().nullable(),
  touchDays: z.number().int().nonnegative(),
  lastOutcomeAt: z.number().nullable(),
});

const TaskLinkRecord = z.object({
  id: z.string().min(1),
  /** `depends`: `from` waits for `to`. `relates`: undirected. Both ends share one graph. */
  fromTaskId: z.string().min(1),
  toTaskId: z.string().min(1),
  kind: z.enum(['depends', 'relates']),
  createdAt: z.number(),
});

export const coreDomain = defineDomain({
  name: 'maingraph_core',
  version: 1,
  tables: {
    graphs: domainTable(GraphRecord),
    tasks: domainTable(TaskRecord),
    task_links: domainTable(TaskLinkRecord),
  },
});

// ---------------------------------------------------------------------------
// maingraph_run: executors / events
// ---------------------------------------------------------------------------

const ExecutorRecord = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  kind: z.enum(['session', 'human']),
  /** DSH session the record points at. The Session itself is not a node and stays untouched. */
  sessionId: z.string().nullable(),
  personId: z.string().nullable(),
  /** What this attachment is doing — our own label, never the DSH session title. */
  label: z.string(),
  /**
   * Where `label` came from: `'title'` means it was derived from the session
   * title and may follow later renames; `'manual'` means a human wrote it and it
   * is never overwritten. Absent on records written before this field existed.
   */
  labelSource: z.enum(['title', 'manual']).optional(),
  /**
   * Executor-level archive of this one mount (issue #56). Absent/false means
   * active. Never a DSH session archive: the session itself is untouched.
   */
  archived: z.boolean().optional(),
  /** When this mount was archived, or null while active. */
  archivedAt: z.number().nullable().optional(),
  intent: z.string(),
  state: z.enum(['running', 'waiting', 'failed', 'idle']),
  note: z.string(),
  orphaned: z.boolean(),
  lastActiveAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const EventRecord = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  at: z.number(),
  /** Local-time day, `YYYY-MM-DD`. */
  day: z.string(),
  kind: z.enum(EVENT_KIND),
  actor: z.enum(['human', 'session', 'system']),
  refId: z.string().nullable(),
  /** Required for `log`; the human's one sentence about what moved. */
  text: z.string().nullable(),
  payload: z.object({
    minutes: z.number().optional(),
    logKind: z.enum(['think', 'talk', 'read', 'chase', 'other']).optional(),
  }).nullable(),
});

export const runDomain = defineDomain({
  name: 'maingraph_run',
  version: 1,
  tables: {
    executors: domainTable(ExecutorRecord),
    events: domainTable(EventRecord),
  },
});

// ---------------------------------------------------------------------------
// maingraph_focus: slots / queue_rows / people
// ---------------------------------------------------------------------------

/**
 * One execution day of one task (EXECUTION-MODEL §2.2). A task may have several:
 * "this task is to be worked on these days". The sentence `intent` belongs to
 * that day only, never to the task. No order and no state: order lives in
 * `queue_rows`, `done`/`dropped` lives on the task.
 */
const SlotRecord = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  /** `YYYY-MM-DD` local day. */
  day: z.string().min(10),
  /** Where *that day* pushes this task to ("联调通，跑通 3 条用例"). */
  intent: z.string(),
  /**
   * Why the day exists: `start` (the start date pointed at it), `carry` (an
   * unfinished earlier day rolled over), `manual` (加入今天), `plan` (排到某天).
   */
  source: z.enum(['start', 'carry', 'manual', 'plan']),
  /** Whether the day really pushed the task (the ✓). Cancellable; not a log. */
  pushed: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

/**
 * One order within one queue (EXECUTION-MODEL §2.3): `next` is the standby
 * queue, a `YYYY-MM-DD` is that day's list. A task has at most one row per
 * queue, and may sit in several queues (today and 后天 at once).
 */
const QueueRowRecord = z.object({
  id: z.string().min(1),
  /** `next`, or a `YYYY-MM-DD` day. */
  queue: z.string().min(1),
  taskId: z.string().min(1),
  /** Position inside the queue: bigger is earlier, `1` is the lowest. */
  order: z.number().int().positive(),
  createdAt: z.number(),
});

const PersonRecord = z.object({
  id: z.string().min(1),
  name: z.string(),
  color: z.string(),
  note: z.string(),
});

/**
 * The execution-model domain: `slots` (execution days) + `queue_rows` (order per
 * queue), replacing the v0.1 `focus` table — EXECUTION-MODEL §11.
 *
 * There is no migration and no version bump: the old rows are simply not part of
 * this store. A data directory still holding the v0.1 `focus` table is deleted
 * once, by hand, with `scripts/reset-focus-store.mjs`, and the project starts
 * again from an empty store (EXECUTION-MODEL §14).
 */
export const focusDomain = defineDomain({
  name: 'maingraph_focus',
  version: 1,
  tables: {
    slots: domainTable(SlotRecord),
    queue_rows: domainTable(QueueRowRecord),
    /** Kept for compatibility: nothing writes or reads it in v0.1. */
    people: domainTable(PersonRecord),
  },
});

/** Every domain the plugin opens, in open order. */
export const DOMAINS = [coreDomain, runDomain, focusDomain];
