/**
 * dsh-goal-graph — browser half.
 *
 * The whole body runs inside the module factory: loading this script only
 * registers the factory. A bundle that threw at load time is reported by the
 * module system as "loaded without registering".
 */
window.__ModuleLoader__.load({
  id: '@local/goal-attention-focus',
  factory(require) {
    /** @type {any} */
    let React;
    /** @type {(type: any, props?: any, ...children: any[]) => any} */
    let h;

    React = require('react');
    h = React.createElement;
    /** Live client services captured by `apply`. */
    const services = { uiWorkspace: null, layout: null, sessions: null, sessionStatus: null, uiSession: null, workspaces: null };

    const PAGE_KEY = 'goal-graph';
    const API = 'goal-graph/api';

    // ---------------------------------------------------------------------------
    // API client
    // ---------------------------------------------------------------------------

    /**
     * One JSON call against the host half.
     * @param {string} path - API path after `/goal-graph/api`.
     * @param {string} [method] - HTTP method.
     * @param {any} [body] - JSON body.
     * @param {{signal?: AbortSignal}} [options] - transport controls (a deadline).
     * @returns {Promise<any>} the `data` field.
     */
    async function call(path, method = 'GET', body, options = {}) {
      const response = await fetch(new URL(`${API}${path}`, document.baseURI), {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: options.signal,
      });
      const json = await response.json().catch(() => null);
      if (!response.ok || !json?.ok) {
        const error = new Error(json?.message || `HTTP ${response.status}`);
        error.code = json?.error ?? 'http';
        error.details = json;
        throw error;
      }
      return json.data;
    }

    /**
     * One GET with a deadline. A background read (title fill, metadata refresh)
     * must never leave a dialog waiting forever; the caller treats a timeout as
     * "no answer this time", not as a fatal error.
     * @param {string} path - API path after `/goal-graph/api`.
     * @param {number} timeoutMs - maximum wait.
     * @returns {Promise<any>} the `data` field.
     */
    async function getWithin(path, timeoutMs) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await call(path, 'GET', undefined, { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    }

    /** How many ids one `/sessions/titles` background read may carry. */
    const TITLE_CHUNK = 40;
    /** A title-fill request's own wait; the host also caps its folding at 4 s. */
    const TITLE_WAIT_MS = 5000;
    /** The metadata read is normally instant; this only bounds a hung host. */
    const PICKER_WAIT_MS = 5000;
    /** A retried id is not asked again after this many attempts. */
    const TITLE_ATTEMPTS = 2;
    /** Picker row caches kept per page (one per task the dialog was opened for). */
    const PICKER_CACHE_LIMIT = 12;
    /** How long a mounted session's fallback title (when the client catalog has
     * none) is reused: the same bounded title reader/caps as the picker (#36). */
    const MOUNTED_TITLE_TTL_MS = 5 * 60_000;
    /** An empty/missing title is retried sooner, like the host's title cache. */
    const MOUNTED_TITLE_EMPTY_TTL_MS = 60_000;
    /** Longest label kept from a session title (mirrors host/executors.mjs). */
    const LABEL_FROM_TITLE = 24;
    /**
     * Fallback refresh for plugin-owned bar data (receipts, declared states,
     * mounts). DSH live status (running/unread/failed) is subscribed directly
     * from the client catalog + status table, so this is not a status poll and
     * never reads the Host session list (issue #43).
     */
    const BAR_PLUGIN_REFRESH_MS = 30_000;
    /** How long 取消归档并打开 waits for DSH's archive snapshot to drop the session. */
    const ARCHIVE_UPDATE_TIMEOUT_MS = 5000;

    // ---------------------------------------------------------------------------
    // Small view helpers
    // ---------------------------------------------------------------------------

    const STATUS_LABEL = { todo: '未开始', doing: '进行中', done: '已完成', dropped: '已关闭' };
    /** The four primary session states, in display priority order. */
    const SESSION_GROUP_ORDER = ['pending', 'running', 'unread', 'idle'];
    /** Labels by primary group; failed is the red variant of 未读, not a fifth group. */
    const SESSION_GROUP_LABEL = { pending: '待确认', running: '进行中', unread: '未读', idle: '空闲' };
    /** One session's inline state label (failed is 未读's red variant, shown as 失败). */
    const SESSION_STATE_LABEL = {
      pending: '待确认', running: '进行中', failed: '失败', unread: '未读', idle: '空闲',
    };
    /** Tooltip composition order: the same priority the four states use. */
    const SESSION_STATE_ORDER = ['pending', 'running', 'failed', 'unread', 'idle'];
    /** Only these pending interaction kinds light 待确认 (same as DSH / dsh-better-workspace). */
    const SESSION_PENDING_KINDS = new Set(['approval', 'plan-review', 'question']);

    /**
     * One `useSyncExternalStore` subscription over an optional DSH client
     * service. The service may be absent (a profile without that package),
     * appear later, or be replaced on plugin reload; listeners always mirror the
     * live service, and the last unsubscribe tears its subscription down.
     * @param {{resolve: () => any, fallback: any, map?: (value: any) => any}} config - service resolver, fallback snapshot and optional mapper.
     * @returns {{subscribe: Function, getSnapshot: Function, serviceChanged: Function}} store helpers.
     */
    function createServiceSubscription({ resolve, fallback, map }) {
      const listeners = new Set();
      let subscribed = null;
      let unsubscribe = null;

      const notify = () => {
        for (const listener of [...listeners]) {
          try { listener(); } catch { /* one listener must not stop the rest */ }
        }
      };

      function sync() {
        const service = resolve() ?? null;
        if (service === subscribed) return;
        const previous = unsubscribe;
        unsubscribe = null;
        subscribed = service;
        if (typeof previous === 'function') {
          try { previous(); } catch { /* the old service is gone */ }
        }
        if (service && typeof service.subscribe === 'function') {
          try {
            unsubscribe = service.subscribe(notify);
          } catch {
            unsubscribe = null;
          }
        }
      }

      function subscribe(listener) {
        listeners.add(listener);
        sync();
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) {
            const off = unsubscribe;
            unsubscribe = null;
            subscribed = null;
            if (typeof off === 'function') {
              try { off(); } catch { /* already disposed */ }
            }
          }
        };
      }

      function getSnapshot() {
        const service = resolve();
        if (!service || typeof service.getSnapshot !== 'function') return fallback;
        try {
          const value = service.getSnapshot();
          return map ? map(value) : (value ?? fallback);
        } catch {
          return fallback;
        }
      }

      function serviceChanged() {
        sync();
        notify();
      }

      return { subscribe, getSnapshot, serviceChanged };
    }

    /** A stable empty snapshot while the optional DSH workspaces service is absent. */
    const EMPTY_ARCHIVED_SESSION_IDS = Object.freeze([]);

    /**
     * The archive snapshot source exposed by DSH's optional `workspaces` service.
     * WorkspaceController puts the Host-authoritative Workspace state (including
     * `archivedSessionIds`) on `workspaces.list`; a bare snapshot service is
     * tolerated for compatibility.
     * @param {any} workspaces - optional DSH client `workspaces` service.
     * @returns {{getSnapshot: Function, subscribe: Function}|null} snapshot source.
     */
    function archivedSessionSourceOf(workspaces) {
      if (!workspaces) return null;
      const source = workspaces.list ?? workspaces;
      return source && typeof source.getSnapshot === 'function' && typeof source.subscribe === 'function'
        ? source
        : null;
    }

    /**
     * Extract DSH's native archived session ids from one Workspace snapshot.
     * Reusable archive-state reader: executor-level archive is never inferred.
     * @param {any} snapshot - Workspace snapshot from `workspaces.list`.
     * @returns {readonly string[]} archived session ids (stable when unchanged).
     */
    function archivedSessionIdsOf(snapshot) {
      const ids = snapshot?.archivedSessionIds;
      return Array.isArray(ids) ? ids : EMPTY_ARCHIVED_SESSION_IDS;
    }

    /**
     * Whether one DSH session is natively archived.
     * @param {string} sessionId - DSH session id.
     * @param {readonly string[]} archivedSessionIds - current DSH archive set.
     * @returns {boolean} true when DSH reports the session archived.
     */
    function isSessionArchived(sessionId, archivedSessionIds) {
      return typeof sessionId === 'string' && sessionId !== ''
        && Array.isArray(archivedSessionIds)
        && archivedSessionIds.includes(sessionId);
    }

    /**
     * Whether one mount row is executor-archived for its task (issue #56).
     * Accepts either the boolean flag or the persisted archive timestamp; a
     * row written before the field existed is active. This is a plugin fact,
     * never inferred from DSH's native session archive.
     * @param {any} executor - mount / bar / snapshot row.
     * @returns {boolean} true when this mount is archived.
     */
    function isExecutorArchived(executor) {
      if (!executor || typeof executor !== 'object') return false;
      return executor.archived === true || typeof executor.archivedAt === 'number';
    }

    /**
     * Read DSH's native archived session ids directly from the optional service.
     * @param {any} [workspaces] - service; defaults to the captured live one.
     * @returns {readonly string[]} archived session ids.
     */
    function readArchivedSessionIds(workspaces = services.workspaces) {
      const source = archivedSessionSourceOf(workspaces);
      if (!source) return EMPTY_ARCHIVED_SESSION_IDS;
      try {
        return archivedSessionIdsOf(source.getSnapshot());
      } catch {
        return EMPTY_ARCHIVED_SESSION_IDS;
      }
    }

    const archivedSessionsStore = createServiceSubscription({
      resolve: () => archivedSessionSourceOf(services.workspaces),
      fallback: EMPTY_ARCHIVED_SESSION_IDS,
      map: archivedSessionIdsOf,
    });
    const subscribeArchivedSessions = archivedSessionsStore.subscribe;
    const getArchivedSessionIdsSnapshot = archivedSessionsStore.getSnapshot;
    const archivedSessionsServiceChanged = archivedSessionsStore.serviceChanged;

    /** A stable empty snapshot while the optional DSH status table is absent. */
    const EMPTY_SESSION_STATUS = new Map();
    const sessionStatusStore = createServiceSubscription({
      resolve: () => services.sessionStatus ?? null,
      fallback: EMPTY_SESSION_STATUS,
    });
    const subscribeSessionStatus = sessionStatusStore.subscribe;
    const getSessionStatusSnapshot = sessionStatusStore.getSnapshot;
    const sessionStatusServiceChanged = sessionStatusStore.serviceChanged;

    /** One session's DSH status row, if the optional service knows it. */
    function sessionStatusOf(sessionId, statusBySession) {
      if (!sessionId || !statusBySession || typeof statusBySession.get !== 'function') return null;
      try {
        return statusBySession.get(sessionId) ?? null;
      } catch {
        return null;
      }
    }

    /** A stable empty snapshot while the optional DSH session catalog is absent. */
    const EMPTY_SESSION_CATALOG = { ids: [], byId: {}, phase: 'pending', projectionsBySession: {} };
    const sessionCatalogStore = createServiceSubscription({
      resolve: () => services.sessions?.list ?? null,
      fallback: EMPTY_SESSION_CATALOG,
    });
    const subscribeSessionCatalog = sessionCatalogStore.subscribe;
    const getSessionCatalogSnapshot = sessionCatalogStore.getSnapshot;
    const sessionCatalogServiceChanged = sessionCatalogStore.serviceChanged;

    /** Whether a client catalog snapshot carries authoritative membership. */
    function sessionCatalogReady(catalog) {
      if (!catalog || catalog === EMPTY_SESSION_CATALOG) return false;
      if (catalog.phase === 'ready') return true;
      return Boolean(catalog.byId && Object.keys(catalog.byId).length > 0);
    }

    /**
     * Count one session's running direct subagent children with the same rule
     * as DSH's Workspace tree: `projectionsBySession[parentId].values
     * .subagentCatalog` names the direct children, and a child runs when its
     * status row's `running` is true, falling back to its catalog summary's
     * `running`. Missing, not-ready or malformed catalog/projection data is 0.
     * @param {string} sessionId - parent DSH session id.
     * @param {Map<string, any>|null} statusBySession - `uiSession:sessionStatus` snapshot.
     * @param {object|null} catalog - DSH client session catalog snapshot.
     * @param {boolean} [readyOverride] - precomputed catalog readiness.
     * @returns {number} running direct child count.
     */
    function dshRunningSubagentCount(sessionId, statusBySession, catalog, readyOverride) {
      if (typeof sessionId !== 'string' || sessionId === '') return 0;
      const catalogObj = catalog && catalog !== EMPTY_SESSION_CATALOG ? catalog : null;
      if (!catalogObj) return 0;
      const ready = typeof readyOverride === 'boolean'
        ? readyOverride
        : Boolean(sessionCatalogReady(catalogObj));
      if (!ready) return 0;
      try {
        const projections = catalogObj.projectionsBySession;
        if (!projections || typeof projections !== 'object') return 0;
        const projection = projections[sessionId];
        if (!projection || typeof projection !== 'object') return 0;
        const values = projection.values;
        if (!values || typeof values !== 'object') return 0;
        const children = values.subagentCatalog;
        if (!Array.isArray(children)) return 0;
        const byId = catalogObj.byId && typeof catalogObj.byId === 'object' ? catalogObj.byId : null;
        let count = 0;
        for (const child of children) {
          if (!child || typeof child !== 'object') continue;
          const childId = typeof child.id === 'string' && child.id !== '' ? child.id : null;
          if (!childId) continue;
          const childStatus = sessionStatusOf(childId, statusBySession);
          const childSummary = byId ? byId[childId] : null;
          const catalogRunning = childSummary && typeof childSummary === 'object'
            ? childSummary.running
            : undefined;
          const running = childStatus && typeof childStatus === 'object'
            ? (childStatus.running ?? catalogRunning)
            : catalogRunning;
          if (running === true) count += 1;
        }
        return count;
      } catch {
        return 0;
      }
    }

    /**
     * The DSH status row that decides one session's primary state: the
     * subscribed `uiSession:sessionStatus` row when present, otherwise the
     * client session catalog's running bit (the only live field it carries),
     * plus any running direct subagent child (the Workspace tree rule; only
     * the running bit is lifted, never a child's pending/unread/failed).
     * Receipts and executor-declared waiting/failed never enter this input.
     * @param {string} sessionId - DSH session id.
     * @param {Map<string, any>|null} statusBySession - `uiSession:sessionStatus` snapshot.
     * @param {object|null} catalog - DSH client session catalog snapshot.
     * @param {boolean} [readyOverride] - precomputed catalog readiness.
     * @returns {any} a status-like object, or null when DSH knows nothing.
     */
    function dshSessionStatus(sessionId, statusBySession, catalog, readyOverride) {
      if (typeof sessionId !== 'string' || sessionId === '') return null;
      const catalogObj = catalog && catalog !== EMPTY_SESSION_CATALOG ? catalog : null;
      const ready = typeof readyOverride === 'boolean'
        ? readyOverride
        : Boolean(catalogObj && sessionCatalogReady(catalogObj));
      const summary = ready ? catalogObj?.byId?.[sessionId] : null;
      const status = sessionStatusOf(sessionId, statusBySession);
      const ownRunning = status && status.running !== undefined && status.running !== null
        ? status.running === true
        : Boolean(summary && summary.running === true);
      const childRunning = dshRunningSubagentCount(sessionId, statusBySession, catalogObj, ready) > 0;
      const running = ownRunning || childRunning;
      if (status) {
        if (status.running === undefined && summary && typeof summary.running === 'boolean') {
          return { ...status, running: summary.running === true || childRunning };
        }
        if (running && status.running !== true) return { ...status, running: true };
        return status;
      }
      if (running) return { running: true };
      return null;
    }

    /**
     * One DSH session's primary state, the single rule shared by the main
     * session bar, today list, task drawer, dependency chain and the sidebar
     * card: 待确认 (only approval / plan-review / question) → 进行中 (the
     * session itself or a direct subagent child is running) → 失败 (unread
     * failure, the red variant of 未读) → 未读 → 空闲.
     * Receipts and declared waiting/failed never decide this state.
     * @param {any} status - DSH status row or absent.
     * @returns {'pending'|'running'|'failed'|'unread'|'idle'} primary state.
     */
    function sessionPrimaryState(status) {
      if (!status || typeof status !== 'object') return 'idle';
      const pending = status.pendingInteraction;
      const kind = typeof pending === 'string' ? pending : (pending && typeof pending === 'object' ? pending.kind : undefined);
      if (SESSION_PENDING_KINDS.has(kind)) return 'pending';
      if (status.running === true) return 'running';
      if (status.completionUnread === true && status.completionFailed === true) return 'failed';
      if (status.completionUnread === true) return 'unread';
      return 'idle';
    }

    /** The four-group bucket one primary state belongs to (failed → 未读). */
    function sessionStateGroup(state) {
      return state === 'failed' ? 'unread' : (SESSION_GROUP_ORDER.includes(state) ? state : 'idle');
    }

    /** The user-facing label of one primary state (failed is shown as 失败). */
    function sessionStateLabel(state) {
      return SESSION_STATE_LABEL[state] ?? SESSION_STATE_LABEL.idle;
    }

    /** The dot class for one primary state. */
    function sessionStateDot(state) {
      if (state === 'pending') return 'pending';
      if (state === 'running') return 'doing';
      if (state === 'failed') return 'failed';
      if (state === 'unread') return 'unread';
      return 'done';
    }

    /**
     * The current main-view session id, read from DSH's `uiSession.adapter.current`
     * binding source (the same "当前会话" the shell renders). Optional: a profile
     * without that adapter simply has no 当前 marker.
     */
    function currentSessionSource() {
      const source = services.uiSession?.adapter?.current ?? null;
      return source && typeof source.subscribe === 'function' && typeof source.getSnapshot === 'function'
        ? source : null;
    }

    const currentSessionStore = createServiceSubscription({
      resolve: currentSessionSource,
      fallback: null,
      map: (value) => {
        const id = value?.props?.sessionId ?? value?.key ?? null;
        return typeof id === 'string' && id !== '' ? id : null;
      },
    });
    const subscribeCurrentSession = currentSessionStore.subscribe;
    const getCurrentSessionIdSnapshot = currentSessionStore.getSnapshot;
    const uiSessionServiceChanged = currentSessionStore.serviceChanged;

    /**
     * A mount label derived from a session title: first sentence, clipped.
     * Mirrors the host's fold so client-derived labels match stored ones (#27/#36).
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
     * The real durable title carried by one DSH client session summary.
     * `displayTitle` is deliberately not a fallback: DSH fills it with a
     * workspace basename or the bare id when no title exists, and those are not
     * titles (issue #36).
     * @param {any} summary - one `sessions.list` summary row.
     * @returns {string} the title, or '' when the summary carries none.
     */
    function titleFromCatalogSummary(summary) {
      if (!summary || typeof summary !== 'object') return '';
      const title = typeof summary.title === 'string' ? summary.title.trim() : '';
      if (title) return title;
      const projected = summary.projectionValues?.title;
      const projectionTitle = typeof projected === 'string' ? projected.trim() : '';
      if (projectionTitle) return projectionTitle;
      return '';
    }

    /** Legacy rows (no labelSource) already recognised as title-derived. */
    const inferredTitleLabels = new Set();

    /**
     * Whether an executor's label should follow the session's current title.
     * The same rule the host used: `labelSource` is authoritative, and legacy
     * rows only follow when unmistakably derived from their title (#27).
     */
    function followsTitle(executor, currentTitle) {
      if (!executor || executor.kind !== 'session' || typeof executor.sessionId !== 'string' || executor.sessionId === '') return false;
      if (executor.labelSource === 'manual') return false;
      if (executor.labelSource === 'title') return true;
      if (inferredTitleLabels.has(executor.id)) return true;
      if (!executor.label || executor.label === executor.sessionId || executor.label === '未命名') {
        inferredTitleLabels.add(executor.id);
        return true;
      }
      const folded = labelFromTitle(currentTitle);
      if (folded && executor.label === folded) {
        inferredTitleLabels.add(executor.id);
        return true;
      }
      return false;
    }

    /**
     * Read one fallback title from the bounded client title cache.
     * @param {Map<string, any>|null|undefined} titleCache - sessionId → `{title, at}`.
     * @param {string} sessionId - session id.
     * @returns {string} title, or ''.
     */
    function cachedTitleOf(titleCache, sessionId) {
      if (!titleCache || typeof titleCache.get !== 'function') return '';
      const entry = titleCache.get(sessionId);
      if (typeof entry === 'string') return entry.trim();
      return typeof entry?.title === 'string' ? entry.title.trim() : '';
    }

    /**
     * The current display label of one executor/mount row, derived at read time
     * from the subscribed DSH client session catalog (or the bounded title-cache
     * fallback when the catalog carries no title). Manual labels never change;
     * an orphaned session, unknown catalog and missing title keep the stored
     * label (#27/#36/#43).
     * @param {object} executor - stored executor/bar row.
     * @param {object|null} catalog - DSH client session catalog snapshot.
     * @param {Map<string, any>|null} titleCache - fallback title cache.
     * @param {boolean} [readyOverride] - precomputed catalog readiness.
     * @returns {string} the label to display.
     */
    function clientDisplayLabel(executor, catalog, titleCache, readyOverride) {
      if (!executor || executor.kind === 'human') return executor?.label ?? '';
      const sessionId = executor.sessionId;
      if (typeof sessionId !== 'string' || sessionId === '') return executor.label ?? '';
      if (executor.labelSource === 'manual') return executor.label ?? '';
      const ready = typeof readyOverride === 'boolean'
        ? readyOverride
        : Boolean(catalog && sessionCatalogReady(catalog));
      const summary = ready ? catalog?.byId?.[sessionId] : null;
      if (ready && !summary) return executor.label ?? '';
      let title = titleFromCatalogSummary(summary);
      if (!title) title = cachedTitleOf(titleCache, sessionId);
      if (!title) return executor.label ?? '';
      if (!followsTitle(executor, title)) return executor.label ?? '';
      const folded = labelFromTitle(title);
      return folded || (executor.label ?? '');
    }

    /**
     * Resolve the plugin-owned bar rows with the subscribed DSH live state.
     * Primary groups come from the shared four-state rule
     * (`sessionPrimaryState`): 待确认 → 进行中 → 未读 → 空闲; failed unread is a
     * red variant inside 未读. Receipts and executor-declared waiting/failed
     * never change the group. Running/existence comes from the DSH client
     * session catalog (status table's running bit preferred when present);
     * labels follow catalog titles at read time, manual labels stay pinned.
     * Receipt-only rows stay in a separate `receipts` list, outside the four
     * groups and counts.
     * @param {any} bar - `/sessionbar` response (plugin rows + receipt-only rows).
     * @param {object|null} catalog - DSH client session catalog snapshot.
     * @param {Map<string, any>|null} statusBySession - DSH client status table.
     * @param {Map<string, any>|null} titleCache - bounded fallback titles.
     * @returns {any} a new bar with live groups/counts/labels and receipts.
     */
    function resolveSessionBar(bar, catalog, statusBySession, titleCache) {
      if (!bar || typeof bar !== 'object') return bar;
      const catalogObj = catalog && catalog !== EMPTY_SESSION_CATALOG ? catalog : null;
      const ready = Boolean(catalogObj && sessionCatalogReady(catalogObj));
      const groups = { pending: [], running: [], unread: [], idle: [] };
      const sourceRows = Array.isArray(bar.rows) ? bar.rows : [];
      for (const source of sourceRows) {
        if (!source || typeof source !== 'object') continue;
        const row = { ...source };
        // Executor archive is per mount and never changes the row's real DSH
        // four-state group; normalize rows that only carry archivedAt (#56).
        row.archived = isExecutorArchived(source);
        row.archivedAt = row.archived && typeof source.archivedAt === 'number' ? source.archivedAt : null;
        const isSession = typeof row.sessionId === 'string' && row.sessionId !== '';
        if (isSession) {
          const summary = ready ? catalogObj.byId?.[row.sessionId] : undefined;
          const status = sessionStatusOf(row.sessionId, statusBySession);
          if (ready) {
            row.liveExists = summary !== undefined;
            if (summary !== undefined) {
              row.liveRunning = status && status.running !== undefined
                ? status.running === true
                : summary.running === true;
            } else {
              row.liveRunning = false;
            }
          } else if (typeof row.liveRunning === 'boolean') {
            // A host response that already carried live state (older host /
            // compatibility): keep it rather than trusting a status default.
            if (typeof row.liveExists !== 'boolean') row.liveExists = true;
          } else if (status && status.running !== undefined) {
            row.liveExists = true;
            row.liveRunning = status.running === true;
          } else {
            row.liveRunning = null;
          }
          const label = clientDisplayLabel(row, catalogObj, titleCache, ready);
          if (label) {
            row.label = label;
            row.displayLabel = label;
          }
        }
        const dshStatus = dshSessionStatus(row.sessionId, statusBySession, catalogObj, ready)
          ?? (typeof row.liveRunning === 'boolean' ? { running: row.liveRunning } : null);
        const state = sessionPrimaryState(dshStatus);
        groups[sessionStateGroup(state)].push({ ...row, sessionState: state });
      }
      for (const group of SESSION_GROUP_ORDER) {
        groups[group].sort((left, right) => (
          (right.lastActiveAt ?? right.createdAt ?? 0) - (left.lastActiveAt ?? left.createdAt ?? 0)
        ));
      }
      const counts = Object.fromEntries(SESSION_GROUP_ORDER.map((group) => [group, groups[group].length]));
      const receipts = (Array.isArray(bar.receipts) ? bar.receipts : [])
        .filter((row) => row && typeof row === 'object')
        .map((row) => ({ ...row }))
        .sort((left, right) => (
          (right.lastActiveAt ?? right.createdAt ?? 0) - (left.lastActiveAt ?? left.createdAt ?? 0)
        ));
      return { ...bar, groups, counts, receipts };
    }

    /**
     * One session executor's primary state from the shared DSH rule. Declared
     * waiting/failed and receipts never influence it.
     * @param {object} executor - stored executor row.
     * @param {Map<string, any>|null} statusBySession - DSH client status table.
     * @param {object|null} catalog - DSH client session catalog snapshot.
     * @returns {'pending'|'running'|'failed'|'unread'|'idle'} primary state.
     */
    function sessionStateOfExecutor(executor, statusBySession, catalog) {
      if (!executor || executor.kind === 'human') return 'idle';
      return sessionPrimaryState(dshSessionStatus(executor.sessionId, statusBySession, catalog));
    }

    /**
     * One add-executor candidate row's primary state (issue #64): the same
     * shared live rule as the main session bar, today list, drawer, chain and
     * sidebar card (`dshSessionStatus` + `sessionPrimaryState`, including a
     * running direct subagent child) whenever DSH knows the session (catalog
     * summary/projection or a status row). With no live DSH data — missing
     * services, a not-ready catalog, or a session in neither the catalog nor
     * the status table — it keeps the Host `/sessions` row's `running`
     * fallback as 进行中 / 空闲, never inventing another state.
     * @param {any} session - `/sessions` picker row.
     * @param {Map<string, any>|null} statusBySession - DSH client status table.
     * @param {object|null} catalog - DSH client session catalog snapshot.
     * @returns {'pending'|'running'|'failed'|'unread'|'idle'} primary state.
     */
    function pickerSessionState(session, statusBySession, catalog) {
      const sessionId = typeof session?.sessionId === 'string' ? session.sessionId : '';
      const catalogObj = catalog && catalog !== EMPTY_SESSION_CATALOG ? catalog : null;
      const ready = Boolean(catalogObj && sessionCatalogReady(catalogObj));
      const live = sessionId ? dshSessionStatus(sessionId, statusBySession, catalogObj, ready) : null;
      let hasLive = Boolean(live);
      if (!hasLive && sessionId && ready) {
        const byId = catalogObj.byId;
        const projections = catalogObj.projectionsBySession;
        hasLive = Boolean(
          (byId && typeof byId === 'object' && Object.prototype.hasOwnProperty.call(byId, sessionId))
          || (projections && typeof projections === 'object' && Object.prototype.hasOwnProperty.call(projections, sessionId)),
        );
      }
      if (hasLive) return sessionPrimaryState(live);
      return session?.running ? 'running' : 'idle';
    }

    /**
     * Executor id → primary state for every session executor (humans excluded).
     * @param {object[]} executors - display executors.
     * @param {Map<string, any>|null} statusBySession - DSH client status table.
     * @param {object|null} catalog - DSH client session catalog snapshot.
     * @returns {Map<string, string>} primary state by executor id.
     */
    function execStatesOf(executors, statusBySession, catalog) {
      const map = new Map();
      for (const executor of executors ?? []) {
        if (!executor || executor.kind === 'human') continue;
        map.set(executor.id, sessionStateOfExecutor(executor, statusBySession, catalog));
      }
      return map;
    }

    /**
     * Copies of timeline events whose executor name reflects the latest label.
     * The stored `text` remains the history; `displayText` is the read-time
     * view derived from the client catalog labels (issue #36 / #43).
     * @param {any[]} events - timeline events.
     * @param {Map<string, string>} labelsById - executor id → current display name.
     * @returns {any[]} decorated copies.
     */
    function decorateClientEvents(events, labelsById) {
      if (!Array.isArray(events)) return events;
      return events.map((event) => {
        if (!event || event.kind !== 'attach' || !event.refId) return event;
        const label = labelsById?.get?.(event.refId);
        if (!label) return event;
        return { ...event, displayText: `添加「${label}」` };
      });
    }

    // ---------------------------------------------------------------------------
    // 侧栏底部「今日任务」card model (issue #46)
    // ---------------------------------------------------------------------------

    /** The task-row aggregate badge labels. */
    const TODAY_AGG_LABEL = {
      pending: '待确认', unread: '未读', running: '进行中', advance: '待推进',
      done: '已完成', dropped: '已关闭',
    };
    const TODAY_AGG_TERMINAL = new Set(['done', 'dropped']);

    /**
     * The outer aggregate state of one task (issue #46 / #56).
     * Terminal task status wins first: `done` → 已完成, `dropped` → 已关闭,
     * without looking at sessions. Otherwise only active (non-archived) session
     * executors count: 待确认 (count) → 未读 (unread+failed count, failed flag
     * for the red tint) → 进行中 (all active sessions running, at least one, no
     * count) → 待推进 (otherwise; also when every executor is archived or none
     * exists).
     * @param {Array<{status?: string, archived?: boolean, archivedAt?: number|null}|string>} sessions - task session rows.
     * @param {string|null} [taskStatus] - task.status; terminal wins over sessions.
     * @returns {{status: string, count: number|null, failed: boolean, counts: object, total: number, tooltip: string}} aggregate.
     */
    function taskAggregateState(sessions, taskStatus) {
      const counts = { pending: 0, running: 0, failed: 0, unread: 0, idle: 0 };
      const list = Array.isArray(sessions) ? sessions : [];
      if (TODAY_AGG_TERMINAL.has(taskStatus)) {
        return {
          status: taskStatus,
          count: null,
          failed: false,
          counts,
          total: 0,
          tooltip: taskStatus === 'done' ? '任务已完成' : '任务已关闭',
        };
      }
      let archivedCount = 0;
      for (const row of list) {
        if (typeof row !== 'string' && isExecutorArchived(row)) {
          archivedCount += 1;
          continue;
        }
        const status = typeof row === 'string' ? row : row?.status;
        if (status && Object.prototype.hasOwnProperty.call(counts, status)) counts[status] += 1;
        else counts.idle += 1;
      }
      const total = list.length - archivedCount;
      const parts = [];
      for (const key of SESSION_STATE_ORDER) {
        if (counts[key] > 0) parts.push(`${sessionStateLabel(key)} ${counts[key]}`);
      }
      const tooltip = total === 0
        ? (archivedCount > 0 ? '会话都已归档' : '暂无会话')
        : parts.join(' · ');
      if (counts.pending > 0) {
        return { status: 'pending', count: counts.pending, failed: false, counts, total, tooltip };
      }
      const results = counts.unread + counts.failed;
      if (results > 0) {
        return { status: 'unread', count: results, failed: counts.failed > 0, counts, total, tooltip };
      }
      if (total > 0 && counts.running === total) {
        return { status: 'running', count: null, failed: false, counts, total, tooltip };
      }
      return { status: 'advance', count: null, failed: false, counts, total, tooltip };
    }

    /**
     * The title shown for one associated session in the popover: the DSH catalog
     * title when the executor's label follows the session title (#27/#43), the
     * manual label pinned as-is, else the stored label / id.
     * @param {any} executor - snapshot executor row.
     * @param {any} summary - DSH catalog summary for that session, if any.
     * @param {string} sessionId - DSH session id.
     * @returns {string} session title.
     */
    function todaySessionTitle(executor, summary, sessionId) {
      const catalogTitle = titleFromCatalogSummary(summary);
      if (catalogTitle && followsTitle(executor, catalogTitle)) return catalogTitle;
      const label = typeof executor?.displayLabel === 'string' && executor.displayLabel.trim()
        ? executor.displayLabel.trim()
        : (typeof executor?.label === 'string' ? executor.label.trim() : '');
      if (label) return label;
      if (catalogTitle) return catalogTitle;
      return sessionId || '会话';
    }

    /**
     * Build the sidebar card model from the plugin snapshot + the subscribed DSH
     * session catalog / status table. Today's order is kept; only `kind:'session'`
     * executors with a session id are associated sessions (humans are excluded).
     * The primary state uses the same shared rule as the main session bar.
     * @param {{data?: any, catalog?: any, statusBySession?: any}} input - raw inputs.
     * @returns {{tasks: object[], count: number, counts: Record<string, number>}} model.
     */
    function buildTodayCardModel({ data, catalog, statusBySession } = {}) {
      const rawTasks = Array.isArray(data?.tasks) ? data.tasks : [];
      const catalogObj = catalog && catalog !== EMPTY_SESSION_CATALOG ? catalog : null;
      const ready = Boolean(catalogObj && sessionCatalogReady(catalogObj));
      const byId = ready && catalogObj.byId && typeof catalogObj.byId === 'object' ? catalogObj.byId : {};
      const tasks = [];
      for (const raw of rawTasks) {
        if (!raw || typeof raw.taskId !== 'string' || raw.taskId === '') continue;
        const sessions = [];
        for (const executor of Array.isArray(raw.executors) ? raw.executors : []) {
          if (!executor || executor.kind !== 'session') continue;
          const sessionId = typeof executor.sessionId === 'string' ? executor.sessionId : '';
          if (!sessionId) continue;
          const summary = byId[sessionId];
          const archived = isExecutorArchived(executor);
          sessions.push({
            key: `${raw.taskId}:${executor.id ?? sessionId}:${sessions.length}`,
            executorId: executor.id ?? null,
            sessionId,
            archived,
            archivedAt: archived && typeof executor.archivedAt === 'number' ? executor.archivedAt : null,
            status: sessionPrimaryState(dshSessionStatus(sessionId, statusBySession, catalogObj, ready)),
            title: todaySessionTitle(executor, summary, sessionId),
          });
        }
        const status = typeof raw.status === 'string' ? raw.status : null;
        tasks.push({
          taskId: raw.taskId,
          title: typeof raw.title === 'string' ? raw.title : '',
          status,
          sessions,
          // Archived rows stay in the model but never decide or count in the
          // task's outer badge (#56); the popover hides them (#63). Terminal
          // tasks ignore them.
          aggregate: taskAggregateState(sessions, status),
        });
      }
      // Existing four counters stay the card's summary shape; terminal tasks
      // (done/dropped) never light the rail dot and are simply not counted there.
      const counts = { pending: 0, unread: 0, running: 0, advance: 0 };
      for (const task of tasks) {
        const key = task.aggregate.status;
        if (Object.prototype.hasOwnProperty.call(counts, key)) counts[key] += 1;
      }
      return { tasks, count: tasks.length, counts };
    }

    /**
     * Host snapshot store for the card: today's tasks + session mounts, refreshed
     * on mount, on main-line refresh (`invalidateTodayCard`), and on window
     * focus/visibility — never on a timer (issue #46: no new host polling).
     */
    const todayCardStore = {
      snapshot: { status: 'idle', data: null, error: null },
      listeners: new Set(),
      seq: 0,
      busy: false,
      queued: false,
    };

    function subscribeTodayCard(listener) {
      todayCardStore.listeners.add(listener);
      return () => { todayCardStore.listeners.delete(listener); };
    }

    function getTodayCardSnapshot() {
      return todayCardStore.snapshot;
    }

    function setTodayCardSnapshot(next) {
      todayCardStore.snapshot = next;
      for (const listener of [...todayCardStore.listeners]) {
        try { listener(); } catch { /* one listener must not stop the rest */ }
      }
    }

    /** Read `/sidebar-today` once; concurrent requests coalesce into one retry. */
    function refreshTodayCardSnapshot() {
      const store = todayCardStore;
      if (store.busy) { store.queued = true; return; }
      store.busy = true;
      const seq = ++store.seq;
      const current = store.snapshot;
      if (current.status === 'idle') setTodayCardSnapshot({ ...current, status: 'loading' });
      getWithin('/sidebar-today', 5000).then((data) => {
        if (seq !== store.seq) return;
        setTodayCardSnapshot({ status: 'ready', data, error: null });
      }).catch((cause) => {
        if (seq !== store.seq) return;
        const previous = store.snapshot;
        setTodayCardSnapshot({
          status: previous.data ? 'ready' : 'error',
          data: previous.data ?? null,
          error: previous.data ? null : String(cause?.message ?? cause),
        });
      }).finally(() => {
        store.busy = false;
        if (store.queued) {
          store.queued = false;
          if (store.listeners.size > 0) refreshTodayCardSnapshot();
        }
      });
    }

    /** Called after a main-line write/refresh: the card re-reads the snapshot. */
    function invalidateTodayCard() {
      if (todayCardStore.listeners.size === 0) return;
      refreshTodayCardSnapshot();
    }

    /**
     * Open one DSH session directly through the shell's navigation path.
     * Callers must have checked native archive state first.
     * @param {string} sessionId - DSH session id.
     * @returns {boolean} whether uiWorkspace.openSession ran without throwing.
     */
    function openSessionDirect(sessionId) {
      try {
        if (services.uiWorkspace && typeof services.uiWorkspace.openSession === 'function') {
          services.uiWorkspace.openSession(sessionId);
          return true;
        }
      } catch {
        /* service unavailable */
      }
      return false;
    }

    /**
     * The one protected open decision shared by every plugin entry.
     * Not archived (or no `workspaces` service): open exactly as before.
     * Archived: never call openSession (DSH would clear the selection to a blank
     * session); report `archived` so the UI shows the explicit archived notice.
     * @param {string} sessionId - DSH session id.
     * @returns {'opened'|'archived'|'unavailable'|'ignored'} outcome.
     */
    function openSessionOutcome(sessionId) {
      if (!sessionId) return 'ignored';
      if (isSessionArchived(sessionId, getArchivedSessionIdsSnapshot())) return 'archived';
      return openSessionDirect(sessionId) ? 'opened' : 'unavailable';
    }

    /** Open one DSH session; archived sessions are intercepted (returns false). */
    function openSessionById(sessionId) {
      return openSessionOutcome(sessionId) === 'opened';
    }

    /**
     * Wait until DSH's archive snapshot no longer lists `sessionId`, using the
     * subscribed archive store (no polling). Resolves immediately when already
     * unarchived; rejects when the snapshot does not update in time.
     * @param {string} sessionId - session id to wait for.
     * @param {number} [timeoutMs] - bounded wait.
     * @returns {Promise<void>} settles once the session leaves the archive set.
     */
    function waitForSessionUnarchived(sessionId, timeoutMs = ARCHIVE_UPDATE_TIMEOUT_MS) {
      if (!isSessionArchived(sessionId, getArchivedSessionIdsSnapshot())) return Promise.resolve();
      return new Promise((resolve, reject) => {
        let settled = false;
        let unsubscribe = null;
        let timer = null;
        const finish = (error) => {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          if (typeof unsubscribe === 'function') {
            try { unsubscribe(); } catch { /* already disposed */ }
          }
          if (error) reject(error); else resolve();
        };
        const check = () => {
          if (!isSessionArchived(sessionId, getArchivedSessionIdsSnapshot())) finish(null);
        };
        timer = setTimeout(() => finish(new Error('取消归档后 DSH 归档列表没有更新，请稍后重试。')), timeoutMs);
        unsubscribe = subscribeArchivedSessions(check);
        // Cover a snapshot change between the first read and subscription.
        check();
      });
    }

    /**
     * Unarchive one natively archived session, wait for DSH's archive snapshot
     * to drop it, then open that same original session. Any failure throws and
     * never calls openSession, so the UI can show a visible error without
     * falling into a blank session.
     * @param {string} sessionId - archived DSH session id.
     * @param {{timeoutMs?: number}} [options] - wait bound.
     * @returns {Promise<void>} resolves after openSession is called.
     */
    async function unarchiveAndOpenSession(sessionId, options = {}) {
      const uiWorkspace = services.uiWorkspace;
      if (!uiWorkspace || typeof uiWorkspace.unarchiveSession !== 'function') {
        throw new Error('当前环境无法取消归档会话；会话本身没有被改动。');
      }
      if (typeof uiWorkspace.openSession !== 'function') {
        throw new Error('当前环境打不开会话；会话本身没有被改动。');
      }
      await uiWorkspace.unarchiveSession(sessionId);
      await waitForSessionUnarchived(sessionId, options.timeoutMs ?? ARCHIVE_UPDATE_TIMEOUT_MS);
      if (isSessionArchived(sessionId, getArchivedSessionIdsSnapshot())) {
        throw new Error('取消归档后 DSH 归档列表没有更新，请稍后重试。');
      }
      uiWorkspace.openSession(sessionId);
    }

    /**
     * Derive the visible archived-session notice from the live archive snapshot.
     * State and button follow `archivedSessionIds` changes without polling.
     * @param {{sessionId: string, phase?: 'idle'|'unarchiving'|'error', error?: string|null}|null} prompt - open prompt state.
     * @param {readonly string[]} archivedSessionIds - current DSH archive set.
     * @returns {any|null} view model, or null when no notice is open.
     */
    function archivedSessionPromptView(prompt, archivedSessionIds) {
      if (!prompt || typeof prompt.sessionId !== 'string' || prompt.sessionId === '') return null;
      const archived = isSessionArchived(prompt.sessionId, archivedSessionIds);
      const busy = prompt.phase === 'unarchiving';
      return {
        sessionId: prompt.sessionId,
        archived,
        busy,
        title: archived ? '会话已归档' : '会话已取消归档',
        message: archived
          ? '这个会话已在 DSH 工作区中归档，暂时无法直接打开。取消归档后会打开原会话。'
          : '这个会话已不再归档，可以直接打开。',
        actionLabel: busy ? '正在取消归档…' : archived ? '取消归档并打开' : '打开会话',
        actionDisabled: busy,
        error: prompt.error ?? null,
      };
    }

    /** Why a row is offered in the candidate block (HANDOFF §5.1: every candidate says why). */
    const CAND_WHY = { carry: '昨天没做完', unlocked: '刚解锁', stale: '3 天没推' };
    const EVENT_LABEL = {
      created: '建立', status: '状态', close: '关闭', attach: '执行者', detach: '执行者', delegate: '新建会话',
      archive: '执行者', unarchive: '执行者',
      log: '记一笔', answer: '回答', accept: '接受', reject: '打回', receipt: '回执', park: '暂停',
      unpark: '恢复', focus_add: '加入今天', note: '备注',
    };
    /** Today's view modes. `null` means no graph is open. */
    const TABS = [
      { id: 'today', label: '今日', icon: 'today' },
      { id: 'tree', label: '结构树', icon: 'tree' },
      { id: 'deps', label: '依赖', icon: 'graph' },
      { id: 'inbox', label: '收集箱', icon: 'inbox' },
    ];

    /** `HH:MM` of one instant, for the timeline (day is printed separately). */
    const fmtClock = (at) => {
      if (!at) return '';
      const d = new Date(typeof at === 'number' ? at : `${at}T00:00:00`);
      if (Number.isNaN(d.getTime())) return '';
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };

    const fmtTime = (at) => {
      if (!at) return '';
      const diff = Date.now() - at;
      if (diff < 60_000) return '刚刚';
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
      return `${Math.floor(diff / 86_400_000)} 天前`;
    };

    /**
     * Sibling order of one parent.
     * @param {any[]} tasks - every task of the graph.
     * @param {string|null} parentId - parent, null for roots.
     * @returns {any[]} children sorted by sortKey.
     */
    function childrenOf(tasks, parentId) {
      return tasks
        .filter((task) => task.parentId === parentId)
        .sort((left, right) => (left.sortKey < right.sortKey ? -1 : left.sortKey > right.sortKey ? 1 : 0));
    }

    /**
     * Leaf progress of a subtree: done leaves over countable leaves.
     * @param {any[]} tasks - every task of the graph.
     * @param {string} id - subtree root.
     * @returns {{done: number, total: number}} leaf counters.
     */
    function progressOf(tasks, id) {
      const kids = childrenOf(tasks, id);
      if (kids.length === 0) {
        const self = tasks.find((task) => task.id === id);
        return { done: self?.status === 'done' ? 1 : 0, total: self?.status === 'dropped' ? 0 : 1 };
      }
      return kids.reduce((sum, kid) => {
        const part = progressOf(tasks, kid.id);
        return { done: sum.done + part.done, total: sum.total + part.total };
      }, { done: 0, total: 0 });
    }

    /** Path text for a task: graph / parent / task. */
    function pathText(graph, tasks, task) {
      if (!task) return '';
      const chain = [];
      let cursor = task.parentId;
      const guard = new Set([task.id]);
      while (cursor && !guard.has(cursor)) {
        guard.add(cursor);
        const parent = tasks.find((candidate) => candidate.id === cursor);
        if (!parent) break;
        chain.unshift(parent.title);
        cursor = parent.parentId;
      }
      return [graph?.name, ...chain, task.title].filter(Boolean).join(' / ');
    }

    /**
     * Whether a task is blocked: it waits on a `depends` upstream that is not done.
     * @param {any[]} links - graph links.
     * @param {any[]} tasks - graph tasks.
     * @param {string} id - task id.
     * @returns {boolean} blocked.
     */
    function isBlocked(links, tasks, id) {
      return links.some((link) => link.kind === 'depends' && link.fromTaskId === id
        && tasks.some((candidate) => candidate.id === link.toTaskId && candidate.status !== 'done'));
    }

    /**
     * Direct child counts of a task (never the whole subtree): `total` counts
     * every direct child; `open` excludes done and dropped direct children.
     * @param {any[]} tasks - every task of the graph.
     * @param {string} id - parent task id.
     * @returns {{total: number, open: number}} the two counters.
     */
    function childCounts(tasks, id) {
      const kids = tasks.filter((task) => task.parentId === id);
      return {
        total: kids.length,
        open: kids.filter((task) => task.status !== 'done' && task.status !== 'dropped').length,
      };
    }

    /**
     * Whether a task is a container (it has at least one direct child).
     * Parent-child is vertical decomposition, never dependency.
     * @param {any[]} tasks - every task of the graph.
     * @param {string} id - task id.
     * @returns {boolean} container?
     */
    function isContainer(tasks, id) {
      return tasks.some((task) => task.parentId === id);
    }

    /**
     * All `depends` upstream tasks of one task, in link order.
     * @param {any[]} links - graph links.
     * @param {any[]} tasks - graph tasks.
     * @param {string} id - task id.
     * @returns {any[]} upstream tasks.
     */
    function upstreamTasks(links, tasks, id) {
      return links
        .filter((link) => link.kind === 'depends' && link.fromTaskId === id)
        .map((link) => tasks.find((candidate) => candidate.id === link.toTaskId))
        .filter(Boolean);
    }

    /** The unfinished (`status !== 'done'`) `depends` upstream tasks of one task. */
    function pendingUpstream(links, tasks, id) {
      return upstreamTasks(links, tasks, id).filter((task) => task.status !== 'done');
    }

    /**
     * The nearest parked ancestor of a task (or the task itself), with how long
     * the branch has been paused.
     * @param {any[]} tasks - every task the page holds (graph + inbox + today).
     * @param {string} id - task id.
     * @returns {{task: any, days: number}|undefined} park info.
     */
    function parkedAncestor(tasks, id) {
      const chain = [tasks.find((task) => task.id === id)];
      let cursor = chain[0]?.parentId;
      const guard = new Set([id]);
      while (cursor && !guard.has(cursor)) {
        guard.add(cursor);
        const parent = tasks.find((candidate) => candidate.id === cursor);
        if (!parent) break;
        chain.push(parent);
        cursor = parent.parentId;
      }
      const parked = chain.reverse().find((task) => task?.parkedAt);
      return parked ? { task: parked, days: Math.max(1, Math.round((Date.now() - parked.parkedAt) / 86_400_000)) } : undefined;
    }

    /** Tasks that live in today but are not done: candidates for the picker. */
    function pickableTasks(tasks) {
      return tasks
        .filter((task) => task.status !== 'done' && task.status !== 'dropped' && !parkedAncestor(tasks, task.id))
        .sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : -1));
    }

    /**
     * The latest unjudged receipt of a task, derived exactly as the host does:
     * the newest `receipt` event newer than `reviewedAt`. The drawer needs it to
     * render 判断; the board already carries the events, so no second read.
     * @param {any} task - the task.
     * @param {any[]} taskEvents - that task's events, any order.
     * @returns {any} the receipt event, or null.
     */
    function pendingReceipt(task, taskEvents) {
      if (!task || !Array.isArray(taskEvents)) return null;
      const reviewedAt = task.reviewedAt ?? 0;
      let newest = null;
      for (const event of taskEvents) {
        if (event.kind !== 'receipt' || event.at <= reviewedAt) continue;
        if (!newest || event.at > newest.at) newest = event;
      }
      return newest;
    }

    /**
     * Today's candidates (HANDOFF §5.1): the rows the page offers with a reason.
     * Only three kinds, only tasks that can actually be worked on today, and
     * nothing already in today. The list is a suggestion; the person presses ＋.
     * @param {any[]} tasks - every open task the page holds.
     * @param {any[]} links - the graph's links, for 刚解锁.
     * @param {{rows: any[], yesterday?: string[]}} today - today's rows and yesterday's task ids.
     * @returns {Array<{task: any, why: string}>} candidates, in that order.
     */
    function candidatesOf(tasks, links, today) {
      const inToday = new Set(today.rows.map((row) => row.taskId));
      const yesterday = new Set(today.yesterday ?? []);
      const seen = new Set();
      const out = [];
      const add = (task, why) => {
        if (!task || seen.has(task.id) || inToday.has(task.id)) return;
        if (task.status === 'done' || task.status === 'dropped') return;
        if (parkedAncestor(tasks, task.id)) return;
        seen.add(task.id);
        out.push({ task, why });
      };
      // 昨天没做完: carried over, still open.
      for (const task of tasks) if (yesterday.has(task.id)) add(task, 'carry');
      // 刚解锁: every upstream is done and this one has never been pushed.
      for (const task of tasks) {
        if (task.status !== 'todo') continue;
        const upstream = links.filter((link) => link.kind === 'depends' && link.fromTaskId === task.id);
        const unlocked = upstream.length > 0 && upstream.every((link) => {
          const target = tasks.find((candidate) => candidate.id === link.toTaskId);
          return !target || target.status === 'done';
        });
        if (unlocked && !(task.touchDays > 0)) add(task, 'unlocked');
      }
      // 3 天没推: started, not touched for three days.
      for (const task of tasks) {
        if (task.status !== 'doing') continue;
        const last = task.lastTouchedAt ?? task.updatedAt;
        if (Date.now() - last > 3 * 86_400_000) add(task, 'stale');
      }
      return out;
    }

    // ---------------------------------------------------------------------------
    // Styles (theme tokens only; every class is prefixed gg-)
    // ---------------------------------------------------------------------------

    const CSS = `
    /* ---- shell ---------------------------------------------------------- */
    .gg-page{height:100%;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);-webkit-font-smoothing:antialiased}
    .gg-page *{box-sizing:border-box}
    /* The header paints over the page; its graph menu (z-index 40) is lifted by
       this stacking context, so an open list lies above the page below it. */
    .gg-bar{position:relative;z-index:2;display:flex;align-items:center;gap:12px;height:56px;flex:none;padding:0 20px;border-bottom:1px solid var(--dsw-alias-border-l2);min-width:0;background:var(--dsw-alias-bg-base)}
    .gg-brand{display:flex;align-items:center;gap:8px;flex:none;margin-right:4px;color:var(--dsw-alias-label-primary)}
    .gg-brand svg{color:var(--dsw-alias-state-business-primary)}
    .gg-title{font:var(--dsw-font-s-strong-14);margin:0;white-space:nowrap;letter-spacing:.01em}
    .gg-tabs{display:flex;gap:4px;align-items:center;flex:none;padding:3px;border-radius:12px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}
    .gg-tab{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border-radius:9px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer;white-space:nowrap;transition:background .15s,color .15s}
    .gg-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
    .gg-tab[aria-selected="true"]{background:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:var(--dsw-shadow-lv1)}
    .gg-tab .gg-ico{color:currentColor;opacity:.8}
    .gg-count{display:inline-block;min-width:16px;height:16px;padding:0 5px;border-radius:8px;background:var(--dsw-alias-bg-layer-3);font-size:0;line-height:16px;font-variant-numeric:tabular-nums}
    .gg-tab .gg-count::after{content:attr(data-count);font-size:10px;color:var(--dsw-alias-label-secondary)}
    .gg-tab[aria-selected="true"] .gg-count{background:var(--dsw-alias-state-business-tertiary)}
    .gg-tab[aria-selected="true"] .gg-count::after{color:var(--dsw-alias-state-business-primary)}
    .gg-bar-sessions .gg-count{font-size:10px;color:var(--dsw-alias-label-secondary);text-align:center}
    /* Graph picker: one chip for the open graph, the rest behind a menu. */
    .gg-graphs{position:relative;flex:none}
    .gg-graphs-btn{display:inline-flex;align-items:center;gap:6px;max-width:280px;height:30px;padding:0 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer}
    .gg-graphs-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
    .gg-graphs-btn[aria-expanded="true"]{border-color:var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
    .gg-graphs-btn .gg-cur{max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-weight:500}
    .gg-menu.collapsed{display:none}
    .gg-menu{position:absolute;left:0;top:calc(100% + 6px);z-index:40;min-width:240px;max-width:360px;max-height:60vh;overflow:auto;padding:6px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-elevation-prominent)}
    .gg-menu-h{display:flex;align-items:center;gap:6px;padding:6px 8px 4px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
    /* The graph list keeps role=tab for keyboard/ARIA; the painted chip style wins. */
    .gg-graph-tabs{display:flex;flex-direction:column;gap:2px;overflow:visible}
    .gg-graph-tab{display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 8px;border-radius:8px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer;white-space:nowrap;text-align:left}
    .gg-graph-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
    .gg-graph-tab[aria-current="true"]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);font-weight:500}
    .gg-graph-tab .gg-gn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
    .gg-graph-tab .gg-gm{font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
    .gg-graph-tab .gg-gm:empty::after{content:attr(data-time)}
    .gg-newgraph{display:flex;gap:6px;align-items:center;flex:none}
    .gg-newgraph .gg-input{width:148px;height:30px;background:transparent;border-color:var(--dsw-alias-border-l2)}
    .gg-newgraph .gg-input{flex:1}
    /* Phone-only disclosure for the 建图 box; desktop keeps the box inline. */
    .gg-newgraph-toggle{display:none}
    .gg-spacer{flex:1}
    /* ---- controls ------------------------------------------------------- */
    .gg-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 12px;border-radius:9px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);font:inherit;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,box-shadow .15s}
    .gg-btn:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l4)}
    .gg-btn:active{background:var(--dsw-alias-interactive-bg-active)}
    .gg-btn:disabled{opacity:.45;cursor:default}
    .gg-btn:disabled:hover{background:var(--dsw-alias-button-elevated-fill);border-color:var(--dsw-alias-border-l3)}
    .gg-btn.primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-on-color);border-color:transparent;font-weight:500;box-shadow:var(--dsw-shadow-lv1)}
    .gg-btn.primary:hover{background:var(--dsw-alias-button-primary-hover)}
    .gg-btn.primary:disabled:hover{background:var(--dsw-alias-button-primary-fill)}
    .gg-btn.tiny{height:26px;padding:0 9px;font-size:12px;border-radius:8px}
    .gg-btn.ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
    .gg-btn.ghost:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);border-color:transparent}
    .gg-btn.danger:hover{color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover-danger)}
    .gg-btn.block{width:100%}
    .gg-ico{width:16px;height:16px;flex:none;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;vertical-align:-3px}
    .gg-ico.sm{width:14px;height:14px}
    .gg-input{height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;min-width:0;box-sizing:border-box}
    .gg-input:hover{border-color:var(--dsw-alias-border-l4)}
    .gg-input::placeholder{color:var(--dsw-alias-label-tertiary)}
    .gg-input:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);outline-offset:-1px}
    textarea.gg-input{height:auto;padding:8px 10px;min-height:64px;resize:vertical;line-height:1.5}
    :where(.gg-btn,.gg-tab,.gg-row,.gg-srow,.gg-dep-node,.gg-dep-item,.gg-day-main,.gg-cand-add,.gg-link):focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);outline-offset:1px}
    /* ---- layout --------------------------------------------------------- */
    .gg-body{display:flex;flex:1;min-height:0}
    .gg-main{flex:1;min-width:0;overflow:auto;padding:20px 28px 40px;display:flex;flex-direction:column}
    .gg-main>*{flex:none}
    .gg-side{width:360px;flex:none;border-left:1px solid var(--dsw-alias-border-l2);overflow:auto;padding:16px 16px 32px;background:var(--dsw-alias-bg-base)}
    .gg-side.empty{color:var(--dsw-alias-label-tertiary)}
    .gg-shell{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0}
    .gg-head{display:flex;align-items:flex-end;gap:10px;margin:0 0 18px;min-width:0}
    .gg-head .gg-h2{font:var(--dsw-font-m-18);letter-spacing:-.01em}
    .gg-head .gg-sub{color:var(--dsw-alias-label-tertiary);font-size:12px;padding-bottom:2px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gg-h2{margin:0;font:var(--dsw-font-s-strong-14);color:var(--dsw-alias-label-primary)}
    .gg-sec{display:flex;align-items:center;gap:8px;margin:0 0 10px;color:var(--dsw-alias-label-secondary);font-size:12px}
    .gg-dim{color:var(--dsw-alias-label-tertiary)}
    .gg-error{display:flex;align-items:center;gap:10px;margin:12px 28px 0;padding:10px 14px;border-radius:10px;font-size:12px;color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-state-error-secondary);border:1px solid var(--dsw-alias-state-error-primary)}
    .gg-error .gg-btn{margin-left:auto;flex:none}
    /* ---- status --------------------------------------------------------- */
    .gg-dot{width:8px;height:8px;border-radius:50%;flex:none;display:inline-block}
    .gg-dot.todo{border:1.5px solid var(--dsw-alias-label-tertiary);background:transparent}
    .gg-dot.pending{border:1.5px solid var(--dsw-alias-state-warn-primary);background:transparent}
    .gg-dot.failed{background:var(--dsw-alias-state-error-primary);box-shadow:0 0 0 3px var(--dsw-alias-state-error-secondary)}
    .gg-dot.receipt{border:1.5px dashed var(--dsw-alias-label-tertiary);background:transparent}
    .gg-dot.doing{background:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 3px var(--dsw-alias-state-business-tertiary)}
    .gg-dot.done{background:var(--dsw-alias-state-success-primary)}
    .gg-dot.unread{background:var(--dsw-alias-state-warn-primary);box-shadow:0 0 0 3px var(--dsw-alias-state-warn-tertiary)}
    .gg-dot.dropped{background:var(--dsw-alias-border-l4)}
    .gg-tag{display:inline-flex;align-items:center;gap:4px;font-size:11px;padding:0 7px;height:20px;line-height:18px;border-radius:20px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);white-space:nowrap;background:var(--dsw-alias-bg-base)}
    .gg-tag.rank{color:var(--dsw-alias-state-business-primary);border-color:currentColor;background:var(--dsw-alias-state-business-tertiary);font-weight:500}
    .gg-tag.warn{color:var(--dsw-alias-state-warn-label);border-color:var(--dsw-alias-state-warn-tertiary);background:var(--dsw-alias-state-warn-secondary)}
    .gg-tag.unread{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-state-warn-primary);border-style:dashed;background:var(--dsw-alias-state-warn-tertiary);font-weight:500}
    .gg-tag.failed{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);border-style:solid;background:var(--dsw-alias-state-error-secondary);font-weight:500}
    .gg-tag.lock{color:var(--dsw-alias-label-tertiary);border-style:dashed}
    .gg-tag.combo{color:var(--dsw-alias-state-warn-label);border-color:var(--dsw-alias-state-warn-tertiary);background:var(--dsw-alias-state-warn-secondary)}
    .gg-tag.archived{color:var(--dsw-alias-label-tertiary);border-style:dashed;background:var(--dsw-alias-bg-base)}
    .gg-tag.unlocked{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-secondary);background:var(--dsw-alias-state-success-secondary)}
    .gg-tag .gg-ico{width:12px;height:12px}
    /* "deeper than the visible indent" hint, printed on phones only. */
    .gg-deep{display:none}
    /* ---- empty states & tips ------------------------------------------- */
    .gg-empty{display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;padding:48px 24px;border-radius:var(--dsw-radius-lg);border:1px dashed var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
    .gg-empty .gg-ei{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-tertiary);box-shadow:var(--dsw-shadow-lv1)}
    .gg-empty .gg-et{font:var(--dsw-font-s-strong-14);color:var(--dsw-alias-label-primary)}
    .gg-empty .gg-ed{font-size:12px;color:var(--dsw-alias-label-tertiary);max-width:420px;line-height:1.6}
    .gg-empty .gg-ea{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:4px}
    /* First run: the empty state asks for the graph name right here. */
    .gg-firstgraph{display:flex;gap:8px;align-items:center;width:min(420px,100%)}
    .gg-firstgraph .gg-input{flex:1;height:32px;text-align:center}
    .gg-empty.compact{padding:22px 16px;gap:6px}
    .gg-tip{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0 0 16px;padding:10px 14px;border-radius:12px;font-size:12px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1)}
    .gg-tip b{color:var(--dsw-alias-label-primary);font-weight:600}
    .gg-tip .gg-ico{color:var(--dsw-alias-state-warn-primary)}
    .gg-tip.warn{background:var(--dsw-alias-state-warn-secondary);color:var(--dsw-alias-state-warn-label);border:1px solid var(--dsw-alias-state-warn-tertiary)}
    .gg-tip.warn b{color:inherit}
    .gg-tip .gg-btn{margin-left:auto;flex:none}
    /* ---- cards ---------------------------------------------------------- */
    .gg-card{border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);padding:12px 14px;margin-bottom:10px}
    .gg-side .gg-card{border-color:transparent;border-left:2px solid transparent;padding:10px 0 10px 12px;margin:0;border-radius:0}
    .gg-side .gg-card+.gg-card{border-top:1px solid var(--dsw-alias-border-l1)}
    .gg-side .gg-card{border-left-color:var(--dsw-alias-border-l2)}
    .gg-card h3{margin:0 0 8px;font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary);text-transform:none}
    .gg-kv{display:flex;gap:8px;align-items:center;margin:4px 0;color:var(--dsw-alias-label-secondary);flex-wrap:wrap;line-height:1.6}
    .gg-kv b{color:var(--dsw-alias-label-primary);font-weight:500}
    .gg-exec-label{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;font-weight:500;font-size:12px}
    .gg-exec-row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
    .gg-exec-row:last-of-type{border-bottom:0}
    .gg-exec-ico{display:grid;place-items:center;width:22px;height:22px;flex:none;border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
    .gg-exec-meta{flex:1 1 140px;min-width:120px;display:flex;flex-direction:column;gap:1px}
    .gg-exec-subline{display:flex;align-items:center;gap:4px;flex-wrap:wrap;min-width:0}
    .gg-exec-actions{display:flex;gap:2px;flex-wrap:wrap;justify-content:flex-end;margin-left:auto;max-width:100%}
    .gg-exec-actions .gg-btn{flex:none}
    .gg-exec-sub{font-size:11px;color:var(--dsw-alias-label-tertiary)}
    .gg-exec-rename{display:flex;flex-direction:column;gap:4px;width:100%}
    .gg-exec-rename-input{height:26px;padding:0 8px;font-size:12px}
    .gg-exec-rename-actions{display:flex;align-items:center;gap:4px;justify-content:flex-end}
    .gg-exec-rename-actions .gg-exec-sub{margin-right:auto}
    /* ---- 今日 ----------------------------------------------------------- */
    .gg-today{display:flex;flex-direction:column;gap:10px}
    .gg-today>.gg-sec{margin:2px 2px 0;font-size:11px;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary)}
    .gg-day-row{display:flex;flex-wrap:wrap;gap:10px 12px;align-items:flex-start;padding:14px 16px 12px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-button-elevated-fill);border:1px solid transparent;box-shadow:var(--dsw-shadow-lv1);position:relative;transition:box-shadow .15s,border-color .15s}
    .gg-day-row:hover{box-shadow:var(--dsw-shadow-lv2)}
    .gg-day-row:focus-within{outline:none}
    .gg-day-row.sel{border-color:var(--dsw-alias-border-selected);box-shadow:0 0 0 1px var(--dsw-alias-border-selected),var(--dsw-shadow-lv2)}
    .gg-day-row.done{opacity:.7}
    .gg-day-row.locked .gg-day-title{color:var(--dsw-alias-label-secondary)}
    .gg-idx{display:grid;place-items:center;width:26px;height:26px;flex:none;margin-top:2px;border-radius:50%;background:var(--dsw-alias-bg-layer-3);font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
    .gg-day-row.first .gg-idx{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-on-color);box-shadow:var(--dsw-shadow-lv1)}
    .gg-day-main{flex:1 1 320px;min-width:0;display:flex;flex-direction:column;gap:5px;cursor:pointer;border-radius:6px}
    .gg-day-title{font-size:14px;font-weight:500;line-height:1.4;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .gg-day-path{font-size:11px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gg-intent{display:flex;gap:8px;align-items:center;font-size:12px;color:var(--dsw-alias-label-tertiary);margin-top:2px}
    .gg-intent input{flex:1;height:28px;padding:0 10px;border-radius:8px;border:1px solid transparent;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;min-width:0}
    .gg-intent input:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .gg-intent input:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);outline-offset:-1px;background:var(--dsw-alias-bg-base)}
    .gg-chips{display:flex;flex-wrap:wrap;gap:6px}
    .gg-chip{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 8px;border-radius:20px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;corner-shape:round}
    .gg-chip:hover{border-color:var(--dsw-alias-border-l4);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
    .gg-chip .gg-dot{width:6px;height:6px}
    .gg-chip.unread{border-color:var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-label-primary)}
    .gg-chip.unread:hover{border-color:var(--dsw-alias-state-warn-label);background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-label-primary)}
    .gg-chip .gg-dot.unread{box-shadow:0 0 0 2px var(--dsw-alias-state-warn-tertiary)}
    .gg-chip .gg-dot.failed{box-shadow:0 0 0 2px var(--dsw-alias-state-error-secondary)}
    .gg-chip.failed{border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-state-error-secondary);color:var(--dsw-alias-label-primary)}
    .gg-chip.failed:hover{border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-state-error-secondary);color:var(--dsw-alias-label-primary)}
    .gg-chip.archived{border-style:dashed;opacity:.82}
    .gg-chip.archived [data-testid="gg-chip-archived"]{font-size:10px;color:var(--dsw-alias-label-tertiary)}
    .gg-exec-sub[data-group="unread"]{color:var(--dsw-alias-state-warn-label);font-weight:500}
    .gg-exec-sub[data-state="failed"]{color:var(--dsw-alias-state-error-primary);font-weight:500}
    .gg-day-side{display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex:none;min-width:84px;margin-left:auto}
    .gg-days{font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
    .gg-week{display:flex;gap:2px}
    .gg-week i{width:6px;height:10px;border-radius:2px;background:var(--dsw-alias-bg-layer-3);display:block}
    .gg-week i.on{background:var(--dsw-alias-state-success-primary)}
    .gg-week i.today{outline:1px solid var(--dsw-alias-state-success-primary);outline-offset:1px}
    /* Hover-only strip: compact ↑ ↓ 移出. The full action bar below is always on. */
    .gg-acts{display:flex;gap:2px;margin-left:auto;align-items:center;flex:none;opacity:.45;transition:opacity .15s}
    .gg-day-row:hover .gg-acts,.gg-day-row:focus-within .gg-acts,.gg-row:hover .gg-acts,.gg-row:focus-within .gg-acts,.gg-acts:focus-within,.gg-acts:hover{opacity:1}
    .gg-day-acts{display:flex;gap:6px;flex-wrap:wrap;align-items:center;order:5;flex:1 0 100%;margin-top:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l1)}
    /* Secondary actions (交给 Agent / 记一笔 / ↑↓ / 移出) sit quietly until the row is
       touched; they stay Tab-reachable and appear on keyboard focus too. */
    .gg-more{display:inline-flex;gap:4px;align-items:center;flex-wrap:wrap;opacity:0;transition:opacity .15s}
    .gg-day-row:hover .gg-more,.gg-day-row:focus-within .gg-more,.gg-day-acts:hover .gg-more{opacity:1}
    .gg-more:focus-within{opacity:1}
    /* 安排：今天 | 明天 | 后天 | 大后天 — always visible, one click to plan a day. */
    .gg-seg{display:inline-flex;align-items:center;padding:2px;border-radius:20px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);corner-shape:round}
    .gg-seg-l{display:grid;place-items:center;width:20px;height:20px;color:var(--dsw-alias-label-tertiary);flex:none}
    .gg-seg-b{height:22px;padding:0 9px;border:1px solid transparent;border-radius:16px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap;corner-shape:round}
    .gg-seg-b:hover:not(:disabled){background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
    .gg-seg-b[aria-pressed="true"]{background:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-on-color);font-weight:500}
    .gg-seg-b[aria-pressed="true"]:disabled{cursor:default;opacity:1}
    .gg-seg-b:disabled{opacity:.55;cursor:default}
    .gg-dayswitch{background:var(--dsw-alias-bg-base)}
    .gg-dayswitch .gg-seg-b{padding:0 8px;font-variant-numeric:tabular-nums}
    .gg-evening{display:flex;align-items:center;gap:8px;padding:10px 14px;border-radius:12px;background:var(--dsw-alias-bg-layer-2);border:1px dashed var(--dsw-alias-border-l3);font-size:12px;color:var(--dsw-alias-label-secondary)}
    .gg-evening .gg-ico{color:var(--dsw-alias-state-business-primary)}
    .gg-day-acts .gg-btn{height:26px;padding:0 10px;font-size:12px;background:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-border-l2)}
    .gg-day-acts .gg-btn.ghost{background:transparent;border-color:transparent}
    .gg-day-acts .gg-btn.primary{background:var(--dsw-alias-button-primary-fill);border-color:transparent}
    /* ✓ 推动（§7）: the only state a day row owns; it never closes the task. */
    .gg-btn.pusht{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 12px;border-radius:20px;font:inherit;font-size:12px;cursor:pointer;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);corner-shape:round;transition:background .15s,color .15s,border-color .15s}
    .gg-btn.pusht:hover{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
    .gg-btn.pusht.on{background:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary);color:#fff;font-weight:500}
    .gg-day-row.pushed .gg-day-title{color:var(--dsw-alias-label-secondary)}
    .gg-day-row.pushed{box-shadow:0 0 0 1px var(--dsw-alias-state-success-secondary),var(--dsw-shadow-lv1)}
    /* ▼ 安排日期: a tiny popover under the button. */
    .gg-day-row.moved{animation:gg-day-moved 1.2s ease-out}
    @keyframes gg-day-moved{0%{box-shadow:0 0 0 2px var(--dsw-alias-state-business-primary),var(--dsw-shadow-lv2)}100%{box-shadow:var(--dsw-shadow-lv1)}}
    .gg-today-date{color:var(--dsw-alias-label-primary);font-size:12px;font-weight:500}
    .gg-day-log{display:flex;flex-direction:column;gap:8px;margin-top:10px;padding:12px;border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
    .gg-cands{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:8px;margin-top:2px}
    .gg-cand{display:flex;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-base);font-size:12px;min-width:0;transition:border-color .15s,box-shadow .15s}
    .gg-cand:hover{border-color:var(--dsw-alias-border-l4);box-shadow:var(--dsw-shadow-lv1)}
    .gg-cand .gg-why{flex:none;font-size:11px;padding:0 7px;height:20px;line-height:18px;border-radius:20px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);white-space:nowrap;corner-shape:round}
    .gg-cand .gg-why.carry{color:var(--dsw-alias-state-business-primary);border-color:currentColor;background:var(--dsw-alias-state-business-tertiary)}
    .gg-cand .gg-why.unlocked{color:var(--dsw-alias-state-success-primary);border-color:currentColor;background:var(--dsw-alias-state-success-secondary)}
    .gg-cand .gg-why.stale{color:var(--dsw-alias-state-warn-label);border-color:currentColor;background:var(--dsw-alias-state-warn-secondary)}
    .gg-cand .gg-ct{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}
    .gg-cand .gg-cp{display:none}
    .gg-cand .gg-btn{flex:none;width:28px;height:28px;padding:0;border-radius:50%;border-color:var(--dsw-alias-border-l2);corner-shape:round}
    .gg-dayfoot{display:flex;gap:14px;margin-top:14px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
    /* ---- 结构树 --------------------------------------------------------- */
    .gg-tree{border-radius:14px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);padding:6px;overflow:hidden}
    .gg-row{display:flex;align-items:center;gap:8px;height:34px;padding:0 8px;padding-left:calc(8px + var(--gg-depth, 0) * 18px);border-radius:8px;cursor:pointer;position:relative}
    .gg-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .gg-row.sel{background:var(--dsw-alias-bg-multi-select);box-shadow:inset 2px 0 0 var(--dsw-alias-state-business-primary)}
    .gg-row.dragover-top::before,.gg-row.dragover-bottom::after{content:"";position:absolute;left:8px;right:8px;height:2px;background:var(--dsw-alias-state-business-primary);border-radius:2px;box-shadow:0 0 0 2px var(--dsw-alias-bg-base);z-index:1}
    .gg-row.dragover-top::before{top:-1px}
    .gg-row.dragover-bottom::after{bottom:-1px}
    .gg-row.dragover-into{background:var(--dsw-alias-state-business-tertiary);box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary)}
    .gg-row .gg-caret{display:grid;place-items:center;width:18px;height:18px;flex:none;color:var(--dsw-alias-label-tertiary);font-size:9px;border:0;border-radius:4px;background:transparent;cursor:pointer;padding:0}
    .gg-row .gg-caret:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
    .gg-row .gg-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;font-weight:500}
    .gg-row.done .gg-name{color:var(--dsw-alias-label-tertiary);font-weight:400}
    .gg-row.dropped .gg-name{color:var(--dsw-alias-label-tertiary);text-decoration:line-through;font-weight:400}
    .gg-row.parked{opacity:.6}
    .gg-row.parked .gg-name{text-decoration:line-through}
    .gg-bar-meter{width:56px;height:5px;border-radius:4px;background:var(--dsw-alias-bg-layer-3);overflow:hidden;flex:none}
    .gg-bar-meter i{display:block;height:100%;background:var(--dsw-alias-state-success-primary);border-radius:4px}
    .gg-num{font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;flex:none;white-space:nowrap}
    .gg-lock{display:inline-flex;align-items:center;gap:3px;font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
    .gg-exec{display:inline-flex;gap:2px;flex:none}
    .gg-exec span{width:16px;height:16px;border-radius:5px;font-size:9px;display:grid;place-items:center;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
    .gg-row .gg-acts .gg-btn{width:26px;height:24px;padding:0;background:var(--dsw-alias-bg-base)}
    .gg-row .gg-acts .gg-btn.wide{width:auto;padding:0 8px}
    .gg-tree-foot{display:flex;gap:8px;align-items:center;padding:10px 8px 4px;margin-top:4px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary);font-size:11px}
    /* ---- 依赖 ----------------------------------------------------------- */
    .gg-deps-layout{display:grid;grid-template-columns:260px minmax(0,1fr) 300px;gap:20px;align-items:start}
    .gg-dep-list{display:flex;flex-direction:column;gap:1px;max-height:calc(100vh - 220px);overflow:auto;padding-right:2px}
    .gg-dep-list .gg-dep-sec{margin:2px 8px 6px;font-size:11px;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary)}
    .gg-dep-empty-note{padding:2px 8px 6px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
    .gg-dep-item{display:flex;align-items:center;gap:6px;width:100%;min-height:34px;padding:3px 8px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;cursor:pointer;text-align:left;min-width:0}
    .gg-dep-item:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
    .gg-dep-item[aria-current="true"]{background:var(--dsw-alias-bg-multi-select);color:var(--dsw-alias-label-primary);font-weight:500}
    .gg-dep-item .gg-dn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gg-dep-item .gg-rank{width:18px;flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;text-align:right}
    .gg-dep-item .gg-tag{flex:none;max-width:58%;min-width:0;overflow:hidden;text-overflow:ellipsis}
    .gg-dep-tag-text{display:inline-block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gg-dep-belongs{display:flex;align-items:baseline;gap:4px;margin:0 0 2px 2px;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary)}
    .gg-link{border:0;background:transparent;padding:0;font:inherit;color:var(--dsw-alias-state-business-primary);cursor:pointer;text-align:left;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gg-link:hover{text-decoration:underline}
    .gg-drawer-belongs{display:flex;align-items:baseline;gap:4px;margin:-6px 0 10px;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary)}
    .gg-deps{display:flex;flex-direction:column;gap:8px}
    .gg-dep-group{display:flex;flex-direction:column;gap:6px}
    .gg-dep-group>label{font-size:11px;color:var(--dsw-alias-label-tertiary);display:flex;align-items:center;gap:6px}
    .gg-dep-node{display:flex;gap:10px;align-items:center;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);cursor:pointer}
    .gg-dep-node:hover{border-color:var(--dsw-alias-border-l4);box-shadow:var(--dsw-shadow-lv1)}
    .gg-dep-node.current{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary),var(--dsw-shadow-lv1);background:var(--dsw-alias-bg-base)}
    .gg-dep-node.current .gg-name{font-weight:600;font-size:13px}
    .gg-dep-node .gg-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gg-arrow{align-self:center;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1;padding-left:14px}
    .gg-deps-empty{display:flex;flex-direction:column;align-items:center;gap:10px;padding:40px 16px;border-radius:14px;border:1px dashed var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary);text-align:center}
    /* ---- 收集箱 --------------------------------------------------------- */
    .gg-capture{display:flex;gap:8px;margin-bottom:16px;padding:10px;border-radius:14px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}
    .gg-capture .gg-input{flex:1;height:34px;background:var(--dsw-alias-bg-base)}
    .gg-inbox-item{display:flex;gap:10px;align-items:center;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-base);margin-bottom:8px;transition:box-shadow .15s,border-color .15s}
    .gg-inbox-item:hover{box-shadow:var(--dsw-shadow-lv1);border-color:var(--dsw-alias-border-l3)}
    .gg-inbox-item .gg-it{flex:1;min-width:0}
    .gg-inbox-item .gg-it>div:first-child{font-weight:500}
    .gg-inbox-item .gg-acts{display:flex;opacity:1}
    /* ---- drawer --------------------------------------------------------- */
    .gg-drawer-head{display:flex;align-items:center;gap:4px;margin:-4px -4px 10px;padding:0}
    .gg-drawer-head .gg-crumb{flex:1;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left}
    .gg-drawer-title{font:var(--dsw-font-s-strong-14);line-height:1.45;margin:0 0 4px;word-break:break-word}
    .gg-drawer-meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:12px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
    .gg-split{display:flex;gap:6px;align-items:center;margin:2px 0 0;padding:6px;border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
    .gg-split .gg-spacer{flex:1}
    .gg-place{flex-wrap:wrap}
    .gg-place .gg-btn.block{flex:1 1 auto;width:auto;min-width:0}
    /* ---- session bar ---------------------------------------------------- */
    .gg-bar-sessions{width:300px;flex:none;border-left:1px solid var(--dsw-alias-border-l2);overflow:auto;padding:16px;background:var(--dsw-alias-bg-base);display:flex;flex-direction:column;gap:14px}
    /* Phone sheet: the toggle is the only visible row while collapsed. */
    .gg-sessions-toggle{display:none}
    .gg-bar-body{display:flex;flex-direction:column;gap:14px;min-height:0}
    .gg-bar-h{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary);margin:0}
    .gg-bar-h .gg-h2{font-size:13px}
    .gg-scope{display:flex;align-items:center;margin:-6px 0 0}.gg-scope .gg-seg{padding:2px}
    .gg-bar-cal{padding:12px;border-radius:12px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
    .gg-group{margin:0}
    .gg-group h4{margin:0 0 4px;padding:0 8px;font-size:11px;font-weight:500;color:var(--dsw-alias-label-tertiary);letter-spacing:.04em}
    .gg-srow{display:flex;gap:8px;align-items:center;padding:8px;border-radius:10px;cursor:pointer;border:1px solid transparent}
    .gg-srow:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l1)}
    .gg-srow .gg-sm{flex:1;min-width:0}
    .gg-srow .gg-l{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12px;font-weight:500}
    .gg-srow .gg-t{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .gg-srow .gg-l .gg-tag{flex:none;height:18px;padding:0 6px;font-size:10px}
    /* ---- footer (only while no drawer is open) -------------------------- */
    .gg-foot{flex:none;display:flex;gap:6px;align-items:center;padding:8px 20px;border-top:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);font-size:12px;background:var(--dsw-alias-bg-base)}
    /* ---- modals --------------------------------------------------------- */
    .gg-modal-mask{position:fixed;inset:0;background:var(--dsw-alias-bg-mask-2);display:grid;place-items:center;z-index:60;backdrop-filter:var(--dsw-mask-blur)}
    .gg-modal{width:580px;max-width:94vw;max-height:86vh;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);border-radius:16px;padding:22px 24px 20px;box-shadow:var(--dsw-elevation-prominent)}
    .gg-modal h2{margin:0 0 16px;font:var(--dsw-font-m-18);display:flex;align-items:center;gap:8px}
    .gg-modal .gg-scroll{overflow:auto;min-height:0}
    .gg-field{display:flex;flex-direction:column;gap:6px;margin-bottom:12px;font-size:12px;color:var(--dsw-alias-label-secondary)}
    .gg-footer{display:flex;gap:8px;justify-content:flex-end;margin-top:16px;padding-top:14px;border-top:1px solid var(--dsw-alias-border-l2)}
    /* ---- 添加执行者 ------------------------------------------------------ */
    .gg-modal.add-executor{width:660px}
    .gg-modal.gg-archived-modal{width:460px}
    .gg-archived-desc{margin:0 0 4px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
    .gg-archived-modal .gg-tip{margin:12px 0 0;width:100%}
    .gg-add-kinds,.gg-add-modes{display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap}
    .gg-add-kinds .gg-btn:not(.primary),.gg-add-modes .gg-btn:not(.primary){background:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-border-l2)}
    .gg-picker-top{display:flex;gap:8px;margin-bottom:8px;min-width:0;align-items:center}
    .gg-picker-search{flex:1;min-width:0}
    .gg-picker-ws{width:190px;flex:none}
    /* 新建会话's target workspace: a full-width row, never beside 上下文包. */
    .gg-new-workspace{width:100%;min-width:0}
    .gg-new-workspace-note{margin:-6px 0 12px;font-size:12px}
    .gg-picker-count{font-size:11px;color:var(--dsw-alias-label-tertiary);margin:0 2px 6px}
    .gg-pin-note{font-size:11px;color:var(--dsw-alias-label-tertiary);margin:0 2px 4px}
    .gg-session-list{max-height:280px;overflow:auto;padding:4px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);display:flex;flex-direction:column;gap:2px;margin-bottom:8px}
    .gg-session-row{display:flex;align-items:center;gap:8px;width:100%;min-height:38px;padding:5px 8px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;text-align:left;cursor:pointer;min-width:0}
    .gg-session-row:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l1)}
    .gg-session-row.sel,.gg-session-row[aria-selected="true"]{background:var(--dsw-alias-bg-multi-select);box-shadow:inset 2px 0 0 var(--dsw-alias-state-business-primary);color:var(--dsw-alias-label-primary)}
    .gg-session-row:disabled{opacity:.6;cursor:default}
    .gg-session-row .gg-tag{flex:none}
    .gg-sr-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
    .gg-sr-name{font-size:12px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gg-sr-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gg-sr-time{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
    .gg-session-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:18px 10px;border-radius:10px;border:1px dashed var(--dsw-alias-border-l3);color:var(--dsw-alias-label-tertiary);font-size:12px;text-align:center;margin-bottom:8px}
    .gg-blank-toggle{margin-bottom:8px;align-self:flex-start}
    .gg-check{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-label-secondary);margin:8px 0 10px;cursor:pointer}
    .gg-check input{accent-color:var(--dsw-alias-state-business-primary)}
    .gg-pack-loading{padding:10px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);margin-bottom:10px;font-size:12px}
    .gg-timeline{list-style:none;margin:0;padding:0}
    .gg-timeline li{padding:7px 0;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);display:flex;gap:10px;font-size:12px}
    .gg-timeline li:last-child{border-bottom:0}
    .gg-timeline time{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;padding-top:1px}
    .gg-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);display:flex;align-items:center;gap:14px;background:var(--dsw-alias-toast-bg);color:var(--dsw-alias-toast-label);padding:10px 16px;border-radius:12px;font-size:12px;z-index:70;box-shadow:var(--dsw-shadow-lv3);animation:gg-rise .18s ease-out}
    .gg-toast button{border:0;background:transparent;color:var(--dsw-alias-toast-action);font:inherit;font-weight:600;cursor:pointer;padding:2px 4px;border-radius:6px}
    .gg-toast button:hover{background:rgb(255 255 255 / 12%)}
    @keyframes gg-rise{from{opacity:0;transform:translate(-50%,8px)}to{opacity:1;transform:translate(-50%,0)}}
    .gg-tabs-row{display:flex;gap:4px;margin-bottom:12px;flex-wrap:wrap}
    .gg-inbox-item .gg-tag{flex:none}
    @media (max-width:1440px){.gg-deps-layout{grid-template-columns:220px minmax(0,1fr) 280px}.gg-side{width:340px}.gg-bar-sessions{width:272px}}
    @media (max-width:1240px){.gg-deps-layout{grid-template-columns:minmax(0,1fr)}.gg-dep-list{max-height:none;flex-direction:row;flex-wrap:wrap}.gg-deps-side{display:grid;grid-template-columns:1fr 1fr;gap:10px}.gg-day-acts .gg-btn .lbl{display:none}}
    /* ---- phone (<= 760px) ------------------------------------------------
       One column: no side-by-side session column, no hover-only actions, and
       every view stays inside the viewport. Desktop rules above are untouched. */
    @media (max-width:760px){
      .gg-page{overflow:hidden}
      /* Header: icon brand + graph chip + 新图 + 新建任务, then a scrollable tab row. */
      .gg-bar{height:auto;min-height:0;flex-wrap:wrap;align-items:center;gap:6px 8px;padding:8px 12px}
      .gg-brand{order:1;margin-right:0}
      .gg-title{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
      .gg-graphs{order:2;flex:1 1 120px;min-width:0}
      .gg-graphs-btn{max-width:100%;height:44px}
      .gg-graphs-btn .gg-cur{max-width:100%}
      .gg-menu{min-width:min(280px,calc(100vw - 24px));max-width:calc(100vw - 24px)}
      .gg-newgraph-toggle{order:3;display:inline-flex;min-height:44px;padding:0 10px;gap:4px}
      .gg-bar>.gg-btn.primary{order:4;width:44px;height:44px;padding:0;font-size:0;gap:0}
      .gg-tabs{order:5;flex:1 1 100%;width:100%;max-width:100%;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;justify-content:flex-start}
      .gg-tabs::-webkit-scrollbar{display:none}
      .gg-tab{flex:none;height:40px;padding:0 10px}
      .gg-newgraph{order:6;display:none;flex:1 1 100%;width:100%;gap:6px}
      .gg-newgraph.open{display:flex}
      .gg-newgraph .gg-input{flex:1 1 auto;width:auto;height:44px;font-size:16px}
      .gg-newgraph .gg-btn{flex:none;height:44px}
      .gg-spacer{display:none}
      .gg-body{flex-direction:column;min-width:0}
      .gg-main{flex:1 1 auto;width:100%;padding:12px 12px 96px;overflow-x:hidden;overscroll-behavior:contain}
      .gg-head{margin-bottom:12px;flex-wrap:wrap;align-items:center;gap:8px}
      .gg-head .gg-h2{font-size:18px}
      .gg-head .gg-sub{flex:1 1 0;padding-bottom:0}
      .gg-head .gg-btn{height:44px}
      .gg-error{margin:10px 12px 0}
      .gg-today{gap:8px}
      .gg-today>.gg-sec,.gg-sec{flex-wrap:wrap}
      .gg-dayswitch{max-width:100%;overflow-x:auto;flex:0 1 auto}
      .gg-day-row{padding:12px;gap:8px 10px}
      .gg-day-main{flex:1 1 calc(100% - 40px);min-width:0}
      .gg-day-row .gg-idx{width:24px;height:24px;margin-top:0}
      .gg-day-row .gg-day-title{gap:6px}
      /* A long title wraps over at most three lines; it never squeezes to one char. */
      .gg-day-row .gg-day-name{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;line-height:1.45;overflow-wrap:anywhere}
      .gg-day-side{order:2;flex:1 0 auto;align-items:flex-start;margin-left:0;min-width:0;flex-direction:row;gap:8px}
      .gg-day-acts{order:5;margin-top:4px;gap:6px}
      .gg-day-acts .gg-btn{height:44px;padding:0 10px}
      .gg-btn.pusht{height:44px}
      .gg-seg-b{height:40px;padding:0 10px}
      .gg-more{opacity:1}
      .gg-acts{opacity:1}
      .gg-cands{grid-template-columns:minmax(0,1fr)}
      .gg-evening{align-items:flex-start;flex-wrap:wrap}
      /* Tree rows: title on its own two-line block, meta below, actions on a
         full-width touch toolbar (no hover needed). */
      .gg-tree{padding:4px;overflow:hidden}
      .gg-row{height:auto;min-height:44px;flex-wrap:wrap;gap:2px 8px;padding:8px 6px 8px calc(6px + min(var(--gg-depth, 0), 3) * 16px);align-content:center}
      .gg-row .gg-caret{width:28px;height:28px}
      .gg-row .gg-name{flex:1 1 calc(100% - 64px);white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;line-height:1.4;font-size:14px;overflow-wrap:anywhere}
      .gg-row .gg-acts{order:10;flex:0 1 auto;margin-left:0;justify-content:flex-start;flex-wrap:wrap;gap:4px;padding-top:2px}
      .gg-row .gg-acts .gg-btn{width:auto;min-width:44px;height:44px;padding:0 9px}
      .gg-row .gg-acts .gg-btn.wide{width:auto;padding:0 9px}
      .gg-row .gg-deep{display:inline-flex}
      .gg-row .gg-bar-meter{width:44px}
      .gg-tree-foot{flex-wrap:wrap}
      /* Dependencies: a single column of full-width cards. */
      .gg-deps-layout{grid-template-columns:minmax(0,1fr);gap:12px}
      .gg-dep-list{max-height:none;flex-direction:column;flex-wrap:nowrap}
      .gg-dep-item{min-height:44px;height:auto}
      .gg-deps-side{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
      .gg-dep-node{flex-wrap:wrap}
      .gg-capture{flex-wrap:wrap}
      .gg-inbox-item{flex-wrap:wrap}
      .gg-inbox-item .gg-acts{margin-left:auto}
      .gg-foot{display:none}
      /* Drawer: a full-screen page with a pinned close row. */
      .gg-side{position:fixed;inset:0;z-index:50;width:100%;max-width:none;border-left:0;padding:0 14px calc(20px + env(safe-area-inset-bottom));overflow:auto;overscroll-behavior:contain;background:var(--dsw-alias-bg-base)}
      .gg-drawer-head{position:sticky;top:0;z-index:2;margin:0 -14px 12px;padding:10px 12px 8px;background:var(--dsw-alias-bg-base);border-bottom:1px solid var(--dsw-alias-border-l1)}
      .gg-drawer-head .gg-crumb{font-size:12px}
      .gg-drawer-head .gg-btn{width:44px;height:44px;padding:0}
      .gg-drawer-title{font-size:18px;line-height:1.35;margin-top:8px}
      /* 16px fields need room: let 周期's two date boxes size to the content. */
      .gg-kv{flex-wrap:wrap!important}
      .gg-kv input[type=date]{width:auto!important;flex:1 1 140px!important;min-width:0}
      .gg-split{flex-wrap:wrap}
      .gg-split .gg-btn{height:44px}
      /* 会话: a collapsed bottom strip; tapping it opens a bottom sheet. */
      .gg-bar-sessions{position:fixed;left:0;right:0;bottom:0;z-index:45;width:auto;max-height:72vh;max-height:72dvh;padding:4px 12px calc(8px + env(safe-area-inset-bottom));border-left:0;border-top:1px solid var(--dsw-alias-border-l2);border-radius:16px 16px 0 0;box-shadow:0 -10px 30px rgb(0 0 0 / 14%);background:var(--dsw-alias-bg-base);overflow:hidden;gap:0}
      .gg-bar-sessions.open{overflow:auto;max-height:72vh;max-height:72dvh}
      .gg-sessions-toggle{display:flex;position:sticky;top:0;z-index:1;align-items:center;gap:8px;width:100%;min-height:48px;padding:0 2px;border:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;text-align:left}
      .gg-sessions-toggle .gg-st{font-weight:600}
      .gg-sessions-toggle .gg-sc{min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:18px;text-align:center;font-variant-numeric:tabular-nums}
      .gg-sessions-toggle .gg-ss{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px}
      .gg-sessions-toggle .gg-ico{margin-left:auto;transition:transform .15s}
      .gg-bar-sessions:not(.open) .gg-sessions-toggle .gg-ico{transform:rotate(180deg)}
      .gg-bar-sessions:not(.open) .gg-bar-body{display:none}
      .gg-bar-sessions.open .gg-bar-body{display:flex;overflow:auto;min-height:0;padding-bottom:4px}
      .gg-bar-sessions .gg-bar-h .gg-h2,.gg-bar-sessions .gg-bar-h .gg-count{display:none}
      .gg-bar-sessions .gg-srow{min-height:44px;padding:8px 6px}
      .gg-bar-sessions .gg-srow .gg-btn{height:44px}
      .gg-bar-cal{padding:10px}
      /* Dialogs: inside the viewport, inner scroll, sticky footer, 16px fields. */
      .gg-modal-mask{display:flex;align-items:center;justify-content:center;padding:12px}
      .gg-modal,.gg-modal.add-executor{width:100%;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);padding:16px;border-radius:14px}
      .gg-modal h2{font-size:16px;margin-bottom:12px}
      /* 16px fields: iOS refuses to zoom the page on focus below that size. */
      .gg-input,.gg-intent input{font-size:16px}
      .gg-modal .gg-input,.gg-modal textarea.gg-input,.gg-modal select.gg-input,.gg-modal input[type=date]{font-size:16px}
      .gg-modal .gg-scroll{overscroll-behavior:contain}
      .gg-footer{position:sticky;bottom:0;z-index:1;gap:8px;margin-top:12px;padding:12px 0 calc(4px + env(safe-area-inset-bottom));background:var(--dsw-alias-bg-base)}
      .gg-footer .gg-btn{height:44px;flex:1}
      .gg-picker-top{flex-wrap:wrap}
      .gg-picker-ws{width:100%}
      .gg-session-list{max-height:38vh;max-height:38dvh}
      .gg-add-kinds .gg-btn,.gg-add-modes .gg-btn{height:44px}
      /* Every real .gg-btn is a touch target on a phone (iOS/Android guidelines). */
      .gg-page .gg-btn{min-height:44px}
      .gg-toast{max-width:calc(100vw - 24px);bottom:calc(72px + env(safe-area-inset-bottom))}
    }
    @media (hover:none),(pointer:coarse){
      .gg-more,.gg-acts{opacity:1}
      .gg-day-row:hover .gg-more,.gg-row:hover .gg-acts{opacity:1}
    }
    /* ---- 侧栏底部「今日任务」卡片 (sidebar.footer.action, issue #46) -------- */
    .gg-ft-root{position:relative;flex:0 0 auto;width:100%;min-width:0;margin:6px 0;box-sizing:border-box;font:var(--dsw-font-xs-13);color:var(--dsw-alias-label-primary)}
    .gg-ft-root *{box-sizing:border-box}
    .gg-ft-card{width:100%;min-width:0;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-shadow-lv1)}
    .gg-ft-head{display:flex;align-items:center;gap:8px;width:100%;min-width:0;height:38px;padding:0 10px 0 12px;border:0;border-radius:12px;background:transparent;color:inherit;font:inherit;cursor:pointer;text-align:left}
    .gg-ft-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .gg-ft-head:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
    .gg-ft-title{font-size:13px;font-weight:600;line-height:20px;white-space:nowrap}
    .gg-ft-count{margin-left:auto;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap;font-variant-numeric:tabular-nums}
    .gg-ft-chev{flex:none;display:inline-flex;color:var(--dsw-alias-label-tertiary)}
    .gg-ft-list{display:flex;flex-direction:column;gap:2px;max-height:min(42vh,320px);overflow-y:auto;overscroll-behavior:contain;padding:4px;border-top:1px solid var(--dsw-alias-border-l1);scrollbar-width:thin}
    .gg-ft-task{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:6px 8px;border:1px solid transparent;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer;text-align:left}
    .gg-ft-task:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .gg-ft-task[aria-expanded="true"]{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary)}
    .gg-ft-task:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
    .gg-ft-task-title{flex:1;min-width:0;font-size:13px;line-height:1.35;color:var(--dsw-alias-label-primary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-clamp:2;overflow:hidden;overflow-wrap:anywhere}
    .gg-ft-badge{flex:none;display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border:1px solid transparent;border-radius:999px;font-size:11px;line-height:1;white-space:nowrap;font-variant-numeric:tabular-nums}
    .gg-ft-dot{display:inline-block;width:6px;height:6px;border-radius:50%;flex:none;background:currentColor}
    .gg-ft-badge[data-status="pending"]{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary));background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 34%,transparent)}
    .gg-ft-badge[data-status="unread"]{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 13%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 34%,transparent)}
    .gg-ft-badge[data-status="unread"].failed{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 13%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 34%,transparent)}
    .gg-ft-badge[data-status="running"]{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 28%,transparent)}
    .gg-ft-badge[data-status="advance"]{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1)}
    .gg-ft-badge[data-status="done"]{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 13%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 34%,transparent)}
    .gg-ft-badge[data-status="dropped"]{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1)}
    .gg-ft-open{flex:none;display:inline-flex;color:var(--dsw-alias-label-tertiary)}
    .gg-ft-empty{padding:8px 10px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
    .gg-ft-pop{--gg-ft-pop-bg:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));position:absolute;left:0;right:0;bottom:calc(100% + 6px);z-index:40;display:flex;flex-direction:column;min-width:0;max-height:min(62vh,430px);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--gg-ft-pop-bg);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent,0 8px 24px rgb(0 0 0 / 18%))}
    .gg-ft-pop::after{content:"";position:absolute;left:50%;bottom:-6px;width:11px;height:11px;transform:translateX(-50%) rotate(45deg);background:var(--gg-ft-pop-bg);border-right:1px solid var(--dsw-alias-border-l1);border-bottom:1px solid var(--dsw-alias-border-l1)}
    .gg-ft-pop-head{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:10px 10px 8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
    .gg-ft-pop-titles{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
    .gg-ft-pop-kicker{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .gg-ft-pop-title{font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
    .gg-ft-pop-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
    .gg-ft-pop-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
    .gg-ft-pop-close:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
    .gg-ft-pop-body{display:flex;flex-direction:column;gap:2px;min-width:0;padding:4px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
    .gg-ft-pop-empty{padding:10px 8px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary)}
    .gg-ft-sess{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
    .gg-ft-sess:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .gg-ft-sess:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-1px}
    .gg-ft-sess-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
    .gg-ft-sess-top{display:flex;align-items:center;gap:6px;min-width:0}
    .gg-ft-sess-status{display:inline-flex;align-items:center;gap:4px;font-size:11px;line-height:16px;white-space:nowrap;color:var(--dsw-alias-label-tertiary)}
    .gg-ft-sess-status[data-status="pending"]{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary))}
    .gg-ft-sess-status[data-status="running"]{color:var(--dsw-alias-state-business-primary)}
    .gg-ft-sess-status[data-status="unread"]{color:var(--dsw-alias-state-success-primary)}
    .gg-ft-sess-status[data-status="failed"]{color:var(--dsw-alias-state-error-primary)}
    .gg-ft-sess-title{font-size:13px;line-height:1.35;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
    .gg-ft-current{margin-left:auto;flex:none;display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary);font-size:10px;line-height:1}
    .gg-ft-sess-arrow{flex:none;display:inline-flex;color:var(--dsw-alias-label-tertiary)}
    .gg-ft-rail-wrap{flex:0 0 36px;align-self:center;display:grid;place-items:center;width:36px;height:36px;margin:4px 2px;position:relative}
    .gg-ft-rail{display:grid;place-items:center;width:36px;height:36px;padding:0;border:0;border-radius:var(--dsw-radius-md,12px);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}
    .gg-ft-rail:hover{background:var(--dsw-alias-interactive-bg-hover)}
    .gg-ft-rail:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
    .gg-ft-rail-dot{position:absolute;top:5px;right:5px;width:8px;height:8px;border-radius:50%;box-shadow:0 0 0 2px var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base))}
    .gg-ft-rail-dot[data-status="pending"]{background:var(--dsw-alias-state-warn-primary)}
    .gg-ft-rail-dot[data-status="unread"]{background:var(--dsw-alias-state-success-primary)}
    .gg-ft-rail-dot[data-status="running"]{background:var(--dsw-alias-state-business-primary)}
    `;
    /**
     * Inject the page stylesheet once per module materialization.
     * @returns {() => void} cleanup that removes the element.
     */
    function installStyles() {
      const element = document.createElement('style');
      element.dataset.goalGraph = 'page';
      element.textContent = CSS;
      document.head.append(element);
      return () => element.remove();
    }

    // ---------------------------------------------------------------------------
    // Components
    // ---------------------------------------------------------------------------

    // ---------------------------------------------------------------------------
    // Attach requests (session row menu → page)
    // ---------------------------------------------------------------------------

    /**
     * Latest 加入任务… request and the React subscribers listening for it. A session
     * row menu writes here BEFORE opening 主线; the page consumes it as soon as it
     * sees `current` change — on mount or while already on screen.
     * @type {{current: any, listeners: Set<() => void>}}
     */
    const attachStore = { current: null, listeners: new Set() };

    /** Wake every reader (the page re-renders and consumes the request). */
    function notifyAttach() {
      for (const listener of [...attachStore.listeners]) {
        try {
          listener();
        } catch {
          /* one bad subscriber must not block the rest */
        }
      }
    }

    /**
     * Publish one attach request.
     * @param {string} sessionId - session the user asked about.
     * @param {string} title - row display title, may be empty.
     * @returns {void}
     */
    function requestAttach(sessionId, title) {
      attachStore.current = { sessionId, title: title || '', at: Date.now() };
      notifyAttach();
    }

    /**
     * Take the current request exactly once, so neither a remount nor the next
     * render can replay it. A request only leaves the store once the page has a
     * graph to answer it with; before that it stays and every later read offers it
     * again (a fresh mount often receives it a tick too early).
     * @param {(request: any) => boolean} [ready] - can the caller answer it now?
     * @returns {any} the request taken, or null.
     */
    function takeAttachRequest(ready) {
      const request = attachStore.current;
      if (!request) return null;
      if (ready && !ready(request)) return null;
      attachStore.current = null;
      return request;
    }

    /** Current request, for `useSyncExternalStore` (identity changes per request). */
    function attachRequestSnapshot() {
      return attachStore.current;
    }

    /**
     * Subscribe to attach requests (stable identity, for `useSyncExternalStore`).
     * @param {() => void} listener - React's re-render callback.
     * @returns {() => void} unsubscribe.
     */
    function attachChange(listener) {
      attachStore.listeners.add(listener);
      return () => {
        attachStore.listeners.delete(listener);
      };
    }

    /**
     * Open 主线. The request is already published, so the page answers it even
     * when the layout refuses the switch (a `main` key that is not registered yet
     * throws; `retainMainPanels` also clears a selection made in the same tick).
     * @returns {boolean} true when the layout accepted the panel switch.
     */
    function openPage() {
      try {
        services.layout?.selectPanel?.(PAGE_KEY);
        return Boolean(services.layout?.selectPanel);
      } catch {
        return false;
      }
    }

    function PanelIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true,
      },
      h('circle', { cx: 12, cy: 5, r: 2.2 }),
      h('circle', { cx: 5.5, cy: 18, r: 2.2 }),
      h('circle', { cx: 18.5, cy: 18, r: 2.2 }),
      h('path', { d: 'M12 7.2v4.3M12 11.5 6.6 16M12 11.5l5.4 4.5' }),
      );
    }

    // ---------------------------------------------------------------------------
    // Icons: one 24×24 stroke set, 16px on screen. Every icon is decorative
    // (`aria-hidden`); the button that carries it keeps its text as its name.
    // ---------------------------------------------------------------------------

    const ICON_PATHS = {
      plus: 'M12 5v14M5 12h14',
      up: 'M12 19V5M6 11l6-6 6 6',
      down: 'M12 5v14M6 13l6 6 6-6',
      close: 'M6 6l12 12M18 6L6 18',
      chevronDown: 'M6 9l6 6 6-6',
      chevronUp: 'M6 15l6-6 6 6',
      chevronRight: 'M9 6l6 6-6 6',
      check: 'M5 12.5l4.5 4.5L19 7',
      play: 'M7 5.5v13l11-6.5z',
      pause: 'M9 5v14M15 5v14',
      lock: 'M6.5 10.5h11v9h-11zM8.5 10.5V8a3.5 3.5 0 017 0v2.5',
      link: 'M10 14a4 4 0 005.7 0l2.6-2.6a4 4 0 00-5.7-5.7L11 7.2M14 10a4 4 0 00-5.7 0l-2.6 2.6a4 4 0 005.7 5.7l1.6-1.5',
      message: 'M4.5 5.5h15v10h-9l-4.5 3.5v-3.5h-1.5z',
      note: 'M6 4.5h8.5L19 9v10.5H6zM14 4.5V9h4.5',
      today: 'M5 7h14v13H5zM8 4v4M16 4v4M5 11h14M9 15l1.5 1.5L14 13',
      tree: 'M12 4v4M12 8H7v4M12 8h5v4M5 12v4M10 12v4',
      graph: 'M6 7a2 2 0 104 0 2 2 0 00-4 0zM14 17a2 2 0 104 0 2 2 0 00-4 0zM10 7h4a2 2 0 012 2v6',
      inbox: 'M4.5 13l2-7h11l2 7v6.5h-15zM4.5 13h4l1 2h5l1-2h4',
      refresh: 'M19 12a7 7 0 11-2-4.9M19 4v4h-4',
      spark: 'M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6z',
      route: 'M5 18V8a3 3 0 013-3h5M13 2.5L15.5 5 13 7.5M19 6v10a3 3 0 01-3 3h-5M11 21.5L8.5 19 11 16.5',
      cornerDown: 'M5 6v6a3 3 0 003 3h10M15 12l3 3-3 3',
      grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
      external: 'M14 5h5v5M19 5l-7 7M17 13v6H5V7h6',
      undo: 'M9 7L4.5 11.5 9 16M4.5 11.5H14a5 5 0 010 10h-3',
    };

    /**
     * One icon from the shared set.
     * @param {{name: keyof typeof ICON_PATHS, small?: boolean}} props - icon name; `small` = 14px.
     * @returns {any} the svg.
     */
    function Icon({ name, small }) {
      return h('svg', { className: `gg-ico${small ? ' sm' : ''}`, viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: ICON_PATHS[name] ?? ICON_PATHS.spark }));
    }

    /**
     * A button that always renders its icon and (unless `iconOnly`) its label.
     * @param {{icon?: keyof typeof ICON_PATHS, children?: any, variant?: 'tiny'|'ghost'|'primary', iconOnly?: boolean, className?: string, [key: string]: any}} props - button props.
     * @returns {any} the button.
     */
    function Btn({ icon, variant, iconOnly, className, children, ...rest }) {
      const kinds = ['gg-btn', variant ?? '', iconOnly ? 'icon-only' : '', className ?? ''].filter(Boolean).join(' ');
      return h('button', { type: 'button', className: kinds, ...rest },
        icon ? h(Icon, { name: icon }) : null,
        iconOnly ? null : h('span', { className: 'lbl' }, children));
    }

    /**
     * An empty state that tells the user what to do next instead of one grey line.
     * @param {{icon?: keyof typeof ICON_PATHS, title: string, hint?: string, children?: any, compact?: boolean}} props - copy and actions.
     * @returns {any} the block.
     */
    function EmptyState({ icon, title, hint, children, compact }) {
      return h('div', { className: `gg-empty${compact ? ' compact' : ''}` },
        icon ? h('span', { className: 'gg-ei' }, h(Icon, { name: icon })) : null,
        h('div', { className: 'gg-et' }, title),
        hint ? h('div', { className: 'gg-ed' }, hint) : null,
        children ? h('div', { className: 'gg-ea' }, children) : null);
    }

    /** A small 12-week push strip: filled cells are days the task moved. */
    function WeekStrip({ days }) {
      const cells = [];
      const count = Math.min(12, days.length);
      for (let index = 0; index < count; index += 1) {
        cells.push(h('i', { key: index, className: index === count - 1 ? 'today on' : 'on' }));
      }
      for (let index = count; index < 12; index += 1) cells.push(h('i', { key: index }));
      return h('span', { className: 'gg-week', title: days.length ? `已推：${days.join(' / ')}` : '还没推过' }, cells);
    }

    /** Weekday + day number for one day offset from today (`明天 12/14`). */
    function dayLabel(offset) {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      const pad = (n) => String(n).padStart(2, '0');
      const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      return `${dayWord(offset)} ${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${names[d.getDay()]}`;
    }

    /** 今天 / 明天 / 后天 / 大后天 for a day offset. */
    function dayWord(offset) {
      return ['今天', '明天', '后天', '大后天'][offset] ?? `第 ${offset} 天`;
    }

    /** A `YYYY-MM-DD` day `offset` days from today (the host's local-day convention). */
    function dayFromToday(offset) {
      const d = new Date();
      d.setDate(d.getDate() + offset);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    /**
     * How many days ahead one `YYYY-MM-DD` is (today = 0).
     * @param {string} day - the day.
     * @returns {number} the offset.
     */
    function dayOffset(day) {
      const at = new Date(`${day}T00:00:00`);
      const today = new Date(`${dayFromToday(0)}T00:00:00`);
      return Math.round((at - today) / 86_400_000);
    }

    /**
     * The tasks already planned for a day: today's rows say it for themselves;
     * for 明天 / 后天 / 大后天 the day rows read from the host (`GET /today?date=`)
     * say it. Keeping that source on the host means a page refresh still knows
     * what is already planned.
     * @param {string} day - the target day.
     * @param {any[]} todayRows - today's rows.
     * @param {Array<{taskId: string, day: string}>} [extraRows] - the future days' rows.
     * @returns {Set<string>} task ids planned for that day.
     */
    function plannedFor(day, todayRows, extra = []) {
      if (day === dayFromToday(0)) return new Set(todayRows.map((row) => row.taskId));
      return new Set(extra.filter((row) => row.day === day).map((row) => row.taskId));
    }

    /** Today's header line: the date, and how the ✓ statistics read for today. */
    function todayHeadline(rows) {
      const d = new Date();
      const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      const date = `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${names[d.getDay()]}`;
      const pushed = rows.filter((row) => row.pushed).length;
      const part = pushed ? `已推动 ${pushed} / ${rows.length}` : `已推动 0 / ${rows.length}`;
      return { date, pushed: part };
    }

    /**
     * 今日（EXECUTION-MODEL §13）：今天列表，每行
     *   [序号] 标题 [🔒阻塞] [待确认/进行中/未读] 推到：____   [✓ 推动] [天 / 明天 / 后天 / 大后天] [↑↓] [移出]
     *
     * Rows ARE today's slots: a task can be planned for several days and today is
     * one of them; `intent` belongs to this day, `✓` is `slot.pushed`.
     */
    function TodayView({
      rows, tasks, links, executors, execStates, candidates, selected,
      onOpen, onMove, onRemove, onIntent, onIntentCommit, onPushed, onSchedule, dayPlans,
      onOpenSession, onDelegate, onLog, onPick, logFor, onCancelLog, onSavedLog,
      onCreateTask, onGoInbox, movedId, planDay, setPlanDay,
    }) {
      /** The days (other than today) each row was also planned for, as this page knows them. */
      const plannedDaysOf = (taskId) => [1, 2, 3]
        .map((offset) => dayFromToday(offset))
        .filter((day) => plannedFor(day, rows, dayPlans).has(taskId));
      /** One today row. */
      const dayRow = (row, index) => {
        const task = row.task ?? tasks.find((candidate) => candidate.id === row.taskId);
        if (!task) return null;
        const mine = executors.filter((executor) => executor.taskId === task.id)
          .map((executor) => ({ executor, state: execStates?.get(executor.id) ?? 'idle' }));
        const counts = childCounts(tasks, task.id);
        const blocked = row.blocked ?? isBlocked(links, tasks, task.id);
        const logging = logFor === task.id;
        // A human never contributes to 待确认 / 进行中 / 未读: those describe a
        // session; an archived mount is excluded from the task-level summary
        // while its chip stays visible with its real DSH state (issue #56).
        const sessionsHere = mine.filter(({ executor }) => executor.kind !== 'human' && !isExecutorArchived(executor));
        const pending = sessionsHere.some(({ state }) => sessionStateGroup(state) === 'pending');
        const running = sessionsHere.some(({ state }) => sessionStateGroup(state) === 'running');
        const unread = sessionsHere.some(({ state }) => sessionStateGroup(state) === 'unread');
        const unreadFailed = sessionsHere.some(({ state }) => state === 'failed');
        const className = `gg-day-row ${index === 0 ? 'first' : ''} ${row.pushed ? 'pushed' : ''}`
          + ` ${blocked ? 'locked' : ''} ${task.id === selected ? 'sel' : ''}`
          + ` ${task.id === movedId ? 'moved' : ''}`;
        return h('div', { key: row.id, role: 'listitem', 'data-testid': 'gg-day-row', 'data-task-id': task.id, className },
          // The badge is the position (§4 order), not an importance.
          h('span', { className: 'gg-idx', title: `今天第 ${index + 1} 位`, 'aria-label': `第 ${index + 1} 位` }, String(index + 1)),
          h('div', {
            className: 'gg-day-main', role: 'button', tabIndex: 0,
            onClick: () => onOpen(task.id),
            onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(task.id); } },
            title: '打开这件事',
          },
          h('div', { className: 'gg-day-title' },
            h('span', { className: `gg-dot ${task.status}` }),
            h('span', { className: 'gg-day-name' }, task.title),
            counts.total > 0
              ? h('span', { className: 'gg-tag combo', 'data-testid': 'gg-day-container' }, `${counts.total} 子任务 · ${counts.open} 未完成`)
              : null,
            blocked ? h('span', { className: 'gg-tag lock', 'data-testid': 'gg-day-blocked' }, h(Icon, { name: 'lock', small: true }), '等上游') : null,
            pending ? h('span', { className: 'gg-tag warn', 'data-testid': 'gg-day-pending' }, '待确认') : null,
            running ? h('span', { className: 'gg-tag' }, h(Icon, { name: 'play', small: true }), '进行中') : null,
            unread ? h('span', {
              className: `gg-tag unread${unreadFailed ? ' failed' : ''}`, 'data-testid': 'gg-day-unread',
              title: unreadFailed ? '跑完还没看，最近一次执行失败' : '跑完还没看',
            }, '未读') : null),
          h('div', { className: 'gg-day-path' }, pathText(null, tasks, task)),
          h('div', { className: 'gg-intent' }, h(Icon, { name: 'route', small: true }),
            h('input', {
              value: row.intent, placeholder: '推到：今天要推到哪一步', 'aria-label': '推到哪', 'data-testid': 'gg-day-intent',
              onChange: (event) => onIntent(task.id, event.target.value, planDay),
              // The field is inside the row's clickable main: clicking it must
              // edit the intent, not open the task drawer (issue #65).
              onClick: (event) => event.stopPropagation(),
              // Clicking away (the natural gesture) flushes the debounced write
              // immediately; there is no separate "save" to forget.
              onBlur: () => onIntentCommit(task.id, planDay),
              // Enter saves through blur; Space types a space. Neither key (nor
              // any other typed here) may bubble to the row's open shortcut.
              onKeyDown: (event) => {
                event.stopPropagation();
                if (event.key === 'Enter') event.currentTarget.blur();
              },
            })),
          mine.length
            ? h('div', { className: 'gg-chips' }, mine.map(({ executor, state }) => executor.kind === 'human'
              ? h('button', {
                key: executor.id, type: 'button', className: 'gg-chip', 'data-testid': 'gg-day-human',
                title: `${executor.label} · 人${executor.note ? ` · ${executor.note}` : ''}`,
                // A human has no session to open: the chip opens the task instead.
                onClick: (event) => { event.stopPropagation(); onOpen(task.id); },
              }, h('span', { 'aria-hidden': 'true' }, '👤'), executor.label || '人')
              : (() => {
                const group = sessionStateGroup(state);
                const label = sessionStateLabel(state);
                const archived = isExecutorArchived(executor);
                return h('button', {
                  key: executor.id, type: 'button',
                  className: `gg-chip${group === 'unread' ? ' unread' : ''}${state === 'failed' ? ' failed' : ''}${archived ? ' archived' : ''}`,
                  'data-state': state,
                  'data-archived': archived ? 'true' : undefined,
                  title: `${executor.label} · ${label}${archived ? ' · 已归档' : ''}`,
                  onClick: (event) => { event.stopPropagation(); onOpenSession(executor.sessionId); },
                },
                h('span', { className: `gg-dot ${sessionStateDot(state)}` }),
                h(Icon, { name: 'message', small: true }),
                h('span', { 'data-testid': 'gg-exec-status', 'data-group': group, 'data-state': state }, `${executor.label || '会话'} · ${label}`),
                archived ? h('span', { 'data-testid': 'gg-chip-archived' }, '已归档') : null);
              })()))
            : null,
          logging ? h(DayLogForm, { task, onCancel: onCancelLog, onSaved: onSavedLog, onSubmit: (entry) => onLog(task.id, entry) }) : null),
          h('div', { className: 'gg-day-side' },
            task.touchDays ? h('span', { className: 'gg-days' }, `已推 ${task.touchDays} 天`) : h('span', { className: 'gg-days' }, '还没推过'),
            task.touchDays
              ? h(WeekStrip, { days: Array.from({ length: Math.min(12, task.touchDays) }, (_, cell) => `第 ${cell + 1} 天`) })
              : null),
          // The primary actions are always visible: the ✓ (§7 push mark) and the
          // 安排 segment (give this same task another execution day — a task may be
          // planned for several days, so this row stays where it is). The rest
          // (交给 Agent / 记一笔 / ↑↓ / 移出) show on hover or keyboard focus, and every
          // control is reachable by Tab.
          h('div', { className: 'gg-day-acts' },
            h('button', {
              type: 'button', className: `gg-btn pusht${row.pushed ? ' on' : ''}`, 'data-act': 'day-push',
              'aria-pressed': row.pushed ? 'true' : 'false', 'data-testid': 'gg-day-push',
              'aria-label': row.pushed ? '今天已推动，再点取消' : '推动',
              title: row.pushed ? '今天推动了这件事（再点一次取消）' : '今天推动了这件事',
              onClick: (event) => { event.stopPropagation(); onPushed(task.id, !row.pushed, planDay); },
            }, h(Icon, { name: 'check', small: true }), h('span', { className: 'lbl' }, '推动')),
            h('div', {
              role: 'group', 'aria-label': '安排日期', className: 'gg-seg',
              'data-testid': 'gg-day-schedule', 'data-act': 'day-schedule',
            },
            h('span', { className: 'gg-seg-l', title: '这件事还要在这些天做' }, h(Icon, { name: 'today', small: true })),
            [0, 1, 2, 3].map((offset) => {
              const day = dayFromToday(offset);
              const done = plannedDaysOf(task.id).includes(day);
              return h('button', {
                key: offset, type: 'button', className: 'gg-seg-b', 'data-offset': String(offset), 'data-day': day,
                'aria-pressed': done ? 'true' : 'false', 'aria-label': `安排到${dayLabel(offset)}`,
                disabled: offset === 0 || done,
                title: offset === 0 ? '今天：这一行本身' : (done ? `已经排在${dayWord(offset)}` : `排到${dayLabel(offset)}（这一行留在今天）`),
                onClick: (event) => { event.stopPropagation(); if (offset !== 0 && !done) onSchedule(task.id, day); },
              }, offset === 0 ? '今天' : dayWord(offset));
            })),
            h('span', { className: 'gg-more' },
              h(Btn, { icon: 'play', variant: 'primary', 'data-act': 'day-delegate', 'aria-label': '交给 Agent',
                onClick: (event) => { event.stopPropagation(); onDelegate(task); } }, '交给 Agent'),
              h(Btn, { icon: 'note', 'data-act': 'day-log', 'aria-label': '记一笔',
                onClick: (event) => { event.stopPropagation(); onLog(task.id); } }, '记一笔')),
            h('span', { style: { flex: 1 } }),
            h('span', { className: 'gg-more' },
              h(Btn, { icon: 'up', variant: 'ghost', 'data-act': 'day-up', title: '上移一位', 'aria-label': '上移一位', disabled: index === 0,
                onClick: (event) => { event.stopPropagation(); onMove(task.id, index, planDay); } }, '↑ 上移'),
              index < rows.length - 1
                ? h(Btn, { icon: 'down', variant: 'ghost', 'data-act': 'day-down', title: '下移一位', 'aria-label': '下移一位',
                  onClick: (event) => { event.stopPropagation(); onMove(task.id, index + 2, planDay); } }, '↓ 下移')
                : null,
              h(Btn, { icon: 'close', variant: 'ghost danger', 'data-act': 'day-remove', title: '从今天拿掉（任务本身还在，可撤销）',
                'aria-label': '移出当天', onClick: (event) => { event.stopPropagation(); onRemove(task.id, planDay); } }, '移出当天'))));
      };

      /** The live evening prompt: today's rows that were not pushed. */
      const unpushed = rows.length > 0 && !planDay ? rows.filter((row) => !row.pushed).length : 0;
      const body = rows.length === 0
        ? h(EmptyState, {
          icon: 'today',
          title: '今天还是空的',
          hint: '今天空了：从候选里挑一件加进今天，或者直接拆出今天第一件事。',
        },
        h(Btn, { icon: 'plus', variant: 'primary', onClick: onCreateTask }, '拆出今天第一件事'),
        h(Btn, { icon: 'inbox', variant: 'ghost', onClick: onGoInbox }, '去收集箱看看'))
        : rows.map((row, index) => dayRow(row, index));
      return h('div', { className: 'gg-today' },
        h('div', { className: 'gg-sec', 'data-testid': 'gg-today-head' },
          h('div', { className: 'gg-seg gg-dayswitch', role: 'group', 'aria-label': '安排哪一天' },
            [0, 1, 2, 3].map((offset) => h('button', {
              key: offset, type: 'button', className: 'gg-seg-b', 'data-act': 'switch-day', 'data-offset': String(offset),
              'aria-pressed': (planDay ?? null) === (offset === 0 ? null : dayFromToday(offset)) ? 'true' : 'false',
              title: offset === 0 ? '今天的列表' : `安排到${dayLabel(offset)}`,
              onClick: () => setPlanDay(offset === 0 ? null : dayFromToday(offset)),
            }, offset === 0 ? '今天' : dayWord(offset)))),
          h('span', { className: 'gg-today-date', 'data-testid': 'gg-today-date' },
            planDay ? `${dayLabel(dayOffset(planDay))} · 已排 ${rows.length} 件` : `今天 · ${todayHeadline(rows).date}`),
          !planDay && rows.length
            ? h('span', { className: 'gg-dim', 'data-testid': 'gg-today-pushed' }, `已推动 ${rows.filter((row) => row.pushed).length} / ${rows.length}`)
            : null,
          h('span', { style: { flex: 1 } }),
          h(Btn, { icon: 'plus', variant: 'ghost', onClick: onCreateTask }, '加一件')),
        h('div', { role: 'list', 'aria-label': planDay ? '这一天的列表' : '今天的列表', 'data-testid': 'gg-today-list' }, body),
        candidates.length ? h('section', { 'data-testid': 'gg-candidates', 'aria-label': '候选' },
          h('div', { className: 'gg-sec', style: { marginTop: 10 } },
            h('span', null, `候选 ${candidates.length}`),
            h('span', { className: 'gg-dim' }, '每条都写着为什么现在提它')),
          h('div', { className: 'gg-cands' }, candidates.map(({ task, why }) => h('div', { key: task.id, className: 'gg-cand', 'data-testid': 'gg-cand', 'data-task-id': task.id },
            h('span', { className: `gg-why ${why}` }, CAND_WHY[why] ?? why),
            h('span', { className: 'gg-ct', title: pathText(null, tasks, task) }, task.title),
            h('span', { className: 'gg-cp' }, pathText(null, tasks, task)),
            h(Btn, { icon: 'plus', variant: 'ghost', iconOnly: true, className: 'gg-cand-add', title: '加进今天',
              'aria-label': `把「${task.title}」加进今天`,
              onClick: () => onPick(task.id) }))))) : null,
        unpushed ? h('div', { className: 'gg-evening', 'data-testid': 'gg-evening' },
          h(Icon, { name: 'route', small: true }),
          h('span', null, `今天还有 ${unpushed} 件没打勾`),
          h('span', { className: 'gg-dim' }, '推动了就点 ✓；没做的留着——明天打开时会自动接过来。')) : null);
    }

    /**
     * The inline 记一笔 a today row opens: one required sentence, nothing else
     * (text is required, HANDOFF §6.6; type/minutes were dropped 2026-12-12).
     */
    function DayLogForm({ task, onSubmit, onCancel }) {
      const [text, setText] = React.useState('');
      const submit = () => {
        const value = text.trim();
        if (value) onSubmit({ text: value, logKind: 'think' });
      };
      return h('form', {
        className: 'gg-day-log', 'data-testid': 'gg-day-log',
        onClick: (event) => event.stopPropagation(),
        onMouseDown: (event) => event.stopPropagation(),
        onSubmit: (event) => { event.preventDefault(); submit(); },
        onKeyDown: (event) => { if (event.key === 'Escape') { event.preventDefault(); onCancel(); } },
      },
      h('div', { className: 'gg-sec', style: { margin: 0 } }, h('span', null, `记一笔 · ${task.title}`)),
      h('textarea', {
        className: 'gg-input', autoFocus: true, value: text,
        placeholder: '一句：这步做了什么？空着不能保存。', 'aria-label': '记一笔',
        onChange: (event) => setText(event.target.value),
        onKeyDown: (event) => {
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); }
        },
      }),
          h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end' } },
            h('button', { type: 'button', className: 'gg-btn tiny ghost', onClick: onCancel }, '取消'),
            h('button', { type: 'submit', className: 'gg-btn tiny', disabled: !text.trim() }, '记下')));
    }

    /** One tree row plus its subtree. */
    function TreeRow(props) {
      const {
        task, depth, tasks, links, executors, selected, onSelect, onToggle, onAddChild, onAddToday,
        onKeyDownCapture, onDragStart, onDragOver, onDrop, dropHint, onMove, siblings, index,
      } = props;
      const kids = childrenOf(tasks, task.id);
      const hasKids = kids.length > 0;
      const progress = hasKids ? progressOf(tasks, task.id) : null;
      const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
      const blocked = isBlocked(links, tasks, task.id);
      const mine = executors.filter((executor) => executor.taskId === task.id);
      const park = parkedAncestor(tasks, task.id);
      const expanded = hasKids && !task.collapsed && !park;
      return h(React.Fragment, null,
        h('div', {
          className: `gg-row ${task.status} ${selected ? 'sel' : ''} ${park ? 'parked' : ''} ${dropHint ? `dragover-${dropHint}` : ''}`,
          // CSS caps the phone indent at three levels; the badge says the level
          // is deeper instead of pushing the title off screen.
          style: { '--gg-depth': depth },
          'data-depth': depth,
          onClick: () => onSelect(task),
          role: 'treeitem',
          tabIndex: 0,
          draggable: true,
          'aria-level': depth + 1,
          'aria-expanded': hasKids ? expanded : undefined,
          'aria-selected': selected ? 'true' : 'false',
          onKeyDown: (event) => {
            if (event.key === 'Enter') onSelect(task);
            // ↑↓ on the row mirror the row's own buttons (keyboard fallback to dragging).
            if (event.key === 'ArrowUp' && index > 0) { event.preventDefault(); onMove?.(task, 'up'); }
            if (event.key === 'ArrowDown' && index < siblings.length - 1) { event.preventDefault(); onMove?.(task, 'down'); }
            // → / ← open and close the branch without reaching for the caret.
            if (event.key === 'ArrowRight' && hasKids && !expanded) { event.preventDefault(); onToggle(task); }
            if (event.key === 'ArrowLeft' && hasKids && expanded) { event.preventDefault(); onToggle(task); }
          },
          onDragStart: (event) => {
            // A drag begun on the row's own button is not a row drag: letting it through
            // makes the browser drop that button's mousedown, so its click never fires.
            const grabbed = event.target.closest?.('button');
            if (grabbed && grabbed !== event.currentTarget) { event.preventDefault(); return; }
            onDragStart(event, task);
          },
          onDragOver: (event) => onDragOver(event, task),
          onDrop: (event) => onDrop(event, task),
          onDragEnd: () => onDrop(null, null),
        },
        h('button', {
          type: 'button', className: 'gg-caret', tabIndex: hasKids ? 0 : -1,
          'aria-label': expanded ? '收起' : '展开',
          onClick: (event) => { event.stopPropagation(); if (hasKids) onToggle(task); },
        }, hasKids ? (expanded ? h(Icon, { name: 'chevronDown', small: true }) : h(Icon, { name: 'chevronRight', small: true })) : ''),
        h('span', { className: `gg-dot ${task.status}`, title: STATUS_LABEL[task.status] }),
        h('span', { className: 'gg-name' }, task.title),
        depth > 3 ? h('span', { className: 'gg-tag gg-deep', title: `第 ${depth + 1} 层（窄屏缩进到此为止）` }, '更深') : null,
        parkedOnly(task, park) ? h('span', { className: 'gg-tag', 'data-parked': String(park.days) }, h(Icon, { name: 'pause', small: true }), '⏸', `${park.days} 天`) : null,
        blocked ? h('span', { className: 'gg-tag lock', title: '上游未完成', 'data-testid': 'lock' },
          h(Icon, { name: 'lock', small: true }), '等上游') : null,
        hasKids
          ? [h('span', { key: 'bar', className: 'gg-bar-meter', title: `${progress.done}/${progress.total} 个叶子完成` }, h('i', { style: { width: `${pct}%` } })),
            h('span', { key: 'num', className: 'gg-num' }, `${progress.done}/${progress.total}`)]
          : null,
        mine.length ? h('span', { className: 'gg-exec', title: `${mine.length} 个执行者` },
          mine.slice(0, 3).map((executor) => h('span', { key: executor.id }, executor.kind === 'session' ? '💬' : '👤'))) : null,
        task.touchDays ? h('span', { className: 'gg-num' }, `${task.touchDays} 天前推过`) : null,
        h('span', { className: 'gg-acts' },
          h('button', { type: 'button', className: 'gg-btn tiny ghost', title: '上移一位', 'aria-label': '上移一位', 'data-act': 'move-up',
            disabled: index === 0, onClick: (event) => { event.stopPropagation(); onMove(task, 'up'); } }, '↑'),
          h('button', { type: 'button', className: 'gg-btn tiny ghost', title: '下移一位', 'aria-label': '下移一位', 'data-act': 'move-down',
            disabled: index === siblings.length - 1, onClick: (event) => { event.stopPropagation(); onMove(task, 'down'); } }, '↓'),
          h('button', { type: 'button', className: 'gg-btn tiny ghost wide', title: '在这件事下面加一件事', 'aria-label': '加子任务', 'data-act': 'add-child',
            onClick: (event) => { event.stopPropagation(); onAddChild(task); } },
          h(Icon, { name: 'plus', small: true }), h('span', { className: 'lbl' }, '子任务')),
          // Hover reachable 加入今天: the footer button exists, but a row action is
          // where a person looks while reading the tree.
          h('button', { type: 'button', className: 'gg-btn tiny wide', 'data-act': 'add-today', title: '加进今天的顺序', 'aria-label': '加入今天',
            onClick: (event) => { event.stopPropagation(); onAddToday?.(task); } },
          h(Icon, { name: 'today', small: true }), h('span', { className: 'lbl' }, '加入今天'))),
        ),
        expanded ? kids.map((kid, kidIndex) => h(TreeRow, {
          ...props,
          key: kid.id, task: kid, depth: depth + 1, selected: selected === kid.id || selected?.id === kid.id,
          siblings: kids, index: kidIndex,
        })) : null,
      );
    }

    /** Whether the pause badge belongs on this row (the nearest parked task prints it once). */
    function parkedOnly(task, park) {
      return Boolean(park) && park.task.id === task.id;
    }

    /** 结构树 view. */
    /**
     * 结构树: the task tree. `onSelect(task)` receives the task object, exactly as
     * the row buttons (`showMove`, `onMove`, `onAddChild`) expect; the page opens it
     * and loads its timeline, so the drawer and the marked row always agree.
     * @param {object} props - see the destructuring below.
     * @returns {any} the view.
     */
    function TreeView({ graph, tasks, links, executors, selected, onSelect, onToggle, onAddChild, onAddToday, onMove, onReorder, showMove, dropHint, drag, onCreateGraph, onAddRoot }) {
      const roots = childrenOf(tasks, null);
      if (!graph) return h(EmptyState, { icon: 'graph', title: '还没有图', hint: '图是一件事的整体：一张图下面是一棵树，叶子才是能推进的事。' },
        h(Btn, { icon: 'plus', variant: 'primary', onClick: onCreateGraph }, '新建一张图'));
      return h('div', { className: 'gg-tree', role: 'tree', 'aria-label': `${graph.name} 结构树` },
        roots.length === 0 ? h(EmptyState, {
          icon: 'tree', title: '这张图还没拆开', hint: '先写一个根任务（比如「上线」），再在它下面加可以真正推进的子任务。',
        }, h(Btn, { icon: 'plus', variant: 'primary', onClick: onAddRoot }, '加一个根任务'))
          : roots.map((task, index) => h(TreeRow, {
            key: task.id, task, depth: 0, tasks, links, executors,
            selected, onSelect, onToggle, onAddChild, onAddToday, onMove, onReorder, showMove,
            siblings: roots, index,
            onKeyDownCapture: undefined,
            onDragStart: drag.start, onDragOver: drag.over, onDrop: drag.drop,
            dropHint: dropHint?.taskId === task.id ? dropHint.mode : undefined,
          })),
      );
    }

    /**
     * 依赖 view (HANDOFF §3.3): 上游 → 当前 → 下游 for one task, plus 下一步,
     * 相关 and this chain's sessions.
     *
     * The task list is "today first, then every other open leaf", so the page is
     * useful before anything is in today — the old version only listed today's
     * rows and said "今天还没有任务" on day one.
     */
    function DepsView({ rows, tasks, links, executors, execStates, pick, setPick, onOpen, onAddWave, onAddLink, onCreateTask }) {
      const open = tasks.filter((task) => task.status !== 'done' && task.status !== 'dropped');
      const todayIds = rows.map((row) => row.taskId);
      const usable = open.filter((task) => !parkedAncestor(tasks, task.id));
      const containers = open.filter((task) => isContainer(tasks, task.id));
      const leaves = usable.filter((task) => !isContainer(tasks, task.id));
      // 可推进: every usable leaf (today's leaves lead, with their today rank;
      // blocked leaves stay in place with a soft 等上游 hint). Containers are
      // listed separately and never enter 可推进 or 下一波.
      const ordered = [
        ...todayIds.map((id) => leaves.find((task) => task.id === id)).filter(Boolean),
        ...leaves.filter((task) => !todayIds.includes(task.id)),
      ];
      const selectable = [...ordered, ...containers];
      const currentId = pick && selectable.some((candidate) => candidate.id === pick) ? pick : selectable[0]?.id;
      const task = selectable.find((candidate) => candidate.id === currentId);
      if (!task) {
        return h(EmptyState, {
          icon: 'graph',
          title: '这张图还没有可排的事',
          hint: '依赖看的是「谁等谁」。先加一件能推进的事，再给它加上游。',
        },
        h(Btn, { icon: 'plus', variant: 'primary', onClick: onCreateTask }, '加一件事'));
      }
      const upstream = links.filter((link) => link.kind === 'depends' && link.fromTaskId === task.id)
        .map((link) => tasks.find((candidate) => candidate.id === link.toTaskId)).filter(Boolean);
      const downstream = links.filter((link) => link.kind === 'depends' && link.toTaskId === task.id)
        .map((link) => tasks.find((candidate) => candidate.id === link.fromTaskId)).filter(Boolean);
      const relates = links.filter((link) => link.kind === 'relates' && (link.fromTaskId === task.id || link.toTaskId === task.id))
        .map((link) => tasks.find((candidate) => candidate.id === (link.fromTaskId === task.id ? link.toTaskId : link.fromTaskId)))
        .filter(Boolean);
      // 下一波: usable leaves that nothing unfinished waits on and today hasn't
      // scheduled — never containers (a container is a grouping reference).
      const wave = leaves.filter((candidate) => !isBlocked(links, tasks, candidate.id)
        && !todayIds.includes(candidate.id));
      const parentTask = task.parentId ? tasks.find((candidate) => candidate.id === task.parentId) : null;
      const todayRank = (id) => todayIds.indexOf(id);
      const itemTags = (item) => {
        const counts = childCounts(tasks, item.id);
        const pending = pendingUpstream(links, tasks, item.id);
        const ups = upstreamTasks(links, tasks, item.id);
        const locked = pending.length > 0;
        const unlocked = !locked && ups.length > 0 && ups.every((up) => up.status === 'done');
        return [
          counts.total > 0
            ? h('span', { key: 'combo', className: 'gg-tag combo', 'data-testid': 'gg-dep-combo' },
              `${counts.total} 子任务 · ${counts.open} 未完成`)
            : null,
          locked
            ? h('span', {
              key: 'lock', className: 'gg-tag lock', 'data-testid': 'gg-dep-blocked',
              title: `🔒 等 ${pending.map((up) => up.title).join('、')}`,
            },
            h(Icon, { name: 'lock', small: true }),
            h('span', { className: 'gg-dep-tag-text' }, `等 ${pending.map((up) => up.title).join('、')}`))
            : null,
          unlocked
            ? h('span', { key: 'unlocked', className: 'gg-tag unlocked', 'data-testid': 'gg-dep-unlocked' }, '上游已完成')
            : null,
        ];
      };
      const depRow = (item, container) => {
        const rank = container ? -1 : todayRank(item.id);
        return h('button', {
          key: item.id, type: 'button', className: 'gg-dep-item', 'data-testid': 'gg-dep-item',
          'data-task-id': item.id, 'data-group': container ? 'container' : 'leaf',
          'aria-current': item.id === currentId ? 'true' : undefined,
          onClick: () => setPick(item.id),
        },
        h('span', { className: 'gg-rank' }, rank >= 0 ? String(rank + 1) : ''),
        h('span', { className: `gg-dot ${item.status}` }),
        h('span', { className: 'gg-dn', title: pathText(null, tasks, item) }, item.title),
        itemTags(item));
      };
      const node = (item, current = false) => {
        const counts = childCounts(tasks, item.id);
        return h('div', {
          key: item.id, className: `gg-dep-node ${current ? 'current' : ''}`, onClick: () => onOpen(item.id), role: 'button', tabIndex: 0,
          onKeyDown: (event) => { if (event.key === 'Enter') onOpen(item.id); },
        },
        h('span', { className: `gg-dot ${item.status}` }),
        h('span', { className: 'gg-name', style: { flex: 1, minWidth: 0 } }, item.title),
        counts.total > 0
          ? h('span', { className: 'gg-tag combo', 'data-testid': 'gg-dep-node-combo' }, `${counts.total} 子任务`)
          : null,
        isBlocked(links, tasks, item.id) && !current ? h('span', { className: 'gg-tag lock' }, h(Icon, { name: 'lock', small: true }), '等上游') : null,
        h('span', { className: 'gg-num' }, item.status === 'done' ? '已完成' : STATUS_LABEL[item.status]),
        h('span', { className: 'gg-num' }, `${executors.filter((executor) => executor.taskId === item.id && executor.kind !== 'human').length} 会话`));
      };
      return h('div', { className: 'gg-deps-layout' },
        // Left: 可推进 leaves, then containers as a separate grouping reference.
        // A plain list of buttons, not a tablist: the page's tablist is the view
        // switcher, and a second one only made the "selected tab" ambiguous.
        h('div', { className: 'gg-dep-list', role: 'list', 'aria-label': '选一件事看依赖' },
          h('div', { className: 'gg-sec gg-dep-sec' },
            h('span', null, `可推进的 ${ordered.length} 件`)),
          ordered.length
            ? ordered.map((item) => depRow(item, false))
            : h('div', { className: 'gg-dep-empty-note' }, '没有可推进的叶子'),
          h('div', { className: 'gg-sec gg-dep-sec', style: { marginTop: 14 } },
            h('span', null, '容器 · 不能开工，只作为分组参考')),
          containers.length
            ? containers.map((item) => depRow(item, true))
            : h('div', { className: 'gg-dep-empty-note' }, '没有容器')),
        // Middle: 上游 → 当前 → 下游 for the chosen task (depends only).
        h('div', { style: { minWidth: 0 } },
          h('div', { className: 'gg-deps' },
            h('div', { className: 'gg-dep-group' },
              h('label', null, h(Icon, { name: 'up', small: true }), `上游 · 先做完这些（${upstream.length}）`),
              upstream.length ? upstream.map((item) => node(item))
                : h('div', { className: 'gg-deps-empty', style: { padding: '18px 16px' } },
                  h('span', null, '没有上游：这件事现在就能开工。'),
                  h(Btn, { icon: 'plus', variant: 'ghost', onClick: () => onAddLink(task, 'depends') }, '加上游'))),
            h('div', { className: 'gg-arrow' }, h(Icon, { name: 'cornerDown', small: true })),
            h('div', { className: 'gg-dep-group' },
              h('label', null, h(Icon, { name: 'spark', small: true }), todayRank(task.id) >= 0 ? `当前 · 今天的第 ${todayRank(task.id) + 1} 件` : '当前'),
              parentTask
                ? h('div', { className: 'gg-dep-belongs' },
                  h('span', null, '属于：'),
                  h('button', {
                    type: 'button', className: 'gg-link', 'data-act': 'deps-open-parent',
                    title: `打开父任务「${parentTask.title}」`,
                    onClick: () => onOpen(parentTask.id),
                  }, pathText(null, tasks, parentTask)))
                : null,
              node(task, true)),
            downstream.length ? h('div', { className: 'gg-arrow' }, h(Icon, { name: 'cornerDown', small: true })) : null,
            downstream.length ? h('div', { className: 'gg-dep-group' },
              h('label', null, h(Icon, { name: 'down', small: true }), `下游 · 做完这件事再说（${downstream.length}）`),
              downstream.map((item) => node(item))) : null)),
        // Right: 下一波 (leaves only), 相关, and the chain's sessions.
        h('div', { className: 'gg-deps-side' },
          h('div', { className: 'gg-card', 'data-testid': 'gg-wave' },
            h('h3', null, '下一波'),
            h('div', { className: 'gg-kv' }, h('span', null, `有 ${wave.length} 件叶子不卡在任何人后面，今天还没排。`)),
            wave.length
              ? h('div', { className: 'gg-chips', style: { marginBottom: 8 } },
                wave.map((item) => h('span', { key: item.id, className: 'gg-chip', style: { cursor: 'default' }, title: pathText(null, tasks, item) }, item.title)))
              : h('div', { className: 'gg-kv gg-dim' }, '现在没有可加入今天的叶子。'),
            wave.length
              ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h(Btn, { icon: 'today', 'data-act': 'wave-to-today', onClick: () => onAddWave(wave.map((item) => item.id)) }, '把这一波加进今天'))
              : null),
          h('div', { className: 'gg-card' }, h('h3', null, '相关'),
            relates.length ? relates.map((item) => h('div', { key: item.id, className: 'gg-kv', style: { cursor: 'pointer' }, onClick: () => onOpen(item.id) },
              h(Icon, { name: 'link', small: true }), h('span', null, item.title))) : h('span', { className: 'gg-dim' }, '没有相关任务')),
          h('div', { className: 'gg-card' }, h('h3', null, '这条链上的执行者'),
            (() => {
              const chain = new Set([task.id, ...upstream.map((item) => item.id), ...downstream.map((item) => item.id)]);
              const mine = executors.filter((executor) => chain.has(executor.taskId))
                .map((executor) => ({ executor, state: execStates?.get(executor.id) ?? 'idle' }));
              return mine.length ? mine.map(({ executor, state }) => {
                const group = sessionStateGroup(state);
                return h('div', { key: executor.id, className: 'gg-kv' },
                  executor.kind === 'human'
                    ? h(React.Fragment, null,
                      h('span', { 'aria-hidden': 'true' }, '👤'),
                      h('b', { className: 'gg-exec-label' }, executor.label),
                      h('span', { className: 'gg-dim' }, '人'))
                    : h(React.Fragment, null,
                      h('span', { className: 'gg-dot', style: { background: state === 'running' ? 'var(--dsw-alias-state-business-primary)' : state === 'failed' ? 'var(--dsw-alias-state-error-primary)' : (state === 'pending' || state === 'unread') ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-tertiary)' } }),
                      h('b', { className: 'gg-exec-label' }, executor.label),
                      h('span', { className: 'gg-dim', 'data-testid': 'gg-exec-status', 'data-group': group, 'data-state': state }, sessionStateLabel(state))));
              })
                : h('span', { className: 'gg-dim' }, '这条链上还没有执行者');
            })())),
      );
    }

    /** 收集箱: one line per captured idea. */
    function InboxView({ graphTasks, graphs, onSettle, onDelete, onOpenTask }) {
      if (graphTasks.length === 0) {
        return h(EmptyState, { icon: 'inbox', title: '收集箱是空的', hint: '想到什么就写一句，不用现在决定它归哪张图。之后在「安置」里再定。' });
      }
      return h('div', null,
        graphTasks.map((task) => h('div', { key: task.id, className: 'gg-inbox-item' },
          h('span', { className: `gg-dot ${task.status}` }),
          h('div', { className: 'gg-it', style: { cursor: 'pointer' }, onClick: () => onOpenTask(task.id) },
            h('div', null, task.title),
            h('div', { className: 'gg-dim', style: { fontSize: 11 } }, `${fmtTime(task.createdAt)} 记下`)),
          h('div', { className: 'gg-acts' },
            h(Btn, { icon: 'tree', onClick: () => onSettle(task) }, '安置'),
            h(Btn, { icon: 'close', variant: 'ghost danger', onClick: () => onDelete(task) }, '删掉')))));
    }

    /** 安置弹窗: pick the graph and the parent for one inbox item. */
    function SettleModal({ task, graphs, parentOf, onCancel, onSubmit }) {
      const [graphId, setGraphId] = React.useState(graphs[0]?.id ?? '');
      const [parentId, setParentId] = React.useState('');
      const parents = parentOf(graphId);
      React.useEffect(() => { setParentId(''); }, [graphId]);
      // The backdrop is not a cancel button: a click that misses the dialog is
        // often a miss, and cancelling there loses what was already typed.
        // The backdrop is not a cancel button: a click that misses the dialog is
      // often a miss, and cancelling there loses what was already typed.
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('form', {
          className: 'gg-modal', role: 'dialog', 'aria-modal': true, 'aria-label': '安置',
          onSubmit: (event) => { event.preventDefault(); if (graphId) onSubmit(graphId, parentId || null); },
          onKeyDown: (event) => { if (event.key === 'Escape') onCancel(); },
        },
        h('h2', null, `把「${task.title}」安置到…`),
        graphs.length === 0 ? h('p', { className: 'gg-dim' }, '还没有图，先建一张。') : null,
        h('label', { className: 'gg-field' }, '图',
          h('select', { className: 'gg-input', value: graphId, autoFocus: true, onChange: (event) => setGraphId(event.target.value) },
            graphs.map((item) => h('option', { key: item.id, value: item.id }, item.name)))),
        h('label', { className: 'gg-field' }, '父任务',
          h('select', { className: 'gg-input', value: parentId, onChange: (event) => setParentId(event.target.value) },
            h('option', { value: '' }, '（作为图根）'),
            parents.map((item) => h('option', { key: item.id, value: item.id }, item.title)))),
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn', onClick: onCancel }, '取消'),
          h('button', { type: 'submit', className: 'gg-btn primary', disabled: !graphId }, '安置'))),
      );
    }

    /**
     * The pending receipt of a task, judged with the four actions of HANDOFF §6.3.
     *
     * 打回 and 追加指令 both *say something*: the host refuses a reject without
     * text, so the reason field is part of the action, not an afterthought.
     */
    function JudgeActions({ taskId, onJudge }) {
      const [mode, setMode] = React.useState(null);
      const [text, setText] = React.useState('');
      if (mode === 'reject' || mode === 'instruct') {
        const label = mode === 'reject' ? '打回的原因（它会照着改）' : '追加一句指令（排队给它）';
        return h('div', { 'data-testid': mode === 'reject' ? 'gg-reject-form' : 'gg-instruct-form' },
          h('div', { className: 'gg-field' }, label,
            h('textarea', {
              className: 'gg-input', autoFocus: true, value: text,
              'data-testid': mode === 'reject' ? 'gg-reject-reason' : 'gg-instruct-text',
              'aria-label': label, onChange: (event) => setText(event.target.value),
            })),
          h('div', { style: { display: 'flex', gap: 4, justifyContent: 'flex-end' } },
            h('button', { type: 'button', className: 'gg-btn tiny ghost', onClick: () => { setMode(null); setText(''); } }, '取消'),
            h('button', { type: 'button', className: 'gg-btn tiny primary', disabled: !text.trim(),
              onClick: () => onJudge(taskId, mode, text.trim()) }, mode === 'reject' ? '确认打回' : '发出去')));
      }
      return h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
        h('button', { type: 'button', className: 'gg-btn tiny primary', onClick: () => onJudge(taskId, 'accept') }, '接受'),
        h('button', { type: 'button', className: 'gg-btn tiny', onClick: () => setMode('instruct') }, '追加指令'),
        h('button', { type: 'button', className: 'gg-btn tiny', onClick: () => setMode('reject') }, '打回'),
        h('button', { type: 'button', className: 'gg-btn tiny', onClick: () => onJudge(taskId, 'close') }, '接受并关闭'));
    }

    /** One editable text field: shows the value, opens a box when clicked. */
    function EditableText({ label, value, placeholder, multiline, onSave }) {
      const [draft, setDraft] = React.useState(null);
      const editing = draft !== null;
      if (!editing) {
        return h('div', {
          className: 'gg-kv', style: { cursor: 'text', alignItems: 'flex-start' },
          role: 'button', tabIndex: 0, 'aria-label': `${label}：点这里修改`,
          onClick: () => setDraft(value ?? ''),
          onKeyDown: (event) => { if (event.key === 'Enter') setDraft(value ?? ''); },
        },
        h('span', { className: 'gg-dim', style: { flex: 'none', minWidth: 44 } }, label),
        h('span', { style: { whiteSpace: 'pre-wrap', flex: 1, minWidth: 0, color: value ? undefined : 'var(--dsw-alias-label-tertiary)' } },
          value || placeholder));
      }
      return h('form', {
        className: 'gg-field',
        onSubmit: (event) => { event.preventDefault(); onSave(draft); setDraft(null); },
      },
      h('span', null, label),
      h(multiline ? 'textarea' : 'input', {
        className: 'gg-input', autoFocus: true, value: draft,
        onChange: (event) => setDraft(event.target.value),
        onKeyDown: (event) => {
          if (event.key === 'Escape') { event.preventDefault(); setDraft(null); }
          if (event.key === 'Enter' && !multiline) { event.preventDefault(); onSave(draft); setDraft(null); }
        },
      }),
      h('div', { style: { display: 'flex', gap: 4, justifyContent: 'flex-end' } },
        h('button', { type: 'button', className: 'gg-btn tiny ghost', onClick: () => setDraft(null) }, '取消'),
        h('button', { type: 'submit', className: 'gg-btn tiny' }, '保存')));
    }

    /** A `YYYY-MM-DD` string for a day field (empty when the task has none). */
    function dayString(at) {
      if (!at) return '';
      const d = new Date(at);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    /** Local start-of-day epoch for a `YYYY-MM-DD` string, or null. */
    function dayEpoch(value) {
      if (!value) return null;
      const [year, month, day] = value.split('-').map(Number);
      if (!year || !month || !day) return null;
      return new Date(year, month - 1, day).getTime();
    }

    /** 标题 / 正文 / 验收 / 周期: the fields HANDOFF §5.5 lists, editable in place. */
    function TaskFields({ task, onEdit }) {
      return h('div', { className: 'gg-card' },
        h('h3', null, '这件事'),
        h(EditableText, { label: '标题', value: task.title, placeholder: '还没写', onSave: (value) => onEdit({ title: value }) }),
        h(EditableText, { label: '目标', value: task.body, placeholder: '点开写一句目标（会进上下文包）', multiline: true, onSave: (value) => onEdit({ body: value }) }),
        h(EditableText, { label: '验收', value: task.acceptance, placeholder: '点开写验收标准', multiline: true, onSave: (value) => onEdit({ acceptance: value }) }),
        h('div', { className: 'gg-kv', style: { flexWrap: 'nowrap' } },
          h('span', { className: 'gg-dim', style: { minWidth: 44, flex: 'none' } }, '周期'),
          h('input', {
            className: 'gg-input', style: { width: 118, flex: 'none' }, type: 'date', value: dayString(task.startAt),
            'aria-label': '开始日', onChange: (event) => onEdit({ startAt: dayEpoch(event.target.value) }),
          }),
          h('span', { className: 'gg-dim' }, '→'),
          h('input', {
            className: 'gg-input', style: { width: 118, flex: 'none' }, type: 'date', value: dayString(task.dueAt),
            'aria-label': '截止日', onChange: (event) => onEdit({ dueAt: dayEpoch(event.target.value) }),
          }),
          task.dueAt && task.dueAt < Date.now() && task.status !== 'done' && task.status !== 'dropped'
            ? h('span', { className: 'gg-tag warn', style: { flex: 'none' } }, '已逾期') : null));
    }

    /**
     * One executor row in the task drawer, with an inline rename editor.
     *
     * The edited name is this mount's display name ("它在这件事上做什么"),
     * never the DSH session title. Enter saves, Esc cancels, and an empty name
     * cannot be saved (the host PATCH rejects it as well). A human row has no
     * status/open action, matching its "name on the task" semantics.
     */
    function ExecutorRow({ executor, state, onOpenSession, onDetach, onRename, onArchive }) {
      const group = sessionStateGroup(state);
      const archivedSessionIds = React.useSyncExternalStore(
        subscribeArchivedSessions,
        getArchivedSessionIdsSnapshot,
        getArchivedSessionIdsSnapshot,
      );
      const [draft, setDraft] = React.useState(null);
      const [saving, setSaving] = React.useState(false);
      const editing = draft !== null;
      const human = executor.kind === 'human';
      const archived = !human && isExecutorArchived(executor);
      const sessionArchived = !human && isSessionArchived(executor.sessionId, archivedSessionIds);
      const trimmed = editing ? draft.trim() : '';
      const canSave = trimmed !== '' && !saving;
      const start = () => { setDraft(executor.label || executor.sessionId || ''); };
      const cancel = () => { if (!saving) setDraft(null); };
      const save = async () => {
        if (!canSave) return;
        setSaving(true);
        try {
          const ok = await onRename(executor, trimmed);
          if (ok) setDraft(null);
        } finally {
          setSaving(false);
        }
      };
      const name = executor.label || (human ? '人' : executor.sessionId || '未命名');
      return h('div', {
        className: 'gg-exec-row',
        'data-testid': human ? 'gg-exec-row-human' : 'gg-exec-row-session',
        'data-executor-id': executor.id,
        'data-archived': archived ? 'true' : undefined,
        'data-session-archived': sessionArchived ? 'true' : undefined,
      },
      h('span', { className: 'gg-exec-ico', 'aria-hidden': 'true' }, human ? '👤' : h(Icon, { name: 'message', small: true })),
      h('div', { className: 'gg-exec-meta' },
        editing
          ? h('form', {
            className: 'gg-exec-rename', 'data-testid': 'gg-exec-rename-form',
            onSubmit: (event) => { event.preventDefault(); void save(); },
          },
          h('input', {
            className: 'gg-input gg-exec-rename-input',
            'data-testid': 'gg-exec-rename-input', 'aria-label': '执行者显示名',
            placeholder: '它在这件事上做什么（显示名）', autoFocus: true,
            value: draft, maxLength: 80, disabled: saving,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Escape') { event.preventDefault(); cancel(); }
              if (event.key === 'Enter') { event.preventDefault(); void save(); }
            },
          }),
          h('div', { className: 'gg-exec-rename-actions' },
            trimmed === ''
              ? h('span', { className: 'gg-exec-sub', 'data-testid': 'gg-exec-rename-hint' }, '名字不能为空')
              : null,
            h('button', {
              type: 'button', className: 'gg-btn tiny ghost', 'data-testid': 'gg-exec-rename-cancel',
              disabled: saving, onClick: cancel,
            }, '取消'),
            h('button', {
              type: 'submit', className: 'gg-btn tiny', 'data-testid': 'gg-exec-rename-save', disabled: !canSave,
            }, '保存')))
          : h(React.Fragment, null,
            h('b', { className: 'gg-exec-label', title: executor.label }, name),
            h('span', { className: 'gg-exec-subline' },
              human
                ? h('span', { className: 'gg-exec-sub', title: executor.note || '' }, executor.note ? `人 · ${executor.note}` : '人')
                : h('span', {
                  className: `gg-exec-sub${state === 'failed' ? ' failed' : ''}`,
                  'data-testid': 'gg-exec-status', 'data-group': group, 'data-state': state,
                }, sessionStateLabel(state)),
              !human && archived ? h('span', { className: 'gg-tag archived', 'data-testid': 'gg-exec-archived' }, '已归档') : null,
              sessionArchived ? h('span', {
                className: 'gg-tag archived', 'data-testid': 'gg-exec-session-archived',
                title: '这个会话仍在 DSH 工作区归档中',
              }, '会话已归档') : null,
              !human && executor.orphaned ? h('span', { className: 'gg-tag warn' }, '会话已不在') : null))),
      !editing
        ? h('span', { className: 'gg-exec-actions' },
          h('button', {
            type: 'button', className: 'gg-btn tiny ghost', 'data-testid': 'gg-exec-rename',
            title: '改它在这件事上做什么的显示名（不修改 DSH 会话标题）',
            disabled: saving, onClick: start,
          }, '改名'),
          !human && executor.sessionId && !executor.orphaned
            ? (sessionArchived
              ? h('button', {
                type: 'button', className: 'gg-btn tiny ghost', 'data-testid': 'gg-exec-unarchive-open',
                title: '先在 DSH 取消归档，再打开原会话',
                onClick: () => onOpenSession(executor.sessionId),
              }, '取消归档并打开')
              : h('button', {
                type: 'button', className: 'gg-btn tiny ghost', 'data-testid': 'gg-exec-open',
                onClick: () => onOpenSession(executor.sessionId),
              }, '打开'))
            : null,
          // Archive is per mount and reversible. While its DSH session is still
          // natively archived, 恢复 is withheld so the user cannot bypass that
          // archive; 取消归档并打开 above is the only way forward (issue #56/#55).
          !human && !archived
            ? h('button', {
              type: 'button', className: 'gg-btn tiny ghost', 'data-testid': 'gg-exec-archive',
              title: '归档这条执行者：保留挂载与会话，只是不再影响任务徽标',
              onClick: () => onArchive?.(executor, true),
            }, '归档')
            : null,
          !human && archived && !sessionArchived
            ? h('button', {
              type: 'button', className: 'gg-btn tiny ghost', 'data-testid': 'gg-exec-restore',
              title: '恢复这条执行者，让它重新参与任务徽标聚合',
              onClick: () => onArchive?.(executor, false),
            }, '恢复')
            : null,
          h('button', { type: 'button', className: 'gg-btn tiny ghost', onClick: () => onDetach(executor) }, '移除'))
        : null);
    }

    /**
     * 右侧任务抽屉。It is an overlay: it sits next to 今日's session bar, so a
     * receipt can be judged without leaving the day's order (HANDOFF §3.6).
     */
    function TaskDrawer({
      graph, tasks, task, links, executors, execStates, events, receiptEvents, onClose, onLog, onAddExecutor,
      onRenameExecutor, onArchiveExecutor,
      onOpenSession, onDetach, onOpenTask, onPark, onUnpark, onToggleStatus,
      onSetStatus, onEdit, onUnlink, onAddLink, onJudge, onAddToday, inToday, onMoveTask,
      onSchedule, dayPlans = [],
    }) {
      if (!task) {
        return h('div', { className: 'gg-side empty' },
          h('div', { className: 'gg-empty' }, '选一个任务，看它的上下游与执行者。'));
      }
      const upstream = links.filter((link) => link.kind === 'depends' && link.fromTaskId === task.id)
        .map((link) => ({ link, task: tasks.find((candidate) => candidate.id === link.toTaskId) })).filter((row) => row.task);
      const downstream = links.filter((link) => link.kind === 'depends' && link.toTaskId === task.id)
        .map((link) => tasks.find((candidate) => candidate.id === link.fromTaskId)).filter(Boolean);
      const relates = links.filter((link) => link.kind === 'relates' && (link.fromTaskId === task.id || link.toTaskId === task.id))
        .map((link) => ({ link, task: tasks.find((candidate) => candidate.id === (link.fromTaskId === task.id ? link.toTaskId : link.fromTaskId)) }))
        .filter((row) => row.task);
      const mine = executors.filter((executor) => executor.taskId === task.id)
        .map((executor) => ({ executor, state: execStates?.get(executor.id) ?? 'idle' }));
      const receipt = pendingReceipt(task, receiptEvents);
      const park = parkedAncestor(tasks, task.id);
      const open = task.status !== 'done' && task.status !== 'dropped';
      const blockedHere = upstream.some((row) => row.task.status !== 'done');
      const counts = childCounts(tasks, task.id);
      const parentTask = task.parentId ? tasks.find((candidate) => candidate.id === task.parentId) : null;
      return h('aside', { className: 'gg-side', 'aria-label': '任务', 'data-testid': 'gg-drawer' },
        h('div', { className: 'gg-drawer-head' },
          // The crumb reads graph / parents / task, in the order the tree nests it.
          h('span', { className: 'gg-crumb', title: pathText(graph, tasks, task) },
            pathText(null, tasks, task) || (graph ? graph.name : '')),
          // The glyph is the button; its accessible name is still the word 关闭
          // (and Esc does the same), so the toolbar below never reads "关闭" twice.
          h('button', { type: 'button', className: 'gg-btn tiny ghost', title: '关闭抽屉（Esc）',
            'aria-label': '关闭', onClick: onClose }, h(Icon, { name: 'close' }))),
        h('h2', { className: 'gg-drawer-title' }, task.title),
        h('div', { className: 'gg-drawer-meta' },
          h('span', { className: `gg-dot ${task.status}` }),
          h('span', null, STATUS_LABEL[task.status]),
          counts.total > 0
            ? h('span', { className: 'gg-tag combo', 'data-testid': 'gg-drawer-container' }, `${counts.total} 子任务 · ${counts.open} 未完成`)
            : null,
          task.touchDays ? h('span', null, `· 已推 ${task.touchDays} 天`) : h('span', null, '· 还没推过'),
          park ? h('span', { className: 'gg-tag' }, h(Icon, { name: 'pause', small: true }), `暂停 ${park.days} 天`) : null,
          blockedHere ? h('span', { className: 'gg-tag lock' }, h(Icon, { name: 'lock', small: true }), '等上游') : null),
        parentTask
          ? h('div', { className: 'gg-drawer-belongs' },
            h('span', null, '属于：'),
            h('button', {
              type: 'button', className: 'gg-link', 'data-act': 'drawer-open-parent',
              title: `打开父任务「${parentTask.title}」`,
              onClick: () => onOpenTask(parentTask.id),
            }, pathText(null, tasks, parentTask)))
          : null,
        open
          ? h('div', { className: 'gg-split' },
            h(Btn, { icon: task.status === 'doing' ? 'pause' : 'play', variant: 'ghost', onClick: onToggleStatus }, task.status === 'doing' ? '标记未开始' : '开始做'),
            h(Btn, { icon: 'check', onClick: () => onSetStatus('done') }, '完成'),
            h(Btn, { icon: 'close', variant: 'ghost', onClick: () => onSetStatus('dropped') }, '关闭'),
            h(Btn, { icon: park ? 'undo' : 'pause', variant: 'ghost', onClick: () => (park ? onUnpark(task.id) : onPark(task)) }, park ? '恢复' : '暂停'))
          : null,
        // Where does this go? 加入今天 (execution layer) and 明天 / 后天 / 大后天
        // (plan a day through the same POST /today). The drawer is where a task is
        // read; a day already planned stays marked, from the host's day rows.
        open && onAddToday
          ? h('div', { className: 'gg-split gg-place', style: { marginTop: 8 } },
            h(Btn, { icon: 'today', variant: inToday ? 'ghost' : 'primary', className: 'block', disabled: Boolean(inToday),
              'data-act': 'drawer-add-today', onClick: () => onAddToday(task.id) },
            inToday ? '已在今天' : '加入今天'),
            onSchedule ? h('div', {
              role: 'group', 'aria-label': '排到以后', className: 'gg-seg',
              'data-testid': 'gg-drawer-schedule',
            },
            [1, 2, 3].map((offset) => {
              const day = dayFromToday(offset);
              const planned = plannedFor(day, [], dayPlans).has(task.id);
              return h('button', {
                key: offset, type: 'button', className: 'gg-seg-b',
                'data-act': 'drawer-schedule-day', 'data-offset': String(offset), 'data-day': day,
                'aria-pressed': planned ? 'true' : 'false', 'aria-label': `排到${dayLabel(offset)}`,
                disabled: planned,
                title: planned ? `已经排在${dayWord(offset)}` : `排到${dayLabel(offset)}`,
                onClick: (event) => { event.stopPropagation(); if (!planned) onSchedule(task.id, day); },
              }, dayWord(offset));
            })) : null)
          : null,
        receipt ? h('div', { className: 'gg-card', 'data-testid': 'gg-receipt' },
          h('h3', null, '回执 · 待判断'),
          h('div', { style: { whiteSpace: 'pre-wrap', marginBottom: 8 } }, receipt.text),
          h(JudgeActions, { taskId: task.id, onJudge })) : null,
        park && open ? h('div', { className: 'gg-card' },
          h('h3', null, '暂停中'),
          h('div', { className: 'gg-kv' }, h('b', null, `整条分支暂停 ${park.days} 天`),
            park.task.parkReason ? h('span', { className: 'gg-dim' }, park.task.parkReason) : null)) : null,
        task.conclusion ? h('div', { className: 'gg-card' },
          h('h3', null, '结论'),
          h('div', { className: 'gg-kv', style: { whiteSpace: 'pre-wrap' } }, task.conclusion)) : null,
        h(TaskFields, { task, onEdit }),
        upstream.length ? h('div', { className: 'gg-card' },
          h('h3', null, '上游（等它）'),
          upstream.map(({ link, task: item }) => h('div', { key: item.id, className: 'gg-kv' },
            h('span', { className: `gg-dot ${item.status}` }),
            h('span', { style: { cursor: 'pointer' }, onClick: () => onOpenTask(item.id) }, item.title),
            h('span', { className: 'gg-dim' }, STATUS_LABEL[item.status]),
            h('button', { type: 'button', className: 'gg-btn tiny ghost', style: { marginLeft: 'auto' },
              'aria-label': `不再等「${item.title}」`, onClick: () => onUnlink(link.id, item.title) }, '×')))) : null,
        downstream.length ? h('div', { className: 'gg-card' },
          h('h3', null, '下游（等我）'),
          downstream.map((item) => h('div', { key: item.id, className: 'gg-kv', style: { cursor: 'pointer' }, onClick: () => onOpenTask(item.id) },
            h('span', { className: `gg-dot ${item.status}` }), item.title))) : null,
        relates.length ? h('div', { className: 'gg-card' },
          h('h3', null, '相关'),
          relates.map(({ link, task: item }) => h('div', { key: item.id, className: 'gg-kv' },
            h('span', { style: { cursor: 'pointer' }, onClick: () => onOpenTask(item.id) }, `↗ ${item.title}`),
            h('button', { type: 'button', className: 'gg-btn tiny ghost', style: { marginLeft: 'auto' },
              'aria-label': `去掉和「${item.title}」的关联`, onClick: () => onUnlink(link.id, item.title) }, '×')))) : null,
        h('div', { style: { display: 'flex', gap: 6, margin: '2px 0 12px' } },
          h(Btn, { icon: 'link', variant: 'ghost', onClick: () => onAddLink(task, 'depends') }, '加上游'),
          h(Btn, { icon: 'link', variant: 'ghost', onClick: () => onAddLink(task, 'relates') }, '加相关'),
          h('span', { style: { flex: 1 } })),
        h('div', { style: { display: 'flex', gap: 6, margin: '0 0 12px' } },
          h(Btn, { icon: 'route', variant: 'ghost', onClick: () => onMoveTask(task) }, '移到…')),
        h('div', { className: 'gg-card', 'data-testid': 'gg-executors' },
          h('h3', null, `执行者 ${mine.length}`),
          mine.length === 0 ? h('div', { className: 'gg-dim' }, '还没有执行者：可以加一个人，或交给一个会话')
            : mine.map(({ executor, state }) => h(ExecutorRow, {
              key: executor.id, executor, state,
              onOpenSession, onDetach, onRename: onRenameExecutor, onArchive: onArchiveExecutor,
            })),
          h('div', { style: { marginTop: 8, display: 'flex', gap: 4, flexWrap: 'wrap' } },
            h('button', { type: 'button', className: 'gg-btn tiny', 'data-testid': 'gg-add-executor',
              onClick: () => onAddExecutor(task) }, '＋ 添加执行者'))),
        h(LogForm, { task, onLog }),
        h('div', { style: { marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2)' }, 'data-testid': 'gg-timeline' },
          h('h3', { style: { margin: '0 0 6px', fontSize: 12, fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' } }, '时间线'),
          events.length === 0 ? h('div', { className: 'gg-dim' }, '还没有记录')
            : h('ul', { className: 'gg-timeline' }, events.slice(0, 20).map((event) => {
              // Stored attach text stays the historical fact; the timeline names
              // the executor with its latest display label while it still exists.
              let text = event.displayText ?? event.text;
              if (event.kind === 'attach' && event.refId) {
                const mount = executors.find((row) => row.id === event.refId);
                if (mount?.label) text = `添加「${mount.label}」`;
              }
              return h('li', { key: event.id },
                h('time', null, `${event.day.slice(5)} ${fmtClock(event.at ?? event.day)}`),
                h('span', { style: { whiteSpace: 'pre-wrap' } }, `${EVENT_LABEL[event.kind] ?? event.kind}${text ? ` · ${text}` : ''}`));
            }))),
      );
    }

    /**
     * 记一笔: one required sentence, nothing else.
     *
     * The type chips and the minutes box are gone (2026-12-12): the product only
     * needs "写一句你做了什么", and every extra field is a reason not to write.
     * Events keep the same shape; `logKind` defaults to `think` and `minutes`
     * stays absent, so nothing downstream has to change.
     */
    function LogForm({ task, onLog }) {
      const [text, setText] = React.useState('');
      const submit = () => {
        const value = text.trim();
        if (!value) return;
        onLog(task.id, { text: value, logKind: 'think' });
        setText('');
      };
      return h('form', {
        style: { marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2)' },
        onSubmit: (event) => { event.preventDefault(); submit(); },
      },
      h('h3', { style: { margin: '0 0 6px', fontSize: 12, fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' } }, '记一笔'),
      h('textarea', {
        // Named for the drawer: the today row's inline input is its own 记一笔 field.
        className: 'gg-input', value: text, placeholder: '一句：这步做了什么？', 'aria-label': '记一笔（抽屉）',
        'data-testid': 'gg-drawer-log',
        onChange: (event) => setText(event.target.value),
        onKeyDown: (event) => {
          if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); }
        },
      }),
      h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: 6 } },
        h('button', { type: 'submit', className: 'gg-btn tiny', disabled: !text.trim() }, '记下')),
      );
    }

    /**
     * 会话栏 (HANDOFF §3.2): four primary-state groups from DSH's live status
     * (待确认 → 进行中 → 未读 → 空闲; failed unread is the red variant inside 未读)
     * plus a separate 回执 area for receipt-only rows (never a primary state and
     * never counted in the four groups). Every row keeps its next step: 回答
     * (peek) for 待确认, 看结果 (receipt) or 打开. Rows are real buttons; the
     * action button sits on the right and stops the row's own handler, so the
     * two paths never disagree.
     */
    function SessionBarPanel({ bar, focusTask, scope, onScope, onOpen, onOpenTask, onPeek, onWatching }) {
      // Phone-only: the bar starts as one strip at the bottom and expands into a
      // sheet. Desktop ignores both (the toggle is display:none there).
      const [open, setOpen] = React.useState(false);
      const focusId = focusTask?.id ?? null;
      // Scope is a display filter only: 全部 keeps the graph-wide list untouched,
      // and the bar's own auto-refresh keeps feeding both views.
      const taskScope = Boolean(focusId) && scope === 'task';
      if (!bar) return h('aside', { className: 'gg-bar-sessions', 'aria-label': '会话' }, h('div', { className: 'gg-dim' }, '读取会话…'));
      const shown = Object.fromEntries(SESSION_GROUP_ORDER.map((group) => [group,
        (bar.groups?.[group] ?? []).filter((row) => !taskScope || row.taskId === focusId)]));
      const counts = Object.fromEntries(SESSION_GROUP_ORDER.map((group) => [group, shown[group].length]));
      const total = SESSION_GROUP_ORDER.reduce((sum, group) => sum + counts[group], 0);
      const receiptRows = (Array.isArray(bar.receipts) ? bar.receipts : [])
        .filter((row) => row && (!taskScope || row.taskId === focusId));
      const summary = total === 0
        ? '暂无执行者'
        : (SESSION_GROUP_ORDER.some((group) => group !== 'idle' && counts[group] > 0)
          ? SESSION_GROUP_ORDER.map((group) => (counts[group] ? `${counts[group]} ${SESSION_GROUP_LABEL[group]}` : '')).filter(Boolean).join(' · ')
          : '全部空闲');
      return h('aside', { className: `gg-bar-sessions${open ? ' open' : ''}`, 'aria-label': '会话', 'data-open': open ? 'true' : 'false' },
        h('button', {
          type: 'button', className: 'gg-sessions-toggle',
          'aria-expanded': open ? 'true' : 'false', 'aria-controls': 'gg-sessions-body',
          onClick: () => setOpen((value) => !value),
        },
        h('span', { className: 'gg-st' }, '会话'),
        total ? h('span', { className: 'gg-sc' }, String(total)) : null,
        h('span', { className: 'gg-ss', 'data-testid': 'gg-session-summary' }, summary),
        h(Icon, { name: 'chevronDown', small: true })),
        h('div', { className: 'gg-bar-body', id: 'gg-sessions-body' },
          h('div', { className: 'gg-bar-h' },
            h('h2', { className: 'gg-h2' }, '会话'),
            total ? h('span', { className: 'gg-count', style: { fontSize: 10 } }, String(total)) : null,
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', className: 'gg-btn tiny ghost', title: '从工作区选一个已有会话，添加为任务的执行者',
              onClick: onWatching }, '＋ 加入会话')),
          // A drawer's task is the bar's scope: opening/switching one starts on
          // 这个任务, and the whole graph stays one click away until it closes.
          focusId ? h('div', { className: 'gg-scope', role: 'group', 'aria-label': '会话范围' },
            h('div', { className: 'gg-seg' },
              [['task', '这个任务', `只看「${focusTask.title}」的执行者`], ['all', '全部', '看整张图的所有会话']]
                .map(([value, label, title]) => h('button', {
                  key: value, type: 'button', className: 'gg-seg-b', 'data-testid': `gg-session-scope-${value}`,
                  'aria-pressed': (value === 'task') === taskScope ? 'true' : 'false',
                  title, onClick: () => onScope(value),
                }, label)))) : null,
          total === 0 && receiptRows.length === 0
            ? h('div', { className: 'gg-bar-cal', 'data-testid': 'gg-session-empty' },
              taskScope
                ? h(React.Fragment, null,
                  h('div', { style: { fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, `「${focusTask.title}」还没有执行者`),
                  h('div', null, '把这个任务交给一个会话，或加一个人；它们会出现在「待确认」「进行中」「未读」或「空闲」里。'),
                  h('button', { type: 'button', className: 'gg-btn tiny', 'data-testid': 'gg-session-empty-add', onClick: onWatching }, '＋ 添加执行者'))
                : h(React.Fragment, null,
                  h('div', { style: { fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, '这里会显示任务上的会话执行者'),
                  h('div', null, '会话在「待确认」「进行中」「未读」「空闲」四栏里各占一行；待确认的会话最上面，跑完还没看的在「未读」。'),
                  h('div', { className: 'gg-dim' }, '在任务上点「交给 Agent」，或从侧栏的会话菜单「加入任务…」添加一个执行者。')))
            : null,
          SESSION_GROUP_ORDER.map((group) => (counts[group] ? h('section', { key: group, className: 'gg-group' },
            h('h4', null, `${SESSION_GROUP_LABEL[group]} · ${counts[group]}`),
            shown[group].map((row) => {
              const state = row.sessionState ?? (group === 'unread' ? 'unread' : group);
              const failed = state === 'failed';
              const archived = isExecutorArchived(row);
              const action = row.receipt ? 'look' : group === 'pending' ? 'answer' : 'open';
              const run = () => {
                if (action === 'look') return onOpenTask(row.taskId);
                if (action === 'answer') return onPeek(row.taskId, row.id);
                return onOpen(row.sessionId);
              };
              return h('div', {
                key: row.id, className: `gg-srow${failed ? ' failed' : ''}${archived ? ' archived' : ''}`,
                'data-testid': 'gg-srow', 'data-group': group, 'data-state': state,
                'data-archived': archived ? 'true' : undefined,
                onClick: run,
              },
              h('span', { className: `gg-dot ${sessionStateDot(state)}` }),
              h('div', { className: 'gg-sm' },
                h('div', { className: 'gg-l' }, row.displayLabel || row.label || row.sessionId,
                  archived ? h('span', {
                    className: 'gg-tag archived', 'data-testid': 'gg-srow-archived', style: { marginLeft: 6 },
                  }, '已归档') : null,
                  failed ? h('span', { className: 'gg-tag failed', style: { marginLeft: 6 } }, '失败') : null),
                h('div', { className: 'gg-t' }, `${row.receipt ? '有回执' : row.taskTitle} · ${fmtTime(row.lastActiveAt ?? row.createdAt)}`)),
              h('button', {
                type: 'button', className: `gg-btn tiny ${action === 'answer' ? 'primary' : 'ghost'}`,
                'data-act': `srow-${action}`,
                onClick: (event) => { event.stopPropagation(); run(); },
              }, action === 'look' ? '看结果' : action === 'answer' ? '回答' : '打开'));
            })) : null)),
          receiptRows.length
            ? h('section', { className: 'gg-group gg-receipt-group', 'data-testid': 'gg-receipt-group' },
              h('h4', null, `回执 · ${receiptRows.length}`),
              receiptRows.map((row) => h('div', {
                key: row.id, className: 'gg-srow gg-srow-receipt',
                'data-testid': 'gg-srow-receipt', 'data-receipt': 'true',
                onClick: () => onOpenTask(row.taskId),
              },
              h('span', { className: 'gg-dot receipt' }),
              h('div', { className: 'gg-sm' },
                h('div', { className: 'gg-l' }, row.label || row.taskTitle || '回执'),
                h('div', { className: 'gg-t' }, `待判断回执 · ${fmtTime(row.lastActiveAt ?? row.createdAt)}`)),
              h('button', {
                type: 'button', className: 'gg-btn tiny ghost', 'data-act': 'srow-look',
                onClick: (event) => { event.stopPropagation(); onOpenTask(row.taskId); },
              }, '看结果'))))
            : null),
      );
    }

    /** 暂停分支: a reason (required) and an optional "when to look again". */
    function ParkModal({ task, onCancel, onSubmit }) {
      const [reason, setReason] = React.useState('');
      const [revisit, setRevisit] = React.useState('');
      // The backdrop is not a cancel button: a click that misses the dialog is
      // often a miss, and cancelling there loses what was already typed.
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('form', {
          className: 'gg-modal', role: 'dialog', 'aria-modal': true, 'aria-label': '暂停分支',
          onSubmit: (event) => { event.preventDefault(); onSubmit({ reason: reason.trim(), revisitAt: dayEpoch(revisit) }); },
          onKeyDown: (event) => { if (event.key === 'Escape') onCancel(); },
        },
        h('h2', null, `暂停「${task.title}」`),
        h('p', { className: 'gg-dim', style: { margin: '0 0 10px', fontSize: 12 } },
          '整棵子树一起暂停：灰显、折叠、不再出现在候选里。任务状态不变——这是"现在不碰"，不是"没开始"。'),
        h('label', { className: 'gg-field' }, '为什么现在不碰（要写一句，之后想不起来就没法判断要不要恢复）',
          h('input', { className: 'gg-input', autoFocus: true, value: reason, 'aria-label': '暂停理由',
            placeholder: '一句：这周先不做它，因为…', onChange: (event) => setReason(event.target.value) })),
        h('label', { className: 'gg-field' }, '什么时候再看（可空）',
          h('input', { className: 'gg-input', type: 'date', value: revisit, 'aria-label': '什么时候再看',
            onChange: (event) => setRevisit(event.target.value) })),
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn', onClick: onCancel }, '取消'),
          // The reason is required; the button says why it is not ready yet.
          h('button', { type: 'submit', className: 'gg-btn primary', disabled: !reason.trim(), title: reason.trim() ? '' : '先写一句为什么暂停' },
            '暂停整条分支'))),
      );
    }

    /** 完成这件事: one sentence of conclusion, skippable (HANDOFF §6.4 / §11.3). */
    function CloseModal({ task, children, onCancel, onSubmit }) {
      const [conclusion, setConclusion] = React.useState('');
      // The backdrop is not a cancel button: a click that misses the dialog is
      // often a miss, and cancelling there loses what was already typed.
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('form', {
          className: 'gg-modal', role: 'dialog', 'aria-modal': true, 'aria-label': '完成这件事',
          onSubmit: (event) => { event.preventDefault(); onSubmit({ conclusion: conclusion.trim(), closeChildren: false }); },
          onKeyDown: (event) => { if (event.key === 'Escape') onCancel(); },
        },
        h('h2', null, `完成「${task.title}」`),
        children.length ? h('div', { className: 'gg-tip warn' }, h('span', null, `还有 ${children.length} 个未完成的子任务：${children.slice(0, 3).map((item) => item.title).join('、')}${children.length > 3 ? '…' : ''}`)) : null,
        h('label', { className: 'gg-field' }, '一句话结论（可跳过）',
          h('textarea', { className: 'gg-input', autoFocus: true, value: conclusion, 'aria-label': '结论',
            placeholder: '三个月后的自己看这一句就够了', onChange: (event) => setConclusion(event.target.value) })),
        h('p', { className: 'gg-dim', style: { margin: 0, fontSize: 12 } }, '关闭后不可回退；要重做就新建一个任务。'),
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn ghost', onClick: () => onSubmit({ conclusion: '', skip: true }) }, '跳过'),
          h('button', { type: 'button', className: 'gg-btn', onClick: onCancel }, '取消'),
          h('button', { type: 'submit', className: 'gg-btn primary' }, '完成'))),
      );
    }

    /** 回答 (peek): reply to the waiting session without opening its page. */
    function PeekModal({ task, executor, sessions, sessionId, onCancel, onSubmit }) {
      const [text, setText] = React.useState('');
      const [mode, setMode] = React.useState('queue');
      // The backdrop is not a cancel button: a click that misses the dialog is
      // often a miss, and cancelling there loses what was already typed.
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('form', {
          className: 'gg-modal', role: 'dialog', 'aria-modal': true, 'aria-label': '回答',
          onSubmit: (event) => { event.preventDefault(); if (text.trim() && sessionId) onSubmit({ sessionId, text: text.trim(), mode }); },
          onKeyDown: (event) => { if (event.key === 'Escape') onCancel(); },
        },
        h('h2', null, `${executor?.label || '这个会话'} · 待确认`),
        h('div', { className: 'gg-tip' }, h('span', null, `它是「${task?.title ?? '一个任务'}」的执行者`)),
        h('label', { className: 'gg-field' }, '回一句',
          h('textarea', { className: 'gg-input', autoFocus: true, value: text, 'aria-label': '回答内容',
            placeholder: '比如：在预发跑，测试环境数据不全', onChange: (event) => setText(event.target.value) })),
        h('div', { style: { display: 'flex', gap: 4 } },
          h('button', { type: 'button', className: `gg-btn tiny ${mode === 'queue' ? 'primary' : ''}`, 'aria-pressed': mode === 'queue' ? 'true' : 'false',
            onClick: () => setMode('queue') }, '排队'),
          h('button', { type: 'button', className: `gg-btn tiny ${mode === 'steer' ? 'primary' : ''}`, 'aria-pressed': mode === 'steer' ? 'true' : 'false',
            onClick: () => setMode('steer') }, '打断')),
        h('p', { className: 'gg-dim', style: { margin: '6px 0 0', fontSize: 12 } }, '排队 = 它这轮干完再看；打断 = 立刻纠正方向。'),
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn', onClick: onCancel }, '取消'),
          h('button', { type: 'submit', className: 'gg-btn primary', disabled: !text.trim() || !sessionId }, '发送'))),
      );
    }

    function CreateTaskModal({ parent, graph, onCancel, onSubmit }) {
      const [title, setTitle] = React.useState('');
      // The backdrop is not a cancel button: a click that misses the dialog is
      // often a miss, and cancelling there loses what was already typed.
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('form', {
          className: 'gg-modal', role: 'dialog', 'aria-modal': true, 'aria-label': '新建任务',
          onSubmit: (event) => { event.preventDefault(); if (title.trim()) onSubmit(title.trim()); },
          onKeyDown: (event) => { if (event.key === 'Escape') onCancel(); },
        },
        h('h2', null, parent ? `在「${parent.title}」下新建` : `在「${graph.name}」下新建`),
        h('label', { className: 'gg-field' }, '标题',
          h('input', { className: 'gg-input', autoFocus: true, value: title, onChange: (event) => setTitle(event.target.value) })),
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn', onClick: onCancel }, '取消'),
          h('button', { type: 'submit', className: 'gg-btn primary', disabled: !title.trim() }, '建立'))),
      );
    }

    /**
     * Add a relation: `depends` ("它要等谁") or `relates` ("它还和谁有关").
     * Both kinds are offered here because the drawer is the only place either is
     * edited, and the host refuses a cycle for `depends`.
     */
    function DepModal({ tasks, task, kind = 'depends', onCancel, onSubmit }) {
      const [target, setTarget] = React.useState('');
      const [picked, setPicked] = React.useState(kind === 'relates' ? 'relates' : 'depends');
      const choices = tasks.filter((candidate) => candidate.id !== task.id);
      const isDepends = picked === 'depends';
      // The backdrop is not a cancel button: a click that misses the dialog is
      // often a miss, and cancelling there loses what was already typed.
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('form', {
          className: 'gg-modal', role: 'dialog', 'aria-modal': true, 'aria-label': '加关系',
          onSubmit: (event) => { event.preventDefault(); if (target) onSubmit(target, picked); },
          onKeyDown: (event) => { if (event.key === 'Escape') onCancel(); },
        },
        h('h2', null, isDepends ? `「${task.title}」等谁？` : `「${task.title}」还和谁有关？`),
        h('div', { style: { display: 'flex', gap: 4, marginBottom: 10 } },
          h('button', { type: 'button', className: `gg-btn tiny ${isDepends ? 'primary' : ''}`, 'aria-pressed': isDepends ? 'true' : 'false',
            onClick: () => setPicked('depends') }, '依赖（等它做完）'),
          h('button', { type: 'button', className: `gg-btn tiny ${isDepends ? '' : 'primary'}`, 'aria-pressed': isDepends ? 'false' : 'true',
            onClick: () => setPicked('relates') }, '相关（只是有关）')),
        h('label', { className: 'gg-field' }, isDepends ? '上游任务' : '相关任务',
          h('select', { className: 'gg-input', value: target, onChange: (event) => setTarget(event.target.value), autoFocus: true },
            h('option', { value: '' }, '选择…'),
            choices.map((candidate) => h('option', { key: candidate.id, value: candidate.id }, candidate.title)))),
        h('p', { className: 'gg-dim', style: { margin: 0, fontSize: 12 } },
          isDepends ? '依赖只影响"能不能开始"；上游没完成时这件事显示 🔒，不参与进度。' : '相关只用于展示，不参与任何计算。'),
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn', onClick: onCancel }, '取消'),
          h('button', { type: 'submit', className: 'gg-btn primary', disabled: !target }, isDepends ? '加为上游' : '加为相关'))),
      );
    }

    /** Short relative time for picker rows: 3 分钟前 / 2 小时前 / 昨天 / 3 天前. */
    function fmtAge(at) {
      if (!at) return '';
      const diff = Date.now() - at;
      if (diff < 60_000) return '刚刚';
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
      const days = Math.floor(diff / 86_400_000);
      return days === 1 ? '昨天' : `${days} 天前`;
    }

    /**
     * 添加执行者: the one dialog behind every entry (task drawer, today row,
     * session bar, session menu).
     *
     * First choose 人类 or Agent. An Agent either mounts an existing session —
     * searchable by title / workspace / path, with attached rows kept visible and
     * disabled — or creates a new session from the editable context pack. Every
     * branch writes the same `executors` row; only 新建会话 creates a session.
     * Switching kind or mode never clears what was already typed.
     */
    function AddExecutorModal({
      task, tasks = [], todayRows = [], sessions = [], workspaces = [], workspaceFilter = '',
      sessionStatus = null, sessionCatalog = null,
      newWorkspaces = [], newWorkspacesError = null,
      initialKind = 'agent', initialMode = 'existing', initialSessionId = '',
      pack = null, packLoading = false, packError = null, sessionsLoading = false, sessionsError = null,
      sessionsTitlesPending = false,
      pickerTaskId = null, busy = false, pickTask = false, allowHuman = true,
      onPickTask, onWorkspaceFilter, onNeedSessions, onNeedPack, onNeedWorkspaces, onCancel, onSubmit,
    }) {
      const [kind, setKind] = React.useState(allowHuman ? initialKind : 'agent');
      const [mode, setMode] = React.useState(initialMode);
      const [humanName, setHumanName] = React.useState('');
      const [humanNote, setHumanNote] = React.useState('');
      const [search, setSearch] = React.useState('');
      const [sessionId, setSessionId] = React.useState(initialSessionId);
      const [sessionLabel, setSessionLabel] = React.useState('');
      const [hideBlank, setHideBlank] = React.useState(true);
      const [label, setLabel] = React.useState(`交给：${task.title}`.slice(0, 40));
      const [labelTouched, setLabelTouched] = React.useState(false);
      const [reusePack, setReusePack] = React.useState(false);
      const [packText, setPackText] = React.useState(pack?.pack ?? '');
      const [packEdited, setPackEdited] = React.useState(false);
      /** Where the new session is created; '' keeps DSH's current workspace. */
      const [newWorkspaceId, setNewWorkspaceId] = React.useState('');
      const [submitting, setSubmitting] = React.useState(false);
      const [submitError, setSubmitError] = React.useState(null);
      const taskRef = React.useRef(task.id);
      const humanRef = React.useRef(null);
      const searchRef = React.useRef(null);

      // The task picker can move the dialog to another task: keep a fresh default
      // mount name, unless the user already typed one.
      React.useEffect(() => {
        if (taskRef.current === task.id) return;
        taskRef.current = task.id;
        if (!labelTouched) setLabel(`交给：${task.title}`.slice(0, 40));
        // A different task has a different brief: drop the previous draft rather
        // than letting it ride along (the new pack arrives through `pack`).
        setPackEdited(false);
        setPackText('');
      }, [task.id, task.title, labelTouched]);

      // The pack is generated per task/entry and only the new-session branch (or
      // 把上下文包发进这个会话) needs it. The picker list likewise loads lazily.
      // 新建会话 also asks for the workspace list (registry only, not /sessions).
      const needsRef = React.useRef({ onNeedPack, onNeedSessions, onNeedWorkspaces });
      needsRef.current = { onNeedPack, onNeedSessions, onNeedWorkspaces };
      React.useEffect(() => {
        if (kind !== 'agent') return;
        if (mode === 'new') needsRef.current.onNeedWorkspaces?.();
        if (mode === 'new' || (mode === 'existing' && reusePack)) needsRef.current.onNeedPack?.();
        if (mode === 'existing') needsRef.current.onNeedSessions?.();
      }, [kind, mode, reusePack, task.id]);

      React.useEffect(() => {
        if (pack?.pack !== undefined && !packEdited) setPackText(pack.pack);
      }, [pack, packEdited]);

      // Switching branch mounts a fresh field: put the cursor where the user acts.
      React.useEffect(() => {
        if (kind === 'human') humanRef.current?.focus();
        else if (mode === 'existing') searchRef.current?.focus();
      }, [kind, mode]);

      // Esc belongs to the dialog, not to whichever control opened it. A click
      // on 交给 Agent can leave focus on the row behind the mask, so a form-level
      // handler alone would miss the key.
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          onCancel();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [onCancel]);

      // Preselect the first addable session (or the one the menu carried), once
      // the list for THIS task has arrived. A later search never clears it.
      React.useEffect(() => {
        if (sessionId || !sessions.length || pickerTaskId !== task.id) return;
        const next = initialSessionId || sessions.find((session) => !session.attachedHere)?.sessionId;
        if (next) setSessionId(next);
      }, [sessions, initialSessionId, sessionId, pickerTaskId, task.id]);

      const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const nameOf = (session) => session?.title || session?.displayTitle || '';
      // A row whose durable title has not arrived yet says so instead of
      // pretending the session is untitled (issue #21).
      const rowName = (session) => nameOf(session) || (sessionsTitlesPending ? '（标题读取中…）' : '（无标题会话）');
      const haystackOf = (session) => [
        session?.title, session?.displayTitle, session?.workspace, session?.workspacePath, session?.sessionId,
      ].filter(Boolean).join(' ').toLowerCase();
      const matches = (session) => terms.every((term) => haystackOf(session).includes(term));
      const scoped = sessions.filter((session) => !workspaceFilter || session.workspaceId === workspaceFilter);
      // A blank session has no title to match; it joins the list only when the
      // search is empty and 隐藏空会话 is off.
      const searched = terms.length ? scoped.filter((session) => !session.blank && matches(session)) : scoped;
      const blankCount = scoped.filter((session) => session.blank).length;
      const shown = hideBlank ? searched.filter((session) => !session.blank || session.sessionId === sessionId) : searched;
      const chosen = sessions.find((session) => session.sessionId === sessionId);
      // Attached flags are only true for the task the picker was loaded for.
      const here = (session) => pickerTaskId === task.id && Boolean(session?.attachedHere);
      const selectedHere = Boolean(chosen) && here(chosen);
      const chosenShown = shown.some((session) => session.sessionId === sessionId);
      const selectedRows = chosen && !chosenShown ? [chosen] : [];
      const workspaceTitleOf = (id) => workspaces.find((item) => item.id === id)?.title ?? '';
      /** 新建会话's workspace option: title — path, degrading when only one is known. */
      const newWorkspaceName = (workspace) => {
        const title = String(workspace?.title ?? '').trim();
        const path = String(workspace?.path ?? '').trim();
        if (title && path) return `${title} — ${path}`;
        return title || path || String(workspace?.id ?? '');
      };
      // The task list: today's order first, then the other open tasks. Today's
      // first row is the default the page opened with.
      const todayIds = todayRows.map((row) => row.taskId);
      const taskChoices = [...tasks]
        .filter((candidate) => candidate.status !== 'done' && candidate.status !== 'dropped')
        .sort((left, right) => {
          const leftRank = todayIds.indexOf(left.id);
          const rightRank = todayIds.indexOf(right.id);
          const a = leftRank < 0 ? Number.MAX_SAFE_INTEGER : leftRank;
          const b = rightRank < 0 ? Number.MAX_SAFE_INTEGER : rightRank;
          return a - b || (left.updatedAt < right.updatedAt ? 1 : -1);
        });

      const canSubmit = kind === 'human'
        ? Boolean(humanName.trim())
        : mode === 'existing'
          ? Boolean(sessionId) && !selectedHere && (!reusePack || Boolean(packText.trim()))
          : Boolean(packText.trim()) && !packLoading;
      const disabled = busy || submitting || !canSubmit;
      const errorText = submitError || packError || (kind === 'agent' && mode === 'existing' ? sessionsError : null);

      const moveSelection = (step) => {
        const options = shown.filter((session) => !here(session));
        if (!options.length) return;
        const at = options.findIndex((session) => session.sessionId === sessionId);
        const next = step > 0
          ? Math.min(options.length - 1, at < 0 ? 0 : at + 1)
          : Math.max(0, at < 0 ? options.length - 1 : at - 1);
        setSessionId(options[next].sessionId);
      };

      const submit = async () => {
        if (disabled) return;
        setSubmitting(true);
        setSubmitError(null);
        try {
          if (kind === 'human') {
            await onSubmit({ kind: 'human', label: humanName.trim(), note: humanNote.trim() });
          } else if (mode === 'existing') {
            await onSubmit({
              kind: 'session', mode: 'existing', sessionId, label: sessionLabel.trim(),
              ...(reusePack ? { pack: packText } : {}),
            });
          } else {
            await onSubmit({ kind: 'session', mode: 'new', label: label.trim(), pack: packText, workspaceId: newWorkspaceId });
          }
        } catch (error) {
          // A failed write leaves the dialog and everything typed in it alone.
          setSubmitError(error?.message || '添加失败');
          setSubmitting(false);
        }
      };

      const packField = (minHeight) => h('label', { className: 'gg-field' }, '上下文包（可改）',
        h('textarea', {
          className: 'gg-input', 'data-testid': 'gg-pack', value: packText,
          style: { minHeight, fontFamily: 'var(--ds-font-family-code, monospace)', fontSize: 12 },
          onChange: (event) => { setPackText(event.target.value); setPackEdited(true); },
        }));

      const sessionRow = (session) => {
        const attached = here(session);
        const selected = session.sessionId === sessionId;
        const state = pickerSessionState(session, sessionStatus, sessionCatalog);
        return h('button', {
          key: session.sessionId, type: 'button', role: 'option',
          className: `gg-session-row${selected ? ' sel' : ''}`, 'data-testid': 'gg-session-row',
          'data-session-id': session.sessionId, 'aria-selected': selected ? 'true' : 'false', disabled: attached,
          title: nameOf(session) || session.sessionId,
          onClick: () => setSessionId(session.sessionId),
        },
        h('span', { className: 'gg-sr-main' },
          h('span', { className: 'gg-sr-name' }, rowName(session)),
          h('span', { className: 'gg-sr-meta' },
            `${sessionStateLabel(state)} · ${session.outsideWorkspaces ? `${session.workspace || '未知路径'}（不在工作区）` : session.workspace || '未知工作区'}`)),
        attached ? h('span', { className: 'gg-tag' }, '已在这件事上') : null,
        h('span', { className: 'gg-sr-time' }, fmtAge(session.updatedAt)));
      };

      // The backdrop is not a cancel button: a click that misses the dialog is
      // often a miss, and cancelling there loses what was already typed.
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('form', {
          className: 'gg-modal add-executor', role: 'dialog', 'aria-modal': true, 'aria-label': '添加执行者',
          'data-testid': 'gg-add-executor-modal',
          onSubmit: (event) => { event.preventDefault(); void submit(); },
          onKeyDown: (event) => {
            if (event.key === 'Escape') { onCancel(); return; }
            if (kind !== 'agent' || mode !== 'existing') return;
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            const tag = (event.target?.tagName ?? '').toLowerCase();
            const typing = tag === 'textarea' || tag === 'select'
              || (tag === 'input' && event.target?.getAttribute?.('data-testid') !== 'gg-session-search');
            if (typing) return;
            event.preventDefault();
            moveSelection(event.key === 'ArrowDown' ? 1 : -1);
          },
        },
        h('h2', null, `给「${task.title}」添加执行者`),
        h('div', { className: 'gg-scroll' },
        allowHuman ? h('div', { className: 'gg-add-kinds', role: 'group', 'aria-label': '执行者类型' },
          h('button', {
            type: 'button', className: `gg-btn tiny ${kind === 'human' ? 'primary' : ''}`,
            'aria-pressed': kind === 'human' ? 'true' : 'false', 'data-testid': 'gg-add-kind-human',
            onClick: () => setKind('human'),
          }, '人类'),
          h('button', {
            type: 'button', className: `gg-btn tiny ${kind === 'agent' ? 'primary' : ''}`,
            'aria-pressed': kind === 'agent' ? 'true' : 'false', 'data-testid': 'gg-add-kind-agent',
            onClick: () => setKind('agent'),
          }, 'Agent')) : null,
        kind === 'human'
          ? h('div', null,
            h('label', { className: 'gg-field' }, '名字（必填）',
              h('input', {
                className: 'gg-input', 'data-testid': 'gg-human-name', autoFocus: true, maxLength: 40, ref: humanRef,
                value: humanName, placeholder: '谁负责这件事', onChange: (event) => setHumanName(event.target.value),
              })),
            h('label', { className: 'gg-field' }, '备注（可空）',
              h('input', {
                className: 'gg-input', 'data-testid': 'gg-human-note', value: humanNote,
                placeholder: '比如：负责联调', onChange: (event) => setHumanNote(event.target.value),
              })),
            h('p', { className: 'gg-dim', style: { margin: 0, fontSize: 12 } },
              '人类只是这件事上的一条名字记录：不创建会话、不发消息、不做多人协作。'))
          : h('div', null,
            h('div', { className: 'gg-add-modes', role: 'group', 'aria-label': '添加方式' },
              h('button', {
                type: 'button', className: `gg-btn tiny ${mode === 'existing' ? 'primary' : ''}`,
                'aria-pressed': mode === 'existing' ? 'true' : 'false', 'data-testid': 'gg-add-mode-existing',
                onClick: () => { setMode('existing'); onNeedSessions?.(); },
              }, '选择已有会话'),
              h('button', {
                type: 'button', className: `gg-btn tiny ${mode === 'new' ? 'primary' : ''}`,
                'aria-pressed': mode === 'new' ? 'true' : 'false', 'data-testid': 'gg-add-mode-new',
                // Start the pack now, not a render later: the first paint of this
                // branch must already show 正在生成上下文包… instead of an empty box.
                onClick: () => { setMode('new'); onNeedPack?.(); },
              }, '新建会话')),
            pickTask && taskChoices.length ? h('label', { className: 'gg-field' }, '添加到哪个任务（今天的排最前）',
              h('select', {
                className: 'gg-input', value: task.id, 'data-testid': 'gg-add-task',
                onChange: (event) => onPickTask?.(event.target.value),
              }, taskChoices.map((candidate) => h('option', { key: candidate.id, value: candidate.id },
                `${todayIds.includes(candidate.id) ? '★ ' : ''}${candidate.title}`)))) : null,
            mode === 'existing'
              ? h('div', null,
                h('div', { className: 'gg-picker-top' },
                  h('input', {
                    className: 'gg-input gg-picker-search', type: 'search', 'data-testid': 'gg-session-search',
                    autoFocus: true, ref: searchRef, value: search, placeholder: '搜会话：标题 / 工作区 / 路径',
                    'aria-label': '搜会话', onChange: (event) => setSearch(event.target.value),
                  }),
                  h('select', {
                    className: 'gg-input gg-picker-ws', 'data-testid': 'gg-session-workspace',
                    value: workspaceFilter, 'aria-label': '工作区',
                    onChange: (event) => onWorkspaceFilter?.(event.target.value),
                  },
                  h('option', { value: '' },
                    sessionsLoading && sessions.length === 0
                      ? '全部工作区（读取中…）'
                      : `全部工作区（${sessions.length} 个会话）`),
                  workspaces.map((item) => h('option', { key: item.id, value: item.id },
                    `${item.title}（${sessions.filter((session) => session.workspaceId === item.id).length}）`)))),
                h('div', { className: 'gg-picker-count', 'data-testid': 'gg-session-count' },
                  sessionsLoading && sessions.length === 0
                    ? '正在读取会话…'
                    : `${shown.length} 个匹配${workspaceFilter ? ` · ${workspaceTitleOf(workspaceFilter)}` : ''}${sessionsTitlesPending ? ' · 标题读取中…' : ''}`),
                sessionsLoading && sessions.length === 0
                  ? h('div', { className: 'gg-session-empty', 'data-testid': 'gg-session-loading' },
                    h('span', null, '正在读取会话…'))
                  : h('div', null,
                    selectedRows.length
                      ? h('div', { className: 'gg-pin-note' }, '已选，但不在当前筛选结果里')
                      : null,
                    shown.length || selectedRows.length
                      ? h('div', { className: 'gg-session-list', role: 'listbox', 'aria-label': '会话', 'data-testid': 'gg-session-list' },
                        // A selected row that a search/filter hid stays pinned, so a
                        // keystroke never silently drops the choice.
                        selectedRows.map(sessionRow),
                        shown.map(sessionRow))
                      : null,
                    // A pinned selection does not hide the reason the search found
                    // nothing: the list and the explanation are separate facts.
                    shown.length === 0 ? h('div', { className: 'gg-session-empty' },
                      h('span', null, '没有匹配的会话'),
                      workspaceFilter
                        ? h('button', {
                          type: 'button', className: 'gg-btn tiny ghost', 'data-testid': 'gg-search-all-workspaces',
                          onClick: () => onWorkspaceFilter?.(''),
                        }, '在全部工作区里搜') : null) : null),
                !terms.length && blankCount > 0 ? h('button', {
                  type: 'button', className: 'gg-btn tiny ghost gg-blank-toggle', 'data-testid': 'gg-session-blank',
                  onClick: () => setHideBlank((value) => !value),
                }, hideBlank ? `已隐藏 ${blankCount} 个空会话` : `正在显示 ${blankCount} 个空会话`) : null,
                h('label', { className: 'gg-field' }, '它在这件事上做什么（可空，默认会话名）',
                  h('input', {
                    className: 'gg-input', 'data-testid': 'gg-executor-label', value: sessionLabel,
                    placeholder: nameOf(chosen) || '默认会话名',
                    onChange: (event) => setSessionLabel(event.target.value),
                  })),
                h('label', { className: 'gg-check' },
                  h('input', {
                    type: 'checkbox', 'data-testid': 'gg-reuse-pack', checked: reusePack,
                    onChange: (event) => { setReusePack(event.target.checked); if (event.target.checked) onNeedPack?.(); },
                  }),
                  '把上下文包发进这个会话'),
                reusePack
                  ? (packLoading && !packText
                    ? h('div', { className: 'gg-dim gg-pack-loading' }, '正在生成上下文包…')
                    : packField(200))
                  : null,
                h('p', { className: 'gg-dim', style: { margin: 0, fontSize: 12 } },
                  '只加一条执行者记录：不新建会话、不改会话标题、不打断正在进行的会话。'))
              : h('div', null,
                h('label', { className: 'gg-field' }, '工作区（新会话建在哪里）',
                  h('select', {
                    className: 'gg-input gg-new-workspace', 'data-testid': 'gg-new-workspace',
                    value: newWorkspaceId, onChange: (event) => setNewWorkspaceId(event.target.value),
                  },
                  h('option', { value: '' }, '默认（跟随 DSH 当前工作区）'),
                  newWorkspaces.map((workspace) => h('option', { key: workspace.id, value: workspace.id },
                    newWorkspaceName(workspace))))),
                newWorkspacesError
                  ? h('p', { className: 'gg-dim gg-new-workspace-note', 'data-testid': 'gg-new-workspace-error' },
                    '读不到工作区，将使用默认工作区')
                  : null,
                h('label', { className: 'gg-field' }, '挂载名（这个会话在这件事上干什么）',
                  h('input', {
                    className: 'gg-input', 'data-testid': 'gg-executor-label', value: label, maxLength: 40,
                    onChange: (event) => { setLabel(event.target.value); setLabelTouched(true); },
                  })),
                packLoading && !packText
                  ? h('div', { className: 'gg-dim gg-pack-loading' }, '正在生成上下文包…')
                  : packField(260),
                h('p', { className: 'gg-dim', style: { margin: 0, fontSize: 12 } },
                  '新会话会收到这份上下文包；提交后它出现在会话栏的「进行中」。'))),
        errorText ? h('div', { className: 'gg-tip warn', role: 'alert', 'data-testid': 'gg-add-error' }, h('span', null, errorText)) : null),
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn', disabled: submitting, onClick: onCancel }, '取消'),
          h('button', {
            type: 'submit', className: 'gg-btn primary', 'data-testid': 'gg-executor-submit', disabled,
            'aria-busy': busy || submitting ? 'true' : undefined,
          }, submitting
            ? '添加中…'
            : kind === 'human' ? '添加'
              : mode === 'existing' ? (reusePack ? '添加并发送' : '添加')
                : '新建会话并添加'))),
      );
    }

    function MoveModal({ tasks, task, onCancel, onSubmit }) {
      const [parent, setParent] = React.useState(task.parentId ?? '');
      const descendants = new Set([task.id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const candidate of tasks) {
          if (candidate.parentId && descendants.has(candidate.parentId) && !descendants.has(candidate.id)) {
            descendants.add(candidate.id);
            changed = true;
          }
        }
      }
      // The backdrop is not a cancel button: a click that misses the dialog is
      // often a miss, and cancelling there loses what was already typed.
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('form', {
          className: 'gg-modal', role: 'dialog', 'aria-modal': true, 'aria-label': '移到',
          onSubmit: (event) => { event.preventDefault(); onSubmit(parent === '' ? null : parent); },
          onKeyDown: (event) => { if (event.key === 'Escape') onCancel(); },
        },
        h('h2', null, `把「${task.title}」移到…`),
        h('label', { className: 'gg-field' }, '新的父任务',
          h('select', { className: 'gg-input', value: parent, onChange: (event) => setParent(event.target.value), autoFocus: true },
            h('option', { value: '' }, '（成为根任务）'),
            tasks.filter((candidate) => !descendants.has(candidate.id)).map((candidate) => h('option', { key: candidate.id, value: candidate.id },
              `${'  '.repeat(0)}${candidate.title}`)))),
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn', onClick: onCancel }, '取消'),
          h('button', { type: 'submit', className: 'gg-btn primary' }, '移过去'))),
      );
    }

    /**
     * 加入任务… (session row menu): publish the session and open 主线 in one click.
     * The page picks the target task and opens the attach dialog with the session
     * already selected, so the user only confirms.
     */
    function SessionMenuAttach({ sessionId, displayTitle, useMenuOpenState }) {
      const [, setMenuOpen] = useMenuOpenState();
      return h('button', {
        type: 'button',
        role: 'menuitem',
        onClick: () => {
          setMenuOpen(false);
          requestAttach(sessionId, displayTitle);
          openPage();
        },
      }, '加入任务…');
    }

    // ---------------------------------------------------------------------------
    // DSH 原生归档会话的打开保护 (issue #55)
    // ---------------------------------------------------------------------------

    /**
     * Shared protected "open session" gate for plugin components. Subscribes to
     * DSH's archive snapshot, intercepts archived sessions instead of opening a
     * blank new session, and renders the explicit 会话已归档 notice with a
     * user-chosen 取消归档并打开 action.
     * @returns {{open: (sessionId: string) => string, dialog: any}} open outcome + notice element.
     */
    function useArchivedSessionGate() {
      const archivedSessionIds = React.useSyncExternalStore(
        subscribeArchivedSessions,
        getArchivedSessionIdsSnapshot,
        getArchivedSessionIdsSnapshot,
      );
      const [prompt, setPrompt] = React.useState(null);

      const open = React.useCallback((sessionId) => {
        const outcome = openSessionOutcome(sessionId);
        if (outcome === 'archived') {
          setPrompt({ sessionId, phase: 'idle', error: null });
        } else if (outcome === 'opened') {
          setPrompt((current) => (current && current.sessionId === sessionId ? null : current));
        }
        return outcome;
      }, []);

      const dismiss = React.useCallback(() => setPrompt(null), []);

      const unarchiveAndOpen = React.useCallback(async (sessionId) => {
        setPrompt({ sessionId, phase: 'unarchiving', error: null });
        try {
          await unarchiveAndOpenSession(sessionId);
          setPrompt((current) => (current && current.sessionId === sessionId ? null : current));
        } catch (cause) {
          const reason = cause?.message ? String(cause.message) : '请稍后重试。';
          setPrompt({ sessionId, phase: 'error', error: `取消归档并打开失败：${reason}` });
        }
      }, []);

      const openAfterExternalUnarchive = React.useCallback((sessionId) => {
        const outcome = openSessionOutcome(sessionId);
        if (outcome === 'opened') {
          setPrompt(null);
          return;
        }
        if (outcome === 'archived') {
          setPrompt({ sessionId, phase: 'idle', error: null });
          return;
        }
        setPrompt({ sessionId, phase: 'error', error: '当前环境打不开会话；会话本身没有被改动。' });
      }, []);

      const view = archivedSessionPromptView(prompt, archivedSessionIds);
      const dialog = view ? h(ArchivedSessionDialog, {
        view,
        onDismiss: dismiss,
        onPrimary: () => {
          if (view.busy) return;
          if (view.archived) void unarchiveAndOpen(view.sessionId);
          else openAfterExternalUnarchive(view.sessionId);
        },
      }) : null;
      return { open, dialog };
    }

    /**
     * The explicit notice shown when a plugin entry tries to open a DSH natively
     * archived session: says 会话已归档 and offers 取消归档并打开 (never silently
     * unarchives on a normal open click) or 打开会话 after an external unarchive.
     * @param {{view: any, onDismiss: Function, onPrimary: Function}} props - view model + actions.
     * @returns {any} the dialog.
     */
    function ArchivedSessionDialog({ view, onDismiss, onPrimary }) {
      React.useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onKey = (event) => {
          if (!event || event.key !== 'Escape' || view.busy) return;
          if (typeof event.preventDefault === 'function') event.preventDefault();
          if (typeof event.stopPropagation === 'function') event.stopPropagation();
          onDismiss();
        };
        document.addEventListener('keydown', onKey, true);
        return () => document.removeEventListener('keydown', onKey, true);
      }, [view.busy, onDismiss]);
      const state = view.busy ? 'unarchiving' : (view.archived ? 'archived' : 'ready');
      return h('div', { className: 'gg-modal-mask', role: 'presentation' },
        h('div', {
          className: 'gg-modal gg-archived-modal',
          role: 'dialog',
          'aria-modal': true,
          'aria-label': '会话已归档',
          'data-testid': 'gg-archived-session',
          'data-session-id': view.sessionId,
          'data-state': state,
        },
        h('h2', null, view.title),
        h('p', { className: 'gg-archived-desc' }, view.message),
        view.error
          ? h('div', { className: 'gg-tip warn', role: 'alert', 'data-testid': 'gg-archived-error' }, view.error)
          : null,
        h('div', { className: 'gg-footer' },
          h('button', { type: 'button', className: 'gg-btn', disabled: view.busy, onClick: onDismiss }, '取消'),
          h('button', {
            type: 'button',
            className: 'gg-btn primary',
            'data-testid': 'gg-archived-action',
            disabled: view.actionDisabled,
            onClick: onPrimary,
          }, view.actionLabel))));
    }

    // ---------------------------------------------------------------------------
    // 侧栏底部「今日任务」card (sidebar.footer.action, issue #46)
    // ---------------------------------------------------------------------------

    const TODAY_LIST_ID = 'gg-ft-list';
    const TODAY_POP_ID = 'gg-ft-popover';

    /**
     * The collapsible 「今日任务」 footer card: one aggregate-status row per
     * today task, with a single-level popover above it listing the task's
     * associated sessions. Subscribes to DSH's client session catalog and
     * `uiSession:sessionStatus` for live state, and to the current main-view
     * session for the 当前 marker; no host polling of its own.
     * @param {{wide?: boolean}} props - owner props from `sidebar.footer.action`.
     * @returns {any} the card (wide) or a rail chip (collapsed sidebar).
     */
    function TodayFooterCard({ wide }) {
      const isWide = wide !== false;
      const archivedOpen = useArchivedSessionGate();
      const snapshot = React.useSyncExternalStore(subscribeTodayCard, getTodayCardSnapshot, getTodayCardSnapshot);
      const sessionStatus = React.useSyncExternalStore(subscribeSessionStatus, getSessionStatusSnapshot, getSessionStatusSnapshot);
      const sessionCatalog = React.useSyncExternalStore(subscribeSessionCatalog, getSessionCatalogSnapshot, getSessionCatalogSnapshot);
      const currentSessionId = React.useSyncExternalStore(subscribeCurrentSession, getCurrentSessionIdSnapshot, getCurrentSessionIdSnapshot);
      const [expanded, setExpanded] = React.useState(false);
      const [openTaskId, setOpenTaskId] = React.useState(null);
      const rootRef = React.useRef(null);
      const model = React.useMemo(() => buildTodayCardModel({
        data: snapshot.data,
        catalog: sessionCatalog,
        statusBySession: sessionStatus,
      }), [snapshot.data, sessionCatalog, sessionStatus]);

      // Load the plugin snapshot on mount and catch up when the window regains
      // focus / becomes visible. Main-line writes also invalidate it; no timer.
      React.useEffect(() => {
        refreshTodayCardSnapshot();
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.hidden === true) return;
          refreshTodayCardSnapshot();
        };
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('focus', onVisible);
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisible);
        }
        return () => {
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('focus', onVisible);
          }
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisible);
          }
        };
      }, []);

      // A task removed from today closes the popover that was showing it.
      React.useEffect(() => {
        if (openTaskId && !model.tasks.some((task) => task.taskId === openTaskId)) {
          setOpenTaskId(null);
        }
      }, [model, openTaskId]);

      // The collapsed rail has no card or popover: drop the open state so
      // expanding the sidebar again starts from the default collapsed card.
      React.useEffect(() => {
        if (isWide) return;
        if (expanded) setExpanded(false);
        if (openTaskId) setOpenTaskId(null);
      }, [isWide, expanded, openTaskId]);

      // Escape: close the popover first; with no popover open, collapse the card.
      React.useEffect(() => {
        if (!expanded && !openTaskId) return undefined;
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onKey = (event) => {
          if (!event || event.key !== 'Escape') return;
          const target = event.target;
          const tag = target?.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
          if (openTaskId) {
            if (typeof event.stopPropagation === 'function') event.stopPropagation();
            if (typeof event.preventDefault === 'function') event.preventDefault();
            setOpenTaskId(null);
          } else if (expanded) {
            setExpanded(false);
          }
        };
        document.addEventListener('keydown', onKey, true);
        return () => document.removeEventListener('keydown', onKey, true);
      }, [expanded, openTaskId]);

      // Pointer outside the popover: another task row handles its own switch;
      // anything else inside the card or anywhere on the page closes it.
      React.useEffect(() => {
        if (!openTaskId) return undefined;
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onDown = (event) => {
          const root = rootRef.current;
          const target = event?.target;
          if (root && target && typeof root.contains === 'function' && root.contains(target)) {
            if (typeof target.closest === 'function'
              && (target.closest('.gg-ft-pop') || target.closest('[data-gg-ft-task]'))) return;
            setOpenTaskId(null);
            return;
          }
          setOpenTaskId(null);
        };
        document.addEventListener('pointerdown', onDown, true);
        return () => document.removeEventListener('pointerdown', onDown, true);
      }, [openTaskId]);

      const alert = model.counts.pending > 0 ? 'pending'
        : model.counts.unread > 0 ? 'unread'
          : model.counts.running > 0 ? 'running' : null;

      if (!isWide) {
        return h('div', { className: 'gg-ft-rail-wrap', 'data-testid': 'gg-ft-rail' },
          h('button', {
            type: 'button',
            className: 'gg-ft-rail',
            title: `今日任务 · ${model.count} 个任务`,
            'aria-label': `今日任务 · ${model.count} 个任务`,
            onClick: () => {
              try { services.layout?.toggleSidebar?.(); } catch { /* layout unavailable */ }
            },
          },
          h(Icon, { name: 'today' }),
          alert
            ? h('span', { className: 'gg-ft-rail-dot', 'data-status': alert, 'aria-hidden': 'true' })
            : null),
        archivedOpen.dialog);
      }

      const openTask = openTaskId ? model.tasks.find((task) => task.taskId === openTaskId) : null;

      const toggle = () => {
        if (expanded) {
          setExpanded(false);
          setOpenTaskId(null);
        } else {
          setExpanded(true);
        }
      };

      const taskRows = model.tasks.map((task) => {
        const agg = task.aggregate;
        const active = openTaskId === task.taskId;
        const countText = agg.count === null ? '' : ` ${agg.count}`;
        return h('button', {
          key: task.taskId,
          type: 'button',
          className: 'gg-ft-task',
          'data-testid': 'gg-ft-task',
          'data-task-id': task.taskId,
          'data-status': agg.status,
          'data-gg-ft-task': 'true',
          'aria-expanded': active ? 'true' : 'false',
          'aria-haspopup': 'dialog',
          'aria-controls': active ? TODAY_POP_ID : undefined,
          title: task.title,
          onClick: () => setOpenTaskId((current) => (current === task.taskId ? null : task.taskId)),
        },
        h('span', { className: 'gg-ft-task-title', title: task.title }, task.title),
        h('span', {
          className: `gg-ft-badge${agg.failed ? ' failed' : ''}`,
          'data-testid': 'gg-ft-badge',
          'data-status': agg.status,
          'data-count': agg.count === null ? undefined : String(agg.count),
          title: agg.tooltip,
        },
        h('span', { className: 'gg-ft-dot', 'aria-hidden': 'true' }),
        h('span', null, `${TODAY_AGG_LABEL[agg.status]}${countText}`)),
        h('span', { className: 'gg-ft-open', 'aria-hidden': 'true' }, h(Icon, { name: 'chevronUp', small: true })));
      });

      const list = expanded
        ? h('div', { id: TODAY_LIST_ID, className: 'gg-ft-list', 'data-testid': 'gg-ft-list' },
          taskRows.length > 0 ? taskRows : h('div', { className: 'gg-ft-empty' }, '今日还没有任务'))
        : null;

      let popover = null;
      if (openTask) {
        // Issue #63: the popover only shows active (non-archived) sessions;
        // manual archive and DSH-native propagation alike are hidden here,
        // while the task row keeps its outer badge aggregation.
        const visibleSessions = openTask.sessions.filter((row) => !isExecutorArchived(row));
        const sessionRows = visibleSessions.map((row) => {
          const statusLabel = sessionStateLabel(row.status);
          const isCurrent = typeof currentSessionId === 'string'
            && currentSessionId !== ''
            && currentSessionId === row.sessionId;
          return h('button', {
            key: row.key,
            type: 'button',
            className: 'gg-ft-sess',
            'data-testid': 'gg-ft-session',
            'data-session-id': row.sessionId,
            'data-status': row.status,
            title: `${row.title} · ${statusLabel}`,
            'aria-label': `${row.title} · ${statusLabel}`,
            onClick: () => {
              setOpenTaskId(null);
              archivedOpen.open(row.sessionId);
            },
          },
          h('span', { className: 'gg-ft-sess-body' },
            h('span', { className: 'gg-ft-sess-top' },
              h('span', { className: `gg-ft-sess-status ${row.status}`, 'data-status': row.status },
                h('span', { className: 'gg-ft-dot', 'aria-hidden': 'true' }),
                h('span', null, statusLabel)),
              isCurrent
                ? h('span', { className: 'gg-ft-current', 'data-testid': 'gg-ft-current' }, '当前')
                : null),
            h('span', { className: 'gg-ft-sess-title' }, row.title)),
          h('span', { className: 'gg-ft-sess-arrow', 'aria-hidden': 'true' }, h(Icon, { name: 'chevronRight', small: true })));
        });
        popover = h('div', {
          id: TODAY_POP_ID,
          className: 'gg-ft-pop',
          role: 'dialog',
          'aria-label': `任务会话 · ${openTask.title}`,
          'data-testid': 'gg-ft-pop',
          'data-task-id': openTask.taskId,
        },
        h('div', { className: 'gg-ft-pop-head' },
          h('div', { className: 'gg-ft-pop-titles' },
            h('span', { className: 'gg-ft-pop-kicker' }, `任务会话 · ${visibleSessions.length} 个会话`),
            h('strong', { className: 'gg-ft-pop-title', title: openTask.title }, openTask.title)),
          h('button', {
            type: 'button',
            className: 'gg-ft-pop-close',
            'data-testid': 'gg-ft-pop-close',
            'aria-label': '关闭',
            title: '关闭',
            onClick: () => setOpenTaskId(null),
          }, h(Icon, { name: 'close', small: true }))),
        h('div', { className: 'gg-ft-pop-body' },
          sessionRows.length > 0
            ? sessionRows
            : h('div', { className: 'gg-ft-pop-empty', 'data-testid': 'gg-ft-pop-empty' },
              openTask.sessions.length > 0 ? '没有未归档的关联会话' : '这个任务暂时没有关联会话')));
      }

      return h('div', { className: 'gg-ft-root', ref: rootRef, 'data-testid': 'gg-ft-card' },
        h('div', { className: 'gg-ft-card' },
          h('button', {
            type: 'button',
            className: 'gg-ft-head',
            'data-testid': 'gg-ft-head',
            'aria-expanded': expanded ? 'true' : 'false',
            'aria-controls': expanded ? TODAY_LIST_ID : undefined,
            onClick: toggle,
          },
          h('span', { className: 'gg-ft-title' }, '今日'),
          h('span', { className: 'gg-ft-count' }, `${model.count} 个任务`),
          h('span', { className: 'gg-ft-chev', 'aria-hidden': 'true' },
            h(Icon, { name: expanded ? 'chevronUp' : 'chevronDown', small: true }))),
          list),
        popover,
        archivedOpen.dialog);
    }

    // ---------------------------------------------------------------------------
    // Page
    // ---------------------------------------------------------------------------

    /**
     * The 「主线」 page.
     *
     * State: graphs and the open graph's tasks/links/executors, today's ordered
     * rows, the session bar, the opened task with its timeline, and the open view.
     */
    function Page() {
      // DSH's own read/unread completion table drives 未读: subscribe to the
      // optional client service so acknowledged or manually marked sessions
      // repaint without polling or a plugin-owned read table.
      const sessionStatus = React.useSyncExternalStore(
        subscribeSessionStatus,
        getSessionStatusSnapshot,
        getSessionStatusSnapshot,
      );
      // DSH's client session catalog (the native sidebar's live rows): the
      // primary source for live running/existence and current titles. Subscribed
      // once, every catalog change repaints the bar/rows without a host read.
      const sessionCatalog = React.useSyncExternalStore(
        subscribeSessionCatalog,
        getSessionCatalogSnapshot,
        getSessionCatalogSnapshot,
      );
      const archivedOpen = useArchivedSessionGate();
      const [graphs, setGraphs] = React.useState([]);
      const [graphId, setGraphId] = React.useState(null);
      const [tasks, setTasks] = React.useState([]);
      const [links, setLinks] = React.useState([]);
      const [executors, setExecutors] = React.useState([]);
      const [events, setEvents] = React.useState({});
      /** Today's rows (today's slots, ordered by today's queue). */
      const [todayRows, setTodayRows] = React.useState([]);
      /**
       * The next three days' rows (明天 / 后天 / 大后天), keyed by day, read from
       * `GET /today?date=`: the drawer's planned marks and the 今日 day switch use
       * them, so a page refresh still knows what is already planned.
       */
      const [aheadRows, setAheadRows] = React.useState({});
      /** Every planned slot on those days (`{taskId, day}`), for 安排日期 / 抽屉. */
      const dayPlans = React.useMemo(() => Object.entries(aheadRows).flatMap(([day, rows]) =>
        (Array.isArray(rows) ? rows : []).map((row) => ({ taskId: row.taskId, day }))), [aheadRows]);
      /**
       * The day being arranged: null = 今天 (the live execution list), else the
       * target day's `YYYY-MM-DD`. It is an arrangement lens, not a calendar
       * (EXECUTION-MODEL §10): it lists that day's slots — empty until a row is
       * moved there — and moving a row is what plans it.
       */
      const [planDay, setPlanDay] = React.useState(null);
      const [bar, setBar] = React.useState(null);
      /** Fallback titles for mounted sessions whose catalog summary has none:
       * sessionId → `{ title, at }`, filled by the bounded `/sessions/titles`
       * endpoint (issue #36; never awaited on the render path). */
      const mountedTitleCache = React.useRef(new Map());
      const mountedTitleLoading = React.useRef(new Set());
      const [mountedTitleVersion, setMountedTitleVersion] = React.useState(0);
      const [inbox, setInbox] = React.useState([]);
      const [sessions, setSessions] = React.useState([]);
      /** Workspace records for the picker's filter (id / title / path). */
      const [workspaces, setWorkspaces] = React.useState([]);
      /** '' = 全部工作区 (the default). */
      const [workspaceFilter, setWorkspaceFilter] = React.useState('');
      /**
       * Workspaces 新建会话 can target (id / title / path). Its own endpoint reads
       * the registry only: filling this dropdown must not load every session title
       * (issue #8's OOM). Loaded once per page; a failed read retries on the next
       * open so one host hiccup does not pin the dialog to 「默认」 forever.
       */
      const [newWorkspaces, setNewWorkspaces] = React.useState([]);
      const [newWorkspacesError, setNewWorkspacesError] = React.useState(null);
      const newWorkspacesLoaded = React.useRef(false);
      const newWorkspacesLoading = React.useRef(false);
      const [view, setView] = React.useState('today');
      const [selected, setSelected] = React.useState(null);
      /**
       * Which task the session bar's manual scope belongs to. Opening or switching
       * a task derives 这个任务 (no stale choice carries over); closing the drawer
       * drops it, so the bar is 全部 again and a manual 全部 lasts one task only.
       */
      const [scopePick, setScopePick] = React.useState({ taskId: null, scope: 'all' });
      const sessionScope = selected ? (scopePick.taskId === selected ? scopePick.scope : 'task') : 'all';
      React.useEffect(() => {
        if (!selected) setScopePick({ taskId: null, scope: 'all' });
      }, [selected]);
      /** The graph list has landed: an empty list means "no graph", not "still loading". */
      const [graphsLoaded, setGraphsLoaded] = React.useState(false);
      const [depPick, setDepPick] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [toast, setToast] = React.useState(null);
      const dismissToast = React.useCallback(() => setToast(null), []);
      const [modal, setModal] = React.useState(null);
      const [newGraph, setNewGraph] = React.useState('');
      /** Phone-only: the header 建图 box is disclosed by the ＋新图 button. */
      const [newGraphOpen, setNewGraphOpen] = React.useState(false);
      /** The header's 建图 input: the one place that always makes a graph. */
      const newGraphRef = React.useRef(null);
      /** The graph switcher menu (one chip + dropdown) is open. */
      const [graphMenu, setGraphMenu] = React.useState(false);
      /**
       * The menu was opened with a pointer and no graph has been picked since:
       * it is a confirmed-active drop target, so clicks inside it must not
       * collapse it (the shell closes its own layers from an outside listener
       * that a React handler cannot stop). Any pick, Esc, or a keyboard open
       * (Enter/Space) clears it, keeping the old toggle rules for keyboard users.
       */
      const [graphMenuActive, setGraphMenuActive] = React.useState(false);
      /** The graph menu's own name filter (many graphs, one list). */
      const [graphFilter, setGraphFilter] = React.useState('');
      /** The capture box of 收集箱: its own field, never the 建图 input. */
      const [captureText, setCaptureText] = React.useState('');
      /** Today row whose inline 记一笔 is open (null: none). */
      const [logging, setLogging] = React.useState(null);
      /** Yesterday's task ids, for the 昨天没做完 candidate. */
      const [yesterdayIds, setYesterdayIds] = React.useState([]);
      /** Row that just took an action (highlight only; not persisted). */
      const [movedId, setMovedId] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [dropHint, setDropHint] = React.useState(null);
      const [detail, setDetail] = React.useState({ events: [], ancestors: [], blocked: false });
      const dragRef = React.useRef(null);

      const graph = graphs.find((item) => item.id === graphId) ?? null;
      /**
       * Every task the page holds: the open graph's, the inbox, and today's
       * rows (which may belong to another graph).
       */
      const heldTasks = [
        ...inbox,
        ...tasks,
        ...todayRows.map((row) => row.task),
      ].filter(Boolean);
      const inventory = [...new Map(heldTasks.map((task) => [task.id, task])).values()];
      const selectedTask = inventory.find((task) => task.id === selected) ?? null;
      const catalogByIdView = sessionCatalog && sessionCatalog !== EMPTY_SESSION_CATALOG
        ? (sessionCatalog.byId ?? null)
        : null;
      /**
       * The plugin bar merged with DSH's live client state: groups follow the
       * shared four-state rule (待确认 → 进行中 → 未读 → 空闲, failed unread as the
       * red variant), titles follow the subscribed session catalog, and
       * receipt-only rows stay in a separate 回执 list. Receipts and declared
       * waiting/failed never change a session's group. No host read is needed
       * for a live change.
       */
      const liveBar = React.useMemo(
        () => resolveSessionBar(bar, sessionCatalog, sessionStatus, mountedTitleCache.current),
        [bar, sessionCatalog, sessionStatus, mountedTitleVersion],
      );
      const barRows = (liveBar?.groups ? Object.values(liveBar.groups).flat() : []);
      /**
       * Executors with the current catalog-derived names. A session renamed in
       * DSH repaints the bar, today chip, drawer and dependency chain together
       * without reloading the graph (or rewriting the stored executor row).
       */
      const displayExecutors = React.useMemo(() => {
        if (!executors.length) return executors;
        return executors.map((executor) => {
          if (executor?.kind === 'human' || !executor?.sessionId) return executor;
          const live = clientDisplayLabel(executor, sessionCatalog, mountedTitleCache.current);
          if (!live || live === executor.label) return executor;
          return { ...executor, label: live, displayLabel: live };
        });
      }, [executors, sessionCatalog, mountedTitleVersion]);
      /** Executor id → shared primary session state (bar, today, drawer, chain). */
      const execStates = React.useMemo(
        () => execStatesOf(displayExecutors, sessionStatus, sessionCatalog),
        [displayExecutors, sessionStatus, sessionCatalog],
      );
      const labelsById = React.useMemo(
        () => new Map(displayExecutors.map((row) => [row.id, row.displayLabel ?? row.label])),
        [displayExecutors],
      );
      /**
       * Fill missing mounted-session titles through the same bounded title
       * reader/cache the picker uses (issue #36). Triggered only when the DSH
       * client catalog carries no title for an auto-labelled mount; the result is
       * cached per id (5 min for a title, 60 s for a miss) so a render or the
       * slow plugin-data refresh never starts an unbounded read.
       */
      React.useEffect(() => {
        if (sessionCatalog === EMPTY_SESSION_CATALOG || typeof fetch !== 'function') return;
        const ready = sessionCatalogReady(sessionCatalog);
        const now = Date.now();
        const wanted = [];
        const seen = new Set();
        const consider = (row) => {
          if (!row || row.kind === 'human') return;
          if (typeof row.sessionId !== 'string' || row.sessionId === '') return;
          if (row.labelSource === 'manual' || seen.has(row.sessionId)) return;
          seen.add(row.sessionId);
          const summary = ready ? catalogByIdView?.[row.sessionId] : null;
          if (ready && !summary) return;
          if (titleFromCatalogSummary(summary)) return;
          const cached = mountedTitleCache.current.get(row.sessionId);
          const ttl = cached?.title ? MOUNTED_TITLE_TTL_MS : MOUNTED_TITLE_EMPTY_TTL_MS;
          if (cached && now - cached.at < ttl) return;
          if (mountedTitleLoading.current.has(row.sessionId)) return;
          wanted.push(row.sessionId);
        };
        for (const row of executors) consider(row);
        for (const row of barRows) consider(row);
        if (wanted.length === 0) return;
        const chunk = wanted.slice(0, TITLE_CHUNK);
        for (const sessionId of chunk) mountedTitleLoading.current.add(sessionId);
        void (async () => {
          let data = null;
          try {
            data = await getWithin(`/sessions/titles?ids=${chunk.map(encodeURIComponent).join(',')}`, TITLE_WAIT_MS);
          } catch {
            /* bounded background fill; keep the stored label */
          }
          const at = Date.now();
          const titles = data && typeof data.titles === 'object' && data.titles !== null ? data.titles : {};
          for (const sessionId of chunk) {
            mountedTitleLoading.current.delete(sessionId);
            const title = typeof titles[sessionId] === 'string' ? titles[sessionId].trim() : '';
            mountedTitleCache.current.set(sessionId, { title, at });
          }
          setMountedTitleVersion((value) => value + 1);
        })();
      }, [executors, barRows, sessionCatalog, mountedTitleVersion]);
      const candidates = candidatesOf(inventory, links, { rows: todayRows, yesterday: yesterdayIds });
      const openGraphTasks = tasks.filter((task) => task.status !== 'done' && task.status !== 'dropped');
      /** Task the session picker list was loaded for (null: none yet). */
      const [pickerTaskId, setPickerTaskId] = React.useState(null);
      /** The picker request is in flight / failed: the dialog says so while it waits. */
      const [pickerLoading, setPickerLoading] = React.useState(false);
      const [pickerError, setPickerError] = React.useState(null);
      /** Rows are on screen but some titles are still being folded in the background. */
      const [sessionsTitlesPending, setSessionsTitlesPending] = React.useState(false);
      const pickerSeq = React.useRef(0);
      /**
       * Metadata rows by task: reopening the picker within this page paints
       * these at once instead of reading the session list again. Attached marks
       * are per task, which is what the key carries.
       */
      const pickerCache = React.useRef(new Map());
      /**
       * Durable titles by session id, shared by every picker open. The DSH
       * client session catalog usually already holds these (the native sidebar
       * shows them), and the host fills the gaps in bounded batches.
       */
      const titleCache = React.useRef(new Map());
      /** How many bounded title reads each id has used (caps retries). */
      const titleAsked = React.useRef(new Map());
      /** A newer picker load owns the background fill; older loops stop. */
      const titleFillSeq = React.useRef(0);
      /** Context packs by task + today's sentence; reopening is instant and cached. */
      const packCache = React.useRef(new Map());
      const packLoadingKeys = React.useRef(new Set());

      /** The DSH client session catalog (the native sidebar's rows), by id. */
      const catalogById = React.useCallback(() => {
        try {
          return services.sessions?.list?.getSnapshot?.()?.byId ?? null;
        } catch {
          return null;
        }
      }, []);

      /**
       * Rows as the picker shows them: metadata from the host, durable titles
       * from whatever is already known (host, cache, the DSH client catalog).
       * Never waits: a row without a title is still a usable row.
       * @param {any[]} rows - host `/sessions` rows.
       * @returns {any[]} decorated rows.
       */
      const decorateSessions = React.useCallback((rows) => {
        const catalog = catalogById();
        return rows.map((row) => {
          let title = typeof row.title === 'string' ? row.title : '';
          if (!title) title = titleCache.current.get(row.sessionId) ?? '';
          if (!title && typeof catalog?.[row.sessionId]?.title === 'string') title = catalog[row.sessionId].title;
          if (title) titleCache.current.set(row.sessionId, title);
          const catalogDisplay = typeof catalog?.[row.sessionId]?.displayTitle === 'string'
            ? catalog[row.sessionId].displayTitle
            : '';
          // DSH's display label falls back to the raw id: that is not a label
          // and must not turn a row into a bare uuid.
          const displayTitle = (typeof row.displayTitle === 'string' && row.displayTitle)
            || (catalogDisplay && catalogDisplay !== row.sessionId ? catalogDisplay : '');
          return { ...row, title, displayTitle };
        });
      }, [catalogById]);

      /**
       * Put folded titles into the live list and every cached copy, in place:
       * the rows never move and a search that is open keeps its filter.
       * @param {Record<string, string>} titles - id → title.
       * @returns {void}
       */
      const mergeTitles = React.useCallback((titles) => {
        const entries = Object.entries(titles ?? {}).filter(([, title]) => typeof title === 'string' && title !== '');
        if (!entries.length) return;
        const patch = new Map(entries);
        for (const [sessionId, title] of entries) titleCache.current.set(sessionId, title);
        setSessions((list) => list.map((row) => (patch.has(row.sessionId) ? { ...row, title: patch.get(row.sessionId) } : row)));
        for (const entry of pickerCache.current.values()) {
          entry.sessions = entry.sessions.map((row) => (patch.has(row.sessionId) ? { ...row, title: patch.get(row.sessionId) } : row));
        }
      }, []);

      /**
       * Fill missing titles in the background: at most {@link TITLE_CHUNK} ids
       * per request, each request bounded by {@link TITLE_WAIT_MS}, one at a
       * time. An id is asked at most {@link TITLE_ATTEMPTS} times, so a slow or
       * failing corpus can never make this loop run forever. The rows stay
       * usable throughout; titles land in place when they arrive.
       * @param {any[]} rows - rows to fill.
       * @param {number} generation - the load that owns this fill.
       * @returns {Promise<void>} resolves when the fill settles.
       */
      const fillTitles = React.useCallback(async (rows, generation) => {
        const wanted = [];
        for (const row of rows) {
          if (!row?.sessionId || row.title) continue;
          if (titleCache.current.get(row.sessionId)) continue;
          if ((titleAsked.current.get(row.sessionId) ?? 0) >= TITLE_ATTEMPTS) continue;
          wanted.push(row.sessionId);
        }
        if (!wanted.length) {
          if (generation === titleFillSeq.current) setSessionsTitlesPending(false);
          return;
        }
        setSessionsTitlesPending(true);
        for (let index = 0; index < wanted.length; index += TITLE_CHUNK) {
          if (generation !== titleFillSeq.current) return;
          const chunk = wanted.slice(index, index + TITLE_CHUNK);
          for (const sessionId of chunk) titleAsked.current.set(sessionId, (titleAsked.current.get(sessionId) ?? 0) + 1);
          let data = null;
          try {
            data = await getWithin(`/sessions/titles?ids=${chunk.map(encodeURIComponent).join(',')}`, TITLE_WAIT_MS);
          } catch {
            // A timeout or a failed chunk leaves those rows untitled; they are
            // not fatal and the next open starts a fresh budget.
          }
          if (generation !== titleFillSeq.current) return;
          if (data) {
            mergeTitles(data.titles);
            // The host may have run out of its budget with ids unread: ask for
            // them again in this same pass while attempts remain.
            for (const sessionId of (Array.isArray(data.pending) ? data.pending : [])) {
              if (!chunk.includes(sessionId)) continue;
              if ((titleAsked.current.get(sessionId) ?? 0) < TITLE_ATTEMPTS) wanted.push(sessionId);
            }
          }
        }
        if (generation === titleFillSeq.current) setSessionsTitlesPending(false);
      }, [mergeTitles]);

      /**
       * Load the session picker for one task; `pickerTaskId` marks what it is for.
       *
       * The dialog is marked for its task BEFORE the request: the old code only
       * set it once the whole (title-folding) response arrived, so a mount could
       * look like a new task and fire a second full read. Rows paint from cache
       * or from the metadata response, then titles fill in bounded background
       * batches (issue #21).
       * @param {string|null} taskId - task whose attached marks the rows carry.
       * @returns {Promise<void>} resolves once this load's metadata settled.
       */
      const loadPicker = React.useCallback(async (taskId) => {
        const seq = pickerSeq.current + 1;
        pickerSeq.current = seq;
        const generation = titleFillSeq.current + 1;
        titleFillSeq.current = generation;
        const key = taskId ?? '';
        setPickerTaskId(taskId ?? null);
        setPickerError(null);
        const cached = pickerCache.current.get(key);
        if (cached) {
          // A repeat open is instant: paint the known rows now, refresh below.
          setSessions(decorateSessions(cached.sessions));
          if (Array.isArray(cached.workspaces)) setWorkspaces(cached.workspaces);
          setPickerLoading(false);
          setSessionsTitlesPending(cached.sessions.some((row) => !row.title));
        } else {
          setSessions([]);
          setPickerLoading(true);
          setSessionsTitlesPending(false);
        }
        try {
          // The host answers `{ sessions, workspaces, titlesPending }` from the
          // session list alone: subagent sessions are already gone (they are
          // tool calls, not executors) and the order is newest activity first.
          const data = await getWithin(`/sessions${taskId ? `?taskId=${encodeURIComponent(taskId)}` : ''}`, PICKER_WAIT_MS);
          if (seq !== pickerSeq.current) return;
          const rows = decorateSessions(Array.isArray(data?.sessions) ? data.sessions : (Array.isArray(data) ? data : []));
          setSessions(rows);
          if (Array.isArray(data?.workspaces)) setWorkspaces(data.workspaces);
          // Keep the cache small: this page can open the dialog for many
          // tasks, and every entry holds a full session list.
          pickerCache.current.delete(key);
          pickerCache.current.set(key, {
            sessions: rows,
            workspaces: Array.isArray(data?.workspaces) ? data.workspaces : [],
            fetchedAt: Date.now(),
          });
          while (pickerCache.current.size > PICKER_CACHE_LIMIT) {
            const oldest = pickerCache.current.keys().next().value;
            if (oldest === key) break;
            pickerCache.current.delete(oldest);
          }
          setPickerLoading(false);
          const missing = rows.some((row) => !row.title);
          setSessionsTitlesPending(missing);
          if (missing) void fillTitles(rows, generation);
        } catch (cause) {
          if (seq !== pickerSeq.current) return;
          // An aborted read is our own deadline, not an HTTP failure: say what
          // the user can act on instead of a transport message.
          const message = cause?.name === 'AbortError' ? '读取会话超时' : cause.message;
          setPickerError(message);
          if (!cached) {
            // A failed load is not this task's picker: reopening the dialog
            // must retry instead of trusting an empty/failed read.
            setPickerTaskId(null);
            setError(message);
            setSessionsTitlesPending(false);
          } else {
            // A cached list stays usable: a failed background refresh must not
            // blank rows the user can still pick from. Its titles can still be
            // filled, so keep that background work going.
            const rows = decorateSessions(cached.sessions);
            setSessions(rows);
            if (rows.some((row) => !row.title)) void fillTitles(rows, generation);
            else setSessionsTitlesPending(false);
          }
        } finally {
          if (seq === pickerSeq.current) setPickerLoading(false);
        }
      }, [decorateSessions, fillTitles]);

      /**
       * Load the registered workspaces 新建会话 may target. This endpoint reads
       * the registry only, so opening the dialog never pays for the session list
       * or its title folding. One successful read is cached for the page; a
       * failure leaves the dialog usable with 「默认」 and retries next open.
       */
      const loadWorkspaces = React.useCallback(async () => {
        if (newWorkspacesLoaded.current || newWorkspacesLoading.current) return;
        newWorkspacesLoading.current = true;
        setNewWorkspacesError(null);
        try {
          const data = await call('/workspaces');
          if (!Array.isArray(data?.workspaces)) throw new Error('工作区列表格式不对');
          setNewWorkspaces(data.workspaces);
          newWorkspacesLoaded.current = true;
        } catch (cause) {
          setNewWorkspacesError(cause?.message || '读不到工作区');
        } finally {
          newWorkspacesLoading.current = false;
        }
      }, []);

      /** Tasks of one graph, for the settle dialog (loaded on demand). */
      const tasksFor = (id) => (id === graphId ? tasks : []);

      /** Late-bound closures: graph/state values change every render. */
      const stateRef = React.useRef({ graphId, selected, view, loadedGraphId: null });
      stateRef.current = { ...stateRef.current, graphId, selected, view, modal, graphMenu, barRows };

      /**
       * Open a task in the drawer, loading its timeline. The drawer is an overlay:
       * it does NOT change the view, so 今日 keeps its session bar and its order.
       * @param {string} id - task id.
       * @returns {Promise<void>} resolves once the drawer has its data.
       */
      const openTask = React.useCallback(async (id) => {
        setSelected(id);
        try {
          setDetail(await call(`/tasks/${id}`));
        } catch (cause) {
          setError(cause.message);
        }
      }, []);

      /**
       * Reload ONLY the session bar — never `/today`, `/graphs` or the board.
       * The bar is the one thing that changes while the page sits still (a
       * session starts or stops), so its refresh must not drag the whole page
       * with it (issue #10).
       *
       * Single-flight by construction: a tick that lands while a read is in
       * flight only records that one more read is wanted, so requests can never
       * stack. `id` is read again for the queued read, so switching graphs
       * mid-flight fetches the graph the page is on now.
       * @param {string|null} [id] - graph; defaults to the open one.
       * @returns {Promise<void>} resolves once this call's read (or queueing) is done.
       */
      const barFlight = React.useRef({ busy: false, queued: null });
      const loadBar = React.useCallback(async (id = stateRef.current.graphId) => {
        if (!id) return;
        const flight = barFlight.current;
        if (flight.busy) { flight.queued = id; return; }
        flight.busy = true;
        let target = id;
        try {
          while (target) {
            const requested = target;
            target = null;
            try {
              const data = await call(`/sessionbar?graphId=${encodeURIComponent(requested)}`);
              // A response for a graph the page has left must not repaint the bar.
              if (stateRef.current.graphId === requested) {
                // Row objects are rebuilt on every read; an unchanged bar would
                // otherwise re-render the page every tick.
                setBar((current) => (JSON.stringify(current) === JSON.stringify(data) ? current : (data ?? null)));
              }
            } catch {
              /* keep the last bar; the next tick retries (never a 500/blank bar) */
            }
            target = flight.queued;
            flight.queued = null;
          }
        } finally {
          flight.busy = false;
        }
      }, []);

      /**
       * Per-task collapse toggles in flight: taskId → `{ desired, confirmed,
       * running }`. The tree paints `desired` optimistically; the async loop
       * serializes PATCHes per task so rapid clicks settle on the last value and
       * never race on the server (issue #36).
       */
      const collapsePending = React.useRef(new Map());

      /** Update a task's fields in every local copy the page renders. */
      const patchTaskLocal = React.useCallback((taskId, fields) => {
        setTasks((current) => current.map((task) => (task?.id === taskId ? { ...task, ...fields } : task)));
        setTodayRows((current) => current.map((row) => (
          row?.task?.id === taskId ? { ...row, task: { ...row.task, ...fields } } : row
        )));
        setInbox((current) => current.map((task) => (task?.id === taskId ? { ...task, ...fields } : task)));
        setDetail((current) => (
          current?.task?.id === taskId ? { ...current, task: { ...current.task, ...fields } } : current
        ));
      }, []);

      /** Overlay an in-flight optimistic collapse value on freshly loaded tasks. */
      const withPendingCollapses = React.useCallback((list) => {
        if (!Array.isArray(list) || collapsePending.current.size === 0) return list;
        return list.map((task) => {
          const entry = task && collapsePending.current.get(task.id);
          return entry && Boolean(task.collapsed) !== entry.desired ? { ...task, collapsed: entry.desired } : task;
        });
      }, []);

      /** The same overlay for today rows, whose task is nested under `row.task`. */
      const withPendingCollapseRows = React.useCallback((rows) => {
        if (!Array.isArray(rows) || collapsePending.current.size === 0) return rows;
        return rows.map((row) => {
          const entry = row?.task && collapsePending.current.get(row.task.id);
          return entry && Boolean(row.task.collapsed) !== entry.desired
            ? { ...row, task: { ...row.task, collapsed: entry.desired } }
            : row;
        });
      }, []);

      /**
       * Toggle one task's branch immediately (caret / arrow keys) and PATCH it.
       *
       * The tree repaints on the local state at once, so expand/collapse never
       * waits for the full-page refresh (issue #36). A failed write rolls back
       * to the last server-confirmed value and reports the error; a second click
       * during an in-flight PATCH queues the next desired value instead of
       * racing it, so rapid clicks always settle on the last one clicked.
       * @param {object} task - the task row whose branch toggles.
       * @returns {void}
       */
      const toggleCollapsed = (task) => {
        const id = task?.id;
        if (typeof id !== 'string' || id === '') return;
        const pending = collapsePending.current;
        let entry = pending.get(id);
        if (!entry) {
          entry = { desired: Boolean(task.collapsed), confirmed: Boolean(task.collapsed), running: false };
          pending.set(id, entry);
        }
        entry.desired = !entry.desired;
        patchTaskLocal(id, { collapsed: entry.desired });
        if (entry.running) return;
        entry.running = true;
        void (async () => {
          try {
            while (true) {
              const target = entry.desired;
              try {
                const updated = await call(`/tasks/${id}`, 'PATCH', { collapsed: target });
                entry.confirmed = updated?.collapsed !== undefined ? Boolean(updated.collapsed) : target;
                if (entry.desired !== target) continue; // a newer click owns the result
                patchTaskLocal(id, { collapsed: entry.confirmed });
                setError(null);
                break;
              } catch (cause) {
                if (entry.desired !== target) continue; // retry with the latest click
                entry.desired = entry.confirmed;
                patchTaskLocal(id, { collapsed: entry.confirmed });
                setError(cause?.message ?? '折叠状态没有保存');
                break;
              }
            }
          } finally {
            entry.running = false;
            pending.delete(id);
          }
        })();
      };

      /**
       * Load one graph: tasks, links, executors and events, then its session bar.
       * The bar always reloads: it is the thing a judgement changes, and a stale
       * bar ("still 待判断" after 接受) is what the old `quiet` refresh caused.
       * @param {string|null} id - graph.
       * @param {() => boolean} [isCurrent] - whether this load still owns the page.
       * @returns {Promise<void>} resolves once loaded and announced.
       */
      const loadGraph = React.useCallback(async (id, isCurrent = () => true) => {
        // Marked loaded only once the board is in: a request that lands meanwhile waits.
        stateRef.current.loadedGraphId = null;
        if (!id) {
          setTasks([]);
          setLinks([]);
          setExecutors([]);
          setEvents({});
          return;
        }
        const board = await call(`/graphs/${id}/board`);
        // A newer refresh/switch owns the page: its graph must not be overwritten
        // by a board that was requested earlier (the stale-response race).
        if (!isCurrent()) return;
        setTasks(withPendingCollapses(board.tasks));
        setLinks(board.links);
        setExecutors(board.executors);
        setEvents(board.events ?? {});
        // The board is in: a request that waited for tasks can now be answered.
        // (Announced before the bar loads, so the dialog opens without waiting.)
        stateRef.current.loadedGraphId = id;
        // State is set from explicit values only: `call()` resolves to `data`, and
        // `setBar(promise)` would store the promise (our own POSTs resolve to
        // `undefined`, which would blank the bar the same way).
        await loadBar(id);
      }, [loadBar, withPendingCollapses]);

      /**
       * Re-read the open task's detail (events, upstream, and `reviewedAt` — the
       * thing that decides 待判断). Every write ends here, so a fresh receipt or a
       * fresh 记一笔 shows up without the user pressing 刷新.
       * @param {string|null} [id] - task; defaults to the open one.
       * @returns {Promise<void>} resolves once the drawer has its data.
       */
      const loadDetail = React.useCallback(async (id = stateRef.current.selected) => {
        if (!id) { setDetail({ events: [], ancestors: [], blocked: false }); return; }
        try {
          setDetail(await call(`/tasks/${id}`));
        } catch {
          /* a deleted task: the next refresh clears it */
        }
      }, []);

      React.useEffect(() => {
        stateRef.current.selected = selected;
        void loadDetail(selected);
      }, [selected, loadDetail]);

      /** Local `YYYY-MM-DD` for one instant in the host's day convention. */
      const localDayOf = (at) => {
        const d = new Date(at);
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      };

      /**
       * Load today's list: one read, so the page never paints an old list next
       * to a new day. The GET itself runs the carry sweep on the host
       * (EXECUTION-MODEL §3.1).
       * @returns {Promise<any[]>} today's rows (also stored in state).
       */
      const todayCall = React.useCallback(async () => {
        const response = await fetch(new URL(`${API}/today`, document.baseURI));
        const json = await response.json().catch(() => null);
        if (!response.ok || !json?.ok) throw new Error(json?.message || `HTTP ${response.status}`);
        // `data` is today's rows; legacy `next` / `blocked` fields are ignored.
        setTodayRows(withPendingCollapseRows(Array.isArray(json.data) ? json.data : []));
        return json.data;
      }, [withPendingCollapseRows]);

      /** Newest refresh wins: an older response must not repaint the page. */
      const refreshSeq = React.useRef(0);

      /**
       * Load the page's own state: graphs, today (+ yesterday's leftovers), the
       * inbox, then the open graph's board and bar.
       *
       * The session list is deliberately absent: on a large home folding every
       * session's title reads the whole corpus, so the graph must not wait for
       * it, nor pay for it again on every retry. The attach/delegate dialogs
       * load the list through `loadPicker` when they open.
       * @param {string|null} [id] - graph to open; omitted keeps the current one.
       * @returns {Promise<void>} resolves when the page state is updated.
       */
      const refresh = React.useCallback(async (id = stateRef.current.graphId) => {
        const seq = refreshSeq.current + 1;
        refreshSeq.current = seq;
        const isCurrent = () => seq === refreshSeq.current;
        try {
          const yesterday = localDayOf(Date.now() - 86_400_000);
          const aheadDays = [1, 2, 3].map((offset) => dayFromToday(offset));
          const [graphList, , inboxTasks, tail, ...aheadLists] = await Promise.all([
            call('/graphs'),
            // Today first: its sweep (unfinished earlier days → today) must land
            // before the open graph's board is read, or the board's first paint
            // could miss the carried tasks.
            todayCall(),
            call('/inbox'),
            call(`/today?date=${encodeURIComponent(yesterday)}`).catch(() => []),
            // 明天 / 后天 / 大后天: server rows for the drawer's planned marks and
            // the 今日 day switch; a refresh restores both.
            ...aheadDays.map((day) => call(`/today?date=${encodeURIComponent(day)}`).catch(() => [])),
          ]);
          // A newer refresh owns the page now: its graph list is the truth.
          if (!isCurrent()) return;
          setGraphs(graphList);
          setGraphsLoaded(true);
          setInbox(inboxTasks);
          setYesterdayIds((tail ?? []).map((row) => row.taskId));
          setAheadRows(Object.fromEntries(aheadDays.map((day, index) => [
            day,
            Array.isArray(aheadLists[index]) ? aheadLists[index] : [],
          ])));
          const ranked = [...graphList].sort((left, right) => right.updatedAt - left.updatedAt);
          const wanted = id ?? stateRef.current.graphId;
          const next = wanted && graphList.some((item) => item.id === wanted) ? wanted : (ranked[0]?.id ?? graphList[0]?.id ?? null);
          // The list landed, empty or not: the timers below are only for a load
          // that never arrived, never for "this home has no graph".
          stateRef.current.graphsLoaded = true;
          setGraphId(next);
          await loadGraph(next, isCurrent);
          if (!isCurrent()) return;
          // The drawer is part of the page: refresh it with everything else.
          await loadDetail();
          if (!isCurrent()) return;
          setError(null);
          // Main-line tasks / mounts / today changed: let the sidebar card
          // re-read its plugin snapshot (issue #46; no host polling).
          invalidateTodayCard();
        } catch (cause) {
          if (isCurrent()) setError(cause.message);
        }
      }, [todayCall, loadGraph, loadDetail]);

      React.useEffect(() => { void refresh(null); }, []);

      // The graph list is loaded once on mount; DSH may hold the panel's request
      // until the shell is interactive, so a click that lands before the first
      // load used to be a no-op. Writes still go through the API either way.
      React.useEffect(() => {
        stateRef.current.refresh = refresh;
        // Two more tries only if the first load never landed (the shell sometimes
        // holds the panel's first request until it is interactive).
        const retries = [2000, 6000].map((ms) => setTimeout(() => {
          if (!stateRef.current.graphsLoaded) void refresh(null);
        }, ms));
        return () => retries.forEach(clearTimeout);
      }, [refresh]);

      /**
       * Keep plugin-owned bar data fresh without polling for live status (#10 / #43).
       *
       * DSH live state (running / unread / failed) arrives through the subscribed
       * client catalog + `uiSession:sessionStatus` table above: those updates
       * repaint immediately and never ask this host for a session list read.
       * Only plugin-owned data (a tool-written receipt, a declared waiting/failed,
       * another tab's mount change) has no client change feed, so one slow
       * fallback read remains; visibility changes catch up at once. Polling stops
       * while `document.hidden`, and `loadBar` is single-flight.
       */
      React.useEffect(() => {
        // The page runs in a browser; a markup harness without the Page
        // Visibility API has no hidden state to respect and nothing to poll for.
        if (typeof document.addEventListener !== 'function' || typeof document.hidden !== 'boolean') return undefined;
        const tick = () => {
          if (document.hidden) return;
          void loadBar();
        };
        tick();
        const timer = setInterval(tick, BAR_PLUGIN_REFRESH_MS);
        const onVisible = () => {
          // A tab that comes back into view catches up immediately, then resumes.
          if (!document.hidden) tick();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisible);
        };
      }, [loadBar]);


      /** Today's sentence for one task (what the pack's 你这一轮要做的 leads with). */
      const intentOf = (taskId) => todayRows.find((row) => row.taskId === taskId)?.intent ?? '';

      /** Open the one 添加执行者 dialog, on the branch the entry point asked for. */
      const openAddExecutor = (task, options = {}) => {
        if (!task) {
          setError('这张图还没有可添加执行者的未完成任务：先加一个任务，再从会话菜单「加入任务…」。');
          return;
        }
        const mode = options.mode === 'new' ? 'new' : 'existing';
        const cached = packCache.current.get(`${task.id}:${intentOf(task.id)}`) ?? null;
        setPickerError(null);
        setModal({
          kind: 'add', task, mode,
          initialSessionId: options.initialSessionId ?? '',
          allowHuman: options.allowHuman !== false,
          pickTask: options.pickTask === true,
          pack: cached,
          packLoading: false,
          packError: null,
        });
        if (options.initialSessionId) setSelected(task.id);
        if (mode === 'existing' && pickerTaskId !== task.id) void loadPicker(task.id);
        if (mode === 'new' && !cached) void ensurePack(task);
        if (mode === 'new') void loadWorkspaces();
      };

      /** Load (or reuse) the context pack for the dialog's current task. */
      const ensurePack = async (task) => {
        if (!task) return;
        const key = `${task.id}:${intentOf(task.id)}`;
        const patch = (fields) => setModal((current) => (
          current?.kind === 'add' && current.task.id === task.id ? { ...current, ...fields } : current
        ));
        const cached = packCache.current.get(key);
        if (cached) { patch({ pack: cached, packLoading: false, packError: null }); return; }
        if (packLoadingKeys.current.has(key)) return;
        packLoadingKeys.current.add(key);
        patch({ packLoading: true, packError: null });
        try {
          const data = await call(`/delegate/${task.id}?intent=${encodeURIComponent(intentOf(task.id))}`);
          packCache.current.set(key, data);
          patch({ pack: data, packLoading: false });
        } catch (cause) {
          patch({ packLoading: false, packError: cause.message });
        } finally {
          packLoadingKeys.current.delete(key);
        }
      };

      /** Move the dialog to another task (the session bar / menu task picker). */
      const changeAddTask = (taskId) => {
        const task = inventory.find((candidate) => candidate.id === taskId);
        if (!task) return;
        setSelected(task.id);
        setModal((current) => {
          if (current?.kind !== 'add') return current;
          const cached = packCache.current.get(`${task.id}:${intentOf(task.id)}`) ?? null;
          return { ...current, task, pack: cached, packLoading: false, packError: null };
        });
        if (pickerTaskId !== task.id) void loadPicker(task.id);
      };

      /** ＋ 交给 Agent on a today row: the same dialog, already on 新建会话. */
      const openNewSession = (task) => openAddExecutor(task, { mode: 'new' });

      /** ＋ 加入会话 on the bar: the task the bar shows, else today's first open task. */
      const openSessionBarAdd = () => {
        let target = null;
        const usable = (task) => Boolean(task) && task.status !== 'done' && task.status !== 'dropped'
          && !parkedAncestor(inventory, task.id);
        // A task-scoped bar adds to the task it is showing, even when that task is
        // not in today. Only the graph-wide view keeps today's first open task.
        if (sessionScope === 'task' && usable(selectedTask)) target = selectedTask;
        for (const row of target ? [] : todayRows) {
          const task = inventory.find((candidate) => candidate.id === row.taskId);
          if (usable(task)) {
            target = task;
            break;
          }
        }
        target = target ?? attachTarget();
        if (!target) {
          setError('这张图还没有可添加执行者的未完成任务：先加一个任务，再从侧栏菜单「加入任务…」添加。');
          return;
        }
        openAddExecutor(target, { mode: 'existing', allowHuman: false, pickTask: true });
      };

      /**
       * One submit for every branch: the same `executors` row, plus a session
       * (and one prompt) only for 新建会话. Throws to the dialog on failure, so
       * everything already typed stays on screen.
       */
      const submitAdd = async (task, payload) => {
        setBusy(true);
        try {
          if (payload.kind === 'human') {
            await call('/executors', 'POST', { taskId: task.id, kind: 'human', label: payload.label, note: payload.note });
            setModal(null);
            setToast(`已添加「${payload.label}」`);
            setSelected(task.id);
            await refresh();
            setError(null);
            return;
          }
          if (payload.mode === 'new') {
            await call(`/delegate/${task.id}`, 'POST', {
              pack: payload.pack,
              label: payload.label,
              // '' means 默认 (DSH's own current workspace): omit it entirely.
              ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
            });
            setModal(null);
            setToast('已新建会话并添加');
            await refresh();
            setError(null);
            return;
          }
          await call('/executors', 'POST', { taskId: task.id, sessionId: payload.sessionId, label: payload.label });
          // Remember the mount on the loaded picker (and its cache), so
          // reopening this task's dialog shows the row as 「已在这件事上」
          // without a reload.
          const markAttached = (row) => (
            row.sessionId === payload.sessionId ? { ...row, attachedHere: true } : row
          );
          setSessions((list) => list.map(markAttached));
          const pickerEntry = pickerCache.current.get(task.id);
          if (pickerEntry) pickerEntry.sessions = pickerEntry.sessions.map(markAttached);
          let sendFailed = false;
          if (payload.pack) {
            try {
              const sent = await call('/delegate/send', 'POST', { taskId: task.id, sessionId: payload.sessionId, pack: payload.pack });
              if (sent?.ok === false) sendFailed = true;
            } catch {
              // The mount already landed: keep it and say the pack did not go out.
              sendFailed = true;
            }
          }
          setModal(null);
          setToast(sendFailed ? '已添加；上下文包没发出去' : payload.pack ? '已添加并发出上下文包' : '已添加');
          setSelected(task.id);
          await refresh();
          setError(null);
        } catch (cause) {
          // A duplicate is usually a stale picker: refresh its attached marks and
          // let the dialog show the server's reason.
          if (cause?.code === 'duplicate') void loadPicker(task.id);
          throw cause;
        } finally {
          setBusy(false);
        }
      };

      /**
       * Run one write, then refresh and surface the result.
       * @param {() => Promise<any>} action - the write.
       * @param {string} [doneText] - toast text on success.
       * @returns {Promise<any>} the write's result.
       */
      const run = async (action, doneText) => {
        setBusy(true);
        try {
          const result = await action();
          await refresh();
          setError(null);
          if (doneText) setToast(doneText);
          return result;
        } catch (cause) {
          const extra = cause.details?.cycle ? `（环：${cause.details.cycle.join(' → ')}）` : '';
          setError(`${cause.message}${extra}`);
          return undefined;
        } finally {
          setBusy(false);
        }
      };

      // -------------------------------------------------------------------------
      // 加入任务… one click: a session row menu published a request; pick the
      // target task, open the attach dialog with that session already selected.
      // -------------------------------------------------------------------------
      const attachRequest = React.useSyncExternalStore(attachChange, attachRequestSnapshot, attachRequestSnapshot);

      /**
       * Where an attach request should land.
       *
       * 今日 is the page the user arranges: take the opened task when it is listed
       * there, else today's first row (today's order IS the priority). On the other
       * views the drawer's task wins, else the most recently updated open task.
       * @returns {any} the target task, or null when the graph has no open task.
       */
      const attachTarget = () => {
        const pool = view === 'today' ? todayRows.map((row) => row.taskId) : null;
        const usable = (task) => Boolean(task) && task.status !== 'done' && task.status !== 'dropped'
          && !parkedAncestor(inventory, task.id) && (!pool || pool.includes(task.id));
        if (usable(selectedTask)) return selectedTask;
        if (pool) {
          for (const taskId of pool) {
            const task = inventory.find((candidate) => candidate.id === taskId);
            if (usable(task)) return task;
          }
        }
        return pickableTasks(inventory)[0] ?? selectedTask ?? null;
      };

      /**
       * Open the attach dialog for one request. Only runs once a graph is loaded:
       * a request can arrive before the page has one (a fresh mount).
       * @param {{sessionId: string, title: string}} request - the session to attach.
       * @returns {void}
       */
      const armAttach = React.useCallback((request) => {
        const target = attachTarget();
        if (!target) {
          setError('这张图还没有可添加执行者的未完成任务：先加一个任务，再从会话菜单「加入任务…」。');
          return;
        }
        setSelected(target.id);
        openAddExecutor(target, {
          mode: 'existing',
          initialSessionId: request.sessionId,
          allowHuman: false,
          pickTask: true,
        });
      }, [view, todayRows, inventory, selectedTask, pickerTaskId, loadPicker]);

      React.useEffect(() => {
        // A request often arrives while the page is still mounting, before it has a
        // graph (or even a request to read): keep it until it can be answered.
        if (!graphId || !attachRequest) return;
        // A known graph is not a loaded one: wait for its tasks, else the page
        // would answer "no open task" before the board ever arrived.
        const request = takeAttachRequest(() => stateRef.current.loadedGraphId === stateRef.current.graphId);
        if (request) armAttach(request);
      }, [attachRequest, graphId, armAttach]);

      /**
       * 记一笔 from a today row: open the row's inline input, or submit the line.
       * The first call (`entry` absent) only opens it.
       * @param {string} taskId - today's row.
       * @param {{text: string, logKind: string}} [entry] - the sentence.
       * @returns {Promise<void>} resolves after the write.
       */
      const dayLog = async (taskId, entry) => {
        if (!entry) { setLogging(taskId); return; }
        await run(() => call(`/tasks/${taskId}/events`, 'POST', { kind: 'log', ...entry }), '已记一笔');
        setLogging(null);
      };

      /**
       * Rename one mount (session or human). An explicit edit pins `label` as
       * manual in the host, so later session-title refreshes never overwrite it;
       * a successful save refreshes the board, session bar and open task.
       * @param {object} executor - the mount row.
       * @param {string} label - the new display name.
       * @returns {Promise<boolean>} whether the save succeeded.
       */
      const renameExecutor = async (executor, label) => {
        const next = String(label ?? '').trim();
        if (!next) {
          setError('执行者名字不能为空');
          return false;
        }
        setBusy(true);
        try {
          await call(`/executors/${executor.id}`, 'PATCH', { label: next });
          await refresh();
          setError(null);
          setToast(`已改名为「${next}」`);
          return true;
        } catch (cause) {
          setError(cause.message);
          return false;
        } finally {
          setBusy(false);
        }
      };

      /**
       * Archive or restore one session mount for its task (issue #56). The
       * write is per mount and reversible; a failed restore (for example the
       * session is still natively archived in DSH) surfaces the host message.
       * @param {object} executor - the mount row.
       * @param {boolean} archived - true to archive, false to restore.
       * @returns {Promise<void>} resolves after the refresh.
       */
      const archiveExecutor = async (executor, archived) => {
        const name = executor?.label || executor?.sessionId || '执行者';
        await run(
          () => call(`/executors/${executor.id}`, 'PATCH', { archived: Boolean(archived) }),
          archived ? `已归档「${name}」` : `已恢复「${name}」`,
        );
      };

      /** Answer a waiting session from the bar (peek) without leaving 主线. */
      const answerSession = async (taskId, executorId) => {
        const task = inventory.find((candidate) => candidate.id === taskId);
        const mount = executors.find((row) => row.id === executorId)
          ?? barRows.find((row) => row.id === executorId);
        setModal({ kind: 'peek', taskId, task, executor: mount });
        // The reply needs a session; load the picker list in the background when
        // the bar row did not carry it.
        if (!mount?.sessionId && sessions.length === 0) await loadPicker(taskId);
      };

      const openSession = (sessionId) => {
        if (!sessionId) return;
        const outcome = archivedOpen.open(sessionId);
        if (outcome === 'archived') {
          setError(null);
          return;
        }
        if (outcome === 'opened') return;
        setError('当前环境打不开会话；会话本身没有被改动。');
      };

      const createGraph = async (event) => {
        event.preventDefault();
        const name = newGraph.trim();
        if (!name) return;
        setBusy(true);
        try {
          const made = await call('/graphs', 'POST', { name });
          setNewGraph('');
          // The phone header hides the box behind ＋新图: close it again on success.
          setNewGraphOpen(false);          // A first run has no graph yet: the name box was the user's whole
          // interaction, so say what happened instead of just swapping the chip.
          setToast(`已建图「${made.name}」`);
          try {
            await refresh(made.id);
            setError(null);
          } catch (cause) {
            // The graph exists; a failed reload must not read as a failed create.
            setError(`已建图「${made.name}」，但页面没刷新成功：${cause.message}`);
          }
        } catch (cause) {
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      /**
       * Put the cursor in the header's 建图 box. A small delay keeps the shell's
       * own outside-click handling from stealing the focus back on the same turn.
       * @returns {void}
       */
      const focusCreateGraph = () => {
        setGraphMenu(false);
        setGraphMenuActive(false);
        setNewGraphOpen(true);
        setTimeout(() => {
          const field = newGraphRef.current;
          if (!field) return;
          field.focus();
          field.select?.();
        }, 0);
      };

      /**
       * Run one write and offer 撤销 on the toast. The undo is the reverse call;
       * when it fails the error says so instead of pretending it worked.
       * @param {() => Promise<any>} action - the write.
       * @param {string} doneText - toast text on success.
       * @param {(() => Promise<any>)|null} [undo] - the reverse write, or null.
       * @param {string} [undoText] - toast text after a successful undo.
       * @returns {Promise<any>} the write's result.
       */
      const runUndoable = async (action, doneText, undo, undoText = '已撤销') => {
        const result = await run(action, doneText);
        if (result !== undefined && undo) setToast({ text: doneText, action: { label: '撤销', run: undo, done: undoText } });
        return result;
      };

      /** New task in the open graph (root, or under `parent`). */
      const openCreate = (parent = null) => {
        if (!graph) { setError('先建一张图：右上角「切换图」里可以新建。'); return; }
        setModal({ kind: 'create', parent });
      };

      // The key handler is installed once and reads the latest closures here.
      stateRef.current.create = openCreate;

      /** Switch the open graph without dropping the current view. */
      const switchGraph = (id) => {
        setGraphMenu(false);
        setGraphMenuActive(false);
        // Tabs are addressable while the menu is closed (the list stays in the DOM),
        // so a click on one is a switch even when the menu never opened.
        if (!id || id === graphId) return;
        setSelected(null);
        stateRef.current.graphId = id;
        setGraphId(id);
        void loadGraph(id);
      };

      /**
       * Global shortcuts (HANDOFF §6: keyboard reachable). Ignored while the user
       * is typing in a field, and while a dialog is up (that dialog owns the keys).
       */
      // Installed once: its body reads the live page state through `stateRef`, so a
      // re-render (or a view/graph switch) never unmounts the listener mid-keypress.
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
          // Esc is not a "type into a field" key: with the drawer open it closes it
          // even when focus sits in the drawer's 记一笔 box (the box does not use it).
          if (event.key === 'Escape') {
            if (stateRef.current.graphMenu) { event.preventDefault(); setGraphMenu(false); setGraphMenuActive(false); return; }
            if (stateRef.current.selected && !stateRef.current.modal) { event.preventDefault(); setSelected(null); return; }
            return;
          }
          // Typing in any field wins: a focused input keeps every other key, incl. n.
          const tag = (event.target?.tagName ?? '').toLowerCase();
          if (tag === 'input' || tag === 'textarea' || tag === 'select' || event.target?.isContentEditable) return;
          if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
          // Any other shortcut belongs to the text field while one is focused, and to
          // a dialog while one is up (each dialog handles its own Esc).
          if (stateRef.current.modal) return;
          if (event.key === 'n' || event.key === 'N') { event.preventDefault(); stateRef.current.create?.(null); return; }
          if (event.key === '/') {
            event.preventDefault();
            setView('inbox');
            setTimeout(() => document.querySelector('input[aria-label="收集一句话"]')?.focus(), 60);
            return;
          }
          const digit = Number(event.key);
          if (event.shiftKey || !(digit >= 1 && digit <= TABS.length)) return;
          event.preventDefault();
          setView(TABS[digit - 1].id);
        };
        document.addEventListener('keydown', onKey);
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, []);

      /** Flash one row after a write, so a move is visible even when the order did not change. */
      const flash = (taskId) => {
        setMovedId(taskId);
        setTimeout(() => setMovedId((current) => (current === taskId ? null : current)), 1200);
      };

      /** 加入今天 (§3 manual): the new row joins at the bottom, `order = 1`. */
      const addToToday = (taskId) => run(async () => {
        flash(taskId);
        await call('/today', 'POST', { taskId });
      }, '已加入今天');

      /** Move one row to a 1-based position in a day's list (§5 full renumber). */
      const moveToday = (taskId, position, date) => run(async () => {
        flash(taskId);
        await call(`/today/${taskId}/move`, 'POST', { position, ...(date ? { date } : {}) });
      });

      /** The ✓ (§7): flips the day's push mark; the task's status is untouched. */
      const setPushed = (taskId, pushed, date) => {
        if (!date) setTodayRows((rows) => rows.map((row) => (row.taskId === taskId ? { ...row, pushed } : row)));
        return run(() => call(`/today/${taskId}/pushed`, 'POST', { pushed, ...(date ? { date } : {}) }));
      };

      /**
       * 排到某天: give the task another execution day (§2.2; a task may be planned
       * for several days). Used by a today row's 安排日期 and the drawer's day
       * buttons; the row (if any) stays where it is.
       * @param {string} taskId - the task.
       * @param {string} date - the target day (明天 / 后天 / 大后天).
       */
      const scheduleTodayRow = (taskId, date) => run(async () => {
        const added = await call('/today', 'POST', { taskId, date });
        // Show the plan at once; the refresh that follows replaces it with the
        // host's ordered rows for that day.
        setAheadRows((rows) => ({
          ...rows,
          [date]: [...(rows[date] ?? []), added ?? { taskId, day: date }],
        }));
      }, `已排到${dayWord(dayOffset(date))}`);

      /**
       * Keep the sentence of one row. Every keystroke updates the row locally
       * (so the input never lags) and the write is debounced; a blur flushes it
       * immediately, so clicking away never loses the sentence. `date` names a
       * future day's row; absent is today.
       */
      const intentRef = React.useRef({ timer: null, pending: new Map() });
      const flushIntent = React.useCallback(async (taskId, date) => {
        const pending = intentRef.current.pending;
        const key = `${date ?? ''}:${taskId}`;
        if (!pending.has(key)) return;
        const { intent } = pending.get(key);
        pending.delete(key);
        try {
          await call(`/today/${taskId}/intent`, 'POST', { intent, ...(date ? { date } : {}) });
          if (date) {
            const rows = await call(`/today?date=${encodeURIComponent(date)}`);
            setAheadRows((current) => ({ ...current, [date]: Array.isArray(rows) ? rows : [] }));
          } else {
            setTodayRows(withPendingCollapseRows(await call('/today')));
          }
        } catch (cause) {
          setError(cause.message);
        }
      }, []);
      const setIntent = (taskId, intent, date) => {
        if (date) {
          setAheadRows((current) => ({
            ...current,
            [date]: (current[date] ?? []).map((row) => (row.taskId === taskId ? { ...row, intent } : row)),
          }));
        } else {
          setTodayRows((rows) => rows.map((row) => (row.taskId === taskId ? { ...row, intent } : row)));
        }
        intentRef.current.pending.set(`${date ?? ''}:${taskId}`, { taskId, date, intent });
        if (intentRef.current.timer) clearTimeout(intentRef.current.timer);
        intentRef.current.timer = setTimeout(() => {
          intentRef.current.timer = null;
          for (const entry of [...intentRef.current.pending.values()]) void flushIntent(entry.taskId, entry.date);
        }, 600);
      };
      React.useEffect(() => () => {
        if (intentRef.current.timer) clearTimeout(intentRef.current.timer);
      }, []);

      /**
       * ↑↓ among siblings through the move API: up = right after the sibling above,
       * down = right before the sibling below (the service's `after`/`before` slots).
       * @param {any} task - the task to move.
       * @param {'up'|'down'} direction - which row it moves past.
       */
      const moveSibling = (task, direction) => {
        const siblings = childrenOf(tasks, task.parentId);
        const at = siblings.findIndex((candidate) => candidate.id === task.id);
        const target = direction === 'up' ? siblings[at - 1] : siblings[at + 1];
        if (!target) return;
        void run(() => call(`/tasks/${task.id}/move`, 'POST', {
          parentId: task.parentId,
          ...(direction === 'up' ? { afterTaskId: target.id } : { beforeTaskId: target.id }),
        }), direction === 'up' ? '已上移一位' : '已下移一位');
      };

      const drag = {
        start: (event, task) => {
          dragRef.current = task.id;
          try {
            event.dataTransfer.setData('text/plain', task.id);
            event.dataTransfer.effectAllowed = 'move';
          } catch {
            /* some browsers refuse custom data */
          }
        },
        over: (event, task) => {
          if (!dragRef.current || dragRef.current === task.id) return;
          // Always allow the drop: a drop target that stops calling preventDefault
          // (edge zone on a row already under the pointer) would cancel the drop.
          event.preventDefault();
          const box = event.currentTarget.getBoundingClientRect();
          const ratio = (event.clientY - box.top) / box.height;
          const mode = ratio < 0.28 ? 'top' : ratio > 0.72 ? 'bottom' : 'into';
          setDropHint({ taskId: task.id, mode });
        },
        drop: (event, task) => {
          const draggedId = dragRef.current;
          dragRef.current = null;
          setDropHint(null);
          if (!event || !task || !draggedId || draggedId === task.id) return;
          event.preventDefault();
          // Read the zone from this event instead of the last rendered hint: the hint
          // state lags one dragover behind, which used to land drops in the wrong slot.
          const box = event.currentTarget.getBoundingClientRect();
          const ratio = (event.clientY - box.top) / box.height;
          const mode = ratio < 0.28 ? 'top' : ratio > 0.72 ? 'bottom' : 'into';
          if (mode === 'into') {
            void run(() => call(`/tasks/${draggedId}/move`, 'POST', { parentId: task.id }));
          } else {
            // A sibling slot: share the target's parent and sit before/after it.
            void run(() => call(`/tasks/${draggedId}/move`, 'POST', {
              parentId: task.parentId,
              ...(mode === 'top' ? { beforeTaskId: task.id } : { afterTaskId: task.id }),
            }));
          }
        },
      };

      const judge = (taskId, action, text) => run(async () => {
        await call(`/tasks/${taskId}/judge`, 'POST', { action, ...(text ? { text } : {}) });
      }, action === 'close' ? '已接受并关闭' : action === 'accept' ? '已接受' : action === 'reject' ? '已打回' : '已回复');

      /**
       * 捕获: one sentence into the inbox, no question asked (HANDOFF §3.5).
       * It has its own field on the 收集箱 page so the 建图 input never flips meaning.
       * @param {string} [title] - the sentence; defaults to the capture box.
       * @returns {Promise<void>} resolves after the write.
       */
      const capture = async (title) => {
        const text = String(title ?? captureText).trim();
        if (!text) return;
        setBusy(true);
        try {
          await call('/inbox', 'POST', { title: text });
          setCaptureText('');
          setToast('已放进收集箱');
          await refresh();
        } catch (cause) {
          setError(cause.message);
        } finally {
          setBusy(false);
        }
      };

      const currentTab = TABS.find((tab) => tab.id === view) ?? TABS[0];

      /** Inbox / today counts for the tab badges. */
      const tabCount = {
        // Rows that still need pushing count the day's outstanding work.
        today: todayRows.filter((row) => !row.pushed).length,
        inbox: inbox.length,
        tree: tasks.filter((task) => task.parentId === null && task.status !== 'done' && task.status !== 'dropped').length,
      };
      const sortedGraphs = [...graphs].sort((left, right) => right.updatedAt - left.updatedAt);
      /** The 添加执行者 dialog's live task (the stored modal object is a snapshot). */
      const addTask = modal?.kind === 'add'
        ? (inventory.find((candidate) => candidate.id === modal.task.id) ?? modal.task)
        : null;

return h('div', { className: 'gg-page' },
        h('header', { className: 'gg-bar' },
          h('div', { className: 'gg-brand' },
            h(PanelIcon, { size: 18 }),
            h('h1', { className: 'gg-title' }, '主线')),
          h('div', { className: 'gg-tabs', role: 'tablist', 'aria-label': '视图' },
            TABS.map((tab, tabIndex) => h('button', {
              key: tab.id, type: 'button', role: 'tab', className: 'gg-tab',
              'aria-selected': view === tab.id ? 'true' : 'false',
              title: `${tab.label}（按 ${tabIndex + 1} 切换）`,
              onClick: () => setView(tab.id),
            },
            h(Icon, { name: tab.icon }),
            h('span', null, tab.label),
            // The badge is painted by CSS (`.gg-count[data-count]`), so the tab's
            // text content is exactly its label: never "今日23".
            tabCount[tab.id] ? h('span', { className: 'gg-count', 'data-count': String(tabCount[tab.id]), title: `${tabCount[tab.id]} 件`, 'aria-hidden': 'true' }) : null))),
          // The graph switcher: one chip for the open graph, every graph in a menu.
          // The list keeps role=tab + aria-current so the page and its tests read
          // the same roles as before; it is simply painted as a menu now.
          h('div', { className: 'gg-graphs' },
            h('button', {
              type: 'button', className: 'gg-graphs-btn', 'aria-haspopup': 'true',
              'aria-expanded': graphMenu ? 'true' : 'false',
              'aria-label': graph ? `切换图（当前：${graph.name}）` : '切换图',
              onClick: () => { setGraphFilter(''); setGraphMenu((open) => !open); },
              // A pointer press means whatever was open was dismissed by the shell's
              // outside listener: reopen from closed rather than toggle into a menu
              // that stays shut. Enter/Space (`detail` 0) keep the toggle.
              onPointerDown: (event) => {
                if (event.detail === 0) return;
                setGraphMenuActive(true);
                setGraphFilter('');
                setGraphMenu(true);
              },
            },
            h(Icon, { name: 'graph' }),
            h('span', { className: 'gg-cur' }, graph ? graph.name : (graphsLoaded ? (graphs.length ? '选一张图' : '还没有图') : '读取中…')),
            h(Icon, { name: 'chevronDown', small: true })),
            // Kept in the DOM when closed (visually hidden), so a script or a
            // keyboard user can still address a graph by its name; aria-expanded
            // on the button is what says whether the menu is open.
            // Clicking the list itself (not a tab) keeps it open: it is where the
            // eye and the pointer are while picking a graph.
            h('div', {
              className: `gg-menu${graphMenu ? '' : ' collapsed'}`, role: 'presentation',
              onClick: () => { if (graphMenu) setGraphMenuActive(true); },
            },
              h('div', { className: 'gg-menu-h' }, h('span', null, `全部图 · ${graphs.length}`)),
              // Not while the list is a confirmed-active drop target (open with a
              // pointer, and not switched since): an autoFocus there would move
              // focus (and scroll the list) on every outside click.
              graphs.length > 6 && !graphMenuActive ? h('input', {
                className: 'gg-input', style: { margin: '0 0 6px' }, autoFocus: true,
                placeholder: '按名字找图…', 'aria-label': '找图', value: graphFilter,
                onChange: (event) => setGraphFilter(event.target.value),
              }) : null,
              h('div', { className: 'gg-graph-tabs', role: 'tablist', 'aria-label': '图' },
                sortedGraphs.filter((item) => !graphFilter.trim() || item.name.toLowerCase().includes(graphFilter.trim().toLowerCase())).map((item) => h('button', {
                  key: item.id, type: 'button', role: 'tab', className: 'gg-graph-tab',
                  'aria-current': item.id === graphId ? 'true' : 'false',
                  onClick: () => switchGraph(item.id),
                },
                h('span', { className: 'gg-dot', style: { background: item.id === graphId ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l3)' } }),
                h('span', { className: 'gg-gn' }, item.name),
                // The "how long ago" note is painted from the attribute, so the
                // tab's text (and its accessible name) is just the graph's name.
                h('span', { className: 'gg-gm', 'data-time': fmtTime(item.updatedAt), title: `最近改动：${fmtTime(item.updatedAt)}`, 'aria-hidden': 'true' })))))),
          // Phone-only disclosure for the 建图 box (the box itself stays inline on
          // desktop). The button keeps the box reachable without a wrapped header.
          h('button', {
            type: 'button', className: 'gg-btn tiny ghost gg-newgraph-toggle',
            'aria-label': '新建图', 'aria-expanded': newGraphOpen ? 'true' : 'false', 'aria-controls': 'gg-newgraph-box',
            title: '新建图',
            onClick: () => {
              const next = !newGraphOpen;
              setNewGraphOpen(next);
              if (next) setTimeout(() => newGraphRef.current?.focus(), 0);
            },
          }, h(Icon, { name: 'plus', small: true }), h('span', { className: 'lbl' }, '新图')),
          // One job per field: this box only makes graphs (capture lives on its own
          // page), and it stays on the header so a new graph is one keystroke away.
          // An inline box, not a <form>: the key handler listens on the document and a
          // form's implicit submission makes Enter ambiguous. Enter here = create.
          h('div', { className: `gg-newgraph${newGraphOpen ? ' open' : ''}`, id: 'gg-newgraph-box' },
            h('input', {
              className: 'gg-input', placeholder: '新图名字', value: newGraph, ref: newGraphRef,
              onChange: (event) => setNewGraph(event.target.value), 'aria-label': '新图名字',
              onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void createGraph(event); } },
            }),
            h('button', { type: 'button', className: 'gg-btn', disabled: busy || !newGraph.trim(), onClick: (event) => void createGraph(event) }, '建图')),
          h('span', { className: 'gg-spacer' }),
          h(Btn, { icon: 'plus', variant: 'primary', onClick: () => openCreate(null), disabled: !graph,
            title: '新建任务（快捷键 n）' }, '新建任务')),
        error ? h('div', { className: 'gg-error', role: 'alert' }, h(Icon, { name: 'spark' }), h('span', null, error),
          h('button', { type: 'button', className: 'gg-btn tiny ghost', style: { marginLeft: 'auto' },
            onClick: () => setError(null) }, '知道了')) : null,
        h('div', { className: 'gg-shell' },
          h('div', { className: 'gg-body' },
            h('main', { className: 'gg-main' },
              h('div', { className: 'gg-head' },
                h('h2', { className: 'gg-h2' }, currentTab.label),
                h('span', { className: 'gg-sub' }, view === 'today' ? '执行层：今天做哪些' : (graph ? graph.name : '')),
                h('span', { style: { flex: 1 } }),
                view === 'inbox' ? h('span', { className: 'gg-dim', style: { fontSize: 12 } }, '按 / 聚焦输入框') : null,
                h(Btn, { icon: 'refresh', variant: 'ghost', onClick: () => void refresh() }, '刷新')),
              view === 'today' ? h(TodayView, {
                rows: planDay ? (aheadRows[planDay] ?? []) : todayRows,
                tasks: inventory, links, executors: displayExecutors, execStates, candidates, selected,
                onCreateTask: () => openCreate(null),
                onGoInbox: () => setView('inbox'),
                onOpen: openTask,
                onMove: moveToday,
                // 移出 is one click and reversible: the toast carries the undo back
                // (undo plans the day again; the same-day sweep never re-adds a
                // removed row, §3.1).
                onRemove: (taskId, date) => void runUndoable(
                  () => call(`/today/${taskId}${date ? `?date=${encodeURIComponent(date)}` : ''}`, 'DELETE'),
                  date ? `已移出${dayWord(dayOffset(date))}` : '已移出今天',
                  async () => { await call('/today', 'POST', { taskId, ...(date ? { date } : {}) }); },
                  date ? `已放回${dayWord(dayOffset(date))}` : '已放回今天'),
                onIntent: setIntent,
                onIntentCommit: (taskId, date) => void flushIntent(taskId, date),
                onPushed: setPushed,
                onSchedule: scheduleTodayRow,
                dayPlans,
                planDay,
                setPlanDay,
                movedId,
                onOpenSession: openSession,
                onDelegate: openNewSession,
                onLog: (taskId, entry) => void dayLog(taskId, entry),
                onPick: (taskId) => addToToday(taskId),
                logFor: logging,
                onCancelLog: () => setLogging(null),
                onSavedLog: () => setLogging(null),
              }) : null,
              view === 'tree' ? h('div', null,
                !graph
                  // An unloaded list is not an empty home: showing 「还没有图」 here
                  // is what invited a second graph (and then a refresh storm).
                  ? (graphsLoaded
                    ? h(EmptyState, { icon: 'graph', title: '还没有图', hint: '图是一件事的整体：一张图下面是一棵树，叶子才是能推进的事。' },
                      // Same road as the header box: ask for the name on the page, where
                      // the user is looking (the header box is the other road to 建图).
                      h('div', { className: 'gg-firstgraph' },
                        h('input', {
                          className: 'gg-input', autoFocus: true, 'aria-label': '新图名字', placeholder: '给这张图起个名字，比如「产品上线」',
                          value: newGraph, onChange: (event) => setNewGraph(event.target.value),
                          onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); void createGraph(event); } },
                        }),
                        h(Btn, { icon: 'plus', variant: 'primary', onClick: (event) => void createGraph(event), disabled: busy || !newGraph.trim() }, '建图')))
                    : h('div', { className: 'gg-empty compact' }, h('span', { className: 'gg-dim' }, '正在读取图列表…')))
                  : h(TreeView, {
                    graph, tasks, links, executors: displayExecutors, selected,
                    onSelect: (task) => void openTask(task.id),
                    // The row's ↑↓ and the flyout's move targets are the page's writes.
                    onMove: moveSibling,
                    onReorder: (task, mode) => {
                      if (mode === 'up') moveSibling(task, 'up');
                      else if (mode === 'down') moveSibling(task, 'down');
                      else setModal({ kind: 'move', task });
                    },
                    showMove: (task) => setModal({ kind: 'move', task }),
                    onToggle: toggleCollapsed,
                    onAddChild: (task) => setModal({ kind: 'create', parent: task }),
                    onAddToday: (task) => void addToToday(task.id),
                    dropHint, drag,
                    onCreateGraph: () => focusCreateGraph(),
                    onAddRoot: () => openCreate(null),
                  })) : null,
              view === 'deps' ? h(DepsView, {
                rows: todayRows, tasks: inventory, links, executors: displayExecutors, execStates,
                pick: depPick, setPick: setDepPick, onOpen: openTask,
                onAddLink: (task, kind) => setModal({ kind: 'dep', task, linkKind: kind }),
                onCreateTask: () => openCreate(null),
                onAddWave: (ids) => run(async () => {
                  for (const taskId of ids) await call('/today', 'POST', { taskId });
                }, '已把这一波排进今天'),
              }) : null,
              view === 'inbox' ? h('div', null,
                h('form', {
                  className: 'gg-capture',
                  onSubmit: (event) => { event.preventDefault(); void capture(captureText); },
                },
                h(Icon, { name: 'inbox' }),
                h('input', {
                  className: 'gg-input', value: captureText, autoFocus: true,
                  placeholder: '想到什么就写一句，不用现在决定归属（Enter 收下）',
                  'aria-label': '收集一句话', onChange: (event) => setCaptureText(event.target.value),
                }),
                h('button', { type: 'submit', className: 'gg-btn primary', disabled: busy || !captureText.trim() }, '收下')),
                h(InboxView, {
                  graphTasks: inbox,
                  graphs,
                  onSettle: (task) => setModal({ kind: 'settle', task }),
                  // 删掉 is a hard delete: no undo is promised, and the toast names
                  // the row so the wrong one can be noticed immediately.
                  onDelete: (task) => run(() => call(`/tasks/${task.id}`, 'DELETE'), `已删掉「${task.title}」`),
                  onOpenTask: (id) => void openTask(id),
                })) : null),
            // 会话栏 stays on 今日 whether or not the drawer is open: that is the
            // page where order and sessions are read together (HANDOFF §3.2).
            view === 'today' ? h(SessionBarPanel, {
              bar: liveBar,
              focusTask: selectedTask,
              scope: sessionScope,
              onScope: (next) => setScopePick({ taskId: selected, scope: next }),
              onOpen: openSession,
              onOpenTask: openTask,
              onPeek: (taskId, executorId) => void answerSession(taskId, executorId),
              onWatching: openSessionBarAdd,
            }) : null,
            selectedTask ? h(TaskDrawer, {
              graph, tasks: inventory, task: selectedTask, links, executors: displayExecutors, execStates,
              events: decorateClientEvents(detail.events ?? (events[selectedTask.id] ?? []), labelsById),
              receiptEvents: decorateClientEvents(detail.events ?? (events[selectedTask.id] ?? []), labelsById),
              onClose: () => setSelected(null),
              onLog: (taskId, entry) => void run(() => call(`/tasks/${taskId}/events`, 'POST', { kind: 'log', ...entry }), '已记一笔'),
              onAddExecutor: (task) => openAddExecutor(task, { mode: 'existing' }),
              onRenameExecutor: renameExecutor,
              onArchiveExecutor: archiveExecutor,
              onOpenSession: openSession,
              onDetach: (executor) => {
                // Reload the picker after a session left this task, so reopening
                // the dialog does not keep it marked 「已在这件事上」.
                void run(() => call(`/executors/${executor.id}`, 'DELETE'), '已移除')
                  .then(() => { if (executor.sessionId) void loadPicker(selectedTask.id); });
              },
              onOpenTask: openTask,
              onPark: (task) => setModal({ kind: 'park', task }),
              onUnpark: (taskId) => run(() => call(`/tasks/${taskId}/unpark`, 'POST', {}), '已恢复'),
              onToggleStatus: () => run(() => call(`/tasks/${selectedTask.id}`, 'PATCH', { status: selectedTask.status === 'doing' ? 'todo' : 'doing' })),
              onSetStatus: (status) => {
                if (status === 'done') {
                  const children = inventory.filter((task) => task.parentId === selectedTask.id
                    && task.status !== 'done' && task.status !== 'dropped');
                  setModal({ kind: 'close', task: selectedTask, children });
                  return;
                }
                void run(() => call(`/tasks/${selectedTask.id}`, 'PATCH', { status }), '已关闭这件事');
              },
              onEdit: (fields) => void run(() => call(`/tasks/${selectedTask.id}`, 'PATCH', fields), '已保存'),
              onUnlink: (linkId, title) => void run(() => call(`/links/${linkId}`, 'DELETE'), `已去掉「${title}」这一条关系`),
              onAddLink: (task, kind) => setModal({ kind: 'dep', task, linkKind: kind }),
              onJudge: judge,
              onAddToday: (taskId) => void addToToday(taskId),
              inToday: todayRows.some((row) => row.taskId === selectedTask.id),
              onSchedule: scheduleTodayRow,
              dayPlans,
              onMoveTask: (task) => setModal({ kind: 'move', task }),
            }) : null),
          // The footer is a hints strip, not a second action bar: while the drawer is
          // open it already carries 加入今天 / 明天 / 后天 / 大后天 / 交给 Agent /
          // 加上游 / 移到… / 添加执行者.
          // It sits on the shell (not inside the scrolling body) so it stays put.
          h('footer', { className: 'gg-foot' },
            h(Icon, { name: selectedTask ? 'spark' : 'graph', small: true }),
            h('span', { className: 'gg-dim', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 } },
              selectedTask
                ? pathText(graph, inventory, selectedTask)
                : '按 n 新建任务 · 1–4 切换视图 · / 收集一句话 · Esc 关掉抽屉'))),
        modal?.kind === 'create' ? h(CreateTaskModal, {
          graph, parent: modal.parent,
          onCancel: () => setModal(null),
          onSubmit: (title) => { const parent = modal.parent; setModal(null); void run(() => call('/tasks', 'POST', { graphId, parentId: parent?.id ?? null, title })); },
        }) : null,
        modal?.kind === 'settle' ? h(SettleModal, {
          task: modal.task,
          graphs,
          parentOf: (id) => tasksFor(id),
          onCancel: () => setModal(null),
          onSubmit: (targetGraph, parentId) => {
            const task = modal.task;
            setModal(null);
            void run(() => call(`/inbox/${task.id}/settle`, 'POST', { graphId: targetGraph, parentId }), '已安置');
          },
        }) : null,
        modal?.kind === 'dep' ? h(DepModal, {
          tasks: inventory, task: modal.task, kind: modal.linkKind ?? 'depends',
          onCancel: () => setModal(null),
          onSubmit: (toTaskId, kind) => {
            setModal(null);
            void run(() => call('/links', 'POST', { fromTaskId: modal.task.id, toTaskId, kind }),
              kind === 'relates' ? '已加一条相关' : '已加为上游');
          },
        }) : null,
        modal?.kind === 'park' ? h(ParkModal, {
          task: modal.task,
          onCancel: () => setModal(null),
          onSubmit: ({ reason, revisitAt }) => {
            setModal(null);
            void run(() => call(`/tasks/${modal.task.id}/park`, 'POST', { reason, revisitAt }), '整条分支已暂停');
          },
        }) : null,
        modal?.kind === 'close' ? h(CloseModal, {
          task: modal.task, children: modal.children ?? [],
          onCancel: () => setModal(null),
          onSubmit: ({ conclusion, skip }) => {
            setModal(null);
            void run(() => call(`/tasks/${modal.task.id}`, 'PATCH', { status: 'done', conclusion: skip ? '' : conclusion }),
              skip ? '已完成（没写结论）' : '已完成 · 结论已记下');
          },
        }) : null,
        modal?.kind === 'peek' ? h(PeekModal, {
          task: modal.task, executor: modal.executor, sessions,
          sessionId: modal.executor?.sessionId ?? null,
          onCancel: () => setModal(null),
          onSubmit: ({ sessionId, text, mode }) => {
            setModal(null);
            void run(async () => {
              await call('/delegate/send', 'POST', { sessionId, pack: text, mode });
              await call(`/tasks/${modal.taskId}/judge`, 'POST', { action: 'instruct', text });
            }, '已回复这个会话');
          },
        }) : null,
        modal?.kind === 'move' ? h(MoveModal, {
          tasks, task: modal.task,
          onCancel: () => setModal(null),
          onSubmit: (parentId) => { const task = modal.task; setModal(null); void run(() => call(`/tasks/${task.id}/move`, 'POST', { parentId }), '已移动'); },
        }) : null,
        modal?.kind === 'add' && addTask ? h(AddExecutorModal, {
          // Follow the live row while it exists; keep the requested task even if
          // it has since left the open-task set.
          task: addTask,
          tasks: inventory,
          todayRows,
          sessions,
          // Same subscribed live state tables as the main bar and today card
          // (issue #64): the picker rows derive their status from these, no
          // extra host read or subscription of their own.
          sessionStatus,
          sessionCatalog,
          workspaces,
          // 新建会话's own registry-only list; the picker filter above stays on
          // /sessions' workspaces so the existing branch is unchanged.
          newWorkspaces,
          newWorkspacesError,
          // The workspace filter is page state: reopening keeps the last pick.
          workspaceFilter,
          onWorkspaceFilter: setWorkspaceFilter,
          initialKind: 'agent',
          initialMode: modal.mode ?? 'existing',
          initialSessionId: modal.initialSessionId ?? '',
          pack: modal.pack ?? null,
          packLoading: modal.packLoading === true,
          packError: modal.packError ?? null,
          sessionsLoading: pickerLoading,
          sessionsError: pickerError,
          sessionsTitlesPending,
          pickerTaskId,
          busy,
          pickTask: modal.pickTask === true,
          allowHuman: modal.allowHuman !== false,
          onPickTask: changeAddTask,
          onNeedSessions: () => { if (pickerTaskId !== addTask.id) void loadPicker(addTask.id); },
          onNeedPack: () => void ensurePack(addTask),
          onNeedWorkspaces: () => void loadWorkspaces(),
          onCancel: () => setModal(null),
          onSubmit: (payload) => submitAdd(addTask, payload),
        }) : null,
        archivedOpen.dialog,
        // `dismissToast` is stable: a fresh arrow per render would re-arm the
        // toast's countdown, so the box never closes while the page re-renders.
        toast ? h(Toast, {
          text: typeof toast === 'string' ? toast : toast.text,
          action: typeof toast === 'string' ? null : toast.action,
          onDone: dismissToast,
        }) : null,
      );
    }

    /**
     * The page toast: one line, and an optional 撤销 that runs the reverse write.
     * An undo toast stays a little longer, because it is meant to be clicked.
     * @param {{text: string, action?: {label: string, run: () => Promise<void>, done: string}|null, onDone: () => void}} props - toast.
     * @returns {any} the toast.
     */
    function Toast({ text, action, onDone }) {
      // Keyed on the text, not on the handler: a re-render must not restart the
      // countdown (the box would never close while the page keeps re-rendering).
      React.useEffect(() => {
        const timer = setTimeout(onDone, action ? 6000 : 2600);
        return () => clearTimeout(timer);
      }, [text, action]);
      const [pending, setPending] = React.useState(false);
      const undo = async () => {
        if (pending) return;
        setPending(true);
        try {
          await action.run();
        } catch {
          /* the next refresh shows the truth; the toast just closes */
        }
        onDone();
      };
      return h('div', { className: 'gg-toast', role: 'status' },
        h('span', null, text),
        action ? h('button', { type: 'button', disabled: pending, onClick: () => void undo() }, pending ? '撤销中…' : action.label) : null);
    }

    // ---------------------------------------------------------------------------
    // Plugin export
    // ---------------------------------------------------------------------------

    const plugin = {
      inject: ['slots', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => installStyles(), 'goal-graph: page stylesheet');
        ctx.effect(() => {
          services.uiWorkspace = ctx.get('uiWorkspace') ?? null;
          try {
            services.layout = ctx.get('layout') ?? null;
          } catch {
            services.layout = null;
          }
          return () => {
            services.uiWorkspace = null;
            services.layout = null;
          };
        }, 'goal-graph: client services');
        // The native sidebar's session catalog is the live state source the page
        // subscribes to (issue #43): running/existence and current titles repaint
        // immediately without a host read. Optional, so a profile without the
        // sessions service keeps the stored/plugin fallback.
        ctx.inject(['sessions'], (sessionCtx) => {
          services.sessions = sessionCtx.sessions;
          sessionCatalogServiceChanged();
          return () => {
            services.sessions = null;
            sessionCatalogServiceChanged();
          };
        });
        // DSH's native archive set (issue #55): optional, so a profile without
        // the workspaces service keeps the old direct-open behavior.
        ctx.inject(['workspaces'], (workspaceCtx) => {
          const workspaces = workspaceCtx.workspaces ?? workspaceCtx.get?.('workspaces') ?? null;
          services.workspaces = workspaces;
          archivedSessionsServiceChanged();
          return () => {
            if (services.workspaces === workspaces) services.workspaces = null;
            archivedSessionsServiceChanged();
          };
        });
        // DSH's own completion read/unread table: optional, so a profile without
        // the status package (or an older Web bundle) keeps the old three states.
        ctx.inject(['uiSession', 'uiSession:sessionStatus'], (statusCtx) => {
          let uiSession = null;
          let status = null;
          try {
            uiSession = statusCtx.uiSession ?? null;
            status = uiSession?.sessionStatus ?? null;
          } catch {
            uiSession = null;
            status = null;
          }
          services.uiSession = uiSession;
          services.sessionStatus = status;
          uiSessionServiceChanged();
          sessionStatusServiceChanged();
          return () => {
            if (services.uiSession === uiSession) services.uiSession = null;
            if (services.sessionStatus === status) services.sessionStatus = null;
            uiSessionServiceChanged();
            sessionStatusServiceChanged();
          };
        });
        ctx.slots.inject('sidebar', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PAGE_KEY, order: 3, label: () => '主线' },
            PanelIcon,
          ),
        );
        ctx.slots.inject('main', function* () {
          yield ctx.slots.register({ name: 'main', key: PAGE_KEY }, Page);
        });
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
          ctx.slots.register(
            { name: 'sidebar.workspaces.session.menu.item', id: 'goal-graph-attach', order: 500 },
            SessionMenuAttach,
          ),
        );
        // Official footer slot: sits above Settings, coexists with other plugins'
        // footer actions (no DOM injection, issue #46).
        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register(
            { name: 'sidebar.footer.action', id: 'goal-graph-today', order: 20 },
            TodayFooterCard,
          ),
        );
      },
    };
    // Test seam (non-enumerable): pure card model checks live in node tests
    // without exposing anything through the plugin contract.
    Object.defineProperty(plugin, '__ggTodayCardModel', {
      value: {
        sessionPrimaryState,
        sidebarPrimaryState: sessionPrimaryState,
        sessionStateGroup,
        sessionStateLabel,
        sessionStateOfExecutor,
        SESSION_STATE_LABEL,
        SESSION_GROUP_LABEL,
        SESSION_GROUP_ORDER,
        taskAggregateState,
        buildTodayCardModel,
        todaySessionTitle,
        TodayFooterCard,
        refreshTodayCardSnapshot,
        getTodayCardSnapshot,
        invalidateTodayCard,
        openSessionById,
        openSessionOutcome,
        unarchiveAndOpenSession,
        waitForSessionUnarchived,
        archivedSessionIdsOf,
        isSessionArchived,
        readArchivedSessionIds,
        isExecutorArchived,
        archivedSessionPromptView,
        TODAY_AGG_LABEL,
      },
    });
    return plugin;
  },
});
