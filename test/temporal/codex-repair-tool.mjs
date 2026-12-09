import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

const [workspace, base, grant] = process.argv.slice(2);
assert.equal(realpathSync.native(process.cwd()), workspace);
assert.match(base, /^[a-f0-9]{40}$/);
assert.ok(isAbsolute(grant));

const run = promisify(execFile);
const readme = join(workspace, 'README.md');
const execute = async (...args) => (await run('git', args, { cwd: workspace, windowsHide: true, timeout: 10_000 })).stdout;
function readDraft() {
  assert.ok(lstatSync(readme).isFile());
  assert.equal(realpathSync.native(readme), readme);
  return readFileSync(readme, 'utf8');
}
async function verifyDraft() {
  assert.ok(lstatSync(grant).isFile());
  const bytes = readFileSync(grant, 'utf8');
  const { candidate, original, branch } = JSON.parse(bytes);
  assert.match(candidate, /^[a-f0-9]{40}$/);
  assert.match(branch, /^refs\/heads\/factory\//);
  assert.equal((await execute('symbolic-ref', 'HEAD')).trim(), branch);
  assert.equal((await execute('rev-parse', 'HEAD')).trim(), candidate);
  assert.equal((await execute('rev-parse', 'HEAD^')).trim(), base);
  assert.equal(await execute('status', '--porcelain'), '');
  assert.equal(readDraft(), original);
  return { original, bytes };
}

const handle = serveStdio(() => {
  const server = new McpServer({ name: 'herdr-fixture-repair', version: '0.1.0' });
  server.registerTool('read_draft', {
    description: 'Read the exact failed README in the disposable assignment.',
    inputSchema: fromJsonSchema({ type: 'object', properties: {}, additionalProperties: false }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => ({ content: [{ type: 'text', text: (await verifyDraft()).original }] }));
  server.registerTool('write_readme', {
    description: 'Commit the complete corrected README to the disposable assignment branch. Returns the exact new commit.',
    inputSchema: fromJsonSchema({ type: 'object', properties: { text: { type: 'string', maxLength: 4096 } },
      required: ['text'], additionalProperties: false }),
    annotations: { destructiveHint: true, openWorldHint: false },
  }, async ({ text }) => {
    assert.equal(typeof text, 'string');
    assert.ok(text.length <= 4096 && text.endsWith('\n') && !text.includes('\0'));
    assert.ok(!existsSync(grant + '.used'), 'The fixture author already attempted this repair');
    const { original, bytes } = await verifyDraft();
    assert.notEqual(text, original);
    assert.equal(readFileSync(grant, 'utf8'), bytes, 'The active repair grant changed');
    writeFileSync(grant + '.used', 'repair attempted', { flag: 'wx' });
    writeFileSync(readme, text);
    await execute('add', '--', 'README.md');
    await execute('-c', 'commit.gpgsign=false', 'commit', '-m', 'Repair the fixture documentation', '--', 'README.md');
    const candidate = (await execute('rev-parse', 'HEAD')).trim();
    return { content: [{ type: 'text', text: candidate }] };
  });
  return server;
});
process.stdin.once('end', () => { void handle.close(); });
