import '../require-harness.ts';
import {testModel} from '../../src/test-model.ts';
import {caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {Context} from '@temporalio/activity';
import {ApplicationFailure} from '@temporalio/common';
import {DefaultLogger,Runtime} from '@temporalio/worker';
import {captureInstructions} from '../../src/engineering-skills.ts';
import {GitDelivery} from '../../src/git.ts';
import {FactoryStore} from '../../src/store.ts';
import {suppliedAssignment} from '../../src/invariant-verdict.ts';
import {readInvocationInput} from '../../src/invocation-input.ts';
import {prepareMvpHooks} from '../../src/mvp-native-hooks.ts';
import {openTickets,settleObservedTickets} from '../../src/tickets.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {captureGoalManifest} from '../../src/temporal/goal-preparation.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {connectTemporalWorker} from '../../src/temporal/worker-connection.mjs';
import {fakeTrackerTools} from '../fake-tracker.ts';
import {acquireFixtureDispatchSlot,executeFixtureCommand,factoryWorkflows,sharedTemporalService} from './service.mjs';

Runtime.install({logger:new DefaultLogger('WARN')});
const startTemporal=sharedTemporalService();

async function ticketScenario(t,scenario='normal'){
  const root=mkdtempSync(join(tmpdir(),'need-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');
  await command('config','user.name','Fixture');
  await command('config','user.email','fixture@example.test');
  writeFileSync(join(repo,'present.txt'),'present');
  await command('add','present.txt');
  await command('commit','-m','Existing delivery');
  const project={id:'need',repo,target:'main',concurrency:1,triage:{autoApply:true},
    parallelism:{maxParallelTickets:1,maxAgentsPerTicket:2,maxLocalJobs:2},
    tracker:{type:'github',repo:'acme/widgets'},checks:[
      {name:'fast',kind:'test',executable:process.execPath,args:['-e',
        "require('node:assert/strict').equal(require('node:fs').readFileSync('present.txt','utf8'),'present');"+
        (scenario==='check-failed'?"require('node:assert/strict').equal(require('node:fs').readFileSync('ready.txt','utf8'),'ready');":'')]},
      {name:'full',kind:'test',tier:'full',executable:process.execPath,args:['-e',"require('node:assert/strict').ok(require('node:fs').existsSync('present.txt'))"]},
    ]};
  const baseline=await git.target(project);
  const tracker=fakeTrackerTools(root);
  const replacement='https://github.com/acme/widgets/issues/44',replacementText='Superseded by #44. Use the replacement instead.';
  const missingEvidence='The pinned file gives no evidence about the requested output format.';
  const supersession=scenario.startsWith('superseded'),closeFails=scenario.endsWith('close-failed');
  const emptyDiscovery=scenario==='empty-discovery';
  const interruptVerification=['child-cancelled','child-failed','goal-cancelled'].includes(scenario);
  const presentRef='https://github.com/acme/widgets/issues/41';
  writeFileSync(join(root,'calls.jsonl.body'),supersession?replacementText:'Current tracker instructions. Related: #42.');
  const prior=Object.fromEntries(['GH_EXECUTABLE','FAKE_TRACKER_LOG','FAKE_TRACKER_REJECT_CLOSE'].map(name=>[name,process.env[name]]));
  process.env.GH_EXECUTABLE=tracker.env.GH_EXECUTABLE;
  process.env.FAKE_TRACKER_LOG=tracker.env.FAKE_TRACKER_LOG;
  if(closeFails)process.env.FAKE_TRACKER_REJECT_CLOSE=presentRef;
  t.after(()=>{for(const [name,value] of Object.entries(prior))if(value===undefined)delete process.env[name];else process.env[name]=value;});
  const state=join(root,'state');
  mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture-route'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture-route'),[]);
  const acceptance=[emptyDiscovery?'Keep the original content intact.':'present.txt contains present','shared.txt contains shared','second.txt contains second'];
  const chain=supersession||['normal','disproved'].includes(scenario);
  const fullPlan=[
    {key:'present',outcome:caseOutcome(emptyDiscovery?'Preserve the original content':'Deliver present.txt',acceptance[0]),acceptance:[acceptance[0]],covers:[0],dependencies:[],ticket:{ref:'#41'}},
    {key:'first',outcome:caseOutcome('Deliver shared.txt',acceptance[1]),acceptance:[acceptance[1]],covers:[1],dependencies:['present'],ticket:{ref:'#42'}},
    {key:'second',outcome:caseOutcome('Deliver the remaining files',...acceptance.slice(1)),acceptance:acceptance.slice(1),covers:[1,2],dependencies:['first'],ticket:{ref:'#43'}},
  ];
  const plan=chain?fullPlan:fullPlan.slice(0,1);
  const draft=store.createIntake(project.id,'Deliver three files');
  const intake=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,notes:'Fixture request',
    brief:{outcome:'Deliver the requested files',acceptance:chain?acceptance:acceptance.slice(0,1),dependencies:[]},plan,instructions:captureInstructions(state)});
  const bound=await openTickets(store,intake.id,{env:tracker.env});
  assert.equal(bound.tickets.filter(item=>item.ticket&&!item.created).length,plan.length);
  const codex={cli:'codex',model:testModel.modelId,reasoning:'low'},claude={cli:'claude',model:'claude-haiku-5-5',reasoning:'low'};
  // Only short Node fixtures run. Neither a provider executable nor a real tracker is reachable here.
  const backend={configuration:{version:1,roles:{orchestrator:codex,developer:codex,verifier:claude,triage:codex,rulingReview:claude}},
    commands:{codex:{executable:process.execPath,args:[]},claude:{executable:process.execPath,args:[]}}};
  const manifest=await captureGoalManifest(store,intake.id,intake.revision,join(state,'artifacts'),backend);
  const queue=randomUUID(),server=await startTemporal(),connection=await connectTemporalWorker(server.address);
  t.after(()=>connection.close());
  const client=new Client({connection:server.connection, namespace: server.namespace}),authors=[],probes=[],reviewed=[],slots=[],checks=[];
  const verificationStarted=new EventEmitter();
  let advanced=false,preflightVerdicts=0,preflightCheckFailures=0;
  const print=value=>`console.log(${JSON.stringify(JSON.stringify(value))})`;
  const perform=(spec,script)=>{
    assert.equal(spec.executable,process.execPath);
    if(spec.backend){
      const {cli,model,reasoning}=spec.backend;
      assert.deepEqual({cli,model,reasoning},cli==='codex'?codex:claude);
      if(spec.decisionRole){
        const {id,directory}=spec;
        mkdirSync(directory,{recursive:true});
        const retain=(name,value)=>writeFileSync(join(directory,name+'.json'),JSON.stringify(value));
        retain('native-session',{id,provider:cli,session:id});
        if(cli==='codex'){
          const path=join(directory,'rollout.jsonl'),turn='check';
          writeFileSync(path,[{type:'session_meta',payload:{id}},{type:'turn_context',payload:{turn_id:turn,model}}].map(row=>JSON.stringify(row)).join('\n'));
          retain('native-checkpoint',{id,provider:cli,session:id,path});
          retain('native-receipts',{thread:id,turn});
        }else retain('claude-completion',{version:1,id,provider:cli,session:id,model});
      }
    }
    if(spec.readOnlyTicketCheck){
      const policy=JSON.parse(readFileSync(prepareMvpHooks(spec).policy,'utf8'));
      assert.equal(policy.invocation,spec.id);
      assert.equal(policy.codeOnlyReview,true);
      assert.ok(['answer','review'].includes(policy.mode));
    }
    return executeFixtureCommand({...spec,args:['-e',script]});
  };
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:queue,...await factoryWorkflows(),activities:{...activities,
    recordGoalTicketChecks:(...args)=>{
      const [,key]=args;
      if(scenario==='observation'&&key==='present')throw ApplicationFailure.nonRetryable('Fixture observation write timed out');
      return activities.recordGoalTicketChecks(...args);
    },
    settleSatisfiedGoalTicket:async(...args)=>{
      if(scenario==='stale'&&args[2]!=='observe'&&!advanced){
        advanced=true;
        writeFileSync(join(repo,'present.txt'),'outdated');
        await command('add','present.txt');
        await command('commit','-m','Target moved after verification');
      }
      return activities.settleSatisfiedGoalTicket(...args);
    },
    acquireGoalSlot:async(...args)=>{slots.push(args[1].split('/').at(-1));return activities.acquireGoalSlot(...args);},
    acquireDispatchSlot:(spec,...args)=>{
      assert.equal(spec.readOnlyTicketCheck,undefined,'read-only ticket turns own no dispatch slot');
      return acquireFixtureDispatchSlot(spec,...args);
    },
    executeInvocation:async spec=>{
      const probe=/^Ticket check \((planning|dispatch)\)/.exec(spec.stdin??'');
      if(probe){
        assert.equal(spec.mvpMode,'answer');
        const {key,target,acceptance:items,delivered,links}=JSON.parse(spec.stdin.split('\n').at(-1));
        probes.push({phase:probe[1],key,target,delivered,links});
        if(scenario==='normal'){
          assert.notEqual(spec.cwd,repo);
          assert.equal(await git.command(spec.cwd,'rev-parse','HEAD'),target);
          await assert.rejects(git.command(spec.cwd,'symbolic-ref','-q','HEAD'));
          assert.equal(existsSync(join(spec.cwd,'present.txt')),false,'The probe reads Git objects');
          assert.equal(spec.timeoutMs,60_000);
          assert.ok(spec.ticketCheckTokenLimit>32_000&&spec.ticketCheckTokenLimit<=96_000);
        }
        if(supersession&&key==='present')
          return perform(spec,print({ticketCheck:{target,superseded:{url:replacement,quote:replacementText}}}));
        if(scenario==='timeout'&&probe[1]==='dispatch'&&key==='present')
          return {state:'completed',directory:spec.directory,exitCode:1,failureCode:'INVOCATION_DEADLINE'};
        if(scenario==='uncertain')return perform(spec,print({ticketCheck:{target,unchecked:missingEvidence}}));
        const criteria=await Promise.all(items.map(async item=>{
          const path=item.split(' ')[0];
          try{await command('show',`${target}:${path}`);return {state:'satisfied',path,reason:`Committed ${path} contains the expected value`};}
          catch{return {state:'needed',reason:`${path} is absent from the committed tree`};}
        }));
        return perform(spec,print({ticketCheck:{target,criteria}}));
      }
      if(spec.decisionRole==='rulingReview'){
        assert.match(spec.stdin,/shared\.txt/);
        reviewed.push(spec.stdin);
        const verdict={verdict:'no-conflict',conflicts:[],citations:[acceptance[1]],
          permitsForbidden:'no',bounded:'yes',changesPublicBehavior:'no',settles:'yes'};
        return perform(spec,print({type:'assistant.message',provider:'claude',final:true,data:{content:JSON.stringify(verdict)}}));
      }
      if(spec.checkName){
        checks.push([spec.checkName,spec.checkAdmission.candidate]);
        const observed=await executeFixtureCommand(spec);
        if(scenario==='check-failed'&&spec.checkName==='fast'&&spec.checkAdmission.candidate===baseline){
          assert.notEqual(observed.exitCode,0,'The baseline must keep failing the configured check');
          preflightCheckFailures++;
        }
        return observed;
      }
      const head=await git.candidate(spec.cwd);
      if(spec.agent?.role==='developer'){
        const [title]=spec.agent.task.split('\n',1);
        const key=emptyDiscovery||title==='Deliver present.txt'?'present':title==='Deliver shared.txt'?'first':'second';
        authors.push({key,acceptance:suppliedAssignment(spec.stdin).acceptance});
        const file={present:'present',first:'shared',second:'second'}[key];
        if(scenario==='check-failed'){
          writeFileSync(join(spec.cwd,'ready.txt'),'ready');
          await git.command(spec.cwd,'add','ready.txt');
          await git.command(spec.cwd,'commit','-m','Fix the required check input');
        }
        if(!existsSync(join(spec.cwd,file+'.txt'))||readFileSync(join(spec.cwd,file+'.txt'),'utf8')!==file){
          writeFileSync(join(spec.cwd,file+'.txt'),file);
          await git.command(spec.cwd,'add',file+'.txt');
          await git.command(spec.cwd,'commit','-m',`Deliver ${file}`);
        }
        return perform(spec,print({candidate:await git.candidate(spec.cwd),summary:'Files in place',evidence:[file+'.txt']}));
      }
      assert.equal(spec.agent?.role,'verifier');
      const task=suppliedAssignment(readInvocationInput(spec));
      const preflight=spec.readOnlyTicketCheck===true;
      if(preflight){
        preflightVerdicts++;
        if(scenario==='verification-timeout')return {state:'completed',directory:spec.directory,exitCode:1,failureCode:'INVOCATION_DEADLINE'};
        if(interruptVerification){
          const context=Context.current();
          const heartbeat=setInterval(()=>context.heartbeat(),100);
          try{
            context.heartbeat();
            verificationStarted.emit('ready');
            await context.cancelled;
          }
          finally{clearInterval(heartbeat);}
        }
      }
      const criteria=[];
      for(const item of task?.acceptance??[]){
        const [path,value]=emptyDiscovery?['present.txt','present']:item.split(' contains ');
        assert.equal(await git.command(spec.cwd,'show',`${head}:${path}`),value);
        criteria.push(preflight&&scenario==='existence'?{met:true,note:`${path} exists`}
          :{met:true,note:`The committed value in ${path} is ${value}`,evidence:{path,excerpt:value}});
      }
      const disproved=preflight&&scenario==='disproved';
      return perform(spec,print({candidate:head,pass:!disproved,findings:disproved?['The criterion is missing']:[],
        evidence:['Read committed files'],...(preflight&&scenario==='no-criteria'?{}:{criteria})}));
    },
    // This scenario exercises the source workflow and real configured checks with no native publication backend.
    deliverCandidate:async(owner,review,outcome,policy)=>{
      const {candidate,base}=outcome.verification;
      assert.equal(await git.target(project),base);
      assert.equal(await git.candidate(owner.cwd),candidate);
      await command('merge','--ff-only',candidate);
      return {status:'delivered',commit:candidate,base,policyHash:policy.policyHash};
    },
    prepareAggregateGoalReview:async(_manifest,_outcomes,id,unpublished,_retained,invocationId)=>{
      const commit=unpublished?.candidate??await git.target(project);
      return {target:await git.target(project),candidate:commit,fingerprint:id,invocation:{
        id:invocationId??id,cwd:repo,directory:join(root,id),executable:process.execPath,args:[],agent:{role:'verifier'}}};
    },
    readAggregateGoalReview:(_manifest,prepared,directory)=>({status:'passed',pass:true,findings:[],evidence:['Fixture aggregate'],
      directory,candidate:prepared.candidate,base:prepared.target,fingerprint:prepared.fingerprint}),
  }});
  await worker.runUntil(()=>server.connection.withAbortSignal(t.signal,async()=>{
    const handle=await client.workflow.start('goalWorkflow',{workflowId:queue,taskQueue:queue,args:[manifest]});
    if(interruptVerification){
      if(!preflightVerdicts)await once(verificationStarted,'ready',{signal:t.signal});
      assert.equal(preflightVerdicts,1);
      if(scenario==='goal-cancelled'){
        await handle.cancel();
        await assert.rejects(handle.result());
        assert.equal((await handle.describe()).status.name,'CANCELLED');
        assert.deepEqual(authors,[]);
        return;
      }
      const child=client.workflow.getHandle(`${queue}/ticket-satisfaction/present`);
      if(scenario==='child-failed')await child.terminate('Fixture stopped the verification workflow');
      else await child.cancel();
    }
    if(supersession||['normal','stale','owner-runs','satisfied-close-failed'].includes(scenario)){
      let hold;
      while(!hold){
        t.signal.throwIfAborted();
        const {ticketHolds}=await handle.query('controlState');
        hold=ticketHolds?.present;
        if(hold){
          assert.deepEqual(Object.keys(ticketHolds),['present']);
        }else{
          const receipts=await handle.query('outcomeReceipts');
          assert.equal(receipts.length,0,`The outcome settled before the required owner question: ${JSON.stringify(receipts)}`);
          await delay(50,undefined,{signal:t.signal});
        }
      }
      assert.match(hold.ask.question,supersession?/44/:/already satisfied.*close.*run|close.*run.*already satisfied/i);
      assert.deepEqual(hold.ask.suggestions.map(item=>item.id),['close','dispatch']);
      assert.equal(tracker.calls().filter(call=>call.args[1]==='close').length,0);
      assert.deepEqual(authors,[]);
      if(!supersession){
        const present=store.tickets(intake.id).find(item=>item.outcome==='present');
        assert.equal(present.needChecks.at(-1).covered[0].reason,'The committed value in present.txt is present');
        assert.equal(tracker.calls().filter(call=>call.args[1]==='comment'&&call.args[2]===presentRef).length,1);
      }
      await handle.executeUpdate('answerTicketSupersession',{args:[{key:'present',hold:hold.id,answer:scenario==='owner-runs'?'dispatch':'close'}]});
    }
    const result=await handle.result();
    const outcomes=Array.isArray(result)?result:result.outcomes;
    const presentCloses=()=>tracker.calls().filter(call=>call.args[1]==='close'&&call.args[2]===presentRef);
    if(closeFails){
      assert.deepEqual(authors.map(item=>item.key),plan.map(item=>item.key),'The failed close does not stop dispatch');
      assert.deepEqual(outcomes.map(item=>item.status),plan.map(()=>'Delivered'));
      const failure=store.tickets(intake.id).find(item=>item.outcome==='present').settlement;
      assert.equal(failure.outcome,'CloseFailed');
      assert.equal(failure.closed,false);
      assert.match(failure.error,/close rejected/);
      assert.equal(presentCloses().length,1);
      if(!supersession){
        const observation=outcomes[0].needChecks.at(-1);
        assert.equal(observation.outcome,'already-done');
        assert.equal(observation.applied,undefined);
        assert.equal(observation.covered[0].path,'present.txt');
      }
      const settled=await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:outcomes},{env:tracker.env});
      assert.equal(settled.find(item=>item.outcome==='present').settlement.closed,true);
      assert.equal(presentCloses().length,2);
      if(!supersession)assert.equal(tracker.calls().filter(call=>call.args[1]==='comment'&&call.args[2]===presentRef).length,1);
      return;
    }
    if(supersession){
      assert.deepEqual(outcomes.map(item=>item.status),['Superseded','Delivered','Delivered']);
      assert.deepEqual(authors.map(item=>item.key),['first','second']);
      assert.equal(store.tickets(intake.id).find(item=>item.outcome==='present').settlement.replacement,replacement);
      assert.ok(tracker.calls().some(call=>call.args[1]==='comment'&&call.stdin.includes(replacement)));
      assert.equal(presentCloses().length,1);
      return;
    }
    if(scenario==='owner-runs'){
      assert.deepEqual(authors.map(item=>item.key),['present']);
      assert.equal(outcomes[0].status,'Delivered');
      assert.equal(outcomes[0].satisfaction,undefined);
      assert.equal(tracker.calls().filter(call=>call.args[1]==='comment'&&/Already satisfied and verified/.test(call.stdin)).length,1);
      return;
    }
    if(scenario!=='normal'){
      assert.deepEqual(authors.map(item=>item.key),plan.map(item=>item.key),'An inconclusive check dispatches the planned work');
      assert.deepEqual(outcomes.map(item=>item.status),plan.map(()=>'Delivered'));
      assert.equal(outcomes[0].satisfaction,undefined);
      const present=store.tickets(intake.id).find(item=>item.outcome==='present');
      const observed=outcomes[0].needChecks??present.needChecks;
      assert.equal(observed?.at(-1)?.outcome,'unchecked');
      assert.ok(observed.at(-1).detail);
      if(scenario!=='stale')assert.ok(!tracker.calls().some(call=>/Already satisfied and verified/.test(call.stdin)));
      if(scenario==='stale')assert.equal(advanced,true);
      if(['no-criteria','existence','disproved','stale'].includes(scenario))assert.ok(preflightVerdicts);
      if(scenario==='check-failed'){
        assert.ok(preflightCheckFailures);
        assert.equal(preflightVerdicts,0,'The failed gate prevents a satisfaction review');
        assert.notEqual(await git.target(project),baseline);
      }
      if(scenario==='timeout')assert.match(observed.at(-1).detail,/time limit/);
      if(scenario==='uncertain'){
        assert.deepEqual(observed.map(item=>item.detail),[missingEvidence,missingEvidence]);
        assert.deepEqual(authors[0].acceptance,[acceptance[0]]);
      }
      if(emptyDiscovery){
        assert.deepEqual(probes,[]);
        assert.deepEqual(observed.map(item=>[item.phase,item.detail]),
          [['planning','no files named or located'],['dispatch','no files named or located']]);
        assert.deepEqual(authors[0].acceptance,[acceptance[0]]);
      }
      return;
    }
    assert.deepEqual(authors.map(item=>item.key),['first','second']);
    assert.deepEqual([...new Set(slots)],['first','second']);
    assert.deepEqual(result.outcomes.map(item=>item.status),['Delivered','Delivered','Delivered']);
    assert.equal(result.aggregate.pass,true);
    assert.equal(await command('show','main:second.txt'),'second');
    assert.ok(checks.some(([name,candidate])=>name==='fast'&&candidate===baseline));
    assert.ok(checks.some(([name,candidate])=>name==='full'&&candidate===baseline));
    assert.equal(reviewed.length,1);
    assert.deepEqual(authors[1].acceptance,[acceptance[2]]);
    assert.deepEqual(probes.filter(item=>item.phase==='planning').map(item=>item.key),['present','first','second']);
    const second=probes.find(item=>item.phase==='dispatch'&&item.key==='second');
    assert.notEqual(second.target,baseline);
    assert.ok(second.delivered.some(item=>item.key==='first'&&item.candidate===second.target&&item.evidenceDirectory));
    assert.ok(second.links.some(item=>item.url.endsWith('/42')));
    const tickets=store.tickets(intake.id),present=tickets.find(item=>item.outcome==='present'),partial=tickets.find(item=>item.outcome==='second');
    assert.deepEqual(present.needChecks.map(item=>item.outcome),['already-done','already-done']);
    assert.equal(present.settlement.commit,baseline);
    assert.equal(present.settlement.alreadySatisfied,true);
    assert.equal(presentCloses().length,1);
    assert.equal(tracker.calls().filter(call=>call.args[1]==='comment'&&call.args[2]===presentRef).length,1);
    assert.ok(tracker.calls().some(call=>call.args[1]==='comment'&&call.stdin.includes('Required checks passed')));
    assert.deepEqual(partial.needChecks.map(item=>item.outcome),['still-needed','partly-done']);
    assert.deepEqual(partial.needChecks.at(-1).remaining,[acceptance[2]]);
    assert.equal(partial.needChecks.at(-1).applied,true);
  }));
}

for(const [scenario,description] of [
  ['normal','tracker tickets are checked at planning and dispatch before a Developer starts'],
  ['no-criteria','a passing review without per-criterion results dispatches the ticket'],
  ['existence','a passing review citing only file existence dispatches the ticket'],
  ['stale','a target move during settlement dispatches the ticket'],
  ['disproved','a disproved satisfaction claim dispatches the ticket and its dependents'],
  ['check-failed','a failed required check dispatches the ticket'],
  ['timeout','a timed-out probe dispatches with an inconclusive observation'],
  ['uncertain','a probe with insufficient evidence records its reason and dispatches the original acceptance'],
  ['empty-discovery','empty discovery records both observations and delivers without a probe turn or owner hold'],
  ['verification-timeout','a timed-out verifier dispatches with an inconclusive observation'],
  ['child-cancelled','cancelling only the verification child dispatches with an inconclusive observation'],
  ['child-failed','losing the verification child dispatches with an inconclusive observation'],
  ['goal-cancelled','cancelling the goal during verification keeps the ticket from dispatching'],
  ['observation','failure to save a planning or dispatch observation does not stop dispatch'],
  ['superseded','a linked supersession waits for the owner before closing their ticket'],
  ['owner-runs','an externally created satisfied ticket runs when the owner selects Run anyway'],
  ['satisfied-close-failed','a rejected satisfied close permits dispatch and retries the close without another evidence comment'],
  ['superseded-close-failed','a rejected superseded close permits dispatch and retries the close'],
])test(description,{timeout:90_000},t=>ticketScenario(t,scenario));
