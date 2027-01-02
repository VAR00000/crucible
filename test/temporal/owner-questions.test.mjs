import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {answersTo} from '../../src/contracts/owner-question.ts';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {samples} from '../owner-question-samples.ts';
import {decode,encode,execution,finished,initialize,resolveActivity,started} from './workflow-activation.mjs';
const {invocationProof}=await import('../../src/temporal/invocation-workflow.ts');

const role=name=>({id:name,directory:name,cwd:'fixture',executable:'node',args:[]});
const review=(key,extra)=>({invocation:role(key+'-verifier'),base:'base',repair:true,livePatches:livePatchIds,
  team:{id:key,outcome:key,acceptance:[key],directory:key},project:{repo:'fixture',checks:[]},...extra});
const responses={reviewCandidate:{candidate:'alpha'},readContributionLead:{head:'base'},containedContributions:[],prepareOrchestratorTriage:{finding:'No turn in this test'},
  readTicketDecisions:[]};

/** A ticket of a goal that waits for its owner, because a part of it returned this question. */
async function waiting(t,ownerHold){
  const workflow=await execution(t,invocationProof,{workflowId:'goal/outcome/alpha',parent:{workflowId:'goal',runId:'parent'}});
  const asked=[];
  let commands=await workflow.activate([initialize(role('author'),[{key:'part',dependencies:[],invocation:role('part'),review:review('part',{sourceContribution:true})}],
    review('alpha',{ticket:{intake:'goal',key:'alpha'},temporalRoute:{state:'state',admission:'temporal',attempt:'fixture'}}),
    {state:'completed',directory:'author',exitCode:0},false,undefined,false,true)]);
  for(let step=0;step<40;step++){
    const {needs}=await workflow.query('workflowReports');
    const child=commands.find(command=>command.startChildWorkflowExecution)?.startChildWorkflowExecution;
    const signal=commands.find(command=>command.signalExternalWorkflowExecution)?.signalExternalWorkflowExecution;
    const activities=commands.flatMap(command=>command.scheduleActivity?[command.scheduleActivity]:[]);
    asked.push(...activities.map(item=>item.activityType));
    const notice=activities.find(item=>item.activityType==='announceBlockedTicket');
    if(needs&&notice){
      await workflow.activate([resolveActivity(notice.seq,{})]);
      return {workflow,needs,way:decode(notice.arguments[3]),comment:decode(notice.arguments[2]),asked:decode(notice.arguments[4])};
    }
    if(child){
      await workflow.activate([started(child.seq,'part-run')]);
      commands=await workflow.activate([finished(child.seq,{state:'completed',directory:'part',exitCode:0,contribution:{key:'part'},
        verification:{base:'base',pass:false,status:'unavailable',findings:[ownerHold.reason],evidence:[],directory:'part',ownerHold}})]);
    }else if(signal)commands=await workflow.activate([{resolveSignalExternalWorkflow:{seq:signal.seq}}]);
    else if(activities.length)commands=await workflow.activate(activities.map(item=>resolveActivity(item.seq,responses[item.activityType]??{})));
    else break;
  }
  assert.fail('the ticket asked nothing after '+asked.join(', '));
}

/** Sends an answer as the commands do; whether the workflow takes it. */
async function takes(workflow,name,request){
  const commands=await workflow.activate([{doUpdate:{id:name,protocolInstanceId:name,name,input:[encode(request)],runValidator:true}}]);
  const response=commands.map(command=>command.updateResponse).filter(Boolean);
  const refused=response.find(item=>item.rejected);
  if(refused)return refused.rejected.message;
  // What the ticket asks its goal and its ledger before it goes on.
  const next=commands.flatMap(({scheduleActivity:activity,signalExternalWorkflowExecution:signal})=>activity?[resolveActivity(activity.seq,responses[activity.activityType]??[])]:signal?[{resolveSignalExternalWorkflow:{seq:signal.seq}}]:[]);
  if(next.length)await workflow.activate(next);
  await workflow.activate([{signalWorkflow:{signalName:'holdResumeGranted',input:[]}}]);
  return true;
}

for(const [kind,{now,before,by}] of samples)if(by==='ticket')test(`a ticket takes the answers that its question lists, and no other: ${kind}`,async t=>{
  const {id:_id,...asked}=now,{workflow,needs,way,comment,asked:told}=await waiting(t,asked);
  assert.deepEqual(needs.cause,now.cause);
  assert.deepEqual([needs.kind,needs.goOn,needs.failsBefore,needs.class],[now.kind,now.goOn,now.failsBefore,now.class]);
  const answers=answersTo(needs),again=answers.find(item=>item.way==='recheck'||item.way==='go-on');
  assert.deepEqual(answers.map(item=>item.id??item.way),answersTo(now).map(item=>item.id??item.way));
  // The comment on the tracker says what the owner can do, and names the reason.
  // #1464: the comment gets the question itself, not only its reason.
  assert.deepEqual([told.cause,told.ask],[needs.cause,needs.ask]);
  assert.equal(way,kind==='contradiction'?'decide':again?.way??'decide');
  assert.equal(comment,needs.reason);
  const {controlRevision:expectedRevision}=await workflow.query('workflowReports'),hold=needs.id;
  assert.match(await takes(workflow,'answerHold',{hold,answer:'unknown',expectedRevision}),/./,'an answer that was not offered');
  assert.match(await takes(workflow,'recheck',{hold:'H99',rejectIfUnavailable:true}),/no longer open/);
  if(!again)assert.match(await takes(workflow,'recheck',{hold,rejectIfUnavailable:true}),/no reviewed candidate|same way/);
  // A superagent without owner authority gives an offered answer only.
  assert.match(await takes(workflow,'amendAssignment',{hold,expectedRevision,instruction:'Round up.',superagent:true}),/Choose an offered answer/);
  for(const answer of answers){
    const fresh=(await waiting(t,asked)).workflow;
    const result=answer.way==='offered'?await takes(fresh,'answerHold',{hold,answer:answer.id,expectedRevision}):
      answer.way==='ruling'?await takes(fresh,'amendAssignment',{hold,expectedRevision,instruction:'Round up.'}):await takes(fresh,'recheck',{hold,rejectIfUnavailable:true});
    assert.equal(result,true,JSON.stringify(answer));
    // A superagent without owner authority may give exactly the offered answers that the list says; the commands keep the rest from it.
    if(answer.way==='offered'){
      const offered=asked.ask.suggestions.find(item=>item.id===answer.id),other=(await waiting(t,asked)).workflow;
      const taken=await takes(other,'answerHold',{hold,answer:answer.id,expectedRevision,superagentDecision:offered.amendment||offered.label});
      if(answer.by==='answer')assert.equal(taken,true,JSON.stringify(answer));else assert.match(taken,/requires the owner/);
    }
    assert.notEqual((await fresh.query('workflowReports')).needs?.id,hold,JSON.stringify(answer)+' settles the question');
  }
  // A part that still runs on release 1.5.8 returns the question in its old form.
  const {id:_before,...old}=before,earlier=await waiting(t,old);
  assert.deepEqual(answersTo(earlier.needs),answersTo(needs));
  assert.equal(earlier.way,way);
});
