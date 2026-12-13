/**
 * Fake model adapter for verification runs.
 *
 * Answers every request with a fixed assistant message, so a real DSH session
 * can run end to end (a title, a turn, a finished state) without any provider
 * key or network call. It exists only for testing this plugin against live
 * sessions; it is loaded through a `--patch` overlay, never installed.
 */
/** Resolve `@deepseek-ai/dsh-llm` from the running harness installation. */
async function loadLlm() {
  const { createRequire } = await import('node:module');
  const { existsSync, readFileSync, realpathSync } = await import('node:fs');
  const { dirname, join, resolve } = await import('node:path');
  const anchors = [];
  const entry = process.argv[1];
  if (typeof entry === 'string' && entry.length > 0) {
    let cursor = dirname(realpathSync(entry));
    for (let hop = 0; hop < 6; hop++) {
      const manifest = join(cursor, 'package.json');
      if (existsSync(manifest)) {
        try {
          if (JSON.parse(readFileSync(manifest, 'utf8')).name === '@deepseek-ai/dsh') anchors.push(dirname(manifest));
        } catch {
          /* not a manifest */
        }
      }
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  for (const anchor of anchors) {
    try {
      const mod = await import(join(anchor, 'node_modules', '@deepseek-ai', 'dsh-llm', 'lib', 'index.js'));
      if (mod.LlmAdapter) return mod;
    } catch {
      /* next anchor */
    }
  }
  throw new Error('smoke-llm: cannot resolve @deepseek-ai/dsh-llm');
}

const { LlmAdapter } = await loadLlm();

export const name = 'llm-smoke-mock';

export const inject = ['llm'];

/** One model, answering with the text this file is configured to say. */
class SmokeAdapter extends LlmAdapter {
  providerInfo(provider) {
    return { id: provider, name: 'Smoke mock' };
  }

  async listModels(provider) {
    return [{ provider, id: 'smoke-model', name: 'Smoke model' }];
  }

  async resolveModel(provider, model) {
    return { provider, id: model, name: 'Smoke model', context: { contextWindow: 128000 } };
  }

  async *stream() {
    const text = '冒烟完成：这是一条用于验证的固定回复。';
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    // Verification runs that must see a session while it is running set this:
    // the turn stays open (and the session stays `running`) for that long.
    const delay = Number(process.env.GG_SMOKE_DELAY_MS ?? 0);
    if (Number.isFinite(delay) && delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export function apply(ctx) {
  ctx.effect(() => ctx.llm.registerAdapter(['smoke-mock'], new SmokeAdapter()), 'smoke llm adapter');
}