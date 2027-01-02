import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {questionSamples} from './owner-question-samples.ts';
import {blockedComment} from '../src/work/blocked-comment.ts';
import {announceBlockedTicket,claimPlanTickets,commentTicketDecision,completeRequestedItems,openTickets,planTicketHolder,requestTicketHolder,settleTicket,settleObservedTickets,takenTicketsQuestion,ticketView} from '../src/work/tickets.ts';
import type {Project} from '../src/project/project.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {nextIssue} from '../src/project/issues.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {bootstrapAcceptance} from '../src/temporal/root-assignment.ts';
import {acceptanceBodyHash,acceptanceSection} from '../src/checks/acceptance-checklist.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';
import {assertContinuationScope} from '../src/work/continuation-scope.ts';

function fixture(tracker?:Project['tracker'],remote?:string){
  const root=mkdtempSync(join(tmpdir(),'hf-tickets-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  if(remote)execFileSync('git',['remote','add','origin',remote],{cwd:repo,windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  const project:Project={id:'p',repo,target:'main',checks:[],...(tracker?{tracker}:{})};store.registerProject(project);
  const tools=fakeTrackerTools(root);
  if(tracker?.type==='azure-devops')Object.assign(tools.env,{FAKE_AZ_PROJECT:tracker.project});
  return {root,repo,store,project,...tools};
}

function settledIntake(store:FactoryStore,changes:Parameters<FactoryStore['updateIntake']>[2]){
  const intake=store.createIntake('p','Month totals look wrong across years');
  return store.updateIntake(intake.id,intake.revision,{pending:false,ready:true,notes:'Root cause: grouping by month only.',...changes});
}

test('planning registers the managed checklist and delivery ticks it after a fenced example',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const acceptance=['CSV includes a header','JSON includes a version'];
    const example=['Example:','','~~~text','## Acceptance','- [ ] CSV includes a header','<example>','~~~'].join('\n');
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance,dependencies:[]},
      plan:[{key:'export',outcome:'Export reports',acceptance,covers:[0,1],dependencies:[],ticket:{title:'Export',body:example}}]});
    await openTickets(store,intake.id,{env});
    const binding=store.tickets(intake.id)[0]!;
    assert.match(binding.acceptanceHash??'',/^[a-f0-9]{64}$/,'planning recorded the original body');
    assert.equal(binding.acceptanceOffset,example.length+2);
    const file=join(root,'calls.jsonl.body'),body=readFileSync(file,'utf8').replace('- [ ] JSON includes a version','- [X] JSON includes a version');
    writeFileSync(file,body);
    await settleTicket(store,intake.id,'export',{outcome:'Delivered',commit:'abc1234',acceptance,met:[true,true]},{env});
    assert.equal(readFileSync(file,'utf8'),body.replace('## Acceptance\n- [ ] CSV includes a header\n- [X] JSON includes a version',
      '## Acceptance\n- [x] CSV includes a header\n- [X] JSON includes a version'));
    assert.deepEqual(calls().slice(-4).map(call=>call.args[1]),['edit','view','comment','close']);
  }finally{store.close();}
});

for(const tracker of [{type:'github',repo:'acme/widgets'},{type:'azure-devops',organization:'https://dev.azure.com/example',project:'Widgets'}] as const)
test(`no credential reaches a ticket on ${tracker.type}`,async()=>{
  const {store,env,calls}=fixture(tracker);
  const token=(letter:string)=>['gh','p_'].join('')+letter.repeat(36);
  try{
    // The second criterion only looks like a credential, and its box is ticked all the same.
    const acceptance=['CSV includes a header','Passes '+'case_name-'.repeat(4)+'abc'];
    const intake=settledIntake(store,{brief:{outcome:'Export',acceptance,dependencies:[],ticket:{title:'Export '+token('a'),body:'Seen: '+token('b')}}});
    await openTickets(store,intake.id,{env});
    await commentTicketDecision(store,intake.id,'outcome','Decided '+token('c'),{env});
    const settled=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',acceptance,met:[true,true],criteria:[{path:'a.ts:1',excerpt:'x',note:'printed '+token('d')}],notes:['warned '+token('e')]},{env});
    assert.equal(settled?.settlement?.closed,true);
    const sent=JSON.stringify(calls());
    for(const letter of 'abcde')assert.ok(!sent.includes(token(letter)),letter);
    assert.match(sent,/credential redacted/);
    assert.doesNotMatch(sent,/could not verify/);
    if(tracker.type==='github')assert.equal(settled?.settlement?.error,undefined);
  }finally{store.close();}
});

test('a ticket that an older version filed with its criteria unchanged is still ticked',async()=>{
  const {store,env,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const acceptance=['Passes '+'case_name-'.repeat(4)+'abc'];
    const intake=settledIntake(store,{brief:{outcome:'Export',acceptance,dependencies:[],ticket:{title:'Export',body:'Text'}}});
    await openTickets(store,intake.id,{env});
    const file=join(root,'calls.jsonl.body'),old=readFileSync(file,'utf8').replace('[credential redacted]','case_name-'.repeat(4)+'abc');
    writeFileSync(file,old);
    const binding=store.tickets(intake.id)[0]!;
    store.saveTicket({...binding,acceptanceHash:acceptanceBodyHash(old,binding.acceptanceOffset!)});
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',acceptance,met:[true]},{env});
    assert.equal(readFileSync(file,'utf8'),old.replace('- [ ]','- [x]'));
  }finally{store.close();}
});

test('delivery ticks the registered line after a list-nested fence with the same acceptance item',async()=>{
  const {store,env,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const acceptance=['Export CSV'];
    const example=['- ~~~md','  ## Acceptance','  - [ ] Export CSV','  ## Notes','  ~~~'].join('\n');
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance,dependencies:[],ticket:{title:'Export',body:example}}});
    await openTickets(store,intake.id,{env});
    const file=join(root,'calls.jsonl.body'),body=readFileSync(file,'utf8');
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},{env});
    const section=acceptanceSection(acceptance);
    assert.equal(readFileSync(file,'utf8'),body.replace(section,section.replace('- [ ]','- [x]')));
  }finally{store.close();}
});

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
    const count=calls().length,again=await openTickets(store,intake.id,{env});
    assert.equal(calls().length,count,'Delegation retries reuse the bound ticket');assert.deepEqual(again.tickets,opened.tickets);
  }finally{store.close();}
});

test('interrupted ticket claims and close attempts converge to one ticket and one comment over 20 runs',async t=>{
  for(let run=0;run<20;run++)await t.test(`run ${run+1}`,async()=>{
    const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
    try{
      const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
      const claim=t.mock.method(store,'claimTicket',(...args:Parameters<FactoryStore['claimTicket']>)=>{
        FactoryStore.prototype.claimTicket.call(store,...args);
        throw Error('Stopped after the ticket claim');
      });
      await openTickets(store,intake.id,{env});
      claim.mock.restore();
      assert.equal(calls().length,0);
      assert.equal(store.tickets(intake.id)[0]?.pending,true);

      const save=t.mock.method(store,'saveTicket',()=>{throw Error('Stopped after remote creation');});
      await openTickets(store,intake.id,{env});
      save.mock.restore();
      assert.equal(store.tickets(intake.id)[0]?.pending,true);
      const {tickets}=await openTickets(store,intake.id,{env});
      assert.equal(tickets[0]?.ticket?.id,'41');
      assert.match(tickets[0]?.acceptanceHash??'',/^[a-f0-9]{64}$/);

      const goal={status:'COMPLETED',outcomeReceipts:[{key:'outcome',status:'Delivered'}]};
      const settle=t.mock.method(store,'claimTicketSettlement',(...args:Parameters<FactoryStore['claimTicketSettlement']>)=>{
        FactoryStore.prototype.claimTicketSettlement.call(store,...args);
        throw Error('Stopped after the settlement claim');
      });
      await settleObservedTickets(store,intake.id,goal,{env});
      settle.mock.restore();
      assert.equal(store.tickets(intake.id)[0]?.settlement?.pending,true);
      assert.equal(calls().filter(call=>call.args[1]==='comment').length,0);

      const finish=t.mock.method(store,'finishTicketSettlement',(...args:Parameters<FactoryStore['finishTicketSettlement']>)=>{
        if(args[3]?.pending)FactoryStore.prototype.finishTicketSettlement.call(store,...args);
        else throw Error('Stopped after posting the comment');
      });
      const reject={...env,FAKE_TRACKER_REJECT_CLOSE:tickets[0]!.ticket!.url};
      await settleObservedTickets(store,intake.id,goal,{env:reject});
      finish.mock.restore();
      assert.equal(store.tickets(intake.id)[0]?.settlement?.pending,true);
      assert.equal(calls().filter(call=>call.args[1]==='comment').length,1);

      const failed=await settleObservedTickets(store,intake.id,goal,{env:reject});
      assert.equal(failed[0]?.settlement?.closed,false);
      assert.match(failed[0]?.settlement?.error??'',/close rejected/);
      const done=await settleObservedTickets(store,intake.id,goal,{env});
      assert.equal(done[0]?.settlement?.closed,true);
      assert.equal(done[0]?.settlement?.pending,undefined);
      assert.equal(calls().filter(call=>call.args[1]==='create').length,1);
      assert.equal(calls().filter(call=>call.args[1]==='comment').length,1);
      assert.equal(readFileSync(join(root,'calls.jsonl.closed'),'utf8'),tickets[0]?.ticket?.url);
    }finally{store.close();}
  });
});

test('a bootstrap check requirement added by the factory leaves the planned criteria eligible',async()=>{
  const {store,env,root,project}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const bootstrap={...project,bootstrap:true as const};
    store.registerProject(bootstrap);
    const acceptance=['CSV includes a header'];
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance,dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const verified=bootstrapAcceptance(bootstrap,acceptance);
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',acceptance:verified,met:[true,true]},{env});
    assert.match(readFileSync(join(root,'calls.jsonl.body'),'utf8'),/- \[x\] CSV includes a header/);
  }finally{store.close();}
});

test('a plan gets one ticket per outcome in dependency order, linking prerequisites',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export and email reports',acceptance:['CSV export works','Report email attaches the CSV'],dependencies:[]},
      plan:[{key:'email',outcome:'Email the report with the CSV attached',acceptance:['Email attaches CSV'],covers:[1],dependencies:['export'],changesDecision:[2]},
        {key:'export',outcome:'Export the report as CSV',acceptance:['CSV has totals'],covers:[0],dependencies:[],prototype:true}]});
    const {tickets}=await openTickets(store,intake.id,{env});
    assert.deepEqual(tickets.map(item=>[item.outcome,item.ticket?.url]),
      [['export','https://github.com/acme/widgets/issues/41'],['email','https://github.com/acme/widgets/issues/42']]);
    const creates=()=>calls().filter(call=>call.args[1]==='create');
    assert.equal(creates()[0]!.args[creates()[0]!.args.indexOf('--title')+1],'Export the report as CSV');
    assert.match(creates()[1]!.stdin,/Depends on: https:\/\/github\.com\/acme\/widgets\/issues\/41/);
    assert.match(creates()[1]!.stdin,/Changes recorded architecture decision: invariant 2\./,'a decision change is visible on its ticket');
    assert.doesNotMatch(creates()[0]!.stdin,/Changes recorded architecture decision/);
    const numbered=settledIntake(store,{brief:{outcome:'Use floats',acceptance:['Uses floats'],dependencies:[],changesDecision:[2],
      numberedRules:[{index:2,name:'**Amounts are integer cents.**'}]}});
    await openTickets(store,numbered.id,{env});
    assert.match(creates().at(-1)!.stdin,/invariant 2 \(Amounts are integer cents\.\)\. The delivery/,'the number alone can mean another rule later (#1048)');
    assert.match(creates()[0]!.stdin,/Throwaway prototype: build and run the prototype only in the assignment's artifactDirectory/,
      'a prototype ticket says its code stays off the target');
    assert.doesNotMatch(creates()[1]!.stdin,/Throwaway prototype/);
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
    assert.throws(()=>assertContinuationScope(store,{...continuation,
      brief:{...continuation.brief,ticket:{ref:alternate}}}),/already assigned/);
    const distinct={...continuation,brief:{...continuation.brief,ticket:{ref:other}}};
    if(tracker.type==='github')assert.doesNotThrow(()=>assertContinuationScope(store,distinct));
    else {
      const local=store.updateIntake(linked.id,linked.revision,{continuationOf:parent.id,continuationMessageIndex:0,
        ready:true,pending:false,brief:distinct.brief});
      assert.match((await openTickets(store,local.id,{env})).tickets[0]?.reason??'',/not an? azure-devops issue or work item/);
    }
    store.saveTicket({...binding,ticket:{...binding.ticket,url:alternate}});
    const closed=await settleTicket(store,parent.id,'outcome',{outcome:'Delivered',commit:'abc1234'},{env});
    assert.equal(closed?.settlement?.closed,true);
    const last=calls().at(-1)!,close=last.args;
    if(tracker.type==='github')assert.equal(close[2]?.toLowerCase(),original);
    else assert.equal(last.id,'7','the work item is updated through the REST route');
    assert.doesNotThrow(()=>assertContinuationScope(store,continuation));
  }finally{store.close();}
});

test('a continuation cannot rebind the parent Azure work item after the configured project changes',async()=>{
  const tracker={type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Former'};
  const {store,env,project,calls}=fixture(tracker);
  try{
    const parent=settledIntake(store,{temporalProject:project,
      brief:{outcome:'Capture records',acceptance:['Records captured'],dependencies:[],ticket:{ref:'AB#7'}}});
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
    const last=calls().at(-1)!,close=last.args;
    assert.equal(close[close.indexOf('--org')+1],tracker.organization);
    assert.equal(last.id,'7');
    assert.doesNotThrow(()=>assertContinuationScope(store,linked));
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

for(const type of ['github','azure-devops'] as const)test(`the comment on a blocked ticket names only what its hold offers (${type}, #1244)`,async t=>{
  const {store,env,calls}=fixture(type==='github'?{type,repo:'acme/widgets'}:{type,organization:'https://dev.azure.com/acme',project:'Shop'});
  const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
  try{
    await openTickets(store,intake.id,{env});
    for(const [key,value] of Object.entries(env)){
      const previous=process.env[key];
      if(previous===value)continue;
      t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
      process.env[key]=value;
    }
    const said=async(way?:'go-on'|'recheck'|'decide')=>{
      const before=calls().length;
      await announceBlockedTicket(store,intake.id,'outcome','run/'+way,'shelf-lint is missing.',way);
      return JSON.stringify(calls().slice(before));
    };
    assert.match(await said('go-on'),/shelf-lint is missing\..*Once that is solved, the answer is .*Go on.*the same work continues with the same acceptance/);
    assert.match(await said('recheck'),/Once the cause is gone, the answer is .*Re-check/);
    const decide=await said('decide');
    assert.match(decide,/The person whose Crucible works on this ticket answers in their chat\./);
    assert.doesNotMatch(decide,/Re-check|Go on/);
  }finally{store.close();}
});

// #1464: the comment was the first words of an internal reason, cut off, and said neither what to decide nor between what.
test('the comment of every kind of question is whole, names its choices and says who answers',()=>{
  const long='The report counts flights that were flown after the limit, and nobody said whether they belong to the month in which the part was removed or to the month in which it was flown. '.repeat(6);
  for(const [kind,{now}] of Object.entries(questionSamples)){
    const way=now.goOn?'go-on' as const:now.kind==='recheck'?'recheck' as const:'decide' as const;
    for(const said of [blockedComment(now.reason,way,now),blockedComment(now.reason,way),
      blockedComment(now.reason+' '+long,way,{...now,findings:[long,'A finding that was cut off in the mid…'],...(now.ask?{ask:{...now.ask,why:long}}:{})})]){
      for(const line of said.split('\n').filter(Boolean))assert.match(line,/[.:?”*]$|\(recommended\)$/,kind+': '+line);
      assert.doesNotMatch(said,/…|changesDecision|undefined|ownerHold/,kind);
      assert.match(said,/answers in their chat/,kind);
    }
    for(const {label} of now.ask?.suggestions??[])assert.ok(blockedComment(now.reason,way,now).includes('- **'+label+'**'),kind);
  }
  assert.match(blockedComment('The ticket says "All totals include tax..."'),/The ticket says "All totals include tax\.\.\."/,'a quote that ends in dots was not cut off');
  assert.match(blockedComment('The release check could not…'),/The release check could not…/,'better than no reason');
  const reason='The ticket does not define "ARCHITECTURE.md records that flights already flown are counted in full past a limit and block release" for Any acceptance wording or changesDecision entry that requires ARCHITECTURE.md to change on the delivery branch.';
  const cause={kind:'undefined-term' as const,term:'ARCHITECTURE.md records that flights already flown are counted in full past a limit and block release',
    inputClass:'Any acceptance wording or changesDecision entry that requires ARCHITECTURE.md to change on the delivery branch'};
  const title=/^\*\*The ticket does not say clearly enough what this means\. What is right\?\*\*\n\n/;
  assert.match(blockedComment(reason,'decide',{cause}),new RegExp(title.source+/“ARCHITECTURE\.md records [^”]*block release”\n\nIt matters for this: Any acceptance wording or approved rule change that requires ARCHITECTURE\.md to change on the delivery branch\.\n/.source));
  assert.equal(blockedComment(reason),blockedComment(reason,'decide',{cause}),'a question of before 1.6.0 had both only in its reason');
  // One of a release in between has the kind without them: its reason then stands as it is.
  assert.match(blockedComment(reason,'decide',{cause:{kind:'undefined-term'}}),new RegExp(title.source+/The ticket does not define "ARCHITECTURE/.source));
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

for(const tracker of [{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'},{type:'github',repo:'acme/widgets'}] as const)
test(`the closing comment lists what was chosen without asking, once and hard to undo first (${tracker.type})`,async()=>{
  const {store,env,calls}=fixture(tracker);
  try{
    const plan=['c','a','b'].map((key,index)=>({key,outcome:'Outcome '+key,acceptance:[key],covers:[index],dependencies:[]}));
    const intake=settledIntake(store,{choices:[{chose:'Names are sorted',undo:'easy'}],brief:{outcome:'Export',acceptance:['c','a','b'],dependencies:[]},plan});
    await openTickets(store,intake.id,{env});
    const comment=async(key:string,result:object)=>{
      const before=calls().length;
      const settled=await settleTicket(store,intake.id,key,{outcome:'Delivered',commit:'abc1234',...result},{env});
      return {settled,text:calls().slice(before).map(call=>(call.stdin??'')+(call.fields?.['System.History']??'')).join('').replace(/<\/?(?:p|ul|li)>/g,'')};
    };
    await settleTicket(store,intake.id,'c',{outcome:'Blocked',reason:'The service is gone.'},{env});
    const first=await comment('a',{checks:['unit'],notes:['Slow on large files'],choices:[{chose:'Saved as CSV.',rejected:'JSON',undo:'hard'},{chose:'names are sorted',undo:'easy'}]});
    assert.match(first.text,/Chosen for you, without asking[^]*Saved as CSV, instead of: JSON \(hard to undo later\)[^]*Names are sorted/);
    assert.match(first.text,/Chosen for you[^]*Warnings[^]*Required checks passed/,'the record of the proof comes after what somebody may want to change');
    assert.equal(first.text.match(/names are sorted/gi)?.length,1,'planning and the Developer named the same choice');
    assert.equal(first.settled?.settlement?.choices?.length,2,'the page and the superagent read them from the settlement');
    const joint=settledIntake(store,{choices:[{chose:'Dates are ISO',undo:'easy'}],brief:{outcome:'Export',acceptance:['a','b','c'],dependencies:[]},plan});
    await openTickets(store,joint.id,{env});
    const before=calls().length;
    await Promise.all(['a','b'].map(key=>settleTicket(store,joint.id,key,{outcome:'Delivered',commit:'abc1234'},{env})));
    assert.equal(calls().slice(before).filter(call=>((call.stdin??'')+(call.fields?.['System.History']??'')).includes('Dates are ISO')).length,1,'the tickets of a joint merge settle at once');
    const second=await comment('b',{});
    assert.match(second.text,/Delivered by Crucible/);
    assert.doesNotMatch(second.text,/Chosen for you/);
  }finally{store.close();}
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
    assert.ok(!calls().slice(before).some(call=>call.action==='acceptance'),'a ticket-level verdict leaves acceptance unchanged');
    const close=calls().slice(before).find(call=>call.fields?.['System.State'])!.fields!;
    assert.equal(close['System.State'],'Done');
    assert.match(close['System.History']!,/Delivered by Crucible in commit abc1234 on <code>main<\/code>[\s\S]*Warnings \(not blocking\):<\/p>\n<ul>\n<li>Over budget: fast checks 3 min 10 s \(budget 2 min\)\./,'a budget warning reaches the ticket and still closes it');
    const unchangedStore=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
    const again=settledIntake(unchangedStore.store,{brief:{outcome:'Export',acceptance:['a'],dependencies:[]}});
    await openTickets(unchangedStore.store,again.id,{env:unchangedStore.env});
    await settleTicket(unchangedStore.store,again.id,'outcome',{outcome:'Delivered',commit:'abc1234',unchanged:true},{env:unchangedStore.env});
    assert.match(unchangedStore.calls().find(call=>call.fields?.['System.State'])!.fields!['System.History']!,/Already satisfied[\s\S]*Nothing had to change/);
    unchangedStore.store.close();
    const settledCalls=calls().length;
    await settleTicket(store,intake.id,'a',{outcome:'Delivered',commit:'abc1234'},{env});
    assert.equal(calls().length,settledCalls,'Settlement is recorded once');
    const blocked=await settleTicket(store,intake.id,'b',{outcome:'Blocked',reason:'npm test failed twice',met:[false]},{env});
    assert.equal(blocked?.settlement?.closed,false);
    const comment=calls().at(-1)!.fields!;assert.equal('System.State' in comment,false);
    assert.match(comment['System.History']!,/Blocked.*npm test failed twice.*stays open/);
    assert.match(comment['System.History']!,/Not met in the last review:<\/p>\n<ul>\n<li>b<\/li>/);
    const observed=await settleObservedTickets(store,intake.id,{status:'CANCELLED'},{env});
    assert.deepEqual(observed.map(item=>[item.outcome,item.settlement?.outcome]),[['a','Delivered'],['b','Blocked'],['c','Cancelled']]);
    assert.match(calls().at(-1)!.fields!['System.History']!,/cancelled/i);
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
    const goal={status:'COMPLETED',outcomeReceipts:[{key:'outcome',status:'Delivered'}]};
    const retried=await settleObservedTickets(store,intake.id,goal,{env});
    assert.equal(retried[0]!.settlement?.closed,true);
    assert.equal(retried[0]!.settlement?.error,undefined);
    const count=calls().length;
    await settleObservedTickets(store,intake.id,goal,{env});
    assert.equal(calls().length,count);
    const running=settledIntake(store,{brief:{outcome:'Other',acceptance:['x'],dependencies:[]}});
    await openTickets(store,running.id,{env});
    assert.deepEqual((await settleObservedTickets(store,running.id,{status:'RUNNING'},{env})).map(item=>item.settlement),[undefined]);
  }finally{store.close();}
});

test('Azure settlement retries a rejected state change without repeating the discussion comment',async()=>{
  const {store,env,calls}=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const goal={status:'COMPLETED',outcomeReceipts:[{key:'outcome',status:'Delivered'}]};
    await settleObservedTickets(store,intake.id,goal,{env:{...env,FAKE_AZ_STATE_FAIL:'1'}});
    assert.match(store.tickets(intake.id)[0]?.settlement?.error??'',/Commented, but could not set state/);
    const settled=await settleObservedTickets(store,intake.id,goal,{env});
    assert.equal(settled[0]?.settlement?.closed,true);
    const writes=calls().filter(call=>call.fields?.['System.History']!==undefined);
    assert.equal(writes.length,2,'A failed combined state and discussion write fell back to a single discussion write');
    assert.equal('System.State' in (writes[1]?.fields??{}),false);
    assert.equal(calls().at(-1)?.fields?.['System.History']===undefined,true);
  }finally{store.close();}
});

test('the reference explains the hard probe deadline and delayed usage reports',()=>{
  const budget=readFileSync(new URL('../docs/REFERENCE.md',import.meta.url),'utf8').split(/\r?\n/).find(line=>line.includes('32,000'))??'';
  assert.match(budget,/hard 60-second deadline/);
  assert.match(budget,/32,000.*usage as the provider reports it.*overshoot.*one delayed report/);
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
    assert.match(comments[0]!,/expired waiting for the owner[\s\S]*run it again \(`crucible retry`\)/);
    assert.equal(store.tickets(intake.id).find(item=>item.outcome==='registry')?.settlement?.reason,reason);
    for(const body of comments.slice(1)){
      const comment=body.split('\n\n<!-- Crucible settlement ')[0]!;
      assert.match(comment,/^Not started: this ticket waits for #41, which Crucible stopped \(Invariant 3 \(Availability controls every decision\) violated: replay backdates a value\. \(Stopped after 5 repair rounds\)\)\. Nothing is wrong with this ticket; it stays open\.$/);
      assert.doesNotMatch(comment,/\*\*|Blocked\)/);
    }
    assert.ok(calls().slice(before).every(call=>!call.args.includes('close')),'every ticket stays open');
  }finally{store.close();}
});

test('a ticket whose prerequisite the owner cancelled says so on either tracker (#1246)',async()=>{
  for(const tracker of [{type:'github' as const,repo:'acme/widgets'},{type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Shop'}]){
    const {store,env,calls}=fixture(tracker);
    try{
      const intake=settledIntake(store,{brief:{outcome:'Sums',acceptance:['a','b'],dependencies:[]},
        plan:[{key:'product',outcome:'Product',acceptance:['a'],covers:[0],dependencies:[]},{key:'range',outcome:'Range',acceptance:['b'],covers:[1],dependencies:['product']}]});
      await openTickets(store,intake.id,{env});
      const before=calls().length,ref=store.tickets(intake.id).find(item=>item.outcome==='product')!.ticket!;
      await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:[{key:'product',status:'Blocked',cancelled:true,workflowId:'goal/outcome/product'},
        {key:'range',status:'Blocked',blockedBy:['product'],reason:'Waits for product, which is blocked: no reason was recorded'}]},{env});
      const label=(tracker.type==='github'?'#':'AB#')+ref.id;
      assert.match(JSON.stringify(calls().slice(before)).replace(/<[^>]*>/g,''),new RegExp(`Not started: this ticket waits for ${label}, which was cancelled\\. Nothing is wrong with this ticket; it stays open\\. The owner can have Crucible build it without ${label}\\.`));
    }finally{store.close();}
  }
});

test('delivery comments per-criterion results when a planned body changed outside the checklist',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Show budgets',acceptance:['Budgets shown','Invalid file exits 1'],dependencies:[],ticket:{title:'Budgets',body:'Spec.'}}});
    await openTickets(store,intake.id,{env});
    const created=readFileSync(join(root,'calls.jsonl.body'),'utf8');
    assert.match(created,/<!-- crucible:acceptance -->\n## Acceptance\n- \[ \] Budgets shown\n- \[ \] Invalid file exits 1\n<!-- \/crucible:acceptance -->/);
    const edited='Human note: - [ ] my own box\n\n'+created;
    writeFileSync(join(root,'calls.jsonl.body'),edited);
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',commit:'abc',met:[true,false]},{env});
    assert.equal(readFileSync(join(root,'calls.jsonl.body'),'utf8'),edited);
    assert.ok(!calls().some(call=>call.args[1]==='edit'));
    const comment=calls().find(call=>call.args[1]==='comment')!;
    assert.match(comment.stdin,/Acceptance, as the independent review confirmed it:\n- \[x\] Budgets shown\n- \[ \] Invalid file exits 1/);
  }finally{store.close();}
});

test('a final pass without criterion results leaves all boxes blank and says so in the delivery comment',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['A','B'],dependencies:[]},
      plan:[{key:'export',outcome:'Export reports',acceptance:['A','B'],covers:[0,1],dependencies:[],factoryObligations:[1]}]});
    await openTickets(store,intake.id,{env});
    const file=join(root,'calls.jsonl.body'),body=readFileSync(file,'utf8');
    await settleTicket(store,intake.id,'export',{outcome:'Delivered',commit:'def'},{env});
    assert.equal(readFileSync(file,'utf8'),body);
    const comment=calls().find(call=>call.args[1]==='comment')!.stdin;
    assert.match(comment,/final passing review.*no per-criterion results/i);
    assert.doesNotMatch(comment,/\[x\]/i);
    assert.equal(calls().at(-1)?.args[1],'close');
  }finally{store.close();}
});

test('delivery leaves an owner-written checklist alone and reports both verified and repeated criteria',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const human=settledIntake(store,{brief:{outcome:'Fix',acceptance:['Fixed','Duplicate','Duplicate'],dependencies:[],ticket:{ref:'#7'}}});
    const original=['Owner introduction.','','## Acceptance','* [ ] Fixed',' - [ ] Duplicate','- [ ] Duplicate',''].join('\r\n');
    writeFileSync(join(root,'calls.jsonl.body'),original);
    await openTickets(store,human.id,{env});
    await settleTicket(store,human.id,'outcome',{outcome:'Delivered',commit:'123',met:[true,true,false]},{env});
    assert.equal(readFileSync(join(root,'calls.jsonl.body'),'utf8'),original);
    assert.ok(!calls().some(call=>call.args[1]==='edit'));
    assert.match(calls().at(-2)!.stdin,/repeat[\s\S]*Duplicate/i);
    assert.match(calls().at(-2)!.stdin,/- \[x\] Fixed\n- \[x\] Duplicate/);
  }finally{store.close();}
});

test('GitHub keeps a concurrent edit to a managed issue and comments the review results',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['Export CSV'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const file=join(root,'calls.jsonl.body'),body=readFileSync(file,'utf8');
    const before=calls().length,edit='Owner saved this while delivery was settling.';
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},
      {env:{...env,FAKE_TRACKER_OWNER_EDIT:edit}});
    assert.equal(readFileSync(file,'utf8'),edit+'\n\n'+body);
    assert.deepEqual(calls().slice(before).map(call=>call.args[1]),['view','view','view','comment','close']);
    assert.match(calls().at(-2)!.stdin,/description was changed after the work started[\s\S]*- \[x\] Export CSV/i);
  }finally{store.close();}
});

test('UTF-8 tracker output survives a split in the middle of a character during a checkbox edit',async()=>{
  const {store,env,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export caf\u00e9 reports',acceptance:['Export CSV'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const file=join(root,'calls.jsonl.body'),body=readFileSync(file,'utf8');
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},{env:{...env,FAKE_TRACKER_SPLIT_UTF8:'1'}});
    assert.match(body,/caf\u00e9/);
    assert.equal(readFileSync(file,'utf8'),body.replace('- [ ] Export CSV','- [x] Export CSV'));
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
    assert.match(calls().find(call=>call.fields?.['System.State'])!.fields!['System.History']!,met?/Export CSV/:/no per-criterion results/i);
  }finally{store.close();}
});

for(const type of ['github','azure-devops'] as const)test(`a ticket the owner changed during the work closes with one honest sentence (${type}, #1249)`,async()=>{
  const {store,env,calls}=fixture(type==='github'?{type,repo:'acme/widgets'}:{type,organization:'https://dev.azure.com/acme',project:'Shop'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Totals',acceptance:['Rounds down','Tests pass'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const before=calls().length;
    const binding=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true,true,true],
      acceptance:['Rounds down','Tests pass','Round to the nearest cent instead of down.']},{env});
    assert.equal(binding?.settlement?.closed,true);
    const written=JSON.stringify(calls().slice(before));
    assert.match(written,/The owner changed this ticket during the work\. The review confirmed the delivery against the change\./);
    assert.doesNotMatch(written,/changed or dropped|per-criterion|\[ \] Tests pass|as the independent review confirmed/);
  }finally{store.close();}
});

for(const type of ['github','azure-devops'] as const)test(`an amendment that changes no criterion keeps every tick, and a changed one stays open alone (${type}, #1244)`,async()=>{
  const {store,env,calls}=fixture(type==='github'?{type,repo:'acme/widgets'}:{type,organization:'https://dev.azure.com/acme',project:'Shop'});
  try{
    const deliver=async(amended:number[])=>{
      const intake=settledIntake(store,{brief:{outcome:'Totals',acceptance:['Rounds down','Tests pass'],dependencies:[]}});
      await openTickets(store,intake.id,{env});
      const before=calls().length;
      const binding=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true,true,true],amended,
        acceptance:['Rounds down','Tests pass','The program is installed now.']},{env});
      assert.equal(binding?.settlement?.closed,true);
      return JSON.stringify(calls().slice(before));
    };
    const kept=await deliver([]);
    assert.match(kept,/(\[x\]|\u2611|\\u2611) Rounds down/);
    assert.match(kept,/(\[x\]|\u2611|\\u2611) Tests pass/);
    assert.doesNotMatch(kept,/changed or dropped|owner changed this ticket|\[ \] |\u2610/);
    const changed=await deliver([1,3]);
    assert.match(changed,/Rounds down — changed or dropped by an owner amendment\./);
    assert.match(changed,/(\[x\]|\u2611|\\u2611) Tests pass/);
    assert.doesNotMatch(changed,/(\[x\]|\u2611) Rounds down/);
  }finally{store.close();}
});

for(const type of ['github','azure-devops'] as const)test(`a description changed after the work started is said in the delivery comment, a ticked box is not (${type}, #1247)`,async()=>{
  const {store,env,calls,root}=fixture(type==='github'?{type,repo:'acme/widgets'}:{type,organization:'https://dev.azure.com/acme',project:'Widgets'});
  try{
    const file=join(root,type==='github'?'calls.jsonl.body':'calls.jsonl.az.created');
    const deliver=async(edit:(text:string)=>string)=>{
      const intake=settledIntake(store,{brief:{outcome:'Add tip(cents)',acceptance:['tip(1000) is 100'],dependencies:[],ticket:{title:'Tip',body:'Add tip(cents): 10 percent\n\n- [ ] ask the owner'}}});
      await openTickets(store,intake.id,{env});
      const planned=readFileSync(file,'utf8'),edited=edit(planned);
      assert.notEqual(edited,planned);
      writeFileSync(file,edited);
      const binding=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',commit:'abc',met:[true]},{env});
      const call=calls().at(-1)!,comment=type==='github'?calls().findLast(call=>call.args[1]==='comment')!.stdin:String(call.fields!['System.History']);
      return {binding,comment};
    };
    const changed=await deliver(text=>text.replace('10 percent','15 percent'));
    assert.match(changed.comment,/The description was changed after the work started\. This delivery follows the earlier text\./);
    assert.doesNotMatch(changed.comment,/could not verify/);
    assert.equal(changed.binding?.settlement?.descriptionChanged,true);
    assert.match(JSON.stringify(ticketView(changed.binding!)),/changed after the work started/,'the superagent sees it too');
    const ticked=await deliver(text=>type==='github'?text.replace('- [ ] ask','- [x] ask'):text.replaceAll('10 percent','10  percent'));
    assert.doesNotMatch(ticked.comment,/changed after the work started/);
  }finally{store.close();}
});

test('Azure DevOps shows acceptance results in the Acceptance Criteria field, or in the description when the type has none',async()=>{
  const {store,env,calls}=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Show budgets',acceptance:['Budgets shown','Exit 1'],dependencies:[],ticket:{title:'Budgets',body:'Spec.'}}});
    await openTickets(store,intake.id,{env});
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',commit:'abc',met:[true,true]},{env});
    const call=calls().find(call=>call.action==='acceptance')!;
    assert.equal(call.args[call.args.indexOf('--http-method')+1],'PATCH');
    assert.deepEqual(call.patch,[{op:'test',path:'/rev',value:1},{op:'replace',path:'/fields/Microsoft.VSTS.Common.AcceptanceCriteria',
      value:'<ul><li>\u2611 Budgets shown </li><li>\u2611 Exit 1 </li> </ul>'}]);
    const local=settledIntake(store,{brief:{outcome:'Show totals',acceptance:['Totals shown'],dependencies:[]}});
    const unavailable={...env,FAKE_AZ_NO_ACCEPTANCE:'1'};
    assert.ok((await openTickets(store,local.id,{env:unavailable})).tickets[0]?.ticket);
    const before=calls().length;
    await settleTicket(store,local.id,'outcome',{outcome:'Delivered',met:[true]},{env:unavailable});
    // The close reads the process's work item types once for the type's closed state (Done on this Basic project).
    assert.deepEqual(calls().slice(before).map(call=>call.action),['show','show','acceptance','show','show','workItemTypes','update']);
    const description=calls().slice(before).find(call=>call.action==='acceptance')!.patch![1]!;
    assert.equal(description.path,'/fields/System.Description');
    assert.match(String(description.value),/<h2>Acceptance<\/h2><ul><li>\u2611 Totals shown /);
    assert.equal(calls().at(-1)!.fields!['System.State'],'Done');
    assert.match(calls().at(-1)!.fields!['System.History']!,/^<p>Delivered by Crucible/);
  }finally{store.close();}
});

test('Azure rejects a checkbox patch when the revision changes after the last read',async()=>{
  const {store,env,calls,root}=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['Export CSV'],dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const edit='<p>Owner saved new requirements</p>';
    const settled=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},
      {env:{...env,FAKE_AZ_CONCURRENT_EDIT:edit}});
    assert.equal(readFileSync(join(root,'calls.jsonl.acceptance'),'utf8'),edit);
    assert.equal(settled?.settlement?.closed,true);
    const close=calls().find(call=>call.fields?.['System.State'])!;
    assert.match(close.fields!['System.History']!,/description was changed after the work started[\s\S]*Export CSV/i);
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

test('a ruling that drops a criterion leaves its checkbox blank and names the ruling',async()=>{
  const {store,env,calls,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const acceptance=['CSV works','JSON works'];
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance,dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const file=join(root,'calls.jsonl.body'),body=readFileSync(file,'utf8');
    await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true],acceptance:['CSV works'],
      decisions:[{id:'D-01234567',kind:'rule',title:'Limit exports to CSV',text:'Exclude JSON.',by:'orchestrator',at:'2026-12-01T19:40:00Z',
        status:'active',impact:{acceptanceLinesTouched:['JSON works'],nowRejected:['JSON'],nowAccepted:[],invariantsTouched:[],verifierScope:'CSV'}}]},{env});
    assert.equal(readFileSync(file,'utf8'),body.replace('- [ ] CSV works','- [x] CSV works'));
    assert.match(calls().at(-2)!.stdin,/JSON works.*Orchestrator ruling.*Limit exports to CSV/);
  }finally{store.close();}
});

function retainedVerifier(store:FactoryStore,intake:ReturnType<typeof settledIntake>,acceptance:string[],met:boolean[]|undefined,candidate:string,attempt='verifier'){
  const admission={workflowType:'goalWorkflow' as const,revision:intake.revision,workflowId:'goal-'+intake.id,runId:intake.id,taskQueue:'fixture',
    namespace:'default',fingerprint:'fixture'};
  if(!store.intake(intake.id).temporalAdmission)store.updateIntake(intake.id,intake.revision,{temporalAdmission:admission});
  const outcomeDirectory=join(dirname(store.filename),'native',intake.id,'artifacts','temporal-'+admission.revision,'assignment');
  const directory=join(outcomeDirectory,attempt);
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(outcomeDirectory,'outcome-key.txt'),'outcome');
  const stdin=ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',acceptance})+ROLE_EVIDENCE+
    '\n\nVerification candidate:\n'+JSON.stringify({candidate});
  writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:attempt,directory,agent:{role:'verifier'},stdin}));
  writeFileSync(join(directory,'result.json'),JSON.stringify({id:attempt,exitCode:0}));
  writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate,pass:true,criteria:met?.map(met=>({met}))}));
  return directory;
}

for(const integrated of [false,true])test(integrated?'a joint delivery settles at the merge commit and retains the ticket’s own acceptance':
  'a delivered goal receipt supplies per-criterion evidence when it settles the ticket',async()=>{
  const {store,env,root}=fixture({type:'github',repo:'acme/widgets'});
  exemptFixtureConsistency(root,'The synthetic goal receipt supplies delivery hashes without publishing Git commits.');
  try{
    const acceptance=['CSV includes a header','The report records when it ran'];
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance,dependencies:[]}});
    await openTickets(store,intake.id,{env});
    const bodyFile=join(root,'calls.jsonl.body');
    const candidate='a'.repeat(40),deliveredCommit=integrated?'b'.repeat(40):candidate;
    const evidenceDirectory=retainedVerifier(store,intake,acceptance,[true,false],candidate);
    const receipt={key:'outcome',status:'Delivered',evidenceDirectory,...(integrated?{deliveredCommit,verifiedCandidate:candidate}:{})};
    await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:[receipt]},{env});
    assert.match(readFileSync(bodyFile,'utf8'),/- \[x\] CSV includes a header\n- \[ \] The report records when it ran/);
    assert.equal(store.tickets(intake.id)[0]?.settlement?.commit,deliveredCommit);
    assert.equal(store.tickets(intake.id)[0]?.settlement?.evidenceDirectory,evidenceDirectory);
    if(integrated){
      assert.equal(store.tickets(intake.id)[0]?.settlement?.verifiedCandidate,candidate);
    }
  }finally{store.close();}
});

for(const scenario of ['no criteria','file existence only','target moved','external ticket'])test(`delayed satisfaction settlement (${scenario})`,async()=>{
  const {store,env,calls,repo,project}=fixture({type:'github',repo:'acme/widgets'});
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,windowsHide:true,encoding:'utf8'}).trim();
  const save=(value:string)=>{
    writeFileSync(join(repo,'export.txt'),value);
    git('add','export.txt');
    git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-m',value);
    return git('rev-parse','HEAD');
  };
  try{
    store.registerProject({...project,checks:[{name:'header',kind:'test',executable:process.execPath,args:['-e','process.exit(0)']}]});
    const acceptance=['The export includes a header'];
    const ticket=scenario==='external ticket'?{ref:'#41'}:{title:'Export',body:'Export reports'};
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance,dependencies:[],ticket}});
    await openTickets(store,intake.id,{env});
    const commit=save('header'),criteria=[{path:'export.txt',excerpt:'header',note:'The export starts with the header'}];
    const evidenceDirectory=retainedVerifier(store,intake,acceptance,scenario==='no criteria'?undefined:[true],commit);
    const retainProof=()=>writeFileSync(join(evidenceDirectory,'stdout.log'),JSON.stringify({candidate:commit,pass:true,
      criteria:criteria.map(({note,path,excerpt})=>({met:true,note,evidence:{path,excerpt}}))}));
    if(scenario==='file existence only')writeFileSync(join(evidenceDirectory,'stdout.log'),JSON.stringify({candidate:commit,pass:true,
      criteria:[{met:true,note:'export.txt exists'}]}));
    if(scenario==='target moved'){
      retainProof();
      assert.notEqual(save('no heading'),commit);
    }
    if(scenario==='external ticket')retainProof();
    const receipt={key:'outcome',status:'Delivered',evidenceDirectory,satisfaction:{commit,checks:['header'],criteria}};
    const goal={status:'COMPLETED',outcomeReceipts:[receipt]};
    await settleObservedTickets(store,intake.id,goal,{env});
    assert.equal(store.tickets(intake.id)[0]?.settlement,undefined);
    assert.ok(!calls().some(call=>call.args[1]==='close'));
    if(scenario==='external ticket')return;
    retainProof();
    git('update-ref','refs/heads/main',commit);
    await settleObservedTickets(store,intake.id,goal,{env});
    assert.equal(store.tickets(intake.id)[0]?.settlement?.closed,true);
  }finally{store.close();}
});

test('settling a delivered rerun uses its receipt instead of an earlier narrowing in the ticket ledger',async()=>{
  const {store,env,root,calls}=fixture({type:'github',repo:'acme/widgets'});
  exemptFixtureConsistency(root,'The synthetic rerun receipt records a delivery without publishing a Git commit.');
  try{
    const acceptance=['Export CSV','Export JSON','Report failed exports'];
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance,dependencies:[]}});
    const binding=(await openTickets(store,intake.id,{env})).tickets[0]!;
    const candidate='a'.repeat(40),evidenceDirectory=retainedVerifier(store,intake,acceptance,[true,true,true],candidate);
    const followUp='https://github.com/acme/widgets/issues/39';
    const ledger=createHash('sha256').update(binding.ticket!.url).digest('hex').slice(0,32)+'.json';
    mkdirSync(join(root,'ledgers'));
    writeFileSync(join(root,'ledgers',ledger),JSON.stringify({version:1,entries:[],decisions:[{
      id:'D-01234567',kind:'narrow',status:'active',by:'owner',at:'2026-12-01T10:00:00Z',title:'Export CSV only',
      text:'This ticket\'s acceptance is now:\n- Export CSV\nThe remainder is a separate ticket',
      narrowing:{loss:'JSON is deferred.',acceptance:[acceptance[0]]},remainder:{outcome:'Export JSON',acceptance:[acceptance[1]],url:followUp},
    }]}));
    await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:[{key:'outcome',status:'Delivered',evidenceDirectory}]},{env});
    assert.doesNotMatch(calls().find(call=>call.args[1]==='comment')!.stdin,/Narrowed|issues\/39/);
    for(const criterion of acceptance)assert.ok(readFileSync(join(root,'calls.jsonl.body'),'utf8').includes('- [x] '+criterion));
  }finally{store.close();}
});

test('delivery refuses a saved binding in a different GitHub repository',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['Export CSV'],dependencies:[]}});
    const binding=(await openTickets(store,intake.id,{env})).tickets[0]!;
    store.saveTicket({...binding,ticket:{...binding.ticket!,url:'https://github.com/acme/other/issues/41'}});
    const before=calls().length;
    const delivery=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},{env});
    assert.equal(delivery?.settlement?.closed,false);
    assert.match(delivery?.settlement?.error??'',/tracker identity/i);
    assert.ok(calls().slice(before).every(call=>call.args[0]==='api'),'only the two repository names are looked up (#1047)');
  }finally{store.close();}
});

test('a delivered ticket closes after its GitHub repository was renamed, and a reused name gets no write (#1047)',async()=>{
  // The project names the repository's current name and the ticket its old one, or the other way round.
  for(const {configured,stored} of [{configured:'acme/widgets',stored:'acme/gadgets'},{configured:'acme/gadgets',stored:'acme/widgets'}]){
    const {store,env,calls}=fixture({type:'github',repo:configured});
    const renamed={...env,FAKE_GH_RENAMED:JSON.stringify({'acme/gadgets':'acme/widgets'})},reused={...env,FAKE_GH_RENAMED:'{}'};
    try{
      const settle=async(using:NodeJS.ProcessEnv)=>{
        const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['Export CSV'],dependencies:[]}});
        const binding=(await openTickets(store,intake.id,{env:using})).tickets[0]!,before=calls().length;
        store.saveTicket({...binding,ticket:{...binding.ticket!,id:'41',url:`https://github.com/${stored}/issues/41`}});
        const settled=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',met:[true]},{env:using});
        return {settlement:settled?.settlement,writes:calls().slice(before).filter(call=>call.args[0]!=='api').map(call=>call.args.slice(0,3))};
      };
      // Someone else took the name: the ticket is in another repository now, and nothing is written there.
      const foreign=await settle(reused);
      assert.equal(foreign.settlement?.closed,false);
      assert.match(foreign.settlement?.error??'',/tracker identity/);
      assert.deepEqual(foreign.writes,[]);
      const {settlement,writes}=await settle(renamed);
      assert.equal(settlement?.closed,true,settlement?.error);
      assert.ok(writes.some(args=>args[1]==='close'));
      assert.ok(writes.every(args=>args[2]===`https://github.com/${configured}/issues/41`),'every write names the configured repository: '+JSON.stringify(writes));
    }finally{store.close();}
  }
});

test('a decision is commented only on a ticket of the project\'s own repository (#1213)',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Export reports',acceptance:['Export CSV'],dependencies:[]}});
    const binding=(await openTickets(store,intake.id,{env})).tickets[0]!;
    store.saveTicket({...binding,ticket:{...binding.ticket!,id:'41',url:'https://github.com/acme/gadgets/issues/41'}});
    const decide=async(names:object)=>{
      const before=calls().length,done=await commentTicketDecision(store,intake.id,'outcome','Crucible decision',{env:{...env,FAKE_GH_RENAMED:JSON.stringify(names)}});
      return {done,comments:calls().slice(before).filter(call=>call.args[1]==='comment').map(call=>call.args[2])};
    };
    // Someone else took the old name.
    const foreign=await decide({});
    assert.equal(foreign.done.commented,false);
    assert.match(foreign.done.reason??'',/tracker identity/);
    assert.deepEqual(foreign.comments,[]);
    assert.deepEqual(await decide({'acme/gadgets':'acme/widgets'}),{done:{commented:true},comments:['https://github.com/acme/widgets/issues/41']});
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

const trackers=[{name:'GitHub',tool:'gh',label:'#7',url:'https://github.com/acme/widgets/issues/7',config:{type:'github' as const,repo:'acme/widgets'}},
  {name:'Azure DevOps',tool:'az',label:'AB#7',url:'https://dev.azure.com/acme/Shop/_workitems/edit/7',
    config:{type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Shop'}}];
for(const {name,tool,label,url,config} of trackers){
  const assigned=(root:string)=>{
    const file=join(root,`calls.jsonl.${tool}.assigned`);
    return existsSync(file)?JSON.parse(readFileSync(file,'utf8')) as Record<string,string[]>:undefined;
  };
  const existing={brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[],ticket:{ref:url}}};

  test(`a free ${name} ticket is assigned to the person who starts it, and starting it again changes nothing (#1113)`,async()=>{
    const {store,env,calls,root}=fixture(config);
    try{
      const intake=settledIntake(store,existing);
      assert.deepEqual(await claimPlanTickets(store,intake,{},{env}),{taken:[]});
      assert.deepEqual(assigned(root),{7:['crucible']});
      const writes=()=>calls().filter(call=>call.args.includes('POST')||call.args.includes('--assigned-to')).length;
      assert.equal(writes(),1);
      assert.deepEqual(await claimPlanTickets(store,intake,{},{env}),{taken:[]});
      assert.equal(writes(),1,'a ticket the person already has is left as it is');
    }finally{store.close();}
  });

  test(`a ${name} ticket that a teammate has is not taken, and its owner is asked by name (#1113)`,async()=>{
    const {store,env,calls,root}=fixture(config);
    try{
      const intake=settledIntake(store,existing),held={...env,FAKE_TRACKER_ASSIGNED:'{"7":["bob"]}'};
      const {taken,notice}=await claimPlanTickets(store,intake,{},{env:held});
      assert.equal(notice,undefined);
      assert.deepEqual(taken.map(ticket=>[ticket.label,ticket.holders]),[[label,['bob']]]);
      assert.equal(takenTicketsQuestion(taken),`Plan settled, but it has not started: ${label} is assigned to bob, who may already be working on it. Start it anyway, or discard the plan.`);
      assert.equal(assigned(root),undefined,'nothing was assigned');
      // Started anyway: GitHub lists both people. A work item has one assignee and stays with the teammate.
      assert.deepEqual(await claimPlanTickets(store,intake,{[taken[0]!.url]:['bob']},{env:held}),{taken:[]});
      assert.deepEqual(assigned(root),tool==='gh'?{7:['bob','crucible']}:undefined);
      // The owner agreed to work beside bob, not beside carol.
      const count=calls().length;
      const other=await claimPlanTickets(store,intake,{[taken[0]!.url]:['carol']},{env:{...held,FAKE_TRACKER_LOG:env.FAKE_TRACKER_LOG+'.other'}});
      assert.deepEqual(other.taken.map(ticket=>ticket.holders),[['bob']]);
      assert.equal(calls().length,count);
    }finally{store.close();}
  });

  test(`a ${name} failure while assigning a ticket is one notice and never stops the start (#1113)`,async()=>{
    const {store,env}=fixture(config);
    try{
      const intake=settledIntake(store,existing);
      const failed=await claimPlanTickets(store,intake,{},{env:{...env,FAKE_TRACKER_FAIL:'HTTP 403: no access'}});
      assert.deepEqual(failed.taken,[]);
      assert.match(failed.notice??'',new RegExp(`^Crucible could not assign ${label} to you: .*no access.* Delivery continues\\.$`,'s'));
      const two=settledIntake(store,{brief:{outcome:'Export',acceptance:['CSV','JSON'],dependencies:[]},plan:['7','8'].map((id,index)=>
        ({key:'t'+id,outcome:'Export '+id,acceptance:['CSV'],covers:[index],dependencies:[],ticket:{ref:url.replace(/7$/,id)}}))});
      assert.equal((await claimPlanTickets(store,two,{},{env:{...env,FAKE_TRACKER_FAIL:'HTTP 403: no access'}})).notice,failed.notice,'one reason is told once');
    }finally{store.close();}
  });

  test(`a ${name} ticket that Crucible files is assigned to the person who starts it (#1113)`,async()=>{
    const {store,env,root}=fixture(config);
    try{
      const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
      const {tickets,notice}=await openTickets(store,intake.id,{env});
      assert.equal(notice,undefined);
      assert.deepEqual(assigned(root),{[tickets[0]!.ticket!.id]:['crucible']});
    }finally{store.close();}
  });
}

// A work item that Crucible filed stayed unassigned, and nothing said why afterwards: only the start's reply had it, which an automatic start shows nobody (#1367).
for(const {name,config,refused,why} of [
  {name:'GitHub',config:trackers[0]!.config,refused:{FAKE_GH_ASSIGN_IGNORED:'1'} as Record<string,string>,why:/GitHub did not assign it to crucible/},
  {name:'Azure DevOps',config:trackers[1]!.config,refused:{FAKE_AZ_FAIL_ONCE:'update:TF401027: you need the Edit work items permission'} as Record<string,string>,why:/TF401027/},
])test(`why a filed ${name} ticket was not assigned is kept with it until it is (#1367)`,async()=>{
  const {store,env}=fixture(config);
  try{
    const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
    const {tickets,notice}=await openTickets(store,intake.id,{env:{...env,...refused}});
    assert.match(notice??'',why);
    assert.match(store.tickets(intake.id)[0]!.unassigned??'',why);
    assert.match((ticketView(tickets[0]!) as {unassigned?:string}).unassigned??'',why);
    assert.deepEqual(await claimPlanTickets(store,store.intake(intake.id),{},{env}),{taken:[]});
    assert.equal(store.tickets(intake.id)[0]!.unassigned,undefined);
  }finally{store.close();}
});

test('a filed GitHub issue that someone else took in the same moment says why it is not assigned (#1367)',async()=>{
  const {store,env}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[]}});
    const {notice}=await openTickets(store,intake.id,{env:{...env,FAKE_GH_ASSIGN_RACE:'bob'}});
    assert.match(notice??'',/could not assign #\d+ to you: bob was assigned to it in the same moment/);
    assert.match(store.tickets(intake.id)[0]!.unassigned??'',/^bob was assigned/);
  }finally{store.close();}
});

test(`why a named ticket was not assigned is kept on its binding (#1367)`,async()=>{
  const {store,env}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[],ticket:{ref:'#7'}}});
    const claimed=await claimPlanTickets(store,intake,{},{env:{...env,FAKE_GH_ASSIGN_IGNORED:'1'}});
    await openTickets(store,intake.id,{env,unassigned:claimed.unassigned});
    assert.match(store.tickets(intake.id)[0]!.unassigned??'',/GitHub did not assign it to crucible/);
  }finally{store.close();}
});

test('two people who start one GitHub issue in the same moment do not both get it (#1113)',async()=>{
  const {store,env,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[],ticket:{ref:'#7'}}});
    const {taken}=await claimPlanTickets(store,intake,{},{env:{...env,FAKE_GH_ASSIGN_RACE:'bob'}});
    assert.deepEqual(taken.map(ticket=>ticket.holders),[['bob']]);
    assert.deepEqual(JSON.parse(readFileSync(join(root,'calls.jsonl.gh.assigned'),'utf8')),{7:['bob']},'the second one gives the issue back');
  }finally{store.close();}
});

test('GitHub leaves out an account without write access, and the notice says so (#1113)',async()=>{
  const {store,env}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const ignored={...env,FAKE_GH_ASSIGN_IGNORED:'1'};
    const intake=settledIntake(store,{brief:{outcome:'Fix totals',acceptance:['Totals correct'],dependencies:[],ticket:{ref:'#7'}}});
    assert.match((await claimPlanTickets(store,intake,{},{env:ignored})).notice??'',/could not assign #7 to you: GitHub did not assign it to crucible, who needs triage or write access/);
    const plan=settledIntake(store,{brief:{outcome:'Export',acceptance:['CSV','JSON'],dependencies:[]},plan:['CSV','JSON'].map((format,index)=>
      ({key:format,outcome:'Export '+format,acceptance:[format],covers:[index],dependencies:[]}))});
    const {tickets,notice}=await openTickets(store,plan.id,{env:ignored});
    assert.equal(tickets.filter(item=>item.ticket).length,2,'the tickets are filed all the same');
    assert.equal(notice?.match(/could not assign/g)?.length,1,'one reason is reported once');
  }finally{store.close();}
});

test('no ticket of a plan is assigned while a teammate has one of them (#1113)',async()=>{
  const {store,env,root}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const intake=settledIntake(store,{requestedIssue:{url:'https://github.com/acme/widgets/issues/9',id:'9',tracker:'github'},
      brief:{outcome:'Export',acceptance:['CSV','JSON'],dependencies:[]},plan:[
        {key:'csv',outcome:'Export CSV',acceptance:['CSV'],covers:[0],dependencies:[],ticket:{ref:'#7'}},
        {key:'json',outcome:'Export JSON',acceptance:['JSON'],covers:[1],dependencies:[]}]});
    const {taken}=await claimPlanTickets(store,intake,{},{env:{...env,FAKE_TRACKER_ASSIGNED:'{"9":["bob","carol"]}'}});
    assert.deepEqual(taken.map(ticket=>[ticket.label,ticket.holders]),[['#9',['bob','carol']]],'the issue the request named counts when no outcome binds it');
    assert.match(takenTicketsQuestion(taken),/#9 is assigned to bob and carol, who may/);
    assert.equal(existsSync(join(root,'calls.jsonl.gh.assigned')),false,'#7 stays free');
    assert.deepEqual(await claimPlanTickets(store,intake,{},{env}),{taken:[]});
    assert.deepEqual(JSON.parse(readFileSync(join(root,'calls.jsonl.gh.assigned'),'utf8')),{7:['crucible'],9:['crucible']});
  }finally{store.close();}
});

test('an item that no outcome is bound to names its tickets, becomes their parent and is closed when all are delivered (#1238)',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const plan=['csv','json'].map((key,index)=>({key,outcome:'Export '+key,acceptance:[key],covers:[index],dependencies:[],...(index?{ticket:{ref:'#7'}}:{})}));
    const intake=settledIntake(store,{requestedIssue:{url:'https://github.com/acme/widgets/issues/9',id:'9',tracker:'github'},choices:[{chose:'Dates are ISO',undo:'hard'}],
      brief:{outcome:'Export',acceptance:['csv','json'],dependencies:[]},plan});
    const subIssues=()=>calls().filter(call=>call.args[1]?.endsWith('/sub_issues')).map(call=>[call.args[1],call.args.at(-1)]);
    const comments=()=>calls().filter(call=>call.args[1]==='comment'&&call.args[2]?.endsWith('/9')).map(call=>call.stdin);
    assert.equal((await openTickets(store,intake.id,{env})).notice,undefined);
    assert.deepEqual(subIssues(),[['repos/acme/widgets/issues/9/sub_issues','sub_issue_id=1041'],['repos/acme/widgets/issues/9/sub_issues','sub_issue_id=1007']]);
    assert.deepEqual(comments(),['Crucible works on this with these tickets:\n\n- #41 Export csv\n- #7 Existing\n\nCrucible closes this item when the whole request is delivered, or once its pull request is merged where there is one.']);
    assert.deepEqual(store.tickets(intake.id).map(item=>item.outcome),['csv','json'],'the item is not one of the goal\'s tickets');
    assert.deepEqual([...store.dashboardTickets().values()].flat().length,2);
    const count=calls().length;
    await openTickets(store,intake.id,{env});
    assert.equal(calls().length,count,'a repeated start says nothing twice');
    await settleObservedTickets(store,intake.id,{status:'RUNNING',outcomeReceipts:[{key:'csv',status:'Delivered'}]},{env});
    assert.equal(store.requestedTicket(intake.id)?.settlement,undefined,'the item waits for the whole goal');
    const receipts=[{key:'csv',status:'Delivered'},{key:'json',status:'Delivered'}];
    await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:receipts},{env});
    const closed=()=>calls().filter(call=>call.args[1]==='close').map(call=>call.args[2]!.split('/').at(-1));
    assert.deepEqual(closed(),['41','7','9']);
    assert.match(comments().at(-1)!,/^Delivered by Crucible on `main`\.\n\nThe tickets of this item:\n- #41 Export csv\n- #7 Existing\n\n<!-- Crucible settlement/);
    assert.equal(calls().filter(call=>call.stdin?.includes('Dates are ISO')).length,1,'planning\'s choices stand once, on the first delivered ticket');
    assert.equal(store.requestedTicket(intake.id)?.settlement?.closed,true);
    await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:receipts},{env});
    assert.equal(closed().length,3,'the end is told once');
  }finally{store.close();}
});

test('the requested item of a stopped goal stays open with the reason, and a later delivery of its last ticket closes it (#1238)',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const plan=['csv','json'].map((key,index)=>({key,outcome:'Export '+key,acceptance:[key],covers:[index],dependencies:[]}));
    const requestedIssue={url:'https://github.com/acme/widgets/issues/9',id:'9',tracker:'github' as const};
    const intake=settledIntake(store,{requestedIssue,brief:{outcome:'Export',acceptance:['csv','json'],dependencies:[]},plan});
    const said=()=>calls().filter(call=>call.args[1]==='comment'&&call.args[2]?.endsWith('/9')).map(call=>call.stdin);
    const closed=()=>calls().some(call=>call.args[1]==='close'&&call.args[2]?.endsWith('/9'));
    const {notice}=await openTickets(store,intake.id,{env:{...env,FAKE_GH_SUB_ISSUES_FAIL:'Issue may only have one parent'}});
    assert.equal(notice,undefined,'a refused parent link stops nothing');
    const [csv,json]=store.tickets(intake.id);
    await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:[{key:'csv',status:'Delivered'},{key:'json',status:'Blocked',reason:'The export library is missing.'}]},{env});
    assert.match(said().at(-1)!,/^Crucible stopped this outcome \(Blocked\): 1 of its 2 tickets was not delivered: #42 \(The export library is missing\)\. The ticket stays open\./);
    assert.equal(closed(),false);
    // A goal with another ticket changes nothing; the one that delivers the open ticket completes the item.
    for(const ref of [csv!.ticket!.url,json!.ticket!.url]){
      const rerun=settledIntake(store,{brief:{outcome:'Again',acceptance:['done'],dependencies:[],ticket:{ref}}});
      await openTickets(store,rerun.id,{env});
      assert.equal(closed(),false);
      await settleTicket(store,rerun.id,'outcome',{outcome:'Delivered',met:[true]},{env});
      assert.equal(closed(),false,'the later goal has to end first');
      await settleObservedTickets(store,rerun.id,{status:'COMPLETED',outcomeReceipts:[{key:'outcome',status:'Delivered'}]},{env});
    }
    assert.equal(closed(),true);
    assert.match(said().at(-1)!,/^Delivered by Crucible.*- #41 Export csv\n- #42 Export json/s);
    // A cancelled goal says so and leaves its item open, and a failed review of the whole goal does too.
    for(const [goal,text] of [[{status:'CANCELLED'},/^Crucible cancelled this outcome: the goal was cancelled\. The ticket stays open/],
      [{status:'COMPLETED',outcomeReceipts:plan.map(({key})=>({key,status:'Delivered'})),aggregate:{pass:false,finding:'The two formats disagree.'}},
        /^Crucible stopped this outcome \(Blocked\): the review of the whole goal did not pass: The two formats disagree\. The ticket stays open/],
      [{status:'COMPLETED',outcomeReceipts:plan.map(({key})=>({key,status:'Delivered'})),aggregate:{status:'unavailable',reason:'The reviewer was out of time.'}},
        /the review of the whole goal did not pass: The reviewer was out of time\. The ticket stays open/],
      [{status:'CANCELLED',outcomeReceipts:plan.map(({key})=>({key,status:'Delivered'}))},/^Crucible cancelled this outcome: the goal was cancelled/]] as const){
      const next=settledIntake(store,{requestedIssue,brief:{outcome:'Export',acceptance:['csv','json'],dependencies:[]},plan});
      await openTickets(store,next.id,{env});
      await settleObservedTickets(store,next.id,goal as Parameters<typeof settleObservedTickets>[2],{env});
      assert.match(said().at(-1)!,text);
      assert.equal(store.requestedTicket(next.id)?.settlement?.closed,false);
    }
  }finally{store.close();}
});

test('one continuation that delivers several missing tickets closes the requested item, also after a crash (#1238)',async t=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const keys=['csv','json','xml'],plan=keys.map((key,index)=>({key,outcome:'Export '+key,acceptance:[key],covers:[index],dependencies:[]}));
    const intake=settledIntake(store,{requestedIssue:{url:'https://github.com/acme/widgets/issues/9',id:'9',tracker:'github'},brief:{outcome:'Export',acceptance:keys,dependencies:[]},plan});
    await openTickets(store,intake.id,{env});
    await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:keys.map((key,index)=>({key,status:index?'Blocked':'Delivered'}))},{env});
    const next=settledIntake(store,{brief:{outcome:'Rest',acceptance:['json','xml'],dependencies:[]},
      plan:plan.slice(1).map((item,index)=>({...item,covers:[index],ticket:{ref:store.tickets(intake.id)[index+1]!.ticket!.url}}))});
    await openTickets(store,next.id,{env});
    const closed=()=>calls().some(call=>call.args[1]==='close'&&call.args[2]?.endsWith('/9'));
    const receipts=['json','xml'].map(key=>({key,status:'Delivered'}));
    for(const {key} of receipts)await settleTicket(store,next.id,key,{outcome:'Delivered',met:[true]},{env});
    assert.equal(closed(),false,'the review of the later goal comes after its tickets');
    assert.deepEqual(store.unsettledTickets().map(item=>[item.intake,item.outcome]),[[next.id,'@requested']],'the worker looks at the later goal until it ended');
    // The process ends between the end of the later goal and the item.
    const crash=t.mock.method(store,'intake',()=>{throw Error('stopped');});
    await settleObservedTickets(store,next.id,{status:'COMPLETED',outcomeReceipts:receipts,aggregate:{pass:true}},{env});
    crash.mock.restore();
    assert.equal(closed(),false);
    await completeRequestedItems(store,undefined,{env});
    assert.equal(closed(),true);
  }finally{store.close();}
});

for(const type of ['github','azure-devops'] as const)test(`the requested item waits for the rest of its request, and a failed review keeps it open (${type}, #1238)`,async()=>{
  const {store,env,calls}=fixture(type==='github'?{type,repo:'acme/widgets'}:{type,organization:'https://dev.azure.com/acme',project:'Shop',workItemType:'Issue'});
  try{
    const url=type==='github'?'https://github.com/acme/widgets/issues/90':'https://dev.azure.com/acme/Shop/_workitems/edit/90';
    const plan=(keys:string[])=>keys.map((key,index)=>({key,outcome:'Export '+key,acceptance:[key],covers:[index],dependencies:[]}));
    const closed=()=>calls().some(call=>type==='github'?call.args[1]==='close'&&call.args[2]?.endsWith('/90'):call.id==='90'&&!!call.patch?.some(item=>item.path==='/fields/System.State'));
    const admission=(id:string)=>({workflowType:'goalWorkflow' as const,workflowId:id,runId:'run-'+id,taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0});
    const start=async(keys:string[])=>{
      const goal=settledIntake(store,{requestedIssue:{url,id:'90',tracker:type},brief:{outcome:'Export',acceptance:keys,dependencies:[]},plan:plan(keys)});
      await openTickets(store,goal.id,{env});
      return goal;
    };
    const end=(id:string,receipts:{key:string;status:string}[],aggregate?:object)=>settleObservedTickets(store,id,{status:'COMPLETED',outcomeReceipts:receipts,...(aggregate?{aggregate}:{})},{env});
    const delivered=(...keys:string[])=>keys.map(key=>({key,status:'Delivered'}));
    const reason=(id:string)=>store.requestedTicket(id)?.settlement?.reason;
    // A ticket was cancelled and the review of the others failed: a later delivery of that ticket does not repair the review.
    const failed=await start(['a','b','c']);
    await end(failed.id,[...delivered('a','b'),{key:'c',status:'Cancelled'}],{pass:false,findings:['a and b disagree.']});
    assert.match(reason(failed.id)!,/^1 of its 3 tickets was not delivered: \S+ \(cancelled\)\. The review of the rest did not pass$/);
    const again=settledIntake(store,{brief:{outcome:'Again',acceptance:['done'],dependencies:[],ticket:{ref:store.tickets(failed.id)[2]!.ticket!.url}}});
    await openTickets(store,again.id,{env});
    await end(again.id,delivered('outcome'));
    assert.equal(closed(),false);
    // The request goes on in a linked goal, which answers the question that the first one left open.
    const first=await start(['x','y']);
    const asking=store.intake(first.id);
    store.updateIntake(first.id,asking.revision,{temporalAdmission:admission(first.id),messages:[...asking.messages,{role:'assistant',content:'Should XML follow?',ownerPending:true}]});
    await end(first.id,delivered('x','y'),{pass:true});
    assert.match(reason(first.id)!,/a question about the rest of the request is still open/);
    const parent=store.intake(first.id);
    const draft=store.continueIntakePlanning(first.id,parent.revision,'Yes, XML too.',parent.temporalProject??store.project('p'),undefined);
    const linked=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,brief:{outcome:'XML',acceptance:['xml','xsd'],dependencies:[]},plan:plan(['xml','xsd'])});
    await completeRequestedItems(store,undefined,{env});
    assert.equal(closed(),false);
    await openTickets(store,linked.id,{env});
    const text=JSON.stringify(calls().at(-1));
    assert.match(text,/Crucible works on this with these tickets:.*Export xml.*Export xsd/s);
    await end(linked.id,delivered('xml','xsd'),{pass:true});
    assert.equal(closed(),true);
    assert.equal(store.requestedTicket(first.id)?.settlement?.closed,true);
  }finally{store.close();}
});

test('a requested item that the tracker did not hear about is told again, and one an outcome is bound to has no second life (#1238)',async()=>{
  const {store,env,calls}=fixture({type:'github',repo:'acme/widgets'});
  try{
    const plan=['csv','json'].map((key,index)=>({key,outcome:'Export '+key,acceptance:[key],covers:[index],dependencies:[]}));
    const requestedIssue={url:'https://github.com/acme/widgets/issues/9',id:'9',tracker:'github' as const};
    const brief={outcome:'Export',acceptance:['csv','json'],dependencies:[]};
    const intake=settledIntake(store,{requestedIssue,brief,plan});
    await openTickets(store,intake.id,{env});
    const goal={status:'COMPLETED',outcomeReceipts:plan.map(({key})=>({key,status:'Delivered'}))};
    await settleObservedTickets(store,intake.id,goal,{env:{...env,FAKE_TRACKER_REJECT_CLOSE:requestedIssue.url}});
    assert.equal(store.requestedTicket(intake.id)?.settlement?.closed,false);
    assert.deepEqual(store.unsettledTickets().map(item=>item.outcome),['@requested'],'the worker keeps trying');
    await settleObservedTickets(store,intake.id,goal,{env});
    assert.equal(store.requestedTicket(intake.id)?.settlement?.closed,true);
    const bound=settledIntake(store,{requestedIssue,brief,plan:[plan[0]!,{...plan[1]!,ticket:{ref:'#9'}}]});
    const count=calls().length;
    await openTickets(store,bound.id,{env});
    assert.equal(store.requestedTicket(bound.id),undefined);
    assert.equal(calls().slice(count).some(call=>call.args[1]==='comment'||call.args[1]?.endsWith('/sub_issues')),false);
  }finally{store.close();}
});

test('Azure DevOps makes the tickets of a requested work item its children, and closes it with the goal (#1238)',async()=>{
  const {store,env,calls}=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop',workItemType:'Issue',scope:{kind:'parent',value:'12'}});
  try{
    const plan=['csv','json'].map((key,index)=>({key,outcome:'Export '+key,acceptance:[key],covers:[index],dependencies:[],...(index?{ticket:{ref:'AB#7'}}:{})}));
    const intake=settledIntake(store,{requestedIssue:{url:'https://dev.azure.com/acme/Shop/_workitems/edit/9',id:'9',tracker:'azure-devops'},
      brief:{outcome:'Export',acceptance:['csv','json'],dependencies:[]},plan});
    assert.equal((await openTickets(store,intake.id,{env})).notice,undefined);
    const parent={op:'add',path:'/relations/-',value:{rel:'System.LinkTypes.Hierarchy-Reverse',url:'https://dev.azure.com/acme/_apis/wit/workItems/9'}};
    const linked=calls().filter(call=>call.patch?.some(item=>item.path==='/relations/-'));
    assert.deepEqual(linked.map(call=>[call.action,call.id,call.patch!.filter(item=>item.path==='/relations/-')]),
      [['create',undefined,[parent]],['update','7',[parent]]],'the item comes before the parent of the configured scope');
    const said=()=>calls().filter(call=>call.id==='9').map(call=>call.patch!.map(item=>String(item.value)).join('|'));
    assert.match(said()[0]!,/Crucible works on this with these tickets:.*AB#\d+<\/a> Export csv.*AB#7<\/a> Fake/s);
    await settleObservedTickets(store,intake.id,{status:'COMPLETED',outcomeReceipts:plan.map(({key})=>({key,status:'Delivered'}))},{env});
    assert.match(said().at(-1)!,/^Done\|.*Delivered by Crucible.*The tickets of this item:/s);
    assert.equal(store.requestedTicket(intake.id)?.settlement?.closed,true);
  }finally{store.close();}
});

for(const [tracker,ref,opening] of [[{type:'github',repo:'acme/widgets'},'#12','#12: subtract(a, b)'],
  [{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'},'AB#12','AB#12: subtract(a, b)']] as [NonNullable<Project['tracker']>,string,string][])
test(`two open requests never work on one ticket, also when they start in the same moment (${tracker.type}, portal fault 142)`,async()=>{
  const {store,project,env}=fixture(tracker);
  const plan=(more:Parameters<FactoryStore['updateIntake']>[2]={})=>settledIntake(store,{brief:{outcome:'Subtract',acceptance:['It subtracts'],dependencies:[],ticket:{ref}},...more});
  const runs=new Set<string>(),running=async(goal:string)=>runs.has(goal);
  const take=(intake:ReturnType<typeof plan>,reserve=true)=>planTicketHolder(store,store.intake(intake.id),running,{env,reserve});
  const first=plan(),second=plan();
  assert.equal(await take(first,false),undefined);
  assert.equal(await take(second,false),undefined,'neither has it yet');
  const both=await Promise.all([take(first),take(second)]);
  assert.equal(both.filter(holder=>!holder).length,1,'exactly one gets the ticket');
  const [winner,loser]=both[0]?[second,first]:[first,second];
  assert.equal((await take(loser))?.goal.id,winner.id);
  assert.equal(await take(winner),undefined,'its own ticket never stands in its way');
  assert.deepEqual(store.tickets(loser.id),[],'the refused plan notes nothing');
  // A new request that opens with the ticket, or names it as its item, is refused before anything is planned; a mention is not.
  const asks=(text:string,issue?:string)=>requestTicketHolder(store,project,text,issue,running,{env});
  const {url}=store.tickets(winner.id)[0]!.ticket!;
  assert.equal((await asks(opening))?.goal.id,winner.id);
  assert.equal((await asks('Please build '+ref+' now'))?.goal.id,winner.id);
  assert.equal((await asks('Subtract two numbers',url))?.goal.id,winner.id);
  assert.equal(await asks('Add multiply(a, b), like subtract in '+ref),undefined);
  // The repair which that ticket waits for: its plan names the ticket, also by a link that was read, and has one of its own (portal fault 320).
  const repair='Fix the failing test on main. '+url+' waits for it.';
  assert.equal(await asks(repair),undefined);
  const own={outcome:'Fix the failing test on main',acceptance:['It passes'],dependencies:[]};
  const planned=plan({sources:[{status:'read',url,message:0}] as never,brief:own,plan:[{...own,key:'repair',covers:[0],ticket:{title:'Fix the failing test',body:ref+' waits for it.'}}]});
  assert.equal(await take(planned),undefined);
  // The winner runs: only its end frees the ticket, and running it again takes its own ticket.
  store.updateIntake(winner.id,store.intake(winner.id).revision,{temporalAdmission:{workflowId:'w',runId:'r'} as never});
  runs.add(winner.id);
  assert.equal((await take(loser))?.goal.id,winner.id);
  assert.equal(await take(plan({retryFrom:{intake:winner.id,outcome:'outcome'} as never}),false),undefined);
  runs.delete(winner.id);
  assert.equal(await take(loser),undefined,'an ended goal holds nothing');
});

test('a delivery that leaves boxes open keeps the reason the ticket gets (#1274)',async()=>{
  const {store,env,calls}=fixture({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Widgets'});
  try{
    const deliver=async(title:string,met:boolean[],change:NodeJS.ProcessEnv={})=>{
      const intake=settledIntake(store,{brief:{outcome:title,acceptance:[title+' shown',title+' saved'],dependencies:[],ticket:{title,body:'Spec.'}}});
      await openTickets(store,intake.id,{env});
      const settled=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',commit:'abc',met},{env:{...env,...change}});
      return {reason:settled?.settlement?.openBoxes,comment:calls().findLast(call=>call.fields?.['System.History'])!.fields!['System.History']!};
    };
    const short=await deliver('Budgets',[true]);
    assert.equal(short.reason,"The final passing review's criteria could not be matched to the planned acceptance.");
    assert.match(short.comment,/could not be matched to the planned acceptance\./);
    const refused=await deliver('Totals',[true,true],{FAKE_AZ_FAIL_ONCE:'acceptance:VS403474: the field is read-only'});
    assert.match(refused.reason??'',/^Crucible could not tick the acceptance boxes: .*the field is read-only/);
    assert.match(refused.comment,/could not tick the acceptance boxes/);
    assert.equal((await deliver('Loans',[true,false])).reason,'The final review did not confirm: Loans saved');
    assert.equal((await deliver('Funds',[true,true])).reason,undefined);
  }finally{store.close();}
});

test('a settlement that stops halfway says why to whoever asks (#1278)',async()=>{
  const {store,env}=fixture({type:'github',repo:'acme/widgets'}),heard:string[]=[];
  try{
    const acceptance=['Export CSV'],intake=settledIntake(store,{brief:{outcome:'Export',acceptance,dependencies:[],ticket:{title:'Export',body:''}}});
    await openTickets(store,intake.id,{env});
    let asked=0;
    const settled=await settleTicket(store,intake.id,'outcome',{outcome:'Delivered',acceptance,met:[true]},{env,canSettle:()=>asked++===0,interrupted:reason=>heard.push(reason)});
    assert.notEqual(settled?.settlement?.closed,true);
    assert.deepEqual(heard,['The ticket settlement attempt expired.']);
  }finally{store.close();}
});
