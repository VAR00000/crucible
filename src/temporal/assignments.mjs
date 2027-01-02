import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {GitDelivery,UncommittedChangesError} from '../project/git.ts';
import {roleResult} from '../checks/role-result.ts';
import {assignmentWait} from '../work/assignment-result.ts';
import {blockedByMvpGuard} from '../guard/mvp-guard-denial.ts';
import {CRUCIBLE_GUARD_DENIED} from '../contracts/temporal-evidence-signatures.ts';
import {validateAssignments} from '../state/assignments.ts';
import {backendAgentCommand} from '../agents/backend-command.ts';
import {roleInvocationPolicy} from '../guard/role-invocation-policy.ts';
import {supplyTemporalEvidenceReader} from '../checks/recovery-evidence.ts';
import {invocationTimeouts} from '../platform/timeouts.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE,suppliedAssignment,suppliedInvariants,suppliesScopedInvariants} from '../checks/invariant-verdict.ts';
import {committedInvariants,currentRuleNumbers,developerInvariants,namedRules,numberedRules,recordedArchitecture} from '../checks/architecture.ts';
import {ownerChangedRules} from '../checks/findings-ledger.ts';
import {readChoices} from '../contracts/choices.ts';
import {readInvocationInput} from '../contracts/invocation-input.ts';
import {livePatchIds} from './live-patches.ts';
import {clip} from '../platform/outcome-text.ts';
import {prototypeRules} from '../project/prototype-delivery.ts';
import {reviewGuideAt} from '../checks/review-guide.ts';

export function bindContributionReview(input,base){
  const task=suppliedAssignment(input);
  if(!task?.assignment)return input;
  const end=input.lastIndexOf(ROLE_EVIDENCE),start=input.lastIndexOf(ROLE_ASSIGNMENT,end)+ROLE_ASSIGNMENT.length;
  return input.slice(0,start)+JSON.stringify({...task,base,assignment:{...task.assignment,base}},null,2)+input.slice(end);
}

/**
 * A requirements wait. A recorded invariant can be its second side, unless this ticket may change it. Without `acceptedBrief`, on a first attempt,
 * only such a contradiction, or one with Crucible's own prototype rule, counts: the Developer may read a ticket another way, never those rules. With an uncommitted draft there is
 * no candidate that shows another reading, so there a contradiction within the ticket counts at once too.
 */
async function requirementsWait(invocation,base,value,acceptedBrief){
  const input=readInvocationInput(invocation),task=suppliedAssignment(input),{changesDecision}=suppliedInvariants(task);
  const invariants=committedInvariants(invocation.cwd,base),changed=[...changesDecision,...ownerChangedRules(input,invariants)];
  const rules=invariants.filter(item=>!changed.includes(item.index)),fixed=task?.prototype?[task.prototype.rule,...prototypeRules].filter(Boolean):[];
  if(acceptedBrief)return assignmentWait(value,[acceptedBrief.outcome,...acceptedBrief.acceptance],rules,fixed);
  if(!task)return;
  let waiting;
  try{waiting=assignmentWait(value,[task.outcome,...task.acceptance],rules,fixed);}catch{return;}
  const draft=await new GitDelivery().candidate(invocation.cwd).then(()=>false,error=>error instanceof UncommittedChangesError);
  return waiting.conflictRules||waiting.conflicts.length<value.conflicts.length||draft?waiting:undefined;
}

export async function readAssignments(invocation,base,effect,retainedKeys=[],acceptedBrief,allowRulingRequest){
  try{
    const returned=roleResult(invocation.directory);
    if(allowRulingRequest&&returned.rulingRequest!==undefined){
      const {class:cls,term,inputClass}=returned.rulingRequest??{};
      if(![cls,term,inputClass].every(value=>typeof value==='string'&&value.trim()))
        return {finding:'A ruling request must name the mechanism, undefined term and covered inputs.'};
      const unclear={term:clip(term,400),inputClass:clip(inputClass,800).replace(/\.$/,'')};
      return {rulingRequest:{class:cls.trim().slice(0,200),...unclear,reason:`The ticket does not define "${unclear.term}" for ${unclear.inputClass}.`}};
    }
    const waiting=returned.waiting?.kind==='requirements'?await requirementsWait(invocation,base,returned.waiting,acceptedBrief)
      :acceptedBrief&&returned.waiting!==undefined||returned.waiting?.kind==='external'?assignmentWait(returned.waiting,[]):undefined;
    if(waiting){
      const guard=waiting.kind==='external'?blockedByMvpGuard(invocation,returned.waiting.guardDenial):undefined;
      if(guard?.failure)return {failureCode:CRUCIBLE_GUARD_DENIED,failure:guard.failure};
      const candidate=await new GitDelivery().candidate(invocation.cwd).catch(()=>undefined);
      if(guard?.hold)return {candidate,ownerHold:guard.hold,
        waiting:{...waiting,reason:guard.hold.reason,resumeCondition:guard.hold.reason}};
      return {candidate,waiting:{...waiting,...guard?.waiting}};
    }
    // A repair reads them in its evidence, so that it can name those that its candidate still contains.
    const choices=readChoices(returned.choices);
    if(returned.assignments===undefined)return choices?.length?{choices}:{};
    validateAssignments(returned.assignments,{effect},retainedKeys);
    if(returned.assignments.some(item=>retainedKeys.includes(item.key)))
      throw Error('Contribution key already assigned. Collect its retained result; use a new key for a distinct authorized contribution and preserve explicit cancellations.');
    const candidate=await new GitDelivery().candidate(invocation.cwd);
    if(returned.candidate!==candidate)throw Error('Delegation must identify the clean permitted source revision');
    return {base:candidate,assignments:returned.assignments.map(item=>({key:item.key,outcome:item.outcome,acceptance:item.acceptance,
      effect:'change',dependencies:item.dependencies??[]}))};
  }catch(error){return {finding:`Assignment admission is unresolved: ${error.message}`};}
}

// Named as the owner's input names them: with titles, an untitled scoped rule is there by its first sentence only.
const currentRules=(repo,architecture)=>architecture?.titles
  ?namedRules(developerInvariants(recordedArchitecture(repo,'developer')).filter(item=>!item.id)):numberedRules(repo);

export async function prepareAssignments(owner,team,request,identities,retainedKeys=[]){
  validateAssignments(request.assignments,{effect:team.effect},retainedKeys);
  if(!owner.instructions)throw Error('Dynamic assignments require captured owner instructions');
  if(identities.length!==request.assignments.length)throw Error('Assignment identities do not cover the admitted contributions');
  if(await new GitDelivery().candidate(owner.cwd)!==request.base)throw Error('Owner source changed before assignment preparation');
  const deadlines=invocationTimeouts(team.project);
  const commandForRole=backendAgentCommand(team.backend?.configuration,team.backend?.commands??{},team.backend?.admitted,team.backend?.frozenPermissions);
  // The rules the ticket may change, from planning or from the owner while it runs, are the contributions' to change too (#1156).
  const input=(readInvocationInput(owner)??'')+(team.ledger??''),assigned=suppliedAssignment(input);
  const {changesDecision}=suppliedInvariants(assigned),invariants=developerInvariants(assigned?.architecture);
  const approved=[...new Set([...changesDecision,...ownerChangedRules(input,invariants)])];
  const children=[];
  for(const [index,assignment]of request.assignments.entries()){
    const identity=identities[index],directory=join(team.directory,identity.job),artifactDirectory=join(directory,'artifacts');
    const checkout=join(team.workspaceRoot?join(team.workspaceRoot,identity.job):directory,'work');
    const workspace=await new GitDelivery().create(team.project,identity.job,checkout,request.base);
    if(await new GitDelivery().candidate(workspace.path,true)!==request.base)throw Error('Contributor source no longer matches its reserved draft');
    mkdirSync(artifactDirectory,{recursive:true});
    const effect='change';
    const rules=approved.length?currentRuleNumbers(approved,namedRules(invariants.filter(item=>!item.id)),currentRules(workspace.path,assigned?.architecture),approved).numbers:[];
    const job={id:identity.job,project:team.project.id,generation:1,briefRevision:1,phase:'Working',dependencies:[],effect,
      outcome:assignment.outcome,acceptance:assignment.acceptance,instructions:owner.instructions,workspace,artifactDirectory,
      // A contribution to a throwaway prototype keeps its code out of the candidate like its owner.
      ...(team.prototype?{prototype:true}:{}),
      ...(rules.length?{changesDecision:rules}:{}),
      assignment:{parent:team.id,owner:team.owner??team.id,key:assignment.key,invocation:owner.id,base:request.base},
      context:'Shared parent acceptance: '+JSON.stringify({outcome:team.outcome,acceptance:team.acceptance})};
    const task=assignment.outcome.replace(/[\x00-\x1f\x7f\s]+/g,' ').trim();
    const shortTask=task.length>64?task.slice(0,63)+'…':task;
    const make=(role,id)=>{
      const command=commandForRole(role,job,team.project);
      return supplyTemporalEvidenceReader({...command,id,directory:join(directory,role),cwd:workspace.path,timeoutMs:deadlines[role],
        ...(command.backend?{modelObservation:1}:{}),
      ...(team.rolePolicy===1?roleInvocationPolicy(role,job,team.project,owner.agent?.parent,owner.mvpGit?.earlier):{
        mvpGit:{branch:workspace.branch,base:workspace.base,target:team.project.target},
        agent:{role,name:`${role} · ${shortTask} · ${job.id.slice(0,8)}`,task:assignment.outcome,...(owner.agent?.parent?{parent:owner.agent.parent}:{})}})},team.evidenceReader);
    };
    const brief={id:job.id,outcome:job.outcome,acceptance:job.acceptance,briefRevision:1};
    const verifier=make('verifier',identity.verifier);
    const reviewGuide=reviewGuideAt(workspace.path,request.base);
    children.push({key:assignment.key,dependencies:assignment.dependencies??[],invocation:make('developer',identity.author),
      review:{invocation:verifier,base:request.base,project:team.project,repair:true,livePatches:livePatchIds,
        ...(suppliesScopedInvariants(readInvocationInput(verifier))?{scopedInvariants:true}:{}),
        ...(reviewGuide?{reviewGuide}:{}),
        sourceContribution:true,team:{...brief,project:team.project,directory:join(directory,'team'),owner:team.owner??team.id,effect,
          ...(team.workspaceRoot?{workspaceRoot:team.workspaceRoot}:{}),
          ...(team.backend?{backend:team.backend}:{}),...(team.rolePolicy===1?{rolePolicy:1}:{}),
          ...(team.evidenceReader?{evidenceReader:team.evidenceReader}:{})}}});
  }
  return children;
}
