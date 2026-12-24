import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
// @ts-expect-error The oracle is a plain module shared with the Temporal scenarios.
import {ExitLedger,PausingLedger,stuckStates} from './temporal/stuck-state-oracle.mjs';

/*
 * The stuck-state oracle (#907) on recorded shapes of the states public bugs left behind. The day-in-the-life test runs it
 * on live state; these cases prove each rule fires on the state its issue reported, and stays quiet on the normal state next to it.
 */

const goal=(id:string,fields:Record<string,unknown>={})=>({id,title:'Use JSON',state:'running',step:'Developer working',needsYou:false,...fields});
const need=(fields:Record<string,unknown>={})=>({kind:'re-check',summary:'Final review could not run.',suggestions:[{label:'Re-check',action:'recheck',primary:true}],...fields});
const view=(fields:Record<string,unknown[]>={})=>({running:[],needsYou:[],drafts:[],history:[],...fields});
const store=(intakes:Record<string,unknown>[]=[])=>({projects:()=>[],intakes:()=>intakes});
const check=(input:{view?:unknown;intakes?:Record<string,unknown>[];events?:unknown[];staleGrants?:unknown[]})=>
  stuckStates({view:input.view??view(),store:store(input.intakes),events:input.events??[],staleGrants:input.staleGrants}) as string[];
const event=(fields:Record<string,unknown>,item:Record<string,unknown>={})=>({event:{id:'e1',time:'',project:'sample',ticket:null,...fields},
  status:'pending',registrations:['lookout'],...item});

test('a running goal, a delivered goal and a hold with a working exit are not stuck',()=>{
  assert.deepEqual(check({view:view({running:[goal('a')],history:[goal('b',{state:'delivered'})],
    needsYou:[goal('c',{state:'blocked',needsYou:true,needs:[need()]})]})}),[]);
});

test('#38: a goal under Needs you with every question answered is reported',()=>{
  const problems=check({view:view({needsYou:[goal('a',{needsYou:true,needs:[need({answered:true})]})]})});
  assert.match(problems.join('\n'),/needs you with no open question \(#38\)/);
});

test('#45, #61, #63: a hold whose only ways out are rare or none is reported; an external wait may offer nothing',()=>{
  const rare=check({view:view({needsYou:[goal('a',{state:'blocked',needsYou:true,needs:[need({suggestions:[{label:'Dismiss',action:'dismiss',rare:true}]})]})]})});
  assert.match(rare.join('\n'),/no way out .* offers Dismiss only/);
  const none=check({view:view({needsYou:[goal('a',{state:'blocked',needsYou:true,needs:[need({suggestions:[]})]})]})});
  assert.match(none.join('\n'),/no way out .* offers nothing/);
  assert.deepEqual(check({view:view({running:[goal('a',{need:need({kind:'external-wait',suggestions:[]})})]})}),[]);
  assert.deepEqual(check({view:view({needsYou:[goal('a',{needsYou:true,needs:[need({deferred:true,suggestions:[]})]})]})}),[]);
});

test('#64: a stalled delivery start is reported from the dashboard and from the store',()=>{
  assert.match(check({view:view({running:[goal('a',{step:'Delivery admission stalled'})]})}).join('\n'),/silent stall \(#64\)/);
  const failed=check({intakes:[{id:'a',project:'sample',messages:[],deliveryStartFailure:'The admission has no record of an issued workflow start.'}]});
  assert.match(failed.join('\n'),/delivery start failed \(#64\): a: The admission has no record/);
  assert.deepEqual(check({intakes:[{id:'a',project:'sample',messages:[],deliveryStartFailure:'Delivery was cancelled before it started.'}]}),[]);
});

test('#58, #64: a plan waiting on a goal that already ended is reported, one waiting on a running goal is not',()=>{
  const waiting={id:'c',project:'sample',messages:[],ready:true,start:true,startWait:{goal:'b',title:'Use JSON'}};
  assert.deepEqual(check({view:view({running:[goal('b')]}),intakes:[waiting]}),[]);
  const ended=check({view:view({history:[goal('b',{state:'delivered'})]}),intakes:[waiting]});
  assert.match(ended.join('\n'),/waits on a goal that already ended \(#58, #64\): c waits on b/);
});

test('#58: plans whose waits loop back to themselves are reported, through two or more goals',()=>{
  const wait=(id:string,goal:string)=>({id,project:'sample',messages:[],ready:true,start:true,startWait:{goal,title:goal}});
  const direct=check({view:view({}),intakes:[wait('a','b'),wait('b','a')]}).join('\n');
  assert.match(direct,/waits in a loop \(live run\): a -> b -> a/);
  const three=check({view:view({}),intakes:[wait('a','b'),wait('b','c'),wait('c','a')]}).join('\n');
  assert.match(three,/waits in a loop \(live run\): a -> b -> c -> a/);
  assert.deepEqual(check({view:view({running:[goal('c')]}),intakes:[wait('a','b'),wait('b','c')]}),[]);
});

test('#58: planning with no planning turn in flight is reported',()=>{
  const planning=view({drafts:[goal('a',{state:'planning',step:'Planning'})]});
  assert.match(check({view:planning,intakes:[{id:'a',project:'sample',messages:[],pending:false}]}).join('\n'),/planning with no planning turn \(#58\)/);
  assert.deepEqual(check({view:planning,intakes:[{id:'a',project:'sample',messages:[],pending:true,temporalTurn:{runId:'run'}}]}),[]);
});

test('#50, #59, #38: open events for delivered goals, escalations back to their raiser, and holds that outlive their question',()=>{
  const delivered=view({history:[goal('a',{state:'delivered'})],running:[goal('b')]});
  const problems=check({view:delivered,events:[
    event({kind:'needs-owner',goal:'a',reason:'A ticket needs a re-check decision.'}),
    event({id:'e2',kind:'escalation',goal:'x',superagent:'lookout',reason:'Over to the owner.'}),
    event({id:'e3',kind:'needs-owner',goal:'b',reason:'An Orchestrator planning reply is needed.'})]}).join('\n');
  assert.match(problems,/open needs-owner for a delivered goal \(#50\): e1/);
  assert.match(problems,/escalation returned to its raiser \(#59\): e2/);
  assert.match(problems,/hold event outlives its question \(#38\): e3/);
  // A stale start grant notice names the delivered goal that changed the checks; handled events and endings are fine.
  assert.deepEqual(check({view:delivered,events:[
    event({kind:'escalation',goal:'a',grantHolder:'lookout',reason:'The start grant for lookout is now stale.'}),
    event({id:'e2',kind:'goal-ended',goal:'a',state:'delivered'}),
    event({id:'e3',kind:'needs-owner',goal:'a'},{status:'handled'})]}),[]);
});

test('#57, #61: a need that returns unchanged after its own way out is a loop; a need that went away is forgotten',()=>{
  const ledger=new ExitLedger(),held=need();
  const shown=view({needsYou:[goal('a',{needsYou:true,needs:[held]})]});
  ledger.took('a',held,'Re-check');
  assert.match(ledger.loops(shown).join('\n'),/exit loop \(#57, #61\): a .* still needs "Final review could not run\." after Re-check/);
  ledger.settle(view({history:[goal('a',{state:'delivered'})]}));
  assert.deepEqual(ledger.loops(shown),[],'a later hold with the same text is a new hold');
});

test('live run: a planning question asked again after more identical answers than the limit is a loop; the limit itself escalates',()=>{
  const round=(question:string,answer:string)=>[{role:'user',content:answer},{role:'assistant',content:question}];
  const asked=(rounds:number)=>[{role:'user',content:'Add divide'},{role:'assistant',content:'Which ID?'},...Array.from({length:rounds},()=>round('Which ID?','It was delivered.')).flat()];
  assert.deepEqual(check({intakes:[{id:'a',project:'sample',messages:asked(3)}]}),[],'the third identical round hands the question to the owner');
  assert.match(check({intakes:[{id:'a',project:'sample',messages:asked(4)}]}).join('\n'),/planning loop \(live run\): a/);
});

// Round-3 review (L3): the live planner rewords its question every round, so only the answers repeat.
test('live run: a planning question reworded each round is still a loop once the same answer came back more often than the limit',()=>{
  const asked=(rounds:number,ready=false)=>({id:'a',project:'sample',ready,messages:[{role:'user',content:'Add divide'},{role:'assistant',content:'Which ID?',ownerPending:true},
    ...Array.from({length:rounds},(_,index)=>[{role:'user',content:'It was delivered.'},{role:'assistant',content:`Round ${index}: what is the job ID of subtract?`,ownerPending:true}]).flat()]});
  assert.deepEqual(check({intakes:[asked(3)]}),[],'the third identical answer hands the question to the owner');
  assert.match(check({intakes:[asked(4)]}).join('\n'),/planning loop \(live run\): a/);
  assert.deepEqual(check({intakes:[asked(4,true)]}),[],'a settled plan is not a loop');
});

test('live run 3: a settled plan nobody started and a go that reached no planning turn or admission are reported',()=>{
  const plan={id:'a',project:'sample',ready:true,start:false,pending:false,brief:{outcome:'Use JSON',acceptance:['It is JSON.'],dependencies:[]}};
  const waiting={...plan,messages:[{role:'assistant',content:'Plan settled; waiting for your go.',ownerPending:true}]};
  assert.deepEqual(check({intakes:[waiting]}),[]);
  assert.match(check({intakes:[{...plan,messages:[{role:'assistant',content:'Plan settled.',ownerPending:false}]}]}).join('\n'),/settled plan with no go and no hold/);
  const go={id:'a',project:'sample',ready:false,start:false,pending:false,messages:[{role:'assistant',content:'Ready?',ownerPending:true},{role:'user',content:'start'}]};
  assert.match(check({intakes:[go]}).join('\n'),/go given but no planning turn and no admission/);
  assert.deepEqual(check({intakes:[{...go,pending:true}]}),[]);
  assert.deepEqual(check({intakes:[{...go,temporalAdmission:{runId:'r'}}]}),[]);
});

test('live run: a goal that ended Blocked by an interrupted role with no hold is reported; a hold with a way out is not',()=>{
  const blocked=goal('a',{state:'blocked',step:'Blocked',reason:'The Developer ended interrupted with exit code unavailable, without a result; evidence: x'});
  assert.match(check({view:view({history:[blocked]})}).join('\n'),/ended Blocked by an interrupted role with no hold \(live run\)/);
  const unread=goal('c',{state:'blocked',step:'Blocked',reason:'Independent verifier did not complete successfully'});
  assert.match(check({view:view({history:[unread]})}).join('\n'),/ended Blocked by an interrupted role with no hold \(live run\)/);
  assert.deepEqual(check({view:view({history:[goal('b',{state:'blocked',reason:'Required check failed.'})]})}),[]);
  const held=goal('c',{state:'blocked',needsYou:true,needs:[need({suggestions:[{label:'Run the Developer again',action:'amend',primary:true}]})],
    reason:'The Developer was interrupted 3 times without a result.'});
  assert.deepEqual(check({view:view({needsYou:[held]})}),[]);
});

test('live run: a goal that stays at Checks starting for more than ten minutes is reported; a fresh one is not',()=>{
  const now=Date.parse('2026-12-16T12:00:00Z');
  const at=(minutes:number)=>new Date(now-minutes*60_000).toISOString();
  const report=(since:string,fields:Record<string,unknown>={})=>stuckStates({view:view({running:[goal('a',{step:'Checks starting',since,...fields})]}),store:store(),events:[],now}) as string[];
  assert.match(report(at(11)).join('\n'),/stuck at Checks starting \(live run\): a/);
  assert.deepEqual(report(at(2)),[]);
  assert.deepEqual(report(at(30),{step:'Integrating into main'}),[]);
  assert.deepEqual(report(at(30),{state:'delivered'}),[]);
});

test('#65, #66: a delivery warning needs a `crucible land` way out that Crucible accepts, and the audit and the dashboard must agree',()=>{
  const missing=(fields:Record<string,unknown>={})=>({kind:'delivery-missing',goal:'a',outcome:'outcome',
    line:'Delivery outcome for goal a is unconfirmed on the target branch or main for commit abc: it may have been squash-merged together with other changes. Record it with crucible land a <base>..<tip> --outcome outcome.',...fields});
  const shown=(step:string)=>view({history:[goal('a',{state:'stopped',outcomes:[{key:'outcome',step}]})]});
  const audit=(findings:unknown[],accepts:(goal:string,outcome:string)=>string|undefined=()=>undefined,recorded=()=>true)=>
    stuckStates({view:shown('Delivery not confirmed'),store:store(),events:[],audit:{findings,accepts,recorded}}) as string[];
  assert.deepEqual(audit([missing()]),[]);
  // #66: the audit calls a delivery missing that the dashboard confirms.
  assert.match((stuckStates({view:shown('Delivered to main (squash-merged)'),store:store(),events:[],
    audit:{findings:[missing()],accepts:()=>undefined,recorded:()=>true}}) as string[]).join('\n'),/audit and dashboard disagree \(#66\)/);
  // The dashboard warns and the audit says nothing.
  assert.match(audit([]).join('\n'),/dashboard warns "Delivery not confirmed" for outcome of a, the audit reports nothing/);
  assert.deepEqual(stuckStates({view:shown('Delivery not confirmed'),store:store(),events:[],audit:{findings:[],accepts:()=>undefined,recorded:()=>false}}),[]);
  // No command named, and a command Crucible refuses (#65).
  assert.match(audit([missing({line:'Delivery outcome for goal a has no matching change.'})]).join('\n'),/names no `crucible land` command/);
  assert.match(audit([missing()],()=>'No ticket matches this goal and outcome.').join('\n'),/way out is refused \(#65\).*No ticket matches/);
});
test('#67: a stale start grant names the owner route, the self-approval route under owner authority, and the owner-authority offer otherwise',()=>{
  const owner='the owner can re-approve with crucible superagent permissions lookout --grant start --project sample --state \'/s\'';
  const self='. lookout holds owner authority for sample, so it can also approve it itself from its connected chat: crucible superagent permissions lookout --grant start --project sample --reason "<why>" --as lookout --state \'/s\'';
  const offer='. Or the owner can grant lookout owner authority for sample (crucible superagent permissions lookout --grant owner --project sample)';
  const grant=(fix:string,fields:Record<string,unknown>={})=>({name:'lookout',project:'sample',fix,owner:false,...fields});
  assert.deepEqual(check({staleGrants:[grant(owner+offer),grant(owner+self,{owner:true})]}),[]);
  assert.match(check({staleGrants:[grant('ask someone'+offer)]}).join('\n'),/names no way out for the owner/);
  assert.match(check({staleGrants:[grant(owner,{owner:true})]}).join('\n'),/does not name the self-approval route \(#67\)/);
  assert.match(check({staleGrants:[grant(owner)]}).join('\n'),/does not say the owner can grant it \(#67\)/);
});
test('#71: a graph recorded as current at another commit than the worktree, a refresh nothing runs, a lease left behind and an overwritten startup receipt are reported',()=>{
  const head='b'.repeat(40),old='a'.repeat(40);
  const graph=(fields:Record<string,unknown>)=>({label:'developer-1',head,ended:true,runnerAlive:false,leaseLeft:false,startedReady:true,
    startup:{status:'indexed',commit:old},refresh:{status:'refreshed',head,graphCommit:head},...fields});
  const run=(fields:Record<string,unknown>)=>(stuckStates({view:view(),store:store(),events:[],graphs:[graph(fields)]}) as string[]).join('\n');
  assert.equal(run({}),'','a refreshed graph at the worktree commit is fine');
  assert.equal(run({refresh:{status:'failed',head,graphCommit:old,error:'Error: Codebase Memory budget exhausted'}}),'','a failed refresh that says so is honest about the older commit');
  assert.equal(run({refresh:{status:'running',head,graphCommit:old},ended:false,runnerAlive:true}),'','a refresh still running while the worker works is not stuck');
  assert.match(run({refresh:{status:'refreshed',head,graphCommit:old}}),/recorded as refreshed at aaaaaaaaaa but the worktree is at bbbbbbbbbb \(#71\)/);
  assert.match(run({refresh:undefined}),/recorded as ready at aaaaaaaaaa but the worktree is at bbbbbbbbbb and no refresh was recorded \(#71\)/);
  assert.match(run({refresh:{status:'running',head,graphCommit:old}}),/recorded as running but nothing runs it/);
  assert.match(run({refresh:{status:'failed',head,graphCommit:old}}),/failed with no recorded error/);
  assert.match(run({leaseLeft:true}),/lease left behind after the worker ended/);
  assert.match(run({startup:{status:'failed',reason:'Error: Codebase Memory budget exhausted'}}),/startup graph receipt says failed for a graph that was ready at startup/);
  assert.equal(run({startedReady:false,startup:{status:'failed',reason:'index failed'}}),'','a graph that never was ready may have a failed startup receipt');
});
test('health checks agree with reality: doctor must not fail the listener row for a reachable chat, verify-checks must not fail a check a delivery passes (#72, #74)',()=>{
  const row=(fields:Record<string,unknown>)=>({name:'Superagent listeners',required:true,ok:false,note:'Goals are running.',...fields});
  const run=(health:Record<string,unknown>)=>stuckStates({view:view(),store:store(),events:[],health}) as string[];
  // Doctor fails the row while the chat is connected and reachable.
  assert.match(run({doctor:{row:row({}),chats:['lookout']}}).join('\n'),/health checks disagree with reality \(#72\): doctor fails "Superagent listeners".*chat of lookout/);
  // It may fail when no chat is reachable, and it may pass when one is.
  assert.deepEqual(run({doctor:{row:row({}),chats:[]}}),[]);
  assert.deepEqual(run({doctor:{row:row({ok:true}),chats:['lookout']}}),[]);
  assert.deepEqual(run({doctor:{row:row({required:false}),chats:['lookout']}}),[]);
  // Verification reports a check failing that a delivery passed; a check no delivery passed may fail.
  assert.match(run({verify:{failing:['mutation'],passedInDelivery:['check','mutation']}}).join('\n'),
    /health checks disagree with reality \(#74\): setup status --verify-checks reports "mutation" failing, but a delivery passed it/);
  assert.deepEqual(run({verify:{failing:['mutation'],passedInDelivery:['check']}}),[]);
  assert.deepEqual(run({}),[]);
});

// A goal that keeps showing "Pausing." with no way out is a stuck state (#934): it flags after three checkpoints and a minute, not before.
test('the oracle reports a goal that stays at Pausing with no way out',()=>{
  const pausing=(ways:unknown[])=>({running:[{id:'g1',title:'Use JSON.',state:'waiting',step:'Pausing',needs:[{kind:'external-wait',summary:'Pausing.',suggestions:ways}]}],needsYou:[],drafts:[],history:[]});
  const ledger=new PausingLedger();
  assert.deepEqual([0,20_000,40_000].flatMap(at=>ledger.checkpoint(pausing([]),1_000+at)),[]);
  assert.match(ledger.checkpoint(pausing([]),61_000).join('\n'),/stuck at Pausing \(#934\)/);
  assert.deepEqual(ledger.checkpoint({...pausing([]),running:[]},62_000),[]);
  const later=new PausingLedger();
  assert.deepEqual([0,30_000,61_000,90_000].flatMap(at=>later.checkpoint(pausing([{label:'Cancel',action:'cancel'}]),at)),[]);
});

test('#1015: a cost budget wait is always under Needs you',()=>{
  const costHolds=[{id:'c1',goal:'a',reason:'Goal budget reached its limit.'}];
  const run=(shown:unknown)=>stuckStates({view:shown,store:store(),events:[],costHolds}) as string[];
  assert.match(run(view({running:[goal('a',{state:'running',step:'Verifier reviewing'})]})).join('\n'),/cost budget wait not under Needs you \(#1015\)/);
  const held=goal('a',{state:'waiting',needsYou:true,needs:[need({kind:'cost-budget'})]});
  assert.deepEqual(run(view({running:[held],needsYou:[held]})),[]);
});

test('#1018: a stale start grant notice closes once the grant is approved again',()=>{
  const events=[{event:{id:'e1',kind:'escalation',goal:'a',project:'sample',grantHolder:'lookout',reason:'Stale.'},status:'unhandled',registrations:[]}];
  const run=(staleGrants?:unknown[])=>stuckStates({view:view(),store:store(),events,staleGrants}) as string[];
  assert.match(run([]).join('\n'),/outlives the re-approval \(#1018\)/);
  assert.deepEqual(run(),[],'not judged when the caller did not read the grants');
});

test('#1196: a superagent\'s answer whose planning turn captured no CLI is reported',()=>{
  const answered=(fields:Record<string,unknown>)=>check({intakes:[{id:'a',project:'sample',messages:[{role:'user',content:'JSON.',superagentDecision:'k'}],...fields}]});
  assert.match(answered({}).join('\n'),/answer planned without a chosen CLI \(#1196\): a/);
  assert.deepEqual(answered({temporalBackend:null}),[]);
});
