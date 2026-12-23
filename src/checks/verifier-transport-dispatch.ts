import { execFileSync } from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { GitDelivery, type GitProject } from '../project/git.ts';
import type { Invocation } from '../agents/herdr.ts';
import { publishInvocationArtifact } from '../contracts/invocation-input.ts';
import { VERIFIER_TRANSPORT_STALE, VERIFIER_TRANSPORT_STOPPED } from '../contracts/temporal-evidence-signatures.ts';

export const verifierStopReason='Reconcile the recorded verifier stop through the owning assignment';
export const verifierRevisionReason='Reconcile the candidate and target base';

function transportClaimPath(directory:string,stage:'dispatch'|'startup'): string {
  return join(directory,`verifier-transport-${stage}.json`);
}

export function verifierDispatchRecorded({directory}: Pick<Invocation,'directory'>): boolean {
  return existsSync(transportClaimPath(directory,'dispatch'));
}

function retainedTransportDecision({id,directory}: Pick<Invocation,'id'|'directory'>, stage:'dispatch'|'startup'): 'launch'|'cancel' {
  const retained=JSON.parse(readFileSync(transportClaimPath(directory,stage),'utf8'));
  if(retained.id!==id||!['launch','cancel'].includes(retained.decision))
    throw Error(`Verifier transport ${stage} identity cannot be established`);
  return retained.decision;
}

export function verifierDispatchCancelled(invocation: Pick<Invocation,'id'|'directory'>): boolean {
  return verifierDispatchRecorded(invocation)&&retainedTransportDecision(invocation,'dispatch')==='cancel';
}

export function verifierStartupCancelled(invocation: Pick<Invocation,'id'|'directory'>): boolean {
  return existsSync(transportClaimPath(invocation.directory,'startup'))&&retainedTransportDecision(invocation,'startup')==='cancel';
}

// Dispatch separates admission from cancellation. A recovered dispatch can
// retry its named Core request. Startup fences a late wrapper before role work.
export function claimVerifierTransport(
  {id,directory}: {id:string;directory:string},
  stage: 'dispatch' | 'startup',
  decision: 'launch' | 'cancel',
): boolean {
  mkdirSync(directory,{recursive:true});
  const path=transportClaimPath(directory,stage);
  if(publishInvocationArtifact(path,JSON.stringify({id,decision})))return true;
  const retained=retainedTransportDecision({id,directory},stage);
  return decision==='cancel'&&retained==='cancel';
}

export function verifierStopRecorded({directory}: Pick<Invocation,'directory'>): boolean {
  return existsSync(join(directory,'stop-requested.json'));
}

export async function inspectCandidate({cwd}: Pick<Invocation,'cwd'>,base:string): Promise<string> {
  const git=new GitDelivery(),candidate=await git.candidate(cwd);
  await git.command(cwd,'merge-base','--is-ancestor',base,candidate);
  return candidate;
}

export async function verifierRevisionMatches(verifier: Pick<Invocation,'cwd'>,
  {candidate,base,target}: {candidate:string;base:string;target?:GitProject},
): Promise<boolean> {
  try{return await inspectCandidate(verifier,base)===candidate&&(!target||await new GitDelivery().target(target)===base);}
  catch{return false;}
}

async function verifyStartupRefs(git: GitDelivery,cwd: string,target: GitProject,candidate: string,base: string): Promise<void> {
  const commonDirectory=async (path:string)=>realpathSync.native(
    await git.command(path,'rev-parse','--path-format=absolute','--git-common-dir'));
  if(await commonDirectory(cwd)!==await commonDirectory(target.repo))
    throw Error('Verifier worktree does not belong to the target repository');
  // Prepare compares both refs under Git's locks. Abort releases them without
  // updating either ref. Skip repository hooks for this read-only check.
  execFileSync('git',['-c','core.longpaths=true','-c',`core.hooksPath=${devNull}`,'update-ref','--stdin'],{
    cwd,env:projectGitEnvironment(),windowsHide:true,timeout:5000,stdio:['pipe','pipe','pipe'],
    input:`start\nverify HEAD ${candidate}\nverify refs/heads/${target.target} ${base}\nprepare\nabort\n`,
  });
}

// Called after the wrapper has published containment and before it starts any role work.
export async function admitVerifierTransportStartup(invocation: Invocation): Promise<void> {
  const predecessor=invocation.verifierTransportPredecessor;
  if(!predecessor?.fenceDispatch&&!(invocation.agent?.role==='verifier'&&verifierDispatchRecorded(invocation)))return;
  const assertPredecessorActive=()=>{
    if(predecessor&&verifierStopRecorded(predecessor))
      throw Object.assign(Error(verifierStopReason),{code:VERIFIER_TRANSPORT_STOPPED});
  };
  assertPredecessorActive();
  if(verifierDispatchCancelled(invocation)||!claimVerifierTransport(invocation,'startup','launch'))
    throw Object.assign(Error('Verifier transport startup was stopped before the role began'),{code:VERIFIER_TRANSPORT_STOPPED});
  if(!predecessor?.revision)return;
  const {candidate,base,target}=predecessor.revision;
  const git=new GitDelivery();
  let matches=false;
  try{
    await git.command(invocation.cwd,'merge-base','--is-ancestor',base,candidate);
    matches=(!target||await git.target(target)===base)&&await git.candidate(invocation.cwd)===candidate;
    if(matches&&target)await verifyStartupRefs(git,invocation.cwd,target,candidate,base);
  }catch{matches=false;}
  assertPredecessorActive();
  if(!matches)throw Object.assign(Error(verifierRevisionReason),{code:VERIFIER_TRANSPORT_STALE});
}
