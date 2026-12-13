// Seed the verification profile with real conversations: a throwaway
// headless profile (same DSH_HOME) runs N turns against a mock model, so each
// session log and its durable session/title are written by DSH itself.
import { writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const GG_HOME = process.env.GG_HOME || '/home/zzz/dsh_env-gg';
const WORKSPACE = process.env.GG_WORKSPACE || '/home/zzz/gg-workspace';
const PROFILE = process.env.GG_HEADLESS_PROFILE || 'gg-headless';
const PATCH = '/tmp/gg-seed-patch.yml';
const TOPICS = [
  '登录接口联调：先把 /auth/login 的返回结构定下来',
  '冒烟测试清单：登录、改密、退出三条主路径',
  '上线前检查：回滚脚本、灰度开关、埋点核对',
];

writeFileSync(PATCH, [
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config:',
  '    provider: smoke-mock',
  '    model: smoke-model',
  '- insert:',
  '    - id: llm-smoke-mock',
  `      name: "${new URL('../scripts/smoke-llm.mjs', import.meta.url).pathname}"`,
  '',
].join('\n'));

try {
  for (const topic of TOPICS) {
    const out = execFileSync('dsh', ['--profile', PROFILE, '--patch', PATCH, topic], {
      cwd: WORKSPACE,
      encoding: 'utf8',
      env: { ...process.env, DSH_HOME: GG_HOME, DEEPSEEK_API_KEY: 'smoke' },
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    console.log(`seeded: ${topic} → ${out.trim().slice(0, 40)}`);
  }
} finally {
  rmSync(PATCH, { force: true });
}
