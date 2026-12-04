import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {announceBlockedTicket,openTickets,settleTicket,settleObservedTickets} from '../src/tickets.ts';
import type {Project} from '../src/project.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {nextIssue} from '../src/issues.ts';

function fixture(tracker?:Project['tracker'],remote?:string){
  const root=mkdtempSync(join(tmpdir(),'hf-tickets-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  if(remote)execFileSync('git',['remote','add','origin',remote],{cwd:repo,windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  const project:Project={id:'p',repo,target:'main',checks:[],...(tracker?{tracker}:{})};store.registerProject(project);
  const tools=fakeTrackerTools(root);
  return {root,repo,store,project,...tools};
}

function settledIntake(store:FactoryStore,changes:Parameters<FactoryStore['updateIntake']>[2]){
  const intake=store.createIntake('p','Month totals look wrong across years');
  return store.updateIntake(intake.id,intake.revision,{pending:false,ready:true,notes:'Root cause: grouping by month only.',...changes});
}

test('a settled brief becomes one ticket before dispatch and is bound to its outcome once',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Group report totals by year and month',acceptance:['A file spanning two years shows separate month totals'],dependencies:[],
      ticket:{title:'Report month totals merge different years',body:'Reproduction: two Januaries.\nRoot cause: grouping by month only.'}}});
    const opened=await openTickets(store,intake.id,{env});
    assert.equal(opened.notice,undefined);
    assert.deepEqual(opened.tickets.map(item=>({outcome:item.outcome,url:item.ticket?.url,created:item.created})),
      [{outcome:'outcome',url:'https://github.com/acme/widgets/issues/41',created:true}]);
    const create=calls()[0]!;
    assert.equal(create.args[create.args.indexOf('--title')+1],'Report month totals merge different years');
    assert.match(create.stdin,/Reproduction: two Januaries\.\nRoot cause/);
    assert.match(create.stdin,/## Acceptance\n- \[ \] A file spanning two years shows separate month totals/);
    assert.match(create.stdin,/closes this ticket when the outcome is delivered/);
    assert.deepEqual(store.tickets(intake.id),opened.tickets);
    const again=await openTickets(store,intake.id,{env});
    assert.equal(calls().length,1,'Delegation retries reuse the bound ticket');assert.deepEqual(again.tickets,opened.tickets);
  }finally{store.close();}
});

test('a plan gets one ticket per outcome in dependency order, linking prerequisites',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export and email reports',acceptance:['CSV export works','Report email attaches the CSV'],dependencies:[]},
      plan:[{key:'email',outcome:'Email the report with the CSV attached',acceptance:['Email attaches CSV'],covers:[1],dependencies:['export'],changesDecision:[2]},
        {key:'export',outcome:'Export the report as CSV',acceptance:['CSV has totals'],covers:[0],dependencies:[]}]});
    const {tickets}=await openTickets(store,intake.id,{env});
    assert.deepEqual(tickets.map(item=>[item.outcome,item.ticket?.url]),
      [['export','https://github.com/acme/widgets/issues/41'],['email','https://github.com/acme/widgets/issues/42']]);
    assert.equal(calls()[0]!.args[calls()[0]!.args.indexOf('--title')+1],'Export the report as CSV');
    assert.match(calls()[1]!.stdin,/Depends on: https:\/\/github\.com\/acme\/widgets\/issues\/41/);
    assert.match(calls()[1]!.stdin,/Changes recorded architecture decision: invariant 2\./,'a decision change is visible on its ticket');
    assert.doesNotMatch(calls()[0]!.stdin,/Changes recorded architecture decision/);
  }finally{store.close();}
});

test('an existing ticket from the human or a read issue source is bound instead of creating one',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const named=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[],ticket:{ref:'#7'}}});
    assert.deepEqual((await openTickets(store,named.id,{env})).tickets.map(item=>[item.ticket?.url,item.created,item.title]),
      [['https://github.com/acme/widgets/issues/7',false,'Existing']],'an existing ticket keeps its own title, as status and the dashboard show it');
    const sourced=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]},
      sources:[{url:'https://github.com/acme/widgets/issues/9',message:0,status:'read',observedAt:'now',invocation:'i',directory:root,title:'Totals'}]});
    assert.deepEqual((await openTickets(store,sourced.id,{env})).tickets.map(item=>item.ticket?.url),['https://github.com/acme/widgets/issues/9']);
    assert.equal(calls().filter(call=>call.args.includes('create')).length,0,'No duplicate ticket is filed for work that already has one');
  }finally{store.close();}
});

for(const {tracker,original,alternate,other} of [
  {tracker:{type:'github',repo:'acme/widgets'} as const,original:'https://github.com/acme/widgets/issues/7',
    alternate:'https://api.github.com/repos/ACME/WIDGETS/issues/7',other:'https://github.com/acme/other/issues/7'},
  {tracker:{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'} as const,
    original:'https://dev.azure.com/acme/Shop/_workitems/edit/7',
    alternate:'https://acme.visualstudio.com/Shop/_workitems/edit/7?fullScreen=true',
    other:'https://other.visualstudio.com/Shop/_workitems/edit/7'},
])test(`continuation compares ${tracker.type} identities and respects settlement of the same ticket`,async()=>{
  const {store,env,calls,project}=fixture(tracker);
  try{
    const parent=settledIntake(store,{brief:{outcome:'Parent goal',acceptance:['Parent change'],dependencies:[],ticket:{ref:original}}});
    const binding={intake:parent.id,outcome:'outcome',title:'Parent ticket',ticket:{tracker:tracker.type,id:'7',url:original}};
    store.claimTicket(binding);
    const linked=store.createIntake('p',`Continue with ${alternate} and ${other}.`,{project});
    const continuation={...linked,continuationOf:parent.id,continuationMessageIndex:0,
      brief:{outcome:'Next goal',acceptance:['Next change'],dependencies:[],ticket:{ref:original}}};
    assert.throws(()=>store.assertContinuationScope({...continuation,
      brief:{...continuation.brief,ticket:{ref:alternate}}}),/already assigned/);
    const distinct={...continuation,brief:{...continuation.brief,ticket:{ref:other}}};
    if(tracker.type==='github')assert.doesNotThrow(()=>store.assertContinuationScope(distinct));
    else {
      const local=store.updateIntake(linked.id,linked.revision,{continuationOf:parent.id,continuationMessageIndex:0,
        ready:true,pending:false,brief:distinct.brief});
      assert.match((await openTickets(store,local.id,{env})).tickets[0]?.reason??'',/not an? azure-devops issue or work item/);
    }
    store.saveTicket({...binding,ticket:{...binding.ticket,url:alternate}});
    const closed=await settleTicket(store,parent.id,'outcome',{outcome:'Delivered',commit:'abc1234'},{env});
    assert.equal(closed?.settlement?.closed,true);
    const close=calls().at(-1)!.args;
    if(tracker.type==='github')assert.equal(close[2]?.toLowerCase(),original);
    else assert.equal(close[close.indexOf('--id')+1],'7');
    assert.doesNotThrow(()=>store.assertContinuationScope(continuation));
  }finally{store.close();}
});

test('a continuation cannot rebind the parent Azure work item after the configured project changes',async()=>{
  const tracker={type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Former'};
  const {store,env,project,calls}=fixture(tracker);
  try{
    const parent=settledIntake(store,{brief:{outcome:'Capture records',acceptance:['Records captured'],dependencies:[],ticket:{ref:'AB#7'}}});
    const opened=await openTickets(store,parent.id,{env});
    assert.equal(opened.tickets[0]?.ticket?.url,'https://dev.azure.com/acme/Former/_workitems/edit/7');
    store.registerProject({...project,tracker:{...tracker,project:'Current'}});
    const draft=store.createIntake('p','Continue with AB#7.');
    const linked=store.updateIntake(draft.id,draft.revision,{continuationOf:parent.id,continuationMessageIndex:0,
      ready:true,pending:false,brief:{outcome:'Export reporting',acceptance:['Reports exported'],dependencies:[],ticket:{ref:'AB#7'}}});

    const refused=await openTickets(store,linked.id,{env});
    assert.match(refused.notice??'',/already assigned/);
    assert.deepEqual(refused.tickets,[]);
    assert.equal((await settleTicket(store,parent.id,'outcome',{outcome:'Delivered'},{env}))?.settlement?.closed,true);
    const close=calls().at(-1)!.args;
    assert.equal(close[close.indexOf('--org')+1],tracker.organization);
    assert.equal(close[close.indexOf('--id')+1],'7');
    assert.doesNotThrow(()=>store.assertContinuationScope(linked));
  }finally{store.close();}
});

test('a failed blocked notice can be retried once without duplicate comments',async t=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[],ticket:{ref:'#7'}}});
  try{
    await openTickets(store,intake.id,{env});
    for(const key of ['GH_EXECUTABLE','FAKE_TRACKER_LOG','FAKE_TRACKER_FAIL']){
      const previous=process.env[key];
      t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
    }
    process.env.GH_EXECUTABLE=env.GH_EXECUTABLE;
    process.env.FAKE_TRACKER_LOG=env.FAKE_TRACKER_LOG;
    const announce=()=>announceBlockedTicket(store,intake.id,'outcome','run/H1','The check failed.');
    const comments=()=>calls().filter(call=>call.args[1]==='comment');
    process.env.FAKE_TRACKER_FAIL='Tracker unavailable';
    await announce();
    assert.equal(comments().length,1,'the first attempt reached the failing tracker');
    delete process.env.FAKE_TRACKER_FAIL;
    await Promise.all([announce(),announce()]);
    await announce();
    assert.equal(comments().length,2,'one failed attempt and one successful post');
  }finally{store.close();}
});

test('a continuation can bind the GitHub issue named by an explicit issue-comment link',async()=>{
  const {store,env,project,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const parent=settledIntake(store,{brief:{outcome:'Parent goal',acceptance:['Parent change'],dependencies:[]}});
    const url='https://github.com/acme/widgets/issues/9';
    const draft=store.createIntake('p',`Continue with ${url}#issuecomment-171.`,{project});
    const request=nextIssue(draft)!;
    assert.equal(request.url,url,'intake reads the issue with the fragment removed');
    const linked=store.updateIntake(draft.id,draft.revision,{continuationOf:parent.id,continuationMessageIndex:0,
      ready:true,pending:false,brief:{outcome:'Next goal',acceptance:['Next change'],dependencies:[]},
      sources:[{...request,status:'read',observedAt:'now',invocation:'i',directory:root}]});
    assert.equal((await openTickets(store,linked.id,{env})).tickets[0]?.ticket?.url,url);
  }finally{store.close();}
});

test('an unavailable tracker never blocks delegation: the reason is recorded and told once, the brief stays local',async()=>{
  const failing=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(failing.store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
    const opened=await openTickets(failing.store,intake.id,{env:{...failing.env,FAKE_TRACKER_FAIL:'gh auth login required'}});
    assert.equal(opened.tickets[0]!.ticket,undefined);assert.equal(opened.tickets[0]!.reason,'GitHub CLI is not signed in; run gh auth login.');
    assert.match(opened.notice!,/No ticket was created.*GitHub CLI is not signed in; run gh auth login\. The brief stays local and delivery continues\./);
    const again=await openTickets(failing.store,intake.id,{env:failing.env});
    assert.equal(again.notice,undefined,'The human is told once');assert.equal(again.tickets[0]!.ticket,undefined);
  }finally{failing.store.close();}
  const local=fixture(undefined,'https://gitlab.example.com/acme/widgets.git');
  try{
    const intake=settledIntake(local.store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
    const opened=await openTickets(local.store,intake.id,{env:local.env});
    assert.equal(opened.notice,undefined,'Without a tracker the brief stays local as before, without a warning');
    assert.match(opened.tickets[0]!.reason!,/No tracker/);assert.equal(local.calls().length,0);
  }finally{local.store.close();}
  const thrown=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(thrown.store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
    const opened=await openTickets(thrown.store,intake.id,{env:{...thrown.env,GH_EXECUTABLE:join(thrown.root,'missing','gh.exe')}});
    assert.match(opened.notice!,/GitHub CLI \(gh\) is not installed/);
  }finally{thrown.store.close();}
});

test('delivery comments the commit and closes the ticket; Blocked and Cancelled comment the reason and leave it open',async()=>{
  const {store,env,calls}=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export and email',acceptance:['a','b','c'],dependencies:[]},
      plan:[{key:'a',outcome:'Outcome A',acceptance:['a'],covers:[0],dependencies:[]},{key:'b',outcome:'Outcome B',acceptance:['b'],covers:[1],dependencies:[]},
        {key:'c',outcome:'Outcome C',acceptance:['c'],covers:[2],dependencies:[]}]});
    await openTickets(store,intake.id,{env});
    const before=calls().length;
    const delivered=await settleTicket(store,intake.id,'a',{outcome:'Delivered',commit:'abc1234',notes:['Over budget: fast checks 3 min 10 s (budget 2 min).']},{env});
    assert.equal(delivered?.settlement?.closed,true);
    assert.ok(!calls().slice(before).some(call=>call.args.includes('--fields')),'a ticket-level verdict leaves acceptance unchanged');
    const close=calls().slice(before).find(call=>call.args.includes('--state'))!.args;
    assert.equal(close[close.indexOf('--state')+1],'Done');
    assert.match(close[close.indexOf('--discussion')+1]!,/Delivered by Crucible in commit abc1234 on `main`[\s\S]*Warnings \(not blocking\):(\n|<br>)- Over budget: fast checks 3 min 10 s \(budget 2 min\)\./,'a budget warning reaches the ticket and still closes it');
    await settleTicket(store,intake.id,'a',{outcome:'Delivered',commit:'abc1234'},{env});
    assert.equal(calls().length,before+1,'Settlement is recorded once');
    const blocked=await settleTicket(store,intake.id,'b',{outcome:'Blocked',reason:'npm test failed twice'},{env});
    assert.equal(blocked?.settlement?.closed,false);
    const comment=calls().at(-1)!.args;assert.equal(comment.includes('--state'),false);
    assert.match(comment[comment.indexOf('--discussion')+1]!,/Blocked.*npm test failed twice.*stays open/);
    const observed=await settleObservedTickets(store,intake.id,{status:'CANCELLED'},{env});
    assert.deepEqual(observed.map(item=>[item.outcome,item.settlement?.outcome]),[['a','Delivered'],['b','Blocked'],['c','Cancelled']]);
    assert.match(calls().at(-1)!.args.join(' '),/cancelled/i);
  }finally{store.close();}
});

test('observed goal receipts settle tickets the delivery activity did not, and a failing close never throws',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const failed=await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:[{key:'outcome',status:'Delivered'}]},
      {env:{...env,FAKE_TRACKER_FAIL:'HTTP 502'}});
    assert.equal(failed[0]!.settlement?.closed,false);assert.match(failed[0]!.settlement!.error!,/HTTP 502/);
    const count=calls().length;
    await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:[{key:'outcome',status:'Delivered'}]},{env});
    assert.equal(calls().length,count,'A recorded failure is not retried on every status read');
    const running=settledIntake(store,{brief:{outcome:'Other',acceptance:['x'],dependencies:[]}});
    await openTickets(store,running.id,{env});
    assert.deepEqual((await settleObservedTickets(store,running.id,{status:'RUNNING'},{env})).map(item=>item.settlement),[undefined]);
  }finally{store.close();}
});

test('a ticket that never started because a prerequisite stopped says so and names the stopped ticket, not Blocked',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Registry data path',acceptance:['a','b','c'],dependencies:[]},
      plan:[{key:'registry',outcome:'Registry adapter',acceptance:['a'],covers:[0],dependencies:[]},{key:'coverage',outcome:'Coverage',acceptance:['b'],covers:[1],dependencies:['registry']},
        {key:'report',outcome:'Report',acceptance:['c'],covers:[2],dependencies:['coverage']}]});
    await openTickets(store,intake.id,{env});
    const rule='Architecture invariant 3 ("**Availability controls every decision.** Every decision pins a dataset version.") is violated. Evidence: replay backdates a value.';
    const before=calls().length;
    const reason=rule+' (Stopped after 5 repair rounds)';
    const observed={status:'COMPLETED',outcomeReceipts:[{key:'registry',status:'Blocked',reason,
      waiting:{reason,resumeCondition:'The owner response window expired. Start a new attempt on this ticket when its blocker is resolved.'}},
      {key:'coverage',status:'Blocked',blockedBy:['registry'],reason:'Waits for registry, which is blocked: '+rule},
      {key:'report',status:'Blocked',blockedBy:['coverage'],reason:'Waits for coverage, which is blocked: Waits for registry, which is blocked: '+rule}]};
    await settleObservedTickets(store,intake.id,observed,{env});
    await settleObservedTickets(store,intake.id,observed,{env});
    const comments=calls().slice(before).map(call=>call.args.includes('--body')?call.args[call.args.indexOf('--body')+1]!:call.stdin??'');
    assert.equal(comments.length,3);
    assert.match(comments[0]!,/^Crucible stopped this outcome \(Blocked\)/);
    assert.match(comments[0]!,/expired waiting for the owner[\s\S]*Run again/);
    assert.equal(store.tickets(intake.id).find(item=>item.outcome==='registry')?.settlement?.reason,reason);
    for(const comment of comments.slice(1)){
      assert.match(comment,/^Not started: this ticket waits for #41, which Crucible stopped \(Invariant 3 \(Availability controls every decision\) violated: replay backdates a value\. \(Stopped after 5 repair rounds\)\)\. Nothing is wrong with this ticket; it stays open\.$/);
      assert.doesNotMatch(comment,/\*\*|Blocked\)/);
    }
    assert.ok(calls().slice(before).every(call=>!call.args.includes('close')),'every ticket stays open');
  }finally{store.close();}
});

test('delivery checks only an exact acceptance list, using per-criterion results',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Show budgets',acceptance:['Budgets shown','Invalid file exits 1'],dependencies:[],ticket:{title:'Budgets',body:'Spec.'}}});
    await openTickets(store,intake.id,{env});
    const created=readFileSync(join(root,'calls.jsonl.body'),'utf8');
    assert.match(created,/<!-- crucible:acceptance -->\n## Acceptance\n- \[ \] Budgets shown\n- \[ \] Invalid file exits 1\n<!-- \/crucible:acceptance -->/);
    writeFileSync(join(root,'calls.jsonl.body'),'Human note: - [ ] my own box\n\n'+created);
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',commit:'abc',met:[true,false]},{env});
    const body=readFileSync(join(root,'calls.jsonl.body'),'utf8');
    assert.match(body,/- \[x\] Budgets shown\n- \[ \] Invalid file exits 1/,'ticked by position from the verdict');
    assert.match(body,/^Human note: - \[ \] my own box/,'text a human added is untouched');
    assert.ok(calls().some(call=>call.args[1]==='edit'));
    const comment=calls().find(call=>call.args[1]==='comment')!;
    assert.doesNotMatch(comment.stdin,/Acceptance, as the independent review/,'the ticked body needs no list in the comment');

    const passOnly=settledIntake(store,{brief:{outcome:'Other',acceptance:['A','B'],dependencies:[],ticket:{title:'Other',body:'x'}}});
    await openTickets(store,passOnly.id,{env});
    writeFileSync(join(root,'calls.jsonl.body'),'The body was rewritten by a person.');
    await settleTicket(store,passOnly.id,'outcome',{outcome:'Delivered',commit:'def'},{env});
    assert.equal(readFileSync(join(root,'calls.jsonl.body'),'utf8'),'The body was rewritten by a person.','an edited body is left alone');
    assert.match(calls().filter(call=>call.args[1]==='comment').at(-1)!.stdin,/Acceptance, as the independent review confirmed it:\n- \[x\] A\n- \[x\] B/,'a pass without detail met everything; the list goes in the comment');

    const human=settledIntake(store,{brief:{outcome:'Fix',acceptance:['Fixed','Also fixed'],dependencies:[],ticket:{ref:'#7'}}});
    const original='Owner introduction.\r\n\r\n## Acceptance\r\n* [ ] Fixed\r\n- [ ] Also fixed\r\n\r\n## Follow-ups\r\n- [ ] Later\r\n';
    writeFileSync(join(root,'calls.jsonl.body'),original);
    await openTickets(store,human.id,{env});
    await settleTicket(store,human.id,'outcome',{outcome:'Delivered',commit:'123',met:[true,false]},{env});
    assert.equal(readFileSync(join(root,'calls.jsonl.body'),'utf8'),original);
    assert.deepEqual(calls().slice(-2).map(call=>call.args[1]),['comment','close']);

    const inexact=settledIntake(store,{brief:{outcome:'Another fix',acceptance:['Fixed','Also fixed'],dependencies:[],ticket:{ref:'#8'}}});
    const reordered=original.replace('* [ ] Fixed\r\n- [ ] Also fixed','* [ ] Also fixed\r\n- [ ] Fixed');
    writeFileSync(join(root,'calls.jsonl.body'),reordered);
    await openTickets(store,inexact.id,{env});
    const edits=calls().filter(call=>call.args[1]==='edit').length;
    await settleTicket(store,inexact.id,'outcome',{outcome:'Delivered',commit:'456',met:[true,false]},{env});
    assert.equal(calls().filter(call=>call.args[1]==='edit').length,edits);
    assert.equal(readFileSync(join(root,'calls.jsonl.body'),'utf8'),reordered);
    assert.match(calls().filter(call=>call.args[1]==='comment').at(-1)!.stdin,/- \[x\] Fixed\n- \[ \] Also fixed/);

    const blocked=settledIntake(store,{brief:{outcome:'Blocked one',acceptance:['C1','C2'],dependencies:[],ticket:{title:'B',body:'x'}}});
    await openTickets(store,blocked.id,{env});
    await settleTicket(store,blocked.id,'outcome',{outcome:'Blocked',reason:'the Verifier rejected it',met:[true,false]},{env});
    assert.match(calls().filter(call=>call.args[1]==='comment').at(-1)!.stdin,/Not met in the last review:\n- C2/);
  }finally{store.close();}
});

test('GitHub keeps an owner edit made after the delivery read and comments the review results',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['Export CSV'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},
      {env:{...env,FAKE_TRACKER_OWNER_EDIT:'Owner saved this while delivery was settling.'}});
    assert.match(readFileSync(join(root,'calls.jsonl.body'),'utf8'),/^Owner saved this/);
    assert.ok(!calls().some(call=>call.args[1]==='edit'));
    assert.match(calls().find(call=>call.args[1]==='comment')!.stdin,/- \[x\] Export CSV/);
  }finally{store.close();}
});

for(const [label,body] of [
  ['Follow-ups',()=> '## Follow-ups\n- [ ] Export CSV'],
  ['a managed block inside a fence',(body:string)=>'\x60\x60\x60md\n'+body+'\n\x60\x60\x60'],
  ['a continuation edited by the owner',(body:string)=>body.replace('- [ ] Export CSV','- [ ] Export CSV\n  with signed rows')],
] as const)test('GitHub leaves '+label+' alone',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['Export CSV'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const file=join(root,'calls.jsonl.body');
    const original=body(readFileSync(file,'utf8'));
    writeFileSync(file,original);
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},{env});
    assert.equal(readFileSync(file,'utf8'),original);
    assert.match(calls().find(call=>call.args[1]==='comment')!.stdin,/- \[x\] Export CSV/);
  }finally{store.close();}
});

for(const met of [undefined,[true]])test('Azure preserves owner acceptance '+(met?'with':'without')+' criterion results',async()=>{
  const {store,env,calls,root}=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['Export CSV'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const file=join(root,'calls.jsonl.acceptance'),original='<p>Owner requires signed rows</p>';
    writeFileSync(file,original);
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met},{env});
    assert.equal(readFileSync(file,'utf8'),original);
    assert.match(calls().find(call=>call.args.includes('--state'))!.args.join(' '),/Export CSV/);
  }finally{store.close();}
});

test('Azure DevOps shows acceptance results in the Acceptance Criteria field, or in the comment when the type has none',async()=>{
  const {store,env,calls}=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Show budgets',acceptance:['Budgets shown','Exit 1'],dependencies:[],ticket:{title:'Budgets',body:'Spec.'}}});
    await openTickets(store,intake.id,{env});
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',commit:'abc',met:[true,true]},{env});
    const field=calls().find(call=>call.args[2]==='update'&&call.args.includes('--fields'))!;
    assert.match(field.args[field.args.indexOf('--fields')+1]!,/^Microsoft\.VSTS\.Common\.AcceptanceCriteria=<ul><li>&#9745; Budgets shown<\/li><li>&#9745; Exit 1<\/li><\/ul>$/);
    const local=settledIntake(store,{brief:{outcome:'Show totals',acceptance:['Totals shown'],dependencies:[]}});
    const unavailable={...env,FAKE_AZ_NO_ACCEPTANCE:'1'};
    assert.ok((await openTickets(store,local.id,{env:unavailable})).tickets[0]?.ticket);
    const before=calls().length;
    await settleTicket(store,local.id,'outcome',{outcome:'Delivered',met:[true]},{env:unavailable});
    assert.equal(calls().length,before+1);
    assert.match(calls().at(-1)!.args.join(' '),/Acceptance, as the independent review confirmed it.*Totals shown/);
  }finally{store.close();}
});

test('a narrowed ticket only ticks criteria retained by the owner and names the decision in the delivery comment',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const acceptance=['CSV works','JSON works','HTML works'];
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance,dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const original=readFileSync(join(root,'calls.jsonl.body'),'utf8');
    const text='Settled by the owner: narrow this ticket to "CSV export".\nThis ticket\'s acceptance is now:\n- CSV works\n- JSON summaries work\nThe remainder is a separate ticket ("HTML export") with its own acceptance.';
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true,true],
      acceptance:[...acceptance,text],decisions:[{id:'D-01234567',kind:'narrow',title:'CSV export',text,
        by:'owner',at:'2026-12-01T19:40:00Z',status:'active'}]},{env});
    assert.equal(readFileSync(join(root,'calls.jsonl.body'),'utf8'),original.replace('- [ ] CSV works','- [x] CSV works'));
    const comment=calls().find(call=>call.args[1]==='comment')!.stdin;
    assert.match(comment,/JSON works.*owner decision.*CSV export/);
    assert.match(comment,/HTML works.*owner decision.*CSV export/);
  }finally{store.close();}
});

test('a delivered ticket never shows a factory obligation as unmet',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    // Only a criterion the plan validator tagged is marked done by the factory; text alone never marks one.
    const acceptance=['Report lists funds','Deliver to main before starting another ticket.','Nothing else starts until the journal is flushed'];
    const intake=settledIntake(store,{brief:{outcome:'Ship #18',acceptance,dependencies:[]},
      plan:[{key:'a',outcome:'Ship #18',acceptance,covers:[0,1,2],dependencies:[],factoryObligations:[1],ticket:{title:'Ship',body:'x'}}]});
    await openTickets(store,intake.id,{env});
    writeFileSync(join(root,'calls.jsonl.body'),'The body was rewritten by a person.');
    await settleTicket(store,intake.id,'a',{outcome:'Delivered',commit:'abc',met:[true,false,false]},{env});
    const comment=calls().filter(call=>call.args[1]==='comment').at(-1)!.stdin;
    assert.match(comment,/- \[x\] Report lists funds\n- \[x\] Deliver to main before starting another ticket\. \(done by Crucible at delivery\)/);
    assert.match(comment,/- \[ \] Nothing else starts until the journal is flushed/,'an untagged criterion keeps the review result');
    const untagged=settledIntake(store,{brief:{outcome:'Other',acceptance:['Deliver to main before starting another ticket.'],dependencies:[],ticket:{title:'Other',body:'x'}}});
    await openTickets(store,untagged.id,{env});
    writeFileSync(join(root,'calls.jsonl.body'),'The body was rewritten by a person.');
    await settleTicket(store,untagged.id,'outcome',{outcome:'Delivered',commit:'def',met:[false]},{env});
    assert.match(calls().filter(call=>call.args[1]==='comment').at(-1)!.stdin,/- \[ \] Deliver to main before starting another ticket\./,'no text match marks a criterion met');
  }finally{store.close();}
});

test('a rerun of an existing ticket binds that ticket even when the planner opened none, never a new one',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const created=store.createIntake('p','Deliver the existing ticket https://github.com/acme/widgets/issues/33 again (ticket ref https://github.com/acme/widgets/issues/33).');
    const intake=store.updateIntake(created.id,created.revision,{pending:false,ready:true,notes:'Rerun.',
      brief:{outcome:'Group report totals by year and month',acceptance:['Separate month totals'],dependencies:[],ticket:{title:'A new title',body:'New body'}}});
    const opened=await openTickets(store,intake.id,{env});
    assert.equal(opened.tickets[0]!.ticket?.url,'https://github.com/acme/widgets/issues/33');
    assert.equal(opened.tickets[0]!.created,false);
    assert.ok(!calls().some(call=>call.args.includes('create')),'no new ticket was opened');
  }finally{store.close();}
});
