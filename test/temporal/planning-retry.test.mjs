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
import {planningSource,planningSourceText} from '../../src/work/planning-source.ts';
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
// Refused three times, a fresh planner gets the request once more, without the refusals (portal fault 217). It is never a loop.
const scenarios=[
  {answers:[order,input,valid],errors:[/order is not a dependency/,/inputs needs/]},
  {answers:[team,obligation,null,valid],errors:[/team needs/,/only Crucible does/]},
  {answers:[team,obligation,null,team,obligation,null],errors:[/team needs/,/only Crucible does/,/no structured result/]},
];

test('planning correction and reply retention work with a fake Orchestrator and real artifacts',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-planning-artifacts-'));
  for(const [scenario,{answers,errors}] of scenarios.entries()){
    let attempt=0;
    const orchestrator=async instruction=>{
      const index=attempt++,directory=join(root,scenario+'-'+index);
      assert.equal(instruction===undefined,index%3===0);
      if(instruction){
        assert.match(instruction,errors[index%3-1]);
        const example=JSON.parse(instruction.split('\n').at(-1));
        assert.equal(example.plan[1].team[0].slice,'render');
      }
      mkdirSync(directory);
      writeFileSync(join(directory,'stdout.log'),JSON.stringify(answers[index]??{
        type:'assistant.message',data:{content:'I have no structured result.'},
      }));
      return activities.retainIntakeReply(directory);
    };
    const reply=await correctPlanningReply(await orchestrator(),orchestrator,()=>orchestrator());
    assert.equal(attempt,answers.length);
    if(errors.length===3){
      assert.match(reply.finding,/^Planning failed after 6 refusals\./);
      for(const error of errors)assert.match(reply.finding,error);
    }else{
      const settled=JSON.parse(readFileSync(reply.path,'utf8'));
      assert.equal(settled.ready,true);
      assert.deepEqual(settled.plan[1].dependencies,['images']);
    }
  }
});

test('a plan comes from the target branch: the owner\'s uncommitted work is named as in the way and never becomes acceptance',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-planning-source-')),repo=join(root,'repo'),git=new GitDelivery(),private_='The owner is still thinking about this line.';
  mkdirSync(join(repo,'src'),{recursive:true});
  await git.command(repo,'init','-b','main');
  writeFileSync(join(repo,'src','math.mjs'),'export const add=(a,b)=>a+b;\n');
  await git.command(repo,'add','.');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m','base');
  assert.equal(await planningSource({repo,target:'main'},join(root,'clean')),undefined,'a clean folder needs no word');
  writeFileSync(join(repo,'src','math.mjs'),'export const add=(a,b)=>a+b;\n// '+private_+'\n');
  writeFileSync(join(repo,'idea.txt'),'Sell the whole shop next summer.\n');
  const source=await planningSource({repo,target:'main'},join(root,'target')),text=planningSourceText(source);
  assert.deepEqual(source.files,[{path:'src/math.mjs'},{path:'idea.txt',absent:true}]);
  assert.equal(readFileSync(join(root,'target','src/math.mjs'),'utf8'),'export const add=(a,b)=>a+b;\n');
  assert.match(text,/read the committed text in .*target instead: "src\/math\.mjs"\. These do not exist in the project yet: "idea\.txt"/);
  assert.ok(!text.includes(private_));
  let turn=0;
  const reply=async(acceptance,stdin='Add subtract.',notes='src/math.mjs has uncommitted changes.')=>{
    const directory=join(root,'turn-'+turn++);
    mkdirSync(directory);
    writeFileSync(join(directory,'invocation.json'),JSON.stringify(retainInvocationInput({id:'x',directory,cwd:repo,executable:'x',args:[],stdin,planningSource:source})));
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({message:'Planned.',notes,ready:true,start:true,brief:{outcome:'Add subtract',acceptance,dependencies:[]}}));
    return activities.retainIntakeReply(directory);
  };
  for(const line of ['The uncommitted comment line in src/math.mjs is kept as it was','src/math.mjs still says: '+private_,'Sell the whole shop next summer.']){
    const refused=await reply(['subtract(5, 3) returns 2',line]);
    assert.equal(refused.correction,true,JSON.stringify(refused));
    assert.match(refused.finding,/makes the owner's uncommitted work in (?:src\/math\.mjs|idea\.txt) part of the ticket/);
    assert.ok(!refused.finding.includes(private_));
  }
  assert.ok((await reply(['subtract(5, 3) returns 2'])).path,'naming the file in notes is allowed');
  const asked=line=>JSON.stringify({intake:{messages:[{role:'user',content:line}]}});
  assert.ok((await reply(['src/math.mjs still says: '+private_],asked('Add this line:\nthe owner is still\nthinking about `this` line.'))).path,'what the owner asks for in the request is no secret');
  const kept='The uncommitted comment line in src/math.mjs is kept as it was';
  assert.ok((await reply([kept],asked(kept+'.'))).path,'also when it speaks of the uncommitted work');
  writeFileSync(join(repo,'idea.txt'),'src/reports/subtract.test.mjs\n');
  assert.ok((await reply(['src/reports/subtract.test.mjs covers subtract'])).path,'a path alone is no secret');
  // A submodule with another commit is there, but has no text to show.
  await git.command(repo,'checkout','--','.');
  await git.command(repo,'update-index','--add','--cacheinfo','160000,'+'1'.repeat(40)+',lib');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m','submodule');
  await git.command(repo,'update-index','--cacheinfo','160000,'+'2'.repeat(40)+',lib');
  mkdirSync(join(repo,'lib'));
  await git.command(join(repo,'lib'),'init','-b','main');
  await git.command(join(repo,'lib'),'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','--allow-empty','-m','base');
  const other=await planningSource({repo,target:'main'},join(root,'submodule'));
  assert.deepEqual([other.files,other.more],[[{path:'idea.txt',absent:true}],1]);
});

test('the same planning workflow corrects two refusals, plans once more after three, and then reports every refusal',{skip: herdrCoreSkip, timeout:120_000},async t=>{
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
      const intake=store.createIntake('fixture','Build the images and the page.');
      const handle=await startRoutedIntakeTurn(client,store,intake.id,intake.revision,taskQueue,invocation);
      const result=await handle.result();
      const settled=await reconcileIntakeTurn(client,store,intake.id);
      assert.equal(settled.pending,false);
      assert.deepEqual(settled.messages.filter(message=>message.role==='user'),intake.messages);
      const prompts=readFileSync(turns,'utf8').trimEnd().split(/\r?\n/).map(line=>JSON.parse(line));
      assert.equal(prompts.length,scenario.answers.length,JSON.stringify(result));
      if(prompts.length>3)assert.equal(prompts[3],'Original planning request.','a fresh planner');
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
