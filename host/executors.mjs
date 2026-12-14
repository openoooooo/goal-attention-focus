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

/** Session states a mount can carry, mirroring the record vocabulary. */
const STATES = new Set(['running', 'waiting', 'failed', 'idle']);

export class ExecutorService {

  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service (tables, events).
   * @param {object} options - injected Host capabilities, all read at call time.
   * @param {() => Promise<any[]>} options.listSessions - session summaries from the Host.
   * @param {() => any[]} options.listWorkspaces - workspaces from the registry.
   * @param {(ids: string[]) => Promise<Map<string, string>>} options.titlesFor - session id → title.
   * @param {(() => Promise<any[]|null>)} [options.listLiveSessions] - the same list,
   *   read without swallowing a failure (`null`/throw = no live truth this time).
   *   Defaults to `listSessions`, which keeps every writer in one place.
   */
  constructor(service, { listSessions, listWorkspaces, titlesFor, listLiveSessions }) {
    this.service = service;
    this.listSessions = listSessions;
    this.listWorkspaces = listWorkspaces;
    this.titlesFor = titlesFor ?? (async () => new Map());
    this.listLiveSessions = listLiveSessions ?? listSessions;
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
    const record = {
      id: newId(),
      taskId,
      kind,
      sessionId,
      personId: null,
      label: human ? label : (label || labelFromTitle(summary?.title) || sessionId || '未命名'),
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
    void task;
    return record;
  }

  /**
   * Change one mount's label, intent, note, or state.
   * @param {string} executorId - executor row id.
   * @param {{label?: string, intent?: string, note?: string, state?: string}} input - fields.
   * @returns {Promise<object>} the updated row.
   */
  async update(executorId, input) {
    const current = this.executors.get(executorId);
    if (!current) throw new ApiError('not-found', '执行者不存在');
    const next = { ...current, updatedAt: this.service.now() };
    if (input?.label !== undefined) next.label = String(input.label);
    if (input?.intent !== undefined) next.intent = String(input.intent);
    if (input?.note !== undefined) next.note = String(input.note);
    if (input?.state !== undefined) {
      if (!STATES.has(input.state)) throw new ApiError('invalid', '未知执行者状态');
      next.state = input.state;
    }
    await this.executors.put(executorId, next);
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
   * One session's title and activity. The Host session list carries no title,
   * so the title comes from the log-backed title read.
   * @param {string} sessionId - session.
   * @returns {Promise<{exists: boolean, title?: string, updatedAt?: number}>} the summary.
   */
  async summarize(sessionId) {
    try {
      const sessions = await this.listSessions();
      const found = sessions.find((session) => session.sessionId === sessionId);
      const title = (await this.titlesFor([sessionId])).get(sessionId) ?? '';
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
   * Subagent sessions (DSH `origin: 'subagent'`, or any row carrying a parent)
   * are **left out**: they are the anonymous "未命名会话" noise — a subagent is a
   * tool call of a session, not an executor. A mounted subagent is not offered
   * either; detaching is the only thing to do with it.
   *
   * Rows carry `displayTitle` (DSH's own human label: durable title, else the
   * workspace basename, else the id) so nothing shows up as a bare uuid, and the
   * result is ordered newest activity first.
   * @param {string} [taskId] - task whose attachments are marked.
   * @returns {Promise<Array<object>>} picker rows, plus the workspace list.
   */
  async workspaceSessions(taskId) {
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
    const titles = await this.titlesFor(sessions.map((session) => session.sessionId));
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
        const title = titles.get(session.sessionId) ?? session.title ?? '';
        const cwd = session.cwd ?? '';
        const workspace = workspaceOf(cwd);
        return {
          sessionId: session.sessionId,
          // DSH's own label (never a bare uuid), then our folded title.
          title: title || session.displayTitle || '',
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
    return { sessions: rows, workspaces: workspaceList };
  }
}
