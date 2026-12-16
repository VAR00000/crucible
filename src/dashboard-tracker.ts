import {execFile} from 'node:child_process';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {FactoryStore} from './store.ts';
import {openTracker,projectTracker,ticketIdentity} from './tracker.ts';
import type {TicketLink} from './dashboard-model.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {installedGit} from './windows-long-paths.ts';

export interface ProjectTrackerQueue {
  issues: (TicketLink & {identity:string;dependencies:string[];updatedAt?:string;inProgressElsewhere?:true;priority?:[group:number,rank:string,number:string]})[];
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

export async function readProjectTrackerQueue(state:string,id:string,env:NodeJS.ProcessEnv=process.env,copiedState=false):Promise<ProjectTrackerQueue>{
  try{
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true,copiedState});
    let project,landings;
    try{project=store.project(id);landings=store.ticketLandings(id);}finally{store.close();}
    const tracker=openTracker(projectTracker(project),project.repo,env);
    if(!tracker)return {issues:[]};
    const result=await tracker.listOpen();
    if(!result.ok)return unavailable;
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
      const issue={identity,title,url:ref.url,label:(ref.tracker==='github'?'#':'AB#')+ref.id,dependencies:[...new Set(dependencies)],
        ...((landing&&!landing.commit||external.has(String(number)))?{inProgressElsewhere:true as const}:{}),
        ...(updatedAt&&Number.isFinite(Date.parse(updatedAt))?{updatedAt}:{})};
      return [{group,rank,number,issue:{...issue,priority:[group,String(rank),String(number)] as [number,string,string]}}];
    });
    ranked.sort((a,b)=>a.group-b.group||compare(a.rank,b.rank)||compare(a.number,b.number));
    return {issues:ranked.map(entry=>entry.issue)};
  }catch{return unavailable;}
}
