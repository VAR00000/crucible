import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';

// Embed the same scoped reader, Git command validator and path decision used by the local guard.
// Paths below src/; the guard keeps the same layout so their relative imports resolve.
const modules = [
  'agents/remote-writer-guard', 'guard/mvp-read-scope', 'guard/mvp-read-shell', 'platform/path-identity',
  'platform/project-git-environment', 'platform/windows-long-paths', 'platform/helper-executable',
  'contracts/engineering-skills', 'platform/remove-owned-directory', 'platform/windows-job',
  'checks/check-environment', 'platform/temporal-fixture-path', 'guard/workspace-tools', 'checks/affected-checks',
  'platform/linux-job', 'platform/linux-process-identity', 'platform/program-file', 'platform/installation-profile',
];
const decisionModules = ['decision', 'contracts', 'delegation-state', 'control-protocol'];

export function remoteWriterGuardScript(branch: string, allowedPaths: string[] | null, checks: string[], protectedPaths: string[]): string {
  const source = import.meta.url.endsWith('.ts');
  const extension = source ? '.ts' : '.js';
  const installation = new URL(source ? '../../' : '../../../', import.meta.url);
  const read = (url: URL) => readFileSync(url, 'utf8').replaceAll('\r\n', '\n');
  const sources = Object.fromEntries([
    ...modules.map(name => {
      const file = name + extension;
      const code = read(new URL('../' + file, import.meta.url));
      return [file, source ? stripTypeScriptTypes(code) : code];
    }),
    ...decisionModules.map(name => {
      const file = name + '.cjs';
      return ['policy/' + file, read(new URL('skills/third-party/stop-that-shit/src/' + file, installation))];
    }),
  ]);

  return `import {fileURLToPath} from 'node:url';
const files = ${JSON.stringify(sources)};
const modules = new URL('./crucible-guard/', import.meta.url);
const embedded = url => url.startsWith(modules.href) ? url.slice(modules.href.length) : '';
try {
  const {registerHooks} = await import('node:module');
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('.') && (context.parentURL === import.meta.url || embedded(context.parentURL ?? ''))) {
        const url = new URL(specifier, context.parentURL === import.meta.url ? modules : context.parentURL).href;
        if (!Object.hasOwn(files, embedded(url))) throw Error('Guard module is missing');
        return {url, shortCircuit: true};
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      const file = embedded(url);
      if (!file) return next(url, context);
      return {format: file.endsWith('.cjs') ? 'commonjs' : 'module', source: files[file], shortCircuit: true};
    },
  });
  const {runRemoteWriterGuard} = await import('./agents/remote-writer-guard${extension}');
  runRemoteWriterGuard(fileURLToPath(new URL('../', import.meta.url)), ...${JSON.stringify([branch, allowedPaths, checks, protectedPaths])});
} catch (error) {
  console.error(String(error));
  // Copilot reads the decision from stdout; Claude Code reads stderr with exit code 2. Either way the call is denied.
  console.log(JSON.stringify({permissionDecision: 'deny', permissionDecisionReason: String(error)}));
  process.exitCode = 2;
}
`;
}
