import {spawnSync} from 'node:child_process';
import {ConfigurationRuleError} from './configuration-file-error.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {redactCredentials} from './report-output.ts';
import {commandLaunch} from './windows-command.ts';

/**
 * Environment profiles (#615): how a project reaches its real environments (test tenant, staging, a shared database).
 * Crucible stores only HOW to connect. Sign-in stays with each tool's own signed-in session, so a profile never holds a
 * password, token or key, and Crucible knows nothing about what the environment is.
 */
export const environmentLevels=['unattended','ask-first','read-only'] as const;
/** unattended: agents read and run checks without asking. ask-first: every run needs the owner's go. read-only: agents only read. */
export type EnvironmentLevel=typeof environmentLevels[number];
export const environmentToolKinds=['mcp','cli','connector'] as const;
export interface EnvironmentTool {name:string;kind:typeof environmentToolKinds[number];access:'read'|'write';note?:string}
export interface EnvironmentCommand {executable:string;args:string[];timeoutMs?:number}
export interface EnvironmentProfile {
  name:string;
  purpose:string;
  level:EnvironmentLevel;
  /** Which tool holds the signed-in session and which account label to use. Labels only, never a credential. */
  signIn?:{tool:string;account:string};
  tools:EnvironmentTool[];
  /** A cheap read that proves the connection works, run from the repository root without a shell. */
  probe:EnvironmentCommand;
}

export const DEFAULT_PROBE_TIMEOUT_MS=30_000;
const MAX_PROBE_TIMEOUT_MS=5*60_000;
const profileKeys=new Set(['name','purpose','level','signIn','tools','probe']);
const toolKeys=new Set(['name','kind','access','note']);
const commandKeys=new Set(['executable','args','timeoutMs']);
const secretKey=/pass(?:word|wd)?|secret|token|api[-_]?key|private[-_]?key|credential|cookie|connection[-_]?string/i;
/** A flag that passes a credential inline, such as --password=x or --client-secret x. */
const secretFlag=/^(?:--?|\/)(?:[\w-]*-)?(?:pwd|pass(?:word|wd)?|secret|token|access-token|api-?key|private-key|credential|sas)(?:=|$)/i;
const secretAssignment=/(?:^|[;&?\s])(?:password|pwd|secret|token|api[-_]?key|accountkey|sharedaccesskey|sig)=/i;
const userInfo=/^[a-z][\w+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;
const label=(value:unknown,max=100)=>typeof value==='string'&&!!value.trim()&&value.trim()===value&&value.length<=max&&!/[\p{Cc}\p{Cf}]/u.test(value);
const environmentName=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(value);
const noSecrets='Crucible stores only how to connect to an environment and relies on the tools\' own signed-in sessions. It never stores passwords, tokens or keys';

function rejectSecretKeys(value:Record<string,unknown>,allowed:Set<string>,where:string){
  for(const key of Object.keys(value)){
    if(allowed.has(key))continue;
    if(secretKey.test(key))throw new ConfigurationRuleError(`${noSecrets}: remove ${key} from ${where}.`);
    throw new ConfigurationRuleError(`Unknown field ${key} in ${where}.`);
  }
}

function assertNoCredential(text:string,where:string){
  if(redactCredentials(text)!==text||secretAssignment.test(text)||userInfo.test(text))
    throw new ConfigurationRuleError(`${noSecrets}: ${where} looks like it carries a credential. Sign in with the tool instead.`);
}

export function parseEnvironmentCommand(value:unknown,where:string):EnvironmentCommand{
  const command=value as Record<string,unknown>;
  if(!command||typeof command!=='object'||Array.isArray(command))throw new ConfigurationRuleError(`${where} needs an executable and args.`);
  rejectSecretKeys(command,commandKeys,where);
  const {executable,args,timeoutMs}=command;
  if(typeof executable!=='string'||!executable.trim()||!Array.isArray(args)||args.some(arg=>typeof arg!=='string')||
    timeoutMs!==undefined&&(!Number.isSafeInteger(timeoutMs)||(timeoutMs as number)<1||(timeoutMs as number)>MAX_PROBE_TIMEOUT_MS))
    throw new ConfigurationRuleError(`${where} needs an executable, string args and an optional timeoutMs from 1 to ${MAX_PROBE_TIMEOUT_MS}.`);
  const words=[executable,...args as string[]];
  for(const [index,word] of words.entries()){
    const next=words[index+1];
    if(secretFlag.test(word)&&(word.includes('=')||next!==undefined&&!next.startsWith('-')))
      throw new ConfigurationRuleError(`${noSecrets}: ${where} passes ${word.split('=')[0]} on the command line. Sign in with the tool instead.`);
    assertNoCredential(word,where);
  }
  return {executable,args:args as string[],...(timeoutMs===undefined?{}:{timeoutMs:timeoutMs as number})};
}

function parseTool(value:unknown,where:string):EnvironmentTool{
  const tool=value as Record<string,unknown>;
  if(!tool||typeof tool!=='object'||Array.isArray(tool))throw new ConfigurationRuleError(`${where} must be an object.`);
  rejectSecretKeys(tool,toolKeys,where);
  if(!label(tool.name)||!environmentToolKinds.includes(tool.kind as never)||tool.access!=='read'&&tool.access!=='write'||
    tool.note!==undefined&&!label(tool.note,300))
    throw new ConfigurationRuleError(`${where} needs a name, a kind (mcp, cli or connector), access (read or write) and an optional note.`);
  assertNoCredential(tool.name as string,where);
  if(tool.note)assertNoCredential(tool.note as string,where);
  return {name:tool.name as string,kind:tool.kind as EnvironmentTool['kind'],access:tool.access,...(tool.note?{note:tool.note as string}:{})};
}

/** The project's `environments` list. Each profile has a unique name, a purpose, a level, its tools and a probe. */
export function parseEnvironments(value:unknown):EnvironmentProfile[]{
  if(!Array.isArray(value))throw new ConfigurationRuleError('environments must be an array of environment profiles.');
  const names=new Set<string>();
  return value.map((item,index)=>{
    const profile=item as Record<string,unknown>;
    const where=`environment ${environmentName(profile?.name)?profile.name:index+1}`;
    if(!profile||typeof profile!=='object'||Array.isArray(profile))throw new ConfigurationRuleError(`${where} must be an object.`);
    rejectSecretKeys(profile,profileKeys,where);
    if(!environmentName(profile.name))
      throw new ConfigurationRuleError('An environment name uses 1 to 40 letters, digits, - or _, starting with a letter or digit.');
    const key=profile.name.toLowerCase();
    if(names.has(key))throw new ConfigurationRuleError(`Two environments are named ${profile.name}.`);
    names.add(key);
    if(!label(profile.purpose,300))throw new ConfigurationRuleError(`${where} needs a one-line purpose.`);
    assertNoCredential(profile.purpose as string,where+' purpose');
    if(!environmentLevels.includes(profile.level as EnvironmentLevel))
      throw new ConfigurationRuleError(`${where} needs a level: unattended, ask-first or read-only.`);
    let signIn:EnvironmentProfile['signIn'];
    if(profile.signIn!==undefined){
      const value=profile.signIn as Record<string,unknown>;
      if(!value||typeof value!=='object'||Array.isArray(value))throw new ConfigurationRuleError(`${where} signIn needs a tool and an account label.`);
      rejectSecretKeys(value,new Set(['tool','account']),where+' signIn');
      if(!label(value.tool)||!label(value.account))throw new ConfigurationRuleError(`${where} signIn needs a tool and an account label.`);
      assertNoCredential(value.tool as string,where+' signIn');
      assertNoCredential(value.account as string,where+' signIn');
      signIn={tool:value.tool as string,account:value.account as string};
    }
    if(profile.tools!==undefined&&!Array.isArray(profile.tools))throw new ConfigurationRuleError(`${where} tools must be an array.`);
    const tools=((profile.tools??[]) as unknown[]).map((tool,position)=>parseTool(tool,`${where} tool ${position+1}`));
    if(profile.probe===undefined)throw new ConfigurationRuleError(`${where} needs a probe: a cheap read that proves the connection works.`);
    const probe=parseEnvironmentCommand(profile.probe,where+' probe');
    return {name:profile.name,purpose:profile.purpose as string,level:profile.level as EnvironmentLevel,...(signIn?{signIn}:{}),tools,probe};
  });
}

export function findEnvironment(environments:readonly EnvironmentProfile[]|undefined,name:string):EnvironmentProfile|undefined{
  return environments?.find(profile=>profile.name.toLowerCase()===name.toLowerCase());
}

/** Whether an agent may run this profile's probe without asking: ask-first profiles need the owner's go for every run. */
export const unattendedProbe=(profile:Pick<EnvironmentProfile,'level'>)=>profile.level!=='ask-first';

export interface ProbeResult {name:string;ok:boolean;exitCode:number|null;durationMs:number;detail:string}

/** Runs the probe once from the repository root in the caller's environment, so the tools' own sign-ins apply. */
export function runEnvironmentProbe(profile:EnvironmentProfile,repo:string,env:NodeJS.ProcessEnv=process.env):ProbeResult{
  const childEnv=projectGitEnvironment(env);
  const {executable,args,windowsVerbatimArguments}=commandLaunch(profile.probe.executable,profile.probe.args,repo,childEnv);
  const started=Date.now();
  const result=spawnSync(executable,args,{cwd:repo,env:childEnv,encoding:'utf8',windowsHide:true,windowsVerbatimArguments,
    timeout:profile.probe.timeoutMs??DEFAULT_PROBE_TIMEOUT_MS,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe']});
  const durationMs=Date.now()-started;
  const code=(result.error as NodeJS.ErrnoException|undefined)?.code;
  const output=redactCredentials(`${result.stdout??''}\n${result.stderr??''}`).trim().split(/\r?\n/).filter(Boolean);
  const last=output.at(-1)?.slice(-300);
  const ok=!result.error&&result.status===0;
  const detail=ok?`Probe passed in ${(durationMs/1000).toFixed(1)} s.`:
    code==='ENOENT'?`${profile.probe.executable} was not found. Install it or fix the probe's executable.`:
    code==='ETIMEDOUT'||result.signal?`The probe did not finish within ${((profile.probe.timeoutMs??DEFAULT_PROBE_TIMEOUT_MS)/1000)} s.`:
    `The probe failed with exit code ${result.status??'unavailable'}.${last?' Last output: '+last:''}`+
    (profile.signIn?` Check that ${profile.signIn.tool} is signed in as ${profile.signIn.account}.`:'');
  return {name:profile.name,ok,exitCode:result.status,durationMs,detail};
}

/** One line per profile for `crucible env list` and doctor. */
export function describeEnvironment(profile:EnvironmentProfile):string{
  const tools=profile.tools.map(tool=>`${tool.name} (${tool.kind}, ${tool.access})`).join(', ');
  return `${profile.name} [${profile.level}]: ${profile.purpose}`+
    (profile.signIn?` Sign in: ${profile.signIn.tool} as ${profile.signIn.account}.`:'')+
    (tools?` Tools: ${tools}.`:'')+` Probe: ${[profile.probe.executable,...profile.probe.args].join(' ')}.`;
}

export interface EnvironmentRow {name:string;ok:boolean;note:string;warning?:true;info?:true}

/**
 * Doctor's row per profile. Offline doctor and ask-first profiles only describe the profile: an ask-first probe needs
 * the owner's go, which doctor never assumes. A failed probe is a warning; it never blocks the installation.
 */
export function environmentDoctorRows(environments:readonly EnvironmentProfile[],repo:string,{offline=false,probe=runEnvironmentProbe}:
  {offline?:boolean;probe?:(profile:EnvironmentProfile,repo:string)=>ProbeResult}={}):EnvironmentRow[]{
  return environments.map(profile=>{
    const name=`Environment ${profile.name}`;
    if(offline)return {name,ok:true,info:true,note:`${profile.level}; probe not run offline. Run crucible env check ${profile.name}.`};
    if(!unattendedProbe(profile))return {name,ok:true,info:true,
      note:`ask-first; probe not run without the owner's go. Run crucible env check ${profile.name} --yes.`};
    const result=probe(profile,repo);
    return result.ok?{name,ok:true,note:`${profile.level}; ${result.detail}`}:{name,ok:false,warning:true,note:`${profile.level}; ${result.detail}`};
  });
}
