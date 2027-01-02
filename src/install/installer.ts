import {randomBytes, randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {backup} from 'node:sqlite';
import {isDeepStrictEqual, parseArgs} from 'node:util';
import {projectContractStatus} from '../checks/contract-cli.ts';
import {projectSteeringNotice} from '../checks/architecture.ts';
import {projectSetupConfiguration,projectSetupFindings,projectSetupFiles} from '../project/project-setup-findings.ts';
import {formatWhatsNew,fragmentNotes,readChangelog,releaseNotes,withFragmentNotes} from './changelog.ts';
import {CLI_BACKENDS, parseBackendLayer, resolveBackendConfiguration, triageBindings, type BackendBinding} from '../agents/backend-config.ts';
import {dashboardCredentials, dashboardRecordFile, ownerOrigin, parseDashboardConfig} from '../platform/dashboard-auth.ts';
import {inspectDashboardRuntimes,readDashboardRecord} from '../dashboard-launch.ts';
import {registeredProjects} from '../dashboard/dashboard-project.ts';
import {dashboardTask, type DashboardTaskResult} from '../dashboard/dashboard-task.ts';
import {userInfo} from 'node:os';
import {sessionUnavailable} from '../dashboard/dashboard-unit.ts';
import {trayInstalled, turnTrayOff, turnTrayOn} from '../dashboard/dashboard-tray.ts';
import {canonicalPath, distributionRoot, inside, installationFile, installationStateTask, knownInstallationStates, pathKey, readInstallation, registerInstallation,
  samePath, temporalAddressKey,
  type Installation, type InstallAnswers, type ProjectDefaults} from '../platform/installation-profile.ts';
import {collectAnswers, decisionSummary, effectiveRoles, readAnswers, readQuestions, type AnswerSources, type Catalogs} from './installer-questions.ts';
import {activationNeedsRecovery, checkUpdateCommandLinks, commandLinksMatch, createInstallerSystem, existingShims, firstCommand,
  previousRoot, readJson, repairMovedCommandLink, stateWritable, temporalComposeArgs, temporalComposeEnvironment,
  temporalPasswordFile, type CarryOver, type Goal, type Health, type InstallerSystem} from './installer-system.ts';
import {parsePermissions} from '../guard/permissions.ts';
import {parseHoldSettings} from '../contracts/owner-hold.ts';
import {parseUsageReport} from '../checks/usage-report.ts';
import {codebaseMemoryLimitsText,parseCodebaseMemoryLimits,resolveCodebaseMemoryLimits} from '../memory/codebase-memory-limits.ts';
import {parseParallelism,parseTriageSettings} from '../project/project.ts';
import {projectCheckWarnings} from '../checks/project-check-warnings.ts';
import {environmentDoctorRows,parseEnvironments} from '../checks/environments.ts';
import {selectProject} from '../project/project-selection.ts';
import {repositoryState} from '../project/startup.ts';
import {factoryHome, stateOverride} from '../platform/state-home.ts';
import {quotedArgument} from '../platform/shell-quote.ts';
import {stateMigrationListingWarnings} from './state-migration.ts';
import {FactoryStore, isKeptRequest} from '../store.ts';
import {ciBranch} from '../checks/ci-check.ts';
import {maskedReport} from '../checks/ci-log.ts';
import {commandFailure} from '../checks/command-failure.ts';
import {ConfigurationFileError, configurationFileProblem} from '../platform/configuration-file-error.ts';
import {parseTrackerConfig,setupTracker,setupTrackerAnswer} from '../project/tracker.ts';
import {serviceUnreachable} from '../platform/unreachable-service.ts';
import {windowsLongPathWarning} from '../platform/windows-long-paths.ts';
import {offerHerdrCore,offerTemporalCli,windowsAdmin} from './windows-admin.ts';
import {commandFile, commandFolder, linuxCommandPrefix, moduleFolder, onPath} from '../platform/command-links.ts';
import {activeRelease,checkReleaseLocations,formatVersion,moveLegacyReleaseBackups,packagedSourceCommit,readPackageVersion,readReleaseHistory,
  recordInstalledRelease,releaseLock,releaseBackupDirectory,releaseBackupPath,activatedReleaseDatabaseManifest,releaseDatabasePaths,releaseDatabaseSchema,type ReleaseBackup} from '../platform/release.ts';
import {releaseRepository as publicRepository} from './public-releases.ts';
import {compareReleaseVersions,releaseVersion,type ReleaseChannel} from '../contracts/release-version.ts';
import {describeOpen} from './update-carry-over.ts';
import {unfinishedTemporalUpdate, updateTools, type ToolOutcome} from './update-tools.ts';
import {pauseFactory, pausedDoctorRows, readFactoryPause, resumeFactory, type FactoryHost, type FactorySummary} from '../work/factory-pause.ts';
import {onceOnlySteps, queueControls, runningGoalControls, setGoalPaused} from './factory-pause-host.ts';
import {inspectOwnerNotifications} from '../superagent/owner-notifications.ts';
import {chatMissedLine} from '../superagent/watch-events.ts';
import {inspectWatchSuperagents,inspectWatchQueue,isConnectedSuperagentChat,WatchQueue} from '../superagent/watch-queue.ts';
import {chatMarked,chatSessionIds} from '../contracts/chat-cli.ts';
import {chatCliAncestors} from '../platform/windows-job.ts';
import {recordAppliedUpdate} from '../platform/update-applied.ts';
import {refreshCouncilView} from '../superagent/council-view.ts';
import {checkSuperagentSkills,installSuperagent,refreshInstalledSuperagentSkills,skillUpdateMessage,superagentSkillSource} from '../superagent/superagent-install.ts';
import {nativeOwnerTokens,reportOutput} from '../platform/report-output.ts';
import {openReadOnlyDatabase} from '../platform/sqlite-read-only.ts';
import {superagentDefaults} from '../superagent/superagent-queue.ts';
import {lastWorkerExit,readWorkerLog} from '../runtime/worker-log.ts';
import {nativeLaunchMismatch} from '../platform/native-launch-environment.ts';
import {guardDenialsByRelease} from '../guard/mvp-guard-denial.ts';
import {describeTestServices} from './test-leftovers.ts';
import {formatDiskBytes,scratchDiskWarning,scratchRegistries,scratchTemp,testScratchBytes} from './test-scratch.ts';

const manifest = JSON.parse(readFileSync(join(distributionRoot, 'package.json'), 'utf8'));
const releaseRepository = publicRepository();
const DEFAULT_PORTS = [7233, 8233, 8240];
const INSTALL_BRANCH = 'main';
const UNSUPPORTED_PLATFORM = 'Crucible’s installer runs on native Windows and on Linux. Run this command on one of them.';
const dockerEngineFix = (system: InstallerSystem) => system.platform === 'win32' ?
  'Start Docker Desktop on a supported Windows client, or start Docker Engine in WSL2 and check DOCKER_HOST.' :
  'Start it with sudo systemctl enable --now docker and check DOCKER_HOST. If docker info reports permission denied, ' +
  'run sudo usermod -aG docker "$USER" (the docker group grants root-equivalent access), then sign out and in.';
const temporalAlternative = ' You can also choose an existing Temporal server.';
const confirm = (reply: string) => /^(y|yes)$/i.test(reply.trim());
const backupStamp = () => `${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
const ownerMarker = (state: string) => join(state, '.crucible-install-owner.json');
const help = [
  'Usage: crucible setup [--yes | --answers <file>] [--dry-run] [--use-existing | --separate]',
  '       crucible doctor [--offline | [--deep] [--fix]] [--json]',
  '       crucible update [<version>] [--channel canary|stable] [--check | --dry-run | --list-states] [--verbose] [--json] [--state <directory>]...',
  '       crucible uninstall [--stop-only] [--state <directory>]...',
  '       crucible pause [--timeout <seconds>] [--json] [--state <directory>]...   (the whole installation; goals keep their work)',
  '       crucible resume [--json] [--state <directory>]...',
  'Use --install <checkout> to select a specific installation.',
].join('\n');

type Options = ReturnType<typeof options>;
function options(args: string[]) {
  const parsed = parseArgs({args, allowPositionals: true, options: {
    yes: {type: 'boolean'}, answers: {type: 'string'}, 'dry-run': {type: 'boolean'},
    'use-existing': {type: 'boolean'}, separate: {type: 'boolean'}, offline: {type: 'boolean'}, deep: {type: 'boolean'}, fix: {type: 'boolean'},
    'list-states': {type: 'boolean'}, check: {type: 'boolean'}, channel: {type: 'string'}, json: {type: 'boolean'}, verbose: {type: 'boolean'},
    install: {type: 'string'}, state: {type: 'string', multiple: true}, 'stop-only': {type: 'boolean'}, help: {type: 'boolean'}, timeout: {type: 'string'},
  }});
  const [command, release, ...extra] = parsed.positionals;
  const allowed: Record<string, string[]> = {setup: ['yes', 'answers', 'dry-run', 'use-existing', 'separate'],
    doctor: ['offline', 'deep', 'fix', 'json'], update: ['list-states', 'state', 'check', 'dry-run', 'channel', 'json', 'verbose'], uninstall: ['stop-only', 'state'], pause: ['timeout', 'state', 'json'], resume: ['state', 'json']};
  const channel = parsed.values.channel;
  const selectedChannel: ReleaseChannel|undefined = channel==='stable' || channel==='canary' ? channel : undefined;
  if (!command || !allowed[command] || extra.length || (release && command !== 'update') ||
      Object.keys(parsed.values).some(key => !['help', 'install'].includes(key) && !allowed[command]!.includes(key)) ||
      (parsed.values.yes && parsed.values.answers) || (parsed.values.separate && parsed.values['use-existing']) ||
      (parsed.values.offline && (parsed.values.deep || parsed.values.fix)) ||
      (channel !== undefined && !selectedChannel) ||
      (parsed.values['list-states'] && (release || channel || parsed.values.check || parsed.values['dry-run'])) ||
      (parsed.values.timeout !== undefined && !/^\d+(?:\.\d+)?$/.test(parsed.values.timeout)) ||
      (command === 'update' && parsed.values.check && parsed.values['dry-run']) || (release !== undefined && !releaseVersion(release)))
    throw Error(help);
  return {...parsed.values, command, release, channel:selectedChannel};
}

interface Destination {root: string; state: string; config: string; prefix: string}
export interface Row {details?: string[]; name: string; ok: boolean; note: string; required: boolean; info?: true; warning?: true; availableVersion?:string;check?:string;paused?:{name:string;by:string;at:string|null}[]}
const row = (name: string, ok: boolean, note: string, required = true): Row => ({name, ok, note, required});
const errorDetail = (error:unknown):string => error instanceof Error ? error.message||error.name : String(error);
const failedCheck = (name:string,error:unknown,required=true):Row =>
  ({...row(name,false,errorDetail(error),required),warning:required?undefined:true});
const rowStatus = ({info, ok, required, warning}: Row) => info ? 'INFO' : ok ? 'PASS' : required ? 'FAIL' : warning ? 'WARN' : 'SKIP';
function table(system: InstallerSystem, title: string, rows: Row[]): boolean {
  system.print(title + '\nStatus | Requirement | Result');
  for (const entry of rows) system.print(`${rowStatus(entry)} | ${entry.name} | ${entry.note}`);
  const needs = rows.flatMap(item => item.details ?? []);
  if (needs.length) system.print('Needs an administrator:\n' + needs.map(line => '- ' + line).join('\n'));
  return rows.every(item => item.ok || !item.required);
}

function command(system: InstallerSystem, executable: string, args: string[], fix: string, cwd?: string,
  env?: NodeJS.ProcessEnv): string {
  const result = system.run(executable, args, cwd, env);
  if (!result.ok) throw Error(commandFailure(fix, result, {...system.env, ...env}));
  return result.text;
}

/**
 * The published release whose tag names this commit, the highest when several do. A checkout installed from a canary
 * tag carries only the next version's core in package.json (`1.4.1`), which sorts above every `1.4.1-canary.*`, so the
 * tag, not package.json, says which release is installed (#871).
 */
function publishedVersionAt(system: InstallerSystem, root: string, commit: string): string|undefined {
  const listed = system.run('git', ['ls-remote', '--tags', releaseRepository, 'refs/tags/v*'], root,
    {GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never'});
  if (!listed.ok) return;
  const commits = new Map<string,string>();
  for (const line of listed.text.split(/\r?\n/)) {
    const [id, name] = line.trim().split('\t');
    if (!id || !name?.startsWith('refs/tags/')) continue;
    const tag = name.slice('refs/tags/'.length).replace(/\^\{\}$/, '');
    // An annotated tag lists its tag object first and the commit it names as `^{}`.
    if (name.endsWith('^{}') || !commits.has(tag)) commits.set(tag, id);
  }
  return [...commits].flatMap(([tag, id]) => id === commit && releaseVersion(tag) ? [releaseVersion(tag)!.version] : [])
    .sort((a, b) => compareReleaseVersions(b, a))[0];
}

function destination(system: InstallerSystem, opts: Options): Destination {
  const env = system.env, app = env.LOCALAPPDATA;
  if (!app || !isAbsolute(app)) throw Error(system.platform === 'win32' ?
    'Open a Windows user terminal with LOCALAPPDATA set to your local application folder.' :
    'Set HOME, or XDG_DATA_HOME, to an absolute folder and run the command again.');
  const home = factoryHome(app);
  const entryCheckout = existsSync(installationFile(distributionRoot)) || ((opts.command !== 'setup' || opts['use-existing']) &&
    existsSync(join(distributionRoot, '.git'))) ? distributionRoot : undefined;
  const selected = opts.install ?? env.CRUCIBLE_INSTALL_ROOT ?? entryCheckout;
  if (!selected && opts.command !== 'setup') throw Error('Use --install <checkout> to select the installation for this command.');
  const root = resolve(selected ?? join(app, 'Programs', 'Crucible'));
  const state = resolve(opts.command === 'update' ? env.CRUCIBLE_DEFAULT_STATE ?? home :
    opts.state?.[0] ?? env.CRUCIBLE_INSTALL_STATE ?? stateOverride(env) ?? home);
  // npm can still prune existing logs with logs-max=0. A regular file prevents its log directory scan.
  const readOnlyNpm = opts['dry-run'] || opts.command === 'update' || (opts.command === 'doctor' && !opts.fix)
    ? ['--logs-max=0', '--no-update-notifier', '--no-timing', '--cache', distributionRoot, '--logs-dir', join(distributionRoot, 'package.json')] : [];
  const npmPrefix = () => {
    const found = command(system, 'npm', ['prefix', '--global', ...readOnlyNpm],
      'npm could not find its global command folder. Repair Node.js or set CRUCIBLE_INSTALL_PREFIX to an absolute folder.');
    return system.platform === 'win32' || !isAbsolute(found) ? found : linuxCommandPrefix(found, env);
  };
  const prefix = opts.check ? dirname(process.execPath) : env.CRUCIBLE_INSTALL_PREFIX ?? npmPrefix();
  if (!isAbsolute(prefix)) throw Error('Set CRUCIBLE_INSTALL_PREFIX to an absolute folder.');
  return {root, state, config: resolve(env.CRUCIBLE_INSTALL_CONFIG ?? env.CRUCIBLE_CONFIG ?? join(home, 'config.json')), prefix: resolve(prefix)};
}

function profileFor(system: InstallerSystem, paths: Destination, acceptMoved = false): Installation {
  const root = paths.root;
  const installed = readInstallation(root, {acceptMoved});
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

/** Linux names the commands without .exe. */
const cliFix = (system: InstallerSystem, text: string) => system.platform === 'win32' ? text : text.replaceAll('copilot.exe', 'copilot');

async function catalogs(system: InstallerSystem): Promise<Catalogs> {
  return Object.fromEntries(await Promise.all(CLI_BACKENDS.map(async cli => [cli, await system.catalog(cli)]))) as Catalogs;
}

function backendRows(system: InstallerSystem, bindings: Record<string, BackendBinding>, found: Partial<Catalogs>): Row[] {
  const rows = CLI_BACKENDS.filter(cli => Object.values(bindings).some(binding => binding.cli === cli)).flatMap(cli => {
    const catalog = found[cli];
    return [row(`${cli} CLI`, !!catalog?.present, catalog?.present ? 'Installed.' : cliFix(system, installs[cli])),
      row(`${cli} sign-in`, !!catalog?.signedIn, catalog?.signedIn ? 'Signed in.' : cliFix(system, signIn[cli]))];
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

const probe=(name:string,run:()=>boolean,success:string,missing:string,required=true)=>{
  try{return run()?row(name,true,success,required):row(name,false,missing,required);}
  catch(error){return failedCheck(name,error,required);}
};

function windowsRows(system: InstallerSystem, profile: Installation, nodeRow: Row, check: typeof probe): Row[] {
  let longPaths:Row;
  try{
    const warning=windowsLongPathWarning(system.platform,(exe,args)=>{
      const target=exe==='git'&&existsSync(profile.root)?profile.root:undefined;
      const result=system.run(exe,args,target);
      return result.ok?result.text:undefined;
    });
    longPaths=row('Git and Windows long paths',!warning,warning??'Both enabled.');
  }catch(error){longPaths=failedCheck('Git and Windows long paths',error);}
  const windows = system.windowsBuild >= 19045;
  return [
    row('Windows version', windows, windows ? `Build ${system.windowsBuild}.` : 'Use Windows 10 22H2 or newer. Run winver to check.'),
    nodeRow,
    check('Git',()=>system.run('git',['--version']).ok,'Installed.','Install Git for Windows and reopen the terminal.'),
    longPaths,
  ];
}

const unreachableNote = (service: string) => `${service} can't be reached right now, so the sign-in could not be checked. Check the connection and try again.`;

function azureRows(system: InstallerSystem, tracker: {organization: string; project: string}): Row[] {
  const cli = probe('Azure CLI', () => system.run('az', ['version']).ok, 'Installed.', 'Install Azure CLI (https://aka.ms/azure-cli) and reopen the terminal.');
  const extension = probe('Azure DevOps extension', () => cli.ok && system.run('az', ['extension', 'show', '--name', 'azure-devops']).ok,
    'Installed.', 'Run az extension add --name azure-devops.');
  let away = false;
  // One read of the project proves the sign-in, the organization and the project's name together.
  const signIn = probe('Azure DevOps sign-in', () => {
    if (!extension.ok) return false;
    const read = system.run('az', ['devops', 'project', 'show', '--project', tracker.project, '--org', tracker.organization, '--output', 'json']);
    away = !read.ok && serviceUnreachable(read.error??'');
    return read.ok;
  },
  `Signed in to ${tracker.organization}.`, `Run az login, or az devops login --org ${tracker.organization}, and check that the project ${tracker.project} exists. ` +
    'If AZURE_DEVOPS_EXT_PAT is set, az uses that token instead: it needs Project and Team (read) and must not have expired.');
  return [cli, extension, away ? {...signIn, note: unreachableNote('Azure DevOps')} : signIn];
}

/** Crucible needs git --no-lazy-fetch (Git 2.44), newer than what Ubuntu 24.04 ships. */
function linuxGitRow(system: InstallerSystem): Row {
  try {
    const result = system.run('git', ['--version']);
    const found = result.ok ? /\d+\.\d+(?:\.\d+)?/.exec(result.text)?.[0] : undefined;
    if (found && atLeast(found, '2.44')) return row('Git', true, found);
    return row('Git', false, `${found ? `Git ${found} is too old. ` : ''}Install Git 2.44 or newer. On Ubuntu run ` +
      'sudo add-apt-repository ppa:git-core/ppa && sudo apt update && sudo apt install git');
  } catch (error) { return failedCheck('Git', error); }
}

function baseRows(system: InstallerSystem, profile: Installation, bundled = profile.answers.Q3.mode === 'bundled', skipProbes = false): Row[] {
  const node = atLeast(system.nodeVersion, String(manifest.engines.node).replace(/^>=\s*/, ''));
  const nodeRow = row('Node.js', node, node ? system.nodeVersion : `Install Node.js ${manifest.engines.node} and reopen the terminal.`);
  const base = system.platform === 'win32' ? windowsRows(system, profile, nodeRow, probe) : [nodeRow, linuxGitRow(system)];
  if (skipProbes) return windowsAdmin(system, [...base, row('Docker, Compose, Herdr and GitHub probes', false,
    'These checks require live tools and services.', false)]);
  const docker=probe('Docker',()=>system.run('docker',['--version']).ok,'Installed.',
    (system.platform==='win32'?'Install Docker Desktop on a supported Windows client, or use Docker Engine in WSL2 with a Windows Docker CLI and DOCKER_HOST.':
      'Install Docker Engine (https://docs.docker.com/engine/install/).')+temporalAlternative,bundled);
  const compose=probe('Docker Compose',()=>system.run('docker',['compose','version']).ok,'Compose is available.',
    (system.platform==='win32'?'Install Docker Compose v2 for the Windows CLI with support for inline configs.':
      'Install the Docker Compose v2 plugin (package docker-compose-plugin, or docker-compose-v2 from Ubuntu) with support for inline configs.')+temporalAlternative,bundled);
  const engine=probe('Docker engine',()=>system.run('docker',['info']).ok,'Running.',dockerEngineFix(system)+temporalAlternative,bundled);
  const unattended=bundled&&engine.ok&&system.platform==='win32'?dockerDesktopRow(system):undefined;
  const hc=probe('Herdr',()=>system.run('hc',['--version']).ok,'Installed.',
    'Install Herdr Core and reopen the terminal. Set HERDR_CORE_PATH if installed elsewhere.');
  const running=probe('Herdr connection',()=>hc.ok&&system.run('hc',['ls','--json']).ok,'Running.',
    system.platform==='win32'?'Start Herdr and confirm hc ls --json works.':'Confirm that herdr-core ls --json works.');
  const tracker=setupTracker(profile.answers.Q11),github=tracker.type==='github',azure=tracker.type==='azure-devops';
  const gh=probe('GitHub CLI',()=>system.run('gh',['--version']).ok,'Installed.','Install GitHub CLI and reopen the terminal.',github);
  let away=false;
  const ghSignIn=probe('GitHub sign-in',()=>{
    if(!gh.ok)return false;
    if(system.run('gh',['auth','status','--hostname','github.com']).ok)return true;
    // Without a connection gh auth status calls a good token invalid. Any other command names the real cause.
    const read=system.run('gh',['api','rate_limit','--hostname','github.com']);
    away=!read.ok&&serviceUnreachable(read.error??'');
    return false;
  },'Signed in.','Run gh auth login --hostname github.com.',github);
  const ghAuth=away?{...ghSignIn,note:unreachableNote('GitHub')}:ghSignIn;
  const boards=azure?azureRows(system,tracker):[];
  return windowsAdmin(system, [...base,
    docker,compose,engine,...(unattended?[unattended]:[]),hc,running,gh,ghAuth,...boards,
  ]);
}

export const dockerDesktopSignIn = 'Docker Desktop starts only when you sign in to Windows, so after an unattended reboot ' +
  'the bundled Temporal server, and with it the dashboard, stays down until someone signs in. Run Docker Engine as a service that ' +
  'starts at boot (for example Docker Engine in WSL2), or run the local Temporal binary (temporal server start-dev) as a ' +
  'service and choose it as an existing Temporal server in setup.';

/** Bundled Temporal on Docker Desktop does not survive an unattended reboot. Inform; it is not a failure. */
function dockerDesktopRow(system: InstallerSystem): Row | undefined {
  let desktop: boolean;
  try {
    const info = system.run('docker', ['info', '--format', '{{.OperatingSystem}}']);
    desktop = info.ok && /docker desktop/i.test(info.text);
  } catch { return; }
  return desktop ? {...row('Docker start at boot', false, dockerDesktopSignIn, false), warning: true} : undefined;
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
    let busy:boolean;
    try{busy=await system.portBusy(port);}
    catch(error){return failedCheck(`${name} ${port}`,error,required);}
    const running = index === 2 ? matchesDashboard(health, profile) : installed;
    const ok = !busy || running;
    return row(`${name} ${port}`, ok, busy ? running ? 'Expected service is using this port.' :
      'Choose a different port or ask the owner of the listening process to free it.' : 'Available.');
  }));
}

function projectDefaults(answers: InstallAnswers): ProjectDefaults {
  return {parallelism: answers.Q7, review: {firstPassVerifiers: answers.Q8}, codebaseMemory: answers.Q10,
    tracker: setupTracker(answers.Q11)};
}

function savedConfig(profile: Installation): Record<string, unknown> {
  if (!existsSync(profile.config)) return {};
  try { return readJson(profile.config); }
  catch (error) { throw Error(`Cannot read ${profile.config}: ${configurationFileProblem(error, profile.config)}. Repair or move the file before running setup.`); }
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
    Q10: defaults?.codebaseMemory ?? saved.Q10, Q11: setupTrackerAnswer(defaults?.tracker)};
  } catch (error) { throw Error(`The global configuration is invalid: ${errorDetail(error).replace(/\.$/,'')}. Repair ${saved.Q2} settings before running setup.`); }
}

function configuration(previous: Record<string, unknown>, answers: InstallAnswers): Record<string, unknown> {
  const previousAccess = parseDashboardConfig(previous.dashboard);
  // Keep additional origins and logins when the owner accepts the displayed existing defaults.
  const sameAccess = answers.Q9.origin === previousAccess.origins[0] &&
    isDeepStrictEqual(answers.Q9.logins ?? [], previousAccess.tailscaleUsers);
  // Keep the queue scope and other tracker settings when the owner accepts the displayed tracker.
  const previousTracker = (previous.projectDefaults as ProjectDefaults | undefined)?.tracker;
  const keepTracker = previousTracker && (answers.Q11 || previousTracker.type === 'azure-devops') && setupTrackerAnswer(previousTracker) === (answers.Q11 || null);
  // Setup no longer asks for rulingReview (#970); an existing binding stays so start grants approved before keep their hash.
  const rulingReview = (previous.roles as Record<string, unknown> | undefined)?.rulingReview;
  return {...previous, version: 1, default: answers.Q4, roles: {...answers.Q5, ...(rulingReview ? {rulingReview} : {})},
    permissions: {...previous.permissions as object | undefined, yolo: answers.Q6},
    dashboard: sameAccess && previous.dashboard ? previous.dashboard :
      {origins: answers.Q9.origin ? [answers.Q9.origin] : [], tailscaleUsers: answers.Q9.logins ?? []},
    projectDefaults: {...projectDefaults(answers), ...(keepTracker ? {tracker: previousTracker} : {})}};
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

function autostartStates(profile: Installation, states: string[] = []) {
  return [...new Map([profile.state, ...knownInstallationStates(profile.root), ...states].map(state => [pathKey(state), state])).values()];
}

const unrecordedTaskNotice = (name: string) =>
  `Dashboard autostart task ${name} was left in place. This installation has no creation record for it.`;

/** A Linux account without a systemd user session and without units has no autostart to change. */
const autostartBlocked = (system: InstallerSystem, profile: Installation, state: string) =>
  !!sessionUnavailable(system) && !installationStateTask(profile, state);

function configureDashboardTask(system: InstallerSystem, profile: Installation, enable: boolean, strict = true, state = profile.state) {
  if (autostartBlocked(system, profile, state)) return {profile, result: undefined};
  const primary = samePath(profile.state, state);
  if (primary && enable && profile.answers.Q15 !== true) {
    profile = {...profile, answers: {...profile.answers, Q15: true}};
    saveProfile(profile);
  }
  const result = dashboardTask(system, profile, enable ? 'install' : 'remove', state);
  if (!enable && result.status === 'unrecorded')
    system.print(unrecordedTaskNotice(result.name));
  else if (result.status !== (enable ? 'correct' : 'missing')) {
    if (strict) throw Error(result.status === 'unrecorded' ? `${result.name} has no creation record for this installation.` :
      `The dashboard task ${result.name} points to another installation or state, or its ownership could not be verified.`);
    return {profile, result};
  }
  if (!primary) return {profile, result};
  const updated = {...profile, answers: {...profile.answers, Q15: enable},
    dashboardTask: result.status === 'correct' ? result.task : undefined};
  if (!isDeepStrictEqual(profile, updated)) saveProfile(updated);
  return {profile: updated, result};
}

function inspectAutostart(system: InstallerSystem, profile: Installation, fix: boolean, state: string) {
  const unavailable = sessionUnavailable(system);
  if (unavailable) return {status: 'unavailable' as const, required: false, note: unavailable};
  const managed = existsSync(installationFile(profile.root));
  // A pause switched autostart off. Repairing it here would start the dashboard again within five minutes (#1070).
  const paused = readFactoryPause(profile.state) ?? readFactoryPause(state);
  const repair = fix && !paused && managed && profile.answers.Q15 !== false;
  let observed: DashboardTaskResult;
  try { observed = repair ? configureDashboardTask(system, profile, true, false, state).result! : dashboardTask(system, profile, 'inspect', state); }
  catch (error) {
    return {status: 'unavailable' as const, required: repair, note: (error as Error).message};
  }
  const {status, name, changed} = observed;
  if (status === 'correct') return {status, name, changed, boot: observed.task.boot, interval: observed.task.interval,
    required: false, note: (system.platform === 'linux' && !observed.task.boot ?
      `${name} runs after you sign in and every 5 minutes. To start it at boot, run loginctl enable-linger ${userInfo().username}.` :
      `${name} runs ${observed.task.boot ? 'at system start and logon' : 'at logon (boot requires more rights)'} and every 5 minutes.`) +
      (observed.settingsNote ? ' ' + observed.settingsNote : '')};
  // Only what the pause switched off is explained by it; a task that was missing or foreign before still says so.
  if (paused?.autostart.includes(name) && profile.answers.Q15 !== false) return {status: 'paused' as const, name, required: false,
    note: 'Switched off by the pause until crucible resume.'};
  if (status === 'unrecorded') return {status, name, required: repair, note: `${name} has no creation record for this installation.`};
  if (status === 'mismatch') return {status, name, required: repair,
    note: `${name} points to another installation or state, or has different task settings.`};
  return {status, name, required: repair, note: profile.answers.Q15 === false ? 'Disabled in setup.' :
    managed ? `Missing. Run crucible doctor --fix --install "${profile.root}" to register it.` :
      'Missing. Use setup to register the installation and its task.'};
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

/** Linux: says so when the command folder is not on PATH, with what to do. */
function commandLocation(system: InstallerSystem, profile: Installation): string {
  const folder = commandFolder(profile.prefix, system.platform);
  if (system.platform === 'win32' || inside(profile.state, profile.prefix) || onPath(folder, system.env)) return folder;
  return `${folder} (not on your PATH: add export PATH="${folder}:$PATH" to ~/.profile and sign in again)`;
}

function verifyLocations(profile: Installation, platform: NodeJS.Platform) {
  const {root, state, prefix, config} = profile;
  // Linux: the prefix itself may hold the checkout (~/.local does); only the folders npm writes must stay apart from it.
  const commandRoots = platform === 'win32' ? [prefix] : [commandFolder(prefix, platform), moduleFolder(prefix, platform)];
  if (inside(root, state) || inside(state, root) || commandRoots.some(folder => inside(root, folder) || inside(folder, root)) ||
      inside(root, config) || samePath(state, config) || samePath(prefix, config) ||
      pathKey(dirname(installationFile(root))) !== join(pathKey(root), '.factory'))
    throw Error('Choose disjoint program and state folders and a command/configuration location outside the checkout.');
}

function checkoutPresent(path: string): boolean {
  if (!existsSync(join(path, '.git')) || !existsSync(join(path, 'src', 'cli.ts'))) return false;
  try { return ['crucible', 'herdr-factory'].includes(String(readJson(join(path, 'package.json')).name)); }
  catch { return false; }
}

const taskFix = (system: InstallerSystem) =>
  `Check network access to the public repository and ${system.platform === 'win32' ? 'Git for Windows' : 'Git'}, then run setup again.`;
function refuseCheckoutUsers(system: InstallerSystem, profile: Installation) {
  const users = system.checkoutUsers(profile);
  if (users.length) throw Error(`Setup cannot build in ${profile.root} while it is in use. Drain its goals and use update, or choose a separate checkout.\n${users.join('\n')}`);
}

/**
 * Setup run from a canary ref (npx "github:...#canary" setup) installs that canary's commit. Its channel is recorded
 * so doctor shows it and update follows canary releases (#864); a commit on the release branch stays on stable.
 */
function clonedChannel(system: InstallerSystem, root: string): ReleaseChannel {
  if (system.run('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/' + INSTALL_BRANCH], root).ok) return 'stable';
  return system.run('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/canary'], root).ok ? 'canary' : 'stable';
}

function provisionCheckout(system: InstallerSystem, profile: Installation, reuse: boolean) {
  const {root} = profile;
  if (!reuse) {
    if (existsSync(root)) throw Error('The checkout path appeared while setup was running. Choose a new path or explicitly authorize reuse.');
    mkdirSync(dirname(root), {recursive: true});
    const env = {GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never'};
    command(system, 'git', ['clone', '--branch', INSTALL_BRANCH, '--', releaseRepository, root], taskFix(system), undefined, env);
    const revision = packagedSourceCommit();
    if (revision) {
      command(system, 'git', ['fetch', '--no-tags', releaseRepository, revision], taskFix(system), root, env);
      command(system, 'git', ['checkout', '-B', INSTALL_BRANCH, revision], taskFix(system), root);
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
    if (command(system, 'docker', temporalComposeArgs(profile, ['ps', '--all', '--quiet']), dockerEngineFix(system), profile.root, inventory) ||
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
  if (existsSync(unfinishedTemporalUpdate(profile)))
    throw Error('An update of Temporal is running or was cut off, and starting the old server now could lose its newer data. If none is running, finish it with crucible update, then run setup again.');
  const env = temporalComposeEnvironment(profile, temporalCredential(system, profile));
  const fix = dockerEngineFix(system) + ' Check the selected Temporal ports. Leave any running deployment in place before retrying.';
  if (command(system, 'docker', temporalComposeArgs(profile, ['ps', '--status', 'running', '--quiet']), fix, profile.root, env))
    throw Error('This Temporal deployment is already running. Inspect its ports and wait for it to become healthy.');
  system.print('Starting the owned Temporal Compose project and waiting for health.');
  command(system, 'docker', temporalComposeArgs(profile, ['up', '--detach', '--wait', '--wait-timeout', '180', '--no-recreate', '--pull', 'missing']),
    fix, profile.root, env);
  return true;
}

/** How to start the server when it does not answer. Setup's own containers only need to be started; their data stays. */
function temporalStartFix(profile:Installation):string{
  const {answers,temporalProject}=profile;
  if(answers.Q3.mode!=='bundled'||!temporalProject)return 'Start the selected server or verify its address and firewall settings.';
  if(existsSync(unfinishedTemporalUpdate(profile)))
    return 'An update of Temporal is running or was cut off, and starting the old server now could lose its newer data. If none is running, finish it with crucible update.';
  return `Nothing answers at ${answers.Q3.address}. Start Docker, then run docker compose --project-name ${temporalProject} start. If it finds no containers, run crucible setup: the data is kept.`;
}

/** A resume that Temporal stopped says how to start it and still names the failure itself; any other failure stays as it is. */
export async function explainResumeFailure(system:Pick<InstallerSystem,'temporal'>,profile:Installation,error:unknown):Promise<never>{
  if((await system.temporal(profile.answers.Q3)).reachable)throw error;
  throw Error(`Temporal is not running${readFactoryPause(profile.state)?', so Crucible stays paused':''}. ${temporalStartFix(profile)} Then run crucible resume again. The resume stopped at: ${(error as Error).message}`,{cause:error});
}

function superagentSkillRow(system: InstallerSystem, profile: Installation, fix: boolean): Row {
  const name='Superagent skill';
  let copies: ReturnType<typeof checkSuperagentSkills>;
  try { copies=checkSuperagentSkills(profile.root,system.env,fix); }
  catch(error) { return {...row(name,false,`Could not read the bundled superagent skill. ${(error as Error).message}`,false),warning:true}; }
  if(!copies)return row(name,false,'This release has no bundled superagent skill.',false);
  if(!copies.length)return row(name,false,'If an agent operates Crucible, install the bundled Crucible skills.',false);
  const done=copies.every(copy=>copy.status==='current'||copy.status==='updated');
  const notes=copies.flatMap(copy=>{
    const {skill,status}=copy;
    const replace=`Run crucible superagent refresh-skill --tool ${copy.tool} to replace it and keep a sibling backup.`;
    switch(status){
      case 'current': return [];
      case 'updated': return [skillUpdateMessage(skill,copy.backup)];
      case 'missing': return [`${skill} is missing. Run crucible doctor --fix to install it.`];
      case 'stale': return [`${skill} matches its recorded release and is stale. Run crucible doctor --fix to refresh it.`];
      case 'modified': return [`${skill} has local edits. Kept the owner's copy. ${replace}`];
      case 'unrecorded': return [`${skill} has no recorded installation hash. Kept the existing copy. ${replace}`];
      case 'error': return [`Could not ${fix?'refresh':'inspect'} the superagent skill at ${skill}. ${copy.detail}`];
    }
  });
  return {...row(name,done,notes.join(' ')||'Superagent skill copies match this release.',false),warning:!done||undefined};
}

/**
 * The **Superagent listeners** doctor row and the health `doctor --json` reports (#72): every superagent is counted as the Superagent page
 * counts it. `goalsRunning` asks Temporal and is called only when no superagent is reachable and the check is not offline.
 */
export async function superagentListenerRow(state:string,goalsRunning:()=>Promise<boolean>,offline=false){
  const {superagents,reach,missed,active}=inspectWatchSuperagents(state);
    const listening=superagents.filter(superagent=>superagent.listening).length;
    // Reachable as the Superagent page decides it: a connected chat that reported no failed delivery, a listening session,
    // or automatic waking (#72). A connected chat sends no heartbeat, so heartbeats alone would call it silent.
    const reached=superagents.flatMap(({name})=>{const item=reach.get(name);return item?.reachable?[{name,item}]:[];});
    const reachable=reached.length;
    let activeGoals=active;
    if(superagents.length&&!reachable&&!offline){
      try{activeGoals=await goalsRunning();}
      catch{/* Use the last detector snapshot when Temporal is unavailable. */}
    }
    const required=superagents.length>0&&activeGoals,ok=!required||reachable>0;
    // Who paused each listener, so the owner sees a pause another superagent made (#691).
    const paused=superagents.flatMap(({name,pause})=>pause?[{name,by:pause.by,at:pause.at}]:[]);
    const pauses=paused.map(item=>` ${item.name} paused by ${item.by}${item.at?` at ${item.at}`:''}.`).join('');
    const counts=new Map<string,number>();
    for(const {name,item} of reached){
      const label=item.chatConnected?'chat connected':superagents.find(each=>each.name===name)?.listening?'listening':'wakes automatically';
      counts.set(label,(counts.get(label)??0)+1);
    }
    const how=[...counts].map(([label,count])=>counts.size===1?label:`${count} ${label}`).join(', ');
    // The fix for each superagent that cannot be reached, so a stalled goal names what to do (#72).
    const fixes=superagents.flatMap(({name,pause})=>{
      const item=reach.get(name);
      if(!item||item.reachable||pause)return [];
      return [item.chatUnreachable?` ${name}: its chat is unreachable. Reconnect it from the chat with crucible superagent connect --as ${name}.`
        :item.stuck?` ${name}: automatic waking is paused. Resume it with crucible superagent resume ${name}.`
        :` ${name}: no chat is connected and no listener is running. Connect a chat with crucible superagent connect --as ${name}, or run crucible watch wait --name ${name} --as ${name}.`];
    }).join('');
    // A subscribed event older than its pick-up time that a connected chat never got: the chat would wait for it forever (public #83).
    const missing=[...missed].map(([name,events])=>({name,events}));
    const missedNote=missing.map(({name,events})=>' '+chatMissedLine(name,events).replace(/^Superagent /,'')).join('');
    const listenerRow:Row&{check:string;paused?:{name:string;by:string;at:string|null}[];missed?:{name:string;event:string}[]}={...row('Superagent listeners',ok,(!superagents.length?'No superagents configured.':reachable
      ?`${reachable} of ${superagents.length} reachable (${how}).`:activeGoals
        ?'Goals are running and no superagent is reachable: none has a connected chat, a listening session or automatic waking.'+fixes
        :'No superagent is reachable. No active goals were found.'+fixes)+pauses+(paused.length?' Resume with crucible superagent resume <name>.':'')+missedNote,required),
      check:'superagent-listeners',...(paused.length?{paused}:{}),
      ...(missing.length?{missed:missing.flatMap(({name,events})=>events.map(event=>({name,event})))}:{}),
      warning:superagents.length>0&&!reachable||missing.length>0||undefined};
    return {row:listenerRow,health:{configured:superagents.length,listening,reachable,activeGoals}};
}

async function doctor(system: InstallerSystem, profile: Installation, opts: Pick<Options,'fix'|'deep'|'json'|'offline'> = {}): Promise<number> {
  let configValid = false;
  let driftDeclined = false;
  let bindings: Record<string, BackendBinding> = {};
  // --json keeps stdout for the report: offers print to stderr and are never asked.
  const offers = opts.json ? {...system, print: (line: string) => { process.stderr.write(maskedReport(line, system.env) + '\n'); }} : system;
  if (opts.fix) await offerHerdrCore(offers, {ask: !opts.json});
  const rows = baseRows(system, profile, undefined, opts.offline);
  const check=async <T>(name:string,run:()=>T|Promise<T>,fallback:T,required=true):Promise<T>=>{
    try{return await run();}
    catch(error){rows.push(failedCheck(name,error,required));return fallback;}
  };
  for(const warning of await check('State migration',()=>stateMigrationListingWarnings(system.env.LOCALAPPDATA!),[],false))
    rows.push({...row('State migration',false,warning,false),warning:true});
  let releases:ReturnType<typeof guardDenialsByRelease>=[];
  try{
    releases=guardDenialsByRelease([profile.state],readReleaseHistory(profile.state));
  }catch(error){rows.push(failedCheck('Guard history',error,false));}
  for(const release of releases)rows.push(row('Guard history',true,
    `${release.version??'Unknown version'} (${release.release}): ${release.observed} observed, ${release.enforced} enforced.`,false));
  if(system.platform==='win32')try{
    rows.push(row('Windows helper',true,system.nativeHelper(profile.root)));
  }catch(error){
    rows.push(row('Windows helper',false,(error as Error).message));
  }
  let workerRunning = false;
  const report = (details: Record<string,unknown> = {}) => {
    const paused = readFactoryPause(profile.state);
    // A 'pausing' record (failed or running pause) leaves the worker and dashboard up, so their failures still show.
    if (paused?.phase === 'paused') pausedDoctorRows(rows, paused, workerRunning);
    else if (paused) rows.unshift({...row('Crucible pause', false, 'The pause is not complete, so work can go on. Run crucible pause again, or crucible resume.', false), warning: true});
    if (!opts.json) return table(system, 'Crucible doctor', rows) ? 0 : 1;
    let ownerTokens:string[]|undefined;
    try{ownerTokens=nativeOwnerTokens(profile.state);}
    catch(error){rows.push(failedCheck('Report credential redaction',error));}
    const output=reportOutput(undefined,{ownerTokens});
    const ok=rows.every(item => item.ok || !item.required);
    system.print(output.json({ok, state: profile.state, ...details, readGuard:{releases},rows,
      checks: rows.map(entry => ({name: entry.name, status: rowStatus(entry), detail: entry.note, required: entry.required, details: entry.details}))}));
    return ok ? 0 : 1;
  };
  let configurationFailure:unknown;
  try {
    const config = readJson(profile.config);
    const layer = parseBackendLayer(config, 'global');
    if (config.permissions !== undefined) parsePermissions(config.permissions);
    parseDashboardConfig(config.dashboard);
    if (config.triage !== undefined) parseTriageSettings(config.triage);
    if (config.holds !== undefined) parseHoldSettings(config.holds);
    if (config.codebaseMemoryLimits !== undefined) parseCodebaseMemoryLimits(config.codebaseMemoryLimits);
    if (config.usageReport !== undefined) parseUsageReport(config.usageReport);
    const defaults = config.projectDefaults as ProjectDefaults | undefined;
    if (defaults) {
      parseParallelism(defaults.parallelism);
      parseTrackerConfig(defaults.tracker);
      if (typeof defaults.codebaseMemory !== 'boolean' || ![1, 2, 3].includes(defaults.review?.firstPassVerifiers))
        throw Error('Invalid project defaults for codebase memory or first-pass Verifiers.');
    }
    const resolved = resolveBackendConfiguration(config.default || config.roles ? layer : undefined, undefined).configuration;
    // Only goals started before 1.4.3 use a rulingReview binding (#970), so doctor no longer checks one.
    const {rulingReview: _, ...activeRoles} = resolved?.roles ?? {};
    bindings = resolved ? {...activeRoles, triage: triageBindings(resolved).triage} : effectiveRoles(profile.answers);
    if (defaults?.tracker.type === 'github' && !profile.answers.Q11)
      for (const entry of rows.filter(item => item.name.startsWith('GitHub'))) entry.required = true;
    configValid = true;
  } catch(error) { configurationFailure=error; }
  const writable = await check('State writable',()=>stateWritable(profile.state),false);
  const configNote=configurationFailure instanceof ConfigurationFileError?`The configuration is invalid: ${configurationFileProblem(configurationFailure,profile.config)}.`:
    configurationFailure!==undefined?errorDetail(configurationFailure):'The configuration is invalid.';
  rows.push(row('Configuration',configValid,configValid?profile.config:`${configNote} Run setup or repair ${profile.config}.`));
  rows.push(row('State writable', writable, writable ? profile.state : `Grant your ${system.platform === 'win32' ? 'Windows account' : 'user'} write access to ${profile.state}, or run setup.`));
  const credentials = dashboardCredentials(profile.state, system.env.LOCALAPPDATA);
  let knownStates=[profile.state];
  try{
    knownStates=[...new Set([...knownStates,...knownInstallationStates(profile.root)])];
    for(const note of inspectDashboardRuntimes(system.env.LOCALAPPDATA!,knownStates))
      rows.push({...row('Dashboard runtime',false,note,false),warning:true});
  }catch(error){
    rows.push({...row('Dashboard runtime',false,`Could not inspect runtime folders. ${(error as Error).message}`,false),warning:true});
  }
  try{
    const {installedCodebaseMemory,inspectCodebaseMemoryGraphs,pruneCodebaseMemoryGraphs}=await import('../memory/codebase-memory.ts');
    const memory=await installedCodebaseMemory(system.env.LOCALAPPDATA);
    if(memory){
      const env={...process.env,...system.env};
      let graphs=await inspectCodebaseMemoryGraphs(memory.executable,knownStates,env);
      let repaired='';
      if(opts.fix&&graphs.orphans.length){
        const pruned=await pruneCodebaseMemoryGraphs(memory.executable,knownStates,env);
        repaired=` Removed ${pruned.deleted.length} orphaned graph${pruned.deleted.length===1?'':'s'}${pruned.failed.length?`, ${pruned.failed.length} could not be removed`:''}.`;
        graphs=pruned.report;
      }
      const megabytes=(bytes:number)=>(bytes/1048576).toFixed(1)+' MB';
      const note=`${graphs.total} stored graph${graphs.total===1?'':'s'} (${megabytes(graphs.bytes)}); ${graphs.orphans.length} orphaned (${megabytes(graphs.orphanBytes)}).`;
      rows.push(graphs.orphans.length&&!repaired?{...row('Codebase Memory graphs',false,note+' Run crucible doctor --fix or crucible cleanup to remove the orphans.',false),warning:true}
        :row('Codebase Memory graphs',true,note+repaired,false));
    }
  }catch(error){
    rows.push({...row('Codebase Memory graphs',false,`Could not list stored graphs. ${errorDetail(error)}`,false),warning:true});
  }
  try{
    const {recentGraphUse,graphUseNote}=await import('../memory/codebase-memory-unused.ts');
    for(const state of knownStates){
      const report=recentGraphUse(state);
      if(!report)continue;
      const {warning,note}=graphUseNote(report);
      rows.push(warning?{...row('Codebase Memory use',false,state+' — '+note,false),warning:true}:row('Codebase Memory use',true,state+' — '+note,false));
    }
  }catch(error){
    rows.push({...row('Codebase Memory use',false,`Could not read recent worker graph use. ${errorDetail(error)}`,false),warning:true});
  }
  for(const state of knownStates){
    const database=join(state,'factory.sqlite');
    if(!existsSync(database))continue;
    const env={...process.env,...system.env};
    try{
      const store=new FactoryStore(database,{readOnly:true});
      try{
        const owner=store.runnerIsAlive()?store.runnerOwner():undefined;
        const mismatch=owner&&await check('Worker launch environment',()=>nativeLaunchMismatch(owner,system.env),undefined,false);
        if(mismatch)rows.push({...row('Worker launch environment',false,state+' — '+mismatch,false),warning:true});
        const {smallRepositoryReason}=await import('../memory/codebase-memory-limits.ts');
        const minTrackedFiles=resolveCodebaseMemoryLimits(system.env.LOCALAPPDATA).minTrackedFiles;
        for(const project of store.projects())if(project.codebaseMemory!==false){
          const small=await smallRepositoryReason(project.repo,minTrackedFiles).catch(()=>undefined);
          if(small)rows.push({...row('Codebase Memory index',true,`${project.id} — skipped: ${small}; workers read source with shell tools.`,false),info:true});
        }
        const {auditConsistency}=await import('./consistency-audit.ts');
        const {findings,unavailable}=await auditConsistency(store,{address:profile.answers.Q3.address,env,offline:opts.offline});
        for(const note of unavailable)rows.push({...row('Consistency audit',false,note,false),warning:true});
        const repairs=findings.filter(finding=>finding.repair);
        let approved=false;
        if(opts.fix&&repairs.length){
          const prompt=repairs.map(finding=>finding.line).join('\n')+'\nApply these consistency repairs? [no]';
          approved=confirm(await system.ask(prompt).catch(()=>''));
          driftDeclined||=!approved&&samePath(state,profile.state);
        }
        for(const finding of findings){
          let repaired=false,note=finding.line;
          if(approved&&finding.repair)try{
            repaired=await finding.repair();
            note+=repaired?' Repaired.':' The record changed before repair.';
          }catch(error){note+=' Repair failed. '+errorDetail(error);}
          rows.push({...row('Consistency audit',repaired,note,false),warning:repaired?undefined:true});
        }
      }finally{store.close();}
    }catch(error){rows.push(failedCheck('Consistency audit',error,false));}
    try{
      const store=new FactoryStore(database,{readOnly:!opts.fix||opts.offline});
      try{
        for(const {request,destination} of store.pendingCiBranches()){
          if(request.check.export)continue;
          rows.push({...row('Hosted CI cleanup',false,`Temporary branch ${ciBranch(request.check,request.identity)} on ${destination.repository} `+
            `(saved Git remote ${request.check.remote}) `+
            'is awaiting removal. The repository owner can remove it. The account Crucible pushes with needs the right to delete such branches: '+
            (request.check.provider==='azure-pipelines'?'in Azure Repos it is "Force push (rewrite history, delete branches)".':'a GitHub ruleset or branch protection can refuse it.'),false),warning:true});
        }
        if(!opts.offline)for(const note of await system.inspectCiExports(
          store,!!opts.fix,AbortSignal.timeout(60_000),env,false,{preserveEnded:true})){
          rows.push({...row('Hosted CI cleanup',false,note,false),warning:true});
        }
      }finally{store.close();}
    }catch(error){
      rows.push({...row('Hosted CI cleanup',false,`Could not inspect pending removals in ${state}. ${(error as Error).message}`,false),warning:true});
    }
  }
  try{
    const notes:string[]=[];
    const leftovers=describeTestServices(await system.testLeftovers(note=>notes.push(note)));
    if(leftovers.length)notes.unshift(leftovers.join(', ')+'. From a Crucible checkout run node test/run-tests.ts --reap.');
    if(notes.length)rows.push({...row('Leftover test services',false,notes.join(' '),false),warning:true});
  }catch(error){
    rows.push({...row('Leftover test services',false,`Could not inspect test services. ${(error as Error).message}`,false),warning:true});
  }
  const cleanupCommand='Run crucible cleanup --scratch to free eligible test scratch.';
  await check('Test scratch',async()=>{
    const notes:string[]=[];
    const bytes=await testScratchBytes(scratchRegistries(process.cwd(),system.env),note=>notes.push(note));
    const detail=`${formatDiskBytes(bytes)} in test scratch. ${cleanupCommand}`;
    rows.push(notes.length
      ? {...row('Test scratch',false,`At least ${detail} Some scratch could not be measured. ${notes.join(' ')}`,false),warning:true}
      : {...row('Test scratch',true,detail,false),info:true});
  },undefined,false);
  const diskWarning=await check('Disk warning threshold',()=>scratchDiskWarning(system.env),5_000_000_000n,false);
  for(const [name,path] of [['State volume',profile.state],['Temp volume',scratchTemp(system.env)]] as const){
    await check(name,()=>{
      let existing=resolve(path);
      while(!existsSync(existing)&&dirname(existing)!==existing)existing=dirname(existing);
      const available=system.freeDisk(existing),low=available<diskWarning;
      const detail=`${formatDiskBytes(available)} free for ${path}.`;
      rows.push(low ? {...row(name,false,`${detail} Below ${formatDiskBytes(diskWarning)}. ${cleanupCommand}`,false),warning:true}
        : {...row(name,true,detail,false),info:true});
    },undefined,false);
  }
  let notifications:ReturnType<typeof inspectOwnerNotifications>|null=null;
  let notificationError:string|undefined;
  try{notifications=inspectOwnerNotifications(credentials);}catch(error){notificationError=String(error);}
  const delivery=notifications?.lastDelivery;
  const devices=notifications?.devices??[];
  const deviceNames=devices.length?` (${devices.map(device=>device.label).join(', ')})`:'';
  const dropped=notifications?.dropped?` Dropped ${notifications.dropped} expired wakes.`:'';
  const detail=notifications?`${devices.length} subscribed ${devices.length===1?'device':'devices'}${deviceNames}. Last delivery ${delivery?
    `${delivery.status}${delivery.code?` (HTTP ${delivery.code})`:''} at ${delivery.at}`:'has not run yet'}.${dropped}`:
    `Notification settings are unreadable.${notificationError?' '+notificationError:''}`;
  rows.push({...row('Owner notifications',!!notifications&&(!delivery||delivery.status==='accepted'),detail,false),warning:delivery||!notifications?true:undefined});
  let superagentHealth: {configured:number;listening:number;reachable:number;activeGoals:boolean}|undefined;
  try{
    const found=await superagentListenerRow(profile.state,async()=>(await system.active(profile,[profile.state])).length>0,!!opts.offline);
    superagentHealth=found.health;
    rows.push(found.row);
    // With no subscribed device, a superagent's escalation reaches the owner only in that superagent's own chat (public #59).
    if(found.health.configured&&notifications&&!devices.length)
      rows.push({...row('Owner channel',false,'No subscribed device: an escalation from a superagent reaches the owner only as a message in that superagent\'s own chat. Enable Notifications in the signed-in dashboard.',false),warning:true,check:'owner-channel'});
  }catch(error){rows.push({...failedCheck('Superagent listeners',error,false),check:'superagent-listeners'});}
  rows.push({...superagentSkillRow(system,profile,!!opts.fix),check:'superagent-skill'});
  const projectRoot = await check('Project Git checkout',()=>system.run('git',['rev-parse','--show-toplevel']),{ok:false,text:''});
  const projectContext=projectRoot.ok&&projectRoot.text?await check('Contract coverage',async()=>{
    const state=stateOverride(system.env)??await repositoryState(projectRoot.text,profile.state);
    return {state,selection:selectProject(state,registeredProjects(state),projectRoot.text)};
  },undefined,false):undefined;
  const projectFile=projectContext?.selection.file;
  if(projectFile){
    try{
      const config=readJson(projectFile);
      const project=projectSetupConfiguration(projectFile,config);
      const findings=projectSetupFindings(project,await projectSetupFiles(project.repo,system.env));
      for(const finding of findings)rows.push({...row('Project setup',false,finding.line,false),warning:true});
    }catch{/* The project configuration command reports malformed files. */}
    await check('Project check dependencies',()=>{
      for(const warning of projectCheckWarnings(projectFile,readJson(projectFile)))
        rows.push({...row('Project check dependencies',false,warning,false),warning:true});
    },undefined,false);
  }
  if (projectContext) {
    await check('Contract coverage',()=>{
      const {summary}=projectContractStatus(projectContext.state,projectContext.selection);
      rows.push({...row('Contract coverage',true,summary,false),info:true});
    },undefined,false);
  }
  if(projectFile)await check('Environments',async()=>{
    const declared=readJson(projectFile).environments;
    if(declared===undefined)return;
    for(const entry of await environmentDoctorRows(parseEnvironments(declared),projectContext?.selection.repo??projectRoot.text,{offline:!!opts.offline,env:system.env}))
      rows.push({...row(entry.name,entry.ok,entry.note,false),...(entry.warning?{warning:true}:{}),...(entry.info?{info:true}:{})});
  },undefined,false);
  if (opts.offline) {
    rows.push(row('Runtime checks', false,
      'Temporal, agent sign-in and model support, workers, dashboards and command links require a provisioned installation.', false));
    return report({notifications,superagents:superagentHealth});
  }
  const configuredPort = profile.answers.Q9.port;
  let dashboardPort = readDashboardRecord(credentials)?.port ?? configuredPort;
  let [health, temporal, found] = await Promise.all([
    check('Dashboard health',()=>system.health(dashboardPort),undefined),
    check('Temporal connection',()=>system.temporal(profile.answers.Q3),{reachable:false,namespace:false}),
    Promise.all([...new Set(Object.values(bindings).map(binding => binding.cli))].map(async cli =>
      [cli,await check(`${cli} catalog`,()=>system.catalog(cli),{present:false,signedIn:false,models:[]})] as const)),
  ]);
  if (dashboardPort!==configuredPort&&!matchesDashboard(health,profile)) {
    const configuredHealth = await check('Configured dashboard health',()=>system.health(configuredPort),undefined);
    if (matchesDashboard(configuredHealth,profile)) {
      dashboardPort = configuredPort;
      health = configuredHealth;
    }
  }
  rows.push(...await portRows(system,profile,temporal.reachable,health,dashboardPort));
  if (opts.fix && profile.answers.Q3.mode === 'existing' && !temporal.reachable)
    await offerTemporalCli(offers, profile.answers.Q3, profile.state, {ask: !opts.json});
  rows.push(row('Temporal server', temporal.reachable, temporal.reachable ? profile.answers.Q3.address :
    temporalStartFix(profile)));
  rows.push(row('Temporal namespace', temporal.namespace, temporal.namespace ? profile.answers.Q3.namespace :
    `Start the bundled service or ask the server owner to create namespace ${profile.answers.Q3.namespace}.`));
  const backend = backendRows(system, bindings, Object.fromEntries(found));
  rows.push(...backend);
  const worker=await check('Worker inspection',()=>system.worker(profile),{running:false,canStart:false});
  workerRunning = worker.running;
  const canStart = worker.canStart && temporal.namespace && configValid && writable && backend.every(item => item.ok) &&
    rows.filter(item => item.name.startsWith('Herdr')).every(item => item.ok);
  let fixed = true;
  // During a pause the worker stays off too, until crucible resume.
  const pauseRecord = readFactoryPause(profile.state);
  const repairWorker = opts.fix && !driftDeclined && worker.intake && !pauseRecord;
  if (repairWorker && canStart && !worker.running) {
    fixed=await check('Worker repair',()=>system.fixWorker(profile,true),false);
  }
  rows.push(row('Worker', worker.running || canStart&&fixed, worker.detail ?? (worker.running ? 'The matching worker is running.' : pauseRecord && canStart ?
    'Off while Crucible is paused. It starts with crucible resume.' : canStart ?
    !fixed ? 'The worker could not start. Inspect worker.log and the selected project route.' :
    repairWorker ? 'Started the worker for the selected state.' : 'Ready to start at intake. A new state needs its first project route.' :
    'Verify the worker build, installed dependencies and Temporal.')));
  const workerLog=readWorkerLog(profile.state);
  const lastExit=lastWorkerExit(workerLog.events);
  rows.push(workerLog.reason&&!(workerLog.absent&&!worker.running)
    ? {...row('Worker log',false,'worker log unreadable: '+workerLog.reason,false),warning:true}
    : row('Worker log',!!lastExit,lastExit??'No worker exit is recorded.',false));
  const serving = !!health && samePath(health.state, profile.state);
  const match = matchesDashboard(health, profile);
  const link = await check('Both command links',()=>commandLinksMatch(system,profile),undefined);
  if (opts.fix && !existsSync(installationFile(profile.root)) && link && configValid && writable &&
      checkoutPresent(profile.root) && existsSync(join(profile.state, 'factory.sqlite'))) {
    await check('Installation profile repair',()=>{
      verifyLocations(profile, system.platform);
      const answers = applyCurrent(savedConfig(profile), profile.answers);
      const updated = {...profile, answers: {...answers, Q15: true, Q9: {...answers.Q9, port: dashboardPort}},
        dashboardInstance: match ? health?.instance : undefined};
      saveProfile(updated, true);
      profile = updated;
      registerInstallation(system.env.LOCALAPPDATA!, profile.root);
    },undefined);
  }
  const started = !!profile.dashboardInstance || existsSync(dashboardRecordFile(credentials)) ||
    existsSync(join(profile.state,'dashboard','dashboard.log'));
  const url = ownerOrigin(profile.state, dashboardPort) + '/';
  rows.push({...row('Dashboard', serving, match ? url : serving ? `Another installation is serving this state at ${url}.` :
    `No dashboard is serving this state. Run crucible dashboard --no-open --state "${profile.state}".`, started), warning: true});
  const repairStates = opts.fix && profile.answers.Q15 !== false && existsSync(installationFile(profile.root))
    ? await check('Installation states',()=>system.knownStates(profile),[]) : [];
  const autostartChecks = (sessionUnavailable(system) ? [profile.state] : autostartStates(profile, repairStates)).map(state => {
    const {required, note, ...result} = inspectAutostart(system, profile, !!opts.fix, state);
    const label = samePath(state, profile.state) ? 'Dashboard autostart' : `Dashboard autostart (${state})`;
    rows.push({...row(label, result.status === 'correct' && result.boot!, note, required), warning: true});
    return {...result, detail: note};
  });
  const release=activeRelease(profile.state,profile.state);
  const version=release?.version??readPackageVersion(profile.root);
  rows.push(row('Release',!!(version??release),version||release
    ? formatVersion(version,release?.commit,release?.activatedAt) : 'Installed version unavailable.',false));
  const channel = release?.channel??profile.channel??'stable';
  rows.push(row('Release channel',true,channel,false));
  const notice = await check('Release updates',()=>readInstallation(profile.root) || release?.channel
    ? system.releaseNotice(profile.root,version,channel,profile.checkForUpdates!==false) : {status:'unavailable'} as const,undefined);
  if(notice)rows.push(notice.status==='available' ?
    {...row('Release updates',true,'Update available · '+notice.version+'. Run crucible update --check.',false),
      availableVersion:notice.version,info:true} :
    row('Release updates',notice.status==='current',({
      current:'Already on the latest version.',
      disabled:'Automatic release checks are off.',
      unavailable:'No release check is available for this channel today.',
      checking:'A release check is in progress.',
    })[notice.status],false));
  const checks = await check('CHANGELOG.md',()=>new Set(releaseNotes(readChangelog(profile.root)??readChangelog()??[],
    version,'0.0.0',true).sections.flatMap(section=>section.actions.map(action=>action.check))),undefined);
  const watchers=await check('Watchers',()=>inspectWatchQueue(profile.state),undefined,false);
  const names=watchers?.names;
  if(names)rows.push(row('Watchers',true,`${names.length} listener(s)${names.length?' · '+names.join(', '):''}`,false));
  if (checks?.has('watcher-registration'))
    rows.push({...row('Listener',!!names?.length,names?.length ? 'Done. A listener is registered.' :
      names ? 'Not done. Use crucible watch register if you want wake-ups.' : 'The watcher queue could not be checked.',false),
      check:'watcher-registration'});
  const detector=serving&&watchers?.detector===true;
  rows.push({...row('Watcher detector',detector,detector?'Running in the dashboard.' :
    serving?'Offline for this state. No recent detector heartbeat.':'Offline for this state. Watcher events are not being detected.',
    false), warning: true});
  if(link!==undefined)rows.push(row('Both command links', link, link ? commandLocation(system, profile) : 'Link this installation with setup. For separate installations use the printed full command path.'));
  if (projectFile) {
    await check('Project steering documents',()=>{
      const missing = projectSteeringNotice(projectRoot.text);
      rows.push(checks?.has('steering-documents') ?
        {...row('Project steering documents',!missing,missing?'Not done. '+missing:'Done. All steering documents are present.',false),
          warning:true,check:'steering-documents'} :
        {...row('Project steering documents',true,missing??'All steering documents are present.'),info:true});
    },undefined,false);
  }
  if (opts.deep) {
    for (const [role, binding] of Object.entries(bindings)) {
      const verified = backend.every(item => item.ok) && await check(`${role} inference`,()=>system.deep(binding),false);
      rows.push(row(`${role} inference`, verified, verified ? 'The configured agent answered.' :
        'Verify the model, effort and provider account, then retry doctor --deep.'));
    }
  }
  return report({
    dashboard: serving ? {status: 'serving', url, root: health?.root} : {status: 'offline', port: dashboardPort},
    autostart: autostartChecks[0],
    notifications,
    superagents:superagentHealth,
  });
}

async function namedStates(profile: Installation, system: InstallerSystem, supplied: string[] = [], forUpdate = false): Promise<string[]> {
  if (forUpdate) checkReleaseLocations(profile.root, [profile.state, ...supplied]);
  const found = await system.knownStates(profile, forUpdate);
  if (forUpdate) checkReleaseLocations(profile.root, found);
  const states = [profile.state, ...found, ...supplied];
  return [...new Map(states.map(state => [pathKey(state), canonicalPath(state)])).values()];
}

async function refuseActive(system: InstallerSystem, profile: Installation, states: string[]) {
  const active = await system.active(profile, states);
  if (active.length) throw Error('Drain these goals before continuing:\n' + active.map(goal =>
    `${goal.title ? goal.title + ' ' : ''}${goal.workflowId} in ${goal.state}`).join('\n'));
}

function checkBackupSpace(system: InstallerSystem, states: string[]): string[] {
  const sources: string[] = [];
  const volumes = new Map<bigint, {directory: string; bytes: bigint}>();
  for (const state of states) {
    const backups = releaseBackupDirectory(state);
    const target = statSync(backups, {bigint: true, throwIfNoEntry: false});
    if (target && !target.isDirectory()) throw Error(`The database backups folder at ${backups} must be a directory.`);
    for (const source of releaseDatabasePaths(state)) {
      const info = statSync(source, {bigint: true, throwIfNoEntry: false});
      if (!info) continue;
      if (!info.isFile()) throw Error(`The SQLite database at ${source} is unavailable for backup.`);
      const device = target?.dev ?? statSync(state, {bigint: true}).dev;
      const volume = volumes.get(device) ?? {directory:target ? backups : state, bytes: 0n};
      volume.bytes += info.size + (statSync(source + '-wal', {bigint: true, throwIfNoEntry: false})?.size ?? 0n);
      volumes.set(device, volume);
      sources.push(source);
    }
  }
  for (const {directory, bytes} of volumes.values()) {
    const available = system.freeDisk(directory);
    if (available < bytes)
      throw Error(`Insufficient free disk space for SQLite backups on the volume for ${directory} (${bytes} bytes needed, ${available} available).`);
  }
  return sources;
}

async function refreshUpdatedInstallation(system: InstallerSystem, profile: Installation, states: string[], repairLink: boolean, channel?: ReleaseChannel) {
  if (repairLink) repairMovedCommandLink(system, profile);
  refreshInstalledSuperagentSkills(profile.root,system.env,system.print);
  refreshCouncilView(profile.root,system.env,system.print);
  const installed = readInstallation(profile.root, {acceptMoved: true});
  if (!installed) return;
  const health = await system.health(installed.answers.Q9.port);
  const refreshed = {...installed, channel: channel ?? installed.channel,
    dashboardInstance: matchesDashboard(health, installed) ? health?.instance : undefined};
  saveProfile(refreshed);
  registerInstallation(system.env.LOCALAPPDATA!, refreshed.root);
  const autostart = refreshed.answers.Q15 !== false && (refreshed.answers.Q15 || refreshed.dashboardTask);
  const unavailable = autostart ? sessionUnavailable(system) : undefined;
  if (readFactoryPause(refreshed.state)) system.print('Crucible is paused; autostart stays disabled until crucible resume.');
  else if (unavailable) system.print(unavailable);
  else if (autostart)
    for (const state of autostartStates(refreshed, states)) {
      const {result} = configureDashboardTask(system, refreshed, true, true, state);
      if (result?.changed) system.print(`Updated dashboard autostart task ${result.name}.`);
    }
  for (const state of autostartStates(refreshed, states).filter(state => trayInstalled(system, state)))
    try { turnTrayOn(system, state, refreshed.root); }
    catch (error) { system.print(`The tray icon could not be updated. ${errorDetail(error)} Run crucible tray on to try again.`); }
}

/** Brings Temporal, Codebase Memory and Herdr up to the versions that the installed release was tested with. */
async function bringToolsUpToDate(system: InstallerSystem, root: string, states: string[], commit: string, opts: Options): Promise<ToolOutcome[]> {
  const profile = readInstallation(root, {acceptMoved: true});
  if (!profile) return [];
  const tools = await system.toolUpdates(profile, commit);
  if (!tools.length) return [];
  const host = factoryHost(system, profile, states);
  // A pause of the owner's own stays: nothing runs then, and only they end it.
  const pausedByOwner = !!readFactoryPause(profile.state);
  const stopBeat = system.heartbeat?.(`updating ${tools.map(tool => tool.name).join(', ')}`, !!opts.json);
  try {
    return await updateTools({
      print: system.print,
      move: tool => system.moveTool(profile, tool),
      download: image => system.run('docker', ['pull', '--quiet', image], profile.root),
      working: () => states.some(state => {
        try { return system.worker({...profile, state}).running; } catch { return true; }
      }),
      pause: () => pauseFactory(host, {timeoutMs: factoryTimeoutMs}),
      resume: async () => { if (!pausedByOwner) await resumeFactory(factoryHost(system, profile, states)); },
      temporalAnswers: async () => (await system.temporal(profile.answers.Q3)).namespace,
    }, tools);
  } finally { stopBeat?.(); }
}

async function update(system: InstallerSystem, profile: Installation, opts: Options): Promise<number> {
  const managed = existsSync(installationFile(profile.root));
  if (!managed && !checkoutPresent(profile.root))
    throw Error('Select the existing Crucible checkout with CRUCIBLE_INSTALL_ROOT, or choose setup --separate.');
  const installationStates = (forUpdate = false) => namedStates(profile, system,
    [stateOverride(system.env) ?? profile.state, ...(opts.state ?? [])], forUpdate);
  const output = system.print;
  const report = (data: object, text: string) => output(opts.json ? reportOutput().json(data,2) : text);
  if (opts['list-states']) {
    const states = await installationStates();
    report({states}, states.join('\n'));
    return 0;
  }
  const states = opts.check ? [] : await installationStates(true);
  const installedHead = () => command(system,'git',['rev-parse','HEAD'],'Run update against the installed Git checkout.',profile.root);
  const before = opts.check ? undefined : installedHead();
  const previousRelease = activeRelease(profile.state, profile.state);
  const previousVersion = previousRelease?.version ?? readPackageVersion(profile.root);
  const previousChannel = previousRelease?.channel ?? profile.channel ?? 'stable';
  const channel = opts.channel ?? previousChannel;
  const selected = releaseVersion(opts.release ?? await system.latestRelease(channel));
  if (!selected) throw Error(`The public ${channel} release has an invalid version tag.`);
  if (selected.channel !== channel)
    throw Error(`${selected.tag} is a ${selected.channel} release. Use --channel ${selected.channel} to switch channels.`);
  const {version, tag} = selected;
  const transition = (previousVersion ?? 'Unknown version')+' -> '+version;
  const ref = 'refs/tags/'+tag;
  const gitEnv = {GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never'};
  let published: string|undefined;
  const publishedCommit = () => {
    if (published) return published;
    const tags = command(system, 'git', ['ls-remote', '--exit-code', releaseRepository, ref, ref+'^{}'],
      `Could not find published tag ${tag}. Check its name and access to the public repository.`, profile.root, gitEnv);
    const objects = new Map(tags.split(/\r?\n/).map(line => {
      const [id, name] = line.split('\t');
      return [name, id];
    }));
    const commit = objects.get(ref+'^{}') ?? objects.get(ref);
    if (!commit || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(commit)) throw Error(`The public tag ${tag} has no commit.`);
    return published = commit;
  };
  const current = previousVersion === version && previousChannel === channel &&
    (before??installedHead())===publishedCommit();
  const plan = {status:current?'current':'available',currentVersion:previousVersion??null,currentChannel:previousChannel,version,channel,tag};
  const currentMessage = opts.release ? `Crucible is already on ${version} (${channel}).` :
    `Crucible is already on the latest version for ${channel} (${version}).`;
  if (opts.check) {
    if (opts.release) publishedCommit();
    report(plan, current ? currentMessage : `${transition} (${channel})`);
    return 0;
  }
  if (managed) verifyLocations(profile, system.platform);
  const previous = previousRoot(system, profile);
  const moved = !!previous && !samePath(previous, profile.root);
  const currentInPlace = current && !opts.release && !moved;
  // Crucible itself is current by then, so a tool that stays behind is told but fails nothing; only a stopped Temporal does.
  const withTools = async (commit: string, data: object, text: string) => {
    let tools: ToolOutcome[] = [], failure = '';
    const toStdout = system.print;
    if (opts.json) system.print = system.progress;
    try { tools = await bringToolsUpToDate(system, profile.root, states, commit, opts); }
    catch (error) { failure = `Crucible is installed, but updating its tools stopped: ${errorDetail(error)} Run crucible resume if Crucible is paused, then crucible update again.`; }
    system.print = toStdout;
    if (tools.some(tool => tool.status === 'down'))
      failure = 'Temporal does not answer, so Crucible stays paused. Follow the message above, run crucible update again, then crucible resume.';
    report({...data, ...(tools.length ? {tools} : {}), ...(failure ? {failure} : {})},
      [text, ...tools.map(tool => tool.status === 'updated' ? `${tool.name} ${tool.from} -> ${tool.to}.` : `${tool.name} stays at ${tool.from}: ${tool.detail}`), failure].filter(Boolean).join('\n'));
    return failure ? 1 : 0;
  };
  /** What a dry run says about the tools. */
  const reportWithPlannedTools = async (commit: string, data: object, text: string) => {
    const tools = managed ? await system.toolUpdates(profile, commit) : [];
    report({...data, ...(tools.length ? {tools: tools.map(({name, from, to, refused}) => ({name, from, to, status: refused ? 'left' : 'planned', ...(refused ? {detail: refused} : {})}))} : {})},
      text + tools.map(tool => tool.refused ? ` ${tool.name} would stay at ${tool.from}: ${tool.refused}` : ` It would also update ${tool.name} ${tool.from} -> ${tool.to}.`).join(''));
    return 0;
  };
  // A Temporal update that was cut off comes first: without its server not even the running goals can be read.
  if (managed && !opts.check && !opts['dry-run'] && before && existsSync(unfinishedTemporalUpdate(profile))) {
    const toStdout = system.print;
    if (opts.json) system.print = system.progress;
    const [cutOff] = (await bringToolsUpToDate(system, profile.root, states, before, opts)).filter(tool => tool.name === 'Temporal');
    system.print = toStdout;
    if (cutOff?.status === 'down') throw Error(`An earlier update of Temporal was cut off and could not be finished. ${cutOff.detail}`);
  }
  if (currentInPlace && before && (previousRelease?.commit !== before || !commandLinksMatch(system, profile))) {
    if (opts['dry-run']) return await reportWithPlannedTools(before, plan, currentMessage);
    return withTools(before, plan, currentMessage);
  }
  // Every check runs before anything changes, and all blockers are reported together with their fixes (#872).
  const dryRun = !!opts['dry-run'];
  const blockers: string[] = [];
  const preflight = async (check: () => unknown) => {
    try { await check(); }
    catch (error) { blockers.push(errorDetail(error)); }
  };
  let repairLink = false;
  let open: Goal[] = [];
  if (!currentInPlace) {
    await preflight(async () => { open = await system.active(profile, states); });
    await preflight(() => { repairLink = !!checkUpdateCommandLinks(system, profile, !!(opts.install ?? system.env.CRUCIBLE_INSTALL_ROOT)); });
  }
  if (!blockers.length && current && previousRelease?.commit === before) {
    if (dryRun) return await reportWithPlannedTools(before!, plan, `${currentMessage} The dry run found nothing to install.`);
    if (opts.json) system.print = system.progress;
    await refreshUpdatedInstallation(system, profile, states, repairLink, channel);
    const running = `Already running ${formatVersion(version,before,previousRelease?.activatedAt)} (${channel}).`;
    return await withTools(before!, plan, opts.release ? running : `${currentMessage}\n${running}`);
  }
  await preflight(() => system.checkUpgradeDashboard(profile));
  await preflight(() => checkReleaseLocations(profile.root, states));
  await preflight(() => checkBackupSpace(system, states));
  if (!before) blockers.push('Could not read the installed commit.');
  let notedOpen = false;
  const refuse = () => {
    if (!blockers.length) return;
    // Running goals are no blocker by themselves (#870); name them so the owner knows the check is still to come.
    if (open.length && !notedOpen && !blockers.some(line => line.startsWith('Drain these goals'))) {
      notedOpen = true;
      (opts.json ? system.progress : system.print)(`Running goals: ${open.map(goal => goal.title ?? goal.workflowId).join(', ')}. ` +
        'Once the blockers below are fixed, update checks that they continue on the new release.');
    }
    const lines = [`Update ${transition} cannot start. Nothing was changed; fix these first:`, ...blockers.map(line => '- ' + line.replace(/\n/g, '\n  '))];
    if (dryRun) {
      report({...plan, status: 'blocked', blockers}, lines.join('\n'));
      return 1;
    }
    throw Error(lines.join('\n'));
  };
  if (refuse()) return 1;
  if (!before) throw Error('Could not read the installed commit.');
  const expected = publishedCommit();
  if (opts.json) system.print = system.progress;
  if (!dryRun) system.print(transition);
  command(system, 'git', ['fetch', '--no-tags', releaseRepository, ref],
    'Could not fetch the selected release. Check its name and access to the public repository.', profile.root, gitEnv);
  const next = command(system, 'git', ['rev-parse', '--verify', 'FETCH_HEAD^{commit}'],
    'Git did not resolve the fetched release. Retry with a published tag.', profile.root);
  if (next !== expected) throw Error(`The fetched commit changed while resolving ${tag}. Retry update.`);
  // A target that contains the installed commit is an upgrade whatever the version labels say. An install from a
  // canary tag recorded only package.json's core (`1.4.1`), which sorts above every `1.4.1-canary.*` (#871).
  // The same commit under an older label, such as a canary checkout recorded as 1.4.1 stable, is no downgrade either.
  let fromVersion = previousVersion;
  const olderLabel = !!previousVersion && !!releaseVersion(previousVersion) && compareReleaseVersions(version, previousVersion) < 0;
  const contains = olderLabel && (before === next || system.run('git', ['merge-base', '--is-ancestor', before, next], profile.root).ok);
  if (olderLabel && contains) {
    const published = publishedVersionAt(system, profile.root, before);
    fromVersion = published && compareReleaseVersions(version, published) >= 0 ? published : undefined;
    system.print(`${version} ${before === next ? 'is' : 'contains'} the installed commit ${before.slice(0, 7)}, so this is ${before === next ? 'no downgrade' : 'an upgrade'}` +
      (published ? ` from ${published}.` : `. The installed version label ${previousVersion} came from an unreleased checkout.`));
  } else if (olderLabel && channel === previousChannel)
    blockers.push(`${version} is older than the installed ${previousVersion} on the same channel, and update only moves forward there. ` +
      `Wait for a newer ${channel} release, or choose the other channel with --channel.`);
  else if (olderLabel)
    system.print(`${version} is older than the installed ${previousVersion}. Returning to it restores the upgrade backup; work done since the upgrade is lost.`);
  // Its own setup would refuse only after this release has stopped (#1073).
  if (system.platform === 'linux') {
    const setup = system.run('git', ['show', `${next}:scripts/install-environment.mjs`], profile.root);
    if (!setup.ok || !/['"]linux['"]/.test(setup.text))
      blockers.push(`${version} has no Linux support: it installs only on Windows. Choose stable 1.5.0 or later, or a newer canary.`);
  }
  // Running goals move to the release when every open workflow's history replays on its code (#870).
  let carry: CarryOver | undefined;
  // A return that restores the upgrade backup puts the database back to before running goals existed: they must finish first.
  const restoring = olderLabel && !contains;
  if (open.length && !blockers.length && restoring)
    blockers.push('Drain these goals before continuing:\n' + open.map(goal => `${goal.title ? goal.title + ' ' : ''}${goal.workflowId} in ${goal.state}`).join('\n') +
      `\nReturning to ${version} restores the database from before the upgrade, so running goals cannot move to it. Let them finish or cancel them.`);
  if (open.length && !blockers.length) {
    try {
      const stopBeat = system.heartbeat?.(`checking that running goals continue on ${version}`, !!opts.json);
      try { carry = await system.carryOver(profile, states, next, version); }
      finally { stopBeat?.(); }
      if (carry.workflows.length) system.print(`Running goals continue on ${version}: ${describeOpen(carry.workflows)} ` +
        `(${carry.workflows.length} workflow${carry.workflows.length === 1 ? '' : 's'} replayed on its code). A role that is running when the worker stops starts again; steps that may run only once are awaited first.`);
    } catch (error) {
      blockers.push('Drain these goals before continuing:\n' + open.map(goal =>
        `${goal.title ? goal.title + ' ' : ''}${goal.workflowId} in ${goal.state}`).join('\n') +
        `\n${errorDetail(error)} Let them finish (crucible status shows them) or cancel them. Nothing was changed.`);
    }
  }
  try {
  if (refuse()) return 1;
  if (dryRun) {
    return await reportWithPlannedTools(next, {...plan, status: 'ready', commit: next, ...(carry ? {carriedWorkflows: carry.workflows.length} : {})},
      `Dry run: update ${transition} (${channel}) passed every check. Run it without --dry-run to install. ` +
      'Activation still closes on open Orchestrators and goal starts it cannot confirm.');
  }
  const backups: string[] = [];
  let databaseBackup: ReleaseBackup|undefined;
  let recorded = false;
  const wasRunning: string[] = [];
  try { if (system.worker(profile).running) wasRunning.push('worker'); } catch { /* Not inspectable: left out of the outcome line. */ }
  try { if (await system.health(profile.answers.Q9.port)) wasRunning.push('dashboard'); } catch { /* Same. */ }
  const stopActivationBeat = system.heartbeat?.(`activating ${version}`, !!opts.json);
  try {
    recorded = await system.activate(profile, next, states, async () => {
      checkReleaseLocations(profile.root, states);
      const stamp = backupStamp();
      const sources = checkBackupSpace(system, states);
      const schemas = new Map<string,string>();
      for (const state of states) moveLegacyReleaseBackups(state);
      for (const source of sources) {
        const destination = releaseBackupPath(source, stamp);
        mkdirSync(dirname(destination), {recursive: true});
        const database = openReadOnlyDatabase(source);
        try {
          writeFileSync(destination, '', {flag: 'wx'});
          backups.push(destination);
          await backup(database, destination);
        } finally { database.close(); }
        schemas.set(pathKey(source), releaseDatabaseSchema(destination,{copied:true}));
        system.print(`Database backup ${destination}`);
      }
      databaseBackup = {from: before, stamp, files: states.flatMap(releaseDatabasePaths).map(file => {
        const path = pathKey(file);
        const schema = schemas.get(path);
        return schema === undefined ? {path, present: false} : {path, present: true, schema};
      })};
      // Checked again last, just before the worker stops: a goal that moved on since the preflight must still replay.
      if (carry) await carry.verify();
      return databaseBackup;
    }, {expectedHead:before, previousChannel, ...(fromVersion ? {previousVersion: fromVersion} : {}), channel, version,
      confirmRestore: async prompt => {
        try { return confirm(await system.ask(prompt)); }
        catch (error) { throw Error(prompt + '\nOpen an interactive terminal to confirm the restore.', {cause: error}); }
      }}, carry?.workflows) === true;
  } catch (error) {
    stopActivationBeat?.();
    if (!activationNeedsRecovery(error))
      error = Error(errorDetail(error) + `\nThe previous release is still installed. If its worker or dashboard is not running, run ` +
        `crucible doctor --fix --install ${quotedArgument(profile.root)} and then crucible dashboard --ensure.`, {cause: error});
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
  const release=recorded ? activeRelease(profile.state,profile.state) : recordInstalledRelease(profile.state,
    {version,channel,updatedFrom:fromVersion ?? previousVersion,commit:next,databases:()=>activatedReleaseDatabaseManifest(profile.root,states,system.env),databaseBackup,
      now:()=>new Date(),print:system.print,changes:prior=>{
    const log=system.run('git',['log','-10','--format=%s',(prior?.commit??before)+'..'+next],profile.root);
    return log.ok?log.text.split(/\r?\n/).filter(Boolean):[];
  }});
  // The update covers every state it migrated, and each state's chats read their own record (#905).
  const applied = {from: fromVersion ?? 'an unknown version', to: version, channel, at: new Date().toISOString()};
  for (const state of new Map([profile.state, ...states].map(item => [pathKey(item), item])).values()) recordAppliedUpdate(state, applied);
  await refreshUpdatedInstallation(system, profile, states, repairLink, release?.commit===next ? channel : undefined);
  stopActivationBeat?.();
  // The file list buries the outcome (public #51): show it only with --verbose, otherwise a one-line summary.
  const changes = system.run('git', ['diff', opts.verbose ? '--stat' : '--shortstat', before, next, '--'], profile.root);
  const fragments = fragmentNotes(args => { const result = system.run('git', args, profile.root); return result.ok ? result.text : undefined; },
    before, next, version);
  const whatsNew = withFragmentNotes(releaseNotes(readChangelog(profile.root)??[],version,fromVersion), fragments);
  const restarted = wasRunning.length ? ` Restarted: ${wasRunning.join(' and ')}.` : ' Nothing was running, so nothing restarted.';
  const outcome = `Updated ${fromVersion ?? 'an unknown version'} -> ${version} (${channel}). ` +
    `Database backups: ${backups.length ? backups.length + ' in ' + [...new Set(backups.map(file => dirname(file)))].join(', ') : 'none'}.${restarted}`;
  return await withTools(next, {...plan,status:'updated',commit:next,backups,restarted:wasRunning,whatsNew,outcome},
    `Installed ${formatVersion(version,next,release?.activatedAt)} (${channel}).${changes.ok && changes.text ? '\n' + changes.text : ''}`+
    '\n\n'+formatWhatsNew(whatsNew)+'\n\n'+outcome);
  } finally {
    try { await carry?.close(); }
    catch (error) { system.print(`Warning: update cleanup failed. ${errorDetail(error)}`); }
  }
}

/** Disables or re-enables the dashboard autostart tasks without deleting them (#60). Names each task it changed. */
function setAutostartEnabled(system: InstallerSystem, profile: Installation, states: string[], enabled: boolean): string[] {
  const changed: string[] = [];
  for (const state of autostartStates(profile, states)) {
    if (!profile.answers.Q15 && !installationStateTask(profile, state) || autostartBlocked(system, profile, state)) continue;
    const result = dashboardTask(system, profile, enabled ? 'enable' : 'disable', state);
    if (result.changed) changed.push(result.name);
  }
  return changed;
}

function factoryHost(system: InstallerSystem, profile: Installation, states: string[]): FactoryHost {
  // The pages name who paused: a superagent acting for the owner is not "you".
  const actor = system.delegatedOwner ?? 'owner';
  const stoppedBefore = readFactoryPause(profile.state)?.stopped ?? [];
  const queues = states.map(state => queueControls(state, actor));
  const named = (list: (queue: ReturnType<typeof queueControls>) => {name: string; paused: boolean}[]) =>
    [...new Map(queues.flatMap(queue => list(queue)).map(item => [item.name, item])).values()];
  return {
    state: profile.state, states, actor, now: () => new Date(), sleep: ms => delay(ms), print: system.print,
    goals: () => runningGoalControls(states),
    pauseGoal: (goal, id) => setGoalPaused(goal, true, id),
    resumeGoal: (goal, id) => setGoalPaused(goal, false, id),
    onceOnly: () => onceOnlySteps(states),
    schedules: () => named(queue => queue.schedules()),
    setSchedule: (name, paused) => { for (const queue of queues) if (queue.schedules().some(item => item.name === name)) queue.setSchedule(name, paused); },
    listeners: () => named(queue => queue.listeners()),
    setListener: (name, paused) => { for (const queue of queues) if (queue.listeners().some(item => item.name === name)) queue.setListener(name, paused); },
    stopProcesses: () => system.stopFactory(profile, states),
    setAutostart: async enabled => setAutostartEnabled(system, profile, states, enabled),
    async startProcesses() {
      const started: string[] = [];
      // The worker first: a goal's pause and resume are workflow updates that only a worker answers.
      if (!system.worker(profile).running && await system.fixWorker(profile, false, true)) started.push('worker');
      // Pause stopped the workers of the other states too. A request kept during the pause needs one, also where none ran before.
      for (const state of states.filter(item => !samePath(item, profile.state))) {
        const other = {...profile, state};
        // One state that cannot start must not keep all the others paused.
        try {
          if (!stoppedBefore.includes(`worker (${state})`) && !holdsKeptRequest(state) || system.worker(other).running) continue;
          if (await system.fixWorker(other, false, true)) started.push(`worker (${state})`);
          else system.print(`The worker of ${state} did not start. Run crucible doctor.`);
        } catch (error) { system.print(`The worker of ${state} did not start: ${(error as Error).message}`); }
      }
      if (!matchesDashboard(await system.health(profile.answers.Q9.port), profile)) {
        const {instance} = await system.startDashboard(profile);
        started.push('dashboard');
        if (existsSync(installationFile(profile.root))) saveProfile({...profile, dashboardInstance: instance});
      }
      return started;
    },
  };
}

function holdsKeptRequest(state: string): boolean {
  const file = join(state, 'factory.sqlite');
  if (!existsSync(file)) return false;
  const store = new FactoryStore(file, {readOnly: true});
  try { return store.intakes().some(isKeptRequest); } finally { store.close(); }
}

const factoryTimeoutMs = 5 * 60_000;
function printFactory(system: InstallerSystem, opts: Options, result: FactorySummary) {
  system.print(opts.json ? reportOutput().json(result, 2) : result.summary);
}

/**
 * Installation-wide pause, resume and stop-only are the owner's: stopping the dashboard also stops a connected chat's channel (#767, #772).
 * A superagent with owner authority for all projects runs them with --as, as the owner would (#929).
 */
export function refuseFactoryControlFromChat(system: InstallerSystem, profile: Installation, command: string, states: string[] = []) {
  if (system.delegatedOwner) {
    // The command acts on every named and known state, so the identity needs owner authority for all projects in each of them.
    const name = system.delegatedOwner;
    const missing = [...new Set([profile.state, ...states])].filter(state => !ownsEveryProject(state, name));
    if (missing.length) throw Error(`${command} acts on every Crucible state of this installation, and ${name} holds no owner authority for all projects in ${missing.join(', ')}. `+
      'Ask the owner to run it, or to grant that owner authority in each of those states.');
    return;
  }
  // A chat connected to any named state is refused, not only one connected to the default state (#60).
  if ([profile.state, ...states].some(state => setupFromConnectedChat(system, state)))
    throw Error(`${command} stops the whole installation and is owner-only. A connected superagent chat runs it with --as <name> under owner authority for all projects; otherwise ask the owner to run it from a terminal outside the chat.`);
}

function ownsEveryProject(state: string, name: string): boolean {
  if (!existsSync(join(state, 'watcher', 'queue.sqlite'))) return false;
  try {
    const queue = new WatchQueue(state, {busyMs: 750});
    try { return queue.superagents.get(name).ownerProjects?.includes('*') ?? false; } finally { queue.close(); }
  } catch { return false; }
}

/** `crucible pause` and `crucible resume` for the whole installation (#60). */
async function factoryControl(system: InstallerSystem, profile: Installation, opts: Options, pause: boolean): Promise<number> {
  if (!existsSync(installationFile(profile.root)) && !checkoutPresent(profile.root))
    throw Error('Select the Crucible checkout with --install or CRUCIBLE_INSTALL_ROOT.');
  const named = await namedStates(profile, system, opts.state);
  refuseFactoryControlFromChat(system, profile, pause ? 'pause' : 'resume', named);
  // Resume also covers every state the pause was written to, even when run with fewer named states.
  const recorded = pause ? [] : readFactoryPause(profile.state)?.states ?? [];
  const states = [...new Map([...named, ...recorded].map(state => [pathKey(state), canonicalPath(state)])).values()];
  const host = factoryHost(system, profile, states);
  const result = pause ? await pauseFactory(host, {timeoutMs: opts.timeout === undefined ? factoryTimeoutMs : Number(opts.timeout) * 1000})
    : await resumeFactory(host).catch(error => explainResumeFailure(system, profile, error));
  printFactory(system, opts, result);
  return 0;
}

async function uninstall(system: InstallerSystem, profile: Installation, opts: Options): Promise<number> {
  const stopOnly = opts['stop-only'];
  const firstOnPath = firstCommand(system, 'crucible');
  const linked = system.linked(profile.prefix);
  if (!opts.install && firstOnPath && (!samePath(firstOnPath, commandFile(profile.prefix, 'crucible', system.platform)) ||
      !linked.valid || !linked.root || !samePath(linked.root, profile.root)))
    throw Error(`The command on PATH is ${firstOnPath}. Select this checkout explicitly with uninstall --install "${profile.root}".`);
  if (!stopOnly && linked.root && !samePath(linked.root, profile.root))
    throw Error(`The command folder points to ${linked.root}. Select that checkout explicitly before removing its links.`);
  const states = await namedStates(profile, system, opts.state);
  if (stopOnly) {
    refuseFactoryControlFromChat(system, profile, 'uninstall --stop-only', states);
    // A stop that keeps all state is a pause (#60): goals keep their work, once-only steps are awaited by name.
    printFactory(system, opts, await pauseFactory(factoryHost(system, profile, states), {timeoutMs: factoryTimeoutMs}));
    system.print(profile.temporalStarted
      ? 'Temporal kept running. The server cannot verify all task-queue pollers, so exclusive use cannot be established.'
      : 'Temporal kept running. This installation has no record of starting the server.');
    system.print('Finished the requested shutdown. Nothing was cancelled or removed; crucible resume starts Crucible again.');
    return 0;
  }
  await refuseActive(system, profile, states);
  if (existsSync(join(profile.state, 'factory.sqlite')) && system.worker(profile).running)
    throw Error(`The worker for ${profile.state} is still running. Close its Herdr worker terminal after draining goals, then retry.`);
  const hasState = existsSync(profile.state);
  const dropState = !stopOnly && hasState && confirm(await system.ask(`Delete the history and local state at ${profile.state}? [no]`));
  for (const state of autostartStates(profile)) {
    if (trayInstalled(system, state))
      try { turnTrayOff(system, state); system.print('Removed the tray icon.'); }
      catch (error) { system.print(`The tray icon could not be removed. ${errorDetail(error)} Delete its Crucible Tray task in Task Scheduler.`); }
    if (!profile.answers.Q15 && !installationStateTask(profile, state)) {
      if (existsSync(installationFile(profile.root))) {
        const observed = inspectAutostart(system, profile, false, state);
        if (observed.status === 'unrecorded') system.print(unrecordedTaskNotice(observed.name));
      }
      continue;
    }
    const {result} = configureDashboardTask(system, profile, false, true, state);
    if (result?.changed) system.print(`Removed dashboard autostart task ${result.name}.`);
  }
  // Temporal only reports pollers for named queues or workers that opt in to heartbeats.
  // Empty visibility and worker results therefore cannot establish exclusive use.
  system.print(profile.temporalStarted
    ? 'Temporal kept running. The server cannot verify all task-queue pollers, so exclusive use cannot be established.'
    : 'Temporal kept running. This installation has no record of starting the server.');
  if (profile.dashboardInstance || profile.dashboardTask ||
      existsSync(dashboardRecordFile(dashboardCredentials(profile.state, system.env.LOCALAPPDATA))))
    await system.stopDashboard(profile);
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
      verifyLocations(profile, system.platform);
      rmSync(profile.state, {recursive: true, force: false});
      system.print(`Removed state ${profile.state}.`);
    }
  }
  system.print(stopOnly ? 'Finished the requested shutdown.' : 'Both command links removed. The checkout is available for inspection.');
  return 0;
}

/** Whether setup runs inside a connected superagent chat, by the same markers and chat CLI ancestry as the CLI's owner check (#772). */
function setupFromConnectedChat(system: InstallerSystem, state: string): boolean {
  const sessionIds = chatSessionIds(system.env), marked = chatMarked(system.env);
  if (!isConnectedSuperagentChat(state, sessionIds)) return false;
  let ancestors: {pid: number; identity: string}[] = [];
  try { ancestors = chatCliAncestors(process.pid); }
  catch { if (!marked) return true; }
  return isConnectedSuperagentChat(state, sessionIds, marked, ancestors);
}

async function setup(system: InstallerSystem, paths: Destination, opts: Options): Promise<number> {
  const dry = !!opts['dry-run'];
  const interactive = !opts.yes && !opts.answers;
  const linked = system.linked(paths.prefix);
  const explicitRoot = opts.install ?? system.env.CRUCIBLE_INSTALL_ROOT;
  const prior = readInstallation(paths.root) ?? (linked.root && !explicitRoot ? readInstallation(linked.root) : undefined);
  const busy = await Promise.all(DEFAULT_PORTS.map(port => system.portBusy(port)));
  const firstOnPath = firstCommand(system, 'crucible');
  const foreignCommand = !!firstOnPath && !samePath(firstOnPath, commandFile(paths.prefix, 'crucible', system.platform)) &&
    !inside(distributionRoot, firstOnPath);
  const live = existsSync(paths.state) || busy.some(Boolean) || !!linked.root || existingShims(paths.prefix, system.platform) || foreignCommand;
  let separate = !!opts.separate;
  if (!separate && live && !prior) {
    const question = 'An installation, linked command or service port already exists. Choose [update] Update the existing installation, or [separate] install a second, separate one with different ports and state. Press Enter to cancel.';
    const choice = interactive ? (await system.ask(question)).trim().toLowerCase() : '';
    if (choice === 'update') {
      const pathLink = !explicitRoot || !foreignCommand || !firstOnPath ? undefined : system.platform === 'win32' ?
        /[\\/]crucible\.cmd$/i.test(firstOnPath) ? system.linked(dirname(firstOnPath)).root : undefined :
        /\/bin\/crucible$/.test(firstOnPath) ? system.linked(dirname(dirname(firstOnPath))).root : undefined;
      const conflictingLink = explicitRoot && [pathLink, linked.root].find(root => root && !samePath(paths.root, root));
      if (conflictingLink) {
        const selected = await system.ask(`The selected checkout is ${paths.root}. The command is linked to ${conflictingLink}. ` +
          'Choose [selected] to update the selected checkout, [linked] for the linked checkout’s update command, or press Enter to cancel.');
        if (selected.trim().toLowerCase() !== 'selected') {
          system.print(`Use update --install "${paths.root}" for the selected checkout or update --install "${conflictingLink}" for the linked checkout.`);
          return 1;
        }
      }
      if (dry) { system.print('Would check for in-flight goals, fetch the release, back up SQLite, activate the installation and refresh its recorded dashboard task.'); return 0; }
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
  // The one question that names Windows.
  const questions = readQuestions().map(question => question.id === 'Q15' && system.platform === 'linux' ?
    {...question, ask: 'Should the Crucible dashboard start automatically?',
      explain: 'A systemd user timer checks the dashboard every five minutes, from boot when lingering is enabled, otherwise from sign-in.',
      input: 'true to enable the timer or false to disable it.'} : question);
  const supplied = opts.answers ? readAnswers(opts.answers, questions) : {};
  const placeholder = previous ?? profileFor(system, paths);
  await offerHerdrCore(system, {dry, yes: !!opts.yes, ask: interactive});
  const base = baseRows(system, placeholder, false, dry);
  const found = dry ? undefined : await catalogs(system);
  if (interactive) table(system, 'Setup machine checks', base);
  if (found && !CLI_BACKENDS.some(cli => found[cli].present && found[cli].signedIn)) {
    const rows = CLI_BACKENDS.flatMap(cli => [
      row(`${cli} CLI`, found[cli].present, found[cli].present ? 'Installed.' : cliFix(system, installs[cli])),
      row(`${cli} sign-in`, found[cli].signedIn, found[cli].signedIn ? 'Signed in.' : cliFix(system, signIn[cli])),
    ]);
    table(system, 'Setup prerequisites', [...base, ...rows, ...await portRows(system, placeholder, false)]);
    return 1;
  }
  const old = previous ? savedConfig(previous) : {};
  // A setup that stopped resumes: its unfinished steps run again with the answers they still need (#867).
  if (previous?.unfinished?.steps.length)
    system.print(`The last setup stopped before it finished: ${previous.unfinished.steps.join(', ')}. This run finishes them.`);
  const sources: AnswerSources = {};
  const collected = await collectAnswers(questions, supplied, {
    current: previous ? applyCurrent(old, previous.answers) : undefined, resume: previous?.unfinished?.answers,
    roots: [...defaultPaths],
    catalogs: found, ask: interactive ? system.ask : undefined, print: system.print, separate, sources,
  });
  const summary = () => decisionSummary(questions, answers, sources).forEach(line => system.print(line));
  const answers: InstallAnswers = {...collected, Q4: collected.Q4 ?? placeholder.answers.Q4,
    Q6: collected.Q6 ?? placeholder.answers.Q6};
  let profile: Installation = {...paths, version: 1, channel:'stable', ...previous, root: canonicalPath(answers.Q1), state: canonicalPath(answers.Q2), answers};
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
  verifyLocations(profile, system.platform);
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
  if (answers.Q3.mode === 'existing' && !connected?.reachable)
    await offerTemporalCli(system, answers.Q3, profile.state, {dry, yes: !!opts.yes, ask: interactive});
  const rows = [...baseRows(system, profile, answers.Q3.mode === 'bundled', dry),
    ...(found ? backendRows(system, effectiveRoles(answers), found) : [row('Backend probes', false,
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
    if (!matchesDashboard(health, profile)) system.print(`Would start the dashboard at ${ownerOrigin(profile.state, answers.Q9.port)}/.`);
    system.print(sessionUnavailable(system) ?? (answers.Q15
      ? system.platform === 'linux' ? 'Would install a systemd user timer that checks the dashboard every 5 minutes, from boot where permitted.'
      : 'Would register a per-user dashboard task at logon and system start where permitted, with a check every 5 minutes.'
      : previous?.dashboardTask ? 'Would remove the dashboard autostart task.' : 'Dashboard autostart disabled.'));
    if (answers.Q9.open) system.print('Would open the dashboard in the browser.');
    if (answers.Q13) system.print(`Would initialize ${answers.Q13} with detected checks.`);
    if (answers.Q14) system.print(`Would copy the superagent skill and register its identity for ${answers.Q4.cli}.`);
    if (answers.Q14 && answers.Q16 === 'all') system.print('Would grant the superagent owner authority for every project.');
    system.print('Would run doctor and print the installation hand-over.');
    summary();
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
  if (!previous && !checkout) profile = {...profile, channel: clonedChannel(system, profile.root)};
  profile = {...profile, answers: {...profile.answers, Q13: null, Q14: false}};
  delete profile.answers.Q16;
  if (answers.Q3.mode === 'bundled' && !profile.temporalProject)
    profile.temporalProject = 'crucible-temporal-' + randomBytes(8).toString('hex');
  if (!previous) saveProfile(profile, true);
  if (!existsSync(profile.state)) {
    mkdirSync(dirname(profile.state), {recursive: true});
    // Ubuntu gives an owner a umask of 002, and the watcher queue refuses a state folder that the group can change.
    mkdirSync(profile.state, {mode: 0o700});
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
      (!currentLink.root && existingShims(profile.prefix, system.platform)))
    throw Error('A different installation now owns the command links. Choose a separate command folder.');
  if (!currentLink.valid) {
    if (previous && !relink) throw Error('Command links changed during setup. Run setup again to authorize relinking.');
    await system.link(profile);
  }
  // What is still to do, so a setup that stops names it; rerunning setup finishes it with the answers it saved (#864, #867).
  const remaining = ['Temporal', 'dashboard', ...(answers.Q15 ? ['dashboard autostart'] : []),
    ...(answers.Q14 ? ['superagent skill'] : []), ...(answers.Q14 && answers.Q16 === 'all' ? ['owner authority'] : []),
    'doctor', ...(answers.Q13 ? ['first project'] : [])];
  const finished = (step: string) => { const index = remaining.indexOf(step); if (index >= 0) remaining.splice(index, 1); };
  const fromChat = () => { try { return setupFromConnectedChat(system, profile.state); } catch { return true; } };
  // Records where setup stopped, so the next run resumes there with the answers it never applied (#867).
  const stopped = () => {
    // A connected chat may not grant itself owner authority, so its request must not wait for the owner's next setup either.
    // An answer that already waited is the owner's own and stays.
    const ownerAsked = answers.Q16 === 'all' && remaining.includes('owner authority') && (previous?.unfinished?.ownerAsked || !fromChat());
    if (answers.Q16 === 'all' && remaining.includes('owner authority') && !ownerAsked) {
      finished('owner authority');
      system.print('The next setup does not grant owner authority, because this one ran in a connected superagent chat or Crucible could not rule that out. ' +
        'To grant it, run crucible superagent permissions superagent --grant owner in your own terminal.');
    }
    // Only answers whose step has not run, and only real choices: a later default run must not re-apply a finished grant.
    const unapplied = {
      ...(answers.Q13 && remaining.includes('first project') ? {Q13: answers.Q13} : {}),
      ...(answers.Q14 && remaining.includes('superagent skill') ? {Q14: true} : {}),
      ...(answers.Q16 === 'all' && remaining.includes('owner authority') ? {Q14: true, Q16: 'all' as const} : {}),
    };
    try { saveProfile({...profile, unfinished: remaining.length ? {steps: [...remaining], answers: unapplied, ...(ownerAsked ? {ownerAsked} : {})} : undefined}); }
    catch (error) { system.print(`Could not record where setup stopped. ${(error as Error).message}`); }
    summary();
  };
  let dashboardFailure: string | undefined;
  // A started dashboard records a missing release itself, from package.json alone, unless the release lock exists.
  // Setup holds it until it has recorded the published release (#871), so a canary install never shows 1.4.1 (#875).
  let holdsReleaseLock = false;
  const releaseHold = () => {
    if (!holdsReleaseLock) return;
    holdsReleaseLock = false;
    try { rmdirSync(releaseLock(profile.state)); } catch { /* recordInstalledRelease reports a lock it cannot take. */ }
  };
  try {
    try { mkdirSync(releaseLock(profile.state)); holdsReleaseLock = true; } catch { /* Someone else records the release. */ }
    if (await startTemporal(system, profile)) {
      profile.temporalStarted = true;
      saveProfile(profile);
    }
    finished('Temporal');
    if (!matchesDashboard(health, profile)) {
      // A dashboard failure leaves the rest of setup to finish: autostart and the superagent skill do not need it (#863).
      try {
        if (await system.portBusy(answers.Q9.port)) throw Error('The dashboard port became occupied. Choose another port or free it.');
        profile.dashboardInstance = (await system.startDashboard(profile)).instance;
        saveProfile(profile);
      } catch (error) {
        dashboardFailure = (error as Error).message;
        system.print(`Dashboard could not start. ${dashboardFailure} Setup continues with its remaining steps.`);
      }
    }
    finished('dashboard');
    for (const state of autostartStates(profile)) {
      try {
        if (answers.Q15 || installationStateTask(profile, state))
          profile = configureDashboardTask(system, profile, !!answers.Q15, true, state).profile;
      } catch (error) { system.print((error as Error).message); }
    }
    finished('dashboard autostart');
    const source = superagentSkillSource(profile.root);
    if (answers.Q14) {
      try{
        const queue=new WatchQueue(profile.state,{busyMs:750}),name='superagent';
        try{
          await queue.requirePrivateSuperagentQueue();
          const installed=installSuperagent(queue,profile.state,profile.root,{...superagentDefaults,name,tool:answers.Q4.cli},system.env,true);
          system.print(`${installed.adopted?'Adopted existing':'Installed'} superagent ${name} (${installed.tool}).\nSkill ${installed.skill}\nToken file ${installed.tokenFile}`+
            (installed.backups?.map(path=>`\nSkill backup ${path}`).join('')??''));
          // Granted here, in the owner's terminal, before any chat connects: a connected chat cannot grant it (#867).
          if(answers.Q16==='all'){
            try{
              // Setup runs before the connected-chat refusal in the CLI, so it refuses a chat here: a connected chat
              // must never grant itself owner authority (#767, #867).
              if(setupFromConnectedChat(system,profile.state))
                throw Error('A connected superagent chat cannot grant owner authority, even through setup.');
              queue.superagents.permissions(name,['owner'],[]);
              system.print(`Granted ${name} owner authority for every project.`);
              finished('owner authority');
            }catch(error){system.print(`Owner authority was not granted. ${(error as Error).message} `+
              `Grant it from your own terminal with crucible superagent permissions ${name} --grant owner [--project <id>].`);}
          }
        }finally{queue.close();}
      }catch(error){system.print(`Superagent setup could not finish. ${(error as Error).message}`);}
    }
    finished('superagent skill');
    // A checkout at a published tag records that release, such as 1.4.1-canary.20261211.5, not package.json's core (#871).
    const version=publishedVersionAt(system,profile.root,releaseCommit)??readPackageVersion(profile.root);
    releaseHold();
    const release=recordInstalledRelease(profile.state,{version,channel:profile.channel,commit:releaseCommit,now:()=>new Date(),
      databases:()=>activatedReleaseDatabaseManifest(profile.root,[profile.state,...knownInstallationStates(profile.root)],system.env),print:system.print,changes:()=>[]});
    const checked = await doctor(system, profile);
    if (checked) {
      stopped();
      system.print(`Setup stopped before it finished: ${remaining.join(', ')}. `+
        (dashboardFailure ? `The dashboard did not start: ${dashboardFailure} ` : '')+
        'Fix what doctor reports, then run setup again. It keeps the finished steps and completes the rest with the answers it has not applied yet.');
      return checked;
    }
    finished('doctor');
    if (answers.Q13) {
      if (!existsSync(answers.Q13)) throw Error('Choose an existing repository directory for the first project.');
      const root = command(system, 'git', ['rev-parse', '--show-toplevel'], 'Run setup again with the path to an existing Git repository.', answers.Q13);
      if (!root || !samePath(root, answers.Q13)) throw Error('Choose the top-level folder of the first Git repository.');
      await system.initProject(profile, answers.Q13,
        interactive&&process.stdin.isTTY&&process.stdout.isTTY?question=>system.ask(question):undefined);
      system.print('First-start checklist\n• Checks install their own dependencies and need no outside service.\n' +
        '• Set exclusive: true on a check that owns a port.\n• Give checks realistic time budgets.\n' +
        `• Keep secrets in git-ignored local files.\n• Open the target repository and run ${system.platform === 'win32' ? '& ' : ''}"${commandFile(profile.prefix, 'crucible', system.platform)}" to describe your first request.`);
    }
    finished('first project');
    if (remaining.length) {
      // An explicit answer that could not be applied keeps setup unfinished, so the next run applies it (#867).
      stopped();
      system.print(remaining.length ? `Setup stopped before it finished: ${remaining.join(', ')}. Fix the problem above, then run setup again.` :
        dashboardFailure ? `Setup finished every other step except the dashboard. ${dashboardFailure}` : 'Setup finished every other step.');
      return 1;
    }
    if (profile.unfinished) { delete profile.unfinished; saveProfile(profile); }
    system.print(`${formatVersion(version,releaseCommit,release?.activatedAt)} in ${profile.root}\nState: ${profile.state}\nConfiguration: ${profile.config}\n` +
      `Command: ${commandFile(profile.prefix, 'crucible', system.platform)}\nDashboard: ${ownerOrigin(profile.state, answers.Q9.port)}/\n` +
      `Use the command shown above for dashboard, update and uninstall. Select this checkout with --install "${profile.root}" for update and uninstall.\n` +
      `Superagent skill: ${source}`);
    if (system.platform !== 'win32' && commandLocation(system, profile) !== commandFolder(profile.prefix, system.platform))
      system.print(`Commands are in ${commandLocation(system, profile)}.`);
    system.print(`Codebase Memory limits: ${codebaseMemoryLimitsText(resolveCodebaseMemoryLimits(system.env.LOCALAPPDATA))}. Change them with codebaseMemoryLimits in ${profile.config}.`);
    system.print(profile.channel === 'canary' ? 'Release channel: canary. Updates follow canary releases.' :
      'Release channel: stable. To follow canary releases, run crucible update --channel canary.');
    if (answers.Q9.origin) system.print(`To enable the selected access, run tailscale serve --bg http://127.0.0.1:${answers.Q9.port} and verify it serves ${answers.Q9.origin}.`);
    if (answers.Q9.open && profile.dashboardInstance && !dashboardFailure) system.openDashboard(profile);
    summary();
  } catch (error) {
    releaseHold();
    if (remaining.length) {
      stopped();
      system.print(`Setup stopped before it finished: ${remaining.join(', ')}. `+
        'Fix the problem below, then run setup again. It keeps the finished steps and completes the rest.');
    }
    throw error;
  }
  if (dashboardFailure) {
    system.print(`Setup finished every step except the dashboard. ${dashboardFailure}`);
    return 1;
  }
  return 0;
}

export async function installer(args: string[], overrides: Partial<InstallerSystem> = {}): Promise<number> {
  const system = createInstallerSystem(overrides);
  // Everything setup, update, doctor, pause and uninstall say: an error can quote a command, an address or a file with a credential in it.
  for (const name of ['print', 'progress'] as const) {
    const say = system[name];
    system[name] = line => say(maskedReport(line, system.env));
  }
  if (system.platform !== 'win32' && system.platform !== 'linux') {
    system.print(args[0]==='doctor'&&args.includes('--json')?reportOutput().json({ok:false,status:'error',error:UNSUPPORTED_PLATFORM,
      checks:[{name:'Platform',status:'FAIL',detail:UNSUPPORTED_PLATFORM,required:true}]}):UNSUPPORTED_PLATFORM);
    return 1;
  }
  let input: ReturnType<typeof createInterface> | undefined;
  let lines: AsyncIterator<string> | undefined;
  const output = system.print;
  let json = false;
  let doctorCheck:string|undefined;
  if (!overrides.ask && process.stdin.isTTY) system.ask = async prompt => {
    input ??= createInterface({input: process.stdin, crlfDelay: Infinity});
    lines ??= input[Symbol.asyncIterator]();
    if(json)system.progress(prompt);
    else system.print(prompt);
    const reply = await lines.next();
    if (reply.done) throw Error('Input closed. Run again to finish the installation.');
    return reply.value;
  };
  try {
    const opts = options(args);
    if (opts.help) { system.print(help); return 0; }
    json = !!opts.json;
    if(opts.command==='doctor')doctorCheck='Installation selection';
    const paths = destination(system, opts);
    if (opts.command === 'setup') return await setup(system, paths, opts);
    if(doctorCheck)doctorCheck='Installation profile';
    const profile = profileFor(system, paths, opts.command === 'update');
    if (opts.command === 'doctor') {
      doctorCheck='Doctor report';
      return await doctor(system, profile, opts);
    }
    if (opts.command === 'uninstall' && !checkoutPresent(profile.root) && !readInstallation(profile.root))
      throw Error('Choose the installation checkout with CRUCIBLE_INSTALL_ROOT.');
    if (opts.command === 'pause' || opts.command === 'resume') return await factoryControl(system, profile, opts, opts.command === 'pause');
    return await (opts.command === 'update' ? update(system, profile, opts) : uninstall(system, profile, opts));
  } catch (error) {
    const message = errorDetail(error);
    // Filesystem errors can include contents in diagnostics from other tools. Report the operation and its fix.
    const code = (error as NodeJS.ErrnoException|null)?.code;
    const detail = code && ['EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'ENOSPC', 'EBUSY'].includes(code)
      ? `Could not access a required file (${code}${(error as NodeJS.ErrnoException).path ? ': ' + (error as NodeJS.ErrnoException).path : ''}). Check the selected paths, permissions and free space, then retry.`
      : code?.startsWith('ERR_PARSE_ARGS_') ? message + '\n' + help : message;
    const checks=doctorCheck?[{name:doctorCheck,status:'FAIL',detail,required:true}]:undefined;
    output(json ? reportOutput().json({ok:false,status:'error',error:detail,checks}) :
      doctorCheck?`Crucible doctor\nFAIL | ${doctorCheck} | ${detail}`:detail);
    return 1;
  } finally { input?.close(); }
}
