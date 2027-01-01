/**
 * HTTP route layer: `/goal-graph/api/*` on the DSH web server.
 *
 * Every route is owner-only (`auth: 'required'`), because the graph reads the
 * user's own sessions. The handler only parses and dispatches; rules live in
 * the service.
 */
import { ApiError } from './util.mjs';
import { EVENT_KIND } from './events.mjs';

/** Kinds a request may append; the rest are written by their own flows. */
const EVENT_KINDS = new Set(EVENT_KIND.filter((kind) => kind !== 'created' && kind !== 'status' && kind !== 'close'));

/** Path suffix after the Web UI base path: `/goal-graph/api`. */
export const API_PATH = '/goal-graph/api';
/** Default mount path when the Web UI sits at the origin root. */
export const API_PREFIX = API_PATH;

/**
 * Find where one request path hits the API suffix.
 * @param {string} pathname - decoded request path, e.g. `/api/goal-graph/health`.
 * @returns {{base: string, rest: string}|undefined} base prefix and API-relative path.
 */
export function splitApiPath(pathname) {
  const at = pathname.indexOf(API_PATH);
  if (at < 0) return undefined;
  const after = pathname.charAt(at + API_PATH.length);
  if (after !== '' && after !== '/') return undefined;
  return { base: pathname.slice(0, at), rest: pathname.slice(at + API_PATH.length) || '/' };
}

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * Write one JSON response.
 * @param {import('node:http').ServerResponse} res - response.
 * @param {number} status - HTTP status.
 * @param {unknown} body - JSON body.
 */
function sendJson(res, status, body) {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(body));
}

/**
 * Read a JSON request body.
 * @param {import('node:http').IncomingMessage} req - request.
 * @returns {Promise<any>} the parsed body (empty body → `{}`).
 */
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new ApiError('invalid', '请求体过大');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError('invalid', '请求体不是合法 JSON');
  }
}

/**
 * Build the request handler bound to one service.
 * @param {import('./service.mjs').GoalGraphService} service - the API service.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>} handler.
 */
export function createApiHandler(service, { executors, extras } = {}) {
  return async function handle(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname.slice(API_PREFIX.length) || '/';
      const method = req.method ?? 'GET';
      const body = method === 'GET' ? {} : await readJson(req);
      const result = await dispatch(service, method, path, body, url, executors, extras);
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      if (error instanceof ApiError) {
        sendJson(res, error.status, { ok: false, error: error.code, message: error.message, ...(error.details ?? {}) });
        return;
      }
      sendJson(res, 500, { ok: false, error: 'internal', message: String(error?.message ?? error) });
    }
  };
}

/**
 * Route one request to the service.
 * @param {import('./service.mjs').GoalGraphService} service - API service.
 * @param {string} method - HTTP method.
 * @param {string} path - path after the API prefix.
 * @param {any} body - parsed body.
 * @param {URL} url - request URL, for query parameters.
 * @returns {Promise<object>} response fields.
 */
async function dispatch(service, method, path, body, url, executors, extras = {}) {
  const parts = path.split('/').filter(Boolean);
  const [head, id, action] = parts;

  if (head === 'health' && method === 'GET') return { data: service.health() };

  if (head === 'graphs') {
    if (parts.length === 1 && method === 'GET') return { data: service.listGraphs() };
    // Creating a graph must land in the page's cache synchronously: the record is in
    // before the response is built (a dynamic import would return before it exists).
    if (parts.length === 1 && method === 'POST') return { data: await service.createGraph(body) };
    if (parts.length === 2 && method === 'PATCH') return { data: await service.updateGraph(id, body) };
  }

  if (head === 'tasks') {
    if (parts.length === 1 && method === 'POST') return { data: await service.createTask(body) };
    if (parts.length === 2 && method === 'GET') return await taskDetail(service, id, executors);
    if (parts.length === 2 && method === 'PATCH') return { data: await service.updateTask(id, body) };
    if (parts.length === 2 && method === 'DELETE') return { data: await service.deleteTask(id) };
    if (parts.length === 3 && action === 'move' && method === 'POST') return { data: await service.moveTask(id, body) };
    if (parts.length === 3 && action === 'events' && method === 'POST') {
      service.requireTask(id);
      const kind = body.kind ?? 'log';
      if (kind === 'log') {
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) throw new ApiError('empty-log', '记一笔必须有文字');
        const event = await service.appendEvent(id, 'log', {
          actor: 'human',
          text,
          payload: { ...(body.logKind ? { logKind: body.logKind } : {}), ...(Number.isFinite(body.minutes) ? { minutes: body.minutes } : {}) },
        });
        return { data: event };
      }
      if (!EVENT_KINDS.has(kind)) throw new ApiError('invalid', `未知事件类型 ${kind}`);
      const event = await service.appendEvent(id, kind, { actor: body.actor ?? 'human', text: body.text ?? null, refId: body.refId ?? null });
      return { data: event };
    }
  }

  if (head === 'graphs' && id && parts.length === 3 && action === 'tasks' && method === 'GET') {
    return { data: service.listTasks(id) };
  }
  if (head === 'graphs' && id && parts.length === 3 && action === 'board' && method === 'GET') {
    const board = service.board(id);
    if (executors) {
      const rows = await executors.decorateExecutors(board.executors);
      const labelsById = new Map(rows.map((row) => [row.id, row.displayLabel ?? row.label]));
      board.executors = rows;
      board.events = Object.fromEntries(Object.entries(board.events).map(([taskId, events]) => (
        [taskId, executors.decorateEvents(events, labelsById)]
      )));
    }
    return { data: board };
  }

  if (head === 'workspaces' && parts.length === 1 && method === 'GET') {
    if (!executors) throw new ApiError('unavailable', '会话服务不可用');
    // 新建会话's target picker: the registry only. Reading the session list (and
    // folding every title) just to fill a dropdown is the issue #8 OOM path.
    return { data: { workspaces: executors.workspaceList() } };
  }

  if (head === 'sessions') {
    if (!executors) throw new ApiError('unavailable', '会话服务不可用');
    // Titles are a separate, bounded background read: the picker paints its
    // metadata rows first (issue #21) and fills titles in small capped batches.
    if (parts.length === 2 && action === undefined && id === 'titles' && method === 'GET') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').map((value) => value.trim()).filter(Boolean);
      return { data: await executors.titles(ids) };
    }
    if (parts.length === 1 && method === 'GET') {
      // `?workspaceId=` is a server-side narrowing; the page also filters, so a
      // stale id can never empty the list by accident.
      const data = await executors.workspaceSessions(url.searchParams.get('taskId') ?? undefined);
      const workspaceId = url.searchParams.get('workspaceId');
      if (workspaceId) data.sessions = data.sessions.filter((row) => row.workspaceId === workspaceId);
      return { data };
    }
  }

  if (head === 'executors') {
    if (!executors) throw new ApiError('unavailable', '会话服务不可用');
    if (parts.length === 1 && method === 'POST') {
      const taskId = typeof body.taskId === 'string' ? body.taskId : '';
      return { data: await executors.attach(taskId, body) };
    }
    if (parts.length === 2 && method === 'PATCH') return { data: await executors.update(id, body) };
    if (parts.length === 2 && method === 'DELETE') return { data: await executors.detach(id) };
  }

  // -- v0.2: today, sessions bar, delegation, receipts, park ---------------
  if (head === 'inbox') {
    if (parts.length === 1 && method === 'GET') return { data: service.inboxTasks() };
    if (parts.length === 1 && method === 'POST') {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) throw new ApiError('empty-text', '收集箱要有文字');
      return { data: await service.createTask({ graphId: null, title }) };
    }
    if (parts.length === 3 && action === 'settle' && method === 'POST') return { data: await service.settleTask(id, body) };
  }

  // -- execution model (docs/EXECUTION-MODEL.md §12): today / legacy next ------
  // Both lists are projections (§2.4): GET /today sweeps unfinished earlier days
  // into today first (once per calendar day), then assembles today's order.
  // `next` / `blocked` stay in the response and GET /next stays readable for
  // existing stored `next` rows; the UI ignores them, and no write route for
  // `next` remains.
  if (head === 'today') {
    const focus = required(extras.focus, '今日服务');
    if (parts.length === 1 && method === 'GET') {
      const date = url.searchParams.get('date') ?? undefined;
      if (date === undefined) await focus.scan();
      return {
        data: date === undefined ? await focus.list() : focus.dayList(focus.readDay(date)),
        ...(date === undefined ? { next: await focus.next(), blocked: focus.blockedToday() } : {}),
      };
    }
    if (parts.length === 1 && method === 'POST') return { data: await focus.add(body) };
    if (parts.length === 3 && action === 'intent' && method === 'POST') return { data: await focus.setIntent(id, body) };
    if (parts.length === 3 && action === 'pushed' && method === 'POST') return { data: await focus.setPushed(id, body) };
    if (parts.length === 3 && action === 'move' && method === 'POST') return { data: await focus.move(id, body) };
    if (parts.length === 2 && method === 'DELETE') {
      // `?date=` names the day; the body (`{date}`) is the other spelling.
      const date = url.searchParams.get('date') ?? body?.date;
      return { data: await focus.remove(id, { date }) };
    }
  }

  if (head === 'next') {
    const focus = required(extras.focus, '下一步服务');
    // Read-only compatibility: legacy next rows stay readable, never mutated.
    if (parts.length === 1 && method === 'GET') return { data: await focus.next() };
  }

  if (head === 'sessionbar' && parts.length === 1 && method === 'GET') {
    return { data: await required(extras.bar, '会话栏').list({ graphId: url.searchParams.get('graphId') ?? undefined }) };
  }

  if (head === 'sidebar-goals' && parts.length === 1 && method === 'GET') {
    return { data: await required(extras.sidebarGoals, '今日目标').snapshot() };
  }

  if (head === 'delegate') {
    const delegate = required(extras.delegate, '委托服务');
    // Send into an existing session: the reused-pack flow and the 回答 (peek) reply.
    if (parts.length === 2 && id === 'send' && method === 'POST') return { data: await delegate.send(body) };
    if (parts.length === 2 && method === 'GET') {
      // The editable pack: today's sentence for this task leads 「你这一轮要做的」.
      const intent = typeof url.searchParams.get('intent') === 'string' ? url.searchParams.get('intent') : '';
      return { data: delegate.pack(id, { intent }) };
    }
    if (parts.length === 2 && method === 'POST') return { data: await delegate.run(id, body) };
  }

  if (head === 'receipts' && parts.length === 1 && method === 'POST') {
    return { data: await required(extras.receipts, '回执服务').record(needTask(body), body) };
  }

  if (parts.length === 3 && (head === 'tasks') && action === 'judge' && method === 'POST') {
    return { data: await required(extras.receipts, '回执服务').judge(id, body) };
  }

  if (parts.length === 3 && head === 'tasks' && (action === 'park' || action === 'unpark') && method === 'POST') {
    const park = required(extras.park, '暂停服务');
    return { data: action === 'park' ? await park.park(id, body) : await park.unpark(id) };
  }

  if (head === 'links') {
    if (parts.length === 1 && method === 'GET') return { data: service.listLinks(String(url.searchParams.get('graphId') ?? '')) };
    if (parts.length === 1 && method === 'POST') return { data: await service.addLink(body) };
    if (parts.length === 2 && method === 'DELETE') return { data: await service.deleteLink(id) };
  }

  throw new ApiError(`unknown route ${method} ${path}`, `未知接口 ${method} ${path}`);
}

/**
 * One task with its timeline and derived facts.
 * @param {import('./service.mjs').GoalGraphService} service - API service.
 * @param {string} id - task id.
 * @param {import('./executors.mjs').ExecutorService} [executors] - mounts, for current executor names.
 * @returns {Promise<object>} detail payload.
 */
async function taskDetail(service, id, executors) {
  const task = service.requireTask(id);
  let events = service.eventsOf(id, 100);
  if (executors) {
    const rows = await executors.decorateExecutors(executors.ofTask(task.id));
    const labelsById = new Map(rows.map((row) => [row.id, row.displayLabel ?? row.label]));
    events = executors.decorateEvents(events, labelsById);
  }
  return {
    data: {
      task,
      ancestors: service.ancestorsOf(id),
      blocked: service.isBlocked(task),
      events,
      upstream: service.upstreamOf(task.id).map((tid) => service.tasks.get(tid)).filter(Boolean),
    },
  };
}

/**
 * A capability the composition did not provide.
 * @param {any} value - service or undefined.
 * @param {string} label - what the user asked for.
 * @returns {any} the service.
 */
function required(value, label) {
  if (!value) throw new ApiError('unavailable', `${label}不可用`);
  return value;
}

/**
 * Read `taskId` from a body.
 * @param {any} body - parsed body.
 * @returns {string} the task id.
 */
function needTask(body) {
  if (typeof body?.taskId !== 'string' || body.taskId === '') throw new ApiError('invalid', '缺少 taskId');
  return body.taskId;
}
