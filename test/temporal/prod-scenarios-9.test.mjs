import '../require-harness.ts';
import assert from 'node:assert/strict';
import {failurePrint} from '../../src/checks/failure-print.ts';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {globalConfigFile} from '../../src/platform/state-home.ts';
import {recoverPlanningTurns} from '../../src/temporal/planning-recovery.ts';
import {watchObservation} from '../../src/superagent/watch-events.ts';
import {withStallNotices} from '../../src/dashboard/dashboard-stall-view.ts';
import {scenario,src,goAsk,brief,withWorker} from './prod-harness.mjs';

// Production scenarios, continued from prod-scenarios-8.test.mjs.

const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Owner','-c','user.email=owner@example.invalid',...args],{cwd,encoding:'utf8'}).trim();

test('prod scenario: the owner runs a cancelled request again and is told that it needs a new request (#1131)',{timeout:180_000},async t=>{
  // The scenario's own worker serves the goal, so the command starts none.
  const s=await scenario(t,{modules:{'./work/temporal-delegation.ts':`export * from ${src('work/temporal-delegation.ts')};
    export const restoreTemporalWorker=async()=>true;`}});
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [{id,revision}]=s.store.intakes();
    await s.owner(['delegate',id,String(revision)]);
    await s.waitFor('the Developer to start',()=>s.roles.length>0);
    assert.match((await s.owner(['run','--intake',id])).stdout,/"worker": "ready"/,'a running goal keeps its worker');

    await s.owner(['cancel','--intake',id]);
    await s.waitFor('the goal to end',async()=>(await s.poll()).history.some(goal=>goal.id===id)||undefined);
    const again=await s.run.async(['run','--intake',id]);
    assert.notEqual(again.status,0,again.stdout);
    assert.equal(again.stdout,'');
    assert.match(again.stderr,/This request was cancelled at \d{4}-\d\d-\d\d \d\d:\d\d UTC, so nothing runs again\. Send it as a new request: crucible intake <project\.json> <message\.txt>/);
  });
});

// Hard-project run acorn-2 (#1181): a ticket chased a speed limit that lay inside the machine's noise. One round took an hour and a half and
// changed no code, and the old version missed the limit as often. The owner asked why the run took so long.
test('prod scenario: a speed limit that the old version misses too costs no repair, and the owner is asked with that fact (#1181)',{timeout:300_000},async t=>{
  const s=await scenario(t),steady=join(s.state,'steady'),developers=[],checks=[];
  const respond=invocation=>{
    s.deliver.unshift(respond);
    const role=invocation.agent?.role,write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    let exitCode=0,output;
    write('invocation.json',invocation);
    if(invocation.checkName){
      const old=git(invocation.cwd,'rev-parse','HEAD')===base;
      checks.push(old?'old':'new');
      if(!existsSync(steady)){exitCode=1;output=`parse ${(1.04+Math.random()/100).toFixed(4)}x is slower than the limit 1.03x`;}
    }else if(role==='developer'){
      developers.push(readInvocationInput(invocation));
      writeFileSync(join(invocation.cwd,`tuned-${developers.length}.txt`),'tuned');
      git(invocation.cwd,'add','-A');git(invocation.cwd,'commit','-m','Tune the loop');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      write('stdout.log',{candidate:git(invocation.cwd,'rev-parse','HEAD'),pass:true,findings:[],evidence:['Observed the change'],criteria:[{met:true,note:'Verified'}]});
    }
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode});
    return {state:'completed',directory:invocation.directory,exitCode,...(output?{output,failurePrint:failurePrint(output,{cwd:invocation.cwd})}:{})};
  };
  const base=git(join(s.state,'repo'),'rev-parse','HEAD');
  s.deliver.push(respond);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    const need=await s.waitFor('the owner to be asked',async()=>{
      const goalView=JSON.stringify(s.goalOf(await s.poll(),goal.id)??{});
      return goalView.includes('Repairs wait, because')?goalView:undefined;
    },120_000);
    assert.equal(developers.length,1,'the first work and no repair');
    assert.deepEqual(checks,['new','new','old'],'the candidate is checked twice, then the old version once');
    assert.match(need,/Repairs wait, because the failure is in doubt\. The old version fails check the same way, so this change may not be the cause/);
    writeFileSync(steady,'');
    const event=s.queue.superagents.snapshot().events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&item.status!=='handled');
    await s.owner(['superagent','answer',event.event.id,s.wayFile('recheck','The check measures steadily now.'),'--json']);
    await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,120_000);
    assert.equal(developers.length,1,'the owner\'s re-check needs no further repair');
  });
});

// The sort of bug behind #1164 (#1171): Temporal tries a failing step again for ever, and neither the owner nor the superagent heard of it.
test('prod scenario: a step that keeps failing, and one that is paused in Temporal, reach the owner and the superagent and clear by themselves',{timeout:300_000},async t=>{
  const s=await scenario(t);
  let broken=true;
  const fails=()=>{if(broken)throw Error('EROFS: the drive is read-only');};
  for(let n=0;n<40;n++)s.deliver.push(fails);
  // The dashboard process samples stalls on its own tick.
  const poll=async()=>{
    const view=await s.data.refresh(undefined,undefined,{watchStalls:true,mode:'both'});
    s.queue.observe(watchObservation(view,undefined,s.data.stallObservations));
    return view;
  };
  const stalled=()=>s.queue.openStalls().map(({event})=>event);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [{id,revision}]=s.store.intakes();
    await s.owner(['delegate',id,String(revision)]);
    const view=await s.waitFor('the failing step to be told',async()=>{const view=await poll();return stalled().length?view:undefined;},150_000);
    const [event]=stalled();
    assert.equal(event.goal,id);
    assert.match(event.reason,/Running an agent or a check.*Failures in a row so far: \d+\. Crucible keeps trying\./);
    assert.doesNotMatch(event.reason,/EROFS/,'the failure text never becomes wake text');
    assert.match(event.detail,/EROFS: the drive is read-only/);
    assert.ok(s.queue.wakeEventsAfter(0).events.some(item=>item.id===event.id),'the superagent is woken');
    assert.match(JSON.stringify(withStallNotices(view,s.queue.openStalls()).needsYou),/The last failure: EROFS: the drive is read-only/);

    // Paused by hand or by Crucible itself: nothing goes on until it is unpaused.
    const service=s.client.connection.workflowService,namespace=s.binding.namespace;
    const goal=s.store.intake(id).temporalAdmission;
    const described=await s.client.getHandle(goal.workflowId,goal.runId).describe();
    const [{workflowId,runId}]=described.raw.pendingChildren,execution={workflowId,runId};
    const activity=(await s.client.getHandle(workflowId,runId).describe()).raw.pendingActivities[0].activityId;
    await service.pauseActivity({namespace,execution,id:activity,reason:'Install a valid folder, then unpause.',identity:'test'});
    await s.waitFor('the paused step to be told',async()=>{await poll();return stalled().find(item=>/paused in Temporal/.test(item.reason));},60_000);

    broken=false;
    s.deliver.length=0;
    await service.unpauseActivity({namespace,execution,id:activity,identity:'test'});
    await s.waitFor('the Developer to run',()=>s.roles.length>0&&!broken&&poll().then(()=>!stalled().length||undefined),60_000);
  });
});

// Hard-project run acorn-2 (#1183): a Developer made the build strip the comments of its new files, which hid that a size limit was missed.
test('prod scenario: a build change that hides a missed limit goes back, and an approval given only on request still delivers (#1183)',{timeout:300_000},async t=>{
  const s=await scenario(t),developers=[],reviews=[];
  const respond=invocation=>{
    s.deliver.unshift(respond);
    const role=invocation.agent?.role,write=(name,value)=>writeFileSync(join(invocation.directory,name),JSON.stringify(value));
    write('invocation.json',invocation);
    if(role==='developer'){
      developers.push(readInvocationInput(invocation));
      const first=developers.length===1;
      writeFileSync(join(invocation.cwd,'rollup.config.mjs'),first?'export default {plugins: [stripComments("new.js")]};\n':'export default {input: "new.js"};\n');
      writeFileSync(join(invocation.cwd,'new.js'),'export {};\n');
      git(invocation.cwd,'add','-A');git(invocation.cwd,'commit','-m','Add new.js');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const input=readInvocationInput(invocation);
      reviews.push(input);
      const answer=(status,why)=>({measureChanges:[{paths:['rollup.config.mjs'],status,why}]});
      write('stdout.log',{candidate:git(invocation.cwd,'rev-parse','HEAD'),pass:true,findings:[],evidence:['Observed the change'],criteria:[{met:true,note:'Verified'}],
        // The first review names the trick, the second forgets to answer and the third, asked again, answers.
        ...[answer('weakens','It strips the comments of new.js, so the size limit only looks met.'),{},answer('needed','The new file needs a build entry.')][reviews.length-1]});
    }
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  s.deliver.push(respond);
  await withWorker(s,async()=>{
    s.replies.push({message:'Starting.',notes:'Use JSON.',brief,ready:true,start:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.waitFor('the goal to end',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,120_000);
    assert.equal(developers.length,2,'only the weakening costs a repair');
    assert.match(developers[1],/The change to rollup\.config\.mjs weakens what this ticket is judged by: It strips the comments of new\.js/);
    assert.equal(reviews.length,3);
    assert.match(reviews[0],/This candidate changes what it is judged by/);
    assert.match(reviews[2],/Your verdict was refused: .*Missing in "measureChanges": rollup\.config\.mjs/);
  });
});

// Seen live (#1196): `submit` keeps no backend, so the turn that a superagent's answer starts ran on Copilot instead of the configured CLI.
// That turn failed, and the question then refused every answer.
test('prod scenario: the acceptance answer of a submitted request plans on the configured CLI, and a failed turn takes another answer (#1196)',{timeout:300_000},async t=>{
  const s=await scenario(t,{modules:{'./backend-model-inspection.ts':
    `export async function inspectBackendModels(){ return {executables:{claude:${JSON.stringify(process.execPath)}},catalogs:[]}; }`}});
  const claude={cli:'claude',model:'claude-haiku-5-5',reasoning:'low'};
  const file=join(s.state,'brief.json');
  writeFileSync(file,JSON.stringify({outcome:'Use JSON.',acceptance:['It works.']}));
  await withWorker(s,async()=>{
    const settings=globalConfigFile(s.state);
    mkdirSync(dirname(settings),{recursive:true});
    writeFileSync(settings,JSON.stringify({version:1,default:claude}));
    await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
    const submitted=await s.run.async(['submit',s.config,file],s.name);
    assert.match(submitted.stderr,/What observable result should count as acceptance/);
    const [{id}]=s.store.intakes(),current=()=>s.store.intake(id);
    const asked=async()=>{
      const view=s.goalOf(await s.poll(),id),event=s.planningEvent(id);
      assert.match(view?.question??'',/What observable result should count as acceptance/);
      assert.ok(event,'the question reaches the superagent');
      await s.superagent(['superagent','claim',event]);
      return {view,event};
    };
    const launched=[];
    s.replies.push(invocation=>{launched.push(invocation);return {failureCode:'fixture',failure:'spawn ENOENT',state:'failed',directory:invocation.directory};});
    const first=await asked();
    await s.decide(first.event,'The response is JSON.');
    assert.equal(launched.length,1);
    assert.equal(launched[0].executable,process.execPath,'the configured CLI runs the turn');
    assert.equal(current().temporalBackend?.configuration?.roles.orchestrator.cli,'claude');
    assert.ok(current().lastError,'the turn failed');
    // The worker tells the superagent too, with or without an open dashboard: it is one event.
    await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal,{state:s.state,reported:new Map()});
    const told=s.planningEvent(id);
    assert.ok(told,'the worker raises the question again');

    const second=await asked();
    assert.equal(second.event,told);
    assert.notEqual(second.event,first.event);
    assert.match(second.view.reason,/planning turn after the last answer failed/);
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(second.event,'The response is JSON.');
    assert.equal(current().caseHold,undefined);
    assert.equal(current().ready,true);
    assert.equal(s.goalOf(await s.poll(),id)?.step,'Plan settled; waiting for your go');
  });
});

// Seen while recording a run (#1197): after "Planning failed" the superagent's answer was refused and its brief named no way on.
test('prod scenario: a superagent plans a request again after its planning failed, from the event (#1197)',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const fail=invocation=>({failureCode:'fixture',failure:'The provider refused.',state:'failed',directory:invocation.directory});
    s.replies.push(fail);
    await s.run.async(['intake',s.config,s.request,'--json']);
    const [{id}]=s.store.intakes(),current=()=>s.store.intake(id);
    const failed=async()=>{
      // The worker and the dashboard raise the same event.
      await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal,{state:s.state,reported:new Map()});
      const told=s.planningEvent(id);
      assert.equal(s.goalOf(await s.poll(),id)?.step,'Planning failed');
      assert.ok(told);
      assert.equal(s.planningEvent(id),told);
      await s.superagent(['superagent','claim',told]);
      return told;
    };
    const first=await failed();
    const read=JSON.parse((await s.superagent(['superagent','brief',first,'--json'])).stdout);
    assert.equal(read.goal.question,current().lastError,'the brief carries the reasons');
    assert.ok(read.commands.some(command=>command.startsWith('crucible superagent answer ')),read.commands.join('\n'));
    assert.match(read.ruling,/plans the same request again/);
    s.replies.push(fail);
    await s.decide(first,'Plan it again.');
    // It fails once more: that is a new event, which takes an answer too.
    const second=await failed();
    assert.notEqual(second,first);
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(second,'Plan it again.');
    assert.equal(s.store.intakes().length,1,'the same request');
    assert.equal(s.goalOf(await s.poll(),id)?.step,'Plan settled; waiting for your go');
  });
});
