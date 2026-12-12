import {existsSync, statSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {describeEnvironment, findEnvironment, runEnvironmentProbe, unattendedProbe, type EnvironmentProfile, type ProbeResult} from './environments.ts';
import {sameProject, selectProject} from './project-selection.ts';
import {loadProject, type Project} from './project.ts';
import {redactCredentials} from './report-output.ts';
import {repositoryState} from './startup.ts';
import {FactoryStore} from './store.ts';

export interface EnvCommandContext {
  /** The superagent identity running the command with --as, if any; it never gives the owner's go. */
  identity?: string;
  /** The project the identity is scoped to. */
  scopeProject?: string;
  /** --yes: the owner gave the go for this run of an ask-first profile. */
  ownerGo?: boolean;
  discoverState?: boolean;
}

/** The project whose environments a command reads: a registered ID, repository directory or project file. */
export function environmentProject(state: string, selector?: string): Project {
  const stateFile = join(state, 'factory.sqlite');
  const store = existsSync(stateFile) ? new FactoryStore(stateFile, {readOnly: true}) : undefined;
  try {
    const selection = selectProject(state, store?.projects() ?? [], selector);
    if (!selection.found && !selection.registered) {
      if (selector && !existsSync(resolve(selector))) throw Error('Unknown project. Provide a registered ID, repository directory or project config.');
      throw Error('Provide a project or run this command inside its Git repository.');
    }
    const configured = selection.file ? loadProject(selection.file, undefined, state, {allowEmptyChecks: true}) : undefined;
    if (configured && selection.registered && !sameProject(selection.registered, configured))
      throw Error('The project config no longer matches the registered project.');
    const project = configured ?? selection.registered;
    if (!project) throw Error('No project config (crucible.json) was found for this repository.');
    return project;
  } finally {
    store?.close();
  }
}

export const environmentView = (profile: EnvironmentProfile) => ({...profile, agentsMayProbe: unattendedProbe(profile), summary: describeEnvironment(profile)});

/** Whether this caller may run the profile's probe now, and why not. */
export function probeRefusal(profile: EnvironmentProfile, context: Pick<EnvCommandContext, 'identity' | 'ownerGo'>): string | undefined {
  if (profile.level !== 'ask-first') return;
  if (context.identity) return `Environment ${profile.name} is ask-first: every run needs the owner's go, so a superagent identity cannot check it. Ask the owner, who runs crucible env check ${profile.name} --yes.`;
  if (!context.ownerGo) return `Environment ${profile.name} is ask-first: every run needs the owner's go. Ask the owner first, then run crucible env check ${profile.name} --yes.`;
}

async function discover(state: string, selector: string | undefined, context: EnvCommandContext) {
  if (context.scopeProject && selector && selector !== context.scopeProject) throw Error('Use the project ID assigned to this superagent.');
  const chosen = selector ?? context.scopeProject;
  if (!context.discoverState) return {state, chosen};
  const location = resolve(chosen ?? '.');
  const stat = statSync(location, {throwIfNoEntry: false});
  if (stat?.isDirectory() || stat?.isFile()) state = await repositoryState(stat.isDirectory() ? location : dirname(location), state);
  return {state, chosen};
}

function fail(message: string, json: boolean): number {
  const text = redactCredentials(message);
  if (json) writeFileSync(1, JSON.stringify({ok: false, error: text}) + '\n');
  else writeFileSync(2, text + '\n');
  return 1;
}

export async function envList(state: string, selector: string | undefined, json: boolean, context: EnvCommandContext = {}): Promise<number> {
  try {
    const found = await discover(state, selector, context);
    const project = environmentProject(found.state, found.chosen);
    const environments = project.environments ?? [];
    if (json) writeFileSync(1, JSON.stringify({ok: true, project: project.id, environments: environments.map(environmentView)}, null, 2) + '\n');
    else writeFileSync(1, (environments.length ? environments.map(describeEnvironment).join('\n') :
      `Project ${project.id} declares no environments. Add them under "environments" in its project config.`) + '\n');
    return 0;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), json);
  }
}

export async function envCheck(state: string, name: string, selector: string | undefined, json: boolean, context: EnvCommandContext = {},
  probe: (profile: EnvironmentProfile, repo: string) => ProbeResult = runEnvironmentProbe): Promise<number> {
  try {
    const found = await discover(state, selector, context);
    const project = environmentProject(found.state, found.chosen);
    const profile = findEnvironment(project.environments, name);
    if (!profile) {
      const known = (project.environments ?? []).map(item => item.name);
      throw Error(`Project ${project.id} has no environment named ${name}.${known.length ? ' Known: ' + known.join(', ') + '.' : ''}`);
    }
    const refusal = probeRefusal(profile, context);
    if (refusal) throw Error(refusal);
    const result = probe(profile, project.repo);
    if (json) writeFileSync(1, JSON.stringify({...result, project: project.id, level: profile.level}, null, 2) + '\n');
    else writeFileSync(result.ok ? 1 : 2, `${profile.name}: ${result.ok ? 'connected' : 'not connected'}. ${result.detail}\n`);
    return result.ok ? 0 : 1;
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), json);
  }
}
