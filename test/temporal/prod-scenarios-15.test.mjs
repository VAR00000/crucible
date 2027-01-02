import '../require-harness.ts';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {loadProject} from '../../src/project/project.ts';
import {caseOutcome} from '../case-fixture.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {scenario,withWorker} from './prod-harness.mjs';
import {deliverEverything,delivered,git,startGoal} from './prod-roles.mjs';

// Production scenarios, continued from prod-scenarios-14.test.mjs.

// Big run, day 6 (2026-12-28): the owner cancelled one of three independent tickets right after the start. The last ticket checked all three,
// so its Verifier missed the cancelled file and the repair built it (#1366).
const ticket=(key,also='')=>({key,outcome:caseOutcome(`Add the ${key} part`,`The ${key} part exists`),acceptance:[`The ${key} part exists${also}`],covers:[0],dependencies:[]});
const split={brief:{outcome:'Add all parts',acceptance:['All parts exist'],dependencies:[]},plan:[ticket('product'),ticket('range',' and the tests of every part pass')]};

test('prod scenario: a ticket that already runs hears that the owner cancelled another one, and its review leaves that work out (#1366)',{skip:herdrCoreSkip,timeout:300_000},async t=>{
  const s=await scenario(t),reviews=[],running=new Set();
  let cancelled=false;
  deliverEverything(s,async invocation=>{
    const role=invocation.agent?.role,input=readInvocationInput(invocation)??'';
    const key=/Add the product part/.test(input)&&!/Add the range part/.test(input)?'product':'range';
    if(role==='verifier'&&invocation.finalReviewAttempt!=='single'&&key==='range')reviews.push(input);
    if(role!=='developer')return;
    running.add(key);
    const {cancellationSignal}=Context.current();
    while(key==='product'||!cancelled){
      cancellationSignal.throwIfAborted();
      Context.current().heartbeat({invocation:invocation.id,directory:invocation.directory});
      await delay(200);
    }
  });
  await withWorker(s,async()=>{
    const goal=await startGoal(s,s.config,split);
    await s.waitFor('both Developers to run',async()=>{await s.poll();return running.size===2||undefined;},120_000);
    await s.owner(['cancel','--intake',goal.id,'product']);
    await s.waitFor('the cancelled ticket to end',async()=>{
      const admission=s.store.intake(goal.id).temporalAdmission;
      const receipts=await s.client.getHandle(admission.workflowId,admission.runId).query('outcomeReceipts');
      return receipts.some(item=>item.key==='product')||undefined;
    },60_000);
    cancelled=true;
    await s.waitFor('the review of the other ticket',async()=>{await s.poll();return reviews.length||undefined;},120_000);
    assert.match(reviews[0],/The owner cancelled this other work of the same request:\n- Add the product part/);
    assert.match(reviews[0],/What is missing only because of the cancellation is not a finding/);
  });
});

test('prod scenario: a repair after a failed check hears of the cancelled ticket before any review (#1366)',{skip:herdrCoreSkip,timeout:300_000},async t=>{
  const s=await scenario(t),repairs=[],running=new Set(),folder=dirname(s.config);
  // The check passes only once a second Developer worked on the ticket.
  writeFileSync(s.config,JSON.stringify({id:'sample',repo:'.',target:'main',parallelism:{maxParallelTickets:3},checks:[{name:'parts',executable:process.execPath,
    args:['-e',"process.exit(require('node:fs').readdirSync('.').filter(name=>name.startsWith('feature-')).length>1?0:1)"]}]}));
  git(folder,'add','crucible.json');git(folder,'commit','-m','Check the parts');
  s.store.registerProject(loadProject(s.config));
  let cancelled=false;
  deliverEverything(s,async invocation=>{
    if(invocation.agent?.role!=='developer')return;
    const input=readInvocationInput(invocation)??'',key=/Add the product part/.test(input)&&!/Add the range part/.test(input)?'product':'range';
    if(running.has(key)&&key==='range')repairs.push(input);
    running.add(key);
    const {cancellationSignal}=Context.current();
    while(key==='product'||!cancelled){
      cancellationSignal.throwIfAborted();
      Context.current().heartbeat({invocation:invocation.id,directory:invocation.directory});
      await delay(200);
    }
  });
  await withWorker(s,async()=>{
    const goal=await startGoal(s,s.config,split);
    await s.waitFor('both Developers to run',async()=>{await s.poll();return running.size===2||undefined;},120_000);
    await s.owner(['cancel','--intake',goal.id,'product']);
    await s.waitFor('the cancelled ticket to end',async()=>{
      const admission=s.store.intake(goal.id).temporalAdmission;
      const receipts=await s.client.getHandle(admission.workflowId,admission.runId).query('outcomeReceipts');
      return receipts.some(item=>item.key==='product')||undefined;
    },60_000);
    cancelled=true;
    await s.waitFor('the repair of the other ticket',async()=>{await s.poll();return repairs.length||undefined;},120_000);
    assert.match(repairs[0],/The owner cancelled this other work of the same request:\n- Add the product part[^]*Do not build it/);
  });
});

// Big run, day 6: the owner could not start a drafted plan by hand. The worker had the dashboard's two settings and the owner's command
// had not, so it was refused as a different native launch environment (#1367).
test('prod scenario: a drafted plan starts by hand from a shell without the worker dashboard settings (#1367)',{skip:herdrCoreSkip,timeout:300_000},async t=>{
  const s=await scenario(t);
  deliverEverything(s);
  await withWorker(s,async()=>{
    // The worker has the launch environment of the owner's command, and the dashboard's two settings besides.
    const settings={LOCALAPPDATA:s.state,CODEX_HOME:join(s.state,'.codex'),CLAUDE_CONFIG_DIR:join(s.state,'claude-config'),
      HERDR_APP_PATH:join(s.state,'no-herdr-app'),CRUCIBLE_DASHBOARD_STATE:s.state,HERDR_TEMPORAL_UI:'http://127.0.0.1:8233'};
    const own=Object.fromEntries(Object.keys(settings).map(name=>[name,process.env[name]]));
    Object.assign(process.env,settings);
    let release;
    try{release=s.store.claimRunner({...s.binding,identity:'worker'});}
    finally{for(const [name,value] of Object.entries(own))if(value===undefined)delete process.env[name];else process.env[name]=value;}
    try{await delivered(s,await startGoal(s,s.config,split));}
    finally{release();}
  });
});
