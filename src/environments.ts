import {spawn,spawnSync} from 'node:child_process';
import {ConfigurationRuleError} from './configuration-file-error.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {redactCredentials} from './report-output.ts';
import {commandLaunch,windowsExecutablePath} from './windows-command.ts';
import {fileURLToPath} from 'node:url';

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
const secretFlag=/^(?:--?|\/)(?:[\w-]*-)?(?:pwd|pass(?:word|wd)?|secret|token|access-token|sas-token|api-?key|account-key|key|private-key|credential|sas)(?:=|$)/i;
/** -p and -P with a non-numeric value pass a password (sqlcmd -P x, az login -p x); a number is a port (psql -p 5432). */
const shortPassword=/^-[pP]$/;
/** MySQL clients take the password glued to -p. */
const gluedPasswordClient=/(?:^|[\\/])(?:mysql|mariadb|mysqldump|mysqladmin)(?:\.exe)?$/i;
/** -u/--user may carry user:password (curl -u admin:x). */
const userPassword=/^(?:-u|--user)(?:=.*:.+)?$/;
const secretAssignment=/(?:^|[;&?\s])[\w.-]*(?:pass(?:word|wd)?|pwd|secret|token|key|sig)=/i;
const authorization=/\b(?:authorization:|bearer\s+\S|basic\s+[A-Za-z0-9+/=]{8,})/i;
const userInfo=/^[a-z][\w+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;
const base64Run=/[A-Za-z0-9+/]{40,}={0,2}/g;
/** A long base64 run mixing upper case, lower case and digits, such as a storage account key. */
const longBase64={test:(text:string)=>(text.match(base64Run)??[]).some(run=>/[A-Z]/.test(run)&&/[a-z]/.test(run)&&/\d/.test(run))};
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
  if(redactCredentials(text)!==text||secretAssignment.test(text)||userInfo.test(text)||authorization.test(text)||longBase64.test(text))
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
    const next=words[index+1],value=word.includes('=')||next!==undefined&&!next.startsWith('-');
    const flag=word.split('=')[0]!;
    const refused=secretFlag.test(word)&&value||shortPassword.test(word)&&value&&!/^\d+$/.test(next!)||
      gluedPasswordClient.test(executable)&&/^-p[^\d]/.test(word)||userPassword.test(word)&&(word.includes(':')||!!next?.includes(':'));
    if(refused)throw new ConfigurationRuleError(`${noSecrets}: ${where} passes ${/^-p./.test(flag)?'-p':flag} on the command line. Sign in with the tool instead.`);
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
    if(profile.level==='read-only'&&tools.some(tool=>tool.access==='write'))
      throw new ConfigurationRuleError(`${where} is read-only, so it cannot list a write tool. Remove the tool or choose another level.`);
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

/** Hides credentials a failing tool may print: token shapes, key=value secrets, user:password URLs and long keys. */
export function redactProbeOutput(text:string):string{
  return redactCredentials(text)
    .replace(/([\w.-]*(?:pass(?:word|wd)?|pwd|secret|token|key|sig)=)[^;&\s'"]+/gi,'$1[credential redacted]')
    .replace(/(\b[a-z][\w+.-]*:\/\/[^/\s:@]+:)[^/\s@]+@/gi,'$1[credential redacted]@')
    .replace(/\b(bearer|basic)\s+\S+/gi,'$1 [credential redacted]')
    .replace(base64Run,run=>longBase64.test(run)?'[credential redacted]':run);
}

/** Stops the probe and everything it started: a .cmd shim leaves its child holding the output pipes. */
function stopTree(pid:number|undefined){
  if(!pid)return;
  if(process.platform==='win32'){
    spawnSync('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:15_000});
    return;
  }
  try{process.kill(-pid,'SIGKILL');}catch{try{process.kill(pid,'SIGKILL');}catch{/* already gone */}}
}

/** Runs the probe once from the repository root in the caller's environment, so the tools' own sign-ins apply. */
export function runEnvironmentProbe(profile:EnvironmentProfile,repo:string,env:NodeJS.ProcessEnv=process.env):Promise<ProbeResult>{
  const childEnv=projectGitEnvironment(env);
  const resolved=process.platform==='win32'?windowsExecutablePath(profile.probe.executable,repo,childEnv)??profile.probe.executable:profile.probe.executable;
  const {executable,args,windowsVerbatimArguments}=commandLaunch(resolved,profile.probe.args,repo,childEnv);
  const timeoutMs=profile.probe.timeoutMs??DEFAULT_PROBE_TIMEOUT_MS;
  const started=Date.now();
  return new Promise(resolve=>{
    let output='',timedOut=false,settled=false;
    const finish=(exitCode:number|null,code?:string)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      const durationMs=Date.now()-started;
      const last=redactProbeOutput(output).trim().split(/\r?\n/).filter(Boolean).at(-1)?.slice(-300);
      const ok=!timedOut&&!code&&exitCode===0;
      const detail=ok?`Probe passed in ${(durationMs/1000).toFixed(1)} s.`:
        code==='ENOENT'?`${profile.probe.executable} was not found. Install it or fix the probe's executable.`:
        timedOut?`The probe did not finish within ${timeoutMs/1000} s.`:
        `The probe failed with exit code ${exitCode??'unavailable'}.${last?' Last output: '+last:''}`+
        (profile.signIn?` Check that ${profile.signIn.tool} is signed in as ${profile.signIn.account}.`:'');
      resolve({name:profile.name,ok,exitCode,durationMs,detail});
    };
    const child=spawn(executable,args,{cwd:repo,env:childEnv,windowsHide:true,windowsVerbatimArguments,
      detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']});
    const collect=(chunk:Buffer)=>{output=(output+chunk.toString('utf8')).slice(-64*1024);};
    child.stdout.on('data',collect);
    child.stderr.on('data',collect);
    const timer=setTimeout(()=>{
      timedOut=true;
      stopTree(child.pid);
      // The pipes can stay open in an orphaned grandchild; report the timeout without waiting for them.
      setTimeout(()=>finish(null),2000).unref();
    },timeoutMs);
    child.on('error',error=>finish(null,(error as NodeJS.ErrnoException).code??'error'));
    child.on('close',status=>finish(status));
  });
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
export async function environmentDoctorRows(environments:readonly EnvironmentProfile[],repo:string,{offline=false,env=process.env,probe=runEnvironmentProbe}:
  {offline?:boolean;env?:NodeJS.ProcessEnv;probe?:(profile:EnvironmentProfile,repo:string,env:NodeJS.ProcessEnv)=>Promise<ProbeResult>|ProbeResult}={}):Promise<EnvironmentRow[]>{
  const rows:EnvironmentRow[]=[];
  for(const profile of environments)rows.push(await (async():Promise<EnvironmentRow>=>{
    const name=`Environment ${profile.name}`;
    if(offline)return {name,ok:true,info:true,note:`${profile.level}; probe not run offline. Run crucible env check ${profile.name}${profile.level==='ask-first'?' --yes':''}.`};
    if(!unattendedProbe(profile))return {name,ok:true,info:true,
      note:`ask-first; probe not run without the owner's go. Run crucible env check ${profile.name} --yes.`};
    const result=await probe(profile,repo,env);
    return result.ok?{name,ok:true,note:`${profile.level}; ${result.detail}`}:{name,ok:false,warning:true,note:`${profile.level}; ${result.detail}`};
  })());
  return rows;
}

/** The wrapper the Runner launches for an environment check: it proves the connection, then runs the check's command. */
export const environmentCheckCli=fileURLToPath(new URL(import.meta.url.endsWith('.ts')
  ?'./environment-check-cli.ts':'./environment-check-cli.js',import.meta.url));

export {ENVIRONMENT_UNAVAILABLE_EXIT,environmentUnavailableMarker,environmentUnavailableOutput} from './check-resource-output.ts';

export interface EnvironmentCheckSpec {environment:string;level:EnvironmentLevel;probe:EnvironmentCommand;signIn?:EnvironmentProfile['signIn'];command:{executable:string;args:string[]}}

/**
 * Checks a project may run against an environment: agents run them without asking, so an ask-first profile, whose every
 * run needs the owner's go, cannot have one.
 */
export function environmentCheckSpec(environments:readonly EnvironmentProfile[]|undefined,name:unknown,
  command:{executable:string;args:string[]}):EnvironmentCheckSpec{
  if(typeof name!=='string')throw new ConfigurationRuleError('A check\'s environment must name one of the project\'s environments.');
  const profile=findEnvironment(environments,name);
  if(!profile)throw new ConfigurationRuleError(`The check names environment ${name}, which the project does not declare under environments.`);
  if(profile.level==='ask-first')
    throw new ConfigurationRuleError(`Environment ${profile.name} is ask-first, so the Runner cannot check against it unattended. Use an unattended or read-only environment, or run the check by hand.`);
  return {environment:profile.name,level:profile.level,probe:profile.probe,...(profile.signIn?{signIn:profile.signIn}:{}),command};
}

/**
 * The planning turn's `environments` line (#615): the investigation route reads a declared environment through its
 * profile's read tools and probe only, and proposes environment checks for defects that only show there.
 */
export function environmentsLine(environments:readonly EnvironmentProfile[]|undefined,unavailable:ReadonlySet<string>|ReadonlyMap<string,string>=new Set()):string|undefined{
  if(!environments?.length)return;
  const profiles=environments.map(profile=>{
    // An ask-first environment's every run needs the owner's go from their own terminal, which a planning turn cannot give.
    if(profile.level==='ask-first')return `${profile.name} [ask-first]`;
    const read=profile.tools.filter(tool=>tool.access==='read').map(tool=>`${tool.name} (${tool.kind}${tool.kind==='mcp'&&unavailable.has(tool.name)?', unavailable in this session'+(unavailable instanceof Map?` (${unavailable.get(tool.name)})`:''):''})`);
    return `${profile.name} [${profile.level}]${read.length?' read tools: '+read.join(', '):''}`;
  });
  return `environments: ${profiles.join('; ')}. Investigation route: read an environment only through its read tools and \`crucible env check <name>\`, `+
    'never a write tool, data change or deployment. Never read an ask-first environment yourself: ask the owner to check it in their own terminal and share what they see. '+
    'Reply with what was observed (with evidence), what was ruled out, and the proposed brief. For a defect that only shows in an environment, '+
    'propose an environment check that reproduces it ({"name","environment","executable","args"} in `checks`), never on an ask-first environment.';
}
