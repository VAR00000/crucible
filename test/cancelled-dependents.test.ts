// Cancelling a ticket others wait for: the command asks first, and an ended goal still offers the choice (#1246).
import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Connection,WorkflowClient} from '@temporalio/client';
import {FactoryStore} from '../src/store.ts';
import {performAction} from '../src/dashboard/dashboard-actions.ts';
import {needOf} from '../src/dashboard/dashboard-model.ts';
import {stoppedTicket} from '../src/superagent/owner-ways.ts';
import {controlRoutedAssignment} from '../src/work/temporal-assignment-status.ts';
import {dependentRerunFixture} from './dashboard-facts.ts';

test('cancelling a ticket others wait for names them and cancels nothing until the owner chooses',async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-dependents-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  execFileSync('git',['init','-q','-b','main'],{cwd:root,windowsHide:true});
  const project={id:'fixture',repo:root,target:'main',checks:[]};
  store.registerProject(project);
  store.fenceDrainedRepository(root,'fixture');
  store.selectTemporalRoute(root,'fixture');
  const intake=store.createIntake(project.id,'Build the reports',{project});
  const admission={workflowId:'goal',runId:'goal-run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0,workflowType:'goalWorkflow' as const};
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:admission});
  const ref=(tracker:'github'|'azure-devops',id:string)=>({tracker,id,url:tracker==='github'?`https://github.com/o/r/issues/${id}`:`https://dev.azure.com/o/p/_workitems/edit/${id}`});
  store.claimTicket({intake:intake.id,outcome:'count',title:'Count rows',ticket:ref('azure-devops','11')});
  store.claimTicket({intake:intake.id,outcome:'panel',title:'Show the count',ticket:ref('azure-devops','12')});
  store.claimTicket({intake:intake.id,outcome:'export',title:'Export the count',ticket:ref('github','13')});
  let waiting={keys:['panel','export'],setup:false};
  const requests:unknown[]=[];
  const handle={
    describe:async()=>({...admission,type:'goalWorkflow',memo:{assignmentFingerprint:'fixture'},status:{name:'RUNNING'}}),
    query:async(name:string,key:string)=>{assert.deepEqual([name,key],['outcomeDependents','count']);return waiting;},
    startUpdate:async(name:string,{updateId,args:[request]}:{updateId:string;args:[unknown]})=>{
      requests.push([name,updateId,request]);
      return {result:async()=>({status:'cancellation-requested',runId:'goal-run'})};
    },
  };
  const connection=Connection.lazy();
  t.after(()=>connection.close());
  const client=new WorkflowClient({connection,namespace:'default'});
  t.mock.method(client,'getHandle',(()=>handle) as unknown as typeof client.getHandle);
  const cancel=(dependents?:'build'|'cancel')=>controlRoutedAssignment(client,store,intake.id,{kind:'cancel',outcome:'count',dependents});
  await assert.rejects(cancel(),(error:Error)=>{
    assert.match(error.message,/^These tickets wait for AB#11 Count rows, so nothing was cancelled yet: AB#12 Show the count; #13 Export the count\./);
    assert.match(error.message,/--dependents build builds them without it, and crucible cancel --intake \S+ count --dependents cancel cancels them too\.$/);
    return true;
  });
  assert.deepEqual(requests,[]);
  const both={outcomes:['panel','export'],tickets:['AB#12 Show the count','#13 Export the count']};
  assert.deepEqual(await cancel('build'),{status:'cancellation-requested',runId:'goal-run',dependents:{choice:'build',...both}});
  assert.deepEqual(await cancel('cancel'),{status:'cancellation-requested',runId:'goal-run',dependents:{choice:'cancel',...both}});
  assert.deepEqual(requests,[
    ['controlOutcome','["count",null,"build"]',{key:'count',kind:'cancel',dependents:'build'}],
    ['controlOutcome','["count",null,"cancel"]',{key:'count',kind:'cancel',dependents:'cancel'}],
  ]);
  waiting={keys:['panel'],setup:true};
  await assert.rejects(cancel(),/^Error: This ticket waits for AB#11 Count rows, so nothing was cancelled yet: AB#12 Show the count\. Choose what happens to it: crucible cancel \S+ \S+ count --dependents cancel cancels it too\.$/);
  await assert.rejects(cancel('build'),/sets up the checks every other ticket needs/);
  waiting={keys:[],setup:false};
  assert.deepEqual(await cancel(),{status:'cancellation-requested',runId:'goal-run'});
});

async function endedAfterCancellation(t:Parameters<typeof dependentRerunFixture>[0],receipts:{key:string;status:'Blocked'|'Cancelled'|'Delivered';cancelled?:true;workflowId?:string;reason?:string;blockedBy?:string[]}[]){
  const fixture=await dependentRerunFixture(t),{data,ended}=fixture;
  data.reports.set('original',{at:ended,value:{runId:'original',status:'COMPLETED',startedAt:ended,closedAt:ended,receipts,progress:[]}});
  const goal=async()=>{const {needsYou,recent}=await fixture.snapshot();return [...needsYou,...recent].find(item=>item.id===fixture.original.id)!;};
  return {...fixture,goal};
}

test('an ended goal whose tickets waited only for a cancelled one needs the owner and continues without it',async t=>{
  for(const receipt of [{key:'count',status:'Cancelled' as const},{key:'count',status:'Blocked' as const,cancelled:true as const,workflowId:'goal-original/outcome/count'}]){
    const {state,store,original,plan,refs,report,goal}=await endedAfterCancellation(t,[receipt,
      {key:'panel',status:'Blocked',blockedBy:['count']},{key:'export',status:'Blocked',blockedBy:['panel']},{key:'schema',status:'Delivered'}]);
    const view=await goal(),need=needOf(view)!;
    assert.deepEqual([view.state,view.needsYou,view.step],['blocked',true,'Waits for a cancelled ticket']);
    assert.equal(need.summary,'#32 and #33 did not start: they wait for #31, which was cancelled.');
    assert.deepEqual(need.suggestions.map(item=>[item.label,item.action,!!item.primary]),[['Continue without #31','continue-dependants',true],
      ['Ask the Orchestrator','compose',false],['Dismiss','dismiss',false]]);
    assert.throws(()=>stoppedTicket(report('original')!.receipts,'panel'),/waits for count, which was cancelled\. Once the goal has ended, crucible continue-dependants \S+ builds panel without it\./);
    const launches:string[][]=[];
    const result=await performAction(state,{kind:'continue-dependants',intake:original.id,offer:view.dependentContinuation!.id},{report,launch:async args=>launches.push(args)});
    assert.deepEqual(result,{ok:true,message:'Starting 2 dependent tickets with the original briefs, without #31.'});
    const continued=store.intakes().at(-1)!;
    assert.deepEqual(continued.plan?.map(item=>[item.key,item.dependencies]),[['panel',[]],['export',['panel']]]);
    assert.deepEqual(store.tickets(continued.id).map(item=>item.ticket),refs.slice(1,3));
    assert.match(continued.notes,/The owner cancelled this work, which belongs to other tickets of the same request:\n- Count rows\n/);
    assert.equal(continued.plan![0]!.key,plan[1]!.key);
    assert.equal((await goal()).needsYou,false,'the continuation took the tickets over');
  }
});

test('a rerun of the ticket that failed leaves the choice for the ones that waited for a cancelled ticket',async t=>{
  const {original,store,goal,runAgain,plan}=await endedAfterCancellation(t,[{key:'count',status:'Cancelled'},{key:'panel',status:'Blocked',blockedBy:['count']},
    {key:'export',status:'Blocked',blockedBy:['panel']},{key:'schema',status:'Blocked',workflowId:'goal-original/outcome/schema',reason:'The check failed.'}]);
  store.updateIntake(original.id,store.intake(original.id).revision,{plan:plan.map(item=>item.key==='panel'?{...item,dependencies:['count']}:item)});
  store.saveTicket({...store.tickets(original.id).find(item=>item.outcome==='schema')!,settlement:{outcome:'Blocked',closed:false,at:new Date().toISOString()}});
  const blocked=needOf(await goal())!;
  assert.deepEqual(blocked.suggestions.map(item=>item.label),['Run again','Continue without #31','Ask the Orchestrator','Dismiss']);
  await runAgain({key:'schema'});
  assert.equal(store.intake(original.id).dashboardDismissedAt,undefined);
  const left=await goal();
  assert.deepEqual([left.needsYou,needOf(left)!.suggestions[0]!.label],[true,'Continue without #31']);
});

test('the continuation after a delivered rerun leaves out what the owner cancelled',async t=>{
  const {store,snapshot,runAgain,deliver}=await endedAfterCancellation(t,[{key:'count',status:'Cancelled'},{key:'panel',status:'Blocked',blockedBy:['count','schema']},
    {key:'export',status:'Blocked',blockedBy:['panel']},{key:'schema',status:'Blocked',workflowId:'goal-original/outcome/schema',reason:'The check failed.'}]);
  const original=store.intakes()[0]!;
  store.saveTicket({...store.tickets(original.id).find(item=>item.outcome==='schema')!,settlement:{outcome:'Blocked',closed:false,at:new Date().toISOString()}});
  const rerun=await runAgain({key:'schema'});
  await deliver(rerun);
  const offered=(await snapshot()).needsYou.find(item=>item.id===rerun.id)!;
  assert.deepEqual([offered.dependentContinuation?.count,offered.dependentContinuation?.without],[2,['#31']]);
  assert.match(needOf(offered)!.suggestions[0]!.why!,/, without #31, which was cancelled\.$/);
});
