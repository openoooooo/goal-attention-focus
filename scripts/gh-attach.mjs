#!/usr/bin/env node
/**
 * Upload evidence images to GitHub's user-attachments store and print markdown.
 *
 * GitHub has no documented API for attaching images to an issue or a pull
 * request. This uses the token-only endpoint GitHub's own web uploader uses
 * (`POST uploads.github.com/user-attachments/assets`); it needs a token with
 * push access to the repository and accepts images / video only. The returned
 * URL becomes reachable once it is referenced in an issue or PR body/comment.
 *
 * The endpoint is undocumented and may change. It is for review evidence, not
 * product assets: keep screenshots out of the repository and delete the local
 * copies when the task is done.
 *
 * Usage:
 *   node scripts/gh-attach.mjs shot.png [more.png ...] [--repo owner/name] [--json]
 *
 * Without --json each image prints one markdown line; with --json the output is
 * `[{ "file": "...", "name": "...", "url": "..." }]`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';

/** MIME types the single-request upload accepts. */
const CONTENT_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

/** Run one command and return trimmed stdout, or throw with its stderr. */
function run(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(`${command} ${args.join(' ')} failed: ${detail}`);
  }
}

/** The repository to upload into: `--repo`, else the current checkout's remote. */
function repository(explicit) {
  if (explicit) return explicit;
  return run('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
}

/** Numeric repository id, required by the upload endpoint. */
function repositoryId(repo) {
  return run('gh', ['api', `repos/${repo}`, '--jq', '.id']);
}

/** MIME type for one file, or a clear error for an unsupported one. */
function contentType(file) {
  const type = CONTENT_TYPES[extname(file).toLowerCase()];
  if (!type) throw new Error(`${file}: only images/video are accepted by this endpoint (${Object.keys(CONTENT_TYPES).join(', ')})`);
  const size = statSync(file).size;
  if (!size) throw new Error(`${file}: empty file`);
  return type;
}

/** Upload one file and return its user-attachments URL. */
async function upload(file, { token, repoId }) {
  const type = contentType(file);
  const query = new URLSearchParams({
    name: basename(file),
    content_type: type,
    repository_id: repoId,
  });
  const response = await fetch(`https://uploads.github.com/user-attachments/assets?${query}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      'content-type': type,
    },
    body: readFileSync(file),
  });
  const text = await response.text();
  if (response.status !== 201) {
    throw new Error(`${file}: HTTP ${response.status} ${text.slice(0, 300)}`);
  }
  const body = JSON.parse(text);
  if (!body?.url) throw new Error(`${file}: upload response carried no url`);
  return body.url;
}

const argv = process.argv.slice(2);
const json = argv.includes('--json');
let repoFlag;
const files = [];
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--json') continue;
  if (arg === '--repo') { repoFlag = argv[index + 1]; index += 1; continue; }
  if (arg.startsWith('--repo=')) { repoFlag = arg.slice('--repo='.length); continue; }
  if (arg.startsWith('-')) throw new Error(`unknown flag ${arg}`);
  files.push(arg);
}
if (!files.length) {
  console.error('usage: node scripts/gh-attach.mjs <image...> [--repo owner/name] [--json]');
  process.exit(2);
}

try {
  const repo = repository(repoFlag);
  const repoId = repositoryId(repo);
  const token = run('gh', ['auth', 'token']);
  const rows = [];
  for (const file of files) {
    // Sequential on purpose: a failure names the exact file, and a handful of
    // evidence screenshots do not justify parallel uploads.
    rows.push({ file, name: basename(file), url: await upload(file, { token, repoId }) });
  }
  if (json) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
  } else {
    for (const row of rows) console.log(`![${row.name}](${row.url})`);
  }
} catch (error) {
  console.error(`gh-attach: ${error.message}`);
  process.exit(1);
}
