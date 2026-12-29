import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {loadProject} from '../src/project/project.ts';
import {ownerRoundOf,planningQuestion} from '../src/state/planning-question.ts';
import {planningQuestionNotice} from '../src/superagent/watch-events.ts';
import {failedPlanningAnswers,ownerDecisionsReply} from '../src/work/intake-workflow.ts';
import {commitProjectFile,startFixture} from './superagent-start-fixture.ts';

const lintCheck={name:'lint',executable:process.execPath,args:['--lint']};

function watchEvents(state:string){
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'),{readOnly:true});
  try{return db.prepare("SELECT recipient,kind,body FROM watch_events WHERE body LIKE '%start grant%'").all()
    .map(row=>({recipient:row.recipient,kind:row.kind,...JSON.parse(String(row.body))}));}
  finally{db.close();}
}

test('a stale start grant says which check changed, old against new, and keeps changes machine-readable (#52)',t=>{
  const f=startFixture(t,{checks:[{name:'test',executable:'npm',args:['test']},{name:'coverage',executable:'npm',args:['run','cov']}]});
  const approved=f.grant();
  assert.deepEqual(approved.checkPolicy?.checks.map(check=>check.name),['test','coverage']);
  f.configure({checks:[{name:'test',executable:'npm',args:['run','test:fast']},{name:'lint',executable:'npm',args:['run','lint']}],timeouts:{check:900_000}});
  const status=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent;
  const [grant]=status.agents[0].grants;
  assert.ok(grant.changes.includes('checks'));
  assert.deepEqual(grant.checkChanges?.slice(0,3),['test command npm test -> npm run test:fast','lint added (npm run lint)','coverage removed']);
  assert.match(grant.checkChanges.join(';'),/timeout \d+ -> 900000/);
  assert.match(status.registration.reason,/stale: checks \(test command npm test -> npm run test:fast; lint added \(npm run lint\); coverage removed/);
  f.refuse(f.intake,/checks changed \(test command npm test -> npm run test:fast.*lint added/);
  assert.match(f.run(['superagent','list']).stdout,/start for sample is stale: checks \(test command npm test -> npm run test:fast/);
});

test('a legacy start grant without a snapshot recovers the approved checks from project file history, else lists the current ones (#52)',t=>{
  const f=startFixture(t);
  f.git('add','crucible.json');
  f.git('commit','-m','Approved checks');
  const approved=f.grant();
  // An older grant stored only the hash.
  const legacy=()=>{
    const {checkPolicy:_policy,...rest}=f.queue.superagents.get(f.name).startGrants![0]!;
    return rest;
  };
  const db=new DatabaseSync(join(f.state,'watcher','queue.sqlite'));
  try{db.prepare('UPDATE watch_superagents SET start_grants=? WHERE name=?').run(JSON.stringify([legacy()]),f.name);}finally{db.close();}
  assert.equal(f.queue.superagents.get(f.name).startGrants![0]!.checkPolicy,undefined);
  f.configure({checks:[...f.original.checks,lintCheck]});
  f.git('add','crucible.json');
  f.git('commit','-m','Add lint');
  const reason=()=>JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent.registration.reason as string;
  assert.match(reason(),/stale: checks \(lint added \(.*--lint\)\)/);
  // When the approved version is not in the file's history, the status says the commands were not recorded.
  const unknown=JSON.stringify([{...legacy(),checksHash:approved.checksHash.replace(/^./,character=>character==='0'?'1':'0')}]);
  const other=new DatabaseSync(join(f.state,'watcher','queue.sqlite'));
  try{other.prepare('UPDATE watch_superagents SET start_grants=? WHERE name=?').run(unknown,f.name);}finally{other.close();}
  assert.match(reason(),/not recorded with this grant.*lint \(/);
});

test('a delivery that changes the checks queues a stale start grant notice and records its passing checks for setup status (#52)',async t=>{
  const f=startFixture(t);
  f.grant();
  const {settleTicket}=await import('../src/work/tickets.ts');
  const goal=f.store.createIntake(f.original.id,'Add lint.');
  f.store.claimTicket({intake:goal.id,outcome:'feature',title:'Add lint',reason:'local'});
  f.configure({checks:[...f.original.checks,lintCheck]});
  const commit=commitProjectFile(f,'Add lint');
  await settleTicket(f.store,goal.id,'feature',{outcome:'Delivered',commit});
  const [notice,...rest]=watchEvents(f.state);
  assert.equal(rest.length,0);
  assert.equal(notice.recipient,f.name);
  assert.equal(notice.kind,'escalation');
  assert.match(notice.reason,/start grant for lookout is now stale.*lint added.*re-approve with crucible superagent permissions lookout --grant start --project 'sample'/s);
  // Settling again, or delivering a goal that leaves the checks alone, adds nothing.
  await settleTicket(f.store,goal.id,'feature',{outcome:'Delivered',commit});
  assert.equal(watchEvents(f.state).length,1);
  // The goal that added lint ran under the old contract, so lint still has no passing run.
  const before=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).checks;
  assert.deepEqual(before.unverified,['lint']);
  // The next goal captures the new contract; the Runner passes both checks at its delivery, so setup status stops asking for a run.
  f.store.registerProject(loadProject(f.config));
  const next=f.store.createIntake(f.original.id,'Use JSON.');
  f.store.claimTicket({intake:next.id,outcome:'feature',title:'Use JSON',reason:'local'});
  await settleTicket(f.store,next.id,'feature',{outcome:'Delivered',commit:commitProjectFile(f,'Use JSON')});
  assert.equal(watchEvents(f.state).length,1,'a delivery that leaves the checks alone adds no notice');
  const status=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout);
  assert.equal(status.checks.status,'done',JSON.stringify(status.checks));
  assert.deepEqual(status.checks.unverified,[]);
  assert.equal(status.readiness.find((row:{kind:string})=>row.kind==='checks').status,'done');
});

test('approving a stale start grant again settles every notice up to the approved checks, and so does a delivery that restores them (#1018)',async t=>{
  const f=startFixture(t);
  f.grant();
  const {settleTicket}=await import('../src/work/tickets.ts'),{WatchQueue}=await import('../src/superagent/watch-queue.ts');
  const deliver=async(name:string,checks:typeof f.original.checks)=>{
    const goal=f.store.createIntake(f.original.id,name);
    f.store.claimTicket({intake:goal.id,outcome:'feature',title:name,reason:'local'});
    f.configure({checks});
    await settleTicket(f.store,goal.id,'feature',{outcome:'Delivered',commit:commitProjectFile(f,name)});
  };
  const queue=new WatchQueue(f.state);
  try{
    const open=()=>queue.superagents.snapshot().events.filter(item=>item.event.grantHolder===f.name&&item.status!=='handled').map(item=>item.event.id);
    // Two deliveries change the checks before the owner acts: the approval covers the second state, which settles both notices.
    await deliver('Add lint',[...f.original.checks,lintCheck]);
    await deliver('Rename lint',[...f.original.checks,{...lintCheck,name:'style'}]);
    assert.equal(open().length,2);
    // A delivery the approved project file does not show yet keeps its own notice.
    queue.noticeStaleStartGrant({id:'later-checks',superagent:f.name,project:f.original.id,goal:'g',reason:'Stale.',checksHash:'later'});
    f.grant();
    assert.deepEqual(open(),['later-checks']);
    await deliver('Drop lint',f.original.checks);
    assert.equal(open().length,2);
    // Back to the approved checks: nothing is stale any more.
    await deliver('Restore lint',[...f.original.checks,{...lintCheck,name:'style'}]);
    assert.deepEqual(open(),[]);
  }finally{queue.close();}
});

test('checks that have not run say what verification is asked for and the readiness row agrees (#52)',t=>{
  const f=startFixture(t);
  f.grant();
  commitProjectFile(f,'Commit the project file');
  const status=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout);
  assert.equal(status.checks.status,'missing');
  assert.match(status.checks.reason,/no passing run with its current command.*--verify-checks/s);
  const row=status.readiness.find((entry:{kind:string})=>entry.kind==='checks');
  assert.equal(row.status,'missing');
  assert.doesNotMatch(row.reason,/are configured/);
  assert.equal(row.reason,status.checks.reason);
});

test('the resume digest names which check changed for a stale start grant (#52, #55)',async t=>{
  const f=startFixture(t,{checks:[{name:'test',executable:'npm',args:['test']}]});
  f.grant();
  f.configure({checks:[{name:'test',executable:'npm',args:['run','test:fast']},{name:'lint',executable:'npm',args:['run','lint']}]});
  const {completeResumeDigest}=await import('../src/superagent/superagent-resume-sources.ts');
  const digest=await completeResumeDigest(f.state,f.queue.resumeDigest(f.name),f.queue.superagents.get(f.name).startGrants);
  assert.equal(digest.ownerBlockers.length,1);
  assert.match(digest.ownerBlockers[0]!.detail,/stale \(checks \(test command npm test -> npm run test:fast; lint added \(npm run lint\)\)\)/);
});

// Live run: goal "lint-check" delivered a change to the project's checks, and the superagent's next request was accepted on the old
// start grant. The rule (#42, #52): the grant covers the project's checks as the next intake reads them from the registered project file.
// A delivery that changes them makes the grant stale, unless the grant was approved while the project was a bootstrap repository and the
// change is the project's own delivered setup ticket (#42). These replay the delivery through the real Git publication.
async function deliverLint(f:ReturnType<typeof startFixture>,{checkedOut=true}={}){
  const {GitDelivery}=await import('../src/project/git.ts');
  commitProjectFile(f,'Configure');
  const project={repo:f.repo,target:'main'},delivery=new GitDelivery();
  const base=await delivery.target(project);
  if(!checkedOut)f.git('checkout','-b','elsewhere');
  else f.git('checkout','-b','candidate');
  f.configure({checks:[...f.original.checks,lintCheck]});
  const candidate=commitProjectFile(f,'Add lint');
  f.git('checkout',checkedOut?'main':'elsewhere');
  await delivery.publish(project,candidate,base);
  return candidate;
}

test('a request after a delivery that added a check to a project with checks is refused as stale, whether or not the target is checked out (live run)',async t=>{
  const f=startFixture(t);
  f.grant();
  await deliverLint(f);
  f.refuse(f.intake,/checks changed \(lint added \(.*--lint\)\)/);
});

test('a request after a delivery to a target that is not checked out is refused as stale (live run)',async t=>{
  const f=startFixture(t);
  f.grant();
  await deliverLint(f,{checkedOut:false});
  f.refuse(f.intake,/checks changed \(lint added/);
});

// Public #67: a superagent with owner authority re-approves its own stale start grant; the owner decided that needs nothing more.
const selfCheck=(name:string,extra:Record<string,unknown>={})=>({name,executable:process.execPath,args:['--'+name],...extra});
// The top-level coverage setting declares the `coverage` check.
const cov=(minLines?:number,baseline?:string)=>({executable:process.execPath,args:['--cov'],report:'lcov.info',...minLines===undefined?{}:{minLines},...baseline?{baseline}:{}});

function selfApprovalFixture(t:TestContext){
  const f=startFixture(t,{checks:[selfCheck('test')],coverage:cov(80)});
  const owner=(...args:string[])=>f.run(['superagent','permissions',f.name,...args]);
  const self=(...args:string[])=>f.run(['superagent','permissions',f.name,...args],f.name);
  const refused=(result:ReturnType<typeof f.run>,reason:RegExp)=>{
    assert.equal(result.status,1,result.stdout+result.stderr);
    assert.match(result.stderr,reason);
  };
  const enable=()=>{
    assert.equal(owner('--grant','owner','--project','sample').status,0);
    f.grant();
  };
  const reapprove=(reason:string|null='A delivered goal changed the checks.')=>self('--grant','start','--project','sample',...reason===null?[]:['--reason',reason]);
  return {...f,owner,self,refused,enable,reapprove};
}

test('there is no selfapprove permission: owner authority for the project is the whole route (#67)',t=>{
  const f=selfApprovalFixture(t);
  f.refused(f.owner('--grant','selfapprove','--project','sample'),/selfapprove/);
  assert.equal(f.owner('--grant','owner','--project','sample').status,0);
  const identity=f.queue.superagents.get(f.name);
  assert.deepEqual(identity.ownerProjects,['sample']);
  assert.ok(!identity.permissions.includes('selfapprove' as never));
  assert.ok(!(f.run(['superagent','list','--json']).stdout.includes('selfapprove')));
});

test('a superagent with owner authority re-approves its own stale start grant and changes its own permissions, logged and noticed (#67)',t=>{
  const f=selfApprovalFixture(t);
  f.enable();
  const before=f.queue.superagents.get(f.name).startGrants![0]!;
  // Adding a check and tightening coverage makes the grant stale.
  f.configure({checks:[selfCheck('test'),selfCheck('lint')],coverage:cov(90)});
  assert.match(f.run(['superagent','list']).stdout,/holds owner authority for sample.*can also approve it itself from its connected chat.*--reason.*--as lookout --state '/s);
  const done=f.reapprove();
  assert.equal(done.status,0,done.stderr);
  const after=f.queue.superagents.get(f.name).startGrants![0]!;
  assert.notEqual(after.checksHash,before.checksHash);
  assert.deepEqual(after.checkPolicy?.checks.map(check=>check.name),['test','lint','coverage']);
  const row=f.queue.superagents.log().find(item=>item.action==='self-approve start')!;
  assert.equal(row.superagent,f.name);
  assert.match(row.reason!,/delivered goal changed the checks/);
  assert.match(row.decision!,/Project sample\nChecks before: test: .*coverage: .*\nChecks after: test: .*lint: .*\nChanges: lint added/);
  assert.doesNotMatch(row.decision!,/Weakened/);
  assert.match(row.decision!,new RegExp(`${before.checksHash} -> ${after.checksHash}`));
  const notices=f.queue.superagents.selfApprovalNotices();
  assert.equal(notices.length,1);
  assert.match(notices[0]!,/lookout used owner authority: re-approved its own start grant for sample\./);
  // Permissions are global: a project-scoped owner authority on an unscoped identity cannot change them, and the refusal says how to widen it.
  f.refused(f.self('--grant','schedule','--project','sample','--reason','Needs a reminder.'),/covers its whole scope.*--grant owner/s);
  f.queue.changeSuperagentScope(f.name,{project:'sample'});
  // `manage` pauses any superagent, so owner authority for one project never lets an identity grant it to itself (#67).
  f.refused(f.self('--grant','manage','--project','sample','--reason','why'),/manage acts across identities and projects.*--grant owner/s);
  assert.ok(!f.queue.superagents.get(f.name).permissions.includes('manage'));
  // The reason is optional.
  const changed=f.self('--grant','recheck','--revoke','answer','--project','sample');
  assert.equal(changed.status,0,changed.stderr);
  const permission=f.queue.superagents.log().find(item=>item.action==='self-change permissions')!;
  assert.equal(permission.reason,'no reason given');
  assert.match(permission.decision!,/Was: .*answer.*\nNow: .*recheck/s);
  assert.ok(!f.queue.superagents.get(f.name).permissions.includes('answer'));
  assert.equal(f.queue.superagents.selfApprovalNotices().length,2);
  // Owner authority for every project covers any scope, `manage` included.
  f.queue.changeSuperagentScope(f.name,{project:null});
  assert.equal(f.owner('--grant','owner').status,0);
  assert.equal(f.self('--grant','manage','--project','sample').status,0);
  assert.ok(f.queue.superagents.get(f.name).permissions.includes('manage'));
  assert.equal(f.self('--grant','schedule','--project','sample').status,0);
  // The next request starts under the fresh grant.
  assert.doesNotMatch(f.run(['setup','status','sample','--json'],undefined).stdout,/stale/);
});

test('a self-approval still refuses without owner authority, outside its projects, for another identity, without --project, and without --as (#67, #929)',t=>{
  const f=selfApprovalFixture(t);
  f.grant();
  f.configure({checks:[selfCheck('test'),selfCheck('lint')]});
  // Without owner authority the notice says the owner can grant it, and the refusal names the grant.
  assert.match(f.run(['superagent','list']).stdout,/owner can grant lookout owner authority for sample.*--grant owner --project 'sample'/s);
  f.refused(f.reapprove(),/Missing permission 'owner'.*--grant owner/s);
  assert.equal(f.owner('--grant','owner','--project','sample').status,0);
  f.refused(f.self('--grant','start','--reason','why'),/Choose --project/);
  f.refused(f.self('--grant','start','--project','elsewhere','--reason','why'),/Missing permission 'owner' for project elsewhere/);
  f.refused(f.run(['superagent','permissions','other','--grant','recheck','--project','sample','--reason','why'],f.name),/another identity's settings need it/);
  assert.deepEqual(f.queue.superagents.get(f.name).ownerProjects,['sample']);
  assert.equal(f.queue.superagents.log().filter(row=>row.action==='self-approve start').length,0,'every attempt was refused');
});

test('a self-approval may remove or weaken checks, and the log names them; the owner is not needed (#67)',t=>{
  const cases:[string,Record<string,unknown>,RegExp][]=[
    ['a check removed',{checks:[]},/test removed/],
    ['a check command changed',{checks:[{...selfCheck('test'),args:['--true']}]},/test command changed/],
    ['a coverage threshold lowered',{coverage:cov(70)},/coverage minLines 80 -> 70/],
    ['a coverage threshold dropped',{coverage:cov()},/coverage minLines 80 -> none/],
    ['coverage measurement dropped',{coverage:undefined},/coverage removed/],
  ];
  for(const [label,change,reason] of cases){
    const f=selfApprovalFixture(t);
    f.enable();
    f.configure({checks:[selfCheck('test'),selfCheck('lint')],...change,...change.checks?{checks:[...change.checks as [],selfCheck('lint')]}:{}});
    const result=f.reapprove();
    assert.equal(result.status,0,label+result.stderr);
    const row=f.queue.superagents.log().find(item=>item.action==='self-approve start')!;
    assert.match(row.decision!,/Weakened: /,label);
    assert.match(row.decision!,reason,label);
    assert.match(f.queue.superagents.selfApprovalNotices()[0]!,/Checks weakened: /,label);
    assert.equal(f.run(['setup','status','sample','--json']).stdout.includes('stale'),false,label);
  }
  // Worker permissions changed too: still the identity's to approve, and the log names it.
  const f=selfApprovalFixture(t);
  f.enable();
  f.configure({checks:[selfCheck('test'),selfCheck('lint')],concurrency:1});
  // Portal fault 179: "worker permissions" alone did not say which project setting made the grant stale.
  assert.match(f.run(['setup','status','sample']).stdout,/worker permissions \(concurrency\)/);
  assert.equal(f.reapprove().status,0);
  assert.match(f.queue.superagents.log().find(item=>item.action==='self-approve start')!.decision!,/worker permissions changed/);
});

test('a start grant with no recorded check commands is re-approved by the superagent, and the reason is optional (#67)',t=>{
  const f=selfApprovalFixture(t);
  f.enable();
  const grant=f.queue.superagents.get(f.name).startGrants![0]!;
  (f.queue as unknown as {db:{prepare:(sql:string)=>{run:(...args:unknown[])=>void}}}).db.prepare('UPDATE watch_superagents SET start_grants=? WHERE name=?').run(JSON.stringify([{...grant,checkPolicy:undefined,checksHash:'0'.repeat(64)}]),f.name);
  const done=f.reapprove(null);
  assert.equal(done.status,0,done.stderr);
  const row=f.queue.superagents.log().find(item=>item.action==='self-approve start')!;
  assert.equal(row.reason,'no reason given');
  assert.match(row.decision!,/Checks before: not recorded/);
});

test('a self-approval notice with a long weakened list can still be acknowledged (#67)',t=>{
  const f=selfApprovalFixture(t);
  const queue=f.queue;
  const long=Array.from({length:200},(_,index)=>`check-${index} removed`).join('; ');
  const row=queue.superagents.append({superagent:'lookout',action:'self-approve start',reason:'why',decision:`Project sample\nWeakened: ${long}`,result:'ok'},Date.now());
  const [notice]=queue.superagents.selfApprovalNotices();
  assert.ok(notice!.length>1000,'the notice is longer than the banner detail limit');
  // The warning detail is cut at 1000 characters, as the banner event carries it.
  const detail=Array.from(notice!.replace(/\s+/g,' ').trim()).slice(0,999).join('')+'…';
  const db=(queue as unknown as {db:{prepare:(sql:string)=>{run:(...args:unknown[])=>void}}}).db;
  db.prepare("INSERT INTO watch_events(seq,id,kind,body) VALUES ((SELECT COALESCE(MAX(seq),0)+1 FROM watch_events),'ev-long','banner',?)").run(JSON.stringify({detail}));
  assert.equal(queue.superagents.markWarningHandled('ev-long'),true);
  assert.equal(queue.superagents.selfApprovalNotices().length,0,'handling the truncated warning acknowledged log entry #'+row.id);
});

test('weakened checks are described by the self-approval comparison, and tightening or adding is not weakening (#67)',async()=>{
  const {selfApprovalWeakening}=await import('../src/checks/self-approval.ts');
  const base={cleanChecks:true,timeout:1,checks:[selfCheck('test',{mutation:{maxSurvivors:1},coverage:{report:'r',minLines:50,baseline:'b'}})] as never[]};
  const tighter={...base,checks:[selfCheck('test',{mutation:{maxSurvivors:0},coverage:{report:'r',minLines:60,minBranches:10,baseline:'b'}}),selfCheck('extra')] as never[],timeout:5};
  assert.deepEqual(selfApprovalWeakening(base as never,tighter as never),[]);
  const weak=selfApprovalWeakening(base as never,{...base,cleanChecks:false,checks:[selfCheck('test',{mutation:{maxSurvivors:3},coverage:{report:'r',minLines:50}})] as never[]} as never);
  assert.deepEqual(weak,['test coverage baseline removed','test mutation maxSurvivors 1 -> 3','clean checks turned off']);
  assert.deepEqual(selfApprovalWeakening(base as never,{...base,checks:[selfCheck('test',{coverage:{report:'r',minLines:50,baseline:'b'}})] as never[]} as never),['test mutation testing removed']);
});

// Public #77: a grilling round is the owner's. A superagent answers it only with the owner's own decision for each question,
// and owner authority does not let it answer alone; the owner's own answer is unaffected.
test('an owner-round planning hold takes a superagent answer only with the owner\'s decision for each question, even under owner authority',t=>{
  const f=startFixture(t);
  f.grant();
  assert.equal(f.run(f.intake,f.name).status,0);
  const questions='Route: grill-with-docs.\n\nRound 1.\n\n1. Should the export include archived rows? Recommended: no, they are hidden everywhere else.\n\n'+
    '2. CSV or JSON? Recommended: CSV, which the owner\'s spreadsheet reads.\n\n3. Where does the button go? Recommended: the list toolbar.';
  const asked=(request:string)=>{
    const draft=f.store.createIntake(f.original.id,request,{project:loadProject(f.config),backend:null});
    const held=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:false,start:false,
      messages:[...draft.messages,{role:'assistant',content:questions,ownerPending:true}]});
    const round=ownerRoundOf(planningQuestion(held));
    assert.deepEqual(round,{route:'grill-with-docs',audience:'owner',questions:[1,2,3]});
    f.queue.observe({time:new Date().toISOString(),complete:true,active:[held.id],uncertain:[],
      candidates:[planningQuestionNotice(held,null,planningQuestion(held)!)]});
    const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===held.id)!.event;
    assert.deepEqual([event.route,event.audience],['grill-with-docs','owner']);
    return {held,event:event.id};
  };
  const {held,event}=asked('Design the export through the grill-with-docs route.');
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const brief=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.deepEqual(brief.ownerRound,{route:'grill-with-docs',audience:'owner',questions:[1,2,3]});
  assert.match(brief.ruling,/owner[^\n]*in full[^\n]*ownerDecisions/);
  const answer=(value:unknown)=>{
    const file=join(f.state,randomUUID()+'.json');
    writeFileSync(file,JSON.stringify(value));
    f.run(['superagent','claim',event],f.name);
    return f.run(['superagent','answer',event,file,'--json'],f.name);
  };
  const refused=(value:unknown,reason:RegExp)=>{
    const result=answer(value);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,reason);
    assert.equal(f.store.intakes().some(item=>item.continuationOf===held.id)||f.store.intake(held.id).messages.length!==held.messages.length,false,'nothing reached the Orchestrator');
  };
  // The reported condensation: one choice for all seven questions, answered by the superagent.
  refused({decision:'Accept all recommendations.',reason:'The owner picked option A.'},/owner's own decision for each question[^\n]*ownerDecisions/);
  // Owner authority over the project is no way around it.
  assert.equal(f.run(['superagent','permissions',f.name,'--grant','owner','--project','sample']).status,0);
  refused({decision:'Accept all recommendations.',reason:'I hold owner authority.'},/owner's own decision for each question/);
  // Nor is continuing the conversation directly as the owner.
  const continuation=join(f.state,'continue.txt');writeFileSync(continuation,'1. no 2. CSV 3. toolbar');
  const continued=f.run(['intake',f.config,continuation,held.id,'--json'],f.name);
  assert.equal(continued.status,1,continued.stdout);
  assert.match(continued.stderr,/owner's own decision for each question/);
  // Under owner authority the brief offers no way to ask the Orchestrator around the round, (#77 review).
  const commands:string[]=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout).commands;
  assert.ok(commands.some(command=>command.startsWith('crucible superagent answer ')),commands.join('\n'));
  assert.equal(commands.some(command=>/^crucible intake /.test(command)),false,commands.join('\n'));
  assert.equal(f.store.intake(held.id).messages.length,held.messages.length,'nothing reached the Orchestrator');
  // Every question needs its own entry, and only the round's questions.
  refused({ownerDecisions:[{question:1,decision:'No.'},{question:2,decision:'CSV.'}],reason:'The owner answered in the chat.'},/question 3/);
  refused({ownerDecisions:[{question:1,decision:'No.'},{question:2,decision:'CSV.'},{question:3,decision:'Toolbar.'},{question:4,decision:'Extra.'}],
    reason:'The owner answered in the chat.'},/question 4/);
  refused({ownerDecisions:[{question:1,decision:'No.'},{question:2,decision:' '},{question:3,decision:'Toolbar.'}],reason:'The owner answered in the chat.'},/question 2/);
  refused({ownerDecisions:[{question:1,decision:'No.'}],decision:'CSV',reason:'Both.'},/either answer, decision or ownerDecisions/);
  const accepted=answer({ownerDecisions:[{question:1,decision:'No, leave archived rows out.'},{question:2,decision:'CSV.'},
    {question:3,decision:'Yes, the list toolbar.'}],reason:'The owner answered each question in the chat.'});
  assert.equal(accepted.status,0,accepted.stderr);
  const reply=f.store.intakes().filter(item=>item.id===held.id||item.continuationOf===held.id).flatMap(item=>item.messages)
    .findLast(message=>message.role==='user')!;
  assert.equal(reply.superagentReason,'The owner answered each question in the chat.','the reason goes along (portal fault 220)');
  assert.match(reply.content,/^The owner's own decisions[^\n]*relayed by superagent lookout/);
  for(const line of ['Q1: No, leave archived rows out.','Q2: CSV.','Q3: Yes, the list toolbar.'])assert.ok(reply.content.includes(line),reply.content);
  // A round that is also the acceptance question stays the owner's after the turn of its answer failed (#1196).
  const again=asked('Plan the report with grill-with-docs.');
  const failed=f.store.updateIntake(again.held.id,again.held.revision,{caseHold:{key:'goal-hold',question:questions},lastError:'The intake role did not complete successfully',
    messages:[...again.held.messages,{role:'user',content:'Q1: No.'}]});
  assert.deepEqual(ownerRoundOf(planningQuestion(failed)),{route:'grill-with-docs',audience:'owner',questions:[1,2,3]});
  assert.equal(f.run(['superagent','claim',again.event],f.name).status,0);
  assert.deepEqual(JSON.parse(f.run(['superagent','brief',again.event,'--json'],f.name).stdout).ownerRound?.questions,[1,2,3]);
  const around=join(f.state,'around.json');
  writeFileSync(around,JSON.stringify({decision:'Accept all.',reason:'I hold owner authority.'}));
  for(const args of [['superagent','answer',again.event,around,'--json'],['intake',f.config,continuation,again.held.id,'--json']]){
    const result=f.run(args,f.name);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,/owner's own decision for each question/);
  }
  assert.equal(f.store.intake(again.held.id).messages.length,failed.messages.length,'nothing reached the Orchestrator');
  // So does an ordinary round, whose failed turn has its own event (#1197).
  const plain=asked('Plan the archive with grill-with-docs.');
  // The same decisions failed three times during an outage. No Orchestrator read them, so they may be sent again (#1199).
  const ownerDecisions=[1,2,3].map(question=>({question,decision:'As recommended.'})),relayed={role:'user' as const,content:ownerDecisionsReply(ownerDecisions,f.name)};
  const broken=f.store.updateIntake(plain.held.id,plain.held.revision,{lastError:'The intake role did not complete successfully',planningReadbackFailureRevision:plain.held.revision+1,
    messages:[...plain.held.messages,relayed,relayed,relayed]});
  assert.equal(failedPlanningAnswers(broken),3);
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[broken.id],uncertain:[],candidates:[planningQuestionNotice(broken,null,planningQuestion(broken)!)]});
  const reopened=f.queue.superagents.snapshot().events.find(item=>item.event.goal===broken.id&&item.status!=='handled'&&item.event.id!==plain.event)!.event;
  assert.deepEqual([reopened.route,reopened.audience],['grill-with-docs','owner']);
  assert.equal(f.run(['superagent','claim',reopened.id],f.name).status,0);
  assert.match(JSON.parse(f.run(['superagent','brief',reopened.id,'--json'],f.name).stdout).ruling,/^Planning failed 3 times[^\n]*Tell the owner first[^\n]*only once the cause is fixed\. The planning turn that carried the owner's decisions failed/);
  for(const args of [['superagent','answer',reopened.id,around,'--json'],['intake',f.config,continuation,broken.id,'--json']]){
    const result=f.run(args,f.name);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,/owner's own decision for each question/);
  }
  writeFileSync(around,JSON.stringify({ownerDecisions,reason:'The owner decided each question.'}));
  assert.equal(f.run(['superagent','claim',reopened.id],f.name).status,0);
  const resent=f.run(['superagent','answer',reopened.id,around,'--json'],f.name);
  assert.equal(resent.status,0,resent.stderr);
  // Any other request stops the same answer after three failures, and takes the owner's words in its place.
  const draft=f.store.createIntake(f.original.id,'Use JSON.',{project:loadProject(f.config),backend:null}),tries=Array.from({length:3},()=>({role:'user' as const,content:'Plan it again.'}));
  const stuck=f.store.updateIntake(draft.id,draft.revision,{pending:false,lastError:'The provider refused.',planningReadbackFailureRevision:draft.revision+1,messages:[...draft.messages,...tries]});
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[stuck.id],uncertain:[],candidates:[planningQuestionNotice(stuck,null,planningQuestion(stuck)!)]});
  const failedEvent=f.queue.superagents.snapshot().events.find(item=>item.event.goal===stuck.id)!.event.id;
  const send=(decision:string)=>{
    writeFileSync(around,JSON.stringify({decision,reason:'The failure is over.'}));
    assert.equal(f.run(['superagent','claim',failedEvent],f.name).status,0);
    return f.run(['superagent','answer',failedEvent,around,'--json'],f.name);
  };
  const same=send('plan it again. ');
  assert.equal(same.status,1,same.stdout);
  assert.match(same.stderr,/Planning failed 3 times on this same answer/);
  const told=JSON.parse(f.run(['superagent','brief',failedEvent,'--json'],f.name).stdout);
  assert.match(told.ruling,/^Planning failed 3 times[^\n]*answer with what the owner says/);
  assert.ok(told.commands.some((command:string)=>command.startsWith('crucible superagent answer ')));
  const words=send('The owner says: the provider is back, plan it again.');
  assert.equal(words.status,0,words.stderr);
  // The owner's own answer needs no attestation.
  const owned=asked('Plan the import with grill-with-docs.');
  const file=join(f.state,'owner.json');
  writeFileSync(file,JSON.stringify({decision:'1. No. 2. CSV. 3. Toolbar.',reason:'My decisions.'}));
  const mine=f.run(['superagent','answer',owned.event,file,'--json']);
  assert.equal(mine.status,0,mine.stderr);
});
