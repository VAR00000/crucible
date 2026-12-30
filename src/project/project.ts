import {leanCommand,leanFields,type LeanSpec} from '../checks/lean.ts';
import {parseCostBudgets} from '../checks/cost-budget.ts';
import type { Invocation } from '../agents/herdr.ts';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { invocationTimeouts, MAX_TIMEOUT_MS, } from '../platform/timeouts.ts';
import {affectedCheckCli,parseAffectedCheck} from '../checks/affected-checks.ts';
import {assertNotFactoryRepository} from '../platform/self-target.ts';
import {parseTrackerConfig} from './tracker.ts';
import {parseArchitectureSettings} from '../checks/architecture.ts';
import {parseCheckBudget} from '../checks/check-budget.ts';
import {parsePermissions} from '../guard/permissions.ts';
import type {TriageSettings} from '../checks/orchestrator-triage.ts';
import {parseHoldSettings} from '../contracts/owner-hold.ts';
import {parseCiCheck,type CiCheck} from '../checks/ci-check.ts';
import {ConfigurationRuleError} from '../platform/configuration-file-error.ts';
import type {CoverageSpec} from '../checks/coverage-check.ts';
import {appEvidenceCheckName,appEvidenceCli,parseAppEvidenceSetting,type AppEvidence,type AppEvidenceSetting,type AppEvidenceSpec} from '../checks/app-evidence.ts';
import {environmentCheckCli,environmentCheckSpec,parseEnvironments,type EnvironmentProfile} from '../checks/environments.ts';
import type {CheckCommand,Project,StallSettings,ParallelismCaps,Parallelism,IntakeWorkflow} from '../contracts/project-types.ts';
export type {CheckCommand,Project,StallSettings,ParallelismCaps,Parallelism,IntakeWorkflow} from '../contracts/project-types.ts';
import {stallDefaults} from '../contracts/project-types.ts';
export {stallDefaults} from '../contracts/project-types.ts';

type CheckDeclaration=LeanSpec|Omit<CheckCommand,'kind'|'property'> & {kind:'test'} | Omit<CheckCommand,'kind'|'property'> & {kind:'property'} |
  Omit<CheckCommand,'kind'|'executable'|'args'> & {kind:'affected'};
const checkCommandKeys=new Set<keyof CheckCommand>(['name','kind','executable','args','timeoutMs','runOnIntegration',
  'runOnContribution','crossBaseInputs','verificationClass','exclusive','tier','environment']);

export function requiredProjectChecks(project:Pick<Project,'checks'>,internalContribution:boolean):CheckCommand[]{
  return internalContribution?project.checks.filter(check=>check.runOnContribution!==false):project.checks;
}

function parseStallSettings(value:unknown):StallSettings {
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('stall must be an object');
  for(const [key,minutes] of Object.entries(value)){
    if(!Object.hasOwn(stallDefaults,key))throw Error(`Unknown stall setting ${key}`);
    if(!Number.isSafeInteger(minutes)||minutes<=0)throw Error(`stall.${key} must be a positive safe integer in minutes`);
  }
  return value;
}

export function parseParallelism(value:unknown):Parallelism{
  if(value==='auto')return value;
  const caps=value as Record<string,unknown>;
  // stepDownAfterSeconds belonged to the machine leases that 1.5.1 removed. A saved one is accepted and does nothing.
  const keys=['maxParallelTickets','maxAgentsPerTicket','maxLocalJobs','stepDownAfterSeconds'];
  if(!caps||typeof caps!=='object'||Array.isArray(caps)||Object.keys(caps).some(key=>!keys.includes(key))||
    Object.values(caps).some(cap=>!Number.isSafeInteger(cap)||(cap as number)<1))
    throw new Error('parallelism must be "auto" or an object with positive integer maxParallelTickets, maxAgentsPerTicket or maxLocalJobs');
  return caps as ParallelismCaps;
}

export function projectCheckInvocations(author: Pick<Invocation, 'id' | 'directory' | 'cwd'>,
  checks: CheckCommand[], timeoutMs: number, verificationSlot?: true, checkAdmission?:Invocation['checkAdmission'], policyHash?:string, repo?:string, changedFiles:string[]=[]): Invocation[] {
  return checks.map((check, index) => ({ id: `${author.id}-check-${index}`, directory: join(author.directory, `check-${index}`),
    cwd: author.cwd, executable: check.executable, args: check.args, timeoutMs: checkBudget(check, timeoutMs),
    checkName:check.name,checkTier:check.tier??'fast',
    ...(check.mutation?{mutation:{...check.mutation,files:changedFiles}}:{}),...(check.property?{property:true as const}:{}),
    ...(check.coverage?{coverage:{...check.coverage,files:changedFiles}}:{}),
    ...(verificationSlot ? { verificationSlot, ...shortCheckAdmission(check) } : {}),...(checkAdmission?{checkAdmission}:{}),
    ...(check.exclusive&&repo?{exclusiveCheck:exclusiveCheckKey(repo,checkResource(check))}:{}),
    ...(repo?{sharedCheck:{key:exclusiveCheckKey(repo,checkResource(check))}}:{}),
    ...(check.kind==='affected'?{affectedCheck:true as const}:{}),
    ...(policyHash&&checkAdmission?.target&&check.kind==='test'&&!check.runOnIntegration&&validCrossBaseInputs(check.crossBaseInputs)
      ?{crossBaseInputs:{...check.crossBaseInputs,policyHash}}:{}) }));
}

/** Checks against one environment profile share it, whatever their names (#615). */
const checkResource=(check:Pick<CheckCommand,'name'|'environment'>)=>check.environment?'environment:'+check.environment.toLowerCase():check.name;

/** The lock identity of an exclusive check: the project repository and the check's name. */
export function exclusiveCheckKey(repo:string,name:string):string{
  const path=resolve(repo);
  return createHash('sha256').update((process.platform==='win32'?path.toLowerCase():path)+'\0'+name).digest('hex');
}

export function shortCheckAdmission(check: Pick<CheckCommand,'kind'|'verificationClass'>): Pick<Invocation,'verificationClass'> {
  return check.kind==='test'&&check.verificationClass==='short'?{verificationClass:'short'}:{};
}

export function validCrossBaseInputs(value: unknown): value is NonNullable<CheckCommand['crossBaseInputs']> {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1 || !('exclude' in value)) return false;
  return Array.isArray(value.exclude) && value.exclude.every(path => typeof path === 'string' &&
    !/[\\:\0]/.test(path) && path.split('/').every(part => part && part !== '.' && part !== '..'));
}

export function checkBudget(check: Pick<CheckCommand, 'timeoutMs'>, fallback: number): number {
  const budget = check.timeoutMs === undefined ? fallback : check.timeoutMs;
  if (!Number.isSafeInteger(budget) || budget < 0 || budget > MAX_TIMEOUT_MS) {
    throw new Error(`Check timeoutMs must be integer milliseconds from 0 to ${MAX_TIMEOUT_MS}; 0 means no deadline`);
  }
  return budget;
}

/** The per-project file at the repository root; repositories set up before the rename keep herdr-factory.json, which is still read. */
export const PROJECT_FILE='crucible.json',LEGACY_PROJECT_FILE='herdr-factory.json';
/** Project files in the order they are preferred: crucible.json, herdr-factory.json, .factory/project.json. */
export const projectFileCandidates=(repo:string)=>[join(repo,PROJECT_FILE),join(repo,LEGACY_PROJECT_FILE),join(repo,'.factory','project.json')];
/** The name of the repository's root project file: herdr-factory.json while only that exists, else crucible.json. */
export const projectFileName=(repo:string)=>!existsSync(join(repo,PROJECT_FILE))&&existsSync(join(repo,LEGACY_PROJECT_FILE))?LEGACY_PROJECT_FILE:PROJECT_FILE;

/** In a bootstrap repository every assignment also declares the project's checks, which its delivery then runs. */
export function bootstrapAcceptance(project:Pick<Project,'bootstrap'|'repo'>,acceptance:string[]):string[]{
  if(!project.bootstrap)return acceptance;
  const criterion=projectFileName(project.repo)+' declares under `checks` the real commands that build and test '+
    'this project, each as {"name": "...", "executable": "...", "args": ["..."]} run from the repository root without a shell; '+
    "they pass on the candidate, they actually run the project's tests (not vacuous), and the `bootstrap` field is removed. "+
    'Where the stack supports them, include type checking, linting and tests, and measure test coverage with the top-level '+
    '`coverage` object ({"executable": "...", "args": ["..."], "report": "..."} writing an LCOV, Cobertura or Go cover report). '+
    'Ignore generated caches and build output in Git.';
  return acceptance.includes(criterion)?acceptance:[...acceptance,criterion];
}

/** Every project is defined by its check commands; a project without one cannot be delivered. */
export const missingChecks='Declare at least one command under `checks` in the project config (crucible.json).';

export const bootstrapWithChecks='Remove `bootstrap` from the project config (crucible.json): it is only for a repository whose `checks` are still empty.';

/**
 * A check against an environment profile runs through the environment-check wrapper: it proves the connection with the
 * profile's probe, then runs the declared command. It defaults to the full tier, runs one at a time (a shared environment)
 * and skips internal contributions, like hosted CI.
 */
function environmentCheck(check:Omit<CheckCommand,'kind'>&{kind:'test'},environments:EnvironmentProfile[]):CheckCommand{
  if(check.crossBaseInputs!==undefined||check.verificationClass!==undefined)
    throw new ConfigurationRuleError('An environment check cannot reuse results across bases or use a short verification class');
  const spec=environmentCheckSpec(environments,check.environment,{executable:check.executable,args:check.args});
  const {name,timeoutMs,runOnIntegration,tier,exclusive,runOnContribution}=check;
  return {name,kind:'test',executable:process.execPath,args:[environmentCheckCli,JSON.stringify(spec)],environment:spec.environment,
    tier:tier??'full',exclusive:exclusive??true,runOnContribution:runOnContribution??false,
    ...(timeoutMs===undefined?{}:{timeoutMs}),...(runOnIntegration===undefined?{}:{runOnIntegration})};
}

/** A capture starts the app, so it runs as a full, exclusive check on the delivered ticket, not on contributions. */
function appEvidenceCheck(setting:AppEvidenceSetting,environments:()=>EnvironmentProfile[]):CheckCommand{
  const {executable,args,timeoutMs,environment,when,paths,maxImages}=setting;
  const declared={executable,args},evidence={when:when as AppEvidence['when'],...(paths?{paths}:{}),maxImages};
  const wrapped=environment===undefined?undefined:environmentCheckSpec(environments(),environment,declared);
  const spec:AppEvidenceSpec={...evidence,declared,
    command:wrapped?{executable:process.execPath,args:[environmentCheckCli,JSON.stringify(wrapped)]}:declared,
    ...(wrapped?{environment:wrapped.environment}:{})};
  return {name:appEvidenceCheckName,kind:'test',executable:process.execPath,args:[appEvidenceCli,JSON.stringify(spec)],
    tier:'full',exclusive:true,runOnContribution:false,appEvidence:evidence,
    ...(timeoutMs===undefined?{}:{timeoutMs}),...(wrapped?{environment:wrapped.environment}:{})};
}

/** The `kind` values a check declaration may use; a declaration without one is a command (`test`). */
export const checkKinds=['test','property','affected','ci','lean'] as const;

function invalidCheck(check:unknown,problem:string){
  const name=check&&typeof check==='object'&&typeof (check as {name?:unknown}).name==='string'?` ${JSON.stringify((check as {name:string}).name)}`:'';
  return `Invalid project check command${name}: ${problem}`;
}

/** Why a declared check was refused, for the owner and for a Developer repairing a project file. */
function checkProblem(check:unknown):string{
  if(!check||typeof check!=='object'||Array.isArray(check))return 'each check must be an object';
  const declared=check as Record<string,unknown>;
  if(typeof declared.name!=='string')return 'a check needs a string "name"';
  if(!(checkKinds as readonly unknown[]).includes(declared.kind))
    return `kind ${JSON.stringify(declared.kind)} is not valid; use one of ${checkKinds.join(', ')} (or omit kind for a command)`;
  if((declared.kind==='test'||declared.kind==='property')&&(typeof declared.executable!=='string'||!Array.isArray(declared.args)||declared.args.some(arg=>typeof arg!=='string')))
    return 'a command check needs a string "executable" and "args" as an array of strings';
  return 'check the "tier", "exclusive", "runOnIntegration", "runOnContribution", "verificationClass" and "crossBaseInputs" values of this check';
}

/** Every top-level setting of crucible.json. The superagent's settings reference and docs/SETTINGS.md explain each one (invariant 13). */
export const projectSettings=['id','repo','target','deliveryBranches','checks','bootstrap','coverage','mutation','appEvidence','environments','costBudgets','backend','review',
  'maxRepairRounds','triage','holds','intake','planning','architecture','tracker','permissions','remoteWriters','remoteWriterProtectedPaths','parallelism','concurrency',
  'timeouts','checkBudget','cleanChecks','cleanup','stall','codebaseMemory','setup'] as const;

/** The keys inside a setting whose reader drops an unknown one; the other readers refuse it. */
const settingKeys={intake:['workflow'],holds:['ownerTimeoutHours'],
  tracker:['type','repo','organization','project','workItemType','areaPath','closedState','scope']};

/** A misspelled setting would silently do nothing. `autonomy` is a leftover older versions wrote (#970). */
export function unknownSettingWarnings(value:object):string[]{
  const project=value as Record<string,unknown>;
  const strange=(part:unknown,known:readonly string[],where='')=>part&&typeof part==='object'
    ?Object.keys(part).filter(key=>!known.includes(key)&&!key.startsWith('$')).map(key=>where+key):[];
  const unknown=[...strange(project,[...projectSettings,'autonomy']),
    ...(Array.isArray(project.checks)?project.checks:[]).flatMap(check=>check?.kind==='ci'?[]:[
      ...strange(check,[...checkCommandKeys,...(check?.kind==='lean'?leanFields:[]),...(check?.kind==='affected'?['components','sharedPaths','default']:[])],`check ${check?.name}: `),
      ...(check?.kind==='affected'?['components','default']:[]).flatMap(key=>[check[key]].flat()
        .flatMap(command=>strange(command,['executable','args',...(key==='components'?['paths']:[])],`check ${check.name}: ${key}.`)))]),
    ...Object.entries(settingKeys).flatMap(([key,known])=>strange(project[key],known,key+'.'))];
  return unknown.length?[`The project file has settings Crucible does not know, so they do nothing: ${unknown.join(', ')}. Correct the name or remove them.`]:[];
}

/** Reads a project config or committed revision. Init can inspect empty checks for its setup report. */
export function parseProjectChecks(value:{checks?:unknown;bootstrap?:unknown;mutation?:unknown;coverage?:unknown;appEvidence?:unknown;environments?:unknown},
  {allowEmptyChecks=false}: {allowEmptyChecks?:boolean} = {}){
  if (value.bootstrap !== undefined && value.bootstrap !== true) throw new ConfigurationRuleError('bootstrap must be true or absent');
  const declaredChecks=value.checks;
  if (!Array.isArray(declaredChecks) || !declaredChecks.length && !value.bootstrap && !allowEmptyChecks) throw new ConfigurationRuleError(missingChecks);
  if (value.bootstrap && declaredChecks.length) throw new ConfigurationRuleError(bootstrapWithChecks);
  const ciChecks:CiCheck[]=[];
  let parsedEnvironments:EnvironmentProfile[]|undefined;
  const environments=()=>parsedEnvironments??=value.environments===undefined?[]:parseEnvironments(value.environments);
  const checks:CheckCommand[]=declaredChecks.flatMap((declared:CheckDeclaration|CiCheck):CheckCommand[]=>{
    // An ordinary command is the default kind.
    const given=declared&&typeof declared==='object'&&!('kind' in declared)?{...(declared as object),kind:'test'} as CheckDeclaration:declared;
    if(given&&typeof given==='object'&&'environment' in given&&given.kind!=='test')
      throw new ConfigurationRuleError('Only a command check can name an environment');
    if(given?.kind==='ci'){ciChecks.push(parseCiCheck(given));return [];}
    if(given?.kind==='lean')return [leanCommand(given)];
    // A property test runs as any command does; its kind only makes its result stand apart.
    const property=given?.kind==='property',check=given?.kind==='property'?{...given,kind:'test' as const}:given;
    if (!check || typeof check.name !== 'string'
      || (check.runOnIntegration !== undefined && typeof check.runOnIntegration !== 'boolean')
      || (check.runOnContribution !== undefined && typeof check.runOnContribution !== 'boolean')
      || (check.tier !== undefined && check.tier !== 'fast' && check.tier !== 'full')
      || (check.exclusive !== undefined && typeof check.exclusive !== 'boolean')
      || (check.verificationClass !== undefined && (check.kind!=='test'||check.verificationClass!=='short'))
      || (check.crossBaseInputs !== undefined && (check.kind!=='test'||!validCrossBaseInputs(check.crossBaseInputs)))) {
      throw new ConfigurationRuleError(invalidCheck(check,checkProblem(check)));
    }
    if(check.kind==='affected'){
      const {name,timeoutMs,runOnIntegration,runOnContribution,tier,exclusive}=check;
      return [{name,kind:'affected',executable:process.execPath,args:[affectedCheckCli,JSON.stringify(parseAffectedCheck(check))],...(tier?{tier}:{}),...(exclusive?{exclusive}:{}),
        ...(timeoutMs===undefined?{}:{timeoutMs}),...(runOnIntegration===undefined?{}:{runOnIntegration}),
        ...(runOnContribution===undefined?{}:{runOnContribution})}];
    }
    if(check.kind!=='test'||typeof check.executable!=='string'||!Array.isArray(check.args)||
      check.args.some((arg:unknown)=>typeof arg!=='string'))throw new ConfigurationRuleError(invalidCheck(check,checkProblem(check)));
    if(check.environment!==undefined)return [environmentCheck(check,environments())];
    return [{...Object.fromEntries(Object.entries(check).filter(([key])=>checkCommandKeys.has(key as keyof CheckCommand))),
      ...(property?{property:true}:{})} as unknown as CheckCommand];
  });
  if(ciChecks.length&&!checks.length)throw new ConfigurationRuleError('A CI check requires at least one local check');
  const bootstrap=value.bootstrap===true;
  if(value.mutation!==undefined){
    const mutation=value.mutation as {executable?:unknown;args?:unknown;timeoutMs?:number;maxSurvivors?:number};
    if(!mutation||typeof mutation!=='object'||Array.isArray(mutation)||
      Object.keys(mutation).some(key=>!['executable','args','timeoutMs','maxSurvivors'].includes(key))||
      typeof mutation.executable!=='string'||!mutation.executable.trim()||
      !Array.isArray(mutation.args)||mutation.args.some((arg:unknown)=>typeof arg!=='string')||
      mutation.maxSurvivors!==undefined&&(!Number.isSafeInteger(mutation.maxSurvivors)||mutation.maxSurvivors<0))
      throw new ConfigurationRuleError('mutation needs an executable, args, and an optional non-negative maxSurvivors');
    // Keep an invalid empty checks list empty in the setup report.
    if(declaredChecks.length||bootstrap)checks.push({name:'mutation',kind:'test',executable:mutation.executable,args:mutation.args,
      timeoutMs:mutation.timeoutMs,mutation:{maxSurvivors:mutation.maxSurvivors??0}});
  }
  if(value.coverage!==undefined){
    const {executable,args,timeoutMs,...coverage}=parseCoverageSetting(value.coverage);
    if(declaredChecks.length||bootstrap)checks.push({name:'coverage',kind:'test',executable,args,...(timeoutMs===undefined?{}:{timeoutMs}),coverage});
  }
  if(value.appEvidence!==undefined){
    const setting=parseAppEvidenceSetting(value.appEvidence);
    if(setting&&setting.when!=='off'&&(declaredChecks.length||bootstrap))checks.push(appEvidenceCheck(setting,environments));
  }
  if(checks.length&&checks.every(check=>check.environment))throw new ConfigurationRuleError('An environment check requires at least one local check');
  // Environment checks run after every local check passes, in their declared order; the capture runs last of all.
  const stage=(check:CheckCommand)=>check.appEvidence?2:check.environment?1:0;
  checks.sort((a,b)=>stage(a)-stage(b));
  return {checks,ciChecks,bootstrap};
}

const coverageKeys=['executable','args','timeoutMs','report','minLines','minBranches','baseline'];
const relativePath=(path:unknown)=>typeof path==='string'&&!!path.trim()&&!/^(?:[\\/]|[A-Za-z]:)|\0/.test(path)&&
  !path.split(/[\\/]/).includes('..');

/** The top-level `coverage` object: a command that writes an LCOV, Cobertura or Go report, with optional minimums and a ratchet. */
export function parseCoverageSetting(value:unknown):CoverageSpec&{executable:string;args:string[];timeoutMs?:number}{
  const coverage=value as Record<string,unknown>;
  const percent=(key:string)=>coverage[key]===undefined||typeof coverage[key]==='number'&&coverage[key]>=0&&coverage[key]<=100;
  if(!coverage||typeof coverage!=='object'||Array.isArray(coverage)||Object.keys(coverage).some(key=>!coverageKeys.includes(key))||
    typeof coverage.executable!=='string'||!coverage.executable.trim()||
    !Array.isArray(coverage.args)||coverage.args.some((arg:unknown)=>typeof arg!=='string')||
    !relativePath(coverage.report)||!percent('minLines')||!percent('minBranches')||
    coverage.baseline!==undefined&&!relativePath(coverage.baseline))
    throw new ConfigurationRuleError('coverage needs an executable, args and a repository-relative report path, '+
      'with optional minLines and minBranches percentages and a repository-relative baseline file');
  return {executable:coverage.executable,args:coverage.args as string[],report:coverage.report as string,
    ...(coverage.timeoutMs===undefined?{}:{timeoutMs:coverage.timeoutMs as number}),
    ...(coverage.minLines===undefined?{}:{minLines:coverage.minLines as number}),
    ...(coverage.minBranches===undefined?{}:{minBranches:coverage.minBranches as number}),
    ...(coverage.baseline===undefined?{}:{baseline:coverage.baseline as string})};
}

type ProjectOptions=Partial<Pick<Project,'concurrency'|'codebaseMemory'|'cleanChecks'|'cleanup'|'review'|
  'parallelism'|'maxRepairRounds'|'intake'|'planning'|'architecture'|'holds'|'stall'>>&
  {quality?:unknown;remoteWriterProtectedPaths?:unknown;remoteWriters?:unknown};

export function parseProjectOptions(value:ProjectOptions){
  if (value.quality !== undefined)
    throw new ConfigurationRuleError('Built-in quality collectors were removed; declare coverage, mutation or other measurements as commands under `checks` in the project config');
  const remoteWriters = value.remoteWriters as Project['remoteWriters'];
  if(remoteWriters!==undefined&&(!remoteWriters||typeof remoteWriters!=='object'||Array.isArray(remoteWriters)||
    Object.keys(remoteWriters).some(key=>!['enabled','maxConcurrent','runner','codexEnvironment','repository'].includes(key))||
    remoteWriters.enabled!==undefined&&typeof remoteWriters.enabled!=='boolean'||
    remoteWriters.maxConcurrent!==undefined&&(!Number.isSafeInteger(remoteWriters.maxConcurrent)||remoteWriters.maxConcurrent<1)||
    remoteWriters.runner!==undefined&&!['claude','codex','copilot'].includes(remoteWriters.runner)||
    remoteWriters.codexEnvironment!==undefined&&(typeof remoteWriters.codexEnvironment!=='string'||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(remoteWriters.codexEnvironment))||
    remoteWriters.repository!==undefined&&(typeof remoteWriters.repository!=='string'||
      !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)?[A-Za-z\d][A-Za-z\d-]{0,38}\/(?!\.{1,2}(?:\.git)?$)[\w.-]{1,100}$/.test(remoteWriters.repository))))
    throw new ConfigurationRuleError('remoteWriters accepts a boolean enabled, a positive integer maxConcurrent, a runner of claude, codex or copilot, a codexEnvironment ID, and a repository on GitHub as owner/name or its address');
  const protectedPaths: unknown = value.remoteWriterProtectedPaths;
  if (protectedPaths !== undefined && (!Array.isArray(protectedPaths) || protectedPaths.some(path =>
    typeof path !== 'string' || /[\\:\0]/.test(path) ||
    path.replace(/\/$/, '').split('/').some(part => !part || /[. ]$/.test(part))))) {
    throw new ConfigurationRuleError('remoteWriterProtectedPaths must be an array of repository-relative paths');
  }
  if (value.concurrency !== undefined && (!Number.isSafeInteger(value.concurrency) || value.concurrency < 1)) {
    throw new ConfigurationRuleError('Concurrency must be a positive integer');
  }
  if(value.codebaseMemory!==undefined&&typeof value.codebaseMemory!=='boolean')throw new ConfigurationRuleError('codebaseMemory must be a boolean');
  if(value.cleanChecks!==undefined&&typeof value.cleanChecks!=='boolean')throw new ConfigurationRuleError('cleanChecks must be a boolean');
  if(value.cleanup!==undefined&&(!value.cleanup||typeof value.cleanup!=='object'||Array.isArray(value.cleanup)||
    Object.keys(value.cleanup).some((key:string)=>key!=='retainDays')||
    value.cleanup.retainDays!==undefined&&(!Number.isSafeInteger(value.cleanup.retainDays)||value.cleanup.retainDays<0)))
    throw new ConfigurationRuleError('cleanup.retainDays must be a non-negative integer');
  if(value.review!==undefined&&(!value.review||typeof value.review!=='object'||Array.isArray(value.review)||
    Object.keys(value.review).some((key:string)=>key!=='firstPassVerifiers'&&key!=='allowPartialVerifiers')||
    value.review.firstPassVerifiers!==undefined&&(!Number.isSafeInteger(value.review.firstPassVerifiers)||value.review.firstPassVerifiers<1||value.review.firstPassVerifiers>3)))
    throw new ConfigurationRuleError('review must be {"firstPassVerifiers":1} with 1 to 3 passes');
  if(value.review?.allowPartialVerifiers!==undefined&&typeof value.review.allowPartialVerifiers!=='boolean')
    throw new ConfigurationRuleError('review.allowPartialVerifiers must be a boolean');
  const parallelism=value.parallelism===undefined?undefined:parseParallelism(value.parallelism);
  if(value.maxRepairRounds!==undefined&&(!Number.isSafeInteger(value.maxRepairRounds)||value.maxRepairRounds<1))throw new ConfigurationRuleError('maxRepairRounds must be a positive integer');
  if(value.intake!==undefined&&(!value.intake||typeof value.intake!=='object'||!['suggest','skip','auto'].includes(value.intake.workflow)))
    throw new ConfigurationRuleError('intake.workflow must be "suggest", "skip" or "auto"');
  const planning=value.planning as Project['planning'];
  if(planning!==undefined&&(!planning||typeof planning!=='object'||Array.isArray(planning)||
    Object.keys(planning).some(key=>key!=='requireCaseBlock')||
    planning.requireCaseBlock!==undefined&&typeof planning.requireCaseBlock!=='boolean'))
    throw new ConfigurationRuleError('planning.requireCaseBlock must be a boolean');
  const architecture=value.architecture===undefined?undefined:parseArchitectureSettings(value.architecture);
  const holds=value.holds===undefined?undefined:parseHoldSettings(value.holds);
  const stall=value.stall===undefined?undefined:parseStallSettings(value.stall);
  return {parallelism,planning,architecture,holds,stall,remoteWriters,protectedPaths:protectedPaths as string[]|undefined};
}

/** One directory name followed by `/*`, outside the names Crucible and Git keep for themselves. */
export const deliveryBranchPrefix=(pattern:unknown):pattern is string=>typeof pattern==='string'&&
  /^[A-Za-z0-9_][A-Za-z0-9_-]*\/\*$/.test(pattern)&&!/^(factory|crucible|refs|HEAD)\//i.test(pattern);

export function loadProject(filename: string, text = readFileSync(filename, 'utf8'), state?:string,
  {allowEmptyChecks=false}: {allowEmptyChecks?:boolean} = {}): Project {
  const value = JSON.parse(text);
  if (!value || typeof value.id !== 'string' || !value.id.trim()
    || typeof value.repo !== 'string' || typeof value.target !== 'string') throw new ConfigurationRuleError('Invalid project configuration');
  const deliveryBranches:unknown=value.deliveryBranches;
  if(deliveryBranches!==undefined&&(!Array.isArray(deliveryBranches)||deliveryBranches.some(pattern=>!deliveryBranchPrefix(pattern))))
    throw new ConfigurationRuleError('deliveryBranches must be an array of branch prefixes such as ["feature/*","VR/*"].');
  const {checks,ciChecks,bootstrap}=parseProjectChecks(value,{allowEmptyChecks});
  const {parallelism,planning,architecture,holds,stall,remoteWriters,protectedPaths}=parseProjectOptions(value);
  const tracker=value.tracker===undefined?undefined:parseTrackerConfig(value.tracker);
  const triage=value.triage===undefined?undefined:parseTriageSettings(value.triage);
  if(value.costBudgets!==undefined)parseCostBudgets(value.costBudgets,'project');
  const timeBudget=value.checkBudget===undefined?undefined:parseCheckBudget(value.checkBudget);
  const permissions=value.permissions===undefined?undefined:parsePermissions(value.permissions);
  const environments=value.environments===undefined?undefined:parseEnvironments(value.environments);
  const project = { id: value.id, configFile:resolve(filename), repo: resolve(dirname(filename), value.repo), target: value.target, checks,checkSource:'configured' as const,codebaseMemory:value.codebaseMemory,maxRepairRounds:value.maxRepairRounds,
    ...(deliveryBranches?{deliveryBranches}:{}),
    concurrency: value.concurrency, timeouts: value.timeouts, ...(bootstrap ? { bootstrap: true as const } : {}),
    ...(ciChecks.length?{ciChecks}:{}),
    ...(remoteWriters===undefined?{}:{remoteWriters:{enabled:remoteWriters.enabled??false,maxConcurrent:remoteWriters.maxConcurrent??4,
      ...(remoteWriters.runner?{runner:remoteWriters.runner}:{}),...(remoteWriters.codexEnvironment?{codexEnvironment:remoteWriters.codexEnvironment}:{}),
      ...(remoteWriters.repository?{repository:remoteWriters.repository}:{})}}),
    ...(protectedPaths===undefined?{}:{remoteWriterProtectedPaths:protectedPaths}),
    ...(stall?{stall}:{}),...(planning?{planning}:{}),
    ...(value.cleanChecks===undefined?{}:{cleanChecks:value.cleanChecks as boolean}),
    ...(value.cleanup?.retainDays===undefined?{}:{cleanup:{retainDays:value.cleanup.retainDays as number}}),
    ...(value.review?.firstPassVerifiers!==undefined||value.review?.allowPartialVerifiers!==undefined?{review:{
      ...(value.review.firstPassVerifiers===undefined?{}:{firstPassVerifiers:value.review.firstPassVerifiers as number}),
      ...(value.review.allowPartialVerifiers===undefined?{}:{allowPartialVerifiers:value.review.allowPartialVerifiers as boolean}),
    }}:{}),
    ...(tracker?{tracker}:{}),...(architecture?{architecture}:{}),...(timeBudget?{checkBudget:timeBudget}:{}),...(permissions?{permissions}:{}),...(value.intake?{intake:{workflow:value.intake.workflow as IntakeWorkflow}}:{}),
    ...(typeof value.autonomy==='string'&&value.autonomy?{autonomy:value.autonomy}:{}),...(triage?{triage}:{}),...(holds?{holds}:{}),...(parallelism?{parallelism}:{}),
    ...(environments?.length?{environments}:{}) };
  assertNotFactoryRepository(project.repo,undefined,false,state);
  const timeouts = invocationTimeouts(project);
  for (const check of project.checks) checkBudget(check, timeouts.check);
  return project;
}

export function parseTriageSettings(value:unknown):TriageSettings {
  const settings=value as Record<string,unknown>;
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||Object.keys(settings).some(key=>key!=='autoApply'&&key!=='narrowingRounds'))
    throw Error('triage accepts only narrowingRounds');
  // triage.autoApply was removed (#970): the owner decides every proposal. A leftover false changes nothing; true no longer has a meaning.
  if(settings.autoApply!==undefined&&settings.autoApply!==false)
    throw new ConfigurationRuleError('triage.autoApply was removed: Crucible always asks you before it applies a ruling, split or narrowing. Delete the setting.');
  const rounds=settings.narrowingRounds;
  if(rounds!==undefined&&(typeof rounds!=='number'||!Number.isSafeInteger(rounds)||rounds<1))
    throw Error('triage.narrowingRounds must be a positive integer');
  return rounds===undefined?{}:{narrowingRounds:rounds as number};
}
