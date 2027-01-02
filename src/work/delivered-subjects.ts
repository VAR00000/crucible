import {execFileSync} from 'node:child_process';
import {installedGit} from '../platform/windows-long-paths.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import type {FactoryStore,Intake} from '../store.ts';
import {pullRequestView,type PullRequestView} from '../contracts/pull-request.ts';
import {sharedByPush} from '../contracts/ticket-binding.ts';
import type {GoalOutcomeReceipt} from './assignment-result.ts';

/**
 * A delivered ticket's commit on the target, with its first line, so that nobody guesses from the goal's title what was done, and where it is:
 * the project's folder, the branch it was delivered to, the main branch when that is another one, and whether origin has it, where that is known.
 */
export interface DeliveredSubject {outcome:string;ticket?:string;commit:string;subject?:string;folder?:string;branch?:string;target?:string;pushed?:boolean}

const SUBJECT_LENGTH=120;
/** The subject is text that others wrote: one line, bounded, and without characters that move or hide what is printed. */
export function commitSubject(text:string):string|undefined{
  const line=text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu,' ').replace(/\s+/g,' ').trim(),characters=Array.from(line);
  return characters.length>SUBJECT_LENGTH?characters.slice(0,SUBJECT_LENGTH-1).join('')+'…':line||undefined;
}

const git=(repo:string,args:string[],input?:string)=>execFileSync(installedGit(repo),args,{cwd:repo,input,encoding:'utf8',windowsHide:true,timeout:10_000,
  maxBuffer:4*1024*1024,stdio:['pipe','pipe','ignore'],env:projectGitEnvironment(process.env,{GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'})});

/** The refs `mainBranchOf` reads. */
export const mainBranchRefs=['for-each-ref','--format=%(refname) %(symref)','refs/remotes/origin','refs/heads/main','refs/heads/master'];
/** The repository's main branch, and whether it knows an origin. */
export function mainBranchOf(refs:string):{main?:string;remote:boolean}{
  const names=refs.split(/\r?\n/).map(line=>line.trim());
  const main=names.map(line=>/^refs\/remotes\/origin\/HEAD refs\/remotes\/origin\/(.+)$/.exec(line)?.[1]).find(Boolean)??
    ['main','master'].find(name=>names.includes('refs/heads/'+name));
  return {...(main?{main}:{}),remote:names.some(line=>line.startsWith('refs/remotes/origin/'))};
}

/** Which of these commits, with their own history, a branch lacks; undefined where git can't say, as for a branch that is not there. */
function outside(repo:string,commits:string[],ref:string):string[]|undefined{
  try{return git(repo,['rev-list','--stdin'],[...commits,'^'+ref].join('\n')+'\n').split('\n').filter(Boolean);}catch{return undefined;}
}

/** Adds to each delivery of one repository the main branch and whether origin has it. A commit that its branch here lacks, as after a squash merge, stays unknown. */
function locate(repo:string,entries:DeliveredSubject[]):void{
  let refs:ReturnType<typeof mainBranchOf>;
  try{refs=mainBranchOf(git(repo,mainBranchRefs));}catch{return;}
  for(const branch of new Set(entries.flatMap(entry=>entry.branch??[]))){
    const its=entries.filter(entry=>entry.branch===branch),commits=its.map(entry=>entry.commit),holds=(missing:string[]|undefined,commit:string)=>!!missing&&!missing.some(hash=>hash.startsWith(commit.toLowerCase()));
    const here=refs.remote?outside(repo,commits,'refs/heads/'+branch):undefined,there=refs.remote?outside(repo,commits,'refs/remotes/origin/'+branch):undefined;
    for(const entry of its){
      if(refs.main&&refs.main!==branch)entry.target??=refs.main;
      if(holds(here,entry.commit))entry.pushed=holds(there,entry.commit);
    }
  }
}

/** One git call for each repository. A commit that is not in it, as after a merge on the host only, gets no subject. */
function readSubjects(repo:string,commits:string[]):[string,string][]{
  try{
    return git(repo,['log','--no-walk=unsorted','--ignore-missing','--no-show-signature','--format=%H%x00%s','--stdin'],commits.join('\n')+'\n')
      .split('\n').flatMap(line=>{const [hash,subject]=line.split('\0');return hash&&subject!==undefined?[[hash,subject] as [string,string]]:[];});
  }catch{return [];}
}

/** What this request itself put on its target. A ticket that was already satisfied delivered nothing of its own. */
export function delivered(store:FactoryStore,intake:Intake,receipts:readonly GoalOutcomeReceipt[]=[],outcome?:string):DeliveredSubject[]{
  const tickets=store.tickets(intake.id);
  const keys=new Set([...receipts.map(receipt=>receipt.key),...tickets.map(binding=>binding.outcome)]);
  return [...keys].filter(key=>outcome===undefined||key===outcome).flatMap(key=>{
    const receipt=receipts.find(item=>item.key===key),binding=tickets.find(item=>item.outcome===key);
    const settled=binding?.settlement?.outcome==='Delivered'&&!binding.settlement.pending?binding.settlement:undefined;
    if(receipt?receipt.status!=='Delivered'||receipt.satisfaction:!settled||settled.alreadySatisfied||settled.unchanged)return [];
    const commit=receipt?.deliveredCommit??settled?.commit??settled?.deliveredCommits?.at(-1);
    if(!commit||!/^[0-9a-f]{7,64}$/i.test(commit))return [];
    const {tracker,id}=binding?.ticket??{};
    return [{outcome:key,...id?{ticket:(tracker==='github'?'#':'AB#')+id}:{},commit}];
  });
}

export function deliveredSubjectsOf(store:FactoryStore,goals:{intake:Intake;receipts?:readonly GoalOutcomeReceipt[];outcome?:string}[]){
  const found=new Map<string,DeliveredSubject[]>(),repos=new Map<string,DeliveredSubject[]>();
  for(const {intake,receipts,outcome} of goals){
    try{
      const entries=delivered(store,intake,receipts,outcome);
      if(!entries.length)continue;
      found.set(intake.id,entries);
      const project=intake.temporalProject??store.project(intake.project),{repo}=project;
      for(const entry of entries)Object.assign(entry,{folder:repo,branch:project.delivery?.branch??project.target,...project.delivery?{target:project.delivery.integration}:{}});
      repos.set(repo,[...repos.get(repo)??[],...entries]);
    }catch{/* A request whose record cannot be read shows no commit. */}
  }
  for(const [repo,entries] of repos){
    const subjects=readSubjects(repo,[...new Set(entries.map(entry=>entry.commit))]);
    for(const entry of entries){
      const subject=commitSubject(subjects.find(([hash])=>hash.startsWith(entry.commit.toLowerCase()))?.[1]??'');
      if(subject)entry.subject=subject;
    }
    locate(repo,entries.filter(entry=>subjects.some(([hash])=>hash.startsWith(entry.commit.toLowerCase()))));
  }
  return found;
}

export const deliveredSubjects=(store:FactoryStore,intake:Intake,receipts?:readonly GoalOutcomeReceipt[],outcome?:string)=>
  deliveredSubjectsOf(store,[{intake,receipts,outcome}]).get(intake.id)??[];

/** The pull request of a goal as a command or a message shows it. Work that ended without a change of its own has none to come (#1270). */
export function shownPullRequest(store:FactoryStore,intake:Intake,ended:boolean,receipts?:readonly GoalOutcomeReceipt[]):PullRequestView|undefined{
  const view=pullRequestView(intake.pullRequest,sharedByPush(store.tickets(intake.id)));
  return view&&!view.url&&ended&&!delivered(store,intake,receipts).length?undefined:view;
}
