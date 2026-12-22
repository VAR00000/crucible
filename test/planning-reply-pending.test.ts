import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {answeredQuestion,goAfterStart} from '../src/work/intake-workflow.ts';
import {replyOwnerPending} from '../src/work/planning.ts';

const flags=(fields:Partial<Parameters<typeof replyOwnerPending>[0]>)=>({ready:true,start:false,starting:false,goAhead:false,ownerPending:undefined,...fields});
const options=[true,false,undefined];

// Live run 3: a settled plan that did not start and called nothing pending left "Delivery not started yet" with no go to give.
test('a settled plan that does not start waits for the go, whatever ownerPending the reply carried',()=>{
  for(const ownerPending of options)assert.equal(replyOwnerPending(flags({ownerPending})),true);
  for(const ownerPending of options)assert.equal(replyOwnerPending(flags({start:true,ownerPending})),true,'a start the reply could not make');
});

test('a go-ahead that starts a held plan answers its question; a reply that starts on its own keeps its own flag',()=>{
  for(const ownerPending of options){
    assert.equal(replyOwnerPending(flags({starting:true,goAhead:true,ownerPending})),false);
    assert.equal(replyOwnerPending(flags({starting:true,start:true,ownerPending})),ownerPending);
  }
});

test('an unsettled reply keeps the ownerPending it carried',()=>{
  for(const ownerPending of options)assert.equal(replyOwnerPending(flags({ready:false,ownerPending})),ownerPending);
});

// Live run 3: {ready,start,ownerPending:true} started delivery and left the go question open; the answer "start" then opened
// another planning turn on the running goal instead of closing the question.
test('a start given to the go question of a plan that already started only closes the question',()=>{
  const running={temporalAdmission:{runId:'r'} as never,ready:true,start:true,messages:[
    {role:'user' as const,content:'Use JSON.'},{role:'assistant' as const,content:'Plan settled; waiting for your go.',ownerPending:true}]};
  for(const answer of ['start','Start.','start it'])assert.equal(goAfterStart(running,answer),true,answer);
  for(const answer of ['yes','Which format?','start with errors first',undefined])assert.equal(goAfterStart(running,answer),false,String(answer));
  assert.equal(goAfterStart({...running,start:false},'start'),false,'a plan that has not started still needs its start');
  assert.equal(goAfterStart({...running,temporalAdmission:undefined},'start'),false);
  assert.equal(goAfterStart({...running,messages:[...running.messages.slice(0,1),{...running.messages[1]!,ownerPending:false}]},'start'),false);
  assert.equal(answeredQuestion(running.messages).at(-1)?.ownerPending,false);
  assert.equal(answeredQuestion(running.messages)[0]?.ownerPending,undefined);
});
