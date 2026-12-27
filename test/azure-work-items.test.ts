import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {acceptanceSection,openTracker} from '../src/project/tracker.ts';
import {workItemHtml} from '../src/project/work-item-html.ts';
import {workItemText} from '../src/project/work-item-text.ts';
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
  assert.ok(description.includes('Line 699: &lt;spec&gt; &amp; 100% of the long'));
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
    .markAcceptance(ref,[{text:'Totals correct',met:true}],{writtenHash:created.value.acceptanceHash});
  assert.equal(marked.ok,true,JSON.stringify(marked));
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
  assert.match(!first.ok?first.reason:'',/az devops invoke --resource workItemTypes: ERROR: Connection reset/);
  assert.equal((await tracker.create({title:'t',body:'b'})).ok,true,'the next ticket reads the types again');
  const started=Date.now();
  const hung=await openTracker(config,root,{...env,FAKE_AZ_SLEEP_MS:'5000'},{timeoutMs:500})!.checkBinding!();
  assert.equal(hung.ok,false);
  assert.match(!hung.ok?hung.reason:'',/timed out/);
  assert.equal(!hung.ok&&hung.binding,undefined);
  assert.ok(Date.now()-started<3000,`took ${Date.now()-started} ms`);
});

test('#933: a work item reads as text, and acceptance is recognised after Azure DevOps rewrote its HTML',async()=>{
  assert.equal(workItemText('<div>A &amp;lt; B &#9744; &quot;q&quot;</div><ul><li>one </li><li>two</li> </ul><a target="_blank" href="https://x.example/a">see</a>&nbsp;<<b>script>'),
    'A &lt; B \u2610 "q"\n\n- one\n- two\n\nsee (https://x.example/a) script>');
  const root=mkdtempSync(join(tmpdir(),'hf-az-accept-')),{env,calls}=fakeTrackerTools(root),acceptance=['Shows "50%" & <b>','Second'];
  const tracker=openTracker(config,root,env)!,created=await tracker.create({title:'t',body:'b',acceptance});
  assert.ok(created.ok&&created.value.acceptanceHash,JSON.stringify(created));
  if(!created.ok)return;
  const mark=(met:boolean[])=>tracker.markAcceptance(created.value,acceptance.map((text,index)=>({text,met:met[index]!})),{writtenHash:created.value.acceptanceHash});
  assert.deepEqual(await mark([true,false]),{ok:true,value:{ticked:[acceptance[0]],complete:true,repeated:[]}});
  assert.deepEqual(await mark([false,true]),{ok:true,value:{ticked:['Second'],complete:true,repeated:[]}},'an earlier tick stays');
  assert.equal(calls().at(-1)!.patch![1]!.value,'<ul><li>\u2611 Shows &quot;50%&quot; &amp; &lt;b&gt;  </li><li>\u2611 Second  </li> </ul>');
});

const field=(call:{patch?:{path:string;value:unknown}[]}|undefined,name:string)=>call?.patch?.find(op=>op.path==='/fields/'+name)?.value as string|undefined;

test('#933: a ticket shows as formatted text in Azure DevOps, with its links, tag and one acceptance list',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-look-')),{env,calls}=fakeTrackerTools(root),acceptance=['Shows `a<b`','Second'];
  execFileSync('git',['init','-q'],{cwd:root,windowsHide:true});
  execFileSync('git',['remote','add','origin','https://dev.azure.com/acme/Shop/_git/shop'],{cwd:root,windowsHide:true});
  const at='Uses `Map<K>` & **bold** <b>\n\n- one\n\n',footer='_Crucible intake 1, outcome `month_totals`._';
  const body=`${at}${acceptanceSection(acceptance)}\n\n## Delivery\n\n${footer}`;
  const item=(id:number)=>`https://dev.azure.com/acme/Shop/_workitems/edit/${id}`;
  const open=(scope?:object,extra={})=>openTracker({...config,...(scope?{scope}:{})} as typeof config,root,{...env,...extra})!;
  const created=await open({kind:'tag',value:'widgets'}).create({title:'Show `total` in src/**/*.ts and test/**/*.ts',body,acceptance,acceptanceOffset:at.length,dependsOn:[item(3),item(3)],related:[item(4)]});
  assert.ok(created.ok&&created.value.acceptanceHash,JSON.stringify(created));
  const sent=calls().at(-1)!;
  assert.equal(field(sent,'System.Title'),'Show total in src/**/*.ts and test/**/*.ts');
  assert.equal(field(sent,'System.Tags'),'widgets','it joins the chosen queue');
  assert.equal(field(sent,'System.Description'),'<p>Uses <code>Map&lt;K&gt;</code> &amp; <strong>bold</strong> &lt;b&gt;</p>\n<ul>\n<li>one</li>\n</ul>'+
    '<h2>Delivery</h2>\n<p><em>Crucible intake 1, outcome <code>month_totals</code>.</em></p>');
  assert.equal(field(sent,'Microsoft.VSTS.Common.AcceptanceCriteria'),'<ul><li>\u2610 Shows <code>a&lt;b</code></li><li>\u2610 Second</li></ul>');
  assert.deepEqual(sent.patch!.filter(op=>op.path==='/relations/-').map(op=>op.value),[['Dependency-Reverse',3],['Related',4]]
    .map(([rel,id])=>({rel:'System.LinkTypes.'+rel,url:'https://dev.azure.com/acme/_apis/wit/workItems/'+id})));
  assert.deepEqual(await open().findByBodyMarker(footer,'2026-01-01T00:00:00Z'),{ok:true,value:{tracker:'azure-devops',id:'7',url:item(7)}});

  // The commit and the work item it names lead there, and the marker is not displayed.
  const marker='<!-- Crucible settlement 1 -->',sha='a'.repeat(40);
  if(!created.ok)return;
  await open().comment(created.value,`In commit ${sha}, see AB#3.\n\n${marker}`);
  assert.equal(field(calls().at(-1),'System.History'),`<p>In commit <a href="https://dev.azure.com/acme/Shop/_git/shop/commit/${sha}">aaaaaaaa</a>, see <a href="${item(3)}">AB#3</a>.</p>\n`+
    '<div style="display:none">Crucible settlement 1</div>');
  assert.deepEqual(await open().findCommentByBodyMarker(created.value,marker),{ok:true,value:true});
  assert.deepEqual(await open().findCommentByBodyMarker(created.value,'<!-- Crucible settlement 2 -->'),{ok:true,value:false});

  await open({kind:'parent',value:'12'}).create({title:'t',body:'b'});
  assert.deepEqual(calls().at(-1)!.patch!.at(-1)!.value,{rel:'System.LinkTypes.Hierarchy-Reverse',url:'https://dev.azure.com/acme/_apis/wit/workItems/12'});
  // A refusal that names no link costs the parent first; the dependency stays.
  const linksOf=(call:ReturnType<typeof calls>[number])=>call.patch!.filter(op=>op.path==='/relations/-').map(op=>(op.value as {rel:string}).rel.split('.').at(-1));
  assert.ok((await open(undefined,{FAKE_AZ_FAIL_ONCE:'create:ERROR: TF201036: You cannot add a Child link.'})
    .create({title:'t',body:'b',dependsOn:[item(3)],parent:{tracker:'azure-devops',id:'9',url:item(9)}})).ok);
  assert.deepEqual(calls().filter(call=>call.action==='create').slice(-2).map(linksOf),[['Dependency-Reverse','Hierarchy-Reverse'],['Dependency-Reverse']]);
  await open({kind:'area',value:'Shop\\Web'}).create({title:'t',body:'b'});
  assert.equal(field(calls().at(-1),'System.AreaPath'),'Shop\\Web');
  await open({kind:'tag',value:'widgets',inferred:true}).create({title:'t',body:'b'});
  assert.equal(field(calls().at(-1),'System.Tags'),undefined,'an inferred scope is only a guess');
  assert.equal((await open({kind:'parent',value:'12'},{FAKE_AZ_MISSING_LINK:'99'}).create({title:'t',body:'b',dependsOn:[item(3),item(99)]})).ok,true,'a deleted item does not stop the ticket');
  assert.deepEqual(calls().at(-1)!.patch!.filter(op=>op.path==='/relations/-').map(op=>(op.value as {url:string}).url.split('/').at(-1)),['3','12'],'the other links stay');
});

test('#933: a type whose form has no Acceptance Criteria field shows and ticks the list in the description',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-basic-')),{env,calls}=fakeTrackerTools(root),acceptance=['Shows `a<b`','Second'];
  const tracker=openTracker(config,root,{...env,FAKE_AZ_FORM_WITHOUT_ACCEPTANCE:'1'})!;
  const created=await tracker.create({title:'t',body:`Before\n\n${acceptanceSection(acceptance)}\n\nAfter`,acceptance});
  assert.ok(created.ok&&created.value.acceptanceHash,JSON.stringify(created));
  assert.equal(field(calls().at(-1),'Microsoft.VSTS.Common.AcceptanceCriteria'),undefined);
  assert.equal(field(calls().at(-1),'System.Description'),'<p>Before</p><h2>Acceptance</h2><ul><li>\u2610 Shows <code>a&lt;b</code></li><li>\u2610 Second</li></ul><p>After</p>');
  if(!created.ok)return;
  const marked=await tracker.markAcceptance(created.value,acceptance.map((text,index)=>({text,met:index===1})),{writtenHash:created.value.acceptanceHash});
  assert.deepEqual(marked,{ok:true,value:{ticked:['Second'],complete:true,repeated:[]}});
  const read=await tracker.read(created.value);
  assert.equal(read.ok&&read.value.body,'Before\n\n## Acceptance\n\n- [ ] Shows `a<b`\n- [x] Second\n\nAfter');
  const changed=await tracker.markAcceptance(created.value,[{text:'Other',met:true}],{writtenHash:created.value.acceptanceHash});
  assert.match((changed.ok&&changed.value.conflict)||'',/could not verify the acceptance list/);
});

test('#933: a list and markers written before the text was formatted are still recognised',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-az-old-')),{env,calls}=fakeTrackerTools(root),acceptance=['Shows `a`'];
  const tracker=openTracker(config,root,env)!,created=await tracker.create({title:'t',body:'b',acceptance});
  assert.ok(created.ok);
  if(!created.ok)return;
  writeFileSync(join(root,'calls.jsonl.acceptance'),'<ul><li>\u2610 Shows `a` </li> </ul>');
  assert.deepEqual(await tracker.markAcceptance(created.value,[{text:'Shows `a`',met:true}],{writtenHash:created.value.acceptanceHash}),{ok:true,value:{ticked:acceptance,complete:true,repeated:[]}});
  writeFileSync(env.FAKE_TRACKER_LOG+'.az.comments',JSON.stringify({7:['Done<br><br>Crucible settlement 1']}));
  assert.deepEqual(await tracker.findCommentByBodyMarker(created.value,'<!-- Crucible settlement 1 -->'),{ok:true,value:true});
  // Only the field that Crucible wrote counts, not a list of the same items in the description, and never a quote of a marker.
  writeFileSync(join(root,'calls.jsonl.acceptance'),'<ul><li>\u2610 Changed by the owner </li> </ul>');
  writeFileSync(env.FAKE_TRACKER_LOG+'.az.created',JSON.stringify([{id:7,fields:{'System.Description':'<h2>Acceptance </h2><ul><li>\u2610 Shows `a` </li> </ul>'}}]));
  const marked=await tracker.markAcceptance(created.value,[{text:'Shows `a`',met:true}],{writtenHash:created.value.acceptanceHash});
  assert.match((marked.ok&&marked.value.conflict)||'',/could not verify/);
  writeFileSync(env.FAKE_TRACKER_LOG+'.az.comments',JSON.stringify({7:['<blockquote><blockquote>x</blockquote><div>Crucible settlement 1</div></blockquote>']}));
  assert.deepEqual(await tracker.findCommentByBodyMarker(created.value,'<!-- Crucible settlement 1 -->'),{ok:true,value:false});
  // An unclosed comment in the text does not swallow the marker.
  await tracker.comment(created.value,'Parse error at\n<!-- header\nmore.\n\n<!-- Crucible settlement 3 -->');
  assert.match(field(calls().at(-1),'System.History')!,/&lt;!-- header<br>more\./);
  assert.deepEqual(await tracker.findCommentByBodyMarker(created.value,'<!-- Crucible settlement 3 -->'),{ok:true,value:true});
});

test('#933: Markdown reads back as it was written, after Azure DevOps rewrote it',()=>{
  const links={workItem:(id:string)=>'https://dev.azure.com/acme/Shop/_workitems/edit/'+id};
  // Azure DevOps ends the text of a block with a space.
  const stored=(markdown:string)=>workItemHtml(markdown,links).replace(/([^>\s])(<\/(?:li|p|h\d|ul|ol)>)/g,'$1 $2');
  for(const text of ['src/**/*.ts and test/**/*.ts','> **no** ~~old rule~~\n> _new_','3. a\n4. b\n   - c\n   - d','## Head\n\nText `a<b` &copy; & more\n\n- one\n- two',
    '```\nif(a<b)\n\n  next();\n```','<b>raw</b> &amp; x','Done\n\n<!-- Crucible settlement 1 -->'])
    assert.equal(workItemText('<div></div>'+stored(text)).replace(/^ {2,}(?=-)/gm,'   '),text.replace('&amp;','&'));
  assert.equal(workItemHtml('[x](javascript:alert) [y](https://e.example/a)',links),'<p>x (javascript:alert) <a href="https://e.example/a">y</a></p>');
});

test('#933: reading a hostile work item text takes no quadratic time',()=>{
  const started=Date.now();
  for(const text of ['<ul>'+' '.repeat(100_000)+'x','<ul>'+'\n'.repeat(100_000)+'x','<blockquote>'.repeat(40_000),'<p>'+'<code>'.repeat(40_000),'<p>'+'<ul><li>'.repeat(20_000)])workItemText(text);
  assert.ok(Date.now()-started<3000,`took ${Date.now()-started} ms`);
});
