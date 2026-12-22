import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {FactoryStore} from '../store.ts';
import {openTracker,parseTrackerConfig,projectTracker,ticketIdentity} from '../project/tracker.ts';
import {projectFile} from './dashboard-actions.ts';
import type {Project} from '../project/project.ts';
import type {TrackerConfig} from '../project/tracker.ts';
import {trackerScopeCommand} from '../project/tracker-scope.ts';
import type {TicketLink} from './dashboard-model.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {installedGit} from '../platform/windows-long-paths.ts';

export interface ProjectTrackerQueue {
  issues: (TicketLink & {identity:string;dependencies:string[];updatedAt?:string;summary?:string;inProgressElsewhere?:true;priority?:[group:number,rank:string,number:string]})[];
  note?:string;
}

const unavailable:ProjectTrackerQueue={issues:[],note:'Could not read the tracker queue. Showing retained work.'};
const namedPriority:Record<string,number>={urgent:0,critical:0,high:1,medium:2,normal:2,low:3};

function priority(label:string):bigint|undefined {
  const value=label.trim().toLowerCase();
  const ranked=/^(?:p\s*|priority[\s:/_-]+p?\s*)(\d+)$/.exec(value);
  if(ranked)return BigInt(ranked[1]!);
  const named=/^priority[\s:/_-]+([a-z]+)$/.exec(value);
  const rank=named&&Object.hasOwn(namedPriority,named[1]!)?namedPriority[named[1]!]:undefined;
  return rank===undefined?undefined:BigInt(rank);
}

function compare(a:bigint,b:bigint){return a<b?-1:Number(a>b);}

const SUMMARY_LENGTH=200;
const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
/** The first line of a ticket's description, as plain text, for the queue row (#79). */
export function ticketSummary(body:string):string|undefined{
  const text=body.replace(/&(?:#(\d+)|([a-z]+));/gi,(entity,code,name)=>code?String.fromCodePoint(Number(code)):entities[name.toLowerCase()]??entity);
  const line=text.split(/\r?\n/).map(value=>value.replace(/\s+/g,' ').trim()).find(Boolean);
  if(!line)return;
  return line.length>SUMMARY_LENGTH?line.slice(0,SUMMARY_LENGTH-1)+'…':line;
}
const unscopedNote='This Azure DevOps tracker has no scope, so the queue lists only the work items Crucible filed or bound. '+
  'Set a scope with '+trackerScopeCommand+'.';

const runGit=promisify(execFile);
/** Listing refs grows with the branches a repository keeps, and a timeout hides external branch tickets, so the limit is generous. */
export const REF_LISTING_TIMEOUT_MS=60_000;

async function externalBranchTickets(repo:string,target:string,env:NodeJS.ProcessEnv){
  const git=installedGit(repo);
  const run=async (...args:string[])=>{
    try{return (await runGit(git,args,{cwd:repo,windowsHide:true,timeout:args[0]==='for-each-ref'?REF_LISTING_TIMEOUT_MS:4000,maxBuffer:4*1024*1024,
      env:projectGitEnvironment(env,{GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'})})).stdout.trim().split(/\r?\n/).filter(Boolean);}
    catch{return undefined;}
  };
  const [refs,remotes]=await Promise.all([run('for-each-ref','--format=%(refname)','refs/heads','refs/remotes'),run('remote')]);
  const remoteRefs=new Map(await Promise.all((remotes??[]).map(async remote=>[remote,await run('ls-remote','--heads','--refs','--',remote)] as const)));
  const branches=(refs??[]).flatMap(ref=>{
    const tracking=/^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref);
    if(tracking)return remoteRefs.get(tracking[1]!)===undefined?[tracking[2]!]:[];
    return [ref.slice('refs/heads/'.length)];
  });
  for(const lines of remoteRefs.values())for(const line of lines??[]){
    const ref=line.split('\t')[1];
    if(ref?.startsWith('refs/heads/'))branches.push(ref.slice('refs/heads/'.length));
  }
  return new Set(branches.filter(branch=>branch!==target&&branch!=='main'&&!branch.startsWith('factory/')).flatMap(branch=>
    [...branch.matchAll(/(?:^|\/)(?:(?:work|issue|ticket|fix|gh|ab)[-/#]?)?#?(\d+)(?=$|[-_/])/gi)].map(match=>String(BigInt(match[1]!)))));
}

/**
 * The tracker setting in force: the project file's when it can be read, else the stored record's. The record can lag the file
 * (a hand edit, an older release), and a removed tracker must stop listing its items (#78).
 */
function currentTracker(state:string,project:Project):TrackerConfig|undefined{
  try{
    const file=projectFile(state,project);
    const value=file&&JSON.parse(readFileSync(file,'utf8'));
    if(value&&typeof value==='object'&&value.id===project.id)return value.tracker===undefined?undefined:parseTrackerConfig(value.tracker);
  }catch{/* An unreadable file keeps the stored setting. */}
  return project.tracker;
}

export async function readProjectTrackerQueue(state:string,id:string,env:NodeJS.ProcessEnv=process.env,copiedState=false):Promise<ProjectTrackerQueue>{
  try{
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true,copiedState});
    let project,landings,config,include:string[]=[];
    try{
      project=store.project(id);landings=store.ticketLandings(id);
      // The setting in force is the project file's (#78).
      config=projectTracker({repo:project.repo,tracker:currentTracker(state,project)});
      // An Azure DevOps queue always lists the work items this project's requests filed or bound (#79).
      if(config.type==='azure-devops'){
        include=store.intakes(id).flatMap(intake=>[...store.tickets(intake.id).map(binding=>binding.ticket?.url),intake.requestedIssue?.url])
          .filter(url=>url!==undefined);
      }
    }finally{store.close();}
    const tracker=openTracker(config,project.repo,env);
    if(!tracker)return {issues:[]};
    const own=include.flatMap(url=>{const ref=tracker.parseRef(url);return ref?[ref.id]:[];});
    const result=await tracker.listOpen(config.type==='azure-devops'?{include:own}:undefined);
    if(!result.ok)return unavailable;
    const note=config.type==='azure-devops'&&!config.scope&&!config.areaPath?{note:unscopedNote}:{};
    const external=result.value.length?await externalBranchTickets(project.repo,project.target,env):new Set<string>();
    const seen=new Set<string>();
    const ranked=result.value.flatMap(({ref,title,body='',labels=[],updatedAt})=>{
      const identity=ticketIdentity(tracker,ref);
      if(!identity||seen.has(identity))return [];
      seen.add(identity);
      const number=BigInt(ref.id);
      const explicit=labels.map(priority).filter(rank=>rank!==undefined).sort(compare)[0];
      const position=/\bQueue position\s+(0*[1-9]\d*)(?![\w-]|\.\d)/i.exec(body)?.[1];
      const group=explicit!==undefined?0:position?1:2;
      const rank=explicit??(position?BigInt(position):number);
      const dependencies=[...body.matchAll(/\bDepends on\s+#(0*[1-9]\d*)(?![\w-]|\.\d)/gi)].flatMap(([,dependency])=>{
        const target=tracker.parseRef('#'+dependency);
        const key=target&&ticketIdentity(tracker,target);
        return key&&key!==identity?[key]:[];
      });
      const landing=landings.get(ref.url);
      const summary=ticketSummary(body);
      const issue={identity,title,url:ref.url,...(summary?{summary}:{}),label:(ref.tracker==='github'?'#':'AB#')+ref.id,dependencies:[...new Set(dependencies)],
        ...((landing&&!landing.commit||external.has(String(number)))?{inProgressElsewhere:true as const}:{}),
        ...(updatedAt&&Number.isFinite(Date.parse(updatedAt))?{updatedAt}:{})};
      return [{group,rank,number,issue:{...issue,priority:[group,String(rank),String(number)] as [number,string,string]}}];
    });
    ranked.sort((a,b)=>a.group-b.group||compare(a.rank,b.rank)||compare(a.number,b.number));
    return {issues:ranked.map(entry=>entry.issue),...note};
  }catch{return unavailable;}
}
