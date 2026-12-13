import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {recoveryDelay, finishTicket, startTicketAttempt, type TicketState} from '../src/temporal/ticket-state.ts';

test('preparation and a resolved owner hold can start a Developer attempt',()=>{
  assert.deepEqual(startTicketAttempt({phase:'preparing',resume:true}),{phase:'developing'});
  assert.deepEqual(startTicketAttempt({phase:'owner-hold',kind:'decision'}),{phase:'developing'});
});

test('repair and environmental re-check retain their phase at attempt entry',()=>{
  const repair:TicketState={phase:'repairing',rung:'focused'};
  const legacyRepair:TicketState={phase:'repairing'};
  const recheck:TicketState={phase:'environmental-recheck'};
  for(const phase of [repair,legacyRepair,recheck])assert.deepEqual(startTicketAttempt(phase),phase);
});

test('finishing distinguishes delivery, completion, blocks, cancellation and expiry',()=>{
  const review:TicketState={phase:'reviewing'};
  assert.deepEqual(finishTicket(review,{state:'completed',delivery:{status:'delivered'}}),{phase:'delivered'});
  assert.deepEqual(finishTicket(review,{state:'completed',verification:{pass:true}}),{phase:'completed'});
  assert.deepEqual(finishTicket(review,{state:'completed',verification:{pass:false}}),{phase:'blocked'});
  assert.deepEqual(finishTicket(review,{state:'completed',exitCode:1}),{phase:'blocked'});
  assert.deepEqual(finishTicket(review,{state:'cancelled'}),{phase:'cancelled'});
  assert.deepEqual(finishTicket({phase:'expired'},{state:'unavailable'}),{phase:'expired'});
});

test('deadline recovery caps its last sleep and ends with a re-check even without progress',()=>{
  const until=3500;
  let now=0;
  const delays=[];
  for(const backoff of [1000,2000,4000,8000]){
    const delay=recoveryDelay(now,until,backoff);
    if(!delay)break;
    delays.push(delay);
    now+=delay;
  }
  assert.deepEqual(delays,[1000,2000,500]);
  assert.equal(recoveryDelay(4000,until,8000),0);
  assert.equal(recoveryDelay(4000,Infinity,8000),8000);
});
