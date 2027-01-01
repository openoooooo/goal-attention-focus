/**
 * Delegation: task → new session, with the context pack as the first message.
 *
 * Only two session operations are ever used: `create()` makes the empty shell
 * and `prompt()` puts the pack in. Nothing polls the session, nothing renames
 * it, nothing reads its content back — the receipt comes from the session via
 * the `task_report` tool or from the human, never from us scraping the log.
 */
import { ApiError } from './util.mjs';

/** The context pack template (HANDOFF §3.7), rendered from live records. */
const SECTIONS = [
  ['目标', (task) => task.body || '（未填目标。按标题理解。）'],
  ['验收', (task) => task.acceptance || '（未填验收。）'],
  ['交付形态', () => '在这个会话里做完，然后用 task_report 写回执：结论 / 证据 / 待决策 / 下一步。'],
  ['边界（不要做）', (task) => '只做上面这一件；不要改别的任务的状态、依赖、今日顺序；不要自己关任务。'],
];

/**
 * Render the context pack for one task.
 * @param {object} ctx - { task, path: string[], upstream: Array<{title, conclusion}>, graphName, intent }
 *   `intent` is the task's sentence in today's list ("推到：____"); it is what the
 *   session is asked to do this round, so it leads the 你这一轮要做的 section.
 * @returns {string} markdown.
 */
export function contextPack({ task, path, upstream, graphName, intent }) {
  const lines = [
    `# 任务：${task.title}`,
    `路径：${[graphName, ...path].filter(Boolean).join(' / ')}`,
    '',
  ];
  for (const [heading, body] of SECTIONS) {
    lines.push(`## ${heading}`, body(task), '');
  }
  lines.push('## 上游已完成的事',
    upstream.length === 0 ? '（没有上游。）' : upstream.map((item) => `- ${item.title}${item.conclusion ? `：${item.conclusion}` : ''}`).join('\n'),
    '');
  lines.push('## 你这一轮要做的',
    intent ? `${intent}\n\n（今天给它定的那一步。卡住就在回执里写清待决策。）`
      : '把这件事推到可验收的状态；卡住就在回执里写清待决策。', '');
  lines.push('## 回执（结论 / 证据 / 待决策 / 下一步）',
    '做完后调用 `task_report`，或者在最后一段按这四段写清楚。');
  return lines.join('\n');
}

export class DelegateService {
  /**
   * @param {import('./service.mjs').GoalGraphService} service - the graph service.
   * @param {import('./executors.mjs').ExecutorService} executors - mounts.
   * @param {() => any} controller - the Host session controller (late-bound).
   */
  constructor(service, executors, controller) {
    this.service = service;
    this.executors = executors;
    this.controller = controller;
  }

  /**
   * Build the pack text for one task without creating anything.
   * @param {string} taskId - task.
   * @returns {object} { pack, path, upstream, task }
   */
  pack(taskId, { intent = '' } = {}) {
    const task = this.service.requireTask(taskId);
    const graph = this.service.graphs.get(task.graphId);
    const ancestors = this.service.ancestorsOf(taskId).map((item) => item.title);
    const upstream = this.service.upstreamOf(taskId)
      .map((id) => this.service.tasks.get(id))
      .filter((item) => item && item.status === 'done')
      .map((item) => ({ title: item.title, conclusion: item.conclusion }));
    return {
      task: this.service.publicTask(task),
      path: ancestors,
      upstream,
      intent,
      pack: contextPack({ task, path: ancestors, upstream, graphName: graph?.name ?? '', intent }),
    };
  }

  /**
   * Create a session, send the pack, mount it on the task.
   * @param {string} taskId - task.
   * @param {{pack?: string, label?: string, intent?: string, workspaceId?: string, cwd?: string,
   *   agentPreset?: string, sessionId?: string}} input - edited pack and placement.
   * @returns {Promise<{executor: object, sessionId: string}>} the mount.
   */
  async run(taskId, input = {}) {
    const task = this.service.requireTask(taskId);
    const controller = this.controller();
    if (!controller || typeof controller.create !== 'function' || typeof controller.prompt !== 'function') {
      throw new Error('这个 profile 里没有会话服务，不能新建会话');
    }
    const pack = (typeof input.pack === 'string' && input.pack.trim())
      ? input.pack
      : this.pack(taskId).pack;
    const created = await controller.create({
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.agentPreset ? { agentPreset: input.agentPreset } : {}),
    });
    const signal = new AbortController().signal;
    await controller.prompt({
      requestId: `goalgraph-${this.service.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sessionId: created.sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: pack }],
    }, signal);
    const executor = await this.executors.attach(taskId, {
      sessionId: created.sessionId,
      label: input.label ?? `交给：${task.title}`.slice(0, 40),
      intent: input.intent ?? '',
      // No `state: 'running'` here: the bar derives the primary state from the
      // subscribed DSH client session catalog + status table on every render
      // (issue #43 / #48), so this mount shows 进行中 only while the session
      // really is, and falls back to 空闲 once it stops. Persisting running
      // would outlive the turn and leave a stale declaration.
    });
    await this.service.appendEvent(taskId, 'delegate', {
      actor: 'human',
      refId: executor.id,
      text: pack.split('\n')[0].replace(/^#\s*/, ''),
    });
    return { executor, sessionId: created.sessionId };
  }

  /**
   * Send one message into an EXISTING session: the context pack of a reused
   * session (HANDOFF §3.7 "复用已有"), or a reply from 回答 (peek).
   *
   * Nothing here creates, renames or copies a session — the two allowed session
   * operations are `create`/`prompt` (delegation) and `prompt` (this).
   * @param {{sessionId: string, pack?: string, mode?: 'queue'|'steer', taskId?: string}} input - target and text.
   * @returns {Promise<{ok: true, sessionId: string, mode: string}>} delivered.
   */
  async send(input = {}) {
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
    if (!sessionId) throw new ApiError('invalid', '缺少 sessionId');
    const text = typeof input.pack === 'string' && input.pack.trim()
      ? input.pack
      : typeof input.text === 'string' ? input.text.trim() : '';
    if (!text) throw new ApiError('invalid', '要发的内容不能为空');
    const controller = this.controller();
    if (!controller || typeof controller.prompt !== 'function') {
      throw new ApiError('unavailable', '这个 profile 里没有会话服务，发不出去');
    }
    const mode = input.mode === 'steer' ? 'steer' : 'queue';
    await controller.prompt({
      requestId: `goalgraph-${this.service.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sessionId,
      mode,
      content: [{ type: 'text', text }],
    }, new AbortController().signal);
    if (typeof input.taskId === 'string' && input.taskId) {
      await this.service.appendEvent(input.taskId, 'answer', {
        actor: 'human',
        text: text.length > 120 ? `${text.slice(0, 120)}…` : text,
      });
    }
    return { ok: true, sessionId, mode };
  }
}
