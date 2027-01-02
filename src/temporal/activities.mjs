import {clearInvocationCost,costBindingFile,finishInvocationCost,invocationCost,recordHostedDeveloper} from '../runtime/invocation-cost.ts';
import {assertTemporalIssueSources,awayTracker,captureIssue,issueRequest,retainIssue} from '../project/issues.ts';
import {ArchitectureRulesChanged,assertArchitectureRules,committedRuleError,isNamedRuleFile} from '../checks/architecture.ts';
import {HerdrAdapter,INVOCATION_DEADLINE,InvocationDirectoryError,exceedsWindowsComponentLimit,invocationCostWait,invocationProgress,readInvocationResult,sameLaunch} from '../agents/herdr.ts';
import {sharedCheckActive} from '../runtime/shared-check.ts';
import {retainedNativeModel} from '../agents/native-worker-model.ts';
import {readNativeRoleCheckpoint} from '../agents/native-role-resume.ts';
import {readCodexResumeRollout} from '../agents/codex-instructions.ts';
import {nativeWorkerJournalPath} from '../agents/native-worker.ts';
import {ApplicationFailure,Context} from '@temporalio/activity';
import {setTimeout} from 'node:timers/promises';
import {executeRemoteWriter,stopRemoteWriter,usesRemoteWriter} from './remote-writer-activity.ts';
import {existsSync,readFileSync,realpathSync,renameSync,writeFileSync,mkdirSync} from 'node:fs';
import {classifyCaseFindings,wrongResults,ledgerForRun,ownerChangedRules,recordRejection,recordRulings,rulingsView,verdictFindings} from '../checks/findings-ledger.ts';
import {basename,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {openReadOnlyDatabase} from '../platform/sqlite-read-only.ts';
import {isDeepStrictEqual} from 'node:util';
import {clearPublication,jointPublicationExpired,publicationGoalClosed,publicationOwnership,recordPublicationOutcome,reservePublication} from './publication-ownership.mjs';
import {beginPublication,publicationGoal,sweepClosedPublication} from './publication-sweep.mjs';
import {integrationMessageMs,ticketIntegrationAdmission} from './ticket-integration.ts';
import {readGoal} from './goal-preparation.ts';
import {GitDelivery,UncommittedChangesError} from '../project/git.ts';
import {changedProjectFileError} from '../guard/project-file-gate.ts';
import {createHash} from 'node:crypto';
import {validateIntakeReply} from '../work/planning.ts';
import {readChoices} from '../contracts/choices.ts';
import {publishInvocationArtifact,readInvocationInput,retainInvocationInput} from '../contracts/invocation-input.ts';
import {hasNativeLaunchEvidence,invocationStartupDecision} from '../agents/invocation-startup.ts';
import {recoveryInput} from './contribution-context.ts';
import {RoleFormatError,roleResult} from '../checks/role-result.ts';
import {assignmentWait,} from '../work/assignment-result.ts';
import {repairEvidence} from './outcome-reason.ts';
import {validateMvpReview} from '../guard/mvp-verdict.ts';
import {measureFindings,measureReminder} from '../checks/measure-verdict.ts';
import {invariantFindings,isArchitectureRecord,reviewedCandidate,suppliedAssignment,suppliedInvariants,unplannedChanges} from '../checks/invariant-verdict.ts';
import {planningRequiresSecurity,securitySectionFindings} from '../checks/review-obligations.ts';
import {prototypeFindings} from '../project/prototype-delivery.ts';
import {exceedsInlineSourceVerdict,namesCandidate,readRetainedSourceVerdict,retainedSourceEvidence,retainedSourceFindings,sourceVerdict} from '../checks/source-verdict.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {isPublicationReservationOwner,isTemporalPublicationDirectoryAbsent,temporalPublicationProcess} from '../state/repository-ownership.ts';
import {InvocationChanges} from '../agents/invocation-changes.ts';
import {inspectWorkerJob,readWorkerJobScope} from '../platform/windows-job.ts';
import {preparePolicy as capturePolicy} from './policy.mjs';
import {readAssignments as admitAssignments} from './assignments.mjs';
import {matchesRemoteCiReceipt} from './ci-activities.mjs';
import {ciBranch} from '../checks/ci-check.ts';
import {checkLocation,checkQueueInvocation,checksForStage,inCheckCheckout,isCheckCheckout} from '../checks/check-stages.ts';
import {assertRetainedContributionInvocation} from './contribution-input.mjs';
import {checkReceiptRefusal,fixtureCheckReady,hasPassingCheckReceipt,retainedCheckEnvironment,retainedCheckInputs} from '../checks/check-receipt.ts';
import {checkInputFiles} from '../checks/check-environment.ts';
import {readAffectedPaths} from '../checks/affected-checks.ts';
import {failedCheckOutput,hideLogCredentials} from '../checks/check-output.ts';
import {failedCheckPrint} from '../checks/failure-print.ts';
import {checkBuildStepEvidence} from '../checks/npm-check-steps.ts';
import {plannedPolicyChange} from '../checks/approved-policy.ts';
import {uncommittedInPlan} from '../work/planning-source.ts';
import {CHECK_FIXTURE_PREREQUISITE,PLANNING_ARCHITECTURE_CHANGED,PROJECT_FOLDER_GONE,PROVIDER_WAIT_PAUSED,costBudgetHold} from '../contracts/temporal-evidence-signatures.ts';
import {brokenSettings,ConfigurationFileError} from '../platform/configuration-file-error.ts';
import {insidePath} from '../platform/path-identity.ts';
import {missingFolderOf} from '../state/project-identity.ts';
import {FactoryStore} from '../store.ts';
import {announceBlockedTicket as announceTicket,settleTicket} from '../work/tickets.ts';
import {amendedCriteria,ticketCriteriaMatchCommit,ticketCriterionEvidence} from '../work/ticket-verdict.ts';
import {deliveryCheckNotes} from '../checks/check-budget.ts';
import {temporalEvidenceScope} from '../checks/recovery-evidence.ts';
import {connectedChatTerminals} from '../runtime/chat-terminals.ts';
import {RECOVERED_VERIFIER_PAUSED,VERIFIER_TRANSPORT_CONTROLS_UNAVAILABLE,VERIFIER_TRANSPORT_DEFERRED,VERIFIER_TRANSPORT_STALE,VERIFIER_TRANSPORT_STOPPED} from '../contracts/temporal-evidence-signatures.ts';
import {temporalWorkflowTimeout} from '../work/temporal-rpc.ts';
import {workerLogger} from '../runtime/worker-log.ts';
import {temporalVerifierArtifactLocation} from '../work/temporal-artifact-path.ts';
import {effectiveProvider,recordBackendRebind} from '../agents/backend-rebind.ts';
import {suffixedArtifactDirectory} from '../work/temporal-planning-artifact.ts';
import {claimVerifierTransport,inspectCandidate,verifierDispatchCancelled,verifierDispatchRecorded,verifierRevisionMatches,verifierRevisionReason,
  verifierStartupCancelled,verifierStopReason,verifierStopRecorded} from '../checks/verifier-transport-dispatch.ts';
// Windows paths compare case-insensitively; other filesystems keep the case Git reports.
const foldCase=path=>process.platform==='win32'?path.toLowerCase():path;

export {resolveRemoteCi,pushRemoteCi,runRemoteCiExport,inspectRemoteCi,removeRemoteCi,recordRemoteCi} from './ci-activities.mjs';
export async function prepareCheckWorkspace(project,path,candidate){
  try{return await new GitDelivery().prepareDetachedWorktree(project.repo,path,candidate,process.env.HERDR_TEMPORAL_FACTORY_STATE);}
  catch(error){return `Cannot prepare the clean checkout of commit ${candidate}: ${error.message}`;}
}

// The retired marker lets the worker sweep retry this after a sharing violation or restart.
export async function removeCheckWorkspace(project,path,owner){
  if(!owner)return;
  try{await new GitDelivery().removeDetachedWorktree(project.repo,path,owner,process.env.HERDR_TEMPORAL_FACTORY_STATE);}
  catch(error){
    const message=`The clean checkout ${path} could not be removed yet: ${error.message}`;
    console.warn(message);
    return message;
  }
}
import {cancelledSiblings,cancelledWorkRepair} from './cancelled-work.ts';
export {invariantsAtHandIn,prepareSourceVerification} from './contribution-input.mjs';
export {prepareAssignments} from './assignments.mjs';

export async function readAssignments(invocation,...request){
  throwFolderGone(invocation.cwd);
  return admitAssignments(invocation,...request);
}
export {readGoalPlan,readGoalConcurrency,acquireGoalSlot,releaseGoalSlot,goalSlotYielded,prepareGoalOutcome,prepareGoalIntegration,prepareAggregateGoalReview,readAggregateGoalReview,fileStageConformance} from './goal-preparation.ts';
export {prepareGoalTicketCheck,readGoalTicketCheck,recordGoalTicketChecks,removeGoalTicketProbe,settleSatisfiedGoalTicket,settleSupersededGoalTicket} from './goal-preparation.ts';

export const sharedChecksRunning=owners=>owners.some(sharedCheckActive);

export async function announceBlockedTicket({state,intake,key},notice,reason,way,asked){
  const store=new FactoryStore(state);
  try{await announceTicket(store,intake,key,notice,reason,way,asked);}
  finally{store.close();}
}

export async function settleExpiredOwnerHold(state,intake,key,reason){
  const store=new FactoryStore(state);
  try{await settleTicket(store,intake,key,{outcome:'Blocked',reason,ownerHoldExpired:true});}
  finally{store.close();}
}

export function matchingCheckExecution(spec,execution){
  if(!execution)return true;
  const generated=execution.checkLogicalCwd!==undefined;
  if(generated&&(spec.checkWorkspace!=='clean'||!isCheckCheckout(spec.cwd,execution.cwd)))return false;
  const expected=inCheckCheckout(spec,generated?execution.cwd:undefined);
  const asCommand=value=>JSON.parse(JSON.stringify(value));
  const actual=asCommand({...execution,id:spec.id,directory:spec.directory});
  if(![expected,checkQueueInvocation(expected,!!execution.waitForExclusiveCheck)].some(option=>isDeepStrictEqual(actual,asCommand(option))))return false;
  // A check whose process vanished runs again under its own identity, whatever the check's admission.
  const suffix=execution.id.startsWith(spec.id)?execution.id.slice(spec.id.length):'';
  const relaunch=(kind)=>new RegExp(`^-${kind}-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`).test(suffix)&&
    execution.directory===suffixedArtifactDirectory(spec.directory,suffix);
  return execution.id===spec.id&&execution.directory===spec.directory||relaunch('vanished')||
    spec.nativeCopilot||!!spec.checkAdmission&&(relaunch('fixture')||relaunch('busy')||suffix==='-recheck'&&
    execution.directory===suffixedArtifactDirectory(spec.directory,suffix));
}

export async function canReuseCheck(spec,receipt,candidate,base,policyHash,checkout){
  return !await checkReuseRefusal(spec,receipt,candidate,base,policyHash,checkout);
}

/** Why a candidate receipt cannot be reused, or undefined when it can. */
export async function checkReuseRefusal(spec,receipt,candidate,base,policyHash,checkout){
  const execution=receipt.execution??spec;
  if(!matchingCheckExecution(spec,receipt.execution))return 'the retained execution does not match the check';
  if(receipt.invocation!==spec.id||receipt.directory!==execution.directory)return 'the receipt names another invocation';
  if(receipt.candidate!==candidate||receipt.base!==base||receipt.policyHash!==policyHash)return 'the receipt binds another candidate, base or policy';
  if(receipt.state!=='completed'||receipt.exitCode!==0||receipt.failure||receipt.failureCode)return 'the receipt did not pass';
  try{
    const current=checkout?inCheckCheckout(spec,checkout):execution;
    const refusal=checkReceiptRefusal(execution,false,current);
    if(refusal)return refusal;
    const adapter=new HerdrAdapter(),environment=retainedCheckEnvironment(execution);
    if(!environment)return 'the receipt has no check environment';
    const now=await adapter.checkEnvironment(current.cwd);
    if(environment!==now)return now?'the check environment changed':'the check environment is unobservable';
    const handle=await adapter.find(execution)??{...execution,address:`retained:${execution.id}`};
    const observed=await adapter.observe(handle);
    if(observed.state!=='completed'||observed.exitCode!==0||observed.failure||observed.failureCode)return 'Herdr Core does not report a passing check';
  }catch(error){return 'reuse could not be established: '+(error?.message??String(error));}
}

export async function carryCheckReceipt(spec,origin,policyHash,checkout){
  try{
    const {id,directory:_directory,checkAdmission:binding,...contract}=spec;
    const {spec:previous,receipt}=origin;
    const {id:_oldId,directory:_oldDirectory,checkAdmission:old,...oldContract}=previous;
    if(!binding||!old||!isDeepStrictEqual(binding.target,old.target)||!isDeepStrictEqual(contract,oldContract)||
      receipt.carriedFrom||receipt.reusedFrom) return;
    const current=inCheckCheckout(spec,checkout);
    if(binding.base===old.base){
      if(binding.candidate!==old.candidate||previous.id===id)return;
    }else{
      if(!binding.target||spec.crossBaseInputs&&spec.crossBaseInputs.policyHash!==policyHash)return;
      const git=new GitDelivery(),cwd=current.cwd;
      if(!await git.hasCommitAncestor(cwd,old.base,binding.base)||
         !await git.hasCommitAncestor(cwd,old.candidate,binding.candidate))return;
      // Only a check that declares its excluded inputs can carry a receipt across bases.
      if(!spec.crossBaseInputs||
        readAffectedPaths(cwd,old.candidate,binding.candidate).some(path=>!spec.crossBaseInputs.exclude.includes(path)))return;
    }
    const execution=receipt.execution??previous,inputs=retainedCheckInputs(execution);
    if(!inputs||inputs!==retainedCheckInputs(execution,'verification-started.json')||
       inputs!==checkInputFiles(current)||!await canReuseCheck(previous,receipt,old.candidate,old.base,policyHash,checkout))return;
    return {invocation:id,directory:receipt.directory,candidate:binding.candidate,base:binding.base,policyHash,
      state:'completed',exitCode:0,carriedFrom:origin,...checkLocation(execution)};
  }catch{/* Missing or changed evidence requires a current execution. */}
}

export async function changedFailedCheckInputs(spec,receipt,next,checkout){
  const location=receipt.execution??spec;
  if(receipt.invocation!==spec.id||location.directory!==receipt.directory||!matchingCheckExecution(spec,receipt.execution))return false;
  const sameCommand=(a,b)=>a.cwd===b.cwd&&a.executable===b.executable&&isDeepStrictEqual(a.args,b.args)&&
    a.timeoutMs===b.timeoutMs&&a.affectedCheck===b.affectedCheck&&isDeepStrictEqual(a.mutation,b.mutation)&&a.property===b.property&&isDeepStrictEqual(a.coverage,b.coverage)&&isDeepStrictEqual(a.checkAdmission,b.checkAdmission);
  if(!sameCommand(spec,next))return false;
  try{
    const retrySpec={...inCheckCheckout(next,checkout),id:location.id,directory:location.directory};
    const retained=JSON.parse(readFileSync(join(location.directory,'invocation.json'),'utf8'));
    if(retained.id!==location.id||retained.directory!==location.directory||!sameCommand(retained,location))return false;
    const deadline=receipt.failureCode===INVOCATION_DEADLINE;
    // The observer and the command wrapper can both record the same deadline.
    // Verify the record that actually produced the retained workflow event.
    const deadlineFile=deadline&&['deadline.json','deadline-observed.json'].find(name=>
      receipt.failure?.endsWith('Retained deadline evidence: '+join(location.directory,name)));
    if(deadline&&!deadlineFile)return false;
    const observed=readInvocationResult(location,deadlineFile||undefined);
    const duration=deadline&&/^Invocation deadline exceeded after \d+ ms \(budget \d+ ms\)\./.exec(observed.failure)?.[0];
    if(observed.state!==(deadline?'interrupted':'completed')||observed.state!==receipt.state||
      observed.exitCode!==receipt.exitCode||observed.exitCode===0||
      observed.failureCode!==receipt.failureCode||
      (deadline?!duration||!receipt.failure.startsWith(duration):observed.failure!==receipt.failure))return false;
    const adapter=new HerdrAdapter();
    if(deadline&&adapter.inspectInvocationProcesses(location)!=='NO_LIVE_PROCESSES')return false;
    if(receipt.failureCode===CHECK_FIXTURE_PREREQUISITE){
      return await fixtureCheckReady(retrySpec,adapter,location.cwd);
    }
    const before=retainedCheckEnvironment(location);
    const current=before&&await adapter.checkEnvironment(retrySpec.cwd);
    if(current&&current!==before)return true;
    const inputs=retainedCheckInputs(location,deadline?'verification-started.json':'result.json','retryCheckInputs');
    const actual=inputs&&await adapter.checkRetryInputs(retrySpec);
    return Boolean(actual&&actual!==inputs);
  }catch{return false;}
}

/** The same verdict, whatever it noted: a worker before #1146 recorded the same review without its notes. */
const sameVerdict=(current,recorded)=>isDeepStrictEqual({...current,followUps:undefined},{...recorded,followUps:undefined});

export async function canRetainCheckReview(spec,verdict,sourceMvp){
  try{
    if(!sameLaunch(readFileSync(join(spec.directory,'invocation.json'),'utf8'),spec))return false;
    const observed=readInvocationResult(spec);
    if(observed.state!=='completed'||observed.exitCode!==0||observed.failure||observed.failureCode)return false;
    const current=await readVerification(spec,verdict.candidate,verdict.base,sourceMvp,true);
    return current.pass&&sameVerdict(current,verdict);
  }catch{return false;}
}

/**
 * `project` ({repo,configFile}, the registered project) asks for the project-file gate (#923) on a fresh capture: the Developer's submission.
 * Re-reads of a captured candidate and published recovery do not gate, so they cannot disagree with the capture they check.
 */
function registeredProjects(){
  const file=join(process.env.HERDR_TEMPORAL_FACTORY_STATE??'','factory.sqlite');
  if(!process.env.HERDR_TEMPORAL_FACTORY_STATE||!existsSync(file))return [];
  const store=new FactoryStore(file,{readOnly:true});
  try{return store.projects();}finally{store.close();}
}

/** Ends the retries of a step that can't get on before the owner gives the project its folder back. */
function throwFolderGone(cwd){
  const gone=missingFolderOf(cwd,registeredProjects());
  if(gone)throw ApplicationFailure.nonRetryable(gone.line,PROJECT_FOLDER_GONE,gone.project.repo);
}

/** What only the owner can repair about the project, and what is true once they did: its folder is gone, or its settings are no valid JSON. */
function projectProblem(cwd,error){
  const projects=registeredProjects(),gone=missingFolderOf(cwd,projects);
  if(gone)return {line:gone.line,once:'the folder has its old name and place again'};
  const line=brokenSettings(error,error instanceof ConfigurationFileError?projects.find(project=>insidePath(project.repo,error.file))?.id:undefined);
  return line&&{line,once:`${basename(error.file)} is repaired and committed`};
}

export async function reviewCandidate(invocation,base,publishedRecovery,project){
  try{
    const git=new GitDelivery(),candidate=await git.candidate(invocation.cwd);
    // Exit 1 means "not an ancestor"; any other failure (a missing object, a broken worktree) is not the Developer's to fix.
    try{await git.command(invocation.cwd,'merge-base','--is-ancestor',base,candidate);}
    catch(error){
      if(error?.code===1&&!publishedRecovery)
        return {finding:`The candidate does not contain its assignment base ${base}; merge or rebase onto that base, commit, and submit again.`,repairable:true};
      throw error;
    }
    if(publishedRecovery){
      const git=new GitDelivery(),target=await git.target(publishedRecovery.target);
      if(!await git.hasCommitAncestor(invocation.cwd,publishedRecovery.candidate,target))
        throw Error('Retained source recovery target no longer contains the captured published candidate');
      if(!await git.hasCommitAncestor(invocation.cwd,publishedRecovery.candidate,candidate))
        throw Error('Retained source recovery worktree no longer contains the captured published candidate');
      if(!await git.hasCommitAncestor(invocation.cwd,candidate,target))
        throw Error(`Retained source recovery found unpublished source commit ${candidate}; preserve it and use an ordinary source assignment. Observed target: ${target}`);
    }
    // The Developer must account for source left outside the commit. Ignored outputs may stay in the worktree.
    const untracked=await git.untracked(invocation.cwd);
    if(untracked.length)return {finding:`Commit these files or add them to .gitignore, then submit again: ${untracked.slice(0,20).join(', ')}${untracked.length>20?` and ${untracked.length-20} more`:''}`,repairable:true};
    const brokenProjectFile=project&&!publishedRecovery&&await changedProjectFileError(git,invocation.cwd,base,candidate,project);
    if(brokenProjectFile)return {finding:brokenProjectFile,repairable:true};
    return {candidate};
  }
  catch(error){
    // Only a Developer's capture ends in a question; a Re-check of a hold reads the finding.
    if(project)throwFolderGone(invocation.cwd);
    // What the Developer can fix in its own worktree is a repair finding, not the end of the outcome.
    if(error instanceof UncommittedChangesError)return {finding:error.message,repairable:true};
    return {finding:`Candidate capture is unresolved: ${error.message}`};
  }
}

export async function validateIntegrationCandidate(verifier,base,candidate,tree,members){
  try{
    const git=new GitDelivery(),cwd=verifier.cwd;
    const parents=(await git.command(cwd,'show','-s','--format=%P',candidate)).split(' ');
    const expected=members.map(member=>member.candidate);
    if(parents[0]===base)parents.shift();
    if(!isDeepStrictEqual(parents.toSorted(),expected.toSorted()))
      return 'The integration commit must have every approved ticket commit as a parent.';
    const resolutions=await git.command(cwd,'diff','--no-ext-diff','--no-textconv','--ignore-submodules=none','--binary',tree,candidate,'--');
    const path=join(verifier.directory,'resolutions.diff');
    mkdirSync(verifier.directory,{recursive:true});
    if(!publishInvocationArtifact(path,resolutions+'\n')&&readFileSync(path,'utf8')!==resolutions+'\n')
      return 'The retained integration resolutions changed.';
  }catch(error){return 'Integration evidence is unavailable. '+error.message;}
}

/**
 * For contributions that did not pass on their own: whether the owner's candidate already holds their commits
 * (their worktree HEAD is an ancestor of the owner's, or every commit has a patch-equivalent there).
 */
export async function containedContributions(owner,contributions,base){
  const git=new GitDelivery();
  // Each contribution is judged from its own base (the owner draft it started on); a plain directory uses the owner's base.
  const items=contributions.map(item=>typeof item==='string'?{directory:item,base}:{directory:item.directory,base:item.base??base});
  let ownerHead;
  // A permanent lookup failure is an answer (nothing is contained), not an error to retry.
  try{ownerHead=await git.command(owner.cwd,'rev-parse','HEAD');}
  catch(error){return items.map(({directory})=>({directory,contained:false,ownerUnavailable:true,error:`The owner candidate is unreadable: ${String(error?.message??error)}`}));}
  return Promise.all(items.map(async ({directory,base})=>{
    try{
      const {cwd}=JSON.parse(readFileSync(join(directory,'invocation.json'),'utf8'));
      const head=await git.command(cwd,'rev-parse','HEAD');
      return {directory,contained:await git.containedIn(owner.cwd,head,ownerHead,base),head};
    }catch(error){return {directory,contained:false,error:String(error?.message??error)};}
  }));
}

export async function assessVerifierTransport(verifier,cause,scope){
  const {id,directory}=verifier;
  const failure={cause,invocation:id,directory};
  const held=reason=>({failure,reason});
  try{
    const receipt=readInvocationResult(verifier);
    if(receipt.state!=='completed'||receipt.exitCode!==-1||receipt.failure!==`Error: ${cause}`||receipt.failureCode)
      return held('Reconcile the retained verifier completion receipt');
    const checkpoint=readNativeRoleCheckpoint(verifier,verifier.cwd,'codex');
    const acknowledged=JSON.parse(readFileSync(join(directory,'native-checkpoint-outcome.json'),'utf8'));
    if(!checkpoint||acknowledged.invocation!==id||acknowledged.session!==checkpoint.session||acknowledged.status!=='acknowledged')
      return held('Establish the exact acknowledged verifier session');
    failure.session=checkpoint.session;
    if(verifierStopRecorded(verifier))return held(verifierStopReason);
    if(readFileSync(join(directory,'stdout.log')).length)
      return held('Assess the retained verifier output before replacing the verifier');
    if(new HerdrAdapter().inspectInvocationProcesses(verifier)!=='NO_LIVE_PROCESSES')
      return held('Confirm the exact verifier and its contained processes have stopped');
    if(!scope.project||!scope.policyHash)return held('Establish the captured verification policy');
    if(verifier.cwd!==scope.owner.cwd||!await verifierRevisionMatches(verifier,{
      candidate:scope.candidate,base:scope.base,target:scope.deliver?scope.project:undefined,
    }))return held(verifierRevisionReason);
    const policy=await capturePolicy(scope.owner,scope.candidate,scope.base,scope.project,true,scope.admission);
    if(policy.finding||policy.policyHash!==scope.policyHash)return held('Reconcile the captured verification policy');
    assertTemporalIssueSources(verifier.temporalIssueSources,'verifier transport recovery');
    readInvocationInput(verifier);
    return {failure};
  }catch{
    return held('Reconcile the retained verifier checkpoint, source identity and input evidence');
  }
}

export async function readVerification(invocation,candidate,base,sourceMvp,compactLargeEvidence,contribution,criteriaRequirement){
  return readBoundVerification(invocation,candidate,base,sourceMvp,compactLargeEvidence,true,contribution,criteriaRequirement);
}

// A finding the Verifier wrote as an object is still a blocking finding: it is carried as text, never dropped.
function verifierFindings(result){
  return verdictFindings(result.findings);
}

const unspecifiedSourceFinding='The independent Verifier rejected the candidate without a specific finding; read its evidence and report.';

async function readBoundVerification(invocation,candidate,base,sourceMvp,compactLargeEvidence,checkWorkspace,contribution,criteriaRequirement){
  const narrowedAcceptance=Array.isArray(criteriaRequirement)?criteriaRequirement:undefined;
  const rejected=findings=>({candidate,base,pass:false,status:'unavailable',
    findings:compactLargeEvidence&&exceedsInlineSourceVerdict(findings)
      ?['Independent verification is unavailable. Full diagnostics are retained in the verifier invocation.']:findings,
    evidence:[],directory:invocation.directory});
  // A refusal about the verdict's own fields can be fixed by the same Verifier (#61).
  const fields=findings=>({...rejected(findings),correctable:true});
  try{
    if(checkWorkspace&&await inspectCandidate(invocation,base)!==candidate)return rejected(['Verifier changed the candidate']);
    const raw=roleResult(invocation.directory);
    if(raw.waiting?.kind==='external'){
      const waiting=assignmentWait(raw.waiting,[]);
      return {...rejected([waiting.reason]),evidence:waiting.evidence,resumeCondition:waiting.resumeCondition};
    }
    // The verdict binds to the exact candidate; its other fields are read as given.
    if(!namesCandidate(raw.candidate,candidate)||narrowedAcceptance&&raw.candidate.length!==candidate.length||typeof raw.pass!=='boolean')
      return fields(['Independent verdict lacks the matching candidate or a pass value']);
    if(contribution&&[raw.base,raw.mvpReview?.binding?.base].some(reported=>reported!==undefined&&!namesCandidate(reported,base)))
      return rejected(['Independent verdict names a different contribution base']);
    const input=reviewedInput(invocation,retainedVerificationInput(invocation));
    // A pass counts only with the security section planning required for this goal (#576).
    const security=securitySectionFindings(suppliedAssignment(input)?.securityReview,raw);
    if(security.length&&verifierFindings(raw).length===0)return fields(security);
    const {verdict:result,notes}=classifyCaseFindings(raw,input);
    const findings=verifierFindings(result);
    // Nor does a pass that skips a change to what the candidate is judged by; the same Verifier is asked, not the Developer (#1183).
    const unanswered=!findings.length&&measureReminder(result,input);
    if(unanswered)return fields([unanswered]);
    const checkSuggestions=reviewedCandidate(input)?.deterministicGate&&Array.isArray(raw.checkSuggestions)
      ?raw.checkSuggestions.filter(value=>typeof value==='string'&&value.trim()).slice(0,8).map(value=>value.trim().slice(0,500))
      :[];
    const caseEvidence={followUps:[...new Set([...notes,...wrongResults(result)])],raw,checkSuggestions};
    // Recorded invariants are enforced here, not argued: the Verifier reports each one; a violation, an unflagged or
    // unrecorded change, or a missing report rejects the candidate whatever `pass` says.
    const rules=await readInvariantsVerdict(invocation,candidate,base,result,input);
    const architecture=[...rules.findings,
      ...await readPrototypeVerdict(invocation,candidate,base,input),...await readNamedRulesVerdict(invocation,candidate,base),...measureFindings(raw)];
    if(architecture.length)return {...sourceVerdict(invocation,candidate,base,false,[...architecture,...findings],result,compactLargeEvidence,false,{...caseEvidence,runnerFindings:architecture.length}),
      ...(rules.unplanned?{unplannedRule:true}:{})};
    const contributionVerdict=async (pass,findings,locations,structured=false)=>{
      const verdict=sourceVerdict(invocation,candidate,base,pass,findings,result,compactLargeEvidence,structured,caseEvidence);
      if(!contribution||pass)return verdict;
      const outside=await outsideContribution(invocation.cwd,base,candidate,locations).catch(()=>false);
      return {...verdict,...(outside?{outsideContribution:true}:{}),
        ...(verdict.verdictSha256?{findingSummaries:findings.slice(0,8).map(finding=>finding.split(/\r?\n/,1)[0].slice(0,900))}:{})};
    };
    if(sourceMvp?.binding.candidate===candidate&&sourceMvp.binding.base===base&&result.mvpReview!==undefined){
      const reviewed=validateMvpReview(result.mvpReview,sourceMvp.binding,sourceMvp.acceptance);
      if(reviewed.valid&&reviewed.blockers.length)return await contributionVerdict(false,
        reviewed.blockers.map(finding=>finding.summary),reviewed.blockers.map(finding=>finding.location),true);
    }
    const pass=result.pass&&findings.length===0;
    if(pass&&narrowedAcceptance&&!(Array.isArray(result.criteria)&&result.criteria.length===narrowedAcceptance.length&&
      result.criteria.every(item=>item?.met===true&&typeof item.note==='string'&&item.note.trim())))
      return fields(['The final Verifier pass needs evidence for every current acceptance item.']);
    if(pass&&typeof criteriaRequirement==='number'){
      const ticketCriteria=result.candidate===candidate?ticketCriterionEvidence(result.criteria,criteriaRequirement):undefined;
      if(!ticketCriteria||!await ticketCriteriaMatchCommit(invocation.cwd,candidate,ticketCriteria))
        return fields(['The independent Verifier did not establish every acceptance item from committed content.']);
      return {...await contributionVerdict(true,[],[]),ticketCriteria};
    }
    return await contributionVerdict(pass,!pass&&!findings.length?[unspecifiedSourceFinding]:findings,findings);
  }catch(error){
    throwFolderGone(invocation.cwd);
    return {...rejected([`Independent verification is unresolved: ${error.message}`]),...(error instanceof RoleFormatError?{unstructured:true}:{})};
  }
}

// Only route findings with explicit, tracked locations wholly outside the reviewed diff.
async function outsideContribution(cwd,base,candidate,locations){
  const cited=locations.map(location=>Array.from(location.matchAll(/(?:^|[\s,(\[])(?:`([^`:\r\n]+)`?|([^\s`:,()[\]]+)):\d+/g),
    match=>(match[1]??match[2]).replaceAll('\\','/').replace(/^\.\//,'')));
  if(!cited.length||cited.some(paths=>!paths.length))return false;
  const paths=[...new Set(cited.flat())];
  if(paths.some(path=>path.split('/').some(part=>!part||part==='.'||part==='..')))return false;
  const changed=new Set(readAffectedPaths(cwd,base,candidate));
  if(paths.some(path=>changed.has(path)))return false;
  const tracked=(await new GitDelivery().command(cwd,'--literal-pathspecs','ls-tree','-r','--full-tree','--name-only','-z',base,'--',...paths)).split('\0');
  return paths.every(path=>tracked.includes(path));
}

// The workflow passes only the location; the launched spec with its input is retained beside the verdict.
function retainedVerificationInput(invocation){
  const manifest=join(invocation.directory,'invocation.json');
  const spec=existsSync(manifest)?JSON.parse(readFileSync(manifest,'utf8')):invocation;
  return readInvocationInput(spec);
}

/** The input a verdict answers. A correction turn holds only the correction (same session), or adds it after the original input. */
function reviewedInput(invocation,input,seen=new Set()){
  if(reviewedCandidate(input))return input;
  const manifest=join(invocation.directory,'invocation.json');
  const spec=existsSync(manifest)?JSON.parse(readFileSync(manifest,'utf8')):{},before=spec.nativeResume?.directory;
  // A session can be continued more than once, so the original input can lie several turns back.
  if(before&&before!==invocation.directory&&!seen.has(before)&&existsSync(join(before,'invocation.json'))){
    const earlier={directory:before};
    return reviewedInput(earlier,retainedVerificationInput(earlier),new Set([...seen,before]))??input;
  }
  return spec.stdinArtifact?readInvocationInput({...spec,stdin:undefined})??input:input;
}

/** Invariant findings for a verdict, from the invariants and decision changes the Verifier was actually given, the owner's on this ticket included. */
async function readInvariantsVerdict(invocation,candidate,base,result,input){
  const {invariants,changesDecision,reference}=suppliedInvariants(suppliedAssignment(input));
  if(!invariants.length)return {findings:[]};
  let recordChanged=false;
  if(result.invariants?.some?.(item=>item?.status==='changed')){
    const changed=await new GitDelivery().command(invocation.cwd,'diff','--ignore-submodules=none','--name-only','--no-renames',reference??base,candidate,'--');
    recordChanged=changed.split(/\s+/).some(isArchitectureRecord);
  }
  const approved=[...changesDecision,...ownerChangedRules(input,invariants)];
  return {findings:invariantFindings(invariants,result.invariants,{changesDecision:approved,recordChanged}),
    // The Developer rewrote the record on purpose, so only a decision helps, not a repair (#1252).
    unplanned:recordChanged&&unplannedChanges(invariants,result.invariants,approved).length>0};
}

/**
 * A candidate that changes docs/invariants/*.md must leave those rules readable: otherwise every named rule silently stops
 * being supplied to the Developer and Verifier after delivery (public #86). Applies whether or not rules were supplied.
 */
async function readNamedRulesVerdict(invocation,candidate,base){
  // Compared with the ticket base, not the seeded documents: agreed rule files the factory seeded are delivered by this goal too.
  const changed=(await new GitDelivery().command(invocation.cwd,'--no-replace-objects','diff','--ignore-submodules=none','--name-only','--no-renames','-z',
    '--diff-filter=d',base,candidate,'--')).split('\0').filter(isNamedRuleFile);
  if(!changed.length)return [];
  const error=committedRuleError(invocation.cwd,candidate);
  if(!error)return [];
  // The same error already on the base is not this change's doing; it stays a setup finding for the owner.
  // Line numbers shift with unrelated edits, so the comparison leaves them out.
  const unplaced=text=>text?.replace(/ line \d+:/g,':');
  if(unplaced(committedRuleError(invocation.cwd,base))===unplaced(error))return [];
  return [`The named invariants in docs/invariants/ cannot be read after this change, so none of them would be checked: ${error}`];
}

/** A throwaway prototype delivers no code: every changed path outside its decision notes rejects the candidate. */
async function readPrototypeVerdict(invocation,candidate,base,input){
  const assignment=suppliedAssignment(input);
  if(!assignment?.prototype)return [];
  // Files the factory seeded before the Developer started are not the Developer's delivery.
  const {reference}=suppliedInvariants(assignment);
  const changed=await new GitDelivery().command(invocation.cwd,'--no-replace-objects','diff','--ignore-submodules=none','--name-only','--no-renames','-z',reference??base,candidate,'--');
  return prototypeFindings(changed.split('\0').filter(Boolean));
}

export async function prepareReconciledReview(previous,current){
  try{
    const {verifier,verification,sourceMvp}=previous;
    if(!verification.pass||previous.policyHash!==current.policyHash||verification.base===current.base||
      !sameLaunch(readFileSync(join(verifier.directory,'invocation.json'),'utf8'),verifier)) return;
    const observed=readInvocationResult(verifier);
    if(observed.state!=='completed'||observed.exitCode!==0||observed.failure||observed.failureCode)return;
    const input=readInvocationInput(verifier),marker='\n\nVerification candidate:\n';
    const start=input?.lastIndexOf(marker)??-1;
    if(start<0)return;
    const context=JSON.parse(input.slice(start+marker.length));
    if(context.candidate!==verification.candidate||context.base!==verification.base||context.policyHash!==current.policyHash)return;
    const verdict=await readBoundVerification(verifier,verification.candidate,verification.base,sourceMvp,
      Boolean(verification.verdictSha256),false);
    if(!sameVerdict(verdict,verification))return;
    const cwd=verifier.cwd,git=new GitDelivery();
    if(await inspectCandidate(verifier,current.base)!==current.candidate||
       !await git.hasCommitAncestor(cwd,verification.base,current.base)||
       !await git.hasCommitAncestor(cwd,verification.candidate,current.candidate))return;
    const delta=(from,to)=>git.command(cwd,'--no-replace-objects','diff','--no-ext-diff','--no-renames',
      '--ignore-submodules=none','--name-status',from,to,'--');
    const [targetChanges,candidateChanges]=await Promise.all([
      delta(verification.base,current.base),delta(verification.candidate,current.candidate)]);
    if(Buffer.byteLength(targetChanges)+Buffer.byteLength(candidateChanges)>64*1024)return;
    return {previous:verdict,current:{base:current.base,candidate:current.candidate},targetChanges,candidateChanges};
  }catch{/* A current independent verification can proceed with its normal input. */}
}

/** For a repair after a failed check, which has no verdict to read (#1366). */
export async function readCancelledWork(siblings,readReceipts){
  return cancelledWorkRepair(await cancelledSiblings(siblings,readReceipts));
}

export async function prepareSourceRepair(invocation,instructions,outcome,siblings,readReceipts){
  const cancelled=await readCancelledWork(siblings,readReceipts);
  try{
    const {verification}=outcome;
    const references=verification.verdictReferences??(verification.verdictSha256?[verification]:[]);
    const {candidate,base}=verification;
    if(verification.status!=='rejected'||!references.length||await inspectCandidate(invocation,base)!==candidate)
      throw Error('Rejected source candidate or verdict reference changed');
    const retained=await Promise.all(references.map(async ({directory,verdictSha256,structuredBlockers})=>{
      const raw=readRetainedSourceVerdict(directory,verdictSha256);
      if(!namesCandidate(raw.candidate,candidate))throw Error('Retained independent verdict candidate changed');
      const verifier={directory,cwd:invocation.cwd},input=retainedVerificationInput(verifier);
      const {verdict:result}=classifyCaseFindings(raw,input);
      const findings=structuredBlockers
        ?result.mvpReview.findings.filter(finding=>finding.classification==='BLOCKER').map(finding=>finding.summary)
        :[...(await readInvariantsVerdict(verifier,candidate,base,result,input)).findings,...await readPrototypeVerdict(verifier,candidate,base,input),
          ...await readNamedRulesVerdict(verifier,candidate,base),...measureFindings(raw),
          ...verifierFindings(result)];
      return {findings:findings.length?findings:[unspecifiedSourceFinding],evidence:result.evidence??[]};
    }));
    const restore=(items,placeholder,field)=>{
      let index=0;
      const expanded=items.flatMap(item=>item===placeholder?retained[index++]?.[field]??[]:[item]);
      if(index!==retained.length)throw Error('Retained independent verdict does not match the repair evidence');
      return expanded;
    };
    const evidence={...outcome,verification:{...verification,
      findings:restore(verification.findings,retainedSourceFindings,'findings'),
      evidence:restore(verification.evidence,retainedSourceEvidence,'evidence')}};
    const {stdinArtifact:_,...launch}=invocation;
    return retainInvocationInput({...launch,stdin:(readInvocationInput(invocation)??'')+(cancelled?'\n\n'+cancelled:'')+instructions+repairEvidence(evidence)});
  }catch(error){return {finding:`Source repair evidence is unresolved: ${error.message}`};}
}

export async function prepareRecoveryInput(invocation,evidence){
  try{
    const {stdinArtifact:_,...launch}=invocation;
    return retainInvocationInput({...launch,stdin:recoveryInput(readInvocationInput(invocation)??'',evidence)});
  }catch(error){return {finding:`Recovery input is unresolved: ${error.message}`};}
}

function publicationInvocation(owner,project,candidate,base,database,retry=0){
  const identity=temporalPublicationProcess(owner,retry);
  // Retained publication manifests and reservations compare the full launch arguments.
  return {...identity,cwd:project.repo,
    executable:process.execPath,timeoutMs:300000,args:[fileURLToPath(new URL('./publication-worker.mjs',import.meta.url)),
      JSON.stringify({database,invocation:owner.id,publication:identity.id,project:{repo:project.repo,target:project.target,delivery:project.delivery},candidate,base})]};
}

/** Whether this publication lost its startup claim: then its Git command never ran and never will. */
const publicationNeverRan=publication=>invocationStartupDecision(publication)==='cancel';

/** The identity for this retry. One whose worker was lost before it claimed its start never ran, so it doesn't count (#1171). */
function nextPublication(owner,project,candidate,base,database,retry=0){
  for(let index=0;;index++){
    const publication=publicationInvocation(owner,project,candidate,base,database,index);
    if(!publicationNeverRan(publication)&&retry--===0)return publication;
  }
}

function retainedPublicationInvocation(owner,project,candidate,base,database,publication){
  const {id}=temporalPublicationProcess(owner);
  const retry=publication?.id?.startsWith(id+'-')?Number(publication.id.slice(id.length+1)):0;
  if(!Number.isSafeInteger(retry)||retry<0)throw Error('Invalid publication retry identity');
  return publicationInvocation(owner,project,candidate,base,database,retry);
}

function publicationReceipt(publication,observed,candidate,base){
  if(observed.state!=='completed'||observed.failure||observed.failureCode||![0,1].includes(observed.exitCode))return;
  let receipt;
  try{receipt=roleResult(publication.directory);}
  catch(error){if(observed.exitCode===1)return;throw error;}
  if(receipt.candidate!==candidate||receipt.base!==base||receipt.publication!==publication.id)
    throw Error('Publication receipt does not match its reservation');
  const paths=receipt.dirtyPaths;
  const obstructed=Array.isArray(paths)&&paths.length>0&&paths.every(path=>typeof path==='string'&&path.length>0);
  // Earlier workers reported the same obstruction receipt with exit code zero.
  if(obstructed||observed.exitCode===0&&paths===undefined)return receipt;
}

export async function stopPublication(owner,review,candidate){
  const context=Context.current(),heartbeat=globalThis.setInterval(()=>context.heartbeat({stoppingPublication:owner.id}),1000);
  try{
  context.heartbeat({stoppingPublication:owner.id});
  const directory=foldCase(realpathSync.native(await new GitDelivery().commonDirectory(review.project.repo)));
  const database=join(directory,'herdr-factory-owner.sqlite');
  const lock=existsSync(database)?openReadOnlyDatabase(database):undefined;
  let reservation;
  try{
    const row=lock?.prepare('SELECT document FROM ownership WHERE id=1').get();
    ({reservation}=publicationOwnership(JSON.parse(row?.document??'null'),review.temporalRoute));
  }finally{lock?.close();}
  // The reserved identity first: a repeated stop has already cancelled it, and must not look for the next one.
  const reserved=reservation?.effect?.invocation===owner.id&&
    retainedPublicationInvocation(owner,review.project,candidate,review.base,database,reservation.effect.publication);
  const publication=reserved&&isDeepStrictEqual(reservation.effect.publication,reserved)?reserved:
    nextPublication(owner,review.project,candidate,review.base,database,review.publicationRetry);
  if(!existsSync(join(publication.directory,'invocation.json'))){
    if(reservation?.effect?.invocation===owner.id)throw Error('Publication launch remains unacknowledged');
    if(await new HerdrAdapter().find(publication))throw Error('Native publication exists without its launch manifest');
    const scope=readWorkerJobScope();
    if(scope&&!reservation&&isTemporalPublicationDirectoryAbsent(publication.directory)){
      return {status:'not-launched',id:publication.id,directory:publication.directory,scope};
    }
    return;
  }
  await stopInvocation(publication);
  if(reservation?.state===owner.directory&&isPublicationReservationOwner(reservation.owner)&&
    isDeepStrictEqual(reservation.effect,{kind:'temporal-delivery',invocation:owner.id,candidate,base:review.base,publication})){
    return {status:'stopped',invocation:publication,reservationOwner:reservation.owner};
  }
  }finally{globalThis.clearInterval(heartbeat);}
}

export async function reconcileAmendedPublication(owner,review){
  const context=Context.current(),git=new GitDelivery(),adapter=new HerdrAdapter();let lock;
  const heartbeat=globalThis.setInterval(()=>context.heartbeat({reconcilingPublication:owner.id}),1000);
  try{
    context.cancellationSignal.throwIfAborted();
    const directory=foldCase(realpathSync.native(await git.commonDirectory(review.project.repo)));
    const database=join(directory,'herdr-factory-owner.sqlite'),path=join(owner.directory,'publication-amendment-reconciliation.json');
    if(!existsSync(database)){publicationOwnership(null,review.temporalRoute);return {base:review.base};}
    lock=new DatabaseSync(database);lock.exec('PRAGMA busy_timeout=1000');
    const retained=()=>JSON.parse(lock.prepare('SELECT document FROM ownership WHERE id=1').get()?.document??'null');
    // The repository has one publication slot. Another goal publishing there now is not this ticket's interrupted publication:
    // leave its reservation alone and reconcile only this ticket's own effects (#946).
    const ours=value=>{
      const {reservation:held}=publicationOwnership(value,review.temporalRoute);
      return held&&[owner,...(review.priorOwners??[])].some(item=>held.state===item.directory)?held:undefined;
    };
    const document=retained(),reservation=ours(document);
    const receipt=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):undefined;
    let completedEffect;
    if(!reservation&&!receipt){
      for(const previous of [owner,...(review.priorOwners??[]).slice().reverse()]){
        for(let retry=0;;retry++){
          const manifest=join(temporalPublicationProcess(previous,retry).directory,'invocation.json');
          if(!existsSync(manifest))break;
          const recorded=JSON.parse(readFileSync(manifest,'utf8')),input=JSON.parse(recorded.args[1]);
          if(input.base!==review.base)continue;
          const publication=publicationInvocation(previous,review.project,input.candidate,review.base,database,retry);
          if(publicationNeverRan(publication))continue;
          if(!isDeepStrictEqual(recorded,publication))throw Error('Completed publication identity changed');
          const handle=await adapter.find(publication)??{id:publication.id,directory:publication.directory,address:`retained:${publication.id}`};
          const result=publicationReceipt(publication,await adapter.observe(handle),input.candidate,review.base);
          if(!result)throw Error('Cleared publication lacks matching native evidence');
          if(result.dirtyPaths?.length)continue;
          completedEffect={state:previous.directory,effect:{kind:'temporal-delivery',invocation:previous.id,candidate:input.candidate,base:review.base,publication}};
          break;
        }
        if(completedEffect)break;
      }
    }
    if(!reservation&&!receipt&&!completedEffect)return {base:review.base};
    const previous=reservation??receipt?.reservation??completedEffect,effect=previous?.effect;
    const prior=[owner,...(review.priorOwners??[])].find(item=>previous.state===item.directory&&effect?.invocation===item.id);
    if(!prior||effect.base!==review.base||!isDeepStrictEqual(effect,{kind:'temporal-delivery',invocation:prior.id,
      candidate:effect.candidate,base:review.base,
      publication:retainedPublicationInvocation(prior,review.project,effect.candidate,review.base,database,effect.publication)}))
      throw Error('Amendment cannot reconcile unrelated publication ownership');
    const publication=effect.publication;
    if(readFileSync(join(publication.directory,'invocation.json'),'utf8')!==JSON.stringify(publication))throw Error('Prior publication identity changed');
    const handle=await adapter.find(publication)??{id:publication.id,directory:publication.directory,address:`retained:${publication.id}`};
    const observation=await adapter.observe(handle);
    if(observation.state==='running')throw Error('Prior publication still owns a live native process');
    await git.command(owner.cwd,'merge-base','--is-ancestor',review.base,effect.candidate);
    await beginPublication(lock,context.cancellationSignal);
    // Another goal may take or release the slot meanwhile; only this ticket's own reservation must be as it was read.
    if(reservation?!isDeepStrictEqual(retained(),document):ours(retained()))throw Error('Publication ownership changed during amendment reconciliation');
    const base=await git.target(review.project);
    if(base!==effect.base&&base!==effect.candidate)throw Error('Target moved beyond the interrupted publication');
    await git.command(owner.cwd,'merge-base','--is-ancestor',base,await git.candidate(owner.cwd));
    if(receipt&&(receipt.base!==base||!isDeepStrictEqual(receipt.reservation,previous)))throw Error('Amendment reconciliation evidence changed');
    context.cancellationSignal.throwIfAborted();
    mkdirSync(owner.directory,{recursive:true});
    writeFileSync(path+'.tmp',JSON.stringify({purpose:'observed-effect-before-amendment',base,reservation:previous,observation},null,2),{flush:true});
    renameSync(path+'.tmp',path);
    clearPublication(lock,reservation);
    lock.exec('COMMIT');
    return {base,reconciliation:path};
  }catch(error){context.cancellationSignal.throwIfAborted();return {base:review.base,finding:`Amended publication is unresolved: ${error.message}`};}
  finally{globalThis.clearInterval(heartbeat);if(lock){if(lock.isTransaction)lock.exec('ROLLBACK');lock.close();}}
}

/** Comments the delivering commit on the outcome's ticket and closes it, detached so a tracker can never delay or fail delivery. */
function closeDeliveredTicket(review,commit,verdictDirectory,owner,verifiedCandidate=commit,extraNotes=[],deliveredCommits,unchanged,author){
  if(!review.ticket||!review.temporalRoute?.state)return;
  // Nobody waits for this, so the worker log is where a close that failed says why (#1278).
  const notClosed=reason=>workerLogger(dirname(review.temporalRoute.state))('ticket-not-closed',{intake:review.ticket.intake,outcome:review.ticket.key,reason});
  let store;try{store=new FactoryStore(review.temporalRoute.state);}catch(error){notClosed(String(error));return;}
  // The exact verdict and retained scope decisions determine which original requirements were met.
  let met,amended,followUps=[];
  try{
    const raw=verdictDirectory&&roleResult(verdictDirectory);
    const assessed=raw&&classifyCaseFindings(raw,retainedVerificationInput({directory:verdictDirectory}));
    const verdict=assessed?.verdict;
    if(verdict?.pass===true&&namesCandidate(verdict.candidate,verifiedCandidate))followUps=[...assessed.notes,...wrongResults(raw)];
    if(verdict?.pass===true&&namesCandidate(verdict.candidate,verifiedCandidate)&&
      Array.isArray(verdict.criteria)&&verdict.criteria.length&&verdict.criteria.every(item=>typeof item?.met==='boolean')){
      met=verdict.criteria.map(item=>item.met);
      amended=amendedCriteria(verdict.amendedCriteria,met.length);
    }
  }catch{/* No per-criterion results. */}
  const recorded=readFindingsLedger({...review.ticket,state:review.temporalRoute.state}).decisions;
  const decisions=review.narrowingDecision===undefined?recorded:recorded?.filter(item=>item.kind==='rule'||item.id===review.narrowingDecision);
  // Over-budget tiers and flaky checks are warnings on the ticket, never a block.
  let notes=[];
  try{
    notes=deliveryCheckNotes(join(owner.directory,'..'),review.project,commit);
  }catch{/* Timing is advisory. */}
  notes.push(...new Set([...followUps,...extraNotes]));
  let choices;try{choices=readChoices(roleResult(author).choices);}catch{/* A hosted Developer returns only its commit. */}
  void settleTicket(store,review.ticket.intake,review.ticket.key,{outcome:'Delivered',commit,...(choices?.length?{choices}:{}),deliveredCommits,evidenceDirectory:verdictDirectory,met,decisions,...(amended?{amended}:{}),...(unchanged?{unchanged}:{}),
    ...(verifiedCandidate!==commit?{verifiedCandidate}:{}),
    acceptance:review.team?.acceptance,...(notes.length?{notes}:{})},{interrupted:notClosed})
    .then(binding=>{const settled=binding?.settlement;if(settled?.error&&!settled.closed)notClosed(settled.error);},error=>notClosed(String(error))).finally(()=>store.close());
}

// `author` is where the Developer wrote its result. The owner can be a later identity of the ticket, renewed for a moved target or a Re-check.
function closePublishedTickets(review,commit,verifier,owner,author,extraNotes,commits,unchanged){
  if(!review.integrationMembers){closeDeliveredTicket(review,commit,verifier?.directory,owner,commit,extraNotes,commits,unchanged,author);return;}
  for(const [index,member] of review.integrationMembers.entries()){
    closeDeliveredTicket({...review,ticket:{intake:review.ticket.intake,key:member.key},team:{acceptance:member.acceptance}},
      commit,member.evidenceDirectory,owner,member.candidate,index?undefined:extraNotes,commits,undefined,member.authorDirectory);
  }
}

const integrationPublicationPath=directory=>join(directory,'joint-publication.json');

function readIntegrationPublication(directory,workflowId){
  try{
    const record=JSON.parse(readFileSync(integrationPublicationPath(directory),'utf8'));
    if(record.workflowId!==workflowId)throw Error('Joint publication evidence belongs to another group');
    return record;
  }catch(error){if(error.code!=='ENOENT')throw error;}
}

// Reconcile a lost acknowledgement against the target ref. Only the reserved, verified commit proves a publication. The tickets' own
// commits prove nothing: somebody else's merge can have them all as ancestors and still have lost their work (#1200).
async function landedPublication(git,project,commit,{advanced=false}={}){
  const target=await git.target(project);
  if(target===commit)return commit;
  // The target can have moved on since a joint publication landed. Known limit: this commit counts too when somebody else merged it
  // between its reservation and its publication, which normally lie moments apart.
  if(advanced&&commit&&await git.hasCommitAncestor(project.repo,commit,target,{strict:true}))return commit;
}

// The publication worker shares this write lock. Sealing also fences a late publisher.
async function sealIntegrationPublication(lock,git,project,directory,workflowId,reservation){
  const previous=readIntegrationPublication(directory,workflowId);
  let delivery=previous?.delivery;
  if(!delivery){
    const effect=reservation?.effect;
    const policyHash=reservation?.integration?.policyHash,base=effect?.base;
    const commit=policyHash&&await landedPublication(git,project,effect?.candidate,{advanced:true});
    if(commit){
      const commits=base&&await git.hasCommitAncestor(project.repo,base,commit)
        ?await publicationCommits(git,project,base,commit):undefined;
      delivery={status:'delivered',commit,base,policyHash,...(commits?{commits}:{})};
    }
  }
  if(!previous||delivery&&!previous.delivery){
    const path=integrationPublicationPath(directory),record=JSON.stringify({workflowId,...(delivery?{delivery}:{})});
    mkdirSync(directory,{recursive:true});
    if(previous){
      writeFileSync(path+'.tmp',record,{flush:true});
      renameSync(path+'.tmp',path);
    }else if(!publishInvocationArtifact(path,record))throw Error('Joint publication evidence changed');
  }
  clearPublication(lock,reservation);
  return delivery;
}

export async function settleIntegrationPublication({manifest,identity,group,members}){
  let goal;
  // Settling must keep trying, so that one step stays visible as failing: an unreadable goal is no final answer here (#1201).
  try{goal=readGoal(manifest);}catch(error){throw Error(error.message,{cause:error});}
  const {project,route,intake,directory:goalDirectory}=goal,git=new GitDelivery();
  const directory=group.settlementDirectory??join(goalDirectory,identity,'developer');
  const common=foldCase(realpathSync.native(await git.commonDirectory(project.repo)));
  using lock=new DatabaseSync(join(common,'herdr-factory-owner.sqlite'));
  lock.exec('PRAGMA busy_timeout=1000');
  await beginPublication(lock,undefined,2000);
  const retained=JSON.parse(lock.prepare('SELECT document FROM ownership WHERE id=1').get()?.document??'null');
  const {reservation}=publicationOwnership(retained,route);
  // A re-check can extend the deadline while settlement is racing a cancellation.
  const own=reservation?.effect?.kind==='temporal-delivery'&&reservation.integration?.workflowId===group.workflowId&&
    (group.pausableDeadline?reservation.integration.settlementDirectory===group.settlementDirectory:
      reservation.integration.expiresAt===group.expiresAt);
  const delivery=await sealIntegrationPublication(lock,git,project,directory,group.workflowId,own?reservation:undefined);
  lock.exec('COMMIT');
  if(delivery)closePublishedTickets({project,temporalRoute:route,ticket:{intake:intake.id},integrationMembers:members},
    delivery.commit,undefined,{directory},undefined,undefined,delivery.commits);
  return delivery;
}

async function integrationMembersReady(context,members){
  try{
    const active=await context.client.withDeadline(Date.now()+integrationMessageMs,()=>Promise.all(members.map(async member=>{
      const handle=context.client.workflow.getHandle(member.workflowId,member.runId);
      const offer=await handle.query(ticketIntegrationAdmission);
      return !!offer&&offer===member.offerId&&(await handle.describe()).status.name==='RUNNING';
    })));
    return active.every(Boolean);
  }catch{return false;}
}

/**
 * Settles a reserved publication whose policy changed before it could be revalidated: once its native publication has
 * stopped, the effect either reached the target (delivered under the policy it was verified with) or it did not
 * (the reservation is released and the delivery refreshes under the current policy).
 */
async function reconcileReservedPublication({lock,selected,reservation,owner,project,candidate,base,commits,database,policyHash,directory,review,verifier,author}){
  const reserved=retainedPublicationInvocation(owner,project,candidate,base,database,reservation.effect.publication);
  if(!isDeepStrictEqual(reservation.effect,{kind:'temporal-delivery',invocation:owner.id,candidate,base,publication:reserved}))
    throw Error('Delivery policy or impact changed while another publication effect remains reserved');
  const adapter=new HerdrAdapter();
  if(existsSync(join(reserved.directory,'invocation.json'))){
    if(readFileSync(join(reserved.directory,'invocation.json'),'utf8')!==JSON.stringify(reserved))throw Error('Reserved publication identity changed');
    const handle=await adapter.find(reserved)??{id:reserved.id,directory:reserved.directory,address:`retained:${reserved.id}`};
    if((await adapter.observe(handle)).state==='running')throw Error('Reserved publication still owns a live native process');
  }
  const git=new GitDelivery();
  await beginPublication(lock);
  if(!isDeepStrictEqual(selected().reservation,reservation))throw Error('Reserved publication ownership changed');
  const target=await git.target(project);
  if(target!==candidate&&target!==base)throw Error('Target moved beyond the reserved publication');
  clearPublication(lock,reservation);lock.exec('COMMIT');
  if(target!==candidate)return {status:'refresh'};
  const reconciliation=join(directory,'publication-reconciliation.json');
  mkdirSync(directory,{recursive:true});
  writeFileSync(reconciliation,JSON.stringify({purpose:'reserved-effect-before-policy-change',candidate,base,policyHash,publication:reserved},null,2));
  closePublishedTickets(review,candidate,verifier,owner,author,undefined,commits);
  return {status:'delivered',commit:candidate,base,commits,policyHash,reconciliation};
}

async function publicationCommits(git,project,base,candidate){
  const commits=await git.command(project.repo,'rev-list',`${base}..${candidate}`);
  return commits?commits.split(/\s+/):[];
}

export async function recordGoalPublicationOutcome(manifest,outcome){
  const {project,route,directory,intake}=readGoal(manifest),execution=Context.current().info.workflowExecution;
  const common=foldCase(realpathSync.native(await new GitDelivery().commonDirectory(project.repo)));
  const database=join(common,'herdr-factory-owner.sqlite');
  if(!existsSync(database))return;
  using lock=new DatabaseSync(database);
  lock.exec('PRAGMA busy_timeout=1000');
  await beginPublication(lock);
  const retained=JSON.parse(lock.prepare('SELECT document FROM ownership WHERE id=1').get()?.document??'null');
  if(!isDeepStrictEqual(retained?.admission==='temporal'?retained:retained?.route,route)){lock.exec('ROLLBACK');return;}
  const {reservation}=publicationOwnership(retained,route);
  const goal=reservation?.goal;
  const own=reservation?.effect?.kind==='temporal-delivery'&&insidePath(directory,reservation.state)&&
    (!goal||goal.intake===intake.id&&goal.workflowId===execution.workflowId&&goal.runId===execution.runId);
  if(own)recordPublicationOutcome(lock,execution,outcome,reservation);
  lock.exec('COMMIT');
}

export async function deliverCandidate(owner,review,outcome,policy,verifier,sourceMvp,checkout,neverRan=0){
  let lock,readReservation,effect;
  const context=Context.current(),beat=()=>context.heartbeat({delivery:owner.id});
  let heartbeat=globalThis.setInterval(beat,1000);
  try{
    beat();context.cancellationSignal.throwIfAborted();
    if(outcome.failure||outcome.failureCode)throw Error('Delivery requires a successful author invocation');
    const {project,base,integrationGroup:group}=review,candidate=outcome.verification?.candidate,git=new GitDelivery();
    if(!project||!policy?.policyHash||!candidate||outcome.verification?.pass!==true)throw Error('Delivery needs a configured project and independent candidate evidence');
    const common=async cwd=>foldCase(realpathSync.native(await git.commonDirectory(cwd)));
    const directory=await common(project.repo);
    if(await common(owner.cwd)!==directory||await common(verifier.cwd)!==directory)throw Error('Delivery evidence belongs to another repository');
    const database=join(directory,'herdr-factory-owner.sqlite');
    const publication=nextPublication(owner,project,candidate,base,database,review.publicationRetry);
    effect={kind:'temporal-delivery',invocation:owner.id,candidate,base,publication};
    // Reuse the repository ownership database as the local Git-effect mutex.
    // An existing runner record, including unreconciled ownership, remains authoritative.
    lock=new DatabaseSync(database);
    lock.exec('PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
    const retained=()=>JSON.parse(lock.prepare('SELECT document FROM ownership WHERE id=1').get()?.document??'null');
    const selected=()=>publicationOwnership(retained(),review.temporalRoute);
    readReservation=()=>selected().reservation;
    let {reservation,route}=selected();
    if(reservation){
      await sweepClosedPublication(lock,context.client?.workflow,route?.state,context.cancellationSignal);
      context.cancellationSignal.throwIfAborted();
      ({reservation,route}=selected());
    }
    if([owner,...(review.priorOwners??[])].some(item=>item.directory===reservation?.state)&&reservation.effect?.publication&&
      publicationNeverRan(reservation.effect.publication)){
      await beginPublication(lock,context.cancellationSignal);
      if(isDeepStrictEqual(selected().reservation,reservation))clearPublication(lock,reservation);
      lock.exec('COMMIT');
      ({reservation,route}=selected());
    }
    if(!reservation||jointPublicationExpired(reservation)){
      await beginPublication(lock,context.cancellationSignal);
      ({reservation,route}=selected());
      if(jointPublicationExpired(reservation)){
        const {workflowId,settlementDirectory}=reservation.integration;
        await sealIntegrationPublication(lock,git,project,settlementDirectory??reservation.state,workflowId,reservation);
        ({reservation,route}=selected());
      }
    }
    if(group){
      if(group.workflowId!==context.info.workflowExecution?.workflowId)throw Error('Joint publication belongs to another workflow');
      const sealed=readIntegrationPublication(group.settlementDirectory??owner.directory,group.workflowId);
      if(sealed?.delivery){
        closePublishedTickets(review,sealed.delivery.commit,verifier,owner,outcome.directory,outcome.followUps,sealed.delivery.commits);
        return sealed.delivery;
      }
      if(sealed||Date.now()>=group.expiresAt)return {status:'unavailable',finding:'The joint publication was withdrawn or expired.'};
    }
    const priorOwner=reservation=>reservation&&review.priorOwners?.find(previous=>reservation.state===previous.directory&&
      isDeepStrictEqual(reservation.effect,{kind:'temporal-delivery',invocation:previous.id,candidate,base,
        publication:retainedPublicationInvocation(previous,project,candidate,base,database,reservation.effect?.publication)}));
    const competing=reservation=>reservation&&!priorOwner(reservation)&&
      (reservation.state!==owner.directory||!isDeepStrictEqual(reservation.effect,effect));
    if(competing(reservation)){
      if(review.concurrentDelivery&&reservation.effect?.kind==='temporal-delivery')return busyPublication(reservation);
      throw Error('Repository is retained by existing factory ownership');
    }
    const prior=priorOwner(reservation);
    if(!reservation&&review.concurrentDelivery){
      const actual=await git.target(project);
      if(actual!==base&&actual!==candidate)return {status:'moved',base:actual};
    }
    const bound=policy.checks?.[0]?.checkAdmission;
    const current=await capturePolicy(owner,candidate,base,project,policy.verificationSlot,bound?(bound.target?'target':'workspace'):undefined,
      policy.policyHash,policy.checks?.[0]?.checkWorkspace!==undefined);
    if(current.finding)throw Error(current.finding);
    const commits=await publicationCommits(git,project,base,candidate);
    if(current.policyHash!==policy.policyHash||!isDeepStrictEqual(current.impact,policy.impact)){
      if(!reservation||group)return {status:'refresh'};
      // A worker replacement changed the policy while this exact Git effect is reserved. Reconcile the effect first,
      // so sibling publishers are not left busy behind a reservation nobody will clear.
      return await reconcileReservedPublication({lock,selected,reservation,owner:prior??owner,project,candidate,base,commits,database,
        policyHash:policy.policyHash,directory:owner.directory,review,verifier,author:outcome.directory});
    }
    const adapter=new HerdrAdapter();
    const completed=async spec=>{
      if(readFileSync(join(spec.directory,'invocation.json'),'utf8')!==JSON.stringify(spec))throw Error('Retained invocation identity changed');
      const handle=await adapter.find(spec)??{id:spec.id,directory:spec.directory,address:`retained:${spec.id}`};
      const observed=await adapter.observe(handle);
      if(observed.state==='running')throw ApplicationFailure.create({type:'TemporalPublicationEvidencePending',
        message:`Required invocation ${spec.id} is still observed running; retain its evidence and await terminal observation`});
      if(observed.state!=='completed'||observed.exitCode!==0||observed.failure||observed.failureCode)
        throw Error(`Required invocation ${spec.id} has no successful terminal evidence: ${JSON.stringify(observed)}`);
    };
    // A pre-tier policy dispatched manifests without display metadata. Rebuild
    // their exact identities from the freshly captured command contract.
    const legacy=policy.checks?.length>0&&policy.checks.every(spec=>spec.checkName===undefined&&spec.checkTier===undefined);
    const configured=legacy?current.checks.map(({checkName,checkTier,sharedCheck,...spec})=>spec):current.checks;
    if(legacy&&!isDeepStrictEqual(configured,policy.checks)){
      if(!reservation)return {status:'refresh'};
      throw Error('Retained check contract changed while publication remains reserved');
    }
    const required=[...(configured??[]),...(review.checks??[])];
    const ciChecks=current.ciChecks??[];
    if(!isDeepStrictEqual(current.ciChecks,policy.ciChecks)||(outcome.ciChecks?.length??0)!==ciChecks.length)
      throw Error('Required hosted CI evidence is incomplete');
    for(const [index,check] of ciChecks.entries()){
      const receipt=outcome.ciChecks[index];
      if(receipt.status!=='passed'||receipt.conclusion!=='success'||!receipt.run||receipt.candidate!==candidate||receipt.base!==base||
        receipt.policyHash!==current.policyHash||!isDeepStrictEqual(receipt.check,check)||!(/^[a-f0-9-]{36}$/.test(receipt.identity))||
        receipt.branch!==ciBranch(check,receipt.identity)||!matchesRemoteCiReceipt(verifier.directory,`ci-${receipt.identity}.json`,receipt))
        throw Error('Required hosted CI evidence is stale');
    }
    const reconciled=review.candidateChecksBase!==undefined;
    if(reconciled&&(!review.concurrentDelivery||review.candidateChecksBase===base))
      throw Error('Integrated check scope does not follow the candidate base');
    if(reconciled&&!await git.hasCommitAncestor(owner.cwd,review.candidateChecksBase,base)){
      if(!reservation)return {status:'refresh'};
      throw Error('Integrated check ancestry changed while publication remains reserved');
    }
    const candidateSpecs=review.deterministicGate?required:reconciled?[]:checksForStage(required,'candidate');
    if(outcome.checks?.length!==candidateSpecs.length||outcome.integrationChecks?.length!==required.length)
      throw Error('Required check evidence is incomplete');
    const candidateReceipts=new Map(candidateSpecs.map((spec,index)=>[spec.id,outcome.checks[index]]));
    const validate=(spec,evidence)=>{
      const execution=evidence.execution??spec;
      if(!matchingCheckExecution(spec,evidence.execution))throw Error('Required check execution changed its contract');
      if(evidence.invocation!==spec.id||evidence.directory!==execution.directory||evidence.candidate!==candidate||evidence.base!==base
        ||(evidence.policyHash!==undefined&&evidence.policyHash!==current.policyHash)
        ||evidence.cwd!==checkLocation(execution).cwd||evidence.checkWorkspace!==execution.checkWorkspace
        ||evidence.state!=='completed'||evidence.exitCode!==0||evidence.failure||evidence.failureCode)
        // Cause left out: the check's own evidence holds it, and this only refuses to reuse that evidence.
        throw Error('Required check evidence is stale');
      return execution;
    };
    for(const [index,spec] of required.entries()){
      const receipt=candidateReceipts.get(spec.id),integration=outcome.integrationChecks[index];
      // A pre-tier publication already reserved this exact effect under its old
      // gates. An unreserved legacy full receipt must prove a fresh integration run.
      if(legacy&&!reservation&&current.checks[index]?.checkTier==='full'&&integration.reusedFrom!==undefined)
        return {status:'refresh'};
      const reusable=legacy&&reservation
        ?(policy.reuseOnIntegration?.[index]??(!!project.checks[index]&&!project.checks[index].runOnIntegration))
        :current.reuseOnIntegration?.[index]===true&&spec.checkTier!=='full';
      const integratedSpec={...spec,id:spec.id+'-integration',directory:suffixedArtifactDirectory(spec.directory,'-integration')};
      if(receipt?.carriedFrom||integration.carriedFrom){
        const origin=receipt?.carriedFrom??integration.carriedFrom;
        const expected=reusable&&await carryCheckReceipt(receipt?spec:integratedSpec,origin,current.policyHash,checkout);
        if(!expected||(receipt&&!isDeepStrictEqual(receipt,expected))||
          !isDeepStrictEqual(integration,receipt?{...expected,reusedFrom:spec.id}:expected))return {status:'refresh'};
        continue;
      }
      if(integration.reusedFrom!==undefined){
        if(!receipt||!reusable||!isDeepStrictEqual(integration,{...receipt,reusedFrom:spec.id})||
          !await canReuseCheck(spec,receipt,candidate,base,current.policyHash,checkout))return {status:'recheck',index};
        await completed(validate(spec,receipt));
      }else{
        if(receipt){
          const execution=validate(spec,receipt);
          // A freshly rechecked command can replace a candidate artifact lost since its successful run.
          if(receipt.policyHash!==current.policyHash||hasPassingCheckReceipt(execution)||integration.policyHash!==current.policyHash)
            await completed(execution);
        }
        await completed(validate(integratedSpec,integration));
      }
    }
    await completed(verifier);
    if(sourceMvp&&(sourceMvp.binding.policyHash!==current.policyHash||sourceMvp.binding.briefRevision!==(review.team?.briefRevision??1)||
       !isDeepStrictEqual(sourceMvp.acceptance,review.team?.acceptance??[])))throw Error('Source MVP review brief or policy changed');
    const verdict=await readVerification(verifier,candidate,base,sourceMvp,Boolean(outcome.verification.verdictSha256),undefined,
      review.narrowingDecision?review.team?.acceptance:undefined);
    if(!verdict.pass||!sameVerdict(verdict,outcome.verification))throw Error('Independent verdict changed or did not pass');
    if(await git.candidate(owner.cwd)!==candidate)throw Error('Candidate changed before publication');
    const confirmJointMembers=group?async()=>{
      if(Date.now()>=group.expiresAt||!await integrationMembersReady(context,review.integrationMembers))
        throw Error('A participating ticket left or the group expired before joint publication.');
      context.cancellationSignal.throwIfAborted();
    }:undefined;
    if(confirmJointMembers)await confirmJointMembers();
    context.cancellationSignal.throwIfAborted();
    if(prior){
      const previous=retainedPublicationInvocation(prior,project,candidate,base,database,reservation.effect.publication);
      if(readFileSync(join(previous.directory,'invocation.json'),'utf8')!==JSON.stringify(previous))throw Error('Prior publication identity changed');
      const handle=await adapter.find(previous)??{id:previous.id,directory:previous.directory,address:`retained:${previous.id}`};
      const observed=await adapter.observe(handle);
      if(observed.state==='running')throw Error('Prior publication still owns a live native process');
      await beginPublication(lock,context.cancellationSignal);
      if(!isDeepStrictEqual(selected().reservation,reservation))throw Error('Prior publication ownership changed');
      if(await git.target(project)!==candidate)throw Error('Prior publication effect is not the verified target');
      context.cancellationSignal.throwIfAborted();
      const reconciliation=join(owner.directory,'publication-reconciliation.json');
      writeFileSync(reconciliation,JSON.stringify({candidate,base,policyHash:current.policyHash,
        publication:previous,observation:observed,checks:outcome.checks,integrationChecks:outcome.integrationChecks,verification:verdict},null,2));
      // Settlement finds a landed group by its reservation or by this record.
      if(group)await sealIntegrationPublication(lock,git,project,group.settlementDirectory??owner.directory,group.workflowId,reservation);
      else clearPublication(lock,reservation);
      lock.exec('COMMIT');
      closePublishedTickets(review,candidate,verifier,owner,outcome.directory,outcome.followUps,commits);
      return {status:'delivered',commit:candidate,base,commits,policyHash:current.policyHash,reconciliation};
    }
    // Commit uncertainty before spawning Git. A worker death must not release
    // publication authority while a native Git child could still be running.
    if(!reservation){
      if(await git.target(project)===base){
        const dirty=await git.targetChanges(project,{base,candidate});
        if(dirty.length)return await dirtyTarget(git,dirty,await git.checkedOutTarget(project)??project.repo);
      }
      context.cancellationSignal.throwIfAborted();
      const goal=review.ticket&&publicationGoal({state:owner.directory,route},review.ticket.key);
      if(goal&&publicationGoalClosed(lock,goal))return {status:'unavailable',finding:'The publication goal has already ended.'};
      const identity=processIdentity(process.pid);
      if(group&&!identity)throw Error('Joint publication owner identity is unavailable');
      reservePublication(lock,{state:owner.directory,owner:{pid:process.pid,identity},effect,
        ...(goal?{goal}:{}),
        ...(group?{integration:{...group,policyHash:current.policyHash}}:{})},route);
    }
    if(lock.isTransaction)lock.exec('COMMIT');
    context.cancellationSignal.throwIfAborted();
    // The nested native observer heartbeats this same Temporal Activity with the publication identity.
    globalThis.clearInterval(heartbeat);
    const observed=await executeInvocation(publication,confirmJointMembers);
    beat();
    heartbeat=globalThis.setInterval(beat,1000);
    const receipt=publicationReceipt(publication,observed,candidate,base);
    if(!receipt){
      if(observed.state!=='running'&&publicationNeverRan(publication)&&neverRan<2)
        return await deliverCandidate(owner,review,outcome,policy,verifier,sourceMvp,checkout,neverRan+1);
      if(review.integrationMembers&&!group&&observed.state!=='running'){
        // A terminal failure at the publication boundary lets the source tickets resume once the effect is known absent.
        await beginPublication(lock);
        ({reservation}=selected());
        if(reservation?.state===owner.directory&&isDeepStrictEqual(reservation.effect,effect)&&await git.target(project)!==candidate)
          clearPublication(lock,reservation);
        lock.exec('COMMIT');
      }
      throw Error('Native publication has no successful terminal evidence');
    }
    await beginPublication(lock);
    ({reservation}=selected());
    if(reservation&&(reservation.state!==owner.directory||!isDeepStrictEqual(reservation.effect,effect)))throw Error('Publication ownership changed');
    if(receipt.dirtyPaths?.length){
      clearPublication(lock,reservation);
      lock.exec('COMMIT');
      // Re-check must start a new native invocation with the same verified candidate.
      if(typeof receipt.finding==='string')return {status:'dirty-target',finding:receipt.finding,resumeCondition:receipt.resumeCondition,retryPublication:true};
      return {...await dirtyTarget(git,receipt.dirtyPaths,await git.checkedOutTarget(project).catch(()=>undefined)??project.repo),retryPublication:true};
    }
    if(!await landedPublication(git,project,candidate))throw Error('Target does not contain the verified candidate');
    if(group&&reservation)await sealIntegrationPublication(lock,git,project,group.settlementDirectory??owner.directory,group.workflowId,reservation);
    else clearPublication(lock,reservation);
    lock.exec('COMMIT');
    // The moved target brought the whole change itself: only the merge that shows it is new.
    const unchanged=!group&&await git.sameTree(project.repo,base,candidate)?{unchanged:true}:undefined;
    closePublishedTickets(review,candidate,verifier,owner,outcome.directory,outcome.followUps,commits,unchanged?.unchanged);
    return {status:'delivered',...unchanged,commit:candidate,base,commits,policyHash:current.policyHash};
  }catch(error){
    Context.current().cancellationSignal.throwIfAborted();
    if(error instanceof ApplicationFailure&&error.type==='TemporalPublicationEvidencePending')throw error;
    if(lock?.isTransaction)lock.exec('ROLLBACK');
    if(review.concurrentDelivery&&error.errcode===5){
      try{return busyPublication(readReservation?.());}catch{return {status:'busy'};}
    }
    const unavailable={status:'unavailable',finding:`Local delivery is unresolved: ${error.message}`};
    try{
      const retained=readReservation?.();
      if(retained?.state===owner.directory&&effect&&isDeepStrictEqual(retained.effect,effect))return {...unavailable,retainedPublication:true};
    }catch{/* An uncertain reservation can be recovered by the closed-run sweep. */}
    return unavailable;
  }finally{globalThis.clearInterval(heartbeat);if(lock){if(lock.isTransaction)lock.exec('ROLLBACK');lock.close();}}
}

/** The target branch is checked out in the owner's own folder. Only they know what the uncommitted changes there are. */
async function dirtyTarget(git,paths,folder){
  const saved=(await git.savedSettings(folder))?.path,ask=`Commit or stash ${paths.map(path=>JSON.stringify(path)).join(', ')}. `;
  if(paths.length===1&&paths[0]===saved)return {status:'dirty-target',finding:ask+
    `A crucible setup command, for example one that raised a budget, saved these settings in your own folder ${folder}, and nobody has committed them yet. `+
    'The same file changes with this delivery or has changed since, so Crucible cannot deliver there until you decide.'};
  return {status:'dirty-target',finding:ask+
    `These are changes in your own folder ${folder} that were never committed. ${paths.includes(saved)?`A crucible setup command saved those in ${JSON.stringify(saved)}. `:''}`+
    'Crucible leaves them alone, so it cannot deliver there until you decide.'};
}

function busyPublication(reservation){
  if(reservation?.effect?.kind!=='temporal-delivery')return {status:'busy'};
  const goal=reservation.goal??publicationGoal(reservation);
  return {status:'busy',blocker:{goal:goal?.intake,ticket:goal?.ticket,candidate:reservation.effect.candidate}};
}

// The reconciliation is a retained native invocation, so Activity retry observes the same
// process/effect rather than starting another Git writer in the source worktree.
export async function prepareSourceReconciliation(owner,project,base,identity,contribution){
  if(!/^[a-f0-9]{40,64}$/.test(base))throw Error('Invalid reconciliation base');
  const git=new GitDelivery();
  const common=cwd=>git.commonDirectory(cwd);
  if(foldCase(realpathSync.native(await common(owner.cwd)))!==foldCase(realpathSync.native(await common(project.repo))))
    throw Error('Reconciliation belongs to another repository');
  return {id:identity,directory:join(owner.directory,'reconcile-'+identity),cwd:owner.cwd,executable:process.execPath,timeoutMs:300000,
    args:['-e',`const {execFileSync,spawnSync}=require('node:child_process');
const {projectGitEnvironment}=require(${JSON.stringify(fileURLToPath(new URL('../platform/project-git-environment.ts',import.meta.url)))});
const env=projectGitEnvironment();
// The dashboard reads the files in conflict from this output, so Git speaks English here.
env.LANGUAGE='en';
for(const role of ['AUTHOR','COMMITTER']){
  const probe=spawnSync('git',['var','GIT_'+role+'_IDENT'],{encoding:'utf8',windowsHide:true,env});
  if(probe.error)throw probe.error;
  if(probe.status===0)continue;
  if(!/identity unknown|unable to auto-detect email address|no (?:name|email) was given and auto-detection is disabled/i.test(probe.stderr??''))
    throw Error('Git reconciliation identity lookup failed: '+(probe.stderr??'').trim());
  env['GIT_'+role+'_NAME']='Herdr Factory';
  env['GIT_'+role+'_EMAIL']='herdr-factory@localhost.invalid';
  execFileSync('git',['var','GIT_'+role+'_IDENT'],{stdio:'pipe',windowsHide:true,env});
  console.error('Git reconciliation: using command-scoped Factory '+role.toLowerCase()+' identity');
}
${contribution?`execFileSync('git',['-c','core.longpaths=true','merge','--no-overwrite-ignore','-m','Reconcile contribution with lead head','--',${JSON.stringify(base)}],{stdio:'inherit',windowsHide:true,env});`:`// The outcome's own commits are not on the target yet, so replaying them on the moved target keeps history linear.
// A conflicting replay is abandoned for a merge, which leaves the conflict for the Developer as before.
const rebase=spawnSync('git',['rebase',${JSON.stringify(base)}],{stdio:'inherit',windowsHide:true,env});
if(rebase.error)throw rebase.error;
if(rebase.status!==0){
  spawnSync('git',['rebase','--abort'],{stdio:'inherit',windowsHide:true,env});
  execFileSync('git',['merge','-m',${JSON.stringify(`Merge ${project.target} into this outcome before delivery`)},'--',${JSON.stringify(base)}],{stdio:'inherit',windowsHide:true,env});
}`}`]};
}

/** What stands in the way after the merge above stopped: the files in conflict and the target's newest changes to them, for the owner. */
export async function describeTargetConflict(cwd,base,target='the target branch'){
  try{
    const git=new GitDelivery(),lines=text=>text.split(/\r?\n/).filter(Boolean);
    const files=lines(await git.command(cwd,'-c','core.quotepath=off','diff','--name-only','--diff-filter=U'));
    if(!files.length)return;
    const fork=await git.command(cwd,'merge-base','HEAD',base);
    const changes=lines(await git.command(cwd,'log','--no-merges','-2','--format=%h %s',`${fork}..${base}`,'--',...files)).map(line=>{
      const [commit]=line.split(' ',1);
      return `"${line.slice(commit.length+1)}" (commit ${commit})`;
    });
    return `${target} changed while this ticket was being built. Both changed the same place in ${files.slice(0,5).join(', ')}${files.length>5?` and ${files.length-5} more files`:''}.`+
      (changes.length?` ${target} already has ${changes.join(' and ')}.`:'');
  }catch{/* The words are a help for the owner; the conflict stands without them. */}
}

export async function preparePolicy(author,...request){
  const policy=await capturePolicy(author,...request);
  if(policy.finding)throwFolderGone(author.cwd);
  return policy;
}

export async function readDeliveryBase(project){
  try{return await new GitDelivery().target(project);}
  catch(error){throwFolderGone(project.repo);throw error;}
}

export async function readModelRetryWorktree(cwd){
  const git=new GitDelivery();
  try{
    const [head,status]=await Promise.all([
      git.command(cwd,'rev-parse','--verify','HEAD^{commit}'),
      git.command(cwd,'--no-optional-locks','-c','core.fsmonitor=false','status','--porcelain=v1',
        '--untracked-files=all','--ignore-submodules=none'),
    ]);
    return {head,clean:status===''};
  }catch{return null;}
}

export async function readContributionLead(cwd){
  try{return {head:await new GitDelivery().command(cwd,'rev-parse','--verify','HEAD^{commit}')};}
  catch(error){return {finding:`The contribution's lead head is unreadable: ${error.message}`};}
}

export async function contributionHasMerge(cwd,base){
  return await new GitDelivery().command(cwd,'rev-parse','--verify','MERGE_HEAD').catch(()=>undefined)===base;
}

export async function contributionHasEmptyDiff(cwd,base,candidate){
  return new GitDelivery().sameTree(cwd,base,candidate);
}

/**
 * Whether the work took its own change back, so that nothing is left to deliver. A change that the moved target brought itself
 * (the merge took all of it from there) is no such case: the target has it.
 */
export async function workUndoesItself(cwd,base,candidate){
  const git=new GitDelivery();
  if(!await git.sameTree(cwd,base,candidate))return false;
  const merges=await git.command(cwd,'rev-list','--first-parent','--merges','--parents',`${base}..${candidate}`);
  for(const line of merges.split(/\r?\n/).filter(Boolean)){
    const [merge,own,target]=line.split(' ');
    const fork=await git.command(cwd,'merge-base',own,target);
    if(!await git.sameTree(cwd,fork,own)&&await git.sameTree(cwd,target,merge))return false;
  }
  return true;
}

function recoveredVerifierPause(invocation,retain=false){
  const path=join(invocation.directory,'recovered-verifier-pause.sha256');
  if(!retain&&!existsSync(path))return false;
  const binding=createHash('sha256').update(JSON.stringify(invocation)).digest('hex');
  if(retain){
    mkdirSync(invocation.directory,{recursive:true});
    publishInvocationArtifact(path,binding);
  }
  if(readFileSync(path,'utf8')!==binding)throw Error('Recovered Verifier pause identity mismatch');
  return true;
}

function observedCopilotModel(invocation){
  const resume=invocation.nativeResume;
  const session=resume&&(resume.required||existsSync(resume.path))?resume.session:invocation.id;
  return retainedNativeModel(invocation.directory,session);
}

/** The active launch's backend, for an invocation of that launch's repository only: another project's launch never rebinds it. */
export async function currentBackendSelection(invocation){
  const state=process.env.HERDR_TEMPORAL_FACTORY_STATE;if(!state)return;
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const selection=store.selection();
    if(selection.requested||!selection.backend||!selection.active)return;
    const repo=store.projects().find(item=>item.id===selection.active)?.repo;
    if(!repo)return;
    const git=new GitDelivery(),common=async cwd=>foldCase(realpathSync.native(await git.commonDirectory(cwd)));
    try{if(await common(invocation.cwd)!==await common(repo))return;}catch{return;}
    return selection.backend;
  }finally{store.close();}
}

export async function clearCostHold(scheduled){
  const state=process.env.HERDR_TEMPORAL_FACTORY_STATE;
  if(state)clearInvocationCost(state,temporalVerifierArtifactLocation(scheduled));
}

/** Tries of one launch before it counts as interrupted: 1 to 4 minutes, by whether a try fails at once or waits for its worker (#1164). */
const launchTries=10;

/**
 * Whether no role of this launch runs. With the claim none ever will. Where the claim can't be written (a full disk, a folder that
 * can't be created), nothing was launched while even the manifest is missing: Core gets a launch only after that (#1170).
 */
async function launchIsOver(adapter,invocation){
  try{return adapter.fenceUnstartedInvocation(invocation);}
  catch{return nothingLaunched(adapter,invocation).catch(()=>false);}
}

/** Hides the credentials in the logs of a check that has ended or was stopped. Other commands print data that Crucible reads back. */
async function hideCheckLogs(state,invocation){
  if(!invocation.checkName&&!invocation.checkTier&&!invocation.checkAdmission)return;
  try{await hideLogCredentials(invocation.directory);}
  catch(error){if(state)workerLogger(state)('check-log-not-hidden',{invocation:invocation.id,reason:String(error)});}
}

export async function executeInvocation(scheduled,admission){
  const context=Context.current(),adapter=new HerdrAdapter();
  const beforeStart=typeof admission==='function'?admission:undefined;
  const costAdmission=beforeStart?undefined:admission;
  context.cancellationSignal.throwIfAborted();
  const invocation=temporalVerifierArtifactLocation(scheduled);
  const recovered=invocation!==scheduled;
  const execution=recovered?{execution:invocation}:{};
  // The worker is listed in Herdr under the superagent chat connected to its goal, without a pane. Presentation never owns execution.
  let listedUnder=[];
  if(invocation.agent&&invocation.mvpEvidenceReader)try{
    const scope=temporalEvidenceScope(invocation.mvpEvidenceReader);
    listedUnder=connectedChatTerminals(dirname(scope.state),scope.project,scope.intake);
  }catch{/* The listing is optional. */}
  const state=process.env.HERDR_TEMPORAL_FACTORY_STATE;
  const workerInfo=state?context.info:undefined;
  const previousWorker=workerInfo?.heartbeatDetails?.workerPid;
  let nextProgress=0,progress,retained=false,remoteWriter=workerInfo?.heartbeatDetails?.remoteWriter;
  const heartbeatDetails=()=>({invocation:invocation.id,directory:invocation.directory,
    ...(workerInfo?{workerPid:process.pid}:{}),...(progress?{progress}:{}),...(remoteWriter?{remoteWriter}:{})});
  const beat=()=>context.heartbeat(heartbeatDetails());
  beat();
  const heartbeat=globalThis.setInterval(beat,1000);
  try{
    // This also intercepts intake commands already recorded with a bare gh executable.
    const issue=context.info.workflowType==='intakeTurnWorkflow'&&issueRequest(scheduled.args);
    if(issue){
      const projects=[scheduled.cwd];
      if(state){
        const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
        try {projects.push(...store.projects().map(project=>project.repo));}
        finally {store.close();}
      }
      const read=()=>captureIssue(issue,scheduled.id,scheduled.directory,projects,undefined,context.cancellationSignal);
      const waited=join(scheduled.directory,'tracker-wait.json');
      let since=new Date().toISOString();
      // A try that a restart began again goes on with the same hour.
      try{since=JSON.parse(readFileSync(waited,'utf8')).since;}catch{/* It has not waited yet. */}
      const until=Date.parse(since)+3_600_000;
      let source=await read();
      // A service that is away usually comes back by itself, so the request waits for it before the Orchestrator hears that the read failed.
      while(awayTracker(source)&&Date.now()<until){
        mkdirSync(scheduled.directory,{recursive:true});
        writeFileSync(waited,JSON.stringify({service:awayTracker(source),since}));
        await setTimeout(30_000,undefined,{signal:context.cancellationSignal});
        source=await read();
      }
      context.cancellationSignal.throwIfAborted();
      return {state:'completed',directory:source.directory,exitCode:source.status==='read'?0:1,...(source.error?{issueError:source.error}:{})};
    }
    const hosted=await usesRemoteWriter(invocation,state,context.info.workflowExecution?.workflowId);
    // This identity survives a lost launch or completion acknowledgement.
    const predecessor=invocation.verifierTransportPredecessor;
    const stopped=new Error(verifierStopReason);
    const paused=new Error('The owning outcome paused the recovered Verifier');
    const stale=new Error(verifierRevisionReason);
    const deferred=new Error('Outcome controls changed during verifier transport recovery');
    const controlsUnavailable=new Error('Restore the Temporal outcome control query');
    const dispatchUnavailable=new Error('Reconcile the exact replacement verifier dispatch');
    const admissionFailures=new Map([
      [stopped,VERIFIER_TRANSPORT_STOPPED],[paused,RECOVERED_VERIFIER_PAUSED],[stale,VERIFIER_TRANSPORT_STALE],
      [deferred,VERIFIER_TRANSPORT_DEFERRED],[controlsUnavailable,VERIFIER_TRANSPORT_CONTROLS_UNAVAILABLE],
      [dispatchUnavailable,VERIFIER_TRANSPORT_CONTROLS_UNAVAILABLE],
    ]);
    const recoveredStop=()=>recovered&&(verifierDispatchCancelled(invocation)||verifierStartupCancelled(invocation));
    const pauseRecorded=()=>recovered&&recoveredVerifierPause(invocation);
    const settlePause=async()=>{
      await stopInvocation(scheduled,true);
      return {state:'unavailable',directory:invocation.directory,failure:paused.message,failureCode:RECOVERED_VERIFIER_PAUSED,...execution};
    };
    if(pauseRecorded())return await settlePause();
    if(recoveredStop())
      return {state:'unavailable',directory:invocation.directory,failure:stopped.message,failureCode:VERIFIER_TRANSPORT_STOPPED,...execution};
    const finishCost=settled=>{
      if(state)try{finishInvocationCost(state,invocation,settled);}
      catch(error){workerLogger(state)('cost-finish',{invocation:invocation.id,reason:String(error)});}
    };
    // The fence proves that no try started the role and that none will, so its owner can run it again or ask.
    // A publication is never given up here: its delivery starts the next one itself.
    const neverStarted=async error=>{
      // A second try waits out a file that was only half written. More of them don't help against what the owner has to repair.
      const problem=context.info.attempt>1?projectProblem(invocation.cwd,error):undefined;
      if(context.info.activityType!=='executeInvocation'||!problem&&context.info.attempt<launchTries||context.cancellationSignal.aborted||
        !await launchIsOver(adapter,invocation))throw error;
      finishCost();
      return {state:'interrupted',directory:invocation.directory,launchFailure:problem?.line??error.message.replace(/\s+/g,' ').trim().slice(0,500),
        ...(problem?{projectProblem:problem.once}:{}),...execution};
    };
    if(!hosted)try{recordBackendRebind(invocation,await currentBackendSelection(invocation));}
    catch(error){return await neverStarted(error);}
    const hostedRunner=hosted&&(invocation.remoteWriter.runner??'claude');
    const provider=hostedRunner||effectiveProvider(invocation),controlledWait=!!provider;
    const waitControl=join(invocation.directory,'provider-wait-control.json');
    const writeWaitControl=value=>{
      const staging=waitControl+'.tmp';
      writeFileSync(staging,JSON.stringify({id:invocation.id,...value}),{flush:true});
      renameSync(staging,waitControl);
    };
    const budgetBlocked=new Error('The invocation is waiting for a cost budget re-check');
    let budgetReason;
    const costProvider=provider??(invocation.agent||context.info.workflowType==='intakeTurnWorkflow'?'unknown':undefined);
    const costCheck=state&&costProvider&&existsSync(join(state,'factory.sqlite'))?()=>{
      const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      let decision;
      try{decision=invocationCost(store,context.info.workflowExecution,invocation,costProvider,costAdmission);}
      finally{store.close();}
      if(!decision)return;
      if(!decision.admitted){budgetReason=decision.reason;throw budgetBlocked;}
      const path=costBindingFile(invocation),serialized=JSON.stringify(decision.binding);
      if(!publishInvocationArtifact(path,serialized)){
        const existing=readFileSync(path,'utf8'),{scope,...legacy}=decision.binding;
        if(existing!==serialized&&existing!==JSON.stringify(legacy))throw Error('Retained usage binding changed');
      }
    }:undefined;
    if(hosted)try{
      const ended=await executeRemoteWriter(state,invocation,context,details=>{remoteWriter=details;beat();},()=>{
        try{costCheck?.();}
        catch(error){if(error!==budgetBlocked)throw error;return budgetReason??budgetBlocked.message;}
      });
      if(ended.state==='completed')try{recordHostedDeveloper(invocation,hostedRunner);}
      catch(error){workerLogger(state)('cost-finish',{invocation:invocation.id,reason:String(error)});}
      return ended;
    }finally{
      // A hosted Developer reports no provider usage here: once it settles, its admission is no longer in flight.
      finishCost(!context.cancellationSignal.aborted);
    }
    let lostLaunch;
    const planningRules=invocation.planningArchitectureRules;
    const handle=await adapter.launch(invocation,predecessor||recovered||controlledWait||planningRules||beforeStart||costCheck?async()=>{
      if(planningRules)assertArchitectureRules({repo:invocation.cwd,architecture:planningRules.settings},planningRules.files);
      if(beforeStart)await beforeStart();
      if(controlledWait&&!existsSync(waitControl))writeWaitControl({});
      if(!predecessor&&!recovered){costCheck?.();return;}
      const checkStop=()=>{
        if(recovered&&context.cancellationSignal.aborted)claimVerifierTransport(invocation,'startup','cancel');
        context.cancellationSignal.throwIfAborted();
        if(pauseRecorded())throw paused;
        if(recoveredStop())throw stopped;
        if(predecessor&&verifierStopRecorded(predecessor))throw stopped;
      };
      const checkControls=async({workflowId,runId,revision})=>{
        let current;
        try{
          current=await context.client.withDeadline(Date.now()+temporalWorkflowTimeout,()=>
            context.client.workflow.getHandle(workflowId,runId).query('verifierTransportAdmission'));
        }catch{
          checkStop();
          throw controlsUnavailable;
        }
        checkStop();
        if(current!==revision)throw deferred;
      };
      checkStop();
      if(recovered){
        const {workflowId,runId}=context.info.workflowExecution;
        const held=await context.client.withDeadline(Date.now()+temporalWorkflowTimeout,async()=>{
          const {parentExecution}=await context.client.workflow.getHandle(workflowId,runId).describe();
          if(!parentExecution||workflowId!==`${parentExecution.workflowId}/review/${invocation.id}`)return false;
          const state=await context.client.workflow.getHandle(parentExecution.workflowId,parentExecution.runId).query('controlState');
          return state.pausedByUser||state.pausedByGoal;
        });
        checkStop();
        if(held)throw paused;
      }
      const control=predecessor?.control;
      if(control)await checkControls(control);
      if(predecessor?.revision){
        const matches=await verifierRevisionMatches(invocation,predecessor.revision);
        checkStop();
        if(!matches)throw stale;
        if(control&&!predecessor.fenceDispatch)await checkControls(control);
      }
      costCheck?.();
      if(predecessor?.fenceDispatch||recovered){
        let claimed;
        try{claimed=claimVerifierTransport(invocation,'dispatch','launch');}
        catch{throw dispatchUnavailable;}
        if(!claimed){
          if(recoveredStop())throw stopped;
          // A recovered Activity can lose its Worker before reaching Core. Its
          // next attempt can submit the same named terminal. The wrapper owns startup.
          if(!recovered)throw dispatchUnavailable;
        }
      }
    }:undefined,recovered,()=>{retained=true;},listedUnder).catch(async error=>{
      if(error===budgetBlocked)return budgetBlocked;
      if(error instanceof ArchitectureRulesChanged)admissionFailures.set(error,PLANNING_ARCHITECTURE_CHANGED);
      if(predecessor?.fenceDispatch)context.cancellationSignal.throwIfAborted();
      if(error instanceof InvocationDirectoryError && context.info.activityType==='executeInvocation' && context.info.workflowExecution &&
        await noLaunchAtOverlongLocation(adapter,invocation)){
        context.cancellationSignal.throwIfAborted();
        const {namespace,workflowExecution:execution,activityId:id}=context.info;
        const reason=`${error.message}. Install a valid native artifact-directory mapping, then unpause this Activity.`;
        await context.client.withDeadline(Date.now()+temporalWorkflowTimeout,async()=>{
          // Reject a stale task token, cancellation, reset or an existing pause before requesting a hold.
          await context.client.activity.heartbeat(context.info.taskToken,heartbeatDetails());
          context.cancellationSignal.throwIfAborted();
          await context.client.connection.workflowService.pauseActivity({namespace,execution,id,reason,identity:'herdr-factory'});
        });
      }
      if(!admissionFailures.has(error)){
        lostLaunch=await neverStarted(error);
        return error;
      }
      if(error===paused)return error;
      // A retried activity may have lost its earlier Core response. Fence that
      // request before reporting a hold, even if its controls or Git now differ.
      if(predecessor?.fenceDispatch&&verifierDispatchRecorded(invocation)){
        if(await stopInvocation(invocation)==='stopped')return dispatchUnavailable;
      // Without a recorded dispatch no try reached Core, so the spend that this one admitted ends here.
      }else if(predecessor?.fenceDispatch)finishCost();
      return error;
    });
    if(handle===paused)return await settlePause();
    if(lostLaunch)return lostLaunch;
    if(handle===budgetBlocked)return {state:'unavailable',directory:invocation.directory,failure:budgetReason,failureCode:costBudgetHold};
    if(handle instanceof Error)return {state:'unavailable',directory:invocation.directory,failure:handle.message,
      failureCode:admissionFailures.get(handle),...execution};
    const readWait=(name='')=>{
      try{
        const value=JSON.parse(readFileSync(join(invocation.directory,'provider-wait'+name+'.json'),'utf8'));
        if(value.id===invocation.id)return value;
      }catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
    };
    // Only a provider-limited model role reads its owning workflow's controls; checks and publications have none.
    const owner=controlledWait?context.info.workflowExecution:undefined;
    const stopAtProviderWait=async(costWaiting=false)=>{
      await adapter.stop(handle);
      if(costWaiting&&state)clearInvocationCost(state,invocation);
      if(state)finishInvocationCost(state,invocation);
      return {state:'interrupted',directory:invocation.directory,failureCode:PROVIDER_WAIT_PAUSED,...execution};
    };
    let nextWaitQuery=0,readyAttempt;
    using changes=new InvocationChanges(invocation.directory);
    while(true){
      context.cancellationSignal.throwIfAborted();
      if(pauseRecorded())return await settlePause();
      if(/-check-\d+(?:-integration)?$/.test(invocation.id)&&Date.now()>=nextProgress){
        progress=invocationProgress(handle);
        nextProgress=Date.now()+1000;
      }
      const observed=await adapter.observe(handle);
      if(retained){
        retained=false;
        if(workerInfo&&workerInfo.attempt>1&&previousWorker!==process.pid){
          const action=observed.state==='running'?'adopted':
            existsSync(join(invocation.directory,'stop-requested.json'))?'stopped':'observed';
          workerLogger(state)('invocation-recovery',{pid:process.pid,previousWorker,invocation:invocation.id,action,
            reason:observed.failureCode??observed.state});
        }
      }
      context.cancellationSignal.throwIfAborted();
      // Stop may have recorded the pause and killed the role during observation.
      if(pauseRecorded())return await settlePause();
      // A failed check carries the end of its own output into the repair findings.
      const output=!invocation.agent&&!invocation.nativeCopilot&&observed.exitCode!==0&&
        (observed.state==='completed'||invocation.checkName&&observed.state!=='running')
        ?failedCheckOutput(observed.directory??invocation.directory):undefined;
      const failurePrint=output&&invocation.checkName&&observed.state==='completed'?failedCheckPrint(observed.directory??invocation.directory,
        {cwd:invocation.cwd,commits:[invocation.checkAdmission?.candidate,invocation.checkAdmission?.base]}):undefined;
      // After the comparison above, which reads the output as it was. Agents that run later can open these files.
      if(observed.state!=='running')await hideCheckLogs(state,invocation);
      const attempt=controlledWait?readWait()?.attempt:undefined;
      const costWaiting=controlledWait&&invocationCostWait(invocation)?.waiting===true;
      if(costWaiting&&observed.state==='running'&&Date.now()>=nextWaitQuery){
        nextWaitQuery=Date.now()+1000;
        const control=await context.client.withDeadline(Date.now()+2000,()=>context.client.workflow.getHandle(owner.workflowId,owner.runId).query('controlState'))
          .catch(()=>undefined);
        context.cancellationSignal.throwIfAborted();
        if(control?.pausedByUser||control?.pausedByGoal)return await stopAtProviderWait(true);
      }
      if(Number.isSafeInteger(attempt)&&attempt!==readWait('-ended')?.attempt){
        const saved=readWait('-control');
        if(saved?.attempt===attempt&&saved.decision==='pause')return await stopAtProviderWait();
        const ready=readWait('-ready')?.attempt===attempt;
        if(ready&&readyAttempt!==attempt){readyAttempt=attempt;nextWaitQuery=0;}
        if(observed.state==='running'&&Date.now()>=nextWaitQuery){
          nextWaitQuery=Date.now()+1000;
          const state=await context.client.withDeadline(Date.now()+2000,()=>context.client.workflow.getHandle(owner.workflowId,owner.runId).query('controlState'))
            .catch(()=>undefined);
          context.cancellationSignal.throwIfAborted();
          if(state?.pausedByUser||state?.pausedByGoal){
            writeWaitControl({attempt,decision:'pause'});
            return await stopAtProviderWait();
          }
          if(ready&&state?.phase==='Running')writeWaitControl({attempt,decision:'resume',expiresAt:Date.now()+2000});
        }
      }
      const buildSteps=checkBuildStepEvidence(invocation,observed,output);
      // A worker that is gone may not have ended its own row.
      if(observed.state==='interrupted')finishCost();
      if(observed.state!=='running')return {...observed,directory:invocation.directory,...execution,...(output?{output}:{}),...(failurePrint?{failurePrint}:{}),
        ...(buildSteps?{buildSteps}:{}),
        ...(observed.state==='interrupted'&&invocationStartupDecision(invocation)==='cancel'?{launchFailure:'its process ended before it reported its start'}:{}),
        ...((invocation.agent||invocation.decisionRole||invocation.nativeCopilot)&&
          (observed.state!=='completed'||observed.exitCode!==0||observed.failure)&&verifierStopRecorded(invocation)?{stopRequested:true}:{}),
        ...(invocation.nativeCopilot?{model:observedCopilotModel(invocation)}:{})};
      // A provider or cost wait has its own clock: a permission to go on expires after two seconds.
      await changes.next(context.cancellationSignal,costWaiting||Number.isSafeInteger(attempt)&&attempt!==readWait('-ended')?.attempt);
    }
  }finally{globalThis.clearInterval(heartbeat);}
}

function stoppedCopilotJournalShowsWork(session){
  const path=nativeWorkerJournalPath(session);
  if(!existsSync(path))return false;
  try{
    const events=readFileSync(path,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
    if(!events.length)return false;
    const start=events[0];
    if(start.type!=='session.start'||start.agentId||start.data?.sessionId!==session)
      throw Error('Journal does not start with the exact native session');
    if(events.some(event=>typeof event?.type!=='string'))throw Error('Journal contains an invalid native event');
    return events.some(event=>{
      const idle=event.type==='assistant.idle'&&!event.agentId&&Object.keys(event.data??{}).length===0;
      return !idle&&(event.type==='user.message'||/^(assistant|tool|subagent)\./.test(event.type));
    });
  }catch(error){throw ApplicationFailure.nonRetryable(`Native Copilot resume journal is unreadable: ${error.message}`,'NativeResumeCheckpoint');}
}

function nativeResumeProvider(invocation){
  const provider=effectiveProvider(invocation);
  return ['copilot','codex','claude'].includes(provider)?provider:undefined;
}

function requireStoppedNativeBinding(adapter,invocation,provider){
  if(adapter.inspectInvocationProcesses(invocation)!=='NO_LIVE_PROCESSES')throw Error('Native resume checkpoint has no verified stopped owner');
  try{
    const binding=readNativeRoleCheckpoint(invocation,invocation.cwd,provider);
    if(!binding)throw Error(`Required native ${{codex:'Codex',copilot:'Copilot',claude:'Claude'}[provider]} resume checkpoint is unavailable`);
    const priorSession=invocation.nativeResume?.session??(provider==='copilot'?invocation.id:undefined);
    if(priorSession&&binding.session!==priorSession)throw Error('Native resume checkpoint session does not match the stopped invocation');
    if(provider==='codex'){
      const prior=invocation.nativeResume;
      if(prior?.required&&realpathSync.native(binding.path)!==realpathSync.native(prior.path))
        throw Error('Native Codex rollout path changed during continuation');
      if(prior?.required&&!prior.codexRollout)throw Error('Required native Codex predecessor has no bound rollout');
      const codexRollout=readCodexResumeRollout(binding.path,binding.session,invocation.cwd,prior?.required?prior.codexRollout:undefined);
      const receiptPath=join(invocation.directory,'native-context-source.json');
      if(existsSync(receiptPath)){
        const receipt=JSON.parse(readFileSync(receiptPath,'utf8'));
        if(receipt.session!==binding.session||receipt.path!==binding.path||receipt.identity!==codexRollout.identity||
          !Number.isSafeInteger(receipt.start)||receipt.start<0||receipt.start>codexRollout.bytes)
          throw Error('Native Codex rollout does not match the recorded context source');
      }
      return {...binding,required:true,codexRollout};
    }
    return {...binding,required:true};
  }catch(error){throw ApplicationFailure.nonRetryable(error.message,'NativeResumeCheckpoint');}
}

async function noLaunchAtOverlongLocation(adapter,invocation){
  return exceedsWindowsComponentLimit(invocation.directory)&&nothingLaunched(adapter,invocation);
}

async function nothingLaunched(adapter,invocation){
  // A cancelled, paused Activity can omit its prior attempts from history. Check the actual native identity.
  return !existsSync(join(invocation.directory,'invocation.json')) && !hasNativeLaunchEvidence(invocation.directory) &&
    !verifierDispatchRecorded(invocation) && !await adapter.find(invocation) && inspectWorkerJob(invocation.id)<=0;
}

export async function prepareResume(invocation,workflowId,bindNativeSession=false){
  let context;
  try{context=Context.current();}catch{/* Also used to read retained evidence outside a Worker. */}
  const beat=()=>context.heartbeat({resuming:invocation.id,directory:invocation.directory});
  context?.cancellationSignal.throwIfAborted();
  if(context)beat();
  const heartbeat=context&&globalThis.setInterval(beat,1000);
  try{
    const retained=await readResume(invocation,workflowId,bindNativeSession,context?.cancellationSignal);
    context?.cancellationSignal.throwIfAborted();
    return retained;
  }finally{if(heartbeat)globalThis.clearInterval(heartbeat);}
}

async function readResume(invocation,workflowId,bindNativeSession,signal){
  let paused=false,cancelled=false,checkpoint;
  if(workflowId){
    try{
      const workflow=Context.current().client.workflow.getHandle(workflowId),description=await workflow.describe();
      try{const state=await workflow.query('controlState');paused=state.pausedByUser??(state.phase==='Paused'||state.phase==='Pausing');}
      catch(error){if(error.name!=='QueryNotRegisteredError')throw error;}
      try{checkpoint=await workflow.query('resumeCheckpoint');invocation=checkpoint.invocation;}
      catch(error){if(error.name!=='QueryNotRegisteredError')throw error;}
      if(description.status.name==='COMPLETED'){
        const result=await workflow.result(),pending=[result];let satisfied=true;
        while(pending.length){const item=pending.pop();
          if(item.state!=='completed'||item.exitCode!==0||item.failure||item.failureCode)satisfied=false;
          pending.push(...(item.contributions??[]));
        }
        if(satisfied){
          const latest=JSON.parse(readFileSync(join(result.directory,'invocation.json'),'utf8'));
          let completed={...invocation,id:latest.id,directory:result.directory};
          // The turn that got the missing invariants has its own short input and session, on this machine (#1209). The outcome carries
          // the assignment, which is compared in its place.
          if(result.appliedInvariants&&latest.id!==invocation.id&&result.execution){
            const {nativeResume:_session,stdin:_input,stdinArtifact:_file,remoteWriter:_host,...identity}=completed;
            assertRetainedContributionInvocation({...identity,stdin:invocation.stdin,stdinArtifact:invocation.stdinArtifact},result.execution);
            completed={...identity,...Object.fromEntries(['nativeResume','stdin','stdinArtifact'].flatMap(key=>latest[key]===undefined?[]:[[key,latest[key]]]))};
          }
          const actual=await readResume(completed,undefined,false,signal);
          if(!actual.observation)throw Error('Completed child Workflow no longer has successful native evidence');
          return {observation:result,completedWorkflow:true,checkpoint,model:actual.model};
        }
      }
      if(description.status.name==='CANCELLED'){
        const history=await workflow.fetchHistory();
        cancelled=history.events.some(event=>{
          const request=event.workflowExecutionCancelRequestedEventAttributes;
          return request&&!request.externalWorkflowExecution?.workflowId;
        });
      }
    }
    catch(error){if(error.name!=='WorkflowNotFoundError')throw error;}
  }
  const scheduled=invocation;
  invocation=temporalVerifierArtifactLocation(scheduled);
  const adapter=new HerdrAdapter(),manifest=join(invocation.directory,'invocation.json');
  if(invocation!==scheduled&&verifierStartupCancelled(invocation)){
    if(existsSync(manifest))assertRetainedContributionInvocation(invocation,JSON.parse(readFileSync(manifest,'utf8')));
    else if(hasNativeLaunchEvidence(invocation.directory))
      throw Error('Resume found native execution evidence without its retained manifest');
    return {paused,cancelled,checkpoint};
  }
  const requiredNativeBinding=(grown=false)=>{
    const provider=nativeResumeProvider(invocation);
    if(!bindNativeSession||cancelled||!provider||!invocation.nativeResume?.required)return undefined;
    const binding=invocation.nativeResume;
    const path=join(binding.directory,'invocation.json');
    if(!existsSync(path))throw ApplicationFailure.nonRetryable('Required native predecessor manifest is unavailable','NativeResumeCheckpoint');
    const previous=JSON.parse(readFileSync(path,'utf8'));
    const refuse=()=>{throw ApplicationFailure.nonRetryable('Native predecessor no longer matches the retained resume binding','NativeResumeCheckpoint');};
    if(previous.id!==binding.invocation||previous.directory!==binding.directory||previous.cwd!==invocation.cwd||nativeResumeProvider(previous)!==provider)refuse();
    const current=requireStoppedNativeBinding(adapter,previous,provider);
    if(isDeepStrictEqual(current,binding))return binding;
    // Codex adds to its rollout before it reports the session. The bound history must still be in it.
    if(!grown||provider!=='codex'||!isDeepStrictEqual({...current,codexRollout:undefined},{...binding,codexRollout:undefined}))refuse();
    try{readCodexResumeRollout(binding.path,binding.session,invocation.cwd,binding.codexRollout);}catch{refuse();}
    return current;
  };
  const cancelledBeforeStartup=!exceedsWindowsComponentLimit(invocation.directory)&&invocationStartupDecision(invocation)==='cancel';
  if(cancelledBeforeStartup&&existsSync(manifest))
    assertRetainedContributionInvocation(invocation,JSON.parse(readFileSync(manifest,'utf8')));
  const handle=cancelledBeforeStartup?undefined:await adapter.find(invocation);
  if(invocation!==scheduled&&verifierDispatchCancelled(invocation)){
    if(handle||hasNativeLaunchEvidence(invocation.directory))
      throw Error('Resume found native execution evidence after cancellation before dispatch');
    if(existsSync(manifest))assertRetainedContributionInvocation(invocation,JSON.parse(readFileSync(manifest,'utf8')));
    return {paused,cancelled,checkpoint};
  }
  if(cancelledBeforeStartup||!existsSync(manifest)){
    if(!cancelledBeforeStartup&&(handle||hasNativeLaunchEvidence(invocation.directory)))
      throw Error('Resume found native execution evidence without its retained manifest');
    const binding=requiredNativeBinding();
    if(binding)return {paused,cancelled,checkpoint,nativeResume:binding};
    return {paused,cancelled,checkpoint};
  }
  const actual=JSON.parse(readFileSync(manifest,'utf8'));
  // Collection appends evidence to stdin; every execution identity field must
  // still match the retained assignment supplied by the Workflow.
  assertRetainedContributionInvocation(invocation,actual);
  const retained=handle??{id:invocation.id,directory:invocation.directory,address:`retained:${invocation.id}`};
  const observed=await adapter.observe(retained);
  if(!cancelled&&observed.state==='completed'&&observed.exitCode===0&&!observed.failure&&!observed.failureCode){
    const model=actual.nativeCopilot?observedCopilotModel(actual):undefined;
    return {paused,checkpoint,...(model?{model}:{}),
      observation:{...observed,directory:invocation.directory,execution:actual,...(model?{model}:{})}};
  }
  if(!existsSync(join(invocation.directory,'started.json'))){
    // A manifest with no launch record, no process and no other launch evidence (a power-off between the two) launched nothing: there is
    // nothing to restore or stop. While a process or a record exists the launch is still resolving, and the Activity retries.
    if(!handle&&!hasNativeLaunchEvidence(invocation.directory)&&inspectWorkerJob(invocation.id)<=0&&
       !exceedsWindowsComponentLimit(invocation.directory)&&adapter.fenceUnstartedInvocation(invocation)){
      const binding=requiredNativeBinding();
      return {paused,cancelled,checkpoint,...(binding?{nativeResume:binding}:{})};
    }
    throw Error('Resume launch remains unacknowledged');
  }
  signal?.throwIfAborted();
  await adapter.stop(retained);
  if((await adapter.observe(retained)).state==='running')throw Error('Resume cannot replace a live writer');
  let nativeResume;
  const provider=nativeResumeProvider(actual);
  // Claude reports its session before the transcript exists; without one there is nothing to continue, and the role starts afresh.
  const checkpointFiles=provider==='codex'?['native-checkpoint.json','native-context-source.json','native-ui-ready.json']:
    provider==='claude'?['native-checkpoint.json']:['native-checkpoint.json','native-session.json'];
  // A continuation that ended before it reported its session continues where its predecessor stopped, which is read again (#1120).
  if(bindNativeSession&&!cancelled&&provider&&actual.nativeResume?.required&&!existsSync(join(actual.directory,'native-checkpoint.json')))
    nativeResume=requiredNativeBinding(true);
  else if(bindNativeSession&&!cancelled&&provider&&
     (actual.nativeResume?.required||checkpointFiles.some(file=>existsSync(join(actual.directory,file)))||
      provider==='copilot'&&stoppedCopilotJournalShowsWork(actual.nativeResume?.session??actual.id)))
    nativeResume=requireStoppedNativeBinding(adapter,actual,provider);
  return {paused,cancelled,checkpoint,...(actual.nativeCopilot?{model:observedCopilotModel(actual)}:{}),
    ...(nativeResume?{nativeResume}:{})};
}

/**
 * A completed final reviewer's native session (Claude, Codex or Copilot), so its correction turn continues the same reviewer
 * (#61). Undefined when the session cannot be proven stopped and bound: the correction then carries the review input afresh.
 */
export async function bindReviewerSession(completed){
  const invocation=temporalVerifierArtifactLocation(completed),provider=nativeResumeProvider(invocation);
  if(!provider||!existsSync(join(invocation.directory,'native-checkpoint.json')))return;
  try{return requireStoppedNativeBinding(new HerdrAdapter(),invocation,provider);}catch{return;}
}

export async function stopInvocation(scheduled,holdRecoveredVerifier=false){
  const context=Context.current(),adapter=new HerdrAdapter();
  const invocation=temporalVerifierArtifactLocation(scheduled);
  const recovered=invocation!==scheduled;
  const state=process.env.HERDR_TEMPORAL_FACTORY_STATE;
  const finish=status=>{
    // A stopped worker may be killed before it records its own finish.
    if(state)try{clearInvocationCost(state,invocation);finishInvocationCost(state,invocation);}
    catch(error){workerLogger(state)('cost-hold-cleanup',{invocation:invocation.id,reason:String(error)});}
    return status;
  };
  const stopped=async()=>{
    await hideCheckLogs(state,invocation);
    if(state)workerLogger(state)('invocation-recovery',{pid:process.pid,invocation:invocation.id,action:'stopped',
      reason:holdRecoveredVerifier?'paused':'stop requested'});
    return finish('stopped');
  };
  if(await usesRemoteWriter(invocation,state,context.info.workflowExecution?.workflowId,true)){
    const heartbeat=globalThis.setInterval(()=>context.heartbeat({stopping:invocation.id}),1000);
    try{return finish(await stopRemoteWriter(state,invocation));}
    finally{globalThis.clearInterval(heartbeat);}
  }
  if(holdRecoveredVerifier){
    if(!recovered)throw Error('The pause fence requires the original overlong Verifier invocation');
    recoveredVerifierPause(invocation,true);
  }
  const manifest=join(invocation.directory,'invocation.json');
  if(context.info.activityType==='stopInvocation' && await noLaunchAtOverlongLocation(adapter,invocation))return finish('unstarted');
  if(recovered){
    if(existsSync(manifest)?!sameLaunch(readFileSync(manifest,'utf8'),invocation):hasNativeLaunchEvidence(invocation.directory))
      throw Error('Invocation launch needs reconciliation before cancellation can be acknowledged');
    // The wrapper can publish process records before competing for startup.
    // Only the startup decision determines whether role work still needs stopping.
    if(claimVerifierTransport(invocation,'startup','cancel'))return finish('unstarted');
  }
  // Admission and cancellation share one exclusive dispatch decision, even
  // if the launch activity lost its heartbeat before it could report a result.
  const fenced=invocation.verifierTransportPredecessor?.fenceDispatch;
  if(!recovered&&fenced&&claimVerifierTransport(invocation,'dispatch','cancel'))return finish('unstarted');
  // A late Core request cannot run the role after losing the startup claim.
  // A wrapper that won it already published its exact containment receipt.
  if(!recovered&&fenced&&claimVerifierTransport(invocation,'startup','cancel'))return finish('unstarted');
  const heartbeat=globalThis.setInterval(()=>context.heartbeat({stopping:invocation.id}),1000);
  try{
    const retainedManifest=existsSync(manifest);
    if(retainedManifest?!sameLaunch(readFileSync(manifest,'utf8'),invocation):hasNativeLaunchEvidence(invocation.directory))
      throw Error('Invocation launch needs reconciliation before cancellation can be acknowledged');
    if(!fenced&&!recovered&&context.info.activityType==='stopInvocation'&&!exceedsWindowsComponentLimit(invocation.directory)&&
      await launchIsOver(adapter,invocation))return finish('unstarted');
    if(!retainedManifest)
      throw Error('Invocation launch needs reconciliation before cancellation can be acknowledged');
    const exact={id:invocation.id,directory:invocation.directory,address:`retained:${invocation.id}`};
    if(fenced||recovered||invocationStartupDecision(invocation)==='launch'){
      // The Windows Job Object owns the wrapper and descendants even if Core
      // cannot look up or retire the terminal after stopping the owned tree.
      try{await adapter.stop(exact);}
      catch(error){
        if(adapter.inspectInvocationProcesses(invocation)!=='NO_LIVE_PROCESSES')throw error;
        return await stopped();
      }
      if(adapter.inspectInvocationProcesses(invocation)!=='NO_LIVE_PROCESSES')
        throw Error('Native invocation still runs after cancellation');
      return await stopped();
    }
    const handle=await adapter.find(invocation);
    if(!handle&&!existsSync(join(invocation.directory,'started.json')))
      throw Error('An unacknowledged native launch remains unresolved');
    const retained=handle??exact;
    await adapter.stop(retained);
    if((await adapter.observe(retained)).state==='running')throw Error('Native invocation still runs after cancellation');
    return await stopped();
  }finally{globalThis.clearInterval(heartbeat);}
}

export {acquireDispatchSlot,releaseDispatchSlot,bindSplitRemainder,prepareOrchestratorTriage,prepareRulingReview,readOrchestratorTriage,readRulingReview,readTicketDecisions,recordTicketDecision,recordTriageDryRun,revokeTicketDecision} from './triage-activities.mjs';
import {readFindingsLedger,updateFindingsLedger} from './ledger-store.mjs';

export function retainIntakeIssue(issue, invocation, directory, outcome) {
  return retainIssue(issue, invocation, directory, outcome, { retainDigest: true });
}

function plannerInvocation(directory) {
  try { return JSON.parse(readFileSync(join(directory, 'invocation.json'), 'utf8')); } catch { return undefined; }
}

export async function retainIntakeReply(directory) {
  let result;
  try {
    result = roleResult(directory);
  } catch (error) {
    return { finding: String(error.message ?? error), ...(error instanceof RoleFormatError ? { correction: true } : {}) };
  }
  let reply;
  const planner = plannerInvocation(directory);
  try {
    if (result.action != null || result.actions?.length) throw Error('A planning turn cannot change assignment controls');
    reply = validateIntakeReply(result, false, { version: 3, security: planningRequiresSecurity(planner?.instructions) });
    const uncommitted = planner?.planningSource && await uncommittedInPlan(reply, { ...planner, stdin: readInvocationInput(planner) });
    if (uncommitted) throw Error(uncommitted);
    const fixed = planner?.fixedPolicy && plannedPolicyChange([reply.brief, ...reply.plan ?? []].flatMap(item => item?.documents ?? []), planner.fixedPolicy);
    if (fixed) throw Error(fixed);
  } catch (error) {
    return { finding: String(error.message ?? error), correction: true };
  }
  const path = join(directory, 'intake-reply.json');
  const bytes = JSON.stringify(reply);
  if (!publishInvocationArtifact(path, bytes) && readFileSync(path, 'utf8') !== bytes) return { finding: 'The retained intake reply changed' };
  return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export async function recordTicketCheckSuggestions({state,intake,key},suggestions){
  const store=new FactoryStore(state);
  try{store.recordTicketCheckSuggestions(intake,key,suggestions);}
  finally{store.close();}
}

/** Appends one Verifier rejection, idempotent per run and round, and returns the bounded view. */
export async function recordFindingsRejection(location,rejection){
  return updateFindingsLedger(location,ledger=>recordRejection(ledger,rejection,location.decisionRun));
}

/** Records amendments as settled entries, idempotent per run and brief revision; `settles`, `by` and `decision` name the class, who ruled and the decision record. */
export async function recordFindingsRulings(location,{instructions,briefRevision,run,settles,by,decision}){
  return updateFindingsLedger(location,ledger=>{const next=recordRulings(ledger,instructions,briefRevision,run,{settles,by,decision});
    return {ledger:next,view:rulingsView(ledgerForRun(next,location.decisionRun))};});
}
