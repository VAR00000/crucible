import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {FactoryStore} from '../store.ts';
import {boundTicketIdentity,confirmedTicketRef,openTracker,parseTrackerConfig,projectTracker,ticketIdentity} from '../project/tracker.ts';
import {githubIssueUrl} from '../contracts/ticket-binding.ts';
import {projectFile} from './dashboard-actions.ts';
import type {Project} from '../project/project.ts';
import type {TicketRef,TrackerConfig} from '../project/tracker.ts';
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
  const line=text.split(/\r?\n/).map(value=>value.replace(/\s+/g,' ').trim().replace(/^#{1,6} /,'')
    .replace(/(?<![\w/*])\*\*(?=\S)([^*]*[^*\s])\*\*(?![\w/*])/g,'$1')).find(Boolean);
  if(!line)return;
  return line.length>SUMMARY_LENGTH?line.slice(0,SUMMARY_LENGTH-1)+'…':line;
}
const unscopedNote='This Azure DevOps tracker has no scope, so the queue lists only the work items Crucible filed or bound. '+
  'Set a scope with '+trackerScopeCommand+'.';

const runGit=promisify(execFile);
/** Listing refs grows with the branches a repository keeps, and a timeout hides external branch tickets, so the limit is generous. */
export const REF_LISTING_TIMEOUT_MS=60_000;

const fillerWords=new Set(['fix','add','update','remove','make','use','the','for','and']);
const wordsOf=(text:string)=>text.toLowerCase().split(/[^\p{L}\p{N}]+/u);
/**
 * The tickets a branch name can mean. A number after a ticket word or `#` (`work-12`, `issue/12`) or standing alone (`fix/12`) is a
 * ticket. In `12-login-form` it may be part of a name, as in `2-factor-login` or `404-page`, so `word` must be in the ticket's
 * title. In a version or date (`release/24-1`) it is none (#1049).
 */
export function branchTickets(branch:string):{number:string;word?:string}[]{
  return [...branch.matchAll(/(?:^|\/)(?:(?:(work|issues?|ticket|gh|ab)|fix)[-/#]?)?(#)?(\d+)(?=$|[-_/])([^/]*)/gi)].flatMap(match=>{
    const [,ticketWord,hash,digits,rest]=match,number=String(BigInt(digits!));
    if(ticketWord||hash)return [{number}];
    if(!rest)return /(?:^|\/)(?:releases?|versions?)$/i.test(branch.slice(0,match.index))?[]:[{number}];
    const word=wordsOf(rest).find(item=>/^\p{L}{3,}/u.test(item)&&!fillerWords.has(item));
    return word?[{number,word}]:[];
  });
}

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
  return branches.filter(branch=>branch!==target&&branch!=='main'&&!branch.startsWith('factory/')).flatMap(branchTickets);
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
    let project,landings,config,include:string[]=[],bound:TicketRef[]=[];
    try{
      project=store.project(id);landings=store.ticketLandings(id);
      // The setting in force is the project file's (#78).
      config=projectTracker({repo:project.repo,tracker:currentTracker(state,project)});
      // An Azure DevOps queue always lists the work items this project's requests filed or bound (#79).
      if(config.type==='azure-devops'){
        include=store.intakes(id).flatMap(intake=>[...store.tickets(intake.id).map(binding=>binding.ticket?.url),intake.requestedIssue?.url])
          .filter(url=>url!==undefined);
      }
      if(config.type==='github')bound=[...store.intakes(id).flatMap(intake=>store.tickets(intake.id).flatMap(({ticket})=>ticket?[ticket]:[])),
        ...[...landings.keys()].map(url=>({tracker:'github' as const,url,id:githubIssueUrl.exec(url)?.[2]??''}))];
    }finally{store.close();}
    const tracker=openTracker(config,project.repo,env);
    if(!tracker)return {issues:[]};
    const own=include.flatMap(url=>{const ref=tracker.parseRef(url);return ref?[ref.id]:[];});
    const result=await tracker.listOpen(config.type==='azure-devops'?{include:own}:undefined);
    if(!result.ok)return unavailable;
    const note=config.type==='azure-devops'&&!config.scope&&!config.areaPath?{note:unscopedNote}:{};
    const external=result.value.length?await externalBranchTickets(project.repo,project.target,env):[];
    // A stored ticket keeps the repository name of its day. After a rename its queue item takes that name's identity, so the
    // goal and the queue still show one ticket (#1047).
    const earlier=new Map<string,TicketRef>(),names=new Set(bound.map(({url})=>url));
    if(result.value.length)for(const ticket of bound){
      const current=await confirmedTicketRef(tracker,ticket);
      if(current&&!names.has(current.url))earlier.set(current.url,ticket);
    }
    const identityOf=(ref:TicketRef)=>{
      const stored=earlier.get(ref.url);
      return stored?boundTicketIdentity(stored):ticketIdentity(tracker,ref);
    };
    const seen=new Set<string>();
    const ranked=result.value.flatMap(({ref,title,body='',labels=[],updatedAt})=>{
      const identity=identityOf(ref);
      if(!identity||seen.has(identity))return [];
      seen.add(identity);
      const number=BigInt(ref.id);
      const explicit=labels.map(priority).filter(rank=>rank!==undefined).sort(compare)[0];
      const position=/\bQueue position\s+(0*[1-9]\d*)(?![\w-]|\.\d)/i.exec(body)?.[1];
      const group=explicit!==undefined?0:position?1:2;
      const rank=explicit??(position?BigInt(position):number);
      const dependencies=[...body.matchAll(/\bDepends on\s+\**(?:AB)?#(0*[1-9]\d*)(?![\w-]|\.\d)/gi)].flatMap(([,dependency])=>{
        const target=tracker.parseRef('#'+dependency);
        const key=target&&identityOf(target);
        return key&&key!==identity?[key]:[];
      });
      const landing=landings.get(earlier.get(ref.url)?.url??ref.url);
      const summary=ticketSummary(body),titleWords=wordsOf(title);
      const issue={identity,title,url:ref.url,...(summary?{summary}:{}),label:(ref.tracker==='github'?'#':'AB#')+ref.id,dependencies:[...new Set(dependencies)],
        ...((landing&&!landing.commit||external.some(branch=>branch.number===String(number)&&(!branch.word||titleWords.includes(branch.word))))?{inProgressElsewhere:true as const}:{}),
        ...(updatedAt&&Number.isFinite(Date.parse(updatedAt))?{updatedAt}:{})};
      return [{group,rank,number,issue:{...issue,priority:[group,String(rank),String(number)] as [number,string,string]}}];
    });
    ranked.sort((a,b)=>a.group-b.group||compare(a.rank,b.rank)||compare(a.number,b.number));
    return {issues:ranked.map(entry=>entry.issue),...note};
  }catch{return unavailable;}
}
