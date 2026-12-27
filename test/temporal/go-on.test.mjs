import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,renameSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {GitDelivery} from '../../src/project/git.ts';
import {FactoryStore} from '../../src/store.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {executeFixtureCommand,factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();
const head="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
const waiting={kind:'external',reason:'The program shelf-lint is not installed.',resumeCondition:'shelf-lint runs.',conflicts:[],evidence:['not found']};

/** A goal of one ticket in which the Developer named `missing` reports a missing program for its first `times` runs; each hold is answered with Re-check. */
async function run(t,{missing,times=1,part=false,done=false,patches=livePatchIds,answer,develop,deliver,registered,concurrent,observe,wait=waiting}){
  const root=mkdtempSync(join(tmpdir(),'hf-go-on-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'base.txt'),'base');await command('add','.');await command('commit','-m','base');
  const project={id:'go-on',repo,target:'main',checks:[{name:'unit',kind:'test',executable:process.execPath,args:['-e','process.exit(0)']}],maxRepairRounds:1};
  const base=await git.target(project),queue=randomUUID();
  if(registered){
    process.env.HERDR_TEMPORAL_FACTORY_STATE=root;t.after(()=>{delete process.env.HERDR_TEMPORAL_FACTORY_STATE;});
    const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject(project);store.close();
  }
  const workspace=async name=>(await git.create(project,randomUUID(),join(root,name))).path;
  const role=(name,cwd,body)=>({id:randomUUID(),directory:join(root,name),cwd,executable:process.execPath,args:['-e',head+body],stdin:'Do the work.',timeoutMs:90000,
    agent:{role:name.endsWith('verifier')?'verifier':'developer',name}});
  // Each run adds a line, so the retained worktree shows how often its Developer worked in it.
  const developer=(name,cwd)=>role(name+'-developer',cwd,`fs.appendFileSync('${name}.txt','run\\n');git('add','.');git('commit','-m','${name}');console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`);
  const review=(name,cwd)=>({invocation:role(name+'-verifier',cwd,"console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['reviewed']}));"),
    base,project,repair:true,livePatches:patches,team:{id:name,outcome:'Build '+name,acceptance:[name+' is built'],directory:join(root,name+'-team'),project}});
  const contribution=async(key,dependencies=[])=>{const cwd=await workspace(key);
    return {key,dependencies,invocation:developer(key,cwd),review:{...review(key,cwd),sourceContribution:true}};};
  const ticket=await workspace('ticket');
  const args=[develop?role('ticket-developer',ticket,develop):developer('ticket',ticket),[...(done?[await contribution('done')]:[]),...(part?[await contribution('part')]:[])],{...review('ticket',ticket),...(deliver?{deliver:true}:{}),...(concurrent?{concurrentDelivery:true}:{}),
    ownerResponseTimeoutMs:60_000,ticket:{intake:'fixture',key:'first'},temporalRoute:{state:join(root,'factory.sqlite'),admission:'temporal',attempt:'fixture'}}];
  const launches=[],specs=[],notices=[],triages=[];
  const server=await startTemporal();
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const reported=new Set();
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue:queue,...await factoryWorkflows(),activities:{...activities,
    readGoalPlan:async()=>[{key:'first',effect:'change',dependencies:[]}],readGoalConcurrency:async()=>1,
    acquireGoalSlot:async()=>true,releaseGoalSlot:async()=>{},goalSlotYielded:async()=>{},prepareGoalOutcome:async()=>args,
    announceBlockedTicket:async(_location,_notice,reason,way)=>{notices.push({reason,way});},
    readAssignments:async spec=>{
      if(spec.agent.name!==missing||!reported.has(spec.id)&&reported.size>=times)return {};
      reported.add(spec.id);
      return {candidate:await git.candidate(spec.cwd),waiting:wait};
    },...(registered?{readAssignments:activities.readAssignments}:{}),
    executeInvocation:async spec=>{
      launches.push(spec.checkName?'check':spec.agent?.name??'merge');specs.push(spec);
      const observed=await executeFixtureCommand(spec);
      observe?.(launches.at(-1),repo);
      return observed;
    },
    prepareOrchestratorTriage:async request=>{triages.push(request.reason);return {finding:'No turn in this test'};},
    ...(deliver?{reconcileAmendedPublication:async(_owner,review)=>({base:review.base})}:{}),
    prepareResume:async()=>({}),stopInvocation:async()=>'stopped'}});
  const client=new Client({connection:server.connection,namespace:server.namespace});
  return worker.runUntil(async()=>{
    const goal=await client.workflow.start('goalWorkflow',{workflowId:queue,taskQueue:queue,args:[{path:'fixture',sha256:'fixture'}]});
    const handle=client.workflow.getHandle(queue+'/outcome/first'),asked=[];
    let ended=false;
    const finished=goal.result().finally(()=>{ended=true;});
    finished.catch(()=>{});
    for(const deadline=Date.now()+90_000;!ended&&Date.now()<deadline;await delay(100)){
      const {needs,status}=await handle.query('workflowReports').catch(()=>({}));
      if(!needs||asked.some(item=>item.needs.id===needs.id))continue;
      asked.push({needs,status,after:launches.length});
      // A hold that is answered at once posts no comment, so the first answer waits for it.
      for(const until=Date.now()+20_000;!notices.length&&Date.now()<until;)await delay(50);
      if(answer){await answer(handle,needs,repo);if(!registered)continue;}
      assert.equal((await handle.executeUpdate('recheck',{args:[{hold:needs.id}]})).status,'recheck-requested');
    }
    assert.ok(ended,'the ticket still runs: '+JSON.stringify({launches,asked}));
    await finished;
    const result=await handle.result().catch(error=>{if(!develop||error.name!=='WorkflowFailedError')throw error;});
    assert.deepEqual(triages,[],'something missing outside the code is no question for the Orchestrator');
    await Worker.runReplayHistory({workflowsPath:fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url))},await handle.fetchHistory(),handle.workflowId);
    return {result,launches,specs,notices,asked:asked.map(({needs,status,after})=>({needs,status,after:launches.slice(after)})),
      runs:async(name,cwd)=>(await git.command(cwd,'show',`HEAD:${name}.txt`)).trim().split('\n').length,ticket};
  });
}
const count=(launches,name)=>launches.filter(item=>item===name).length;

test('a ticket whose Developer misses a program goes on with the same acceptance once it is there (#1244)',{timeout:120_000},async t=>{
  const {result,asked,notices,specs,runs,ticket}=await run(t,{missing:'ticket-developer',times:2});
  assert.equal(result.verification?.pass,true,JSON.stringify(result));
  assert.equal(asked.length,2,'a cause that is still there is asked again');
  for(const {needs,status} of asked){
    assert.equal(needs.kind,'recheck');
    assert.equal(needs.goOn,true);
    assert.equal(needs.reason,waiting.reason);
    assert.deepEqual(needs.findings,['Not there yet. Before you say Go on, this has to be true: shelf-lint runs.']);
    assert.equal(status.step,'Waiting for your decision');
  }
  assert.ok(notices.length&&notices.every(notice=>notice.reason===waiting.reason&&notice.way==='go-on'),JSON.stringify(notices));
  assert.deepEqual(asked.at(-1).after,['ticket-developer','check','ticket-verifier']);
  const inputs=specs.filter(spec=>spec.agent?.name==='ticket-developer').map(spec=>spec.stdin);
  assert.equal(inputs[0],'Do the work.');
  assert.match(inputs[1],/^Do the work\.\n\nThis work goes on\..*Its acceptance has not changed\..*shelf-lint is not installed/s);
  assert.equal(await runs('ticket',ticket),3,'every run continues in the same worktree');
  assert.equal(result.amendment,undefined,'nothing about the ticket changed');
  assert.equal(result.repairs??0,0,'going on is no repair');
});

test('a part of a ticket that misses a program asks on the ticket; finished parts keep their result (#1244)',{timeout:120_000},async t=>{
  const {result,asked}=await run(t,{missing:'part-developer',part:true,done:true});
  assert.equal(result.verification?.pass,true,JSON.stringify(result));
  assert.equal(asked.length,1);
  const [{needs,after}]=asked;
  assert.equal(needs.kind,'recheck');
  assert.equal(needs.goOn,true);
  assert.equal(needs.reason,'Contribution part: '+waiting.reason);
  assert.deepEqual(['part-developer','part-verifier','done-developer','ticket-developer'].map(name=>count(after,name)),[1,1,0,1]);
});

test('a ticket that an older release prepared keeps its decision hold (#1244)',{timeout:120_000},async t=>{
  const {result,asked,notices}=await run(t,{missing:'ticket-developer',patches:livePatchIds.filter(id=>id!=='go-on-after-external-wait'),
    answer:async(handle,needs)=>{
      assert.equal((await handle.executeUpdate('recheck',{args:[{hold:needs.id}]})).status,'not-applicable');
      await handle.signal('amend','The program is installed now.');
    }});
  assert.equal(result.verification?.pass,true,JSON.stringify(result));
  assert.equal(asked[0].needs.kind,'decision');
  assert.equal(notices[0].way,'decide');
});

const contradiction={kind:'requirements',reason:'The list of names lacks roundTo.',resumeCondition:'One of the two changes.',
  conflicts:['src/price.mjs exports roundTo','the names check passes'],evidence:['seen']};

test('a ticket that contradicts itself goes on unchanged once the owner put right what lies outside it',{timeout:120_000},async t=>{
  const {result,asked,notices,specs}=await run(t,{missing:'ticket-developer',wait:contradiction});
  assert.equal(result.verification?.pass,true,JSON.stringify(result));
  assert.equal(asked.length,1);
  const [{needs,after}]=asked;
  assert.deepEqual([needs.kind,needs.goOn,needs.conflicts],['decision',true,contradiction.conflicts]);
  assert.equal(notices[0].way,'decide');
  assert.deepEqual(after,['ticket-developer','check','ticket-verifier']);
  assert.match(specs.filter(spec=>spec.agent?.name==='ticket-developer')[1].stdin,/^Do the work\.\n\nThis work goes on\. .*neither passage has to change, because the cause lay outside the ticket.*Its acceptance has not changed\..*lacks roundTo/s);
  assert.equal(result.amendment,undefined,'nothing about the ticket changed');
});

test('a contradiction that an older release prepared refuses a Re-check, as its history may hold',{timeout:120_000},async t=>{
  const {result,asked}=await run(t,{missing:'ticket-developer',wait:contradiction,patches:livePatchIds.filter(id=>id!=='go-on-after-contradiction'),
    answer:async(handle,needs)=>{
      assert.equal((await handle.executeUpdate('recheck',{args:[{hold:needs.id}]})).status,'not-applicable');
      await handle.signal('amend','The names check counts.');
    }});
  assert.equal(result.verification?.pass,true,JSON.stringify(result));
  assert.equal(asked[0].needs.goOn,undefined);
});

const add="fs.writeFileSync('round.txt','round');git('add','.');git('commit','-m','Add round');",report="console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));";
const cancelled=async(handle,needs)=>{
  assert.equal(needs.kind,'decision');
  assert.match(needs.reason,/^This work took its own change back\. Compared with main nothing is different, so there is nothing to deliver\. Cancel the ticket/);
  await handle.cancel();
};

test('work that takes its own change back is no delivery, also when its review passes',{timeout:120_000},async t=>{
  const {asked,result}=await run(t,{deliver:true,develop:add+"git('revert','--no-edit','HEAD');"+report,answer:cancelled});
  assert.equal(asked.length,1);
  assert.equal(result,undefined);
});

test('an amendment that drops the work ends in a question, not in a delivery',{timeout:120_000},async t=>{
  let holds=0;
  const {asked,result}=await run(t,{deliver:true,missing:'ticket-developer',
    develop:`if(/drop the change/.test(fs.readFileSync(0,'utf8')))git('reset','--hard','HEAD~1');else{${add}}`+report,
    answer:async(handle,needs)=>{
      if(++holds===1)await handle.signal('amend','Cancel this: drop the change and do not deliver it.');
      else await cancelled(handle,needs);
    }});
  assert.equal(asked.length,2,JSON.stringify(result));
});

test('a ticket whose work the target already has is delivered as unchanged',{timeout:120_000},async t=>{
  const {asked,result}=await run(t,{deliver:true,develop:report,answer:async()=>assert.fail('nothing to ask')});
  assert.deepEqual(asked,[]);
  assert.equal(result.delivery?.unchanged,true,JSON.stringify(result));
});

for(const role of ['ticket-developer','ticket-verifier'])
  test(`a project folder renamed while the ${role} worked is told at once, and Go on ends well once it is back`,{timeout:120_000},async t=>{
    let gone=0,told=0;
    const {asked,result,launches}=await run(t,{registered:true,concurrent:true,
      observe:(name,repo)=>{if(name===role&&!gone){gone=Date.now();renameSync(repo,repo+'-renamed');}},
      answer:async(_handle,needs,repo)=>{told=Date.now();assert.equal(needs.goOn,true);renameSync(repo+'-renamed',repo);
        assert.equal(needs.reason,`The folder of project go-on, ${repo}, no longer exists. Give it its old name and place back, and running work goes on. To keep the new name, run crucible setup sync in the folder once no work runs: new work then starts there.`);
        assert.deepEqual(needs.findings,[`Not there yet. Before you say Go on, this has to be true: The folder is back at ${repo}. Running work can't move to another folder.`]);}});
    assert.equal(result.verification?.pass,true,JSON.stringify(result));
    assert.equal(asked.length,1);
    assert.ok(told-gone<15_000,'told after '+(told-gone)+' ms');
    assert.equal(count(launches,'ticket-developer'),2);
  });
