// The task tools stay opt-in: nothing is registered unless a caller asks.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { registerTaskTools } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/host/tool-registrar.mjs');
const { GoalGraphService } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/host/service.mjs');
const { FocusService } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/host/focus.mjs');
const { ReceiptService } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/host/receipts.mjs');
const { ExecutorService } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/host/executors.mjs');
const { fakeDomains } = await import('/home/zzz/dsh_plugin/dsh-goal-graph/test/fake-domain.mjs');

/** A registry double that records registrations and releases them on dispose. */
function registryDouble() {
  const registered = new Map();
  return {
    registered,
    register(definition) {
      registered.set(definition.name, definition);
      return () => registered.delete(definition.name);
    },
  };
}

async function services() {
  const domains = fakeDomains();
  const service = new GoalGraphService({ ...domains, now: () => Date.now() });
  return {
    service,
    focus: new FocusService(service, { today: () => '2026-12-12' }),
    receipts: new ReceiptService(service),
    executors: new ExecutorService(service, {
      listSessions: async () => [],
      listWorkspaces: () => [],
      titlesFor: async () => new Map(),
    }),
  };
}

test('one call registers exactly the five task tools, and its disposers remove them', async () => {
  const registry = registryDouble();
  const disposers = registerTaskTools(registry, await services());
  assert.deepEqual([...registry.registered.keys()].sort(), [
    'focus_today_get',
    'task_context_get',
    'task_note',
    'task_report',
    'task_state_set',
  ]);
  assert.equal(disposers.length, 5);
  for (const release of disposers) release();
  assert.equal(registry.registered.size, 0);
});

test('a registry that refuses a name surfaces the failure instead of silently dropping tools', async () => {
  const registry = {
    register() {
      throw new Error('ToolCompositionError: duplicate task_report');
    },
  };
  assert.throws(() => registerTaskTools(registry, { service: {}, focus: {}, receipts: {}, executors: {} }), /duplicate task_report/);
});