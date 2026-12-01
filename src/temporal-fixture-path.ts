import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, extname, join, resolve } from 'node:path';

/** Isolated Factory worktrees can use the pinned CLI in their owning installation. */
export function defaultTemporalFixtureCli(cwd: string): string {
  return factoryFixturePath(cwd, '.factory/temporal-tools/cli/temporal.exe', '.factory/tools/temporal-cli/temporal.exe');
}

export function factoryFixturePath(cwd: string, workspacePath: string, installedPath = workspacePath): string {
  const local = join(cwd, workspacePath);
  if (statSync(local, { throwIfNoEntry: false })?.isFile()) return local;
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 5000 }).trim();
    const installed = resolve(common, '..', installedPath);
    if (statSync(installed, { throwIfNoEntry: false })?.isFile()) return installed;
  } catch { /* The standalone fixture path remains authoritative without an installation. */ }
  return local;
}

/** Resolve the same explicit executable for launch and receipt validation. */
export function temporalFixtureCli(root: string, cwd = root, searchPath = process.env.PATH ?? ''): string {
  const override = process.env.TEMPORAL_CLI;
  if (override === undefined) return defaultTemporalFixtureCli(root);
  const executable = resolveTemporalFixtureOverride(override, cwd, searchPath);
  if (executable) return executable;
  throw new Error(`TEMPORAL_CLI does not resolve to an executable file: ${override}`);
}

export function resolveTemporalFixtureOverride(override: string, cwd: string, searchPath: string): string|undefined {
  // The fixture launches directly. Windows batch scripts require a shell.
  if (process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(override)) return;
  const names = process.platform === 'win32' && !extname(override) ? [override + '.exe', override] : [override];
  const directories = /[\\/]/.test(override) ? [cwd] : [cwd, ...searchPath.split(delimiter).filter(Boolean)];
  for (const directory of directories) {
    for (const name of names) {
      const path = resolve(cwd, directory, name);
      if (existsSync(path) && statSync(path).isFile()) return path;
    }
  }
}
