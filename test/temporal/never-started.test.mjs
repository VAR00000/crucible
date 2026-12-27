import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {fileURLToPath} from 'node:url';
import {GitDelivery} from '../../src/project/git.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {testModel} from '../../src/install/test-model.ts';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {executeFixtureCommand,factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();
const launchFailure='Herdr Core did not answer';
const head="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
const writes=name=>`fs.writeFileSync('${name}.txt','${name}');git('add','.');git('commit','--allow-empty','-m','${name}');console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`;
const approves="console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['reviewed']}));";

/**
 * A ticket whose launches never start while `fails(name, launch)` says so: the name is the role, `merge` for a merge that Crucible makes
 * itself, and `launch` counts its launches. Core can be away for minutes, or the folder of a launch can't be written (#1164, #1170).
 * With `disconnects`, the first Verifier is a Codex one that loses its connection. Each question of the ticket is answered with a Re-check
 * or its first suggestion; `after` holds what ran from then on.
 */
async function run(t,{fails,helper=false,inner=false,moved=false,disconnects=false,result:lost={launchFailure}}){
  const root=mkdtempSync(join(tmpdir(),'hf-never-started-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'base.txt'),'base');await command('add','.');await command('commit','-m','base');
  const project={id:'never-started',repo,target:'main',checks:[{name:'unit',kind:'test',executable:process.execPath,args:['-e','process.exit(0)']}],maxRepairRounds:1};
  const base=await git.target(project),queue=randomUUID();
  const workspace=async name=>(await git.create(project,randomUUID(),join(root,name))).path;
  const role=(name,cwd,body)=>({id:randomUUID(),directory:join(root,name),cwd,executable:process.execPath,args:['-e',head+body],stdin:'Do the work.',timeoutMs:90000,
    agent:{role:name.endsWith('verifier')?'verifier':'developer',name}});
  const ticket=await workspace('ticket'),part=helper&&await workspace('part'),within=inner&&await workspace('inner');
  const review=(name,cwd)=>({invocation:role(name,cwd,approves),base,project,repair:true,livePatches:livePatchIds});
  const args=[role('developer',ticket,writes('ticket')),
    part?[{key:'part',dependencies:[],invocation:role('part-developer',part,writes('part')),
      ...(within?{children:[{key:'inner',dependencies:[],invocation:role('inner-developer',within,writes('inner')),
        review:{...review('inner-verifier',within),sourceContribution:true}}]}:{}),review:{...review('part-verifier',part),sourceContribution:true}}]:[],
    {...review('verifier',ticket),...(moved?{concurrentDelivery:true}:{}),
      // With a team and a ledger, a question that isn't the owner's alone goes to a turn of the Orchestrator first.
      ...(helper?{team:{id:'lead',outcome:'Build it',acceptance:['It is built'],directory:join(root,'team'),project},ticket:{intake:'fixture',key:'lead'},
        temporalRoute:{state:join(root,'factory.sqlite'),admission:'temporal',attempt:'fixture'}}:{})}];
  if(disconnects)args[2].invocation.backend={cli:'codex',model:testModel.modelId,reasoning:'low'};
  const launches=[],specs=[],triages=[];
  const server=await startTemporal();
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue:queue,...await factoryWorkflows(),activities:{...activities,
    executeInvocation:async spec=>{
      const name=spec.checkName?'check':spec.agent?.name??'merge';
      launches.push(name);specs.push(spec);
      if(fails(name,launches.filter(item=>item===name).length))return {state:'interrupted',directory:spec.directory,...lost};
      const observed=await executeFixtureCommand(spec);
      if(disconnects&&specs.length===specs.findIndex(item=>item.agent?.name==='verifier')+1)
        return {state:'completed',directory:spec.directory,exitCode:-1,failure:'Error: Codex connection closed'};
      if(moved&&name==='developer'){writeFileSync(join(repo,'moved.txt'),'moved');await command('add','.');await command('commit','-m','another ticket');}
      return observed;
    },
    assessVerifierTransport:async(spec,cause)=>({failure:{cause,invocation:spec.id,directory:spec.directory}}),
    prepareOrchestratorTriage:async request=>{triages.push(request.reason);return {finding:'No turn in this test'};},
    prepareResume:async()=>({}),stopInvocation:async()=>'stopped'}});
  const client=new Client({connection:server.connection,namespace:server.namespace});
  return worker.runUntil(async()=>{
    const handle=await client.workflow.start('invocationProof',{workflowId:queue,taskQueue:queue,args});
    const asked=[];
    let ended=false;
    const finished=handle.result().finally(()=>{ended=true;});
    finished.catch(()=>{});
    for(const deadline=Date.now()+90_000;!ended&&Date.now()<deadline;await delay(100)){
      const {needs,controlRevision}=await handle.query('workflowReports').catch(()=>({}));
      if(!needs||asked.some(item=>item.needs.id===needs.id))continue;
      asked.push({needs,after:launches.length});
      if(needs.kind==='recheck')await handle.signal('recheck');
      else await handle.executeUpdate('answerHold',{args:[{hold:needs.id,answer:needs.ask.suggestions[0].id,expectedRevision:controlRevision}]});
    }
    assert.ok(ended,'the ticket still runs: '+JSON.stringify({launches,asked}));
    const result=await finished;
    assert.deepEqual(triages,[],'a lost run is no question for the Orchestrator');
    await Worker.runReplayHistory({workflowsPath:fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url))},await handle.fetchHistory(),queue);
    return {result,launches,specs,asked:asked.map(({needs,after})=>({needs,after:launches.slice(after)}))};
  });
}

const passed=result=>assert.equal(result.verification?.pass,true,JSON.stringify(result));
const count=(launches,name)=>launches.filter(item=>item===name).length;

test('a part of a ticket whose Developer never starts asks on the ticket, and the answer runs it again',{timeout:120_000},async t=>{
  const {result,asked}=await run(t,{helper:true,fails:(name,launch)=>name==='part-developer'&&launch<=3});
  passed(result);
  assert.equal(asked.length,1);
  const [{needs,after}]=asked;
  assert.match(needs.reason,/^Contribution part: The part-developer was interrupted 3 times .*never started: Herdr Core did not answer/);
  assert.equal(needs.ask.suggestions[0].label,'Run the Developer again');
  assert.equal(count(after,'part-developer'),1);
});

for(const lost of [{launchFailure},{}])
  test(`a part of a ticket whose Verifier ${lost.launchFailure?'never starts':'is lost twice'} asks on the ticket, and Re-check runs only that review`,{timeout:120_000},async t=>{
    const {result,asked}=await run(t,{helper:true,fails:(name,launch)=>name==='part-verifier'&&launch<=2,result:lost});
    passed(result);
    assert.equal(asked.length,1);
    const [{needs,after}]=asked;
    assert.equal(needs.kind,'recheck');
    assert.match(needs.reason,/^Contribution part: The Verifier ended without a result twice/);
    assert.equal(/never started: Herdr Core/.test(needs.reason),!!lost.launchFailure);
    assert.deepEqual([count(after,'part-verifier'),count(after,'part-developer')],[1,0]);
  });

test('a part of a part whose Verifier is lost twice asks on the ticket, and the answer reaches it (#1171)',{timeout:120_000},async t=>{
  const {result,asked}=await run(t,{helper:true,inner:true,fails:(name,launch)=>name==='inner-verifier'&&launch<=2,result:{}});
  passed(result);
  assert.equal(asked.length,1);
  const [{needs,after}]=asked;
  assert.equal(needs.kind,'decision');
  assert.match(needs.reason,/^Contribution part: Contribution inner: The Verifier ended without a result twice/);
  assert.ok(count(after,'inner-verifier')>=1,'the inner part is reviewed again: '+after);
});

test('a part of a ticket whose merge with the lead can never start asks on the ticket, and Re-check merges it',{timeout:120_000},async t=>{
  // The first question brings the part back after the lead committed, so it has something to merge.
  const {result,asked}=await run(t,{helper:true,fails:(name,launch)=>name==='part-verifier'&&launch<=2||name==='merge'&&launch<=3});
  passed(result);
  assert.equal(asked.length,2);
  const [,{needs,after}]=asked;
  assert.equal(needs.kind,'recheck');
  assert.match(needs.reason,/^Contribution part: Crucible's own Git merge could not start: Herdr Core did not answer/);
  assert.deepEqual([count(after,'merge'),count(after,'part-developer')],[1,0]);
});

test('a merge with a moved target that never started runs again by itself',{timeout:120_000},async t=>{
  const {result,launches,asked}=await run(t,{moved:true,fails:(name,launch)=>name==='merge'&&launch<=2});
  passed(result);
  assert.deepEqual([asked.length,count(launches,'merge')],[0,3]);
  assert.equal(count(launches,'developer'),1,'no repair round is spent on a merge that never ran');
});

test('a merge with a moved target that can never start asks for a Re-check, which merges and goes on',{timeout:120_000},async t=>{
  const {result,launches,asked}=await run(t,{moved:true,fails:(name,launch)=>name==='merge'&&launch<=3});
  passed(result);
  assert.equal(asked.length,1);
  const [{needs,after}]=asked;
  assert.equal(needs.kind,'recheck');
  assert.match(needs.reason,/Git merge could not start: Herdr Core did not answer/);
  assert.deepEqual([after[0],count(launches,'developer')],['merge',1]);
});

test('a Developer that never started runs again with its own assignment, not as the recovery of work that does not exist',{timeout:120_000},async t=>{
  const {result,specs}=await run(t,{fails:(name,launch)=>name==='developer'&&launch===1});
  passed(result);
  assert.deepEqual(specs.filter(spec=>spec.agent?.name==='developer').map(spec=>spec.stdin),['Do the work.','Do the work.']);
});

test('a Verifier that replaces one with a lost connection and never starts asks for the review again',{timeout:120_000},async t=>{
  const {result,asked}=await run(t,{disconnects:true,fails:(name,launch)=>name==='verifier'&&launch===2});
  passed(result);
  assert.equal(asked.length,1);
  const [{needs,after}]=asked;
  assert.match(needs.reason,/replaced the one with the lost connection did not start\. The last run never started: Herdr Core did not answer/);
  assert.equal(needs.ask.suggestions[0].label,'Run the review again');
  assert.deepEqual([count(after,'verifier'),count(after,'developer')],[1,0]);
});

const broken={launchFailure:"The file crucible.json of project never-started can't be read: line 1, column 2. Repair it and commit it.",projectProblem:'crucible.json is repaired and committed'};
test('settings that only the owner can repair are asked about at once, without a word of an interrupted agent',{timeout:120_000},async t=>{
  for(const role of ['verifier','developer','merge']){
    const {result,launches,asked}=await run(t,{moved:role==='merge',result:broken,fails:(name,launch)=>name===role&&launch===1});
    passed(result);
    assert.equal(asked.length,1);
    const [{needs}]=asked;
    assert.equal(needs.reason,broken.launchFailure+(role==='developer'?' The worktree and any work in it are kept.':''));
    if(role==='verifier')assert.deepEqual([needs.ask.question,needs.ask.suggestions[0].label],['Start the review now?','Start the review'],'no review had run yet');
    if(role!=='merge')assert.match(needs.ask.suggestions[0].consequence,/^Choose this once crucible\.json is repaired and committed\. /);
    assert.equal(count(launches,role),2);
  }
});
