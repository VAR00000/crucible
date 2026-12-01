import { execFile } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { promisify } from 'node:util';
import { isAbsolute, join } from 'node:path';
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

const workspace = process.argv[2];
if (!workspace || !isAbsolute(workspace) || realpathSync.native(process.cwd()) !== workspace) {
  throw Error('Fixture source tool must run in its exact disposable worktree');
}
const [selected, base] = process.argv.slice(3);
const revision = () => {
  const candidate = isAbsolute(selected ?? '') ? JSON.parse(readFileSync(selected, 'utf8')).candidate : selected;
  if (!/^[a-f0-9]{40}$/.test(candidate)) throw Error('Fixture source tool needs a fixed Git candidate');
  return candidate;
};
if (selected && !/^[a-f0-9]{40}$/.test(base)) throw Error('Fixture source tool needs a fixed Git base');
const git = promisify(execFile);
const source = join(workspace, 'README.md');
const handle = serveStdio(() => {
  const server = new McpServer({ name: 'herdr-fixture-source', version: '0.1.0' });
  server.registerTool('read_readme', {
    description: selected ? 'Read README.md at the fixed disposable review candidate.' : 'Read the exact contents of the disposable fixture README.',
    inputSchema: fromJsonSchema({ type: 'object', properties: {}, additionalProperties: false }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async () => {
    if (selected) {
      const { stdout } = await git('git', ['show', `${revision()}:README.md`], { cwd: workspace, windowsHide: true, timeout: 10_000 });
      return { content: [{ type: 'text', text: stdout }] };
    }
    if (!lstatSync(source).isFile() || realpathSync.native(source) !== source) throw Error('Fixture README identity changed');
    return { content: [{ type: 'text', text: readFileSync(source, 'utf8') }] };
  });
  if (selected) {
    server.registerTool('read_diff', {
      description: 'Read the disposable README diff between the fixed base and candidate.',
      inputSchema: fromJsonSchema({ type: 'object', properties: {}, additionalProperties: false }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }, async () => {
      const { stdout } = await git('git', ['diff', '--no-ext-diff', '--no-textconv', '--no-color', base, revision(), '--', 'README.md'],
        { cwd: workspace, windowsHide: true, timeout: 10_000 });
      return { content: [{ type: 'text', text: stdout }] };
    });
  }
  return server;
});
process.stdin.once('end', () => { void handle.close(); });
