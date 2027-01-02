import type {Project} from '../project/project.ts';
import type {TicketSettlement} from '../contracts/ticket-binding.ts';
import type {RequestedPullRequest} from '../contracts/pull-request.ts';
import {heldOn} from '../project/delivery-match.ts';
import {GitDelivery} from '../project/git.ts';
import {pullRequestHost,type HostedPullRequest,type PullRequestResult} from '../project/pull-request.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {installedGit} from '../platform/windows-long-paths.ts';
import {mainBranchOf,mainBranchRefs} from './delivered-subjects.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execute=promisify(execFile);
export const readGit=async(repo:string,...args:string[])=>(await execute(installedGit(repo),args,{cwd:repo,windowsHide:true,timeout:10_000,maxBuffer:16*1024*1024,
  env:projectGitEnvironment(process.env,{GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'})})).stdout.trim();
export const commitOf=(repo:string,name:string)=>readGit(repo,'rev-parse','--verify','--quiet',name+'^{commit}').catch(()=>'');

/** What a ticket delivered: its last commit, and the whole range where that is known. */
export type DeliveredRange=Pick<TicketSettlement,'commit'|'deliveredCommits'>;
export const lastCommit=({commit,deliveredCommits}:DeliveredRange)=>commit??deliveredCommits?.at(-1);

/**
 * The branch to ask the host about, and whether the main branch of origin has this delivery. The delivery branch itself comes first, also
 * after a merge that removed it. Otherwise it is the only branch that holds the work, now or when it was last seen. Several say nothing
 * about which pull request was meant, because later work starts from there too.
 */
async function branchOf(repo:string,target:string,commits:string[],remembered?:string):Promise<{name?:string;seen?:true;inMain:boolean}>{
  const refs=await readGit(repo,...mainBranchRefs),{main}=mainBranchOf(refs);
  const holding=(await Promise.all(commits.map(commit=>readGit(repo,'for-each-ref','--format=%(refname)','--contains',commit,'refs/remotes/origin'))))
    .map(found=>found.split(/\r?\n/).filter(Boolean).map(ref=>ref.slice('refs/remotes/origin/'.length)).filter(name=>name!=='HEAD'));
  const branches=holding[0]!.filter(name=>holding.every(names=>names.includes(name))),inMain=main!==undefined&&branches.includes(main),own=target!==main;
  // A pull request from there may hold an earlier ticket of the goal while a later one is not pushed yet.
  if(own&&holding.some(names=>names.includes(target)))return {name:target,seen:true,inMain};
  if(remembered)return {name:remembered,...(branches.includes(remembered)?{seen:true as const}:{}),inMain};
  if(!inMain&&main!==undefined&&branches.length===1)return {name:branches[0]!,seen:true,inMain};
  // Where it stands in origin without this work, nobody pushed the work there.
  const behind=refs.split(/\r?\n/).some(line=>line.trim()==='refs/remotes/origin/'+target);
  return {...(own&&!behind?{name:target}:{}),inMain};
}

/** The branch that these commits were delivered to, and the pull requests that the host has from there. `listed` is absent while there is no branch to ask about, or no host that Crucible knows. */
export async function pullRequestsOf(repo:string,{target,delivery}:Pick<Project,'target'|'delivery'>,commits:string[],remembered:string|undefined,env:NodeJS.ProcessEnv,signal?:AbortSignal):
  Promise<Awaited<ReturnType<typeof branchOf>>&{listed?:PullRequestResult<HostedPullRequest[]>}>{
  const branch=await branchOf(repo,delivery?.branch??target,commits,remembered);
  const host=branch.name===undefined?undefined:pullRequestHost(await readGit(repo,'remote','get-url','origin'),repo,env,{timeoutMs:30_000,signal});
  return {...branch,...(host?{listed:await host.from(branch.name!)}:{})};
}

/** The branch that a goal's pull request comes from, as far as this is known. */
export const branchFrom=({target,delivery}:Pick<Project,'target'|'delivery'>,record:RequestedPullRequest|undefined)=>record?.branch??delivery?.branch??target;

/** Those that were merged at this time or later, the first one first. */
export const mergedSince=(pulls:HostedPullRequest[],from:number)=>pulls.filter(({state,ended})=>state==='merged'&&Date.parse(ended??'')>=from).sort((a,b)=>Date.parse(a.ended!)-Date.parse(b.ended!));

/**
 * Whether a merged pull request brought this ticket's work. A merge after the delivery proves nothing: the work may never have been pushed.
 * So its last commit, as the host names it, has to hold the work. Where this clone lacks that commit, as after a change on the host, what the
 * branch held while it was not merged yet (`seen`) still says yes. Undefined while neither is known. The branch as it is now says nothing: later
 * work is pushed there too.
 */
export async function broughtByMerge(repo:string,{head,seen}:{head?:string;seen?:string},delivered:DeliveredRange):Promise<boolean|undefined>{
  const candidate=lastCommit(delivered);
  if(!candidate)return;
  if(head===candidate)return true;
  const holds=async(commit:string)=>await heldOn(repo,[commit],candidate,{retained:delivered.deliveredCommits},new GitDelivery())!=='missing';
  if(head&&await commitOf(repo,head))return holds(head);
  return seen&&await holds(seen)?true:undefined;
}
