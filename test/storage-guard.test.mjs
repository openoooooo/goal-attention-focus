// Startup storage guard (issue #31): backups and missing-store warning.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guardGoalGraphStorage } from '../host/storage-guard.mjs';

test('storage guard backs up maingraph files once and warns when they are all gone', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-guard-'));
  try {
    const root = path.join(home, 'storages');
    assert.equal(guardGoalGraphStorage(home), 'missing');
    fs.mkdirSync(root, { recursive: true });
    assert.equal(guardGoalGraphStorage(home), 'empty');
    fs.writeFileSync(path.join(root, 'workspace.json'), '{"keep":true}');
    const warnings = [];
    const logger = { info: () => {}, warn: (line) => warnings.push(line) };
    assert.equal(guardGoalGraphStorage(home, logger), 'missing-owned');
    assert.match(warnings.at(-1), /no maingraph_\*\.json.*workspace\.json/);
    const core = '{"unit":{"name":"maingraph_core","version":1},"tables":{}}';
    fs.writeFileSync(path.join(root, 'maingraph_core.json'), core);
    assert.equal(guardGoalGraphStorage(home, logger), 'present');
    assert.equal(fs.readFileSync(path.join(root, 'maingraph_core.json'), 'utf8'), core);
    assert.equal(fs.readFileSync(path.join(root, 'maingraph_core.json.bak'), 'utf8'), core);
    fs.writeFileSync(path.join(root, 'maingraph_core.json'), '{"changed":true}');
    guardGoalGraphStorage(home, logger);
    assert.equal(fs.readFileSync(path.join(root, 'maingraph_core.json.bak'), 'utf8'), core, 'first backup kept');
    fs.rmSync(path.join(root, 'maingraph_core.json'));
    warnings.length = 0;
    assert.equal(guardGoalGraphStorage(home, logger), 'missing-owned');
    assert.match(warnings.at(-1), /other DSH storage exists/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
