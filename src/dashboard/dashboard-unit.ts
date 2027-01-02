import {commandFailure} from '../checks/command-failure.ts';
import {existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {homedir, userInfo} from 'node:os';
import {join} from 'node:path';
import {lastingFolder} from '../platform/linux-launcher.ts';
import type {DashboardTask, TaskAction} from '../contracts/record-types.ts';
import type {DashboardTaskResult, TaskHost} from './dashboard-task.ts';

// The Linux counterpart of the Windows scheduled task: a per-user systemd service and timer.

const marker = 'Description=Crucible dashboard autostart';
// A user unit starts with almost none of the owner's shell environment. Keep what finds Node, npm, the agent CLIs,
// Docker, the network and their configuration; tokens and keys are never written to a unit file.
const inherited = ['LOCALAPPDATA', 'CRUCIBLE_LINUX_JOB_DIRECTORY', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
  'NODE_EXTRA_CA_CERTS', 'NODE_USE_ENV_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NPM_CONFIG_PREFIX',
  'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'COPILOT_HOME', 'GH_CONFIG_DIR',
  'HERDR_CORE_PATH'];

/**
 * The PATH a unit can still use after this shell is gone. npx and npm scripts put their package's own folders first,
 * which can vanish or change what `node` means.
 */
function lastingPath(path = ''): string {
  const folders = path.split(':').filter(folder => !/\/(?:node_modules\/\.bin|node-gyp-bin)\/?$/.test(folder)).map(lastingFolder);
  return [...new Set(folders)].join(':');
}

function oneLine(value: string): string {
  if (/[\x00-\x1f\x7f]/.test(value)) throw Error(`A systemd unit cannot hold a control character: ${JSON.stringify(value)}`);
  return value;
}
/** systemd reads % as a specifier everywhere, C escapes inside quotes, and $ as a variable in command arguments. */
const specifiers = (value: string) => oneLine(value).replaceAll('%', '%%');
const quoted = (value: string) => '"' + specifiers(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
const argument = (value: string) => quoted(value).replaceAll('$', () => '$$');

/** The settings a written unit records, by name. */
function recordedSettings(unit = ''): Map<string, string> {
  return new Map([...unit.matchAll(/^Environment="([A-Za-z_]+)=(.*)"$/gm)].map(([, name, value]) =>
    [name!, value!.replace(/\\(["\\])/g, '$1').replaceAll('%%', '%')]));
}

export function unitAction(executable: string, root: string, script: string, state: string): TaskAction {
  return {executable, directory: root, arguments: `${argument(script)} dashboard --ensure --state ${argument(state)}`};
}

// The dashboard must outlive the oneshot unit, and systemd ends everything left in a unit's control group, so the
// check runs in its own scope. KillMode=process would also keep it, but then every later run logs "left-over process".
const execStart = (action: TaskAction) =>
  `ExecStart=systemd-run --user --scope --quiet --collect -- ${argument(action.executable)} ${action.arguments}`;
const workingDirectory = (action: TaskAction) => `WorkingDirectory=${specifiers(action.directory)}`;

/**
 * A setting that is recorded but missing here is kept: `doctor --fix` or `update` from cron or ssh must not take the
 * proxy away (#1071). PATH always comes from this shell, because an old one can be wrong.
 */
const serviceUnit = (action: TaskAction, env: NodeJS.ProcessEnv, recorded: Map<string, string>) => ['[Unit]', marker, '', '[Service]', 'Type=oneshot',
  'TimeoutStartSec=2min', workingDirectory(action),
  ...env.PATH ? [`Environment=${quoted(`PATH=${lastingPath(env.PATH)}`)}`] : [],
  ...inherited.flatMap(name => {
    const value = env[name] || recorded.get(name);
    return value ? [`Environment=${quoted(`${name}=${value}`)}`] : [];
  }),
  execStart(action), ''].join('\n');
// OnStartupSec covers the start of the user manager (boot with lingering, otherwise sign-in).
const timerUnit = ['[Unit]', marker, '', '[Timer]', 'OnStartupSec=0', 'OnCalendar=*:0/5', 'AccuracySec=10s', '',
  '[Install]', 'WantedBy=timers.target', ''].join('\n');

/** Why this Linux account cannot have start at boot, or undefined when its systemd user manager answers. */
export function sessionUnavailable(system: TaskHost): string | undefined {
  if (system.platform !== 'linux' || system.run('systemctl', ['--user', 'show-environment']).ok) return;
  return 'Start at boot is unavailable: systemctl --user cannot reach a systemd user session (there is none in a ' +
    'container or in WSL without systemd, and a shell without XDG_RUNTIME_DIR cannot see it). ' +
    'After a reboot, run crucible dashboard --ensure.';
}

export function dashboardUnit(system: TaskHost, key: string, operation: 'inspect' | 'install' | 'remove' | 'enable' | 'disable',
  action: TaskAction, previous: DashboardTask | undefined): DashboardTaskResult {
  const unavailable = sessionUnavailable(system);
  if (unavailable) throw Error(unavailable);
  const service = `crucible-dashboard-${key}.service`, name = `crucible-dashboard-${key}.timer`;
  const directory = join(system.env.XDG_CONFIG_HOME || join(system.env.HOME || homedir(), '.config'), 'systemd', 'user');
  const read = (unit: string) => {
    const file = join(directory, unit);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  };
  const write = (unit: string, content: string) => {
    const file = join(directory, unit);
    // The environment can hold a proxy password.
    writeFileSync(file + '.tmp', content, {mode: 0o600});
    renameSync(file + '.tmp', file);
  };
  const systemctl = (...args: string[]) => system.run('systemctl', ['--user', ...args]);
  const must = (...args: string[]) => {
    const result = systemctl(...args);
    if (!result.ok) throw Error(commandFailure(`systemctl --user ${args.join(' ')} failed. ` +
      `The units are in ${directory}, which the user manager must also use as its configuration folder.`, result, system.env));
  };
  const erase = () => {
    systemctl('disable', '--now', name);
    systemctl('stop', service);
    for (const unit of [service, name]) rmSync(join(directory, unit), {force: true});
    must('daemon-reload');
  };
  const enabled = () => systemctl('is-enabled', name).ok;
  const active = () => systemctl('is-active', name).ok;
  const user = userInfo().username;
  const lingering = () => system.run('loginctl', ['show-user', user, '-p', 'Linger']).text === 'Linger=yes';

  const recorded = recordedSettings(read(service));
  const expected = serviceUnit(action, system.env, recorded);
  // Another shell's environment does not make a unit wrong; only installing records it again. Doctor names the
  // difference without the values, which can hold a proxy password.
  const otherSettings = () => {
    const kept = recordedSettings(read(service));
    const names = (test: (name: string) => boolean) => inherited.filter(test);
    const only = names(name => kept.has(name) && !system.env[name]);
    const differ = names(name => !!system.env[name] && kept.get(name) !== system.env[name]);
    return [...only.length ? [`It keeps ${only.join(', ')} from an earlier shell; this shell has no value.`] : [],
      ...differ.length ? [`This shell has another value for ${differ.join(', ')}; doctor --fix records it.`] : []].join(' ');
  };
  const settings = (text = '') => text.replace(/^Environment=.*\n/gm, '');
  const state = () => {
    const current = read(service), timer = read(name);
    const exists = current !== undefined || timer !== undefined;
    const managed = [current, timer].every(text => text === undefined || text.split('\n').includes(marker));
    const runs = (task: TaskAction) => current === undefined ||
      [execStart(task), workingDirectory(task)].every(line => current.split('\n').includes(line));
    const sameOwner = !previous || previous.name === name;
    const owned = !!previous && sameOwner && exists && managed && runs(previous.action);
    const valid = settings(current) === settings(expected) && timer === timerUnit;
    return {current, timer, exists, sameOwner, owned, valid};
  };

  let {current, timer, exists, sameOwner, owned, valid} = state();
  let changed = false;
  if (operation === 'install' && sameOwner && (!exists || owned)) {
    if (current !== expected || timer !== timerUnit) {
      mkdirSync(directory, {recursive: true});
      try {
        write(service, expected);
        write(name, timerUnit);
        must('daemon-reload');
        must('enable', name);
        must('restart', name);
      } catch (error) {
        // Without a creation record, units left by a failed first install could never be repaired or removed.
        if (!exists) erase();
        throw error;
      }
      changed = true;
    } else if (!enabled() || !active()) {
      must('enable', '--now', name);
      changed = true;
    }
    // Without a password only: polkit refuses otherwise, and doctor then names the command.
    if (!lingering() && system.run('loginctl', ['--no-ask-password', 'enable-linger', user]).ok) changed = true;
    ({exists, owned, valid} = state());
    owned = true;
  }
  if (operation === 'disable' && owned && (enabled() || active())) {
    must('disable', '--now', name);
    systemctl('stop', service);
    changed = true;
  }
  if (operation === 'enable' && owned && !(enabled() && active())) {
    must('enable', '--now', name);
    changed = true;
  }
  if (operation === 'remove' && owned) {
    erase();
    exists = false;
    changed = true;
  }

  const running = exists && enabled() && active();
  const disabled = operation === 'disable' && owned && !enabled() && !active();
  const status = !sameOwner ? 'mismatch' : !exists ? 'missing' : !previous && !owned ? 'unrecorded' :
    owned && valid && running || disabled ? 'correct' : 'mismatch';
  if (status !== 'correct') return {status, name, changed};
  const settingsNote = otherSettings();
  return {status, name, changed, ...settingsNote ? {settingsNote} : {}, task: {name, action, boot: lingering(), interval: 'PT5M'}};
}
