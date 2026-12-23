import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openTracker} from '../src/project/tracker.ts';
import {FactoryStore} from '../src/store.ts';
import {openTickets} from '../src/work/tickets.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';

const organization='https://dev.azure.com/acme',config={type:'azure-devops' as const,organization,project:'Shop'};
const typeUsed=(calls:ReturnType<typeof fakeTrackerTools>['calls'])=>{
  const create=calls().find(call=>call.args.includes('--http-method')&&call.args[call.args.indexOf('--http-method')+1]==='POST'&&
    !call.args.some(arg=>arg.startsWith('validateOnly=')));
  return create?.args.find(arg=>arg.startsWith('type='))?.slice(5);
};

test('#80: the work item type follows the project process: Basic Issue, Agile User Story, Scrum Product Backlog Item, CMMI Requirement',async()=>{
  for(const [types,expected] of [
    ['Epic,Issue,Task','Issue'],
    ['Epic,Feature,User Story,Task,Bug,Issue,Test Case','User Story'],
    ['Epic,Feature,Product Backlog Item,Task,Bug','Product Backlog Item'],
    ['Epic,Feature,Requirement,Task,Bug,Issue,Change Request','Requirement']] as const){
    const root=mkdtempSync(join(tmpdir(),'hf-az-type-')),{env,calls}=fakeTrackerTools(root);
    const created=await openTracker(config,root,{...env,FAKE_AZ_TYPES:types})!.create({title:'t',body:'b'});
    assert.equal(created.ok,true,JSON.stringify(created));
    assert.equal(typeUsed(calls),expected);
  }
});

test('#80: a type configured in tracker.workItemType wins, and a missing one fails with the fix',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-type-cfg-')),{env,calls}=fakeTrackerTools(root);
  const tracker=openTracker({...config,workItemType:'Task'},root,{...env,FAKE_AZ_TYPES:'Product Backlog Item,Task'})!;
  assert.equal((await tracker.create({title:'t',body:'b'})).ok,true);assert.equal(typeUsed(calls),'Task');
  const missing=await openTracker({...config,workItemType:'Story'},root,{...env,FAKE_AZ_TYPES:'Product Backlog Item,Task'})!.create({title:'t',body:'b'});
  assert.equal(missing.ok,false);
  assert.match(!missing.ok?missing.reason:'',/Story.*does not exist.*Product Backlog Item.*Task.*tracker\.workItemType/s);
});

test('#80: a project with no known process type names the choices instead of guessing Issue',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-type-unknown-')),{env}=fakeTrackerTools(root);
  const result=await openTracker(config,root,{...env,FAKE_AZ_TYPES:'Epic,Task'})!.create({title:'t',body:'b'});
  assert.equal(result.ok,false);assert.match(!result.ok?result.reason:'',/Epic, Task.*tracker\.workItemType/s);
});

test('#80: the bind-time check reports a missing type or a denied identity, and passes when work items can be created',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-check-')),{env,calls}=fakeTrackerTools(root);
  const ok=await openTracker(config,root,{...env,FAKE_AZ_TYPES:'Product Backlog Item,Task'})!.checkBinding!();
  assert.deepEqual(ok,{ok:true,value:{type:'Product Backlog Item',closedState:'Done'}});
  assert.equal(calls().some(call=>call.args.some(arg=>arg.startsWith('validateOnly='))),true,'creation is validated without creating a work item');
  assert.equal(typeUsed(calls),undefined,'the check creates nothing');
  const absent=await openTracker({...config,workItemType:'Story'},root,env)!.checkBinding!();
  assert.equal(absent.ok,false);assert.match(!absent.ok?absent.reason:'',/Story.*does not exist.*tracker\.workItemType/s);
  const denied=await openTracker(config,root,{...env,FAKE_AZ_DENY_CREATE:'1'})!.checkBinding!();
  assert.equal(denied.ok,false);assert.match(!denied.ok?denied.reason:'',/cannot create.*Issue.*Create work item permission/s);
});

test('#81: a description over 32 KB is sent in a body file, never as a command-line argument (create, comment and close)',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-long-')),{env,calls}=fakeTrackerTools(root);
  const tracker=openTracker({...config,areaPath:'Shop\\Web'},root,env)!;
  const body=Array.from({length:700},(_,index)=>`Line ${index}: <spec> & 100% of the long outcome text`).join('\n');
  assert.ok(body.length>32*1024);
  const created=await tracker.create({title:'Long spec',body,acceptance:['Totals correct']});
  assert.equal(created.ok,true,JSON.stringify(created));
  const ref=created.ok?created.value:undefined!;
  assert.equal((await tracker.comment(ref,body)).ok,true);
  assert.equal((await tracker.close(ref,body)).ok,true);
  const sent=calls();
  assert.ok(sent.length>=4);
  for(const call of sent)for(const arg of call.args)assert.ok(arg.length<400,`${call.args.slice(0,4).join(' ')} has an argument of ${arg.length} characters`);
  const write=sent.filter(call=>call.patch?.some(op=>op.path==='/fields/System.Description'));
  assert.equal(write.length,1);
  const description=String(write[0]!.patch!.find(op=>op.path==='/fields/System.Description')!.value);
  assert.ok(description.length>32*1024,'the file carries the whole description');
  assert.ok(description.includes('Line 699: &lt;spec&gt; &amp; 100&#37; of the long'));
  assert.equal(write[0]!.patch!.find(op=>op.path==='/fields/System.Title')!.value,'Long spec');
  assert.equal(write[0]!.patch!.find(op=>op.path==='/fields/System.AreaPath')!.value,'Shop\\Web');
  const history=sent.filter(call=>call.patch?.some(op=>op.path==='/fields/System.History'));
  assert.equal(history.length,2,'the comment and the closing comment travel in files too');
});

test('#80: a binding failure is recorded once for the goal with the fix, not as each ticket\'s own text, and stops further attempts',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-goal-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[],tracker:{...config,workItemType:'Story'}});
  const {env,calls}=fakeTrackerTools(root);
  try{
    const outcome=(key:string)=>({key,outcome:'Outcome '+key,acceptance:[key],covers:[0],dependencies:[]});
    const draft=store.createIntake('p','Many tickets');
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,notes:'n',brief:{outcome:'Many',acceptance:['a'],dependencies:[]},
      plan:[outcome('a'),outcome('b'),outcome('c')]});
    const opened=await openTickets(store,intake.id,{env:{...env,FAKE_AZ_TYPES:'Product Backlog Item,Task'}});
    assert.equal(opened.tickets.length,3);
    assert.equal(opened.notice!.match(/does not exist/g)?.length,1,'the notice names the failure once');
    assert.match(opened.notice!,/tracker\.workItemType/);
    for(const ticket of opened.tickets){
      assert.equal(ticket.ticket,undefined);
      assert.match(ticket.reason!,/crucible setup status/);
      assert.doesNotMatch(ticket.reason!,/VS402323|does not exist/,'a ticket does not carry the tracker error text');
    }
    assert.equal(calls().length,1,'one lookup for the goal, not one attempt per ticket');
  }finally{store.close();}
});

test('#80: a denied identity stops the goal after one create attempt and the notice carries the permission fix',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-denied-')),repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[],tracker:config});
  const {env,calls}=fakeTrackerTools(root);
  try{
    const outcome=(key:string)=>({key,outcome:'Outcome '+key,acceptance:[key],covers:[0],dependencies:[]});
    const draft=store.createIntake('p','Many tickets');
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,notes:'n',brief:{outcome:'Many',acceptance:['a'],dependencies:[]},
      plan:[outcome('a'),outcome('b')]});
    const opened=await openTickets(store,intake.id,{env:{...env,FAKE_AZ_DENY_CREATE:'1'}});
    assert.match(opened.notice!,/cannot create Issue work items.*Create work item/s);
    assert.equal(calls().filter(call=>call.args.includes('POST')).length,1);
    assert.deepEqual(opened.tickets.map(ticket=>/crucible setup status/.test(ticket.reason??'')),[true,true]);
  }finally{store.close();}
});

test('review of #80: a work item closes in its process\'s Completed state, and the queue leaves Completed and Removed items out',async t=>{
  for(const [types,type,closed,open] of [
    ['Epic,Issue,Task','Issue','Done',['To Do','Doing']],
    ['Epic,Feature,User Story,Task,Bug,Issue','User Story','Closed',['New','Active','Resolved']],
    ['Epic,Feature,Product Backlog Item,Task,Bug','Product Backlog Item','Done',['New','Approved','Committed']],
    ['Epic,Feature,Requirement,Task,Bug,Issue','Requirement','Closed',['Proposed','Active','Resolved']]] as const){
    const root=mkdtempSync(join(tmpdir(),'hf-az-closed-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const {env,calls}=fakeTrackerTools(root);
    const items=join(root,'items.json');
    const finished=[closed,'Removed','Done','Closed'].filter((state,index,all)=>all.indexOf(state)===index);
    writeFileSync(items,JSON.stringify([...open.map((state,index)=>({id:100+index,title:state,state,type})),
      ...finished.map((state,index)=>({id:200+index,title:state,state,type}))]));
    const tracker=openTracker(config,root,{...env,FAKE_AZ_TYPES:types})!;
    const created=await tracker.create({title:'t',body:'b'});
    assert.equal(created.ok,true,JSON.stringify(created));
    const ref=created.ok?created.value:undefined!;
    assert.equal((await tracker.close(ref,'Delivered')).ok,true);
    assert.equal(calls().at(-1)!.fields!['System.State'],closed,types);
    // The queue lists only the open states: Closed on Agile and CMMI, and Removed, are not open (on Basic a 'Closed' or
    // 'Removed' state does not exist, so the fixture's items in them are listed only where the process has no such state).
    const queue=await openTracker(config,root,{...env,FAKE_AZ_TYPES:types,FAKE_AZ_ITEMS_FILE:items})!
      .listOpen({include:[...open.map((_,index)=>String(100+index)),...finished.map((_,index)=>String(200+index))]});
    assert.ok(queue.ok,!queue.ok?queue.reason:'');
    const states=queue.value.map(issue=>issue.title);
    for(const state of open)assert.ok(states.includes(state),`${types}: ${state} is open`);
    assert.ok(!states.includes(closed),`${types}: ${closed} is closed`);
    if(type!=='Issue')assert.ok(!states.includes('Removed')||type==='Requirement',`${types}: Removed is not open`);
  }
});

test('review of #80: acceptance after a close reads the process\'s closed state, and a configured closedState wins and is checked',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-closed-cfg-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {env,calls}=fakeTrackerTools(root);
  const agile={...env,FAKE_AZ_TYPES:'Epic,User Story,Task'};
  const tracker=openTracker(config,root,agile)!;
  const created=await tracker.create({title:'t',body:'b',acceptance:['Totals correct']});
  assert.ok(created.ok);
  const ref=created.value;
  const marked=await openTracker(config,root,{...agile,FAKE_AZ_STATE:'Closed'})!
    .markAcceptance(ref,[{text:'Totals correct',met:true}],{writtenHash:created.value.acceptanceHash,closed:true});
  assert.equal(marked.ok,true,JSON.stringify(marked));
  const stillOpen=await openTracker(config,root,{...agile,FAKE_AZ_STATE:'Active'})!
    .markAcceptance(ref,[{text:'Totals correct',met:true}],{writtenHash:created.value.acceptanceHash,closed:true});
  assert.deepEqual(stillOpen,{ok:false,reason:'The work item is open.'});

  const configured=openTracker({...config,closedState:'Resolved'},root,agile)!;
  assert.equal((await configured.close(ref,undefined)).ok,true);
  assert.equal(calls().at(-1)!.fields!['System.State'],'Resolved');
  assert.deepEqual(await configured.checkBinding!(),{ok:true,value:{type:'User Story',closedState:'Resolved'}});
  assert.deepEqual(await tracker.checkBinding!(),{ok:true,value:{type:'User Story',closedState:'Closed'}});
  const wrong=await openTracker({...config,closedState:'Done'},root,agile)!.checkBinding!();
  assert.equal(wrong.ok,false);
  assert.match(!wrong.ok?wrong.reason:'',/closedState 'Done' is not a state of User Story.*New, Active, Resolved, Closed, Removed/s);
  assert.equal(!wrong.ok&&wrong.binding,true);
  // A project whose type list carries no states is asked for the chosen type's states.
  const bare=await openTracker(config,root,{...agile,FAKE_AZ_TYPES_WITHOUT_STATES:'1'})!.checkBinding!();
  assert.deepEqual(bare,{ok:true,value:{type:'User Story',closedState:'Closed'}});
  assert.ok(calls().some(call=>call.action==='workItemTypeStates'&&call.args.includes('type=User Story')));
});

test('review of #80: a transient or ambiguous failure never latches the goal\'s binding; a lost sign-in is retried once',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-transient-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {env,calls}=fakeTrackerTools(root);
  // A token refresh that fails once is retried, and the create succeeds.
  const refreshed=await openTracker(config,root,{...env,FAKE_AZ_FAIL_ONCE:'create:ERROR: AADSTS50173: The provided grant has expired.'})!.create({title:'t',body:'b'});
  assert.equal(refreshed.ok,true,JSON.stringify(refreshed));
  assert.equal(calls().filter(call=>call.action==='create').length,2);
  rmSync(env.FAKE_TRACKER_LOG+'.failed-once');
  // Broad words (permission, VS403, authentication) without a validated code are a failure of this ticket only.
  for(const message of ['ERROR: VS403403: Access denied for a moment, try again','ERROR: The service is unavailable (permission cache refreshing)']){
    const failed=await openTracker(config,root,{...env,FAKE_AZ_FAIL_ONCE:'create:'+message})!.create({title:'t',body:'b'});
    assert.equal(failed.ok,false);
    assert.equal(!failed.ok&&failed.binding,undefined,message);
    rmSync(env.FAKE_TRACKER_LOG+'.failed-once');
  }
  // A goal's first ticket hits a passing error: the next ticket is still attempted and created.
  const repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const store=new FactoryStore(join(root,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[],tracker:config});
  try{
    const outcome=(key:string)=>({key,outcome:'Outcome '+key,acceptance:[key],covers:[0],dependencies:[]});
    const draft=store.createIntake('p','Two tickets');
    const intake=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,notes:'n',brief:{outcome:'Two',acceptance:['a'],dependencies:[]},
      plan:[outcome('a'),outcome('b')]});
    const opened=await openTickets(store,intake.id,{env:{...env,FAKE_AZ_FAIL_ONCE:'create:ERROR: VS403403: Access denied, please retry'}});
    assert.equal(opened.tickets.filter(ticket=>ticket.ticket).length,1,JSON.stringify(opened));
    assert.doesNotMatch(opened.tickets.find(ticket=>!ticket.ticket)!.reason!,/crucible setup status/);
  }finally{store.close();}
});

test('review of #80: a failed work item type lookup is not remembered, and a hung az call ends at the tracker timeout',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-retry-type-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {env}=fakeTrackerTools(root);
  const tracker=openTracker(config,root,{...env,FAKE_AZ_FAIL_ONCE:'workItemTypes:ERROR: Connection reset by peer'})!;
  const first=await tracker.create({title:'t',body:'b'});
  assert.equal(first.ok,false);
  assert.match(!first.ok?first.reason:'',/az devops invoke --resource workItemTypes failed: ERROR: Connection reset/);
  assert.equal((await tracker.create({title:'t',body:'b'})).ok,true,'the next ticket reads the types again');
  const started=Date.now();
  const hung=await openTracker(config,root,{...env,FAKE_AZ_SLEEP_MS:'5000'},{timeoutMs:500})!.checkBinding!();
  assert.equal(hung.ok,false);
  assert.match(!hung.ok?hung.reason:'',/timed out/);
  assert.equal(!hung.ok&&hung.binding,undefined);
  assert.ok(Date.now()-started<3000,`took ${Date.now()-started} ms`);
});
