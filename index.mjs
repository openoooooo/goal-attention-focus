/**
 * dsh-goal-graph — host half entry.
 *
 * Opens the three storage domains, builds the API service, and mounts
 * `/goal-graph/api` on the DSH web server. The browser half (client.js) renders
 * the page and talks to this API.
 *
 * Optional capabilities resolve through `ctx.inject`, so the plugin stays
 * inactive in profiles without a web server instead of failing the whole boot.
 */
import { DOMAINS } from './host/domains.mjs';
import { daysDomain } from './host/domains-days.mjs';
import { guardGoalGraphStorage } from './host/storage-guard.mjs';
import { GoalGraphService } from './host/service.mjs';
import { ExecutorService, normalizeWorkspaces } from './host/executors.mjs';
import { FocusService } from './host/focus.mjs';
import { ReceiptService } from './host/receipts.mjs';
import { SessionBar } from './host/sessionbar.mjs';
import { SidebarToday } from './host/sidebar-today.mjs';
import { DelegateService } from './host/delegate.mjs';
import { ParkService } from './host/park.mjs';
import { registerTaskTools } from './host/tool-registrar.mjs';
import { createApiHandler, API_PATH } from './host/routes.mjs';
import { createTitleReader } from './host/session-titles.mjs';

export const name = 'goal-attention-focus';

/** Services the host half needs before it can do anything. */
export const inject = ['storageDomain'];

/**
 * Bundle row configuration (all optional).
 * @typedef {object} BundleConfig
 * @property {{enabled?: boolean}} [agentTools] - register the task tools on the Host registry (default off).
 */

export function apply(ctx, config) {
  /** Resolves with the services once the domains are open; the tools wait on it. */
  let releaseServices;
  const servicesReady = new Promise((resolve) => {
    releaseServices = resolve;
  });
  // Live Host capabilities: optional, so the plugin still serves the graph
  // when a profile has no session controller (the mount then reports it).
  let sessionController;
  let listSessions = async () => [];
  // The same read for callers that must tell "no sessions" from "not readable":
  // a failure returns null instead of an empty list, so the session bar can fall
  // back to the persisted state (issue #10) rather than claim everything is idle.
  let listLiveSessions = async () => null;
  let listWorkspaces = () => [];
  // DSH 0.4 native archive set (`workspaceRegistry.archivedSessionIds`),
  // read-only: this plugin never calls DSH's archive/unarchive APIs (issue #56).
  let listArchivedSessionIds = () => [];
  /** Session title reader; the session list itself carries no title. */
  let titlesOf = async () => new Map();
  ctx.inject(['sessionController'], (sessionCtx) => {
    sessionController = sessionCtx.sessionController;
    /** One Host session-list read; throws when the controller fails. */
    const readSessions = async () => {
      const value = await sessionController.list({}, new AbortController().signal);
      return value.items ?? [];
    };
    listSessions = async () => {
      if (!sessionController) return [];
      try {
        return await readSessions();
      } catch (error) {
        ctx.logger?.warn?.(`[goal-graph] session list failed: ${String(error?.message ?? error)}`);
        return [];
      }
    };
    listLiveSessions = async () => {
      if (!sessionController) return null;
      try {
        return await readSessions();
      } catch (error) {
        ctx.logger?.warn?.(`[goal-graph] live session list failed: ${String(error?.message ?? error)}`);
        return null;
      }
    };
    return () => {
      sessionController = undefined;
      listSessions = async () => [];
      listLiveSessions = async () => null;
    };
  });
  // Titles live in the session log, never in the session list. `sessionQuery`
  // folds them for the whole page in one bounded observation: one read per id
  // fanned out over every session could hold the corpus in memory and OOM the
  // host (see host/session-titles.mjs).
  ctx.inject(['sessionQuery'], (queryCtx) => {
    titlesOf = createTitleReader(queryCtx.sessionQuery);
    return () => {
      titlesOf = async () => new Map();
    };
  });
  ctx.inject(['workspaceRegistry'], (workspaceCtx) => {
    const registry = workspaceCtx.workspaceRegistry;

    listWorkspaces = () => {
      try {
        // DSH 0.4 removed Workspace.path: normalize to `{ id, title, path }`
        // using the default environment's main directory, with `path` as the
        // older-Host fallback (see normalizeWorkspaces).
        return normalizeWorkspaces(registry.list(), registry.environments);
      } catch {
        return [];
      }
    };
    listArchivedSessionIds = () => {
      try {
        const ids = registry.archivedSessionIds;
        if (Array.isArray(ids)) return ids;
        if (ids && typeof ids[Symbol.iterator] === 'function') return [...ids];
        return [];
      } catch {
        return [];
      }
    };
    // Startup one-way archive propagation once the storage services exist.
    void servicesReady
      .then((readyServices) => readyServices?.executors?.syncWorkspaceArchives?.())
      .catch(() => {});
    return () => {
      listWorkspaces = () => [];
      listArchivedSessionIds = () => [];
    };
  });

  // Task tools are OFF by default: conversations must not see the board.
  // `config.agentTools.enabled: true` on the bundle row registers them on the
  // Host registry; an agent preset can instead call `registerTaskTools()` to
  // give them to one specific agent. See docs/AGENT-TOOLS.md.
  if (config?.agentTools?.enabled === true) {
    ctx.inject(['tools'], (toolCtx) => {
      const dispose = toolCtx.effect(() => {
        let cancelled = false;
        let disposers = [];
        void servicesReady.then((services) => {
          if (cancelled || !services) return;
          try {
            disposers = registerTaskTools(toolCtx.tools, services);
            ctx.logger?.info?.(`[goal-graph] task tools registered (${disposers.length})`);
          } catch (error) {
            ctx.logger?.warn?.(`[goal-graph] tool registration failed: ${String(error?.message ?? error)}`);
          }
        });
        return () => {
          cancelled = true;
          for (const release of disposers.splice(0).reverse()) {
            try {
              release();
            } catch {
              /* registry already gone */
            }
          }
        };
      }, 'goal-graph: agent tools');
      return () => {
        dispose?.();
      };
    });
  }

  ctx.effect(() => {
    let disposed = false;
    /** @type {Array<import('@deepseek-ai/dsh-storage-domain').Domain<any>>} */
    const opened = [];
    const ready = (async () => {
      try {
        const homePath = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : undefined;
        const storageHome = typeof homePath === 'function' ? homePath() : (process.env.DSH_HOME || undefined);
        guardGoalGraphStorage(storageHome, ctx.logger);
      } catch (error) {
        ctx.logger?.warn?.(`[goal-graph] storage guard failed: ${String(error?.message ?? error)}`);
      }
      for (const spec of [...DOMAINS, daysDomain]) {
        const domain = await ctx.storageDomain.open(spec);
        if (disposed) {
          await domain.close();
          return undefined;
        }
        opened.push(domain);
      }
      const [core, run, focus, days] = opened;
      const service = new GoalGraphService({ core, run, focus });
      service.metaTable = () => days.table('meta');
      /**
       * Titles for a batch of sessions, folded with the reader's bounded work.
       * The signal carries the caller's deadline into the observation.
       * @param {string[]} sessionIds - DSH session ids.
       * @param {AbortSignal} [signal] - deadline/cancellation for the read.
       * @returns {Promise<Map<string, string>>} id → title (absent when none).
       */
      const titlesFor = (sessionIds, signal) => titlesOf(sessionIds, signal);
      // Late-bound closures: these services activate after this effect, so
      // capturing the current bindings would freeze the empty defaults.
      const executors = new ExecutorService(service, {
        listSessions: () => listSessions(),
        listLiveSessions: () => listLiveSessions(),
        listWorkspaces: () => listWorkspaces(),
        listArchivedSessionIds: () => listArchivedSessionIds(),
        titlesFor: (sessionIds, signal) => titlesFor(sessionIds, signal),
      });
      const localDay = () => {
        const now = new Date();
        const pad = (value) => String(value).padStart(2, '0');
        return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      };
      const today = new FocusService(service, { today: localDay });
      // The carry sweep runs once the domains are open (§3: 启动时扫描).
      await service.attachFocus(today);
      const receipts = new ReceiptService(service);
      const bar = new SessionBar(service, executors, receipts);
      const sidebarToday = new SidebarToday(executors, today);
      const delegate = new DelegateService(service, executors, () => sessionController);
      const park = new ParkService(service);
      const daysTable = days.table('days');
      ctx.logger?.info?.('[goal-graph] domains open: maingraph_core / maingraph_run / maingraph_focus / maingraph_days');
      const services = { service, executors, focus: today, receipts, bar, sidebarToday, delegate, park, days: daysTable };
      // Published for compositions (an agent preset) that want to bind the task
      // tools to one agent; nothing registers them by default.
      try {
        ctx.set('goalGraph', services);
      } catch {
        /* another instance or an older context: presets can hold the object directly */
      }
      releaseServices(services);
      // Startup sync: catch up DSH-native session archives without a timer.
      void executors.syncWorkspaceArchives().catch(() => {});
      return services;
    })();

    ctx.inject(['webServer'], (webCtx) => {
      const dispose = webCtx.effect(() => {
        const handler = ready.then((services) => (services
          ? createApiHandler(services.service, { executors: services.executors, extras: services })
          : undefined));
        const actual = async (req, res) => {
          const fn = await handler;
          if (!fn) {
            res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: 'not-ready', message: '存储域尚未就绪' }));
            return;
          }
          await fn(req, res);
        };
        const unregisters = mountPaths().map((path) => webCtx.webServer.register({
          kind: 'prefix',
          path,
          auth: 'required',
          handler: actual,
        }));
        return () => {
          for (const unregister of unregisters) unregister();
        };
      }, 'goal-graph: API routes');
      return () => {
        dispose?.();
      };
    });

    void ready.catch(() => {});
    return () => {
      disposed = true;
      void ready.catch(() => {});
      for (const domain of opened.splice(0).reverse()) void domain.close();
    };
  }, 'goal-graph: domains and API');
}

/**
 * API mount paths to register on the web server.
 *
 * DSH serves the Web UI under an optional base path; a request outside that
 * base is answered 404 by the routing fence, so the API also answers beneath the
 * common base prefixes DSH deployments use. The plugin's own paths are fixed, so
 * these prefixes cannot collide with another plugin.
 * @returns {string[]} absolute mount paths.
 */
function mountPaths() {
  return MOUNT_BASES.map((base) => `${base}${API_PATH}`);
}

/** Base prefixes the API answers under, root first. */
const MOUNT_BASES = ['', '/api'];
