import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultPayloadConverter as codec} from '@temporalio/common';
import proto from '@temporalio/proto';
import {VMWorkflowCreator,parseWorkflowCode} from '@temporalio/worker/lib/internal';
import {CHECK_FIXTURE_PREREQUISITE} from '../../src/contracts/temporal-evidence-signatures.ts';
import {factoryWorkflows} from './service.mjs';

// Drive the workflow isolate one activation at a time. This exposes the exact
// event during a deadline wait and the returned evidence at the repair cap.
async function scenario(t,mode){
  const creator=await VMWorkflowCreator.create(parseWorkflowCode((await factoryWorkflows()).workflowBundle.code),5000,new Set());
  t.after(()=>creator.destroy());
  const info={workflowType:'invocationProof',workflowId:'outcome',runId:'run',namespace:'default',taskQueue:'tiers',unsafe:{}};
  const workflow=await creator.createWorkflow({info,randomnessSeed:[1],now:0,showStackTraceSources:false});
  t.after(()=>workflow.dispose());
  const owner={id:'owner',directory:'owner',cwd:'repo',executable:'node',args:[]};
  const fixtureFailure=mode.startsWith('integration fixture');
  const review={base:'base',invocation:{...owner,id:'review',directory:'review'},repair:true,deliver:true,concurrentDelivery:true,
    project:{checks:[{name:'full',tier:'full'},{name:'unit'}],
      maxRepairRounds:mode.endsWith('deadline')||mode==='missing step'||fixtureFailure?2:mode==='conflict'?1:0},...(mode==='conflict'?{livePatches:['conflict-names-its-change']}:{})};
  const args=[owner,[],review,undefined,false,{instructions:[],applied:0},false,true];
  const encode=value=>codec.toPayload(value),decode=payload=>codec.fromPayload(payload);
  let seconds=1;
  const activate=async jobs=>{
    const step=await workflow.activate(proto.coresdk.workflow_activation.WorkflowActivation.fromObject({
      runId:info.runId,timestamp:{seconds},jobs}));
    assert.ok(step.successful,JSON.stringify(step.failed));
    return step.successful.commands;
  };
  let jobs=[{initializeWorkflow:{arguments:args.map(encode)}}],base='base',candidate='candidate',moved=false;
  const timers=[];
  let conflicted=false,lifecycle,repairInput,fixtureTimeout,repositoryHold;
  const integrationCandidates=[];
  const completed=value=>({completed:{result:encode(value)}});
  const activities={
    acquireDispatchSlot:()=>({admitted:true}),
    releaseDispatchSlot:()=>{},
    executeInvocation:spec=>{
      if((mode==='missing step'||mode==='conflict'||fixtureFailure)&&spec.id==='owner-repair-1'){
        repairInput=spec.stdin;
        if(mode!=='conflict')candidate='repaired';
      }
      return {state:'completed',exitCode:0,directory:spec.directory};
    },
    readDeliveryBase:()=>base,
    reviewCandidate:()=>({candidate}),
    preparePolicy:(owner,_candidate,currentBase)=>{
      const legacy=mode==='legacy deadline'&&owner.id==='owner';
      const checks=['full','fast'].map((tier,index)=>({
        ...owner,id:owner.id+'-check-'+index,directory:owner.directory+'/check-'+index,
        ...(legacy?{}:{checkTier:tier,checkName:index?'unit':'full'}),
        checkAdmission:{candidate,base:currentBase},...(fixtureFailure?{timeoutMs:2000}:{}),
      }));
      return {policyHash:'policy',reuseOnIntegration:[false,true],checks};
    },
    readVerification:spec=>({candidate,base,pass:true,status:'passed',directory:spec.directory,evidence:[],findings:[]}),
    canReuseCheck:()=>true,
    prepareSourceReconciliation:()=>({...owner,id:'reconcile'}),
    describeTargetConflict:(_cwd,target)=>`main already has "Add count" (commit ${target}).`,
    prepareReconciledReview:()=>undefined,
    changedFailedCheckInputs:()=>mode==='integration fixture restored',
    deliverCandidate:()=>{
      if(mode==='busy'&&!repositoryHold)return {status:'busy',blocker:{goal:'goal-a',ticket:'A-1',candidate:'candidate-a'}};
      if(mode==='recheck')return {status:'recheck',index:1};
      if((mode==='moved'||mode==='conflict')&&!moved){moved=true;base='new-base';return {status:'moved',base};}
      return {status:'delivered',commit:candidate,base,policyHash:'policy'};
    },
  };
  for(let step=0;step<120;step++){
    const commands=await activate(jobs);
    jobs=[];
    for(const command of commands){
      if(command.setPatchMarker)continue;
      if(command.scheduleActivity){
        const {activityType,seq,arguments:args}=command.scheduleActivity;
        assert.equal(typeof activities[activityType],'function',`Unhandled fixture activity: ${activityType}`);
        const value=activities[activityType](...args.map(decode));
        jobs.push({resolveActivity:{seq,result:completed(value)}});
      }else if(command.startChildWorkflowExecution){
        const {seq,input}=command.startChildWorkflowExecution,spec=decode(input[0]);
        let result=activities.executeInvocation(spec);
        if(mode==='missing step'&&spec.id.startsWith('review'))assert.ok(repairInput,'A failed gate cannot reach the Verifier');
        if(spec.id==='reconcile'&&mode==='conflict'&&!conflicted){conflicted=true;result={...result,exitCode:1};}
        else if(spec.id==='reconcile')candidate='integrated';
        // The repairing Developer starts: read what the lifecycle says about the attempt that ended in the conflict.
        if(mode==='conflict'&&conflicted&&!lifecycle&&spec.directory.includes('-repair-')){
          const [response]=await activate([{queryWorkflow:{queryId:'q',queryType:'workflowReports'}}]);
          lifecycle=decode(response.respondToQuery.succeeded.response).events;
        }
        if(mode==='deadline'&&spec.id==='owner-check-1'||mode==='legacy deadline'&&spec.id==='owner-check-0')
          result={...result,state:'interrupted',failureCode:'INVOCATION_DEADLINE'};
        if(mode==='missing step'&&spec.id==='owner-check-1')
          result={...result,exitCode:1,output:'Run compile first',
            buildSteps:{scripts:[{script:'compile',coveredBy:['compile'],installRuns:false}]}};
        if(fixtureFailure&&spec.id.includes('-integration')){
          integrationCandidates.push(candidate);
          if(spec.id==='owner-check-0-integration')result={...result,exitCode:-1,
            failure:'Required check fixture prerequisite: compiler missing',failureCode:CHECK_FIXTURE_PREREQUISITE};
        }
        if(mode==='recheck'&&spec.id==='owner-check-1-integration')result={...result,exitCode:1,output:'fresh test failed'};
        jobs.push({resolveChildWorkflowExecutionStart:{seq,succeeded:{runId:'child'}}},
          {resolveChildWorkflowExecution:{seq,result:completed(result)}});
      }else if(command.startTimer&&mode.endsWith('deadline')){
        const [response]=await activate([{queryWorkflow:{queryId:'q',queryType:'workflowReports'}}]);
        return decode(response.respondToQuery.succeeded.response).events.at(-1);
      }else if(command.startTimer&&fixtureFailure){
        const {seq,startToFireTimeout}=command.startTimer;
        if(Number(startToFireTimeout.seconds)===2)fixtureTimeout=seq;
        else jobs.push({fireTimer:{seq:fixtureTimeout}});
      }else if(command.cancelTimer&&fixtureFailure)continue;
      else if((command.cancelTimer||command.updateResponse)&&mode==='busy')continue;
      else if(command.startTimer&&mode==='busy'){
        if(seconds===121){
          const [response]=await activate([{queryWorkflow:{queryId:'hold',queryType:'workflowReports'}}]);
          repositoryHold=decode(response.respondToQuery.succeeded.response).needs;
          assert.ok(repositoryHold,'publication should open a hold at the two-minute mark');
          jobs.push({doUpdate:{id:'retry',protocolInstanceId:'retry',name:'recheck',input:[encode({hold:repositoryHold.id})],runValidator:true}});
        }else{
          if(!timers.length){
            const [response]=await activate([{queryWorkflow:{queryId:'phase',queryType:'activeWorkerViews'}}]);
            assert.equal(decode(response.respondToQuery.succeeded.response).phase,'waiting for repository (held by goal-a)');
          }
          const delay=Number(command.startTimer.startToFireTimeout.seconds);
          timers.push(delay);
          seconds+=delay;
          jobs.push({fireTimer:{seq:command.startTimer.seq}});
        }
      }else if(command.completeWorkflowExecution)return {...decode(command.completeWorkflowExecution.result),timers,lifecycle,repairInput,integrationCandidates,
        repositoryHold};
      else assert.fail('Unexpected command '+Object.keys(command));
    }
  }
  assert.fail('Workflow did not reach the expected boundary');
}

test('a publication recheck rejection retains its findings at the repair cap',async t=>{
  const result=await scenario(t,'recheck');
  assert.match(result.verification.findings.join(' '),/fresh test failed/s);
  assert.doesNotMatch(result.verification.findings.join(' '),/repair rounds?/,'there was no repair to count');
  assert.equal(result.delivery,undefined);
});

test('a missing required build step goes to the Developer before the Verifier',async t=>{
  const result=await scenario(t,'missing step');
  assert.match(result.repairInput,/Add npm run compile as a project check after Install/);
  assert.match(result.repairInput,/Run compile first/);
  assert.deepEqual(result.repairKinds,{verifier:0,check:1,merge:0});
  assert.equal(result.delivery.status,'delivered');
});
for(const mode of ['restored','timeout'])test('an integration prerequisite goes to the Developer after '+mode,async t=>{
  const result=await scenario(t,'integration fixture '+mode);
  assert.match(result.repairInput,/Required check fixture prerequisite: compiler missing/);
  assert.deepEqual(result.integrationCandidates,['candidate','repaired']);
  assert.deepEqual(result.repairKinds,{verifier:0,check:1,merge:0});
  assert.equal(result.delivery.status,'delivered');
});
test('busy publication raises a recheck hold after two minutes',async t=>{
  const result=await scenario(t,'busy');
  assert.deepEqual(result.timers,[1,2,4,8,16,32,57]);
  assert.equal(result.repositoryHold.kind,'recheck');
  assert.match(result.repositoryHold.reason,/goal-a.*A-1.*candidate-a/);
  assert.equal(result.delivery.status,'delivered');
  assert.equal(result.repairHistory.attempts.length,1);
});
test('the attempt reports how many check receipts were reused',async t=>{
  const result=await scenario(t,'unchanged');
  assert.equal(result.repairHistory.attempts[0].remainingChecks,1);
});
test('target reconciliation after full checks does not add a Developer repair attempt',async t=>{
  const result=await scenario(t,'moved');
  assert.equal(result.delivery.commit,'integrated');
  assert.equal(result.repairs,0);
  assert.equal(result.repairHistory.attempts.length,1);
});
test('a merge conflict with the moved target is a merge repair, never a Verifier rejection',async t=>{
  const result=await scenario(t,'conflict');
  assert.equal(result.delivery.status,'delivered');
  assert.equal(result.repairs,1);
  assert.deepEqual(result.repairKinds,{verifier:0,check:0,merge:1});
  assert.deepEqual(result.repairHistory.attempts.map(attempt=>attempt.kind),['merge',undefined]);
  const stages=result.lifecycle.map(event=>event.stage);
  assert.ok(stages.includes('Merge conflict'),stages.join(', '));
  assert.ok(!stages.includes('Rejected'),'no review ran, so nothing was rejected: '+stages.join(', '));
  assert.match(result.lifecycle.find(event=>event.stage==='Merge conflict').detail,/Reconcile the candidate with the current target/);
  assert.match(result.repairInput,/main already has .*Add count.*commit new-base/,'the Developer and a later question know the delivered change');
});
test('a candidate deadline wait uses the position and identity within the full gate',async t=>{
  const event=await scenario(t,'deadline');
  assert.equal(event.stage,'Waiting');
  assert.deepEqual(event.check,{phase:'candidate',position:2,total:2,tier:'fast',name:'unit'});
});
test('a pre-tier candidate deadline keeps its original stage position after the policy is recaptured',async t=>{
  const event=await scenario(t,'legacy deadline');
  assert.equal(event.stage,'Waiting');
  assert.deepEqual([event.check.phase,event.check.position,event.check.total],['candidate',1,2]);
});
