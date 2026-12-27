import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import type {Invocation} from '../contracts/invocation.ts';
import {GitDelivery} from '../project/git.ts';
import type {Project} from '../project/project.ts';
import type {IntakeReply} from '../state/intake-reply.ts';

export type PlanningSource=NonNullable<Invocation['planningSource']>;

const listed=60;
/**
 * The planning turn reads in the owner's own folder, so it has to know what there is not part of the target branch. The committed
 * text of each such file is written to `directory`, because a planner may not read Git objects.
 */
export async function planningSource(project:Pick<Project,'repo'|'target'|'delivery'>,directory:string):Promise<PlanningSource|undefined>{
  const git=new GitDelivery();
  const commit=await git.target(project,{refOnly:true}).catch(()=>undefined);
  if(!commit)return;
  const listing=(await git.command(project.repo,'diff','--name-status','--no-renames','--relative','-z',commit,'--')).split('\0');
  const changed=new Map(listing.flatMap((status,index):[string,string][]=>index%2===0&&listing[index+1]?[[listing[index+1]!,status]]:[]));
  const all=[...new Set([...changed.keys(),...await git.untracked(project.repo)])],files:PlanningSource['files']=[];
  let unread=0;
  if(!all.length)return;
  for(const path of all.slice(0,listed)){
    const there=changed.has(path)&&changed.get(path)!=='A';
    const committed=there?await git.commandRaw(project.repo,'show',`${commit}:./${path}`).catch(()=>undefined):undefined;
    // It is in the commit, but its text cannot be shown, such as a submodule.
    if(there&&committed===undefined){unread++;continue;}
    if(committed!==undefined){
      const copy=join(directory,path);
      await mkdir(dirname(copy),{recursive:true});
      await writeFile(copy,committed);
    }
    files.push({path,...(committed===undefined?{absent:true as const}:{})});
  }
  const more=Math.max(0,all.length-listed)+unread;
  return {commit,target:project.target,directory,files,...(more?{more}:{})};
}

/** What the planner reads about it, after everything else. */
export function planningSourceText({commit,target,directory,files,more}:PlanningSource):string{
  const names=(items:PlanningSource['files'])=>items.map(({path})=>JSON.stringify(path)).join(', ');
  const kept=files.filter(file=>!file.absent),absent=files.filter(file=>file.absent);
  return `\n\nThe project is commit ${commit} of ${target}. The folder you read in is the owner's own and also holds work that is not in that commit.`+
    (kept.length?` For these files read the committed text in ${directory} instead: ${names(kept)}.`:'')+
    (absent.length?` These do not exist in the project yet: ${names(absent)}.`:'')+(more?` ${more} more ${more===1?'file differs':'files differ'}.`:'')+
    ' The other text in the folder is private and unfinished: never quote it, copy it or make it part of an outcome, an acceptance criterion or a ticket. '+
    'You may name such a file in `message` and `notes` as being in the way.';
}

const aboutUncommitted=/\b(?:uncommitted|un-committed|unstaged|not (?:yet )?committed|stashed|working (?:tree|folder|copy|directory))\b/i;
/** A line without its comment or list marks, so that a plan that quotes only the words is found too. */
const words=(line:string)=>line.trim().replace(/^[\s/#*<!\-;]+/,'').replace(/[\s*/>-]+$/,'');

/** Text as it reads, whatever its line breaks, marks and capitals. */
const reads=(text:string)=>text.replace(/[\s`]+/g,' ').trim().toLowerCase();

/** Why this plan speaks of the owner's unfinished work instead of the target branch, or undefined. */
export async function uncommittedInPlan(reply:Pick<IntakeReply,'brief'|'plan'>,invocation:Pick<Invocation,'cwd'|'stdin'|'planningSource'>):Promise<string|undefined>{
  const source=invocation.planningSource,items=[...reply.brief?[reply.brief]:[],...reply.plan??[]];
  if(!source||!items.length)return;
  const criteria=items.flatMap(item=>[item.outcome,...item.acceptance]);
  const text=[...criteria,...items.flatMap(item=>item.ticket&&'title' in item.ticket?[item.ticket.title,item.ticket.body??'']:[])].join('\n');
  const refused=(file:string)=>`The plan makes the owner's uncommitted work in ${file} part of the ticket. That text is private and not in ${source.target}: `+
    'plan from the committed file only and leave it out of every outcome, criterion and ticket. `notes` may name the file as being in the way.';
  // The owner may have written the same words in the request: then they are asked for. The input holds the request as JSON.
  const asked=reads((invocation.stdin??'').replace(/\\(.)/g,(_,mark:string)=>'nrt'.includes(mark)?' ':mark));
  for(const {path:file,absent} of source.files){
    if(criteria.some(line=>aboutUncommitted.test(line)&&line.includes(file)&&!asked.includes(reads(line))))return refused(file);
    const now=await readFile(join(invocation.cwd,file),'utf8').catch(()=>undefined);
    if(!now||now.length>1_000_000)continue;
    const committed=absent?'':await readFile(join(source.directory,file),'utf8').catch(()=>'');
    // A path or another single token says nothing of the owner's work.
    if([...new Set(now.split(/\r?\n/).map(words))].some(line=>line.length>=20&&/\s/.test(line)&&text.includes(line)&&!committed.includes(line)&&
      !asked.includes(reads(line))))return refused(file);
  }
}
