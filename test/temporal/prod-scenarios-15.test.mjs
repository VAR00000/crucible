import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {caseOutcome} from '../case-fixture.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {scenario,withWorker} from './prod-harness.mjs';
import {deliverEverything,startGoal} from './prod-roles.mjs';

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
