import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {CliBackend} from './backend-config.ts';
import type {EnvironmentProfile} from './environments.ts';
import {processIdentity} from './process-identity.ts';

/**
 * Investigation-route MCP servers (#855). A profile tool of kind `mcp` names a server from the owner's own CLI
 * configuration. Copilot and Codex load every server the owner configured, so for them Crucible attaches nothing and
 * instead disables each profile server it does not attach (ask-first, write tools, missing credentials). Claude runs
 * with `--strict-mcp-config`, so only the attached servers, written to a private temporary file for the session,
 * load at all. A definition is read at launch and never stored in Crucible state.
 */
const RESERVED=/^herdr_factory/i;
const serverName=/^[\w-]{1,64}$/;
const TEMP_PREFIX='crucible-env-mcp-';
type Server=Record<string,unknown>;
type Json=Record<string,unknown>;
interface Options {env?:NodeJS.ProcessEnv;platform?:NodeJS.Platform}

const isTable=(value:unknown):value is Json=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** Every profile `mcp` tool name, and the subset an unattended or read-only profile offers as a read tool. */
function profileNames(environments:readonly EnvironmentProfile[]|undefined){
 const all=new Set<string>(),candidates=new Set<string>(),blocked=new Set<string>();
 for(const profile of environments??[])for(const tool of profile.tools){
  if(tool.kind!=='mcp')continue;
  all.add(tool.name);
  // A server also named by an ask-first profile or as a write tool is never attached: its tools cannot be limited to reads.
  if(profile.level==='ask-first'||tool.access!=='read')blocked.add(tool.name);else candidates.add(tool.name);
 }
 return {all:[...all],candidates:[...candidates],blocked};
}

/** Names of the `mcp` read tools an unattended or read-only profile gives the investigation route (before availability). */
export function environmentMcpNames(environments:readonly EnvironmentProfile[]|undefined):string[]{
 const {candidates,blocked}=profileNames(environments);
 return candidates.filter(name=>!blocked.has(name));
}

/** Headless turns attach no servers: every profile `mcp` read tool is unavailable there. */
export const environmentMcpAllUnavailable=(environments:readonly EnvironmentProfile[]|undefined):Set<string>=>new Set(profileNames(environments).all);

/** Why a profile `mcp` read tool is unavailable, for the `environments` line: a name another tool or an ask-first profile blocks, else a server the owner's configuration does not offer. */
export function environmentMcpReasons(environments:readonly EnvironmentProfile[]|undefined,names:Iterable<string>):Map<string,string>{
 const {blocked}=profileNames(environments);
 return new Map([...names].map(name=>[name,blocked.has(name)?'blocked: also named by a write tool or an ask-first profile':'not configured or disabled by the owner']));
}

/** Every profile `mcp` server minus those the launch attached, computed from the current profiles so an edited profile is never stale. */
export const environmentMcpMissing=(environments:readonly EnvironmentProfile[]|undefined,attached:readonly string[]=[]):string[]=>
 profileNames(environments).all.filter(name=>!attached.includes(name));

const home=(env:NodeJS.ProcessEnv)=>env.USERPROFILE||env.HOME||homedir();
const readJson=(path:string):Json=>{
 try{const value=JSON.parse(readFileSync(path,'utf8'));return isTable(value)?value:{};}catch{return {};}
};
const servers=(value:unknown):Record<string,Server>=>isTable(value)?value as Record<string,Server>:{};
const strings=(value:unknown):string[]=>Array.isArray(value)?value.filter((item):item is string=>typeof item==='string'):[];

/** Compare paths as Claude keys them: forward slashes, no trailing slash, case-insensitive on Windows. */
const pathKey=(path:string,platform:NodeJS.Platform)=>{
 const value=path.replaceAll('\\','/').replace(/\/+$/,'');
 return platform==='win32'?value.toLowerCase():value;
};

/**
 * Claude, in precedence order: user scope, the project's `.mcp.json` servers the owner approved, then this project's
 * local scope (`projects["<path>"].mcpServers` in `.claude.json`). A `.mcp.json` server the owner never approved, or
 * disabled, is not taken: Claude itself would not load it without that approval.
 */
function claudeServers(repo:string,env:NodeJS.ProcessEnv,platform:NodeJS.Platform):Record<string,Server>{
 const config=env.CLAUDE_CONFIG_DIR,user=readJson(config?join(config,'.claude.json'):join(home(env),'.claude.json'));
 const wanted=pathKey(repo,platform),projects=servers(user.projects);
 const key=Object.keys(projects).find(candidate=>pathKey(candidate,platform)===wanted),local=key?projects[key]:undefined;
 const settings=[readJson(join(config||join(home(env),'.claude'),'settings.json')),readJson(join(repo,'.claude','settings.json')),
  readJson(join(repo,'.claude','settings.local.json')),local??{}];
 const all=settings.some(item=>item.enableAllProjectMcpServers===true);
 const enabled=new Set(settings.flatMap(item=>strings(item.enabledMcpjsonServers))),disabled=new Set(settings.flatMap(item=>strings(item.disabledMcpjsonServers)));
 const project=Object.fromEntries(Object.entries(servers(readJson(join(repo,'.mcp.json')).mcpServers))
  .filter(([name])=>!disabled.has(name)&&(all||enabled.has(name))));
 return {...servers(user.mcpServers),...project,...servers(local?.mcpServers)};
}
/** Copilot CLI: `mcp-config.json` under COPILOT_HOME (default ~/.copilot). */
const copilotServers=(env:NodeJS.ProcessEnv)=>servers(readJson(join(env.COPILOT_HOME||join(home(env),'.copilot'),'mcp-config.json')).mcpServers);

/* A small TOML reader for Codex's config.toml: tables, dotted keys, inline tables, arrays, strings in all four forms. */
function parseToml(text:string):Json{
 let i=0;const n=text.length,root:Json=Object.create(null);
 const fail=():never=>{throw Error('Invalid TOML');};
 const spaces=()=>{while(i<n&&(text[i]===' '||text[i]==='\t'))i++;};
 const skip=()=>{for(;i<n;){const c=text[i]!;if(c===' '||c==='\t'||c==='\r'||c==='\n')i++;else if(c==='#'){while(i<n&&text[i]!=='\n')i++;}else break;}};
 const escapes:Record<string,string>={b:'\b',t:'\t',n:'\n',f:'\f',r:'\r','"':'"','\\':'\\'};
 function string():string{
  const quote=text[i]!,triple=text.startsWith(quote.repeat(3),i);let out='';
  i+=triple?3:1;
  for(;i<n;){
   if(triple?text.startsWith(quote.repeat(3),i):text[i]===quote){i+=triple?3:1;if(triple)while(text[i]===quote){out+=quote;i++;}return out;}
   if(quote==='"'&&text[i]==='\\'){
    const next=text[i+1]!;
    if(next==='u'||next==='U'){const length=next==='u'?4:8;out+=String.fromCodePoint(parseInt(text.slice(i+2,i+2+length),16));i+=2+length;}
    else if(triple&&/\s/.test(next)){i++;while(i<n&&/\s/.test(text[i]!))i++;}
    else{out+=escapes[next]??fail();i+=2;}
    continue;
   }
   if(!triple&&text[i]==='\n')fail();
   out+=text[i++];
  }
  return fail();
 }
 function key():string{
  if(text[i]==='"'||text[i]==="'")return string();
  const match=/^[A-Za-z0-9_-]+/.exec(text.slice(i,i+256));if(!match)fail();
  i+=match![0].length;return match![0];
 }
 function path():string[]{const parts=[key()];for(spaces();text[i]==='.';spaces()){i++;spaces();parts.push(key());}return parts;}
 function value():unknown{
  const c=text[i];
  if(c==='"'||c==="'")return string();
  if(c==='['){i++;const list:unknown[]=[];for(skip();text[i]!==']';skip()){list.push(value());skip();if(text[i]===',')i++;else if(text[i]!==']')fail();}i++;return list;}
  if(c==='{'){
   i++;const table:Json=Object.create(null);
   for(skip();text[i]!=='}';skip()){const parts=path();spaces();if(text[i++]!=='=')fail();spaces();assign(table,parts,value());skip();if(text[i]===',')i++;else if(text[i]!=='}')fail();}
   i++;return table;
  }
  let match=/^[^\s,\]}#]+/.exec(text.slice(i,i+256));if(!match)fail();
  // A TOML datetime may separate date and time with a space: `1979-05-27 07:32:00Z`.
  const stamp=/^\d{4}-\d\d-\d\d [0-2]\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?/.exec(text.slice(i,i+64));
  if(stamp)match=stamp;
  i+=match![0].length;return match![0]==='true'?true:match![0]==='false'?false:match![0];
 }
 function descend(from:Json,parts:string[]):Json{
  let table=from;
  for(const part of parts){
   let next=table[part];
   if(next===undefined)next=table[part]=Object.create(null);
   if(Array.isArray(next))next=next.at(-1);
   if(!isTable(next))fail();
   table=next as Json;
  }
  return table;
 }
 function assign(table:Json,parts:string[],item:unknown){descend(table,parts.slice(0,-1))[parts.at(-1)!]=item;}
 let current=root;
 for(skip();i<n;skip()){
  if(text[i]==='['){
   const array=text[i+1]==='[';i+=array?2:1;spaces();const parts=path();spaces();
   if(text[i]!==']')fail();i++;if(array){if(text[i]!==']')fail();i++;}
   if(array){const parent=descend(root,parts.slice(0,-1)),last=parts.at(-1)!,added:Json=Object.create(null);
    (Array.isArray(parent[last])?parent[last] as unknown[]:(parent[last]=[])as unknown[]).push(added);current=added;}
   else current=descend(root,parts);
  }else{const parts=path();spaces();if(text[i++]!=='=')fail();spaces();assign(current,parts,value());}
  spaces();if(text[i]==='#')while(i<n&&text[i]!=='\n')i++;
  if(i<n&&text[i]!=='\n'&&text[i]!=='\r')fail();
 }
 return root;
}
/** Parse failures of owner config files seen since the last `takeConfigWarnings`: the launch prints them, so the owner knows exclusions may be off. */
const configWarnings:string[]=[];
export const takeConfigWarnings=():string[]=>configWarnings.splice(0);
const readToml=(path:string):Json=>{
 if(!existsSync(path))return {};
 try{return parseToml(readFileSync(path,'utf8').replace(/^\uFEFF/,''));}
 catch(error){configWarnings.push(`Environment MCP: could not parse ${path} (${error instanceof Error?error.message:String(error)}); its servers are not seen, so Crucible adds no exclusions for them.`);return {};}
};

/**
 * Codex's configured servers and whether each is enabled, from CODEX_HOME `config.toml` and, when the user config marks the
 * project trusted, the project's `.codex/config.toml` layer (its settings win). Limits: the app-server `config/read` call
 * that Crucible's catalog preflight uses runs in a short-lived process before the Orchestrator launches and its result is
 * not carried to the launch, so the files are read directly; managed/system config layers and profile-scoped overrides are
 * not seen, and an unparseable file counts as no servers.
 */
function codexServers(repo:string,env:NodeJS.ProcessEnv,platform:NodeJS.Platform):Map<string,boolean>{
 const user=readToml(join(env.CODEX_HOME||join(home(env),'.codex'),'config.toml')),found=new Map<string,boolean>();
 const layers=[servers(user.mcp_servers)];
 const wanted=pathKey(repo,platform),projects=servers(user.projects);
 const key=Object.keys(projects).find(candidate=>pathKey(candidate,platform)===wanted);
 if(key&&projects[key]?.trust_level==='trusted')layers.push(servers(readToml(join(repo,'.codex','config.toml')).mcp_servers));
 for(const layer of layers)for(const [name,definition] of Object.entries(layer)){
  const enabled=isTable(definition)&&typeof definition.enabled==='boolean'?definition.enabled:found.get(name)??true;
  found.set(name,enabled);
 }
 return found;
}

const usable=(name:string)=>serverName.test(name)&&!RESERVED.test(name);
/** What the owner's configuration offers for one CLI: loadable server names, every configured name, and Claude's definitions. */
function owned(cli:CliBackend,repo:string,{env=process.env,platform=process.platform}:Options){
 if(cli==='codex'){const found=codexServers(repo,env,platform);return {names:new Set([...found].filter(([,on])=>on).map(([name])=>name)),configured:new Set(found.keys()),definitions:{} as Record<string,Server>};}
 const definitions=cli==='claude'?claudeServers(repo,env,platform):copilotServers(env),names=new Set(Object.keys(definitions));
 return {names,configured:names,definitions};
}

/**
 * Codex splits a `-c` key on `.` without unquoting, so a name outside `[\w-]+` cannot be addressed and gets no exclusion
 * (an inline-table override of `mcp_servers` is not known to merge rather than replace the owner's table). Such a server is
 * never attached, so its profile tool is unavailable, but Codex may still load it.
 */
const exclusion=(cli:CliBackend,name:string)=>cli==='codex'?(/^[\w-]+$/.test(name)?['-c',`mcp_servers.${name}.enabled=false`]:[]):cli==='copilot'?['--disable-mcp-server='+name]:[];

export interface EnvironmentMcpPlan {
 cli:CliBackend;
 /** Profile read-tool servers this session loads for the Orchestrator. */
 attached:string[];
 /** Profile read-tool servers this session does not have: not configured, disabled by the owner, or blocked. */
 unavailable:string[];
 /** Every profile `mcp` server not attached; the launch turns each into an exclusion where the CLI loads owner servers by default. */
 excluded:string[];
 /** Launch arguments that need no file: Codex and Copilot exclusions. */
 args:string[];
 definitions:Record<string,Server>;
 /** Owner config files that could not be parsed: their servers are not seen, so exclusions for them may be missing. */
 warnings:string[];
}

/** Decide, from the owner's own configuration, which profile servers are attached and which are excluded. Writes nothing. */
export function planEnvironmentMcp(environments:readonly EnvironmentProfile[]|undefined,cli:CliBackend,repo:string,options:Options={}):EnvironmentMcpPlan{
 const {all,candidates,blocked}=profileNames(environments);
 if(!all.length)return {cli,attached:[],unavailable:[],excluded:[],args:[],definitions:{},warnings:[]};
 takeConfigWarnings();const {names,configured,definitions}=owned(cli,repo,options),warnings=takeConfigWarnings();
 const attached=candidates.filter(name=>!blocked.has(name)&&usable(name)&&names.has(name));
 const unavailable=candidates.filter(name=>!attached.includes(name)),excluded=all.filter(name=>!attached.includes(name));
 // Codex rejects a table with only `enabled`, so it is disabled only where the owner's config defines the server.
 const args=excluded.filter(name=>cli!=='codex'||configured.has(name)).flatMap(name=>exclusion(cli,name));
 return {cli,attached,unavailable,excluded,args,warnings,definitions:Object.fromEntries(attached.map(name=>[name,definitions[name]!]))};
}

/**
 * Arguments for a Codex headless turn (background intake and coordination): it attaches no servers, so every profile server
 * the owner's Codex configuration defines is disabled. Other CLIs need none here (Copilot's come from the plan, Claude is strict).
 */
export function environmentMcpHeadlessArgs(environments:readonly EnvironmentProfile[]|undefined,cli:CliBackend,repo:string,options:Options={}):string[]{
 if(cli!=='codex')return [];
 const {all}=profileNames(environments);if(!all.length)return [];
 takeConfigWarnings();const {configured}=owned(cli,repo,options);
 for(const warning of takeConfigWarnings())process.stderr.write(warning+'\n');
 return all.filter(name=>configured.has(name)).flatMap(name=>exclusion(cli,name));
}

/** Declared read-tool server names this CLI's session will not have. */
export const environmentMcpUnavailable=(environments:readonly EnvironmentProfile[]|undefined,cli:CliBackend,repo:string,
 env:NodeJS.ProcessEnv=process.env,platform:NodeJS.Platform=process.platform):Set<string>=>new Set(planEnvironmentMcp(environments,cli,repo,{env,platform}).unavailable);

export interface EnvironmentMcpLaunch {args:string[];attached:string[];unavailable:string[];excluded:string[];warnings:string[];cleanup:()=>void}

const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch(error){return (error as NodeJS.ErrnoException).code==='EPERM';}};
/**
 * Windows scratch stays under the OS user profile (USERPROFILE, which is `homedir()` there): a provider TEMP override may sit
 * inside a deep state tree (MAX_PATH). Elsewhere it is the OS temporary directory, which honours TMPDIR.
 */
export const environmentMcpScratchRoot=(env:NodeJS.ProcessEnv=process.env,platform:NodeJS.Platform=process.platform):string=>
 platform==='win32'?join(env.USERPROFILE||homedir(),'AppData','Local','Temp'):tmpdir();
const scratchRoot=()=>environmentMcpScratchRoot();

/** Remove `crucible-env-mcp-*` directories whose owning process (pid and creation identity) no longer runs. */
export function sweepEnvironmentMcpDirectories(root:string=scratchRoot()):void{
 let entries:string[];try{entries=readdirSync(root);}catch{return;}
 for(const entry of entries){
  const match=entry.startsWith(TEMP_PREFIX)&&/^(\d+)-/.exec(entry.slice(TEMP_PREFIX.length));if(!match)continue;
  const pid=Number(match[1]),directory=join(root,entry);
  try{
   let owner:{pid?:number;identity?:string}={};try{owner=JSON.parse(readFileSync(join(directory,'owner.json'),'utf8'));}catch{ /* An unmarked directory falls back to its pid. */ }
   const identity=alive(pid)?processIdentity(pid):undefined;
   if(alive(pid)&&(owner.identity===undefined||identity===undefined||identity===owner.identity))continue;
   rmSync(directory,{recursive:true,force:true});
  }catch{ /* A directory that cannot be inspected is left for the next launch. */ }
 }
}

/** Make the plan launchable: only Claude needs a file, a private temporary one removed by `cleanup`. */
export function launchEnvironmentMcp(plan:EnvironmentMcpPlan):EnvironmentMcpLaunch{
 const {attached,unavailable,excluded,warnings}=plan,none={attached,unavailable,excluded,warnings,cleanup:()=>{}};
 if(plan.cli!=='claude'||!attached.length)return {...none,args:plan.args};
 const root=scratchRoot();mkdirSync(root,{recursive:true});sweepEnvironmentMcpDirectories(root);
 const directory=mkdtempSync(join(root,`${TEMP_PREFIX}${process.pid}-`)),file=join(directory,'environment-mcp.json');
 const cleanup=()=>rmSync(directory,{recursive:true,force:true});
 try{
  writeFileSync(join(directory,'owner.json'),JSON.stringify({pid:process.pid,identity:(()=>{try{return processIdentity(process.pid);}catch{return undefined;}})()}));
  writeFileSync(file,JSON.stringify({mcpServers:plan.definitions}),{mode:0o600});
 }catch(error){cleanup();throw error;}
 return {...none,cleanup,args:['--mcp-config',resolve(file)]};
}

/** Plan and launch in one step (no file for Codex and Copilot). */
export const environmentMcpLaunch=(environments:readonly EnvironmentProfile[]|undefined,cli:CliBackend,repo:string,
 env:NodeJS.ProcessEnv=process.env,platform:NodeJS.Platform=process.platform):EnvironmentMcpLaunch=>
 launchEnvironmentMcp(planEnvironmentMcp(environments,cli,repo,{env,platform}));
