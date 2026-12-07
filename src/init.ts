import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {projectSteeringNotice} from './architecture.ts';
import {describeBackendConfiguration,parseBackendLayer} from './backend-config.ts';
import {LEGACY_PROJECT_FILE,loadProject,parseParallelism,PROJECT_FILE} from './project.ts';
import type {CheckCommand} from './project.ts';
import {projectCheckWarnings} from './project-check-warnings.ts';
import {assertNotFactoryRepository} from './self-target.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {inferChecks} from './startup.ts';
import {parseTrackerConfig,trackerFromRemote} from './tracker.ts';
import {resolvePermissions} from './permissions.ts';
import {globalConfigFile} from './state-home.ts';
import {machineLeasePath} from './machine-lease-settings.ts';
import {configureMachineLimits,machineCapacity,machineLimitsFile,readMachineLimits,type MachineLimits} from './machine-limits.ts';
import type {ProjectDefaults} from './installation-profile.ts';

export interface InitOptions {
  state?:string;
  directory: string;
  id?: string;
  /** `name=command line` entries; they replace inference. */
  checks?: string[];
  backend?: {cli?: string; model?: string; reasoning?: string};
  github?: {repository?: string; visibility?: 'private' | 'public'};
  force?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Written as permissions.yolo; workers run with full access and no approval prompts when true. */
  yolo?: boolean;
  defaults?: ProjectDefaults;
  machineLimits?: Partial<MachineLimits>;
}

export interface InitResult {repo: string; file: string; changed: boolean; bootstrap: boolean; messages: string[]}

export const missingIdentity = 'Git has no identity to commit with; set one with git config --global user.name "Your Name" and git config --global user.email "you@example.com", then run init again.';

const configFile = PROJECT_FILE;
/** Files that do not make a repository a project yet: a repository holding only these starts in bootstrap. */
const placeholder = /^(?:readme|license|licence|copying|notice)(?:\.[^/]*)?$|^\.git(?:ignore|attributes)$|^agents\.md$|^(?:crucible|herdr-factory)\.json$/i;

type CheckEntry = Omit<CheckCommand, 'kind'>;

/** Splits a command line the way a user types it: whitespace separates, double quotes group (`""` inside quotes is a quote). */
function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let word = '', quoted = false, started = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (char === '"') {
      if (quoted && line[index + 1] === '"') { word += '"'; index++; continue; }
      quoted = !quoted; started = true;
    } else if (!quoted && /\s/.test(char)) {
      if (started) words.push(word);
      word = ''; started = false;
    } else { word += char; started = true; }
  }
  if (quoted) throw Error('Unbalanced quote in check command: ' + line);
  if (started) words.push(word);
  return words;
}

export function parseCheckOption(value: string): CheckEntry {
  const separator = value.indexOf('=');
  const name = value.slice(0, separator).trim(), words = separator > 0 ? splitCommandLine(value.slice(separator + 1)) : [];
  if (!name || !words.length || !words[0]) throw Error(`--check expects "name=command line", got: ${value}`);
  return {name, executable: words[0], args: words.slice(1)};
}

export function githubCreateArgs(id: string, github: NonNullable<InitOptions['github']>): string[] {
  return ['repo', 'create', github.repository ?? id, github.visibility === 'public' ? '--public' : '--private',
    '--source', '.', '--remote', 'origin', '--push'];
}

/** Inferred commands, written portably: npm scripts run as `npm run <script>`, not through an installation-specific npm-cli.js path. */
function portable(check: CheckCommand): CheckEntry {
  const {kind: _kind, runOnContribution: _contribution, ...entry} = check;
  return /npm-cli\.js$/i.test(entry.args[0] ?? '') ? {...entry, executable: 'npm', args: entry.args.slice(1)} : entry;
}

function agentsGuide(checks: CheckEntry[]): string {
  const commands = checks.length
    ? checks.map(check => `- ${check.name}: \`${[check.executable, ...check.args].map(arg => /\s/.test(arg) || !arg ? `"${arg}"` : arg).join(' ')}\``)
    : ['- Declared under `checks` in crucible.json once the project has its first code.'];
  return ['# Agent instructions', '', 'Run these checks from the repository root; all must pass before a change is done:', ...commands, '',
    'Add or update tests for every behaviour change, and observe a failing test before the fix.',
    'Keep the check commands in crucible.json in step with how the project is really built and tested.', ''].join('\n');
}

const pathKey = (path: string) => {
  const real = realpathSync.native(path);
  return process.platform === 'win32' ? real.toLowerCase() : real;
};

/** Makes a directory ready for the Factory: a Git repository with a commit, crucible.json and, if missing, AGENTS.md. */
export async function initRepository(options: InitOptions): Promise<InitResult> {
  const env = options.env ?? process.env, repo = resolve(options.directory);
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', ['-c', 'user.useConfigOnly=true', ...args], {cwd, env:projectGitEnvironment(env), encoding: 'utf8', windowsHide: true});
    if (result.error) throw result.error;
    return {ok: result.status === 0, out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim()};
  };
  const must = (cwd: string, ...args: string[]) => {
    const result = git(cwd, ...args);
    if (!result.ok) throw Error(`git ${args.join(' ')} failed: ${result.err}`);
    return result.out;
  };
  assertNotFactoryRepository(repo,undefined,true,options.state);
  if (options.backend) parseBackendLayer({default: options.backend}, 'project');
  const explicit = options.checks?.map(parseCheckOption);

  const top = existsSync(repo) ? git(repo, 'rev-parse', '--show-toplevel') : undefined;
  if (top?.ok && pathKey(top.out) !== pathKey(repo)) throw Error(`${repo} is inside the Git repository ${top.out}; run init at that repository's root or in a directory outside it.`);
  const file = join(repo, configFile), legacy = join(repo, LEGACY_PROJECT_FILE), messages: string[] = [];
  const existing = [file, legacy].find(path => existsSync(path));
  if (existing && !options.force) {
    return {repo, file: existing, changed: false, bootstrap: false,
      messages: [`Already initialized: ${existing} exists; nothing changed (use --force to rewrite it${existing === legacy ? ` as ${configFile}` : ''}).`]};
  }
  let probe = repo;
  while (!existsSync(probe)) probe = dirname(probe);
  for (const role of ['AUTHOR', 'COMMITTER']) if (!git(probe, 'var', `GIT_${role}_IDENT`).ok) throw Error(missingIdentity);
  mkdirSync(repo, {recursive: true});
  if (!top?.ok) { must(repo, 'init', '-q', '-b', 'main'); messages.push(`Created a Git repository in ${repo} on branch main.`); }
  const target = git(repo, 'symbolic-ref', '--quiet', '--short', 'HEAD');
  if (!target.ok) throw Error('HEAD is detached; check out the branch the Factory should deliver to, then run init again.');

  let checks: CheckEntry[] = explicit ?? [];
  if (!explicit) {
    const files = must(repo, 'ls-files', '--cached', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
    if (files.some(name => !placeholder.test(name))) {
      try { checks = inferChecks(repo, files).checks.map(portable); }
      catch (error) { throw Error(`${(error as Error).message} Or pass them to init: --check "<name>=<command line>" (repeatable).`); }
    }
  }
  const bootstrap = !checks.length;
  const id = options.id ?? (basename(repo).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'project');
  // A repository created on GitHub below gets the GitHub tracker; otherwise the origin remote decides, and none stays local.
  const tracker = options.github ? {type: 'github' as const} : options.defaults?.tracker ??
    trackerFromRemote(git(repo, 'remote', 'get-url', 'origin').out || undefined);
  const config = {id, repo: '.', target: target.out, checks, ...(bootstrap ? {bootstrap: true} : {}),
    ...(tracker.type !== 'none' || options.defaults ? {tracker} : {}), intake: {workflow: 'suggest'},
    ...(options.defaults ? {parallelism: options.defaults.parallelism, review: options.defaults.review,
      codebaseMemory: options.defaults.codebaseMemory} : {}),
    ...(options.backend ? {backend: {default: options.backend}} : {}),
    ...(options.yolo !== undefined ? {permissions: {yolo: options.yolo}} : {})};
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  const written = [configFile];
  // A rewrite replaces the file of a repository set up before the rename.
  if (existsSync(legacy)) {
    const tracked = git(repo, 'ls-files', '--error-unmatch', '--', LEGACY_PROJECT_FILE).ok;
    rmSync(legacy);
    if (tracked) written.push(LEGACY_PROJECT_FILE);
  }
  if (!existsSync(join(repo, 'AGENTS.md'))) { writeFileSync(join(repo, 'AGENTS.md'), agentsGuide(checks)); written.push('AGENTS.md'); }

  must(repo, 'add', '--', ...written);
  if (git(repo, 'diff', '--cached', '--quiet', '--', ...written).ok) messages.push('Configuration unchanged; no commit made.');
  else {
    must(repo, 'commit', '-q', '-m', 'Configure Crucible', '--only', '--', ...written);
    messages.push(`Committed ${written.join(' and ')} on ${target.out}.`);
  }
  if (bootstrap) messages.push('Bootstrap: no checks yet. The first goal scaffolds the project and declares its real checks in crucible.json.');
  messages.push(...projectCheckWarnings(file,config));

  if (options.github) {
    const gh = spawnSync('gh', githubCreateArgs(config.id, options.github),
      {cwd: repo, env: projectGitEnvironment(env), encoding: 'utf8', windowsHide: true});
    if (gh.error || gh.status !== 0) throw Error(`gh repo create failed: ${gh.error?.message ?? (gh.stderr || gh.stdout).trim()}`);
    messages.push(`Created the GitHub repository ${options.github.repository ?? config.id} (${options.github.visibility ?? 'private'}) and pushed ${target.out}.`);
  }
  return {repo, file, changed: true, bootstrap, messages};
}

const usage='Usage: crucible init [directory] [--id <id>] [--check "<name>=<command line>"]... [--backend-cli <cli>] [--model <model>] [--reasoning <effort>] [--github [owner/name]] [--private|--public] [--no-yolo] [--force] [--max-local-heavy <n>] [--max-agent-turns <n>]';

export function parseInitArguments(args: string[]): InitOptions {
  const options: InitOptions = {directory: '.'};
  const backend: NonNullable<InitOptions['backend']> = {};
  let directory: string | undefined, visibility: 'private' | 'public' | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!, value = () => {
      const next = args[++index];
      if (next === undefined || next.startsWith('--')) throw Error(`${arg} needs a value. ${usage}`);
      return next;
    };
    if (arg === '--id') options.id = value();
    else if (arg === '--check') (options.checks ??= []).push(value());
    else if (arg === '--backend-cli') backend.cli = value();
    else if (arg === '--model') backend.model = value();
    else if (arg === '--reasoning') backend.reasoning = value();
    else if (arg === '--max-local-heavy' || arg === '--max-agent-turns') {
      const field = arg === '--max-local-heavy' ? 'localHeavy' : 'agentTurns';
      (options.machineLimits ??= {})[field] = machineCapacity(Number(value()),arg);
    }
    else if (arg === '--force') options.force = true;
    else if (arg === '--private' || arg === '--public') visibility = arg.slice(2) as 'private' | 'public';
    else if (arg === '--github') {
      const next = args[index + 1];
      options.github = next && !next.startsWith('--') && next.includes('/') ? {repository: args[++index]} : {};
    } else if (!arg.startsWith('--') && directory === undefined) directory = arg;
    else throw Error(`Unknown init argument ${arg}. ${usage}`);
  }
  if (visibility && !options.github) throw Error('--private and --public apply only with --github.');
  if (options.github && visibility) options.github.visibility = visibility;
  if (Object.keys(backend).length) options.backend = backend;
  return {...options, directory: directory ?? '.'};
}

/** `yolo` is the --yolo/--no-yolo flag; without one the project records the configured default (built-in on). */
export async function initCommand(args: string[], localAppData: string, yolo?: boolean, json=false, state?:string): Promise<void> {
  const {machineLimits: changes,...options}=parseInitArguments(args);
  const machineFile=machineLimitsFile(machineLeasePath({...process.env,LOCALAPPDATA:localAppData}));
  readMachineLimits(machineFile);
  const file = globalConfigFile(localAppData);
  let defaults: ProjectDefaults | undefined;
  if (existsSync(file)) {
    try {
      const {projectDefaults} = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (projectDefaults !== undefined) {
        const {review, codebaseMemory} = projectDefaults;
        if (typeof codebaseMemory !== 'boolean' || ![1, 2, 3].includes(review?.firstPassVerifiers)) throw Error();
        defaults = {parallelism: parseParallelism(projectDefaults.parallelism), review: {firstPassVerifiers: review.firstPassVerifiers},
          codebaseMemory, tracker: parseTrackerConfig(projectDefaults.tracker)};
      }
    } catch { throw Error(`Invalid global project defaults in ${file}. Repair the configuration or run crucible setup.`); }
  }
  const result = await initRepository({...options, state, defaults, yolo: yolo ?? resolvePermissions(localAppData).yolo});
  const project = loadProject(result.file,undefined,state);
  const {warnings,...backend}=describeBackendConfiguration(localAppData,result.file);
  const summary={project: {file: result.file, id: project.id, target: project.target,
    checks: project.bootstrap ? 'bootstrap: declared by the first goal' : [...project.checks.map(check => [check.executable, ...check.args].join(' ')),
      ...(project.ciChecks??[]).map(check=>`${check.name} (GitHub Actions ${check.workflow} on ${check.export?.repository??check.remote})`)]},
    backend,machineLimits:configureMachineLimits(machineFile,changes),machineLimitsFile:machineFile};
  const steering = projectSteeringNotice(project.repo);
  const next=`cd "${result.repo}" and run crucible to describe a goal to the Orchestrator `+
    `(or: crucible intake "${result.file}" <message.txt>).`;
  if(json){
    console.log(JSON.stringify({...summary,changed:result.changed,messages:result.messages.filter(message=>!warnings.includes(message)),warnings,steering,next},null,2));
    return;
  }
  for(const message of result.messages)console.log(message);
  for(const warning of warnings)if(!result.messages.includes(warning))console.log(warning);
  console.log(JSON.stringify(summary,null,2));
  if (steering) console.log(steering);
  console.log('Next: '+next);
}
