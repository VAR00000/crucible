import {randomBytes, randomUUID} from 'node:crypto';
import {constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {backup, DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual, parseArgs} from 'node:util';
import {projectSteeringNotice} from './architecture.ts';
import {CLI_BACKENDS, parseBackendLayer, repositoryProjectFile, resolveBackendConfiguration, triageBindings, type BackendBinding} from './backend-config.ts';
import {dashboardCredentials, dashboardRecordFile, parseDashboardConfig} from './dashboard-auth.ts';
import {readDashboardRecord} from './dashboard-launch.ts';
import {canonicalPath, distributionRoot, inside, installationFile, pathKey, readInstallation, registerInstallation,
  samePath, temporalAddressKey,
  type Installation, type InstallAnswers, type ProjectDefaults} from './installation-profile.ts';
import {collectAnswers, effectiveRoles, readAnswers, readQuestions, type Catalogs} from './installer-questions.ts';
import {activationNeedsRecovery, checkUpdateCommandLinks, commandLinksMatch, createInstallerSystem, existingShims, firstCommand,
  readJson, stateWritable, temporalComposeArgs, temporalComposeEnvironment,
  temporalPasswordFile, type Health, type InstallerSystem} from './installer-system.ts';
import {parsePermissions} from './permissions.ts';
import {parseTriageSettings} from './orchestrator-triage.ts';
import {parseHoldSettings} from './owner-hold.ts';
import {parseParallelism} from './project.ts';
import {factoryHome, stateOverride} from './state-home.ts';
import {FactoryStore} from './store.ts';
import {parseTrackerConfig} from './tracker.ts';
import {windowsLongPathWarning} from './windows-long-paths.ts';
import {activeRelease,formatVersion,packagedSourceCommit,readPackageVersion,recordInstalledRelease} from './release.ts';
import {inspectWatchQueue} from './watch-queue.ts';
import {lastWorkerExit,workerEvents} from './worker-log.ts';

const manifest = JSON.parse(readFileSync(join(distributionRoot, 'package.json'), 'utf8'));
const releaseRepository = new URL(manifest.repository.url).href;
const DEFAULT_PORTS = [7233, 8233, 8240];
const INSTALL_BRANCH = 'main';
const WINDOWS_ONLY = 'Crucible’s installer currently requires native Windows. Please run this command on Windows.';
const dockerEngineFix = 'Start Docker Desktop on a supported Windows client, or start Docker Engine in WSL2 and check DOCKER_HOST.';
const temporalAlternative = ' You can also choose an existing Temporal server.';
const confirm = (reply: string) => /^(y|yes)$/i.test(reply.trim());
const backupStamp = () => `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
const ownerMarker = (state: string) => join(state, '.crucible-install-owner.json');
const skill = 'crucible-superagent';
const help = [
  'Usage: crucible setup [--yes | --answers <file>] [--dry-run] [--use-existing | --separate]',
  '       crucible doctor [--deep] [--fix]',
  '       crucible update [<release>] [--list-states] [--state <directory>]...',
  '       crucible uninstall [--stop-only] [--state <directory>]...',
  'Use --install <checkout> to select a specific installation.',
].join('\n');

type Options = ReturnType<typeof options>;
function options(args: string[]) {
  const parsed = parseArgs({args, allowPositionals: true, options: {
    yes: {type: 'boolean'}, answers: {type: 'string'}, 'dry-run': {type: 'boolean'},
    'use-existing': {type: 'boolean'}, separate: {type: 'boolean'}, deep: {type: 'boolean'}, fix: {type: 'boolean'},
    'list-states': {type: 'boolean'}, install: {type: 'string'}, state: {type: 'string', multiple: true}, 'stop-only': {type: 'boolean'}, help: {type: 'boolean'},
  }});
  const [command, release, ...extra] = parsed.positionals;
  const allowed: Record<string, string[]> = {setup: ['yes', 'answers', 'dry-run', 'use-existing', 'separate'],
    doctor: ['deep', 'fix'], update: ['list-states', 'state'], uninstall: ['stop-only', 'state']};
  if (!command || !allowed[command] || extra.length || (release && command !== 'update') ||
      Object.keys(parsed.values).some(key => !['help', 'install'].includes(key) && !allowed[command]!.includes(key)) ||
      (parsed.values.yes && parsed.values.answers) || (parsed.values.separate && parsed.values['use-existing']))
    throw Error(help);
  return {...parsed.values, command, release};
}

interface Destination {root: string; state: string; config: string; prefix: string}
interface Row {name: string; ok: boolean; note: string; required: boolean; info?: true; warning?: true}
const row = (name: string, ok: boolean, note: string, required = true): Row => ({name, ok, note, required});
function table(system: InstallerSystem, title: string, rows: Row[]): boolean {
  system.print(title + '\nStatus | Requirement | Result');
  for (const {ok, required, name, note, info, warning} of rows)
    system.print(`${info ? 'INFO' : ok ? 'PASS' : required ? 'FAIL' : warning ? 'WARN' : 'SKIP'} | ${name} | ${note}`);
  return rows.every(item => item.ok || !item.required);
}

function command(system: InstallerSystem, executable: string, args: string[], fix: string, cwd?: string,
  env?: NodeJS.ProcessEnv): string {
  const result = system.run(executable, args, cwd, env);
  if (!result.ok) throw Error(fix);
  return result.text;
}

function destination(system: InstallerSystem, opts: Options): Destination {
  const env = system.env, app = env.LOCALAPPDATA;
  if (!app || !isAbsolute(app)) throw Error('Open a Windows user terminal with LOCALAPPDATA set to your local application folder.');
  const home = factoryHome(app);
  const entryCheckout = existsSync(installationFile(distributionRoot)) || ((opts.command !== 'setup' || opts['use-existing']) &&
    existsSync(join(distributionRoot, '.git'))) ? distributionRoot : undefined;
  const selected = opts.install ?? env.CRUCIBLE_INSTALL_ROOT ?? entryCheckout;
  if (!selected && opts.command !== 'setup') throw Error('Use --install <checkout> to select the installation for this command.');
  const root = resolve(selected ?? join(app, 'Programs', 'Crucible'));
  const state = resolve(opts.command === 'update' ? env.CRUCIBLE_DEFAULT_STATE ?? home :
    opts.state?.[0] ?? env.CRUCIBLE_INSTALL_STATE ?? stateOverride(env) ?? home);
  const dryNpm = opts['dry-run'] ? ['--logs-max=0', '--no-update-notifier', '--no-timing', '--cache', distributionRoot] : [];
  const prefix = env.CRUCIBLE_INSTALL_PREFIX ?? command(system, 'npm', ['prefix', '--global', ...dryNpm],
    'npm could not find its global command folder. Repair Node.js or set CRUCIBLE_INSTALL_PREFIX to an absolute folder.');
  if (!isAbsolute(prefix)) throw Error('Set CRUCIBLE_INSTALL_PREFIX to an absolute folder.');
  return {root, state, config: resolve(env.CRUCIBLE_INSTALL_CONFIG ?? env.CRUCIBLE_CONFIG ?? join(home, 'config.json')), prefix: resolve(prefix)};
}

function profileFor(system: InstallerSystem, paths: Destination): Installation {
  const root = paths.root;
  const installed = readInstallation(root);
  if (installed) return installed;
  const env = system.env;
  const address = env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
  return {version: 1, ...paths, root, answers: {
    Q1: root, Q2: paths.state, Q3: {mode: env.HERDR_TEMPORAL_ADDRESS ? 'existing' : 'bundled', address,
      namespace: env.HERDR_TEMPORAL_NAMESPACE ?? 'default', ui: env.HERDR_TEMPORAL_UI, port: 7233, uiPort: 8233},
    Q4: {cli: 'copilot', model: 'gpt-6.1-sol', reasoning: 'medium'}, Q5: {}, Q6: true, Q7: 'auto', Q8: 1,
    Q9: {port: Number(env.CRUCIBLE_DASHBOARD_PORT ?? 8240), open: false, access: 'local'},
    Q10: false, Q11: null, Q13: null, Q14: false,
  }};
}

const installs: Record<BackendBinding['cli'], string> = {
  codex: 'Install OpenAI Codex CLI, reopen the terminal and run codex login.',
  copilot: 'Install the native GitHub Copilot CLI with its SDK, reopen the terminal and sign in from copilot.exe.',
  claude: 'Install Claude Code, reopen the terminal and run claude auth login.',
};
const signIn: Record<BackendBinding['cli'], string> = {
  codex: 'Run codex login and verify the account can list models.',
  copilot: 'Open copilot.exe, complete its sign-in flow and confirm its SDK is installed.',
  claude: 'Run claude auth login.',
};

async function catalogs(system: InstallerSystem): Promise<Catalogs> {
  return Object.fromEntries(await Promise.all(CLI_BACKENDS.map(async cli => [cli, await system.catalog(cli)]))) as Catalogs;
}

function backendRows(bindings: Record<string, BackendBinding>, found: Partial<Catalogs>): Row[] {
  const rows = CLI_BACKENDS.filter(cli => Object.values(bindings).some(binding => binding.cli === cli)).flatMap(cli => {
    const catalog = found[cli];
    return [row(`${cli} CLI`, !!catalog?.present, catalog?.present ? 'Installed.' : installs[cli]),
      row(`${cli} sign-in`, !!catalog?.signedIn, catalog?.signedIn ? 'Signed in.' : signIn[cli])];
  });
  for (const [role, binding] of Object.entries(bindings)) {
    if (!found[binding.cli]?.signedIn) continue;
    const model = found[binding.cli]!.models.find(item => item.id === binding.model);
    const available = !!model?.reasoning.includes(binding.reasoning);
    rows.push(row(`${role} model and effort`, available, available ? `${binding.cli} / ${binding.model} / ${binding.reasoning}` :
      `Choose an available ${binding.cli} model and effort for ${role}, then run setup again.`));
  }
  return rows;
}

function atLeast(actual: string, floor: string): boolean {
  const left = actual.split('.').map(Number), right = floor.split('.').map(Number);
  for (let index = 0; index < right.length; index++) {
    if (!Number.isInteger(left[index])) return false;
    if (left[index] !== right[index]) return left[index]! > right[index]!;
  }
  return true;
}

function baseRows(system: InstallerSystem, profile: Installation, bundled = profile.answers.Q3.mode === 'bundled', dry = false): Row[] {
  const git = system.run('git', ['--version']).ok;
  const longPaths = windowsLongPathWarning(system.platform, (exe, args) => {
    const target = exe === 'git' && existsSync(profile.root) ? profile.root : undefined;
    const result = system.run(exe, args, target);
    return result.ok ? result.text : undefined;
  });
  const node = atLeast(system.nodeVersion, String(manifest.engines.node).replace(/^>=\s*/, ''));
  const windows = system.windowsBuild >= 19045;
  const base = [
    row('Windows version', windows, windows ? `Build ${system.windowsBuild}.` : 'Use Windows 10 22H2 or newer. Run winver to check.'),
    row('Node.js', node, node ? system.nodeVersion : `Install Node.js ${manifest.engines.node} and reopen the terminal.`),
    row('Git', git, git ? 'Installed.' : 'Install Git for Windows and reopen the terminal.'),
    row('Git and Windows long paths', !longPaths, longPaths ?? 'Both enabled.'),
  ];
  if (dry) return [...base, row('Docker, Compose, Herdr and GitHub probes', false,
    'not checked in a dry run: Docker, Compose, Herdr and GitHub.', false)];
  const docker = system.run('docker', ['--version']).ok;
  const compose = system.run('docker', ['compose', 'version']).ok;
  const engine = system.run('docker', ['info']).ok;
  const hc = system.run('hc', ['--version']).ok;
  const running = hc && system.run('hc', ['ls', '--json']).ok;
  const gh = system.run('gh', ['--version']).ok;
  const ghAuth = gh && system.run('gh', ['auth', 'status', '--hostname', 'github.com']).ok;
  return [...base,
    row('Docker', docker, docker ? 'Installed.' : 'Install Docker Desktop on a supported Windows client, or use Docker Engine in WSL2 with a Windows Docker CLI and DOCKER_HOST.' + temporalAlternative, bundled),
    row('Docker Compose', compose, compose ? 'Compose is available.' : 'Install Docker Compose v2 for the Windows CLI with support for inline configs.' + temporalAlternative, bundled),
    row('Docker engine', engine, engine ? 'Running.' : dockerEngineFix + temporalAlternative, bundled),
    row('Herdr', hc, hc ? 'Installed.' : 'Install Herdr Core and reopen the terminal. Set HERDR_CORE_PATH if installed elsewhere.'),
    row('Herdr connection', running, running ? 'Running.' : 'Start Herdr and confirm hc ls --json works.'),
    row('GitHub CLI', gh, gh ? 'Installed.' : 'Install GitHub CLI and reopen the terminal.', !!profile.answers.Q11),
    row('GitHub sign-in', ghAuth, ghAuth ? 'Signed in.' : 'Run gh auth login --hostname github.com.', !!profile.answers.Q11),
  ];
}

const matchesDashboard = (health: Health | undefined, profile: Installation) => !!health &&
  samePath(health.root, profile.root) && samePath(health.state, profile.state);

async function portRows(system: InstallerSystem, profile: Installation, installed: boolean, health?: Health,
  dashboardPort = profile.answers.Q9.port): Promise<Row[]> {
  const {Q3} = profile.answers;
  const ports: [string, number, boolean][] = [
    ['Temporal port', Q3.port ?? 7233, Q3.mode === 'bundled'],
    ['Temporal UI port', Q3.uiPort ?? 8233, Q3.mode === 'bundled'],
    ['Dashboard port', dashboardPort, true],
  ];
  return Promise.all(ports.map(async ([name, port, required], index) => {
    if (!required) return row(`${name} ${port}`, false, 'An existing Temporal server was selected.', false);
    const busy = await system.portBusy(port);
    const running = index === 2 ? matchesDashboard(health, profile) : installed;
    const ok = !busy || running;
    return row(`${name} ${port}`, ok, busy ? running ? 'Expected service is using this port.' :
      'Choose a different port or ask the owner of the listening process to free it.' : 'Available.');
  }));
}

function projectDefaults(answers: InstallAnswers): ProjectDefaults {
  return {parallelism: answers.Q7, review: {firstPassVerifiers: answers.Q8}, codebaseMemory: answers.Q10,
    tracker: answers.Q11 ? {type: 'github', repo: answers.Q11} : {type: 'none'}};
}

function savedConfig(profile: Installation): Record<string, unknown> {
  if (!existsSync(profile.config)) return {};
  try { return readJson(profile.config); }
  catch { throw Error(`Cannot parse ${profile.config}. Repair or move the file before running setup.`); }
}

function applyCurrent(config: Record<string, unknown>, saved: InstallAnswers): InstallAnswers {
  if (!Object.keys(config).length) return saved;
  try {
    const layer = parseBackendLayer(config, 'global');
    const configuration = resolveBackendConfiguration(config.default || config.roles ? layer : undefined, undefined).configuration;
    const defaults = config.projectDefaults as ProjectDefaults | undefined;
    const access = parseDashboardConfig(config.dashboard);
    return {...saved, Q4: layer.default.cli && layer.default.model && layer.default.reasoning ? layer.default as BackendBinding
      : configuration?.roles.orchestrator ?? saved.Q4, Q5: configuration ? Object.fromEntries(
        Object.keys(layer.roles).map(role => [role, {...configuration.roles, ...triageBindings(configuration)}[role as keyof InstallAnswers['Q5']]])) : {},
    Q6: (config.permissions ? parsePermissions(config.permissions).yolo : undefined) ?? saved.Q6,
    Q7: defaults?.parallelism ?? saved.Q7, Q8: defaults?.review?.firstPassVerifiers ?? saved.Q8,
    Q9: {...saved.Q9, origin: access.origins[0], logins: access.tailscaleUsers, access: access.origins.length ?
      access.tailscaleUsers.length ? 'login' : 'link' : 'local'},
    Q10: defaults?.codebaseMemory ?? saved.Q10, Q11: defaults?.tracker?.type === 'github' ? defaults.tracker.repo ?? null : null};
  } catch { throw Error(`The global configuration is invalid. Repair ${saved.Q2} settings before running setup.`); }
}

function configuration(previous: Record<string, unknown>, answers: InstallAnswers): Record<string, unknown> {
  const previousAccess = parseDashboardConfig(previous.dashboard);
  // Keep additional origins and logins when the operator accepts the displayed existing defaults.
  const sameAccess = answers.Q9.origin === previousAccess.origins[0] &&
    isDeepStrictEqual(answers.Q9.logins ?? [], previousAccess.tailscaleUsers);
  return {...previous, version: 1, default: answers.Q4, roles: answers.Q5,
    permissions: {...previous.permissions as object | undefined, yolo: answers.Q6},
    dashboard: sameAccess && previous.dashboard ? previous.dashboard :
      {origins: answers.Q9.origin ? [answers.Q9.origin] : [], tailscaleUsers: answers.Q9.logins ?? []},
    projectDefaults: projectDefaults(answers)};
}

function writeJson(file: string, value: unknown, create = false): void {
  mkdirSync(dirname(file), {recursive: true});
  const json = JSON.stringify(value, null, 2) + '\n';
  if (create) { writeFileSync(file, json, {flag: 'wx', mode: 0o600}); return; }
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, json, {flag: 'wx', mode: 0o600});
    renameSync(temp, file);
  } finally { if (existsSync(temp)) rmSync(temp); }
}

function saveProfile(profile: Installation, create = false): void {
  writeJson(installationFile(profile.root), profile, create);
}

function configDiff(before: unknown, after: unknown, path = ''): string[] {
  if (isDeepStrictEqual(before, after)) return [];
  if (after && typeof after === 'object' && !Array.isArray(after) &&
      (!before || (typeof before === 'object' && !Array.isArray(before)))) {
    const source = before as Record<string, unknown> | undefined, target = after as Record<string, unknown>;
    return [...new Set([...Object.keys(source ?? {}), ...Object.keys(target)])]
      .flatMap(key => configDiff(source?.[key], target[key], path ? path + '.' + key : key));
  }
  // Existing values may include locally configured credentials. Show the operation and only the validated new value.
  return [`${before === undefined ? '+' : after === undefined ? '-' : '~'} ${path}${after === undefined ? '' : ' = ' + JSON.stringify(after)}`];
}

async function approveConfig(system: InstallerSystem, profile: Installation, old: Record<string, unknown>,
  next: Record<string, unknown>, dry: boolean): Promise<boolean> {
  if (existsSync(profile.config) && isDeepStrictEqual(old, next)) return false;
  if (existsSync(profile.config)) {
    system.print(`Proposed changes to ${profile.config}\n` + configDiff(old, next).join('\n'));
    if (!dry && !confirm(await system.ask('Apply these changes to the existing global configuration? [no]')))
      throw Error('Configuration kept. Run setup again when you are ready to approve the changes.');
  }
  return true;
}

function verifyLocations(profile: Installation) {
  const {root, state, prefix, config} = profile;
  if (inside(root, state) || inside(state, root) || inside(root, prefix) || inside(prefix, root) ||
      inside(root, config) || samePath(state, config) || samePath(prefix, config) ||
      pathKey(dirname(installationFile(root))) !== join(pathKey(root), '.factory'))
    throw Error('Choose disjoint program and state folders and a command/configuration location outside the checkout.');
}

function checkoutPresent(path: string): boolean {
  if (!existsSync(join(path, '.git')) || !existsSync(join(path, 'src', 'cli.ts'))) return false;
  try { return ['crucible', 'herdr-factory'].includes(String(readJson(join(path, 'package.json')).name)); }
  catch { return false; }
}

const taskFix = 'Check network access to the public repository and Git for Windows, then run setup again.';
function refuseCheckoutUsers(system: InstallerSystem, profile: Installation) {
  const users = system.checkoutUsers(profile);
  if (users.length) throw Error(`Setup cannot build in ${profile.root} while it is in use. Drain its goals and use update, or choose a separate checkout.\n${users.join('\n')}`);
}

function provisionCheckout(system: InstallerSystem, profile: Installation, reuse: boolean) {
  const {root} = profile;
  if (!reuse) {
    if (existsSync(root)) throw Error('The checkout path appeared while setup was running. Choose a new path or explicitly authorize reuse.');
    mkdirSync(dirname(root), {recursive: true});
    const env = {GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never'};
    command(system, 'git', ['clone', '--branch', INSTALL_BRANCH, '--', releaseRepository, root], taskFix, undefined, env);
    const revision = packagedSourceCommit();
    if (revision) {
      command(system, 'git', ['fetch', '--no-tags', releaseRepository, revision], taskFix, root, env);
      command(system, 'git', ['checkout', '-B', INSTALL_BRANCH, revision], taskFix, root);
    }
  } else if (!checkoutPresent(root)) throw Error('Choose a prepared Crucible Git checkout or choose a new program folder.');
  if (command(system, 'git', ['status', '--porcelain'], 'Check that the program folder is a Git checkout.', root))
    throw Error('The checkout has local changes. Preserve them and use a clean release checkout.');
  if (command(system, 'git', ['branch', '--show-current'], 'Select the main branch before building.', root) !== INSTALL_BRANCH)
    throw Error('Select the clean main branch before building the installation.');
  refuseCheckoutUsers(system, profile);
  command(system, 'npm', ['ci'], 'Dependency installation failed. Check Node.js, npm registry access and free disk space, then retry with --use-existing.', root);
  refuseCheckoutUsers(system, profile);
  command(system, 'npm', ['run', 'build'], 'The build failed. Check that the selected release supports your Node.js and rerun npm run build.', root);
  return command(system, 'git', ['rev-parse', 'HEAD'], 'Check the release checkout and rerun setup.', root);
}

function temporalCredential(system: InstallerSystem, profile: Installation): string {
  const file = temporalPasswordFile(profile);
  if (!existsSync(file)) {
    const inventory = temporalComposeEnvironment(profile, 'inventory-only');
    if (command(system, 'docker', temporalComposeArgs(profile, ['ps', '--all', '--quiet']), dockerEngineFix, profile.root, inventory) ||
        command(system, 'docker', ['volume', 'ls', '--quiet', '--filter', 'label=com.docker.compose.project=' + profile.temporalProject],
          'Check Docker access and retry setup.', profile.root, inventory))
      throw Error('This Temporal deployment already has data. Restore its local credential before retrying setup.');
    mkdirSync(dirname(file), {recursive: true});
    system.writeCredential(file, randomBytes(32).toString('hex'));
  }
  const password = readFileSync(file, 'utf8');
  if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Restore the original local Temporal credential before trying again.');
  return password;
}

async function startTemporal(system: InstallerSystem, profile: Installation): Promise<boolean> {
  const settings = profile.answers.Q3;
  if (settings.mode === 'existing') return false;
  const [frontend, ui] = await Promise.all([system.portBusy(settings.port!), system.portBusy(settings.uiPort!)]);
  if (frontend || ui) {
    if (frontend && (await system.temporal(settings)).namespace) return false;
    throw Error('A Temporal port is occupied. Inspect the listener before choosing other ports or using that server.');
  }
  const env = temporalComposeEnvironment(profile, temporalCredential(system, profile));
  const fix = dockerEngineFix + ' Check the selected Temporal ports. Leave any running deployment in place before retrying.';
  if (command(system, 'docker', temporalComposeArgs(profile, ['ps', '--status', 'running', '--quiet']), fix, profile.root, env))
    throw Error('This Temporal deployment is already running. Inspect its ports and wait for it to become healthy.');
  system.print('Starting the owned Temporal Compose project and waiting for health.');
  command(system, 'docker', temporalComposeArgs(profile, ['up', '--detach', '--wait', '--wait-timeout', '180', '--no-recreate', '--pull', 'missing']),
    fix, profile.root, env);
  return true;
}

async function doctor(system: InstallerSystem, profile: Installation, opts: Pick<Options,'fix'|'deep'> = {}): Promise<number> {
  let configValid = false;
  let bindings: Record<string, BackendBinding> = {};
  const rows = baseRows(system, profile);
  try {
    const config = readJson(profile.config);
    const layer = parseBackendLayer(config, 'global');
    if (config.permissions !== undefined) parsePermissions(config.permissions);
    parseDashboardConfig(config.dashboard);
    if (config.triage !== undefined) parseTriageSettings(config.triage);
    if (config.holds !== undefined) parseHoldSettings(config.holds);
    const defaults = config.projectDefaults as ProjectDefaults | undefined;
    if (defaults) {
      parseParallelism(defaults.parallelism);
      parseTrackerConfig(defaults.tracker);
      if (typeof defaults.codebaseMemory !== 'boolean' || ![1, 2, 3].includes(defaults.review?.firstPassVerifiers)) throw Error();
    }
    const resolved = resolveBackendConfiguration(config.default || config.roles ? layer : undefined, undefined).configuration;
    bindings = resolved ? {...resolved.roles, ...triageBindings(resolved)} : effectiveRoles(profile.answers);
    if (defaults?.tracker.type === 'github' && !profile.answers.Q11)
      for (const entry of rows.filter(item => item.name.startsWith('GitHub'))) entry.required = true;
    configValid = true;
  } catch { /* The same fix covers missing or invalid configuration without printing any contents. */ }
  const linked = system.linked(profile.prefix);
  const credentials = dashboardCredentials(profile.state, system.env.LOCALAPPDATA);
  const configuredPort = profile.answers.Q9.port;
  let dashboardPort = readDashboardRecord(credentials)?.port ?? configuredPort;
  let [health, temporal, found] = await Promise.all([
    system.health(dashboardPort), system.temporal(profile.answers.Q3),
    Promise.all([...new Set(Object.values(bindings).map(binding => binding.cli))].map(async cli => [cli, await system.catalog(cli)] as const)),
  ]);
  if (dashboardPort!==configuredPort&&!matchesDashboard(health,profile)) {
    const configuredHealth = await system.health(configuredPort);
    if (matchesDashboard(configuredHealth,profile)) {
      dashboardPort = configuredPort;
      health = configuredHealth;
    }
  }
  rows.push(...await portRows(system, profile, temporal.reachable, health, dashboardPort));
  rows.push(row('Configuration', configValid, configValid ? profile.config : `Run setup or repair ${profile.config}.`));
  const writable = stateWritable(profile.state);
  rows.push(row('State writable', writable, writable ? profile.state : `Grant your Windows account write access to ${profile.state}, or run setup.`));
  rows.push(row('Temporal server', temporal.reachable, temporal.reachable ? profile.answers.Q3.address :
    'Start the selected server or verify its address and firewall settings.'));
  rows.push(row('Temporal namespace', temporal.namespace, temporal.namespace ? profile.answers.Q3.namespace :
    `Start the bundled service or ask the server owner to create namespace ${profile.answers.Q3.namespace}.`));
  const backend = backendRows(bindings, Object.fromEntries(found));
  rows.push(...backend);
  let worker:ReturnType<InstallerSystem['worker']> = {running: false, canStart: false};
  try { worker = system.worker(profile); } catch { /* Report only. */ }
  const canStart = worker.canStart && temporal.namespace && configValid && writable && backend.every(item => item.ok) &&
    rows.filter(item => item.name.startsWith('Herdr')).every(item => item.ok);
  let fixed = true;
  if (opts.fix && canStart && !worker.running && worker.intake) {
    try { fixed = await system.fixWorker(profile, true); } catch { fixed = false; }
  }
  rows.push(row('Worker', worker.running || canStart&&fixed, worker.detail ?? (worker.running ? 'The matching worker is running.' : canStart ?
    !fixed ? 'The worker could not start. Inspect worker.log and the selected project route.' :
    opts.fix&&worker.intake ? 'Started the worker for the selected state.' : 'Ready to start at intake. A new state needs its first project route.' :
    'Verify the worker build, installed dependencies and Temporal.')));
  const lastExit=lastWorkerExit(workerEvents(profile.state));
  rows.push(row('Worker log',!!lastExit,lastExit??'No worker exit is recorded.',false));
  const match = matchesDashboard(health, profile);
  const started = !!profile.dashboardInstance || existsSync(dashboardRecordFile(credentials)) ||
    existsSync(join(profile.state,'dashboard','dashboard.log'));
  rows.push({...row('Dashboard', match, match ? `http://127.0.0.1:${dashboardPort}/` :
    `No dashboard is serving this state. Run crucible dashboard --no-open --state "${profile.state}".`, started), warning: true});
  const release=activeRelease(profile.state,profile.state);
  const version=readPackageVersion(profile.root)??release?.version;
  rows.push(row('Release',!!(version??release),version||release
    ? formatVersion(version,release?.commit,release?.activatedAt) : 'Installed version unavailable.',false));
  let watchers:{names:string[];detector:boolean}|undefined;
  try{watchers=inspectWatchQueue(profile.state);}catch{/* Diagnostics leave an unreadable queue untouched. */}
  const names=watchers?.names;
  rows.push(row('Watchers',!!names,names?`${names.length} registration(s)${names.length?' · '+names.join(', '):''}`:'Watcher queue unavailable.',false));
  const detector=match&&watchers?.detector===true;
  rows.push({...row('Watcher detector',detector,detector?'Running in the dashboard.' :
    match?'Offline for this state. No recent detector heartbeat.':'Offline for this state. Watcher events are not being detected.',
    false), warning: true});
  const link = commandLinksMatch(system, profile, linked);
  rows.push(row('Both command links', link, link ? profile.prefix : 'Link this installation with setup. For separate installations use the printed full command path.'));
  const projectRoot = system.run('git', ['rev-parse', '--show-toplevel']);
  if (projectRoot.ok && projectRoot.text && repositoryProjectFile(projectRoot.text))
    rows.push({...row('Project steering documents', true, projectSteeringNotice(projectRoot.text) ?? 'All steering documents are present.'), info: true});
  if (opts.deep) {
    for (const [role, binding] of Object.entries(bindings)) {
      const verified = backend.every(item => item.ok) && await system.deep(binding);
      rows.push(row(`${role} inference`, verified, verified ? 'The configured agent answered.' :
        'Verify the model, effort and provider account, then retry doctor --deep.'));
    }
  }
  return table(system, 'Crucible doctor', rows) ? 0 : 1;
}

function namedStates(profile: Installation, system: InstallerSystem, supplied: string[] = []): Promise<string[]> {
  return system.knownStates(profile).then(found => [...new Map([profile.state, ...found, ...supplied]
    .map(state => [pathKey(state), canonicalPath(state)])).values()]);
}

async function refuseActive(system: InstallerSystem, profile: Installation, states: string[]) {
  const active = await system.active(profile, states);
  if (active.length) throw Error('Drain these goals before continuing:\n' + active.map(goal =>
    `${goal.title ? goal.title + ' ' : ''}${goal.workflowId} in ${goal.state}`).join('\n'));
}

function checkBackupSpace(system: InstallerSystem, states: string[]): string[] {
  const sources: string[] = [];
  const volumes = new Map<bigint, {state: string; bytes: bigint}>();
  for (const state of states) {
    const source = join(state, 'factory.sqlite');
    const info = statSync(source, {bigint: true, throwIfNoEntry: false});
    if (!info) continue;
    if (!info.isFile()) throw Error(`The SQLite database at ${source} is unavailable for backup.`);
    const {dev} = statSync(state, {bigint: true});
    const volume = volumes.get(dev) ?? {state, bytes: 0n};
    volume.bytes += info.size + (statSync(source + '-wal', {bigint: true, throwIfNoEntry: false})?.size ?? 0n);
    volumes.set(dev, volume);
    sources.push(source);
  }
  for (const {state, bytes} of volumes.values()) {
    const available = system.freeDisk(state);
    if (available < bytes)
      throw Error(`Insufficient free disk space for SQLite backups on the volume for ${state} (${bytes} bytes needed, ${available} available).`);
  }
  return sources;
}

async function update(system: InstallerSystem, profile: Installation, opts: Options): Promise<number> {
  if (!checkoutPresent(profile.root) && !readInstallation(profile.root))
    throw Error('Select the existing Crucible checkout with CRUCIBLE_INSTALL_ROOT, or choose setup --separate.');
  const states = await namedStates(profile, system, [stateOverride(system.env) ?? profile.state, ...(opts.state ?? [])]);
  if (opts['list-states']) { for (const state of states) system.print(state); return 0; }
  await refuseActive(system, profile, states);
  const selected = opts.release ?? INSTALL_BRANCH;
  if (!/^[a-z\d][a-z\d/._-]*$/i.test(selected) || selected.includes('..'))
    throw Error('Choose a published release tag, branch or commit ID.');
  checkUpdateCommandLinks(system, profile, !!(opts.install ?? system.env.CRUCIBLE_INSTALL_ROOT));
  await system.checkUpgradeDashboard(profile);
  checkBackupSpace(system, states);
  const ref = /^v\d+\.\d+\.\d+$/.test(selected) ? 'refs/tags/'+selected : selected;
  const before = command(system, 'git', ['rev-parse', 'HEAD'], 'Run update against the installed Git checkout.', profile.root);
  const previousVersion = readPackageVersion(profile.root);
  command(system, 'git', ['fetch', '--no-tags', releaseRepository, ref],
    'Could not fetch the selected release. Check its name and access to the public repository.', profile.root,
    {GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never'});
  const next = command(system, 'git', ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'],
    'Git did not resolve the fetched release. Retry with a published tag, branch or commit ID.', profile.root);
  const previousRelease=activeRelease(profile.state,profile.state);
  if (next === before && previousRelease?.commit === next) {
    system.print(`Already running ${formatVersion(previousRelease.version??previousVersion,next,previousRelease.activatedAt)}.`);
    return 0;
  }
  const backups: string[] = [];
  try {
    await system.activate(profile, next, states, async () => {
      const stamp = backupStamp();
      for (const source of checkBackupSpace(system, states)) {
        const destination = join(dirname(source), `factory-before-${stamp}.sqlite`);
        const database = new DatabaseSync(source, {readOnly: true});
        try {
          writeFileSync(destination, '', {flag: 'wx'});
          backups.push(destination);
          await backup(database, destination);
        } finally { database.close(); }
        system.print(`Database backup ${destination}`);
      }
    });
  } catch (error) {
    if (backups.length && activationNeedsRecovery(error))
      throw Error(`${(error as Error).message}\nDatabase backups retained for recovery:\n${backups.join('\n')}`, {cause: error});
    const remaining = backups.filter(file => {
      try { rmSync(file, {force: true}); return false; }
      catch { return true; }
    });
    if (remaining.length)
      throw Error(`${(error as Error).message}\nCould not remove database backups:\n${remaining.join('\n')}`, {cause: error});
    throw error;
  }
  const version=readPackageVersion(profile.root);
  const release=recordInstalledRelease(profile.state,{version,commit:next,now:()=>new Date(),print:system.print,changes:prior=>{
    const log=system.run('git',['log','-10','--format=%s',(prior?.commit??before)+'..'+next],profile.root);
    return log.ok?log.text.split(/\r?\n/).filter(Boolean):[];
  }});
  const installed = readInstallation(profile.root);
  if (installed) {
    const health = await system.health(installed.answers.Q9.port);
    saveProfile({...installed, dashboardInstance: matchesDashboard(health, installed) ? health?.instance : undefined});
  }
  const changes = system.run('git', ['diff', '--stat', before, next, '--'], profile.root);
  system.print(`Release ${previousRelease?.version??previousVersion??before.slice(0,7)} → ${formatVersion(version,next,release?.activatedAt)}${changes.ok && changes.text ? '\n' + changes.text : ''}`);
  return 0;
}

async function uninstall(system: InstallerSystem, profile: Installation, opts: Options): Promise<number> {
  const stopOnly = opts['stop-only'];
  const firstOnPath = firstCommand(system, 'crucible');
  const linked = system.linked(profile.prefix);
  if (!opts.install && firstOnPath && (!samePath(firstOnPath, join(profile.prefix, 'crucible.cmd')) ||
      !linked.valid || !linked.root || !samePath(linked.root, profile.root)))
    throw Error(`The command on PATH is ${firstOnPath}. Select this checkout explicitly with uninstall --install "${profile.root}".`);
  if (!stopOnly && linked.root && !samePath(linked.root, profile.root))
    throw Error(`The command folder points to ${linked.root}. Select that checkout explicitly before removing its links.`);
  const states = await namedStates(profile, system, opts.state);
  await refuseActive(system, profile, states);
  if (existsSync(join(profile.state, 'factory.sqlite')) && system.worker(profile).running)
    throw Error(`The worker for ${profile.state} is still running. Close its Herdr worker terminal after draining goals, then retry.`);
  const hasState = existsSync(profile.state);
  const dropState = !stopOnly && hasState && confirm(await system.ask(`Delete the history and local state at ${profile.state}? [no]`));
  // Temporal only reports pollers for named queues or workers that opt in to heartbeats.
  // Empty visibility and worker results therefore cannot establish exclusive use.
  system.print(profile.temporalStarted
    ? 'Temporal kept running. The server cannot verify all task-queue pollers, so exclusive use cannot be established.'
    : 'Temporal kept running. This installation has no record of starting the server.');
  if (profile.dashboardInstance) await system.stopDashboard(profile);
  if (!stopOnly) await system.unlink(profile);
  if (dropState) {
    let marked = false;
    try {
      const marker = readJson(ownerMarker(profile.state));
      marked = profile.ownsState === true && marker.state === profile.state && marker.root === profile.root &&
        pathKey(profile.state) === (process.platform === 'win32' ? resolve(profile.state).toLowerCase() : resolve(profile.state)) &&
        !lstatSync(profile.state).isSymbolicLink();
    } catch { /* Preserve an unverified state. */ }
    const database = join(profile.state, 'factory.sqlite');
    let live = false;
    if (existsSync(database)) {
      const store = new FactoryStore(database, {readOnly: true});
      try { live = store.runnerIsAlive(); } finally { store.close(); }
    }
    if (!marked || live || profile.temporalProject)
      system.print('State retained. Verify ownership, close its worker, and keep the credential until the retained Temporal data is removed.');
    else {
      verifyLocations(profile);
      rmSync(profile.state, {recursive: true, force: false});
      system.print(`Removed state ${profile.state}.`);
    }
  }
  system.print(stopOnly ? 'Finished the requested shutdown.' : 'Both command links removed. The checkout is available for inspection.');
  return 0;
}

async function setup(system: InstallerSystem, paths: Destination, opts: Options): Promise<number> {
  const dry = !!opts['dry-run'];
  const interactive = !opts.yes && !opts.answers;
  const linked = system.linked(paths.prefix);
  const explicitRoot = opts.install ?? system.env.CRUCIBLE_INSTALL_ROOT;
  const prior = readInstallation(paths.root) ?? (linked.root && !explicitRoot ? readInstallation(linked.root) : undefined);
  const busy = await Promise.all(DEFAULT_PORTS.map(port => system.portBusy(port)));
  const firstOnPath = firstCommand(system, 'crucible');
  const foreignCommand = !!firstOnPath && !samePath(firstOnPath, join(paths.prefix, 'crucible.cmd')) &&
    !inside(distributionRoot, firstOnPath);
  const live = existsSync(paths.state) || busy.some(Boolean) || !!linked.root || existingShims(paths.prefix) || foreignCommand;
  let separate = !!opts.separate;
  if (!separate && live && !prior) {
    const question = 'An installation, linked command or service port already exists. Choose [update] Update the existing installation, or [separate] install a second, separate one with different ports and state. Press Enter to cancel.';
    const choice = interactive ? (await system.ask(question)).trim().toLowerCase() : '';
    if (choice === 'update') {
      const pathLink = explicitRoot && foreignCommand && firstOnPath && /[\\/]crucible\.cmd$/i.test(firstOnPath)
        ? system.linked(dirname(firstOnPath)).root : undefined;
      const conflictingLink = explicitRoot && [pathLink, linked.root].find(root => root && !samePath(paths.root, root));
      if (conflictingLink) {
        const selected = await system.ask(`The selected checkout is ${paths.root}. The command is linked to ${conflictingLink}. ` +
          'Choose [selected] to update the selected checkout, [linked] for the linked checkout’s update command, or press Enter to cancel.');
        if (selected.trim().toLowerCase() !== 'selected') {
          system.print(`Use update --install "${paths.root}" for the selected checkout or update --install "${conflictingLink}" for the linked checkout.`);
          return 1;
        }
      }
      if (dry) { system.print('Would check for in-flight goals, fetch the release, back up SQLite and activate the existing installation.'); return 0; }
      return update(system, profileFor(system, !explicitRoot && linked.root ? {...paths, root: linked.root} : paths), {...opts, command: 'update'});
    }
    if (choice !== 'separate') {
      system.print(question + '\nUse update --install <checkout> or rerun setup with --separate after choosing separate settings.');
      return 1;
    }
    separate = true;
  }
  const previous = separate ? undefined : prior || undefined;
  const defaultPaths = separate ? [paths.root + '-second', paths.state + '-second'] as const : [paths.root, paths.state] as const;
  const questions = readQuestions();
  const supplied = opts.answers ? readAnswers(opts.answers, questions) : {};
  const placeholder = previous ?? profileFor(system, paths);
  const base = baseRows(system, placeholder, false, dry);
  const found = dry ? undefined : await catalogs(system);
  if (interactive) table(system, 'Setup machine checks', base);
  if (found && !CLI_BACKENDS.some(cli => found[cli].present && found[cli].signedIn)) {
    const rows = CLI_BACKENDS.flatMap(cli => [
      row(`${cli} CLI`, found[cli].present, found[cli].present ? 'Installed.' : installs[cli]),
      row(`${cli} sign-in`, found[cli].signedIn, found[cli].signedIn ? 'Signed in.' : signIn[cli]),
    ]);
    table(system, 'Setup prerequisites', [...base, ...rows, ...await portRows(system, placeholder, false)]);
    return 1;
  }
  const old = previous ? savedConfig(previous) : {};
  const collected = await collectAnswers(questions, supplied, {
    current: previous ? applyCurrent(old, previous.answers) : undefined,
    roots: [...defaultPaths],
    catalogs: found, ask: interactive ? system.ask : undefined, print: system.print, separate,
  });
  const answers: InstallAnswers = {...collected, Q4: collected.Q4 ?? placeholder.answers.Q4,
    Q6: collected.Q6 ?? placeholder.answers.Q6};
  let profile: Installation = {...paths, version: 1, ...previous, root: canonicalPath(answers.Q1), state: canonicalPath(answers.Q2), answers};
  if (separate) {
    if (inside(paths.state, profile.state) || inside(profile.state, paths.state) || samePath(paths.root, profile.root) ||
        (linked.root && samePath(linked.root, profile.root)) || DEFAULT_PORTS.includes(answers.Q9.port) ||
        (answers.Q3.mode === 'bundled' && [answers.Q3.port!, answers.Q3.uiPort!].some(port => DEFAULT_PORTS.includes(port))) ||
        [prior?.answers.Q3.address, '127.0.0.1:7233'].some(address => address &&
          temporalAddressKey(address) === temporalAddressKey(answers.Q3.address)))
      throw Error('Choose a new program folder, state folder and ports for a separate installation.');
    profile = {...profile, config: join(profile.state, 'config.json'), prefix: join(profile.state, 'commands')};
  }
  profile = {...profile, config: canonicalPath(profile.config), prefix: canonicalPath(profile.prefix),
    answers: {...answers, Q1: profile.root, Q2: profile.state}};
  verifyLocations(profile);
  if (previous && (!samePath(profile.root, previous.root) || !samePath(profile.state, previous.state) ||
      !isDeepStrictEqual(profile.answers.Q3, previous.answers.Q3) || profile.answers.Q9.port !== previous.answers.Q9.port))
    throw Error('The existing installation retains its checkout, state and service ports. Choose setup --separate for a different layout.');
  if (answers.Q3.mode === 'bundled' && [answers.Q3.port, answers.Q3.uiPort].includes(answers.Q9.port))
    throw Error('Choose a dashboard port different from both Temporal ports.');
  const checkout = existsSync(profile.root);
  if (checkout && !previous && !opts['use-existing'])
    throw Error(`The program folder already exists at ${profile.root}. Pick an unused path or explicitly choose setup --use-existing.`);
  if (existsSync(profile.state) && !previous)
    throw Error(`The selected state folder already exists at ${profile.state}. Choose setup --separate with a new state folder.`);
  if (separate && checkout) throw Error('A separate installation needs an unused program folder.');
  if (checkout && !previous && !dry) refuseCheckoutUsers(system, profile);
  const health = await system.health(answers.Q9.port);
  const connected = answers.Q3.mode === 'existing' || previous?.temporalProject ? await system.temporal(answers.Q3) : undefined;
  const rows = [...baseRows(system, profile, answers.Q3.mode === 'bundled', dry),
    ...(found ? backendRows(effectiveRoles(answers), found) : [row('Backend probes', false,
      'not checked in a dry run: backend availability, sign-in, model and reasoning support, or defaults based on those probes.', false)]),
    ...await portRows(system, profile, !!previous?.temporalProject && !!connected?.reachable, health)];
  if (answers.Q3.mode === 'existing')
    rows.push(row('Existing Temporal namespace', !!connected?.namespace, connected?.namespace ?
      `${answers.Q3.address} / ${answers.Q3.namespace}` : 'Check the server address and ask its owner to make the selected namespace available.'));
  if (!table(system, 'Setup prerequisites', rows)) return 1;
  const before = previous ? old : savedConfig(profile);
  const next = collected.Q4 && collected.Q6 !== undefined ? configuration(before, answers) : undefined;
  const configChanged = next ? await approveConfig(system, profile, before, next, dry) : true;
  if (dry) {
    if (!previous) {
      system.print(`Would ${checkout ? 'use the authorized checkout' : 'clone the public release'} at ${profile.root}, run npm ci and npm run build, and record its commit.`);
      if (checkout) system.print('not checked in a dry run: whether the checkout is in use.');
    }
    if (!system.linked(profile.prefix).valid || separate) system.print(`Would link both commands in ${profile.prefix}.`);
    if (configChanged) system.print(existsSync(profile.config)
      ? `Would save a timestamped backup next to ${profile.config} and replace the configuration.`
      : `Would write configuration to ${profile.config}.`);
    if (!existsSync(profile.state)) system.print(`Would create state and its SQLite database at ${profile.state}.`);
    if (!previous) system.print('Would record the installation and its state for updates and service ownership checks.');
    if (answers.Q3.mode === 'bundled' && !connected?.reachable)
      system.print('Would save a local database credential if needed, start the owned Temporal Compose project and wait for health.');
    if (answers.Q3.mode === 'existing') system.print(`Would use Temporal at ${answers.Q3.address} in namespace ${answers.Q3.namespace}.`);
    if (!matchesDashboard(health, profile)) system.print(`Would start the dashboard at http://127.0.0.1:${answers.Q9.port}/.`);
    if (answers.Q9.open) system.print('Would open the dashboard in the browser.');
    if (answers.Q13) system.print(`Would initialize ${answers.Q13} with detected checks.`);
    if (answers.Q14) system.print('Would copy the operator skill to Claude Code.');
    system.print('Would run doctor and print the installation hand-over.');
    return 0;
  }
  if (!next) throw Error('Setup needs a backend and worker permissions.');
  const relink = !!previous && !system.linked(profile.prefix).valid;
  if (relink) {
    await refuseActive(system, profile, await namedStates(profile, system));
    if (!confirm(await system.ask(`Link both commands in ${profile.prefix}? [no]`)))
      throw Error('Run setup again and answer yes to relink both commands.');
  }
  const releaseCommit=previous
    ? command(system,'git',['rev-parse','HEAD'],'Check the release checkout and rerun setup.',profile.root)
    : provisionCheckout(system,profile,checkout);
  profile = {...profile, answers: {...profile.answers, Q13: null, Q14: false}};
  if (answers.Q3.mode === 'bundled' && !profile.temporalProject)
    profile.temporalProject = 'crucible-temporal-' + randomBytes(8).toString('hex');
  if (!previous) saveProfile(profile, true);
  if (!existsSync(profile.state)) {
    mkdirSync(dirname(profile.state), {recursive: true});
    mkdirSync(profile.state);
    writeJson(ownerMarker(profile.state), {root: profile.root, state: profile.state}, true);
    profile.ownsState = true;
  } else if (!previous) throw Error('The state folder appeared during setup. Choose an unused state folder.');
  if (!existsSync(join(profile.state, 'factory.sqlite'))) new FactoryStore(join(profile.state, 'factory.sqlite')).close();
  if (configChanged) {
    const existed = existsSync(profile.config);
    if (!isDeepStrictEqual(savedConfig(profile), before)) throw Error('The configuration changed during setup. Read it again before applying any changes.');
    if (existed) {
      const backup = `${profile.config}.before-${backupStamp()}`;
      copyFileSync(profile.config, backup, constants.COPYFILE_EXCL);
      system.print(`Configuration backup ${backup}`);
    }
    writeJson(profile.config, next, !existed);
  }
  if (!isDeepStrictEqual(previous, profile)) saveProfile(profile);
  registerInstallation(system.env.LOCALAPPDATA!, profile.root);
  const currentLink = system.linked(profile.prefix);
  if ((currentLink.root && !samePath(currentLink.root, profile.root)) ||
      (!currentLink.root && existingShims(profile.prefix)))
    throw Error('A different installation now owns the command links. Choose a separate command folder.');
  if (!currentLink.valid) {
    if (previous && !relink) throw Error('Command links changed during setup. Run setup again to authorize relinking.');
    await system.link(profile);
  }
  if (await startTemporal(system, profile)) {
    profile.temporalStarted = true;
    saveProfile(profile);
  }
  if (!matchesDashboard(health, profile)) {
    if (await system.portBusy(answers.Q9.port)) throw Error('The dashboard port became occupied. Choose another port or free it.');
    profile.dashboardInstance = (await system.startDashboard(profile)).instance;
    saveProfile(profile);
  }
  const version=readPackageVersion(profile.root);
  const release=recordInstalledRelease(profile.state,{version,commit:releaseCommit,now:()=>new Date(),
    print:system.print,changes:()=>[]});
  const checked = await doctor(system, profile);
  if (checked) return checked;
  if (answers.Q13) {
    if (!existsSync(answers.Q13)) throw Error('Choose an existing repository directory for the first project.');
    const root = command(system, 'git', ['rev-parse', '--show-toplevel'], 'Run setup again with the path to an existing Git repository.', answers.Q13);
    if (!root || !samePath(root, answers.Q13)) throw Error('Choose the top-level folder of the first Git repository.');
    await system.initProject(profile, answers.Q13);
    system.print('First-start checklist\n• Checks install their own dependencies and need no outside service.\n' +
      '• Set exclusive: true on a check that owns a port.\n• Give checks realistic time budgets.\n' +
      `• Keep secrets in git-ignored local files.\n• Open the target repository and run & "${join(profile.prefix, 'crucible.cmd')}" to describe your first request.`);
  }
  const source = join(profile.root, 'skills', skill);
  if (answers.Q14) {
    const folder = system.env.CLAUDE_CONFIG_DIR ?? join(system.env.USERPROFILE ?? homedir(), '.claude');
    const target = join(folder, 'skills', skill);
    if (existsSync(target)) system.print(`Existing skill kept at ${target}. Review it before replacing it with ${source}.`);
    else {
      mkdirSync(dirname(target), {recursive: true});
      cpSync(source, target, {recursive: true, errorOnExist: true, force: false});
      system.print(`Copied the operator skill to ${target}.`);
    }
  }
  system.print(`${formatVersion(version,releaseCommit,release?.activatedAt)} in ${profile.root}\nState: ${profile.state}\nConfiguration: ${profile.config}\n` +
    `Command: ${join(profile.prefix, 'crucible.cmd')}\nDashboard: http://127.0.0.1:${answers.Q9.port}/\n` +
    `Use the command shown above for dashboard, update and uninstall. Select this checkout with --install "${profile.root}" for update and uninstall.\n` +
    `Operator skill: ${source}`);
  if (answers.Q9.origin) system.print(`To enable the selected access, run tailscale serve --bg http://127.0.0.1:${answers.Q9.port} and verify it serves ${answers.Q9.origin}.`);
  if (answers.Q9.open && profile.dashboardInstance) system.openDashboard(profile);
  return 0;
}

export async function installer(args: string[], overrides: Partial<InstallerSystem> = {}): Promise<number> {
  const system = createInstallerSystem(overrides);
  if (system.platform !== 'win32') { system.print(WINDOWS_ONLY); return 1; }
  let input: ReturnType<typeof createInterface> | undefined;
  let lines: AsyncIterator<string> | undefined;
  if (!overrides.ask && process.stdin.isTTY) system.ask = async prompt => {
    input ??= createInterface({input: process.stdin, crlfDelay: Infinity});
    lines ??= input[Symbol.asyncIterator]();
    system.print(prompt);
    const reply = await lines.next();
    if (reply.done) throw Error('Input closed. Run again to finish the installation.');
    return reply.value;
  };
  try {
    const opts = options(args);
    if (opts.help) { system.print(help); return 0; }
    const paths = destination(system, opts);
    if (opts.command === 'setup') return await setup(system, paths, opts);
    const profile = profileFor(system, paths);
    if (opts.command === 'doctor') return await doctor(system, profile, opts);
    if (!checkoutPresent(profile.root) && !readInstallation(profile.root)) throw Error('Choose the installation checkout with CRUCIBLE_INSTALL_ROOT.');
    return await (opts.command === 'update' ? update(system, profile, opts) : uninstall(system, profile, opts));
  } catch (error) {
    const message = (error as Error).message;
    // Filesystem errors can include contents in diagnostics from other tools. Report the operation and its fix.
    const code = (error as NodeJS.ErrnoException).code;
    if (code && ['EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'ENOSPC', 'EBUSY'].includes(code))
      system.print(`Could not access a required file (${code}). Check the selected paths, permissions and free space, then retry.`);
    else system.print(code?.startsWith('ERR_PARSE_ARGS_') ? message + '\n' + help : message);
    return 1;
  } finally { input?.close(); }
}
