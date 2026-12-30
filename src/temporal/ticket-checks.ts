// Required check runs of a ticket attempt and after its review (#971).
import type {LoopController} from '../work/loop-controller.ts';
import type {Invocation} from '../agents/herdr.ts';
import type {StartAssignmentChild,CheckReuse,ObserveStage,CheckRetry,Review,CheckObservation,Verification,InvocationOutcome,TicketRun} from './invocation-types.ts';
import {derivedArtifactDirectory,observedFailedCheck,observeStage,deliverySuiteSpec,vanishedRole,vanishedCheckRuns,repairableCheckFailure,isEnvironmentalCheckFailure} from './ticket-decisions.ts';
import {checksForStage,checkQueueInvocation,inCheckCheckout,checkLocation} from '../checks/check-stages.ts';
import {uuid4,workflowInfo,CancellationScope,isCancellation,ChildWorkflowFailure,ActivityFailure,sleep,patched} from '@temporalio/workflow';
import {retiredPatch} from './retired-patches.ts';
import {assessment,peerProbe} from './invocation-activities.ts';
import type {TemporalLifecycleEvent} from '../work/temporal-workflow-reports.ts';
import {runAssignmentChild,startNested} from './invocation-workflow.ts';
import {decidedPatch} from './ticket-run-steps.ts';
import {waitAtPauseBoundary} from './invocation-control.ts';
import {certainFailure,sameFailure} from '../work/repair-progress.ts';
import {legacyBusyCheckOutput,busyCheckOutput,busyCheckEndpoint,checkEnvironment,ENVIRONMENT_UNAVAILABLE_EXIT,environmentUnavailableOutput,escapedDefectNote,escapedDefectSuggestion} from '../checks/check-resource-output.ts';
import {DEFAULT_COMMAND_TIMEOUT_MS,DEFAULT_CHECK_TIMEOUT_MS} from '../platform/timeouts.ts';
import {CHECK_FIXTURE_PREREQUISITE,checkFixtureResumeCondition} from '../contracts/temporal-evidence-signatures.ts';
import type {FailurePrint} from '../checks/failure-print.ts';
import {missingBuildStepHold} from '../checks/project-check-step.ts';

const gateFailureIsCertain=(check:Invocation,failed:CheckObservation)=>!!check.mutation||!!failed.missingCheckLauncher||
  certainFailure({name:check.checkName,executable:check.executable,args:check.args});

export async function runChecks(loop:LoopController|undefined,owner:Invocation,candidate:string,base:string,required:Invocation[],integration=false,boundary?:()=>Promise<void>,
  startStage?:StartAssignmentChild,reuse?:CheckReuse,observeStage?:ObserveStage,checkout?:string,onlyIndex?:number,skip?:ReadonlySet<number>,retry?:CheckRetry,deterministicGate=false,decided?:Pick<Review,'livePatches'>):Promise<{checks:CheckObservation[];verification?:Verification}>{
      const checks:CheckObservation[]=[];
      const selected=deterministicGate?required:checksForStage(required,integration?'integration':'candidate');
      for(const [position,requiredCheck] of selected.entries()){
        const index=required.indexOf(requiredCheck);
        if(onlyIndex!==undefined&&index!==onlyIndex||skip?.has(index))continue;
        const logical=integration?{...requiredCheck,id:requiredCheck.id+'-integration',directory:derivedArtifactDirectory(requiredCheck.directory,'-integration')}:requiredCheck;
        const sharedResourceQueue=!!(logical.sharedCheck||logical.exclusiveCheck);
        const physical=checkQueueInvocation(inCheckCheckout(logical,checkout),sharedResourceQueue);
        const nativeEvidence=!!logical.nativeCopilot;
        let check=integration&&nativeEvidence?{...physical,id:uuid4()}:physical;
        // A re-run keeps the logical receipt identity and executes beside the original run.
        const retrySuffix=retry&&(retry.index===undefined||retry.index===index)?retry.suffix:undefined;
        if(retrySuffix)check={...physical,id:logical.id+retrySuffix,directory:derivedArtifactDirectory(logical.directory,retrySuffix)};
        const before=await assessment.reviewCandidate(check,base);
        if('finding' in before||before.candidate!==candidate)return {checks,
          verification:{candidate,base:base,pass:false,status:'unavailable',findings:['Required check workspace does not match the captured candidate'],evidence:[],directory:check.directory}};
        // A check retries the exact required input; recovery must not rewrite its contract.
        if(boundary)await boundary();
        const previous=reuse?.previous?.find(receipt=>receipt.invocation===requiredCheck.id);
        if(previous&&reuse?.eligible?.[index]&&(previous.carriedFrom||await assessment.canReuseCheck(requiredCheck,previous,candidate,base,reuse.policyHash,checkout))){
          checks.push({...previous,reusedFrom:previous.invocation});
          continue;
        }
        const origin=requiredCheck.checkTier!=='full'&&reuse?.origins?.[index];
        const repaired=origin&&origin.receipt.base===base&&origin.receipt.candidate===candidate&&
          origin.spec.id!==requiredCheck.id;
        if(reuse&&origin&&(repaired||requiredCheck.crossBaseInputs&&origin.receipt.base!==base||
          origin.receipt.base!==base&&deliverySuiteSpec(requiredCheck))){
          const carried=await assessment.carryCheckReceipt(logical,origin,reuse.policyHash,checkout);
          if(carried){checks.push(carried);continue;}
        }
        const checkProgress:TemporalLifecycleEvent['check']=observeStage?{position:position+1,total:selected.length,
          name:requiredCheck.checkName,tier:requiredCheck.checkTier??'fast',phase:integration?'integration':'candidate',checkWorkspace:check.checkWorkspace,...(check.mutation?{mutation:true as const}:{}),...(check.property?{property:true as const}:{}),...(check.coverage?{coverage:true as const}:{})}:undefined;
        const execute=(spec:Invocation):Promise<InvocationOutcome>=>{
          if(checkProgress)observeStage?.('Checking',spec,candidate,base,undefined,checkProgress);
          const observation=runAssignmentChild(`${workflowInfo().workflowId}/check/${spec.id}`,
            nativeEvidence?[spec,[],undefined,undefined,false,{instructions:[],applied:0},true]:[spec],startStage);
          return deterministicGate?observation.catch((error:unknown)=>{
            if(CancellationScope.current().consideredCancelled||isCancellation(error)||!(error instanceof ChildWorkflowFailure))throw error;
            return {state:'unavailable',directory:spec.directory,exitCode:-1,failure:String(error.cause instanceof ActivityFailure?error.cause.cause??error.cause:error.cause??error)} satisfies InvocationOutcome;
          }):observation;
        };
        let contentionSuggestion:string|undefined,contentionRetries=0,contentionDeadline:number|undefined,contentionExhausted=false;
        let vanishedRuns=0;
        const run=async()=>{
          for(;;){
            const observed=await execute(check);
            // A power-off or a stop of the Runner kills the check's wrapper before it records a result. Nothing observed the check
            // finish, so it is neither a pass nor a failure: it runs again as a new invocation of the same candidate, a few times at most.
            if(vanishedRole(observed)&&!observed.exitCode&&vanishedRuns<vanishedCheckRuns&&decidedPatch(decided,'rerun-vanished-check')){
              if(CancellationScope.current().consideredCancelled)return observed;
              if(boundary)await boundary();
              const suffix='-vanished-'+uuid4();
              check={...physical,id:logical.id+suffix,directory:derivedArtifactDirectory(logical.directory,suffix)};
              vanishedRuns++;
              continue;
            }
            if(observed.launchFailure)return {...observed,state:'unavailable',failure:observed.launchFailure};
            if(!sharedResourceQueue)return observed;
            const contention=observed.checkContention;
            // Native receipts retain the legacy matcher. Use the diagnostic to rule out false peer contention.
            if(loop&&contention&&observed.output&&legacyBusyCheckOutput(observed.output)&&!busyCheckOutput(observed.output)&&!busyCheckEndpoint(observed.output))
              return observed;
            if(contention?.suggestExclusive&&!contentionSuggestion){
              contentionSuggestion=`Concurrent runs of ${logical.checkName??'this check'} were observed. Mark this check exclusive.`;
              observeStage?.('CheckContention',check,candidate,base,contentionSuggestion);
            }
            if(!contention?.peers?.length){
              if(!loop&&contentionRetries===2&&(observed.state!=='completed'||observed.exitCode!==0||observed.failure||observed.failureCode))
                contentionExhausted=true;
              return observed;
            }
            if(loop?.hasEnvironmentalRecheck(candidate)){
              contentionExhausted=true;
              return observed;
            }
            const peers=contention.peers;
            const waitForPeers=async()=>{
              observeStage?.('Waiting',check,candidate,base,'A concurrent run holds this check resource. Waiting to retry the same candidate.',checkProgress);
              let delayMs=250;
              while(await peerProbe.sharedChecksRunning(peers)){
                if(boundary)await boundary();
                await sleep(delayMs);
                delayMs=Math.min(delayMs*2,5000);
              }
            };
            contentionDeadline??=Date.now()+(check.timeoutMs||DEFAULT_COMMAND_TIMEOUT_MS);
            const remaining=contentionDeadline-Date.now();
            const cleared=contentionRetries<2&&remaining>0&&await CancellationScope.withTimeout(remaining,waitForPeers).then(()=>true,error=>{
              if(isCancellation(error)&&!CancellationScope.current().consideredCancelled)return false;
              throw error;
            });
            if(!cleared){contentionExhausted=true;return observed;}
            if(boundary)await boundary();
            const target=check.checkAdmission?.target;
            const head=target&&await assessment.readDeliveryBase(target);
            if(head&&head!==base&&head!==candidate)return {...observed,failureCode:'OBSOLETE_CHECK_INPUT',failure:'Required check target moved while its shared resource was busy'};
            const retained=await assessment.reviewCandidate(check,base);
            if('finding' in retained||retained.candidate!==candidate)
              return {...observed,failureCode:'OBSOLETE_CHECK_INPUT',failure:'Required check workspace changed while its shared resource was busy'};
            const suffix='-busy-'+uuid4();
            check={...physical,id:logical.id+suffix,directory:derivedArtifactDirectory(logical.directory,suffix)};
            loop?.environmentalFailure(candidate);
            contentionRetries++;
          }
        };
        let checked=await run();
        const fixtureGate=checked.failureCode===CHECK_FIXTURE_PREREQUISITE&&!!check.checkAdmission&&
          (deterministicGate||retiredPatch('bound-required-check-prerequisites'));
        let fixtureRetry=false;
        let fixtureRecoveryExhausted=false;
        while(checked.failureCode===CHECK_FIXTURE_PREREQUISITE&&check.checkAdmission){
          if(!fixtureGate&&(fixtureRetry||loop?.hasEnvironmentalRecheck(candidate))){
            fixtureRecoveryExhausted=true;
            break;
          }
          const failed=checked.execution??check;
          const receipt:CheckObservation={invocation:failed.id,candidate,base,state:checked.state,exitCode:checked.exitCode,
            directory:checked.directory,failure:checked.failure,failureCode:checked.failureCode};
          observeStage?.('Waiting',failed,candidate,base,`${checked.failure}. ${checkFixtureResumeCondition}`,checkProgress);
          const target=check.checkAdmission.target;
          const waitForFixture=async()=>{
            let delayMs=1000;
            for(;;){
              if(boundary)await boundary();
              if(target){
                const head=await assessment.readDeliveryBase(target);
                if(head!==base&&head!==candidate){
                  if(!fixtureGate)
                    checked={...checked,failureCode:'OBSOLETE_CHECK_INPUT',failure:'Required check target moved while waiting for its fixture'};
                  return false;
                }
              }
              if(await assessment.changedFailedCheckInputs(failed,receipt,failed))return true;
              await sleep(delayMs);
              delayMs=Math.min(delayMs*2,600_000);
            }
          };
          if(fixtureGate){
            await CancellationScope.withTimeout(check.timeoutMs||DEFAULT_CHECK_TIMEOUT_MS,waitForFixture).catch(error=>{
              if(!isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;
            });
            // The original failure goes to the Developer even if the fixture became ready.
            break;
          }
          // Replay the original recovery path for histories without the prerequisite bound.
          if(!await waitForFixture())break;
          if(boundary)await boundary();
          const suffix='-fixture-'+uuid4();
          check={...physical,id:logical.id+suffix,directory:derivedArtifactDirectory(logical.directory,suffix)};
          loop?.environmentalFailure(candidate);
          fixtureRetry=true;
          if(!checkProgress)observeStage?.('Checking',check,candidate,base);
          checked=await run();
        }
        checks.push({invocation:logical.id,name:requiredCheck.checkName,tier:requiredCheck.checkTier??'fast',candidate,base:base,state:checked.state,exitCode:checked.exitCode,directory:checked.directory,
          failure:checked.failure,failureCode:checked.failureCode,...(check.mutation?{mutation:true as const}:{}),...(check.property?{property:true as const}:{}),...(check.coverage?{coverage:true as const}:{}),...checkLocation(checked.execution??check),
          ...(checked.missingCheckLauncher?{missingCheckLauncher:true as const}:{}),
          ...(contentionSuggestion?{contentionSuggestion}:{}),
          ...(contentionRetries?{contentionRetried:true as const}:{}),
          ...(contentionExhausted?{contentionExhausted:true as const}:{}),
          ...(reuse?{policyHash:reuse.policyHash}:{}),
          ...(checked.verificationTiming?{verificationTiming:checked.verificationTiming}:{}),
          ...(physical!==logical||fixtureRetry||contentionRetries||vanishedRuns||retrySuffix||nativeEvidence&&checked.execution?{execution:checked.execution??check}:{})});
        const didFail=checked.state!=='completed'||checked.exitCode!==0||checked.failure||checked.failureCode;
        const after=await assessment.reviewCandidate(check,base),currentOwner=await assessment.reviewCandidate(owner,base);
        if((!(deterministicGate||fixtureGate)||!didFail)&&('finding' in after||after.candidate!==candidate||'finding' in currentOwner||currentOwner.candidate!==candidate)){
          if(checkProgress)observeStage?.('CheckFailed',check,candidate,base,'Candidate changed during required checks',checkProgress);
          return {checks,verification:{candidate,base:base,pass:false,status:'unavailable',
            findings:['Candidate changed during required checks'],evidence:[],directory:check.directory}};
        }
        if(didFail){
          const deadlineRepair=checked.failureCode==='INVOCATION_DEADLINE'&&!!check.checkAdmission;
          const exhausted=fixtureRecoveryExhausted?
            `Automatic check fixture recovery is exhausted. ${checkFixtureResumeCondition} Continue through an authorized retained-candidate assignment.`:undefined;
          const stage=checked.failureCode==='OBSOLETE_CHECK_INPUT'?'CheckSuperseded':'CheckFailed';
          const contentionNote=contentionExhausted?' Contention was suspected. The automatic wait or retry limit was reached.':'';
          const checkoutNote=check.checkWorkspace==='clean'&&checked.state==='completed'&&(checked.exitCode??-1)>0
            ?`\nThis check ran in a clean checkout of commit ${candidate}.`:'';
          if(checkProgress)observeStage?.(stage,checked.execution??check,candidate,base,
            (checked.failure ? `${checked.failure}${exhausted?' '+exhausted:''}` : `Observed ${checked.state}, exit code ${checked.exitCode??'unavailable'}`)+contentionNote,checkProgress);
          else if(exhausted)observeStage?.('Unavailable',checked.execution??check,candidate,base,`${checked.failure}. ${exhausted}`);
          const gate=deterministicGate||fixtureGate;
          // An environment check that fails after every local check passed is an escaped defect: record the local check that was missing.
          // Its own finding entry, so the output tail never truncates it. Replay-safe without patched(): findings are not workflow commands.
          // The owner learns of it through the ticket's suggested checks (the existing channel, recorded by the activity a verdict's
          // suggestions already use). On this path that is a new activity call, so the suggestion is decided by the Review's recorded live patches (#920), requested only here.
          const escapedDefect=():{checkSuggestions:string[]}|undefined=>{
            const environment=checkEnvironment(requiredCheck);
            if(!environment||checked.state!=='completed'||(checked.exitCode??-1)<=0)return;
            // An unreachable environment is infrastructure, not a missing local check, whether or not a loop is bound.
            if(checked.exitCode===ENVIRONMENT_UNAVAILABLE_EXIT&&!!checked.output&&environmentUnavailableOutput(checked.output))return;
            // A run stops at its first failure, so every check scheduled before this one passed on this candidate.
            const passed=selected.slice(0,position).filter(spec=>!checkEnvironment(spec)).map(spec=>spec.checkName??spec.id);
            if(!passed.length)return;
            const name=requiredCheck.checkName??check.id;
            findings.push(escapedDefectNote(name,environment,passed));
            // Not retired yet: stable 1.4.2 lacks this marker, so goals started on it replay the old path (#990).
            return decided?.livePatches?.includes('escaped-defect-suggestion')||patched('escaped-defect-suggestion')
              ?{checkSuggestions:[escapedDefectSuggestion(name,environment,passed)]}:undefined;
          };
          const findings=[`Required check ${gate?(check.checkName??check.id):check.id} did not pass${gate?` (exit code ${checked.exitCode??'unavailable'})`:''}${checked.failure?`: ${checked.failure}`:''}${contentionNote?'.'+contentionNote:''}${checked.output?`${contentionNote?'':'.'} Its output ends:\n${checked.output}`:''}${checkoutNote}`];
          const receipt=checks.at(-1)!;
          const gateEnvironment=!!loop&&checked.failureCode!==CHECK_FIXTURE_PREREQUISITE&&(
            receipt.contentionExhausted||checked.state==='unavailable'&&checked.exitCode===undefined&&!checked.failureCode||
            !checked.failureCode&&!!checked.output&&(busyCheckOutput(checked.output)||busyCheckEndpoint(checked.output)||
              checked.exitCode===ENVIRONMENT_UNAVAILABLE_EXIT&&environmentUnavailableOutput(checked.output)));
          if(gate&&checked.failureCode!=='OBSOLETE_CHECK_INPUT'&&!gateEnvironment){
            const escaped=escapedDefect();
            const exit=checked.exitCode??'unavailable';
            const buildHold=checked.buildSteps&&missingBuildStepHold(checked.buildSteps,check,selected.slice(0,position));
            return {checks,verification:{candidate,base,pass:false,status:'rejected',gateRejected:true,directory:check.directory,
              checkFailure:{name:check.checkName,tier:check.checkTier??'fast',stage:integration?'integration':'candidate',
                ...(checked.failurePrint&&decided?.livePatches?.includes('repair-earns-next')?{print:checked.failurePrint}:{})},
              ...escaped,
              findings:[...findings,
                ...(buildHold?[buildHold.reason]:[])],
              evidence:[`Observed ${checked.state}, exit code ${exit}`]}};
          }
          const repairableLauncher=checked.failureCode==='ENOENT'&&!!check.checkAdmission&&repairableCheckFailure(checked,check.checkAdmission);
          const environmental=loop&&!repairableLauncher&&isEnvironmentalCheckFailure(checks.at(-1)!,findings);
          const buildHold=!environmental&&checked.buildSteps&&missingBuildStepHold(checked.buildSteps,check,selected.slice(0,position));
          if(buildHold)return {checks,verification:{candidate,base,pass:false,status:'unavailable',directory:check.directory,
            findings:[buildHold.reason,...findings],evidence:[`Observed exit code ${checked.exitCode}`],ownerHold:{...buildHold,findings}}};
          const escaped=environmental?undefined:escapedDefect();
          const status=(!environmental&&(checked.state==='completed'&&(checked.exitCode??-1)>=0&&!checked.failure&&!checked.failureCode||
            deadlineRepair||repairableLauncher))?'rejected' as const:'unavailable' as const;
          return {checks,
          verification:{candidate,base:base,pass:false,status,
            ...escaped,
            ...(status==='rejected'||environmental?{checkFailure:{name:requiredCheck.checkName,tier:requiredCheck.checkTier??'fast',stage:integration?'integration' as const:'candidate' as const}}:{}),
            findings,evidence:[`Observed ${checked.state}, exit code ${checked.exitCode??'unavailable'}`],directory:check.directory,
            ...(exhausted?{resumeCondition:exhausted}:checked.failureCode==='INVOCATION_DEADLINE'?
              {resumeCondition:deadlineRepair?
                'Diagnose the retained deadline evidence and correct the check or its inputs before another attempt.':
                'Resolve the slow or stuck command or update its configured deadline before retrying.'}:{})}};
        }
        if(checkProgress)observeStage?.('CheckPassed',checked.execution??check,candidate,base,undefined,checkProgress);
      }
      return {checks};
}

const prepares=(check:Invocation)=>!check.mutation&&!check.coverage&&!checkEnvironment(check);
const ordinaryFailure=(check:CheckObservation|undefined)=>check?.state==='completed'&&(check.exitCode??0)>0&&!check.failure&&!check.failureCode;

/**
 * Runs one check, and the ones before it that prepare the checkout, on its own clean checkout of a commit (#1181).
 * Undefined when it does not apply: no clean checkouts, or a check of another kind. 'inconclusive' when it could not finish there.
 */
export async function runOnFreshCheckout(repo:string,owner:Invocation,commit:string,base:string,required:Invocation[],index:number,label:string,
  boundary?:()=>Promise<void>,startStage?:StartAssignmentChild,decided?:Pick<Review,'livePatches'>):Promise<{passed:true}|{passed:false;print?:FailurePrint}|'inconclusive'|undefined>{
  const spec=required[index];
  if(spec?.checkWorkspace!=='clean'||!prepares(spec))return;
  const suffix=`-${label}-${uuid4()}`;
  const specs=required.slice(0,index+1).filter(prepares).map((check):Invocation=>({...check,id:check.id+suffix,directory:derivedArtifactDirectory(check.directory,suffix),
    ...(commit===base?{checkAdmission:{candidate:base,base}}:{}),crossBaseInputs:undefined}));
  const checkout=await CancellationScope.nonCancellable(()=>assessment.prepareCheckWorkspace({repo},spec.cwd,commit));
  if(!checkout||typeof checkout==='string')return 'inconclusive';
  try{
    const {checks,verification}=await runChecks(undefined,{...owner,cwd:checkout.path},commit,base,specs,false,boundary,startStage,undefined,undefined,checkout.path,
      undefined,undefined,undefined,true,decided);
    if(!verification)return {passed:true};
    const print=verification.checkFailure?.print;
    return checks.length===specs.length&&ordinaryFailure(checks.at(-1))?{passed:false,...(print?{print}:{})}:'inconclusive';
  }finally{
    await CancellationScope.nonCancellable(()=>assessment.removeCheckWorkspace({repo},checkout.path,checkout.owner));
  }
}

/**
 * Whether the old version fails a check too, so that this change may not be the cause (#1181). The check runs there once per base.
 * Undefined when nothing can be said.
 */
export async function oldVersionResult(run:TicketRun,outcome:InvocationOutcome):Promise<{same:boolean;text:string;certain?:true;failsBefore?:string}|undefined>{
  const failed=observedFailedCheck(outcome),required=run.attemptChecks,project=run.currentReview?.project;
  const index=failed&&required?required.findIndex(spec=>failed.invocation===spec.id||failed.invocation===spec.id+'-integration'):-1;
  const spec=required?.[index];
  if(!failed||!spec||!project||!ordinaryFailure(failed)||spec.checkWorkspace!=='clean'||!prepares(spec))return;
  // A property test that this goal added has no old version to compare with.
  if(spec.property&&!project.checks.some(check=>check.name===spec.checkName))return;
  const name=spec.checkName??'the check',base=failed.base,key=JSON.stringify([base,run.attemptPolicy?.policyHash,name,spec.executable,spec.args]);
  if(run.oldVersion?.key!==key){
    observeStage(run,'Waiting',spec,failed.candidate,base,`Running ${name} on the old version, to see whether this change caused the failure.`);
    const result=await runOnFreshCheckout(project.repo,run.owner,base,base,required!,index,'old',waitAtPauseBoundary.bind(undefined,run),
      run.goalManaged?startNested.bind(undefined,run):undefined,run.currentReview);
    run.oldVersion={key,...(result&&result!=='inconclusive'?{result}:{})};
  }
  const result=run.oldVersion.result;
  if(!result)return;
  if(result.passed)return {same:false,text:`The old version passed ${name} when it ran there once, so this change is the likely cause.`};
  if(!sameFailure(result.print,outcome.verification?.checkFailure?.print))return {same:false,text:`The old version fails ${name} too, with other output.`};
  return run.currentReview?.livePatches?.includes('same-failure-before')
    ?{same:true,certain:true,failsBefore:name,text:`This change did not cause it: the version before fails ${name} in the same way.`}
    :{same:true,failsBefore:name,text:`The old version fails ${name} the same way, so this change may not be the cause.`};
}

/**
 * Checks after a passed review, at the candidate stage and at integration, where sibling tickets share ports, databases and devices.
 * An ordinary failure is run once more on the same candidate and base before anything else:
 * a pass continues with the flake recorded on the receipt; a second failure is a check failure after a passed review.
 * At the gate before the review the same rule decides whether there is anything to repair (#1181). There a pass must also hold on a
 * fresh checkout, because what the first run left behind can make the second one pass.
 */
export async function checksAfterReview(loop:LoopController|undefined,owner:Invocation,candidate:string,base:string,required:Invocation[],integration:boolean,boundary?:()=>Promise<void>,
  startStage?:StartAssignmentChild,reuse?:CheckReuse,observeStage?:ObserveStage,checkout?:string,
  firstRun?:Awaited<ReturnType<typeof runChecks>>,decided?:Pick<Review,'livePatches'>,
  gate?:{fresh?:(index:number)=>ReturnType<typeof runOnFreshCheckout>}):Promise<{checks:CheckObservation[];verification?:Verification}>{
  const suffix=integration?'-integration':'';
  const indexOf=(check:CheckObservation)=>required.findIndex(spec=>check.invocation===spec.id+suffix||check.invocation===spec.id);
  const checks:CheckObservation[]=[],done=new Set<number>();
  // Each failing check gets its own single re-run; the stage continues after every re-run that passes.
  for(;;){
    const run=firstRun??await runChecks(loop,owner,candidate,base,required,integration,boundary,startStage,reuse,observeStage,checkout,undefined,done.size?done:undefined,undefined,!!gate,decided);
    firstRun=undefined;
    const failed=run.checks.at(-1);
    const index=failed?indexOf(failed):-1;
    if(run.verification?.status!=='rejected'||!failed||failed.state!=='completed'||(failed.exitCode??0)<=0||failed.failure||failed.failureCode||
      failed.contentionExhausted||failed.contentionRetried||index<0||gate&&gateFailureIsCertain(required[index]!,failed))return {checks:[...checks,...run.checks],...(run.verification?{verification:run.verification}:{})};
    const earlier=run.checks.slice(0,-1);
    for(const check of earlier)done.add(indexOf(check));
    const again=await runChecks(loop,owner,candidate,base,required,integration,boundary,startStage,reuse&&{policyHash:reuse.policyHash},observeStage,checkout,index,undefined,{suffix:'-recheck'},!!gate,decided);
    const rerun=again.checks.at(-1);
    // At the gate a second run that could not finish proves nothing: the first failure stands.
    if(!rerun||gate&&again.verification&&!ordinaryFailure(rerun))
      return {checks:[...checks,...run.checks],...(run.verification?{verification:run.verification}:{})};
    const fresh=gate&&!again.verification?await gate.fresh?.(index):undefined;
    // A fresh run that could not finish leaves the pass unproven: the first failure stands, but it is not called repeated.
    if(fresh==='inconclusive')return {checks:[...checks,...run.checks],verification:run.verification};
    if(fresh?.passed===false)return {checks:[...checks,...run.checks],verification:{...run.verification,
      ...(run.verification.checkFailure?{checkFailure:{...run.verification.checkFailure,repeated:true as const}}:{})}};
    const receipt:CheckObservation={...rerun,...(again.verification?{}:{flakyRetryOf:failed.directory})};
    checks.push(...earlier,receipt);
    if(again.verification){
      const verification=again.verification.status==='rejected'&&again.verification.checkFailure
        ?gate?{...again.verification,checkFailure:{...again.verification.checkFailure,repeated:true as const}}
        :{...again.verification,checkFailure:{...again.verification.checkFailure,afterReview:true as const},
          findings:again.verification.findings.map(finding=>`Check failed after a passed review, and again on a re-run of the same candidate and base. ${finding}`)}
        :again.verification;
      return {checks,verification};
    }
    done.add(index);
  }
}
