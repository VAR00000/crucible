import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Installation} from '../platform/installation-profile.ts';
import {imageReference,isNewerVersion,validateUpstreamPins,type UpstreamPins} from '../platform/upstream-pins.ts';
import {codebaseMemoryAppData,installedCodebaseMemory} from '../memory/codebase-memory.ts';
import type {CommandResult} from './installer-system.ts';

/**
 * The programs Crucible runs on, brought to at least the versions its release was tested with (upstream.json). Nothing here
 * installs a program that is missing or moves one back, and a tool that cannot be updated never undoes the Crucible update.
 */
export type ToolName='Codebase Memory'|'Herdr'|'Temporal';
export interface ToolUpdate {
  name:ToolName; from:string; to:string;
  /** Docker images to download while everything still runs. */
  images?:string[];
  /** Known beforehand: this version cannot move, and why. */
  refused?:string;
}
export interface ToolOutcome {name:ToolName; from:string; to:string; status:'updated'|'left'|'down'; detail?:string}

/** What reading and moving the tools needs from the installation; tests supply fakes. */
export interface ToolSystem {
  env:NodeJS.ProcessEnv;
  run(command:string,args:string[],cwd?:string):CommandResult;
}
interface ComposeService {
  moveRefusal(service:string,info:{Image:string;Labels:Record<string,string>},pinned:string):string|undefined;
}

const versionIn=(text:string)=>/\d+\.\d+\.\d+/.exec(text)?.[0];
const tagOf=(image:string)=>image.replace(/@sha256:.*$/,'').split(':').at(-1)??'';

/** While this file exists, only an update may start the Temporal containers (deploy/temporal/compose-service.mjs). */
export const unfinishedTemporalUpdate=(profile:Installation):string=>join(profile.state,'temporal','temporal-update.json');

async function temporalUpdate(system:ToolSystem,profile:Installation,pins:UpstreamPins):Promise<ToolUpdate|undefined>{
  // Only the containers that setup created. An existing server and a manual installation belong to the owner.
  if(profile.answers.Q3.mode!=='bundled'||!profile.temporalProject)return;
  const wanted:Record<string,string>={temporal:imageReference(pins.images.temporalServer),postgres:imageReference(pins.images.postgres),ui:imageReference(pins.images.ui)};
  const format='{{.Label "com.docker.compose.service"}} {{.Image}} {{.Label "com.temporal.server.version"}}';
  const listed=system.run('docker',['ps','--all','--no-trunc','--filter',`label=com.docker.compose.project=${profile.temporalProject}`,'--format',format],profile.root);
  const to=pins.images.temporalServer.tag;
  if(!listed.ok)return {name:'Temporal',from:'its version',to,refused:`Docker did not answer. ${listed.error??''}`.trim()};
  const found=listed.text.split(/\r?\n/).map(line=>line.trim().split(' ')).filter(([service])=>service!==undefined&&service in wanted);
  const compose=():Promise<ComposeService>=>import(pathToFileURL(join(profile.root,'deploy','temporal','compose-service.mjs')).href);
  const server=found.find(([service])=>service==='temporal'),from=server?.[2]||tagOf(server?.[1]??'')||'its version';
  const images=[...Object.values(wanted),imageReference(pins.images.adminTools)];
  // Cut off, for example by a power failure: finish it, whichever containers are left. Its previous images are here, so no download may stop it.
  if(existsSync(unfinishedTemporalUpdate(profile)))return {name:'Temporal',from,to};
  if(!server)return;
  const behind=found.filter(([service,image='',label])=>image!==wanted[service!]&&!isNewerVersion(tagOf(wanted[service!]!),label||tagOf(image)));
  // A newer server stays, and so does everything beside it.
  if(!behind.length||isNewerVersion(to,from))return;
  const service=await compose();
  for(const [name,image='',label] of found){
    if(name==='ui')continue;
    const refused=service.moveRefusal(name!,{Image:image,Labels:label?{'com.temporal.server.version':label}:{}},wanted[name!]!);
    if(refused)return {name:'Temporal',from,to,refused};
  }
  if(from!==to)return {name:'Temporal',from,to,images};
  const [part='',image='']=behind[0]!;
  return {name:'Temporal',from:`${from} (${part} ${tagOf(image)})`,to:`${to} (${part} ${tagOf(wanted[part]!)})`,images};
}

/** The tools older than the versions that `commit` was tested with. */
export async function toolUpdates(system:ToolSystem,profile:Installation,commit:string):Promise<ToolUpdate[]>{
  const text=system.run('git',['show',`${commit}:upstream.json`],profile.root);
  let pins:UpstreamPins;
  try{pins=validateUpstreamPins(JSON.parse(text.text));}
  catch{return [];}
  const found:ToolUpdate[]=[];
  const memory=await installedCodebaseMemory(codebaseMemoryAppData(system.env)),memoryPin=pins.codebaseMemory.version;
  if(memory&&isNewerVersion(memory.version,memoryPin))found.push({name:'Codebase Memory',from:memory.version,to:memoryPin});
  const herdr=system.run('hc',['--version']),running=herdr.ok?versionIn(herdr.text):undefined;
  if(running&&isNewerVersion(running,pins.herdrCore.version))found.push({name:'Herdr',from:running,to:pins.herdrCore.version});
  const temporal=await temporalUpdate(system,profile,pins);
  if(temporal)found.push(temporal);
  return found;
}

/** Moves one tool, with the installed release's own code. */
export function moveTool(system:ToolSystem,profile:Installation,tool:ToolUpdate):CommandResult{
  // Herdr verifies its own download, does nothing when it is already newer, and keeps its terminals running.
  if(tool.name==='Herdr')return system.run('hc',['update','--json','--version',tool.to]);
  const step=tool.name==='Temporal'?'temporal':'codebase-memory';
  // No time limit: each step has its own, and killing the Temporal step would leave its data between two versions.
  const result=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',join(profile.root,'scripts','update.mjs'),step],
    {cwd:profile.root,env:system.env,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024,stdio:['ignore','pipe','pipe']});
  const failed=result.stderr?.split(/\r?\n/).filter(line=>line.trim()&&!line.startsWith('Update finished')).join(' ');
  return {ok:result.status===0,text:result.stdout??'',...(result.status===0?{}:{error:failed||result.error?.message||'It gave no reason.'})};
}

export interface ToolHost {
  print(line:string):void;
  move(tool:ToolUpdate):CommandResult;
  download(image:string):CommandResult;
  /** Whether a worker runs that has to stop before Temporal or Herdr restarts, also one that an unfinished pause left. */
  working():boolean;
  pause():Promise<unknown>;
  /** Ends the pause made here; a pause of the owner's own stays. */
  resume():Promise<unknown>;
  temporalAnswers():Promise<boolean>;
}

/**
 * Codebase Memory installs beside the running copy. Temporal and Herdr restart, so Crucible pauses around them: steps that
 * may run only once finish first, no agent works on a server that is copied, and every goal goes on afterwards.
 * `down` means that Temporal did not come back: Crucible then stays paused, because nothing could continue.
 */
export async function updateTools(host:ToolHost,tools:ToolUpdate[]):Promise<ToolOutcome[]>{
  const outcomes:ToolOutcome[]=[];
  const settle=(tool:ToolUpdate,status:ToolOutcome['status'],detail?:string)=>{
    outcomes.push({name:tool.name,from:tool.from,to:tool.to,status,...(detail?{detail}:{})});
    host.print(status==='updated'?`${tool.name} ${tool.from} -> ${tool.to}.${detail?' '+detail:''}`:
      `${tool.name} was not updated to ${tool.to}. ${detail??''}`.trim());
  };
  const restarting:ToolUpdate[]=[];
  for(const tool of tools){
    if(tool.refused){settle(tool,'left',tool.refused);continue;}
    if(tool.name==='Codebase Memory'){
      const moved=host.move(tool);
      settle(tool,moved.ok?'updated':'left',moved.ok?undefined:moved.error||'It gave no reason.');
      continue;
    }
    const missing=(tool.images??[]).map(image=>host.download(image)).find(result=>!result.ok);
    if(missing)settle(tool,'left',`Its images could not be downloaded, so nothing was stopped. ${missing.error??''}`.trim());
    else restarting.push(tool);
  }
  if(!restarting.length)return outcomes;
  if(restarting.some(tool=>tool.name==='Herdr'))
    host.print('Herdr is older than the version this release was tested with, so Crucible updates it too, also for your own use of it. Open terminals keep running.');
  // Without Temporal no goal can go on or be paused: its update is then what brings everything back.
  const pausing=host.working()&&await host.temporalAnswers();
  if(pausing){
    host.print(`Pausing Crucible while ${restarting.map(tool=>tool.name).join(' and ')} restart${restarting.length>1?'':'s'}. Your goals continue afterwards.`);
    try{await host.pause();}
    catch(error){
      const reason=`Crucible could not pause for it: ${(error as Error).message}`;
      for(const tool of restarting)settle(tool,'left',reason);
      await host.resume();
      return outcomes;
    }
  }
  let down=false;
  for(const tool of restarting){
    const moved=host.move(tool);
    if(moved.ok){settle(tool,'updated',/Backed up .*/.exec(moved.text)?.[0]);continue;}
    down=tool.name==='Temporal'&&!await host.temporalAnswers();
    settle(tool,down?'down':'left',moved.error||moved.text.trim()||'It gave no reason.');
  }
  if(pausing&&!down)await host.resume();
  return outcomes;
}
