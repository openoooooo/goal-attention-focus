/**
 * Registration of the task tools with a Host tool registry.
 *
 * The tools stay available to compositions that opt in; they are **not**
 * registered for ordinary conversations. `registerTaskTools` is the single
 * entry point: the Host half calls it only when the bundle row sets
 * `config.agentTools.enabled`, and an agent preset can use the same call to
 * hand the tools to one specific agent.
 *
 * The definitions themselves live in `tools.mjs` and never change per caller.
 */
import { buildAgentTools } from './tools.mjs';

/**
 * Services one registration needs; the Host entry also publishes this object
 * as `ctx.set('goalGraph', services)` so an agent preset can bind the tools to
 * one agent with `registerTaskTools(toolCtx.tools, services)`.
 */

/**
 * Register every task tool on one tool registry.
 * @param {{register: (definition: object) => () => void}} registry - `ctx.tools`.
 * @param {object} services - `{ service, focus, executors, receipts }`.
 * @returns {Array<() => void>} one disposer per registered tool.
 */
export function registerTaskTools(registry, services) {
  return buildAgentTools({
    graph: services.service,
    focus: services.focus,
    executors: services.executors,
    receipts: services.receipts,
  }).map((definition) => registry.register(definition));
}