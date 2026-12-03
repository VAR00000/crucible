import './require-harness.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GitDelivery } from '../src/git.ts';
import { client } from './mcp-client.ts';

test('the Codex repair tool commits only the model-supplied README on the granted draft', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'hf-repair-tool-')));
  const repo = join(root, 'repo'), hooks = join(root, 'empty-git-hooks'), git = new GitDelivery();
  mkdirSync(repo);
  mkdirSync(hooks);
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Repair fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  await git.command(repo, 'config', 'core.autocrlf', 'false');
  await git.command(repo, 'config', 'core.hooksPath', hooks);
  writeFileSync(join(repo, 'README.md'), 'Baseline\n');
  await git.command(repo, 'add', 'README.md');
  await git.command(repo, 'commit', '-m', 'base');
  const project = { repo, target: 'main' }, base = await git.target(project);
  const workspace = await git.create(project, 'repair-tool', join(root, 'work'));
  const original = 'Incomplete draft\n', rewritten = 'Baseline\n\nA model-supplied corrected example.\n';
  writeFileSync(join(workspace.path, 'README.md'), original);
  await git.command(workspace.path, 'commit', '-am', 'failed draft');
  const failed = await git.candidate(workspace.path), grant = join(root, 'grant.json');
  const tool = fileURLToPath(new URL('../experiments/temporal/test/codex-repair-tool.mjs', import.meta.url));
  const child = spawn(process.execPath, [tool, workspace.path, base, grant], { cwd: workspace.path, windowsHide: true, stdio: 'pipe' });
  const protocol = client(child);
  const stop = once(child, 'exit');
  const call = (name: string, args: Record<string, unknown> = {}) => protocol.request('tools/call', { name, arguments: args });
  try {
    await protocol.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'repair-tool-test', version: '1' } });
    protocol.notify('notifications/initialized');
    assert.equal((await call('write_readme', { text: rewritten })).isError, true);
    assert.equal(await git.candidate(workspace.path), failed);
    writeFileSync(grant, JSON.stringify({ candidate: failed, original, branch: 'refs/heads/main' }));
    assert.equal((await call('write_readme', { text: rewritten })).isError, true);
    assert.equal(await git.candidate(workspace.path), failed);
    writeFileSync(grant, JSON.stringify({ candidate: failed, original, branch: 'refs/heads/' + workspace.branch }));
    assert.equal((await call('read_draft')).content[0].text, original);
    const result = await call('write_readme', { text: rewritten });
    assert.ok(!result.isError, JSON.stringify(result));
    const repaired = await git.candidate(workspace.path);
    assert.equal(result.content[0].text, repaired);
    assert.equal(await git.command(workspace.path, 'rev-parse', 'HEAD^'), failed);
    assert.equal(await git.command(workspace.path, 'diff', '--name-only', failed, repaired), 'README.md');
    assert.equal(await git.command(workspace.path, 'show', 'HEAD:README.md'), rewritten.trimEnd());
    assert.equal((await call('write_readme', { text: 'Another write\n' })).isError, true);
    assert.equal(await git.candidate(workspace.path), repaired);
    assert.equal(await git.target(project), base);
  } finally {
    const timer = setTimeout(() => child.kill(), 3000);
    child.stdin.end();
    try { assert.equal((await stop)[0], 0); }
    finally { clearTimeout(timer); }
  }
});
