/**
 * Executor attachments: the sessions (or people) hanging off a task.
 *
 * A session is an executor, never a node. Attaching one writes an `executors`
 * row plus an `attach` event; it never creates, renames, copies, or interrupts
 * the session. One session may hang off several tasks; `(taskId, sessionId)`
 * is unique.
 */
import { ApiError, newId, needString } from './util.mjs';

/** Longest label kept from a session title; users edit it freely afterwards. */
const LABEL_FROM_TITLE = 24;

/**
 * One `/sessions/titles` request may name at most this many sessions.
 *
 * The picker fills titles after it has painted its rows, so the request is a
 * background read rather than the thing the dialog waits on. A cap keeps any
 * single request's persisted-log work small (issue #21: folding 203 session
 * logs took 20–40 s; issue #8: unbounded title reads OOMed the host).
 */
export const TITLE_IDS_MAX = 40;

/** Sessions folded in one observation of the bounded title reader. */
export const TITLE_READ_CHUNK = 8;

/** Wall clock one `/sessions/titles` request may spend folding titles. */
export const TITLE_BUDGET_MS = 4000;

/** How long one folded title is reused before reading again. */
export const TITLE_CACHE_TTL_MS = 5 * 60_000;

/** An empty title is re-read sooner: the session may get one after its turn. */
export const TITLE_EMPTY_TTL_MS = 60_000;

/**
 * How long a live display label's title is reused before a background refresh.
 *
 * A short TTL keeps a rename landing while one bounded background observation
 * is shared by every request that needs it (issue #36). Since issue #43 the
 * browser derives mounted labels from the subscribed DSH client catalog and
 * only uses the bounded `/sessions/titles` endpoint when the catalog has no
 * title, so the 3 s session-bar poll no longer exists.
 */
export const LIVE_TITLE_CACHE_TTL_MS = 15_000;

/** Upper bound of entries kept in either in-process title cache. */
export const TITLE_CACHE_MAX_ENTRIES = 500;

/**
 * A mount label derived from a session title: first sentence, clipped.
 * @param {string} title - the session's own title.
 * @returns {string} a short label, or '' when there is nothing usable.
 */
function labelFromTitle(title) {
  const cleaned = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const head = cleaned.split(/[。！？.!?]/)[0].trim() || cleaned;
  return head.length > LABEL_FROM_TITLE ? `${head.slice(0, LABEL_FROM_TITLE)}…` : head;
}

/**
 * The current title carried by one Host session-list row, if any.
 *
 * Newer Hosts put the durable title (or their human display label) on the list
 * row; DSH 0.4 moved the durable title to `projections.values.title` (string
 * or null). A bare session id is not a title. When this is empty the caller
 * falls back to the bounded log-backed title read.
 * @param {any} row - one Host session-list row.
 * @returns {string} the title, or '' when the row carries none.
 */
export function titleFromSessionRow(row) {
  if (!row || typeof row !== 'object') return '';
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  if (title) return title;
  const displayTitle = typeof row.displayTitle === 'string' ? row.displayTitle.trim() : '';
  if (displayTitle && displayTitle !== row.sessionId) return displayTitle;
  const projected = row.projections?.values?.title;
  const projectionTitle = typeof projected === 'string' ? projected.trim() : '';
  if (projectionTitle && projectionTitle !== row.sessionId) return projectionTitle;
  return '';
}

/**
 * Normalize Host workspace registry rows to the plugin's `{ id, title, path }`
 * shape.
 *
 * DSH 0.4 removed `Workspace.path`: the directory is the main directory of the
 * workspace's default environment. Older Hosts carry `path` on the row itself,
 * so it remains the fallback when environments cannot be read.
 * @param {any[]} workspaces - `workspaceRegistry.list()` rows.
 * @param {{mainDirectory?: (id: string) => string}} [environments] - `workspaceRegistry.environments`.
 * @returns {Array<{id: string, title: string, path: string}>} normalized rows.
 */
export function normalizeWorkspaces(workspaces, environments) {
  const rows = Array.isArray(workspaces) ? workspaces : [];
  return rows.map((workspace) => {
    let path = '';
    const environmentId = workspace?.defaultEnvironmentId;
    if (typeof environmentId === 'string' && environmentId !== ''
      && typeof environments?.mainDirectory === 'function') {
      try {
        const directory = environments.mainDirectory(environmentId);
        if (typeof directory === 'string' && directory !== '') path = directory;
      } catch {
        /* environment gone or registry without environments: try the old field */
      }
    }
    if (!path && typeof workspace?.path === 'string') path = workspace.path;
    return {
      id: workspace?.id,
      title: typeof workspace?.title === 'string' ? workspace.title : '',
      path,
    };
  });
}

/**
 * Whether an executor's label should follow the session's current title.
 *
 * `labelSource` is authoritative for rows written with it. Rows from before the
 * field existed only follow when the stored label is unmistakably derived from
 * the title (the fallback id/未命名, or the folded current title); any other
 * legacy label could be a user-entered one and is never overwritten. Once a
 * legacy row is recognised, the caller remembers it for the process lifetime
 * (and on the next rename it keeps following instead of reverting).
 * @param {object} executor - stored executor row.
 * @param {string} currentTitle - current session title, or '' when unknown.
 * @param {Set<string>} inferred - executor ids inferred from legacy rows.
 * @returns {boolean} whether the label may be replaced from the title.
 */
function followsTitle(executor, currentTitle, inferred) {
  if (executor?.kind !== 'session' || typeof executor.sessionId !== 'string' || executor.sessionId === '') return false;
  if (executor.labelSource === 'manual') return false;
  if (executor.labelSource === 'title') return true;
  if (inferred?.has(executor.id)) return true;
  if (!executor.label || executor.label === executor.sessionId || executor.label === '未命名') {
    inferred?.add(executor.id);
    return true;
  }
  const folded = labelFromTitle(currentTitle);
  if (folded && executor.label === folded) {
    inferred?.add(executor.id);
    return true;
  }
  return false;
}

/** Session states a mount can carry, mirroring the record vocabulary. */
const STATES = new Set(['running', 'waiting', 'failed', 'idle']);

/**
 * Whether one mount is executor-archived. Rows written before the fields
 * existed (or a bare snapshot row) are active.
 * @param {any} executor - stored or snapshot mount row.
 * @returns {boolean} true when this mount is archived for its task.
 */
export function executorIsArchived(executor) {
  if (!executor || typeof executor !== 'object') return false;
  return executor.archived === true || typeof executor.archivedAt === 'number';
}

export class ExecutorService {

  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service (tables, events).
   * @param {object} options - injected Host capabilities, all read at call time.
   * @param {() => Promise<any[]>} options.listSessions - session summaries from the Host.
   * @param {() => any[]} options.listWorkspaces - workspaces from the registry.
   * @param {(ids: string[], signal?: AbortSignal) => Promise<Map<string, string>>} options.titlesFor - session id → title.
   * @param {() => Iterable<string>} [options.listArchivedSessionIds] - DSH's native archive set.
   * @param {(() => Promise<any[]|null>)} [options.listLiveSessions] - the same list,
   *   read without swallowing a failure (`null`/throw = no live truth this time).
   *   Defaults to `listSessions`, which keeps every writer in one place.
   * @param {number} [options.titleBudgetMs] - one title-fill request's wall clock.
   * @param {number} [options.titleReadChunk] - sessions per bounded observation.
   * @param {number} [options.titleCacheTtlMs] - how long a read title is reused.
   * @param {number} [options.liveTitleCacheTtlMs] - how long a live display title is reused.
   * @param {number} [options.titleCacheMaxEntries] - bound on cached title entries.
   * @param {() => number} [options.now] - clock (tests inject a controllable one).
   */
  constructor(service, {
    listSessions, listWorkspaces, titlesFor, listArchivedSessionIds, listLiveSessions,
    titleBudgetMs = TITLE_BUDGET_MS, titleReadChunk = TITLE_READ_CHUNK, titleCacheTtlMs = TITLE_CACHE_TTL_MS,
    liveTitleCacheTtlMs = LIVE_TITLE_CACHE_TTL_MS, titleCacheMaxEntries = TITLE_CACHE_MAX_ENTRIES, now = Date.now,
  }) {
    this.service = service;
    this.listSessions = listSessions;
    this.listWorkspaces = listWorkspaces;
    this.titlesFor = titlesFor ?? (async () => new Map());
    this.listArchivedSessionIds = listArchivedSessionIds ?? (() => []);
    this.listLiveSessions = listLiveSessions ?? listSessions;
    /** Single-flight for DSH-native archive propagation (issue #56). */
    this.archiveSyncPromise = null;
    /** Bound on one title-fill request (ids and wall clock), cache lifetime. */
    this.titleBudgetMs = titleBudgetMs;
    this.titleReadChunk = Math.max(1, titleReadChunk);
    this.titleCacheTtlMs = titleCacheTtlMs;
    this.liveTitleCacheTtlMs = liveTitleCacheTtlMs;
    this.titleCacheMaxEntries = Math.max(1, Math.floor(titleCacheMaxEntries) || TITLE_CACHE_MAX_ENTRIES);
    this.now = typeof now === 'function' ? now : Date.now;
    /**
     * Folded titles by session id, with the time they were read. The picker is
     * reopened repeatedly in one session; folding the same logs again every
     * time is the slow path this cache exists to avoid. An empty title is
     * cached too, so a session without one is not re-read on every open.
     */
    this.titleCache = new Map();
    /**
     * Live display titles for auto-labelled mounts (issue #36): sessionId →
     * `{ title, at }`. Read requests never wait on the log-backed title reader;
     * they serve this cache (stale values included while a refresh runs) and
     * schedule at most one bounded background refresh per id.
     */
    this.liveTitleCache = new Map();
    /** Ids queued for the single background refresh loop, in request order. */
    this.liveTitleQueue = [];
    this.liveTitleQueued = new Set();
    this.liveTitleInFlight = new Set();
    this.liveTitleRefreshPromise = null;
    /**
     * Legacy rows (no `labelSource`) whose unfolded label matched their title:
     * remembered so a later rename keeps following instead of snapping back to
     * the stored legacy text. Never persisted, never written to a row.
     */
    this.legacyTitleLabels = new Set();
  }

  get executors() { return this.service.executors; }

  /** Every executor of one task. */
  ofTask(taskId) {
    const out = [];
    for (const [, executor] of this.executors.entries()) {
      if (executor.taskId === taskId) out.push(executor);
    }
    return out.sort((left, right) => left.createdAt - right.createdAt);
  }

  /**
   * First mount of one session, when the session is mounted somewhere.
   * @param {string} sessionId - DSH session id.
   * @returns {object|undefined} the executor row.
   */
  ofSession(sessionId) {
    for (const [, executor] of this.executors.entries()) {
      if (executor.sessionId === sessionId) return executor;
    }
    return undefined;
  }

  /**
   * DSH's natively archived session ids, read from the injected Host registry.
   * A missing or failing reader means "none known": archive state is never
   * inferred from it, and this plugin never calls DSH's archive endpoints.
   * @returns {Set<string>} archived session ids.
   */
  nativeArchivedSessionIds() {
    try {
      const value = this.listArchivedSessionIds?.();
      if (value === null || value === undefined) return new Set();
      const iterable = typeof value[Symbol.iterator] === 'function' ? value : [];
      const ids = new Set();
      for (const id of iterable) {
        if (typeof id === 'string' && id !== '') ids.add(id);
      }
      return ids;
    } catch {
      return new Set();
    }
  }

  /**
   * Whether one DSH session is natively archived right now.
   * @param {string} sessionId - DSH session id.
   * @returns {boolean} true when DSH reports it archived.
   */
  isNativelyArchived(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return false;
    return this.nativeArchivedSessionIds().has(sessionId);
  }

  /**
   * One-way propagation of DSH's native session archive into this plugin:
   * every mount of a natively archived session becomes executor-archived and
   * is persisted (issue #56). It never unarchives a mount and never calls DSH's
   * archive/unarchive APIs; later DSH unarchiving leaves the mount archived
   * until a human restores it. Single-flight per call site; no timer.
   * @returns {Promise<number>} mounts newly archived by this pass.
   */
  async syncWorkspaceArchives() {
    if (this.archiveSyncPromise) return this.archiveSyncPromise;
    this.archiveSyncPromise = this.runWorkspaceArchiveSync().finally(() => {
      this.archiveSyncPromise = null;
    });
    return this.archiveSyncPromise;
  }

  /**
   * The body of {@link syncWorkspaceArchives}.
   * @returns {Promise<number>} mounts newly archived.
   */
  async runWorkspaceArchiveSync() {
    const archived = this.nativeArchivedSessionIds();
    if (archived.size === 0) return 0;
    const at = this.service.now();
    let changed = 0;
    for (const [executorId, executor] of [...this.executors.entries()]) {
      if (!executor || executor.kind !== 'session') continue;
      if (!archived.has(executor.sessionId)) continue;
      if (executorIsArchived(executor)) continue;
      const next = { ...executor, archived: true, archivedAt: at, updatedAt: at };
      await this.executors.put(executorId, next);
      await this.service.appendEvent(executor.taskId, 'archive', {
        actor: 'system',
        at,
        refId: executorId,
        text: `会话已在 DSH 归档，自动归档「${executor.label}」`,
      });
      changed += 1;
    }
    return changed;
  }

  /**
   * Attach one session (or a human) to a task.
   * @param {string} taskId - task.
   * @param {{sessionId?: string, kind?: 'session'|'human', label?: string, intent?: string,
   *   state?: string, personId?: string|null, note?: string}} input - mount request.
   * @returns {Promise<object>} the executor row.
   */
  async attach(taskId, input) {
    const task = this.service.requireTask(taskId);
    const kind = input?.kind === 'human' ? 'human' : 'session';
    const human = kind === 'human';
    const label = String(input?.label ?? '').trim();
    // A human is only a name on the task: an empty one would show as 未命名 and
    // be impossible to tell apart from another empty row.
    if (human && !label) throw new ApiError('invalid', '人要有名字');
    const sessionId = human ? null : needString(input, 'sessionId');
    if (!human) {
      for (const [, executor] of this.executors.entries()) {
        if (executor.taskId === taskId && executor.sessionId === sessionId) {
          throw new ApiError('duplicate', '这个会话已经在这件事上了');
        }
      }
    }
    // A human never runs: its mount is idle by construction, whatever was posted.
    const state = human ? 'idle' : (STATES.has(input?.state) ? input.state : 'idle');
    const at = this.service.now();
    const summary = human ? null : await this.summarize(sessionId);
    const manualLabel = human || label !== '';
    // A new mount on a natively archived DSH session starts archived, without
    // ever reaching back into DSH (issue #56).
    const archivedByWorkspace = !human && this.isNativelyArchived(sessionId);
    const record = {
      id: newId(),
      taskId,
      kind,
      sessionId,
      personId: null,
      label: human ? label : (label || labelFromTitle(summary?.title) || sessionId || '未命名'),
      /** Only a label derived from the session title follows later renames. */
      labelSource: manualLabel ? 'manual' : 'title',
      archived: archivedByWorkspace,
      archivedAt: archivedByWorkspace ? at : null,
      intent: String(input?.intent ?? '').trim(),
      state,
      note: typeof input?.note === 'string' ? input.note : '',
      orphaned: human ? false : !summary?.exists,
      lastActiveAt: human ? null : (summary?.updatedAt ?? null),
      createdAt: at,
      updatedAt: at,
    };
    await this.executors.put(record.id, record);
    await this.service.appendEvent(taskId, 'attach', {
      actor: 'human',
      at,
      refId: record.id,
      text: `添加「${record.label}」`,
    });
    if (archivedByWorkspace) {
      await this.service.appendEvent(taskId, 'archive', {
        actor: 'system',
        at,
        refId: record.id,
        text: `会话已在 DSH 归档，添加为已归档执行者`,
      });
    }
    void task;
    return record;
  }

  /**
   * Change one mount's label, intent, note, state, or executor archive flag.
   * Archiving/unarchiving is per mount and reversible; it never touches DSH.
   * A mount cannot be restored while its DSH session is still natively
   * archived (use the 取消归档并打开 flow first; issue #56 / #55).
   * @param {string} executorId - executor row id.
   * @param {{label?: string, intent?: string, note?: string, state?: string, archived?: boolean}} input - fields.
   * @returns {Promise<object>} the updated row.
   */
  async update(executorId, input) {
    const current = this.executors.get(executorId);
    if (!current) throw new ApiError('not-found', '执行者不存在');
    const at = this.service.now();
    const next = { ...current, updatedAt: at };
    if (input?.label !== undefined) {
      const label = String(input.label).trim();
      if (!label) throw new ApiError('invalid', '执行者名字不能为空');
      next.label = label;
      // An explicit edit pins the label: it must never be replaced by a title.
      next.labelSource = 'manual';
    }
    if (input?.intent !== undefined) next.intent = String(input.intent);
    if (input?.note !== undefined) next.note = String(input.note);
    if (input?.state !== undefined) {
      if (!STATES.has(input.state)) throw new ApiError('invalid', '未知执行者状态');
      next.state = input.state;
    }
    let archiveChange = null;
    if (input?.archived !== undefined) {
      if (current.kind === 'human') throw new ApiError('invalid', '人执行者不支持归档');
      const want = Boolean(input.archived);
      const was = executorIsArchived(current);
      if (want !== was) {
        if (!want && this.isNativelyArchived(current.sessionId)) {
          throw new ApiError('session-archived', '这个会话仍在 DSH 归档中，请先「取消归档并打开」');
        }
        next.archived = want;
        next.archivedAt = want ? at : null;
        archiveChange = want;
      } else {
        // Normalize old rows so the stored pair matches the effective state.
        next.archived = was;
        next.archivedAt = typeof current.archivedAt === 'number' ? current.archivedAt : null;
      }
    }
    await this.executors.put(executorId, next);
    if (archiveChange !== null) {
      await this.service.appendEvent(current.taskId, archiveChange ? 'archive' : 'unarchive', {
        actor: 'human',
        at,
        refId: executorId,
        text: `${archiveChange ? '归档' : '恢复'}「${next.label}」`,
      });
    }
    return next;
  }

  /**
   * Detach one mount. The session itself is untouched.
   * @param {string} executorId - executor row id.
   * @returns {Promise<{deleted: boolean}>} whether the row existed.
   */
  async detach(executorId) {
    const current = this.executors.get(executorId);
    if (!current) throw new ApiError('not-found', '执行者不存在');
    await this.executors.delete(executorId);
    await this.service.appendEvent(current.taskId, 'detach', {
      actor: 'human',
      refId: executorId,
      text: `移除「${current.label}」`,
    });
    return { deleted: true };
  }

  /**
   * The Host session list indexed by id, for read-time status derivation.
   *
   * `running` is a fact of the Host's live session list, not of a mount record:
   * a mounted session keeps reporting what it is doing right now without this
   * plugin writing anything. A read failure returns `null` so callers can fall
   * back to the persisted state instead of mistaking "unreadable" for "none
   * running" (docs/REQUIREMENT-v4.md §7).
   *
   * The browser request paths no longer call this per poll (issue #43): the
   * session bar and executor labels derive live state from the subscribed DSH
   * client session catalog + session-status table. The helper stays for the
   * host-side decoration API/tests.
   * @returns {Promise<Map<string, any>|null>} sessionId → list row; `null` when unreadable.
   */
  async liveSessions() {
    try {
      const sessions = await this.listLiveSessions();
      if (!Array.isArray(sessions)) return null;
      return new Map(sessions.map((session) => [session.sessionId, session]));
    } catch {
      return null;
    }
  }

  /**
   * One fresh bounded title observation, chunked and capped.
   *
   * Kept as the direct bounded reader (tests and callers that explicitly want
   * an awaited observation); request paths use {@link lookupLiveTitles} so a
   * slow log read never holds an HTTP response (issue #36). It obeys the same
   * caps — at most {@link TITLE_IDS_MAX} ids, {@link TITLE_READ_CHUNK} per
   * observation and the request's wall-clock budget (issues #8 / #21).
   * @param {string[]} sessionIds - ids whose Host list row carried no title.
   * @returns {Promise<Map<string, string>>} id → title for those that answered.
   */
  async readLiveTitles(sessionIds) {
    const wanted = [...new Set(sessionIds ?? [])]
      .filter((id) => typeof id === 'string' && id !== '')
      .slice(0, TITLE_IDS_MAX);
    const titles = new Map();
    if (wanted.length === 0) return titles;
    const deadline = Date.now() + this.titleBudgetMs;
    for (let index = 0; index < wanted.length; index += this.titleReadChunk) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const chunk = wanted.slice(index, index + this.titleReadChunk);
      let read;
      try {
        read = await this.readTitlesWithin(chunk, remaining);
      } catch {
        read = null;
      }
      if (!read) break;
      for (const [sessionId, title] of read) {
        if (typeof title === 'string' && title.trim() !== '') titles.set(sessionId, title);
      }
    }
    return titles;
  }

  /**
   * How long one cached live title stays fresh.
   * @param {{title?: string}} entry - cached live title entry.
   * @returns {number} freshness window in milliseconds.
   */
  liveTitleTtl(entry) {
    return entry?.title
      ? this.liveTitleCacheTtlMs
      : Math.min(this.liveTitleCacheTtlMs, TITLE_EMPTY_TTL_MS);
  }

  /**
   * Keep one title cache bounded: refresh insertion order on write, drop
   * expired entries when over the cap, then evict oldest entries until it fits.
   * @param {Map<string, {title: string, at: number}>} cache - cache to trim.
   * @param {number} at - current clock.
   * @param {(entry: {title: string, at: number}) => number} ttlOf - freshness window per entry.
   * @returns {void}
   */
  trimTitleCache(cache, at, ttlOf) {
    if (cache.size <= this.titleCacheMaxEntries) return;
    for (const [key, entry] of cache) {
      if (cache.size <= this.titleCacheMaxEntries) break;
      if (at - entry.at >= ttlOf(entry)) cache.delete(key);
    }
    while (cache.size > this.titleCacheMaxEntries) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
  }

  /**
   * Write one live title cache entry, keeping the cache bounded.
   * @param {string} sessionId - session id.
   * @param {string} title - folded title, or '' when none/unknown.
   * @param {number} [at] - observation time.
   * @returns {void}
   */
  setLiveTitleCache(sessionId, title, at = this.now()) {
    // Re-insert so the entry is the newest in insertion order.
    this.liveTitleCache.delete(sessionId);
    this.liveTitleCache.set(sessionId, { title, at });
    this.trimTitleCache(this.liveTitleCache, at, (entry) => this.liveTitleTtl(entry));
  }

  /**
   * Record ids whose title observation failed or ran out of budget. A known
   * title is kept (a stale display beats snapping back), and the attempt time
   * is refreshed so the next request backs off until the TTL instead of
   * starting another slow read immediately.
   * @param {string[]} sessionIds - ids that could not be read.
   * @param {number} [at] - attempt time.
   * @returns {void}
   */
  recordLiveTitleMiss(sessionIds, at = this.now()) {
    for (const sessionId of sessionIds) {
      const cached = this.liveTitleCache.get(sessionId);
      this.setLiveTitleCache(sessionId, cached?.title ?? '', at);
    }
  }

  /**
   * Cached live display titles for a set of sessions, without waiting.
   *
   * Returns fresh and stale cached values (a stale one is still better than
   * the add-time label while the refresh is in flight) and schedules a single
   * bounded background refresh for ids that are missing or expired. A
   * concurrent read of the same id shares that in-flight observation instead
   * of starting another (issue #36).
   * @param {string[]} sessionIds - ids whose Host list row carried no title.
   * @returns {Map<string, string>} sessionId → cached title (non-empty only).
   */
  lookupLiveTitles(sessionIds) {
    const now = this.now();
    const titles = new Map();
    const refresh = [];
    for (const sessionId of new Set(sessionIds ?? [])) {
      if (typeof sessionId !== 'string' || sessionId === '') continue;
      const cached = this.liveTitleCache.get(sessionId);
      if (cached) {
        if (cached.title) titles.set(sessionId, cached.title);
        if (now - cached.at < this.liveTitleTtl(cached)) continue;
      }
      if (!this.liveTitleInFlight.has(sessionId)) refresh.push(sessionId);
    }
    if (refresh.length > 0) this.scheduleLiveTitleRefresh(refresh.slice(0, TITLE_IDS_MAX));
    return titles;
  }

  /**
   * Queue ids for the one background refresh loop. Ids already queued or being
   * refreshed are skipped: every id is single-flight, and batches share the
   * same draining loop (one bounded observation at a time).
   * @param {string[]} sessionIds - ids to refresh.
   * @returns {void}
   */
  scheduleLiveTitleRefresh(sessionIds) {
    for (const sessionId of sessionIds) {
      if (typeof sessionId !== 'string' || sessionId === '') continue;
      if (this.liveTitleInFlight.has(sessionId) || this.liveTitleQueued.has(sessionId)) continue;
      this.liveTitleQueued.add(sessionId);
      this.liveTitleQueue.push(sessionId);
    }
    this.ensureLiveTitleDrain();
  }

  /**
   * Start the background drain loop when work is queued and none is running.
   * The loop itself is never awaited by a request: failures are swallowed and
   * the next poll retries after the cache TTL.
   * @returns {void}
   */
  ensureLiveTitleDrain() {
    if (this.liveTitleRefreshPromise || this.liveTitleQueue.length === 0) return;
    this.liveTitleRefreshPromise = (async () => {
      try {
        await this.drainLiveTitleQueue();
      } catch {
        /* a background refresh never fails a request */
      } finally {
        this.liveTitleRefreshPromise = null;
        // Ids queued as the loop ended must not sit unread.
        if (this.liveTitleQueue.length > 0) this.ensureLiveTitleDrain();
      }
    })();
  }

  /**
   * Drain queued ids in batches of at most {@link TITLE_IDS_MAX}, one batch at
   * a time. Each batch goes through {@link refreshLiveTitles}; ids added while
   * a batch runs wait for the next batch (still one read at a time).
   * @returns {Promise<void>} resolves when the current queue is empty.
   */
  async drainLiveTitleQueue() {
    while (this.liveTitleQueue.length > 0) {
      const batch = [];
      while (batch.length < TITLE_IDS_MAX && this.liveTitleQueue.length > 0) {
        const sessionId = this.liveTitleQueue.shift();
        this.liveTitleQueued.delete(sessionId);
        if (this.liveTitleInFlight.has(sessionId)) continue;
        batch.push(sessionId);
        this.liveTitleInFlight.add(sessionId);
      }
      if (batch.length === 0) break;
      try {
        await this.refreshLiveTitles(batch);
      } finally {
        for (const sessionId of batch) this.liveTitleInFlight.delete(sessionId);
      }
    }
  }

  /**
   * One bounded background title observation that fills the live cache.
   *
   * Obeys the same caps as every other title read: at most
   * {@link TITLE_IDS_MAX} ids per call, {@link TITLE_READ_CHUNK} sessions per
   * observation, the wall-clock budget, and an AbortSignal per chunk. A
   * successful observation records every requested id (an absent title is
   * cached as empty so it is not re-read on every poll); a failed or overdue
   * chunk records a backoff miss instead of clobbering a known title.
   * @param {string[]} sessionIds - ids to observe.
   * @returns {Promise<void>} resolves when the observation finished or stopped.
   */
  async refreshLiveTitles(sessionIds) {
    const wanted = [...new Set(sessionIds ?? [])]
      .filter((id) => typeof id === 'string' && id !== '')
      .slice(0, TITLE_IDS_MAX);
    if (wanted.length === 0) return;
    const deadline = Date.now() + this.titleBudgetMs;
    for (let index = 0; index < wanted.length; index += this.titleReadChunk) {
      const remaining = deadline - Date.now();
      const chunk = wanted.slice(index, index + this.titleReadChunk);
      if (remaining <= 0) {
        this.recordLiveTitleMiss(wanted.slice(index));
        return;
      }
      let read;
      try {
        read = await this.readTitlesWithin(chunk, remaining);
      } catch {
        read = null;
      }
      if (!read) {
        this.recordLiveTitleMiss(wanted.slice(index));
        return;
      }
      const at = this.now();
      for (const sessionId of chunk) {
        const title = read.get(sessionId);
        this.setLiveTitleCache(sessionId, typeof title === 'string' && title.trim() !== '' ? title : '', at);
      }
    }
  }

  /**
   * Wait for every queued/running background live-title refresh to settle.
   * Used by tests and shutdown paths; request handlers never call it.
   * @returns {Promise<void>} resolves once no refresh is in flight.
   */
  async waitForLiveTitleRefresh() {
    while (this.liveTitleRefreshPromise) await this.liveTitleRefreshPromise;
  }

  /**
   * Display names for a set of executor rows, derived at read time.
   *
   * An auto-labelled session executor follows the current Host session title
   * (`title`, else `displayTitle`, else the cached live title that a bounded
   * background refresh keeps up to date). A slow title read is never awaited
   * on this path: the stored or cached name is used now, and a later poll picks
   * up the new title (issue #36). A manual label is never changed. When the
   * live list is unreadable, the session is gone from it, or no usable title
   * arrives, the stored label is kept: a row never becomes empty or 「未命名」.
   * Nothing is written to storage.
   * @param {object[]} rows - executor (or bar) rows.
   * @param {Map<string, any>|null} live - sessionId → Host list row; null when unreadable.
   * @returns {Promise<Map<string, string>>} executor id → display label.
   */
  async displayLabels(rows, live) {
    const list = Array.isArray(rows) ? rows : [];
    const labels = new Map();
    for (const row of list) {
      if (!row || typeof row.id !== 'string') continue;
      if (typeof row.label === 'string') labels.set(row.id, row.label);
    }
    if (!(live instanceof Map) || list.length === 0) return labels;
    const titles = new Map();
    const missing = [];
    for (const row of list) {
      if (!row || typeof row.id !== 'string') continue;
      if (row.kind === 'human' || typeof row.sessionId !== 'string' || row.sessionId === '') continue;
      if (row.labelSource === 'manual') continue;
      const liveRow = live.get(row.sessionId);
      // Gone from the Host list (orphaned): keep the label it already had.
      if (!liveRow) continue;
      const title = titleFromSessionRow(liveRow);
      if (title) titles.set(row.sessionId, title);
      else if (!missing.includes(row.sessionId)) missing.push(row.sessionId);
    }
    if (missing.length) {
      const cached = this.lookupLiveTitles(missing);
      for (const [sessionId, title] of cached) if (!titles.has(sessionId)) titles.set(sessionId, title);
    }
    for (const row of list) {
      if (!row || typeof row.id !== 'string') continue;
      if (row.kind === 'human' || typeof row.sessionId !== 'string' || row.sessionId === '') continue;
      if (row.labelSource === 'manual') continue;
      const title = titles.get(row.sessionId) ?? '';
      if (!followsTitle(row, title, this.legacyTitleLabels)) continue;
      const folded = labelFromTitle(title);
      if (folded) labels.set(row.id, folded);
    }
    return labels;
  }

  /**
   * Copies of executor rows carrying their derived `displayLabel`; the
   * compatible `label` field carries the same display name so existing clients
   * follow a rename without knowing about the new field. Stored rows and old
   * events are untouched.
   *
   * Kept for host-side callers/tests; the browser board/task-detail routes
   * return stored facts and the client decorates labels from the subscribed DSH
   * catalog (issues #36 / #43), so page loads never await a session-list read.
   * @param {object[]} rows - executor rows.
   * @returns {Promise<object[]>} decorated copies.
   */
  async decorateExecutors(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const hasSession = list.some((row) => row && typeof row.sessionId === 'string' && row.sessionId !== '');
    const live = hasSession ? await this.liveSessions() : null;
    const labels = await this.displayLabels(list, live);
    return list.map((row) => {
      const label = labels.get(row?.id) ?? row?.label ?? '';
      return { ...row, label, displayLabel: label };
    });
  }

  /**
   * Copies of timeline events whose executor name reflects the latest label.
   * The stored `text` remains the historical fact (requirement: attach text is
   * not rewritten); `displayText` is the read-time view for the timeline.
   * @param {object[]} events - timeline events.
   * @param {Map<string, string>} labelsById - executor id → current display name.
   * @returns {object[]} decorated copies.
   */
  decorateEvents(events, labelsById = new Map()) {
    if (!Array.isArray(events)) return events;
    return events.map((event) => {
      if (!event || event.kind !== 'attach' || !event.refId) return event;
      const label = labelsById.get(event.refId);
      if (!label) return event;
      return { ...event, displayText: `添加「${label}」` };
    });
  }

  /**
   * One title read for a label that is written now: fresh (a title may have
   * just been generated), yet bounded so mounting a session cannot hang on a
   * slow corpus.
   * @param {string} sessionId - DSH session id.
   * @returns {Promise<string>} the title, or '' when there is none.
   */
  async readOneTitle(sessionId) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, this.titleBudgetMs);
    });
    try {
      const read = await Promise.race([this.titlesFor([sessionId], controller.signal), timeout]);
      return read?.get(sessionId) ?? '';
    } catch {
      return '';
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fold titles for one bounded batch of sessions.
   *
   * Every call has a hard id cap, folds at most `titleReadChunk` sessions per
   * observation and stops at its wall-clock budget: whatever landed before the
   * deadline is returned, the rest comes back as `pending`. A failed or
   * timed-out chunk is a row without a title, never a failed picker. Folded
   * results (including "no title") are cached for `titleCacheTtlMs`.
   * @param {string[]} sessionIds - ids to read.
   * @returns {Promise<{titles: Record<string, string>, pending: string[]}>} titles found, ids left unread.
   */
  async titles(sessionIds) {
    const wanted = [...new Set(sessionIds ?? [])].filter((id) => typeof id === 'string' && id !== '');
    if (wanted.length > TITLE_IDS_MAX) {
      throw new ApiError('invalid', `一次最多读 ${TITLE_IDS_MAX} 个会话标题`);
    }
    const titles = {};
    const pending = [];
    const now = this.now();
    const unread = [];
    for (const sessionId of wanted) {
      const cached = this.titleCache.get(sessionId);
      const ttl = cached?.title ? this.titleCacheTtlMs : Math.min(this.titleCacheTtlMs, TITLE_EMPTY_TTL_MS);
      if (cached && now - cached.at < ttl) {
        if (cached.title) titles[sessionId] = cached.title;
      } else {
        unread.push(sessionId);
      }
    }
    const deadline = Date.now() + this.titleBudgetMs;
    for (let index = 0; index < unread.length; index += this.titleReadChunk) {
      const chunk = unread.slice(index, index + this.titleReadChunk);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        pending.push(...unread.slice(index));
        break;
      }
      let read;
      try {
        read = await this.readTitlesWithin(chunk, remaining);
      } catch {
        read = null;
      }
      if (!read) {
        // The observation outlived its slice: leave these ids unread so a
        // later request can continue instead of pretending they have no title.
        pending.push(...unread.slice(index));
        break;
      }
      const at = this.now();
      for (const sessionId of chunk) {
        const title = read.get(sessionId) ?? '';
        this.titleCache.delete(sessionId);
        this.titleCache.set(sessionId, { title, at });
        if (title) titles[sessionId] = title;
      }
      this.trimTitleCache(this.titleCache, at, (entry) => (
        entry.title ? this.titleCacheTtlMs : Math.min(this.titleCacheTtlMs, TITLE_EMPTY_TTL_MS)
      ));
    }
    return { titles, pending };
  }

  /**
   * One title observation, bounded by a deadline. Aborting the read lets the
   * Host stop decompressing logs this request no longer needs.
   * @param {string[]} sessionIds - ids to read.
   * @param {number} budgetMs - milliseconds this observation may take.
   * @returns {Promise<Map<string, string>|null>} titles, or null at the deadline.
   */
  async readTitlesWithin(sessionIds, budgetMs) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(null);
      }, budgetMs);
    });
    try {
      return await Promise.race([this.titlesFor(sessionIds, controller.signal), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One session's title and activity. Prefer a title the Host list row itself
   * carries; older Hosts carry none, so fall back to the log-backed title read.
   * @param {string} sessionId - session.
   * @returns {Promise<{exists: boolean, title?: string, updatedAt?: number}>} the summary.
   */
  async summarize(sessionId) {
    try {
      const sessions = await this.listSessions();
      const found = sessions.find((session) => session.sessionId === sessionId);
      const title = titleFromSessionRow(found) || await this.readOneTitle(sessionId);
      if (!found) return { exists: false, title };
      return { exists: true, title, updatedAt: found.updatedAt };
    } catch {
      return { exists: true };
    }
  }

  /**
   * The registered workspaces in the one shape the page reads: id, title, path.
   *
   * Used by the session picker's workspace filter AND by 新建会话's target picker,
   * so both follow the same title/path rules. This reads the workspace registry
   * only — never the session list or its titles (issue #8: folding every session
   * title for a dropdown can OOM the host).
   * @returns {Array<{id: string, title: string, path: string}>} workspace rows.
   */
  workspaceList() {
    let workspaces;
    try {
      workspaces = this.listWorkspaces() ?? [];
    } catch (error) {
      throw new ApiError('workspaces-unavailable', `读不到工作区：${error?.message ?? error}`);
    }
    return workspaces.map((workspace) => ({
      id: workspace.id,
      // A workspace without a title is named by its path's basename, then its id:
      // a bare uuid in a picker is useless.
      title: workspace.title || String(workspace.path ?? '').split(/[\\/]/).filter(Boolean).at(-1) || workspace.id,
      path: workspace.path ?? '',
    }));
  }

  /**
   * Sessions a person may mount, each with what the picker needs to be usable.
   *
   * The read is deliberately metadata-only: folding every session title is a
   * persisted-log read per title, which on a 200+ session home made one picker
   * open wait 20–40 s (issue #21). Rows carry whatever the Host list itself
   * knows; the page paints them at once and fills missing titles through the
   * bounded `/sessions/titles` read. `titlesPending` says whether any row is
   * still without one.
   *
   * Subagent sessions (DSH `origin: 'subagent'`, or any row carrying a parent)
   * are **left out**: they are the anonymous "未命名会话" noise — a subagent is a
   * tool call of a session, not an executor. A mounted subagent is not offered
   * either; detaching is the only thing to do with it.
   *
   * Rows carry `displayTitle` (when the Host list provides DSH's own human
   * label: durable title, else the workspace basename, else the id) so nothing
   * shows up as a bare uuid, and the result is ordered newest activity first.
   * @param {string} [taskId] - task whose attachments are marked.
   * @returns {Promise<{sessions: Array<object>, workspaces: Array<object>, titlesPending: boolean}>} picker rows, workspace list, title state.
   */
  async workspaceSessions(taskId) {
    // Reading the picker is also an executor read: catch up one-way DSH
    // archive propagation before the rows are built (issue #56).
    await this.syncWorkspaceArchives();
    let sessions = [];
    try {
      sessions = await this.listSessions();
    } catch (error) {
      throw new ApiError('sessions-unavailable', `读不到会话列表：${error?.message ?? error}`);
    }
    // The filter rows and 新建会话's target rows are the same workspace records.
    const workspaceList = this.workspaceList();
    const attached = new Set();
    for (const [, executor] of this.executors.entries()) {
      if (executor.sessionId && (!taskId || executor.taskId === taskId)) attached.add(executor.sessionId);
    }
    const byPath = new Map(workspaceList.map((workspace) => [workspace.path, workspace]));
    /**
     * The workspace a cwd belongs to: an exact match, else the deepest registered
     * path that is a parent of it (a session opened in a subdirectory). A cwd
     * outside every workspace keeps its own path as the label.
     */
    const workspaceOf = (cwd) => {
      if (!cwd) return undefined;
      const exact = byPath.get(cwd);
      if (exact) return exact;
      let best;
      for (const workspace of workspaceList) {
        if (!workspace.path) continue;
        if (cwd === workspace.path || cwd.startsWith(`${workspace.path}/`)) {
          if (!best || workspace.path.length > best.path.length) best = workspace;
        }
      }
      return best;
    };
    /** A cwd that belongs to no workspace, shortened to its last two segments. */
    const shortPath = (cwd) => {
      if (!cwd) return '';
      const parts = String(cwd).split(/[\\/]/).filter(Boolean);
      if (parts.length <= 2) return `/${parts.join('/')}`;
      return `…/${parts.slice(-2).join('/')}`;
    };
    const rows = sessions
      // A subagent session is never a mount: a parent id or the DSH origin says so.
      .filter((session) => !session.parentId && session.origin !== 'subagent')
      .map((session) => {
        // The list may already carry a durable title or DSH's display label
        // (newer Hosts do, DSH 0.4 in `projections.values.title`); otherwise
        // the page fills it from its session catalog and from `/sessions/titles`.
        // Never fold it here.
        const title = titleFromSessionRow(session);
        const cwd = session.cwd ?? '';
        const workspace = workspaceOf(cwd);
        return {
          sessionId: session.sessionId,
          // DSH's own label (never a bare uuid), then the folded title later.
          title,
          displayTitle: session.displayTitle ?? '',
          running: session.running,
          blank: session.blank,
          updatedAt: session.updatedAt,
          cwd: cwd || null,
          workspaceId: workspace?.id ?? null,
          // A workspace title when the cwd belongs to one (a parent directory
          // counts: cwd /home/zzz under workspace /home/zzz/gg-workspace is NOT a
          // member, but /home/zzz/gg-workspace/sub is). A cwd outside every
          // workspace is labelled with its own shortened path, tagged so the UI
          // can say "不在工作区里" instead of pretending it belongs somewhere.
          workspace: workspace?.title || shortPath(cwd),
          outsideWorkspaces: !workspace,
          workspacePath: cwd || '',
          attachedHere: attached.has(session.sessionId),
        };
      })
      .sort((left, right) => right.updatedAt - left.updatedAt);
    return { sessions: rows, workspaces: workspaceList, titlesPending: rows.some((row) => !row.title) };
  }
}
