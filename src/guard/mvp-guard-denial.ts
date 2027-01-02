import {closeSync,fstatSync,lstatSync,openSync,readdirSync,readFileSync,readSync} from 'node:fs';
import {join} from 'node:path';
import type {Invocation} from '../agents/herdr.ts';
import type {Release} from '../platform/release.ts';
import {projectCheckStepHold} from '../checks/project-check-step.ts';

type Denial={type:string;invocation:string;command?:string;at?:string;reason:string;rule?:string;observed?:boolean;buildStep?:string;revision?:boolean};

export function guardDenials(invocationDirectory:string,id?:string,recent=false):Denial[]{
 const directory=join(invocationDirectory,'mvp-guard'),file=join(directory,'events.jsonl');
 try{
  if(!lstatSync(directory).isDirectory()||!lstatSync(file).isFile())return [];
  const fd=openSync(file,'r');
  try{
   const stat=fstatSync(fd);
   if(!stat.isFile()||stat.nlink!==1)return [];
   const offset=recent?Math.max(0,stat.size-128*1024):0;
   let contents:string;
   if(offset){
    const buffer=Buffer.alloc(stat.size-offset),read=readSync(fd,buffer,0,buffer.length,offset);
    contents=buffer.toString('utf8',0,read);
   }else contents=readFileSync(fd,'utf8');
   return contents.split('\n').slice(offset?1:0).flatMap(line=>{
    try {
     const row=JSON.parse(line) as Denial;
     return typeof row?.invocation==='string'&&(id===undefined||row.invocation===id)&&['tool.read_denied','tool.guard_denied'].includes(row.type)
      &&typeof row.reason==='string'&&row.reason&&(row.observed===undefined||typeof row.observed==='boolean')?[row]:[];
    }catch{return [];}
   });
  }finally{closeSync(fd);}
 }catch{return [];}
}

export function guardDenialsByRelease(states:readonly string[],history:readonly Release[]){
 const releases=history.flatMap(entry=>{
  const at=Date.parse(entry.activatedAt);
  return Number.isFinite(at)?[{at,counts:{release:entry.id,version:entry.version,observed:0,enforced:0}}]:[];
 }).sort((a,b)=>a.at-b.at);
 const unknown={release:'unknown',version:undefined,observed:0,enforced:0};
 const directories=states.flatMap(state=>[join(state,'native'),join(state,'invocations')]);
 while(directories.length){
  const directory=directories.pop()!;
  try{
   if(!lstatSync(directory).isDirectory())continue;
   for(const entry of readdirSync(directory,{withFileTypes:true})){
    if(!entry.isDirectory()||entry.isSymbolicLink())continue;
    if(entry.name==='codex-skills')continue;
    if(entry.name!=='mvp-guard'){
     directories.push(join(directory,entry.name));
     continue;
    }
    for(const denial of guardDenials(directory)){
     const at=Date.parse(denial.at??'');
     const counts=releases.findLast(release=>release.at<=at)?.counts??unknown;
     counts[denial.observed===true?'observed':'enforced']++;
    }
   }
  }catch{/* A retained run may disappear during cleanup. */}
 }
 return [...releases.map(release=>release.counts),...(unknown.observed||unknown.enforced?[unknown]:[])];
}

/** Match the reported delivery blocker to this invocation's native guard evidence. */
export function blockedByMvpGuard(invocation:Invocation,reported:unknown){
 const reference=reported as {command?:unknown;at?:unknown}|undefined;
 if(invocation.agent?.role!=='developer'||typeof reference?.command!=='string'||!reference.command||
  typeof reference.at!=='string'||!reference.at)return;
 const denial=guardDenials(invocation.directory,invocation.id,true).findLast(row=>row.observed!==true&&row.command===reference.command&&row.at===reference.at);
 if(!denial)return;
 if(typeof denial.buildStep==='string'&&/^[\w.:-]+$/.test(denial.buildStep))
  return {hold:projectCheckStepHold('npm run '+denial.buildStep)};
 if(denial.revision===true){
  // The owner can bring the commits in, or say how to go on. That the worker may not is the rule, not a fault.
  const branch=invocation.mvpGit?.target??'the target branch';
  return {waiting:{reason:`The Developer needs commits that are not part of this ticket, for \`${reference.command}\`. `+
    `A ticket can use only its own work, earlier work on the same ticket, and what is on ${[branch,...invocation.mvpGit?.integration?[invocation.mvpGit.integration]:[]].join(' or ')}.`,
   resumeCondition:`Bring those commits into ${branch}, or say how the ticket goes on without them.`}};
 }
 const rule=typeof denial.rule==='string'&&denial.rule?' (rule '+denial.rule+')':'';
 return {failure:'Crucible fault. The worker guard denied '+reference.command+rule+'. '+denial.reason};
}
