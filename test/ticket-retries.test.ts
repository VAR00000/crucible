import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {stoppedTicket} from '../src/superagent/owner-ways.ts';
import {openTickets,settleObservedTickets,settleTicket,shownCloseFailure} from '../src/work/tickets.ts';
import {retryTicketSettlements} from '../src/work/ticket-retries.ts';
import {requestedOutcome} from '../src/contracts/ticket-binding.ts';
import type {Project} from '../src/project/project.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

const minute=60_000,trackers:NonNullable<Project['tracker']>[]=[{type:'github',repo:'acme/widgets'},{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'}];

async function goal(tracker:NonNullable<Project['tracker']>){
  const root=mkdtempSync(join(tmpdir(),'hf-ticket-retries-')),repo=join(root,'repo');mkdirSync(repo);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[],tracker});
  const tools=fakeTrackerTools(root);
  if(tracker.type==='azure-devops')Object.assign(tools.env,{FAKE_AZ_PROJECT:tracker.project});
  const draft=store.createIntake('p','Two totals');
  const intake=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,brief:{outcome:'Two totals',acceptance:['a','b'],dependencies:[]},
    plan:[{key:'a',outcome:'A',acceptance:['a'],covers:[0],dependencies:[]},{key:'b',outcome:'B',acceptance:['b'],covers:[1],dependencies:[]}],
    temporalAdmission:{workflowType:'goalWorkflow',workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0}});
  await openTickets(store,intake.id,{env:tools.env});
  return {store,id:intake.id,...tools};
}

for(const tracker of trackers)test(`a close that failed during an outage is tried again by itself, also while the goal still works on other tickets (${tracker.type}, #1243)`,async()=>{
  const {store,id,env}=await goal(tracker);
  try{
    const observed={status:'RUNNING',outcomeReceipts:[{key:'a',status:'Delivered'}]};
    const outage={...env,FAKE_TRACKER_FAIL:'HTTP 502'};
    await settleObservedTickets(store,id,{...observed,status:'COMPLETED',outcomeReceipts:[{key:'a',status:'Delivered'},{key:'b',status:'Superseded'}]},{env:outage});
    const settlement=()=>store.tickets(id).find(item=>item.outcome==='a')!.settlement!;
    assert.match(settlement().error??'',/HTTP 502/);
    let down=true,tries=0;
    const waits=new Map(),start=Date.parse(settlement().at);
    const pass=(minutes:number)=>retryTicketSettlements(store,{observe:async()=>({active:true}),
      settle:async()=>{tries++;await settleObservedTickets(store,id,observed,{env:down?outage:env});}},waits,undefined,start+minutes*minute);
    await pass(.5);assert.equal(tries,0,'the first try waits a minute');
    await pass(1);assert.equal(tries,1);
    await pass(2);assert.equal(tries,1,'the next try waits 2 minutes');
    assert.equal(settlement().nextTry,new Date(start+3*minute).toISOString(),'the page says when');
    await pass(3);assert.equal(tries,2);
    assert.match(shownCloseFailure(store.tickets(id).find(item=>item.outcome==='a'))??'',/HTTP 502/);
    // While a try runs, the last failure stays readable, so the page does not flicker (#69).
    let during:string|undefined;
    const claim=store.claimTicketSettlement.bind(store);
    store.claimTicketSettlement=(...args)=>{const claimed=claim(...args);during=shownCloseFailure(store.tickets(id).find(item=>item.outcome==='a'));return claimed;};
    down=false;
    await pass(8);assert.equal(tries,3);
    assert.match(during??'',/HTTP 502/);
    assert.equal(settlement().closed,true);
    assert.equal(settlement().error,undefined);
    await pass(500);assert.equal(tries,3,'a closed ticket is left alone');
  }finally{store.close();}
});

for(const tracker of trackers)test(`a service that is away is tried every 2 minutes, and one that refuses at growing gaps (${tracker.type}, portal fault 209)`,async()=>{
  for(const [failure,expected] of [['HTTP 502',30],['HTTP 422: close rejected',5]] as const){
    const {store,id,env}=await goal(tracker);
    try{
      const observed={status:'RUNNING',outcomeReceipts:[{key:'a',status:'Delivered'}]},options={env:{...env,FAKE_TRACKER_FAIL:failure}};
      await settleTicket(store,id,'a',{outcome:'Delivered',commit:'abc1234'},options);
      const waits=new Map(),start=Date.parse(store.tickets(id).find(item=>item.outcome==='a')!.settlement!.at);
      let tries=0;
      for(let minutes=1;minutes<=60;minutes++)await retryTicketSettlements(store,{observe:async()=>({active:true}),
        settle:async()=>{tries++;await settleObservedTickets(store,id,observed,options);}},waits,undefined,start+minutes*minute);
      assert.equal(tries,expected,failure);
    }finally{store.close();}
  }
});

for(const tracker of trackers)test(`a ticket keeps its next try over a restart, and another one that fails gets its own (${tracker.type}, #1359)`,async()=>{
  const {store,id,env}=await goal(tracker),options={env:{...env,FAKE_TRACKER_FAIL:'HTTP 422: close rejected'}};
  try{
    const receipts=[{key:'a',status:'Delivered'}];
    await settleTicket(store,id,'a',{outcome:'Delivered',commit:'abc1234'},options);
    const settlement=(key:string)=>store.tickets(id).find(item=>item.outcome===key)!.settlement!;
    const start=Date.parse(settlement('a').at),next=(key:string)=>Math.round((Date.parse(settlement(key).nextTry!)-start)/minute);
    let waits=new Map(),tries=0;
    const pass=(minutes:number)=>retryTicketSettlements(store,{observe:async()=>({active:true}),
      settle:async()=>{tries++;await settleObservedTickets(store,id,{status:'RUNNING',outcomeReceipts:receipts},options);}},waits,undefined,start+minutes*minute);
    for(const minutes of [1,3,7,15])await pass(minutes);
    assert.deepEqual([tries,next('a')],[4,31]);
    waits=new Map();
    await pass(20);assert.equal(tries,4,'a restart does not try early');
    receipts.push({key:'b',status:'Delivered'});
    await settleTicket(store,id,'b',{outcome:'Delivered',commit:'abc1234'},options);
    await pass(22);
    assert.deepEqual([tries,next('a'),next('b')],[5,31,24],'the new failure does not wait for the old one, nor moves it');
  }finally{store.close();}
});

for(const tracker of trackers)test(`an outage never loses the end of a ticket when its goal is cancelled (${tracker.type}, #1243)`,async()=>{
  const {store,id,env,calls}=await goal(tracker);
  try{
    const outage={...env,FAKE_TRACKER_FAIL:'HTTP 502'},cancelled={status:'CANCELLED'};
    const settlement=(key:string)=>store.tickets(id).find(item=>item.outcome===key)!.settlement!;
    await settleObservedTickets(store,id,{status:'RUNNING',outcomeReceipts:[]},{env});
    await settleTicket(store,id,'a',{outcome:'Delivered',commit:'abc1234'},{env:outage});
    await settleTicket(store,id,'a',{outcome:'Cancelled',reason:'the human cancelled it'},{env});
    assert.equal(settlement('a').outcome,'Delivered','the cancel leaves the delivery alone');
    await settleObservedTickets(store,id,cancelled,{env:outage});
    assert.deepEqual([settlement('a').outcome,settlement('a').commit,settlement('a').closed],['Delivered','abc1234',false]);
    assert.deepEqual([settlement('b').outcome,/HTTP 502/.test(settlement('b').error??'')],['Cancelled',true]);
    let tries=0;
    const waits=new Map(),start=Date.now(),before=calls().length;
    const pass=(minutes:number)=>retryTicketSettlements(store,{observe:async()=>({active:false,closedAt:start}),
      settle:async()=>{tries++;await settleObservedTickets(store,id,cancelled,{env});}},waits,undefined,start+minutes*minute);
    await pass(2);
    assert.equal(settlement('a').closed,true);
    assert.equal(settlement('b').error,undefined);
    const saying=(text:RegExp)=>calls().slice(before).filter(call=>text.test(JSON.stringify(call))).length;
    assert.equal(saying(/Delivered by Crucible in commit abc1234/),1);
    assert.equal(saying(/the goal was cancelled/),1,'only the ticket that was not delivered hears of the cancel');
    await pass(500);
    assert.equal(tries,1,'nothing is left to say');
  }finally{store.close();}
});

for(const tracker of trackers)test(`a close that a power cut interrupted is finished after the restart, while the goal goes on (${tracker.type}, #1243)`,async()=>{
  const {store,id,env,calls}=await goal(tracker);
  try{
    // What the dead worker left: a claimed settlement with the retained comment, and itself as the writer.
    const at=new Date().toISOString();
    assert.ok(store.claimTicketSettlement(id,'a',{outcome:'Delivered',closed:false,at,commit:'abc1234',commentMarker:'Crucible settlement cut',
      closeRetry:{comment:'Delivered by Crucible in commit abc1234.'},owner:{pid:2**30,identity:'gone'}}));
    const before=calls().length;
    await retryTicketSettlements(store,{observe:async()=>({active:true}),
      settle:()=>settleObservedTickets(store,id,{status:'RUNNING',outcomeReceipts:[{key:'a',status:'Delivered',deliveredCommit:'abc1234'}]},{env})},new Map(),undefined,Date.now()+2*minute);
    const [a,b]=store.tickets(id);
    assert.deepEqual([a!.settlement?.outcome,a!.settlement?.commit,a!.settlement?.closed,a!.settlement?.pending,b!.settlement],['Delivered','abc1234',true,undefined,undefined]);
    assert.equal(calls().slice(before).filter(call=>/Delivered by Crucible in commit abc1234/.test(JSON.stringify(call))).length,1);
  }finally{store.close();}
});

for(const tracker of trackers)test(`a cancelled ticket hears of it after an outage, while its goal goes on (${tracker.type}, #1243)`,async()=>{
  const {store,id,env,calls}=await goal(tracker);
  try{
    await settleTicket(store,id,'a',{outcome:'Cancelled',reason:'the human cancelled it'},{env:{...env,FAKE_TRACKER_FAIL:'HTTP 502'}});
    const before=calls().length,running={status:'RUNNING',outcomeReceipts:[]};
    for(let pass=0;pass<2;pass++)await retryTicketSettlements(store,{observe:async()=>({active:true}),
      settle:()=>settleObservedTickets(store,id,running,{env})},new Map(),undefined,Date.now()+2*minute);
    const [a,b]=store.tickets(id);
    assert.deepEqual([a!.settlement?.outcome,a!.settlement?.error,b!.settlement],['Cancelled',undefined,undefined]);
    assert.equal(calls().slice(before).filter(call=>/the human cancelled it/.test(JSON.stringify(call))).length,1);
  }finally{store.close();}
});

test('a goal that ended without telling its ticket tells it, but not for goals that ended long ago',async()=>{
  const {store,id,env}=await goal(trackers[0]!);
  try{
    const now=Date.now(),settled:string[]=[];
    const pass=(closedAt:number|undefined,waits=new Map())=>retryTicketSettlements(store,{observe:async()=>({active:closedAt===undefined,closedAt}),
      settle:async intake=>{settled.push(intake.id);await settleObservedTickets(store,id,{status:'COMPLETED',outcomeReceipts:[{key:'a',status:'Cancelled'},
        {key:'b',status:'Blocked',blockedBy:['a'],reason:'Waits for a, which is cancelled'}]},{env});}},waits,undefined,now);
    await pass(undefined);
    await pass(now-10_000);
    await pass(now-25*60*minute);
    assert.deepEqual(settled,[]);
    await pass(now-2*minute);
    assert.deepEqual(settled,[id]);
    assert.deepEqual(store.tickets(id).map(item=>item.settlement?.outcome),['Cancelled','Blocked']);
    await pass(now-2*minute);
    assert.equal(settled.length,1);
  }finally{store.close();}
});

test('Run again takes every ticket that stopped by itself, and says what to do for the others (#1237)',()=>{
  const receipts=[{key:'done',status:'Delivered' as const},{key:'server',status:'Blocked' as const,reason:'Role produced no structured result'},
    {key:'client',status:'Blocked' as const,blockedBy:['server']},{key:'old',status:'Blocked' as const,cancelled:true as const}] as Parameters<typeof stoppedTicket>[0];
  assert.equal(stoppedTicket(receipts,'server').key,'server');
  assert.throws(()=>stoppedTicket(receipts,'client'),/client did not start because it waits for server\. Run that again first/);
  for(const key of ['done','old','unknown'])assert.throws(()=>stoppedTicket(receipts,key),/Choose a stopped ticket: server\./);
  assert.throws(()=>stoppedTicket([receipts[0]!],'done'),/no stopped ticket/);
  assert.throws(()=>stoppedTicket([receipts[3]!,{key:'child',status:'Blocked',blockedBy:['old']}] as Parameters<typeof stoppedTicket>[0],'child'),/waits for old, which was cancelled/);
});

test('the item a request named is closed minutes after its goal ends, also when the watch saw it before the run was recorded (#1238)',async()=>{
  const tracker=trackers[1]!,root=mkdtempSync(join(tmpdir(),'hf-ticket-retries-')),repo=join(root,'repo');mkdirSync(repo);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo,target:'main',checks:[],tracker});
    const env={...fakeTrackerTools(root).env,FAKE_AZ_PROJECT:'Shop'};
    const draft=store.createIntake('p','Two totals');
    const {id}=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,requestedIssue:{url:'https://dev.azure.com/acme/Shop/_workitems/edit/90',id:'90',tracker:'azure-devops'},
      brief:{outcome:'Two totals',acceptance:['a','b'],dependencies:[]},plan:['a','b'].map((key,index)=>({key,outcome:key,acceptance:[key],covers:[index],dependencies:[]}))});
    await openTickets(store,id,{env});
    const start=Date.now(),waits=new Map(),ended=start+30*minute,delivered={status:'COMPLETED',outcomeReceipts:['a','b'].map(key=>({key,status:'Delivered'})),aggregate:{pass:true}};
    let now=start;
    const pass=()=>retryTicketSettlements(store,{observe:async()=>now<ended?{active:true}:{active:false,closedAt:ended},
      settle:async()=>{await settleObservedTickets(store,id,delivered,{env});}},waits,undefined,now);
    await pass();
    store.updateIntake(id,store.intake(id).revision,{temporalAdmission:{workflowType:'goalWorkflow',workflowId:'goal',runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0}});
    for(now+=minute/2;now<ended;now+=minute/2)await pass();
    // The delivery itself settles the tickets, so nothing but the item of the request is left.
    for(const key of ['a','b'])await settleTicket(store,id,key,{outcome:'Delivered',commit:'abc1234'},{env});
    assert.equal(store.requestedTicket(id)?.settlement,undefined);
    for(;now<=ended+3*minute;now+=minute/2)await pass();
    assert.equal(store.requestedTicket(id)?.settlement?.closed,true);
  }finally{store.close();}
});

test('the item a request named is tried at growing gaps too when its close fails (#1359)',async()=>{
  const {store,id,env}=await goal(trackers[0]!);
  try{
    const at=new Date().toISOString(),start=Date.parse(at);
    for(const key of ['a','b'])await settleTicket(store,id,key,{outcome:'Delivered',commit:'abc1234'},{env});
    store.claimTicket({...store.tickets(id)[0]!,outcome:requestedOutcome,settlement:{outcome:'Delivered',closed:false,at,error:'HTTP 422: close rejected'}});
    let tries=0;
    const waits=new Map();
    for(let now=start;now<=start+60*minute;now+=minute/2)await retryTicketSettlements(store,{observe:async()=>({active:true}),settle:async()=>{tries++;}},waits,undefined,now);
    assert.equal(tries,5);
  }finally{store.close();}
});
