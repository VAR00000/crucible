import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import type {BackendConfiguration,CliBackend} from '../agents/backend-config.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {defaultHerdrCorePath} from '../agents/herdr-core-path.ts';

export interface PrerequisiteProbe {
  run(executable: string, args: string[]): {status: number | null; stdout: string; error?: NodeJS.ErrnoException};
  exists(path: string): boolean;
  find(cli: CliBackend): string;
}

const probe: PrerequisiteProbe = {
  run(executable, args) {
    const result = spawnSync(executable, args, {encoding: 'utf8', windowsHide: true, timeout: 15_000});
    return {status: result.status, stdout: result.stdout ?? '', error: result.error as NodeJS.ErrnoException | undefined};
  },
  exists: existsSync,
  find: cli => findCliExecutable(cli),
};

/**
 * What an interactive start needs before it can do anything useful: Herdr Core for the agent terminals, Docker for the
 * local Temporal server (unless HERDR_TEMPORAL_ADDRESS points elsewhere) and each configured backend CLI, signed in.
 * Returns one actionable sentence per missing prerequisite.
 */
export function missingPrerequisites(configuration: BackendConfiguration | undefined, env: NodeJS.ProcessEnv = process.env,
  tools: PrerequisiteProbe = probe, platform: NodeJS.Platform = process.platform): string[] {
  const linux = platform === 'linux';
  const problems: string[] = [];
  const core = env.HERDR_CORE_PATH ?? defaultHerdrCorePath(env);
  if (!tools.exists(core)) problems.push(`Herdr Core is not installed (expected ${core}); install Herdr, then run crucible again.`);
  else if (tools.run(core, ['ls', '--json']).status !== 0) problems.push(linux ? `Herdr Core is not running; run ${core} server start, then run crucible again.`
    : 'Herdr Core is not running; start the Herdr app, then run crucible again.');
  if (!env.HERDR_TEMPORAL_ADDRESS) {
    const docker = tools.run('docker', ['info', '--format', '{{.ServerVersion}}']);
    if (docker.error?.code === 'ENOENT') problems.push(`Docker is not installed or not on PATH; install ${linux ? 'Docker Engine' : 'Docker Desktop'} (it runs the local Temporal server), then run crucible again.`);
    else if (docker.status !== 0) problems.push(linux
      ? 'Docker is not running or this user may not use it (it runs the local Temporal server); run sudo systemctl start docker, check your docker group, then run crucible again.'
      : 'Docker is not running; start Docker Desktop (it runs the local Temporal server), then run crucible again.');
  }
  const clis = new Set<CliBackend>(configuration ? Object.values(configuration.roles).map(role => role.cli) : ['copilot']);
  for (const cli of clis) {
    let executable: string;
    try { executable = tools.find(cli); }
    catch { problems.push(`The configured ${cli} CLI is not installed or not on PATH; install it, then run crucible again.`); continue; }
    if (cli !== 'claude') continue; // Codex and Copilot sign-in is checked by the startup catalog.
    const auth = tools.run(executable, ['auth', 'status', '--json']);
    let loggedIn: unknown;
    try { loggedIn = JSON.parse(auth.stdout).loggedIn; } catch { /* reported below */ }
    if (loggedIn === false) problems.push('The claude CLI is not signed in; run claude auth login, then run crucible again.');
    else if (auth.error || auth.status !== 0 || loggedIn !== true)
      problems.push('Could not verify Claude sign-in. Run claude auth status --json and resolve the error before restarting Crucible.');
  }
  return problems;
}
