import {createHash, randomUUID} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {BackendBinding,DashboardTask,DecisionRole,FactoryRole,Parallelism,TrackerConfig} from '../contracts/record-types.ts';
import type {ReleaseChannel} from '../contracts/release-version.ts';

export const distributionRoot = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../../' : '../../../', import.meta.url));
export const installationFile = (root: string) => join(root, '.factory', 'installation.json');
const registeredStates = (root: string) => join(root, '.factory', 'installation-states');
const installationIndex = (app: string) => join(app, 'CrucibleInstallations');

export interface TemporalSettings {
  mode: 'bundled' | 'existing';
  address: string;
  namespace: string;
  ui?: string;
  port?: number;
  uiPort?: number;
}

export interface DashboardSettings {
  port: number;
  open: boolean;
  access: 'local' | 'login' | 'link';
  origin?: string;
  logins?: string[];
}

export interface InstallAnswers {
  Q1: string;
  Q2: string;
  Q3: TemporalSettings;
  Q4: BackendBinding;
  Q5: Partial<Record<FactoryRole|DecisionRole, Partial<BackendBinding>>>;
  Q6: boolean;
  Q7: Parallelism;
  Q8: number;
  Q9: DashboardSettings;
  Q10: boolean;
  Q11: string | null;
  Q13: string | null;
  Q14: boolean;
  Q15?: boolean;
  /** Owner authority for the installed superagent: `all` grants it for every project, `ask` leaves it to project setup (#867). */
  Q16?: 'all' | 'ask';
}

export interface ProjectDefaults {
  parallelism: Parallelism;
  review: {firstPassVerifiers: number};
  codebaseMemory: boolean;
  tracker: TrackerConfig;
}

export interface Installation {
  version: 1;
  root: string;
  state: string;
  config: string;
  prefix: string;
  answers: InstallAnswers;
  ownsState?: boolean;
  temporalProject?: string;
  temporalStarted?: boolean;
  dashboardInstance?: string;
  channel?: ReleaseChannel;
  checkForUpdates?: boolean;
  dashboardTask?: DashboardTask;
  /** A setup that stopped: its unfinished steps and the answers they still need, so the next setup resumes them (#867). */
  unfinished?: UnfinishedSetup;
}

export interface UnfinishedSetup {
  steps: string[];
  answers: Partial<Pick<InstallAnswers, 'Q13' | 'Q14' | 'Q16'>>;
  /** The owner gave Q16 outside any connected chat. Versions up to 1.8.3 also kept a chat's refused request, so without this it is not resumed. */
  ownerAsked?: true;
}

/** Resolve the nearest existing parent too, so junction aliases compare before a destination exists. */
export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  let parent = absolute;
  for (;;) {
    try { return resolve(realpathSync.native(parent), relative(parent, absolute)); }
    catch {
      const next = resolve(parent, '..');
      if (next === parent) return absolute;
      parent = next;
    }
  }
}

export const pathKey = (path: string) => process.platform === 'win32' ? canonicalPath(path).toLowerCase() : canonicalPath(path);
export const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);
export const inside = (parent: string, child: string) => {
  const part = relative(pathKey(parent), pathKey(child));
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep));
};

const registeredFile = (directory: string, path: string) =>
  join(directory, createHash('sha256').update(pathKey(path)).digest('hex') + '.json');

function register(directory: string, path: string): void {
  const file = registeredFile(directory, path);
  if (existsSync(file)) return;
  mkdirSync(directory, {recursive: true});
  try { writeFileSync(file, JSON.stringify(canonicalPath(path)) + '\n', {flag: 'wx', mode: 0o600}); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
}

function registered(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter(name => /^[a-f\d]{64}\.json$/.test(name)).map(name => {
    const path = JSON.parse(readFileSync(join(directory, name), 'utf8'));
    if (typeof path !== 'string' || !isAbsolute(path)) throw Error('A registered installation path is invalid. Review ' + directory + '.');
    return path;
  });
}

export const registerInstallation = (app: string, root: string) => register(installationIndex(app), root);
export const knownInstallations = (app: string) => registered(installationIndex(app)).flatMap(root => readInstallation(root) ?? []);
export const knownInstallationStates = (root: string) => registered(registeredStates(root));
export function registerInstallationState(profile: Installation, state: string): void {
  if (!samePath(profile.state, state)) register(registeredStates(profile.root), state);
}

const stateTaskFile = (profile: Installation, state: string) =>
  registeredFile(registeredStates(profile.root), state) + '.dashboard-task';

export function installationStateTask(profile: Installation, state: string): DashboardTask | undefined {
  if (samePath(profile.state, state)) return profile.dashboardTask;
  try { return JSON.parse(readFileSync(stateTaskFile(profile, state), 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function recordInstallationStateTask(profile: Installation, state: string, task?: DashboardTask): void {
  const file = stateTaskFile(profile, state);
  if (!task) { rmSync(file, {force: true}); return; }
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(task) + '\n', {flag: 'wx', mode: 0o600});
    renameSync(temp, file);
  } finally { rmSync(temp, {force: true}); }
}

export const temporalAddressKey = (address: string) =>
  address.toLowerCase().replace(/^(?:localhost|\[::1\]):/, '127.0.0.1:');

export function readInstallation(root: string, {acceptMoved = false} = {}): Installation | undefined {
  const file = installationFile(root);
  let value: Installation & {release?:string};
  try { value = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw Error(`Cannot read ${file}. Restore the installation record before continuing.`);
  }
  if (value?.version !== 1 || typeof value.root !== 'string' || !isAbsolute(value.root) ||
      ![value.state, value.config, value.prefix].every(path => typeof path === 'string' && isAbsolute(path)) ||
      !value.answers?.Q3?.address || !value.answers?.Q9?.port ||
      (value.channel!==undefined && value.channel!=='stable' && value.channel!=='canary') ||
      (value.checkForUpdates!==undefined && typeof value.checkForUpdates!=='boolean'))
    throw Error(`Invalid installation record at ${file}. Restore it before continuing.`);
  if (!samePath(root, value.root)) {
    if (!acceptMoved || lstatSync(value.root, {throwIfNoEntry: false}))
      throw Error(`The installation record at ${file} belongs to ${value.root}. Select that checkout or update the moved installation.`);
    value.root = canonicalPath(root);
    value.answers.Q1 = value.root;
  }
  // Profiles written by the previous installer can carry a redundant release commit.
  delete value.release;
  // A malformed record of a stopped setup only loses the resume hint, never the installation.
  if (value.unfinished !== undefined && (!Array.isArray(value.unfinished?.steps) ||
      value.unfinished.steps.some(step => typeof step !== 'string') || typeof value.unfinished.answers !== 'object' || !value.unfinished.answers))
    delete value.unfinished;
  if (value.unfinished?.answers.Q16 && !value.unfinished.ownerAsked) {
    delete value.unfinished.answers.Q16;
    value.unfinished.steps = value.unfinished.steps.filter((step: string) => step !== 'owner authority');
    if (!value.unfinished.steps.length) delete value.unfinished;
  }
  return value;
}

export function installationEnvironment(profile: Installation, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const temporal = profile.answers.Q3;
  return {...env, CRUCIBLE_DEFAULT_STATE: profile.state,
    CRUCIBLE_CONFIG: profile.config, CRUCIBLE_DASHBOARD_PORT: String(profile.answers.Q9.port), CRUCIBLE_DASHBOARD_STATE: profile.state,
    HERDR_TEMPORAL_ADDRESS: temporal.address, HERDR_TEMPORAL_NAMESPACE: temporal.namespace,
    HERDR_TEMPORAL_UI: temporal.ui ?? 'http://127.0.0.1:8233'};
}

export function applyInstallationEnvironment(profile: Installation): void {
  Object.assign(process.env, installationEnvironment(profile));
}
