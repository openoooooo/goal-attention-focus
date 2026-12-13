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

/** events.kind — append-only vocabulary (HANDOFF §4.1). */
export const EVENT_KIND = [
  'created', 'status', 'close',
  'attach', 'detach', 'delegate',
  'log', 'answer', 'accept', 'reject',
  'receipt', 'park', 'unpark',
  'focus_add', 'note',
];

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
// maingraph_focus: focus / people
// ---------------------------------------------------------------------------

const FocusRecord = z.object({
  id: z.string().min(1),
  /** `YYYY-MM-DD` local day. */
  date: z.string(),
  taskId: z.string().min(1),
  /** Where this task is being pushed today. */
  intent: z.string(),
  /** Today's priority: 1 first. Unique per (date, order) by API-level reassignment. */
  order: z.number().int().positive(),
  state: z.enum(['planned', 'done', 'dropped']),
  source: z.enum(['carry', 'pick', 'manual', 'review']),
  createdAt: z.number(),
});

const PersonRecord = z.object({
  id: z.string().min(1),
  name: z.string(),
  color: z.string(),
  note: z.string(),
});

export const focusDomain = defineDomain({
  name: 'maingraph_focus',
  version: 1,
  tables: {
    focus: domainTable(FocusRecord),
    people: domainTable(PersonRecord),
  },
});

/** Every domain the plugin opens, in open order. */
export const DOMAINS = [coreDomain, runDomain, focusDomain];
