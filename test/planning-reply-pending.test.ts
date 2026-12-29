import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {answeredQuestion,goAfterStart} from '../src/work/intake-workflow.ts';
import {keepsPlanOnly,replyOwnerPending,saidByOwner} from '../src/work/planning.ts';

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

// #1125: "Only plan this, do not start it" was started by a "proceed" on the scope line of that plan.
test('a plan the owner asked for without its execution starts only on a go-ahead for the settled plan',()=>{
  const words={start:false,goAhead:false},go={start:false,goAhead:true};
  assert.equal(keepsPlanOnly({...go,asked:true}),true,'the settled reply says it is a plan only');
  assert.equal(keepsPlanOnly({...go,before:true}),true,'the scope question said it');
  assert.equal(keepsPlanOnly({start:true,goAhead:true,before:true}),true,'the planner forgot it on the scope answer');
  assert.equal(keepsPlanOnly({...words,before:true}),true);
  assert.equal(keepsPlanOnly({start:true,goAhead:false,before:true}),false,'the owner asked for the work in their own words');
  assert.equal(keepsPlanOnly({...go,asked:true,before:false}),false,'the go-ahead answered the settled plan');
  assert.equal(keepsPlanOnly(go),false,'an ordinary request starts on its go-ahead');
  assert.equal(keepsPlanOnly({...go,asked:true,before:'answered'}),true,'a "yes" to another question inside the settled plan');
  assert.equal(keepsPlanOnly({start:true,goAhead:true,before:'answered'}),false,'a "yes" that the planner reads as the start');
});

// #1128: a start that the owner gave needs no superagent's grant, so only the owner's own words may count.
test('only a message the owner wrote is the owner’s start',()=>{
  const superagent={name:'lookout',credential:'c',checksHash:'a',permissionsHash:'b'},user=(fields={})=>({role:'user' as const,content:'start',...fields});
  const settled={role:'assistant' as const,content:'Plan settled.'};
  assert.equal(saidByOwner({messages:[user()]}),true,'the owner’s own request');
  assert.equal(saidByOwner({superagent,messages:[user(),settled,user()]}),true,'the owner answers in a superagent’s request');
  assert.equal(saidByOwner({superagent,messages:[user(),settled]}),false,'the superagent sent the request');
  assert.equal(saidByOwner({superagent,messages:[user(),settled,user({superagentStart:'k'})]}),false,'a start grant answered');
  assert.equal(saidByOwner({messages:[user(),settled,user({superagentDecision:'k'})]}),false,'a superagent relayed a decision');
  assert.equal(saidByOwner({messages:[]}),false);
});

test('an unsettled reply keeps the ownerPending it carried',()=>{
  for(const ownerPending of options)assert.equal(replyOwnerPending(flags({ready:false,ownerPending})),ownerPending);
});

// Live run 3: {ready,start,ownerPending:true} started delivery and left the go question open; the answer "start" then opened
// another planning turn on the running goal instead of closing the question.
test('a start given to the go question of a plan that already started only closes the question',()=>{
  const running={id:'goal',project:'sample',revision:1,notes:'',pending:false,temporalAdmission:{runId:'r'} as never,ready:true,start:true,messages:[
    {role:'user' as const,content:'Use JSON.'},{role:'assistant' as const,content:'Plan settled; waiting for your go.',ownerPending:true}]};
  for(const answer of ['start','Start.','start it'])assert.equal(goAfterStart(running,answer),true,answer);
  for(const answer of ['yes','Which format?','start with errors first',undefined])assert.equal(goAfterStart(running,answer),false,String(answer));
  assert.equal(goAfterStart({...running,start:false},'start'),false,'a plan that has not started still needs its start');
  assert.equal(goAfterStart({...running,temporalAdmission:undefined},'start'),false);
  assert.equal(goAfterStart({...running,messages:[...running.messages.slice(0,1),{...running.messages[1]!,ownerPending:false}]},'start'),false);
  assert.equal(answeredQuestion(running.messages).at(-1)?.ownerPending,false);
  assert.equal(answeredQuestion(running.messages)[0]?.ownerPending,undefined);
});
