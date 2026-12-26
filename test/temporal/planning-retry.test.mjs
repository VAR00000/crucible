import '../require-harness.ts';
import {caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import * as activities from '../../src/temporal/activities.mjs';
import {executeFixtureCommand,factoryWorkflows,service} from './service.mjs';
import {reconcileIntakeTurn,recordedPlanningDirectory} from '../../src/temporal/intake-turn-client.ts';
import {assignmentFingerprint,startRoutedIntakeTurn} from '../../src/temporal/assignment-client.ts';
import {retainInvocationInput} from '../../src/contracts/invocation-input.ts';
import {correctPlanningReply} from '../../src/work/planning-correction.ts';
import {FactoryStore} from '../../src/store.ts';
import {GitDelivery} from '../../src/project/git.ts';

async function fixtureService(t,root){
  try{return await service(root);}
  catch(error){
    if(!/error detecting resource: The system cannot find the file specified|spawn .*temporal\.exe ENOENT/i.test(error.message))throw error;
    t.skip('Temporal dev server unavailable: '+(/error detecting resource: [^.]+\./.exec(error.message)?.[0]??'missing CLI executable'));
  }
}

// A planning turn that returns no structured result is asked once more before the owner sees a failure.
test('planning turn without a structured result is retried once',{timeout:120_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-planning-retry-')),id=randomUUID(),turns=join(root,'turns.txt');
  // The first turn ends in prose; the reminder turn answers with the intake JSON.
  const script=`const fs=require('node:fs'),input=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(turns)},'turn\\n');
    if(!input.includes('Role produced no structured result'))console.log(JSON.stringify({type:'assistant.message',data:{content:'I will plan it next.'}}));
    else console.log(JSON.stringify({message:'Planned.',notes:'n',ready:false}));`;
  const invocation={id,directory:join(root,'planning',id),cwd:root,executable:process.execPath,args:['-e',script],stdin:'Plan this.',timeoutMs:15000},runs=[];
  const server=await fixtureService(t,root);if(!server)return;
  t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),
    activities:{...activities,executeInvocation:run=>{runs.push(run);return executeFixtureCommand(run);},
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{}}});
  const client=new Client({connection:server.connection, namespace: server.namespace});
  const {result,directory}=await worker.runUntil(async()=>{
    const handle=await client.workflow.start('intakeTurnWorkflow',{workflowId:id,taskQueue:id,args:[invocation]});
    const result=await handle.result();
    const history=await handle.fetchHistory();
    const patches=history.events.flatMap(event=>event.markerRecordedEventAttributes?.details?.['patch-data']?.payloads??[])
      .map(payload=>JSON.parse(Buffer.from(payload.data).toString()).id);
    for(const retired of ['planning-structured-retry','planning-validation-corrections'])
      assert.ok(!patches.includes(retired), `Retired patch ${retired} recorded in current history`);
    // Readback binds the reply to the retry's recorded execution.
    return {result,directory:await recordedPlanningDirectory(handle,{runId:handle.firstExecutionRunId,fingerprint:assignmentFingerprint([invocation])})};
  });
  assert.ok(directory&&result.path.startsWith(directory),JSON.stringify({directory,path:result.path}));
  assert.equal(readFileSync(turns,'utf8').trim().split(/\r?\n/).length,2,'exactly one retry');
  assert.deepEqual(runs.map(run=>run.purpose),[undefined,{run:runs[1].id,recovery:true}]);
  assert.ok(result.path&&existsSync(result.path),JSON.stringify(result));
  assert.equal(JSON.parse(readFileSync(result.path,'utf8')).message,'Planned.');
});

const valid={message:'Plan settled.',notes:'Keep scope',ready:true,start:true,
  brief:{outcome:'Publish articles',acceptance:['Articles publish with images'],dependencies:[]},
  plan:[
    {key:'images',outcome:caseOutcome('Generate images','Images have metadata'),acceptance:['Images have metadata'],covers:[0],dependencies:[]},
    {key:'publish',outcome:caseOutcome('Publish','Markdown renders'),acceptance:['Markdown renders'],covers:[0],
      dependencies:[{on:'images',reason:'Completes Article image metadata before Markdown validation and build.'}]},
  ]};
const withPublish=fields=>({...valid,plan:[valid.plan[0],{...valid.plan[1],...fields}]});
const order=withPublish({dependencies:[{on:'images',reason:'Runs after images'}]});
const input=withPublish({inputs:[{input:'Upload'}]});
const team=withPublish({team:[{slice:'build',files:[],acceptance:['Build passes']}]});
const obligation=withPublish({acceptance:['Deliver to main before starting another ticket.']});
const scenarios=[
  {answers:[order,input,valid],errors:[/order is not a dependency/,/inputs needs/]},
  {answers:[team,obligation,null],errors:[/team needs/,/only Crucible does/,/no structured result/]},
];

test('planning correction and reply retention work with a fake Orchestrator and real artifacts',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-planning-artifacts-'));
  for(const [scenario,{answers,errors}] of scenarios.entries()){
    let attempt=0;
    const orchestrator=async instruction=>{
      const index=attempt++,directory=join(root,scenario+'-'+index);
      if(index){
        assert.match(instruction,errors[index-1]);
        const example=JSON.parse(instruction.split('\n').at(-1));
        assert.equal(example.plan[1].team[0].slice,'render');
      }
      mkdirSync(directory);
      writeFileSync(join(directory,'stdout.log'),JSON.stringify(answers[index]??{
        type:'assistant.message',data:{content:'I have no structured result.'},
      }));
      return activities.retainIntakeReply(directory);
    };
    const reply=await correctPlanningReply(await orchestrator(),orchestrator);
    assert.equal(attempt,3);
    if(errors.length===3){
      for(const error of errors)assert.match(reply.finding,error);
    }else{
      const settled=JSON.parse(readFileSync(reply.path,'utf8'));
      assert.equal(settled.ready,true);
      assert.deepEqual(settled.plan[1].dependencies,['images']);
    }
  }
});

test('the same planning workflow corrects two refusals or reports every refusal at the limit',{skip: herdrCoreSkip, timeout:120_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-planning-correct-')),taskQueue=randomUUID();
  const server=await fixtureService(t,root);if(!server)return;
  t.after(()=>server.close());
  await new GitDelivery().command(root,'init','-b','main');
  const store=new FactoryStore(join(root,'factory.sqlite'));t.after(()=>store.close());
  store.registerProject({id:'fixture',repo:root,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(root,taskQueue),[]);
  assert.deepEqual(store.selectTemporalRoute(root,taskQueue),[]);
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue,...await factoryWorkflows(),activities});
  const client=new Client({connection:server.connection, namespace: server.namespace}).workflow;
  await worker.runUntil(async()=>{
    for(const scenario of scenarios){
      const id=randomUUID(),turns=join(root,id+'.jsonl');
      const script=`const fs=require('node:fs'),input=fs.readFileSync(0,'utf8'),log=${JSON.stringify(turns)};
        const index=fs.existsSync(log)?fs.readFileSync(log,'utf8').trimEnd().split('\\n').length:0;
        fs.appendFileSync(log,JSON.stringify(input)+'\\n');
        const reply=${JSON.stringify(scenario.answers)}[index];
        console.log(reply?JSON.stringify(reply):'No result.');`;
      const parent=join(root,'planning');
      mkdirSync(parent,{recursive:true});
      const invocation=retainInvocationInput({
        id,directory:join(parent,id),cwd:root,executable:process.execPath,args:['-e',script],stdin:'Original planning request.',timeoutMs:15000,
      });
      const intake=store.createIntake('fixture','Original planning request.');
      const handle=await startRoutedIntakeTurn(client,store,intake.id,intake.revision,taskQueue,invocation);
      const result=await handle.result();
      const settled=await reconcileIntakeTurn(client,store,intake.id);
      assert.equal(settled.pending,false);
      assert.deepEqual(settled.messages.filter(message=>message.role==='user'),intake.messages);
      const prompts=readFileSync(turns,'utf8').trimEnd().split(/\r?\n/).map(line=>JSON.parse(line));
      assert.equal(prompts.length,3,JSON.stringify(result));
      assert.ok(prompts.every(prompt=>prompt.startsWith('Original planning request.')));
      for(const [i,error] of scenario.errors.slice(0,2).entries()){
        assert.match(prompts[i+1],error);
        assert.match(prompts[i+1],/"on":"images"/);
        assert.match(prompts[i+1],/"accepted":/);
        assert.match(prompts[i+1],/"slice":/);
      }
      if(scenario.errors.length===3){
        assert.equal(settled.lastError,result.finding);
        for(const error of scenario.errors)assert.match(settled.lastError,error);
      }else{
        const directory=await recordedPlanningDirectory(handle,settled.temporalTurn);
        assert.equal(result.path,join(directory,'intake-reply.json'));
        assert.equal(settled.ready,true);
        assert.equal(settled.start,true);
        assert.deepEqual(settled.plan[1].dependencies,['images']);
      }
    }
  });
});
