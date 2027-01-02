import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {dashboardBanner,type WatchCandidate} from '../src/superagent/watch-events.ts';
import type {WatchQueue} from '../src/superagent/watch-queue.ts';
import {superagentWarningEvents} from '../tools/dashboard/superagent-view.js';
import {cliDouble,fixture,fixtureGit,limits} from './superagent-fixture.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';

// Public #76: after the owner delegated everything, the superagent could not close the escalations and notices the owner held,
// complete a claim it made minutes earlier from another shell, and routine notices about its own owner commands escalated.
function setup(t:Parameters<typeof fixture>[0],tool:'codex'|'claude'='codex',leaseMs=limits.leaseMs){
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  for(const id of ['sample','other'])store.registerProject({id,repo,target:'main',checks:[]});
  store.close();
  queue.installSuperagent({name:'lookout',tool,credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits,leaseMs});
  const scoutToken='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name:'scout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(scoutToken),...limits});
  const run=cliDouble(state,{},token,queue.state),scout=cliDouble(state,{},scoutToken,queue.state);
  const as=(args:string[],name='lookout')=>run(args,name);
  const ok=(args:string[])=>{const result=as(args);assert.equal(result.status,0,args.join(' ')+'\n'+result.stdout+result.stderr);return result;};
  const refused=(args:string[],reason:RegExp)=>{const result=as(args);assert.equal(result.status,1,args.join(' ')+'\n'+result.stdout);assert.match(result.stderr,reason);return result;};
  return {state,queue,token,run,ok,refused,scout:(args:string[])=>scout(args,'scout')};
}
const observe=(queue:WatchQueue,time:number,candidates:WatchCandidate[],active=['g'])=>
  queue.observe({time:new Date(time).toISOString(),complete:true,active,uncertain:[],candidates});
const hold=(goal:string,project='sample'):WatchCandidate=>({key:goal+'-hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
  event:{kind:'needs-owner',project,goal,ticket:'#42',reason:'A ticket needs an owner decision.'}});
const events=(queue:WatchQueue)=>queue.superagents.snapshot().events;
const escalationOf=(queue:WatchQueue,source:string)=>events(queue).find(item=>item.event.kind==='escalation'&&item.event.relatedEvent===source)?.event;

test('owner authority covering an escalation claims and completes it, its own included; without it the refusal stays (#76)',async t=>{
  const {queue,ok,refused}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const now=Date.now();
  observe(queue,now,[hold('g')]);
  const source=events(queue).find(item=>item.event.goal==='g')!.event.id;
  // Nobody picked the hold up: it is escalated to the owner, as this identity's own escalation.
  queue.tickSuperagent(now+limits.pickupMs+1);
  const escalation=escalationOf(queue,source)!;
  assert.equal(escalation.superagent,'lookout');
  refused(['superagent','claim',escalation.id],/own escalation, which only the owner decides, or an identity with owner authority for project sample/);
  // Owner authority for the escalation's project decides it as the owner would.
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  ok(['superagent','claim',escalation.id]);
  // The hold it escalated is still open: closing the escalation, as the dashboard's Mark handled does, says so and names its answer.
  const closed=ok(['superagent','complete',escalation.id,'--reason','The owner asked me in the chat to close it.']);
  assert.match(closed.stdout,new RegExp(`Handled ${escalation.id}\\. The hold ${source} it escalated is still open: answer it with crucible superagent answer ${source} <decision\\.json> --as lookout, or ask the owner\\.`));
  assert.equal(superagentWarningEvents(queue.superagents.snapshot()).length,0,'the owner holds nothing more');
  const handled=queue.superagents.log('lookout').find(row=>row.action==='mark warning handled')!;
  assert.equal(handled.event,escalation.id);
  assert.equal(handled.authority,'owner');
  assert.equal(handled.reason,`The owner asked me in the chat to close it. The hold ${source} it escalated is still open.`);
});

test('a CLI command marks a dashboard notice or escalation handled: the owner, and owner authority covering it with --as (#76)',async t=>{
  const {queue,ok,refused,run,scout:asScout}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  // Two owner-authority notices, as recordOwnerAct leaves them: one about project sample, one about every project.
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  queue.superagents.record({superagent:'lookout',action:'act as owner',authority:'owner',result:'ok',reason:'Project sample',decision:'crucible project remove sample'});
  queue.superagents.record({superagent:'scout',action:'act as owner',authority:'owner',result:'ok',reason:'All projects',decision:'crucible superagent remove lookout'});
  // Public #84: a notice of lookout's own all-projects action, after it narrowed back to project sample.
  queue.superagents.record({superagent:'lookout',action:'act as owner',authority:'owner',result:'ok',reason:'All projects',decision:'crucible superagent pause scout'});
  const notices=queue.superagents.selfApprovalNotices();
  const sampleLine=notices.find(line=>line.includes('project remove sample'))!,allLine=notices.find(line=>line.includes('superagent remove'))!;
  const ownLine=notices.find(line=>line.includes('superagent pause scout'))!;
  observe(queue,Date.now(),[dashboardBanner(sampleLine),dashboardBanner(allLine),dashboardBanner(ownLine)],[]);
  const bannerOf=(line:string)=>events(queue).find(item=>item.event.kind==='banner'&&item.event.detail===line)!.event.id;
  const sample=bannerOf(sampleLine),all=bannerOf(allLine),own=bannerOf(ownLine);
  // An identity without owner authority keeps today's refusal; installation-wide notices need owner authority for all projects.
  const scout=asScout(['notify','handled',sample]);
  assert.equal(scout.status,1);
  assert.match(scout.stderr,/Missing permission 'owner'/);
  refused(['notify','handled',all],/lookout holds owner authority for sample only/);
  // Its own owner-authority notice stays closable with the owner authority it still holds (public #84); scout, without any, still can't.
  assert.equal(asScout(['notify','handled',own]).status,1);
  ok(['notify','handled',own]);
  assert.ok(!queue.superagents.selfApprovalNotices().includes(ownLine));
  ok(['notify','handled',sample,'--reason','Reviewed in the action log.']);
  assert.ok(!queue.superagents.selfApprovalNotices().includes(sampleLine),'the notice is acknowledged');
  const row=queue.superagents.log('lookout').find(item=>item.action==='mark warning handled' && item.event===sample)!;
  assert.equal(row.authority,'owner');
  // The request row names the event too, as every other event command's does.
  assert.ok(queue.superagents.log('lookout').some(item=>item.action==='notify handled'&&item.result==='requested'&&item.event===sample));
  // The owner's own terminal marks the installation-wide one handled.
  const owner=run(['notify','handled',all]);
  assert.equal(owner.status,0,owner.stderr);
  assert.ok(!queue.superagents.selfApprovalNotices().includes(allLine));
  // Unknown events are refused, saying what exists.
  const unknown=run(['notify','handled','no-such-event']);
  assert.equal(unknown.status,1);
  assert.match(unknown.stderr,/No open warning, notice or escalation/);
});

test('idle and owner-authority notices never escalate for a missed pick-up; other banners and holds still do (#76)',async t=>{
  const {queue}=setup(t);
  queue.superagents.record({superagent:'lookout',action:'act as owner',authority:'owner',result:'ok',reason:'All projects',decision:'crucible superagent scope lookout --all-projects'});
  const notice=queue.superagents.selfApprovalNotices()[0]!;
  const now=Date.now();
  observe(queue,now-60_000,[dashboardBanner('Temporal is not reachable at 127.0.0.1:1.')]);
  observe(queue,now,[hold('g'),dashboardBanner(notice),dashboardBanner('Temporal is not reachable at 127.0.0.1:1.'),
    {key:'idle',event:{kind:'idle',project:null,goal:null,ticket:null,reason:'No active goals remain.'}}]);
  queue.tickSuperagent(now+limits.pickupMs+1);
  const kinds=(id:string)=>events(queue).find(item=>item.event.id===id)!.event;
  const escalated=new Set(events(queue).filter(item=>item.event.kind==='escalation').map(item=>kinds(item.event.relatedEvent!).kind+':'+(kinds(item.event.relatedEvent!).detail??kinds(item.event.relatedEvent!).reason)));
  assert.ok([...escalated].some(item=>item.startsWith('needs-owner:')),'an owner hold still escalates');
  assert.ok([...escalated].some(item=>item.startsWith('banner:')&&!item.includes('used owner authority')),'another banner still escalates');
  assert.ok(![...escalated].some(item=>item.startsWith('idle:')),'idle reports that nothing runs');
  assert.ok(![...escalated].some(item=>item.includes('used owner authority')),'the notice is the owner\'s record already');
});

test('a claim made by the chat is accepted from another of its shells after its lease lapsed; another session is named (#76)',async t=>{
  // Two commands start before the lease may lapse, which took a slow Windows machine longer than the usual 5 seconds.
  const leaseMs=50_000,{state,queue,token}=setup(t,'claude',leaseMs);
  await queue.requirePrivateSuperagentQueue();
  const chat=(session:string)=>cliDouble(state,{},token,queue.state,{CRUCIBLE_SUPERAGENT_RUN:undefined,CLAUDE_CODE_SESSION_ID:session});
  const now=Date.now();
  observe(queue,now,[{key:'g-ended',event:{kind:'goal-ended',project:'sample',goal:'g',ticket:null,state:'failed',reason:'Goal failed.'}}],[]);
  const ended=events(queue).find(item=>item.event.kind==='goal-ended')!.event.id;
  const claim=chat('chat-one')(['superagent','claim',ended],'lookout');
  assert.equal(claim.status,0,claim.stderr);
  // Another chat of the same identity is told which session holds the claim.
  const other=chat('chat-two')(['superagent','complete',ended,'--reason','x'],'lookout');
  assert.equal(other.status,1);
  assert.match(other.stderr,/being handled by lookout since .* in another session \(run [0-9a-f]{8}…, lease until .*\); this command runs in session run [0-9a-f]{8}…/);
  // Minutes pass: the lease lapses and the detector's tick releases it. The chat completes from a new shell.
  queue.tickSuperagent(Date.now()+leaseMs+1);
  assert.equal(events(queue).find(item=>item.event.id===ended)!.claim,undefined);
  const done=chat('chat-one')(['superagent','complete',ended,'--reason','Reported the failure to the owner.'],'lookout');
  assert.equal(done.status,0,done.stderr);
  assert.ok(queue.superagents.log('lookout').some(row=>row.action==='renew claim'&&row.event===ended));
  assert.equal(events(queue).find(item=>item.event.id===ended)!.status,'handled');
});

test('owner authority for all projects pauses and resumes schedules and releases another identity\'s claim (#76)',async t=>{
  const {queue,ok,refused,run}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  queue.superagents.addSchedule({name:'daily',registration:'scout',cron:'0 9 * * *'});
  refused(['schedule','pause','daily'],/Missing permission 'owner'/);
  queue.superagents.permissions('lookout',['owner'],[],{project:'*'});
  ok(['schedule','pause','daily']);
  assert.equal(queue.superagents.schedules().find(item=>item.name==='daily')!.paused,true);
  ok(['schedule','resume','daily']);
  assert.equal(queue.superagents.schedules().find(item=>item.name==='daily')!.paused,false);
  assert.ok(queue.superagents.log('lookout').some(row=>row.action==='pause schedule'&&row.authority==='owner'));
  const now=Date.now();
  observe(queue,now,[{key:'g-ended',event:{kind:'goal-ended',project:'sample',goal:'g',ticket:null,state:'failed',reason:'Goal failed.'}}],[]);
  const ended=events(queue).find(item=>item.event.kind==='goal-ended')!.event.id;
  queue.superagents.claim(ended,{name:'scout',run:randomUUID()});
  ok(['superagent','release',ended]);
  assert.equal(events(queue).find(item=>item.event.id===ended)!.claim,undefined);
  // The release is the identity's, under owner authority, not an anonymous owner's.
  const released=queue.superagents.log().find(row=>row.action==='release claim'&&row.event===ended)!;
  assert.deepEqual([released.superagent,released.authority,released.reason],['lookout','owner','scout']);
  void run;
});

test('a notice belongs to the project its system-written record names, never to the identity\'s own --reason (#76 review)',async t=>{
  const {queue,scout}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  queue.superagents.permissions('scout',['owner'],[],{project:'other'});
  // lookout re-approves its own start grant for sample and writes "Project other" as its --reason.
  queue.superagents.record({superagent:'lookout',action:'self-approve start',reason:'Project other',decision:'Project sample\nRe-approved',result:'ok'});
  // An owner command's record carries the system-written project in its reason, which the identity cannot choose.
  queue.superagents.record({superagent:'lookout',action:'act as owner',authority:'owner',result:'ok',reason:'Project sample',decision:'crucible project remove sample'});
  const [ownerAct,selfApproval]=queue.superagents.selfApprovalNotices();
  // A banner whose detail names another identity than its log entry's points nowhere: it is installation-wide.
  const forged=selfApproval!.replace('Superagent lookout','Superagent scout');
  observe(queue,Date.now(),[dashboardBanner(selfApproval!),dashboardBanner(ownerAct!),dashboardBanner(forged)],[]);
  const bannerOf=(line:string)=>events(queue).find(item=>item.event.kind==='banner'&&item.event.detail===line)!.event.id;
  assert.equal(queue.superagents.warningProject(bannerOf(selfApproval!)),'sample');
  assert.equal(queue.superagents.warningProject(bannerOf(ownerAct!)),'sample');
  assert.equal(queue.superagents.warningProject(bannerOf(forged)),null);
  // scout holds owner authority for other only: it can mark neither handled.
  const refused=scout(['notify','handled',bannerOf(selfApproval!)]);
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/Missing permission 'owner'/);
  assert.equal(scout(['notify','handled',bannerOf(forged)]).status,1);
  assert.ok(queue.superagents.selfApprovalNotices().includes(selfApproval!),'the notice stays the owner\'s');
  // An escalation of a notice banner belongs to the banner's project, as the banner does.
  const seq=queue.superagents.event(bannerOf(ownerAct!)).seq;
  queue.superagents.escalateOwner(seq,queue.superagents.event(bannerOf(ownerAct!)).event,Date.now());
  assert.equal(queue.superagents.warningProject(escalationOf(queue,bannerOf(ownerAct!))!.id),'sample');
});

test('a lapsed claim is renewed only for the session that made it, and an escalation\'s renewed claim keeps no handling deadline (#76 review)',async t=>{
  const {state,queue}=setup(t);
  await queue.requirePrivateSuperagentQueue();
  const now=Date.now();
  observe(queue,now,[{key:'g-ended',event:{kind:'goal-ended',project:'sample',goal:'g',ticket:null,state:'failed',reason:'Goal failed.'}}],[]);
  const ended=events(queue).find(item=>item.event.kind==='goal-ended')!.event.id;
  const one={name:'lookout',run:randomUUID()},two={name:'lookout',run:randomUUID()};
  queue.superagents.claim(ended,one,now);
  // The lease lapsed, and the row still holds chat one's claim: chat two (another chat or a wake) does not take it over.
  const lapsed=now+limits.leaseMs+1;
  assert.throws(()=>queue.superagents.assertClaim(ended,two,lapsed),/Claim this event in the current session before acting/);
  // The detector's tick cleared it: still chat one's alone.
  queue.tickSuperagent(lapsed);
  assert.throws(()=>queue.superagents.assertClaim(ended,two,lapsed+1),/Claim this event in the current session before acting/);
  assert.match(queue.superagents.log().find(row=>row.action==='expire claim'&&row.event===ended)!.decision!,/^Session run [0-9a-f]{16}$/);
  queue.superagents.assertClaim(ended,one,lapsed+1);
  assert.ok(queue.superagents.log('lookout').some(row=>row.action==='renew claim'&&row.event===ended));
  // Another identity's claim in between: the event was claimed since, so the lapsed claim is not renewed.
  queue.tickSuperagent(lapsed+limits.leaseMs+2);
  queue.superagents.claim(ended,{name:'scout',run:randomUUID()},lapsed+limits.leaseMs+3);
  const later=lapsed+2*limits.leaseMs+4;
  assert.throws(()=>queue.superagents.assertClaim(ended,one,later),/Claim this event in the current session before acting/);
  queue.tickSuperagent(later);
  assert.throws(()=>queue.superagents.assertClaim(ended,one,later+1),/Claim this event in the current session before acting/);

  // An escalation claimed under owner authority has no handling deadline, renewed or not.
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  observe(queue,now,[hold('h')],['h']);
  const source=events(queue).find(item=>item.event.goal==='h')!.event.id;
  queue.tickSuperagent(now+limits.pickupMs+1);
  const escalation=escalationOf(queue,source)!.id,start=now+limits.pickupMs+2;
  queue.superagents.claim(escalation,one,start);
  queue.superagents.assertClaim(escalation,one,start+limits.leaseMs+1);
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{
    const row=db.prepare('SELECT w.claim_run,w.handling_due FROM watch_superagent_work w JOIN watch_events e USING(seq) WHERE e.id=?').get(escalation)!;
    assert.deepEqual([row.claim_run,row.handling_due],[one.run,null]);
  }finally{db.close();}
});

test('a routine idle event that nobody picked up closes once a newer one supersedes it, so they never pile up (#76 review)',async t=>{
  const {state,queue}=setup(t);
  const now=Date.now();
  // Goals run and end twice: two idle events. The second run is seen by an incomplete look only, which closes no idle notice.
  observe(queue,now,[],['g']);
  observe(queue,now,[],[]);
  queue.observe({time:new Date(now+1).toISOString(),complete:false,active:['g'],uncertain:[],candidates:[]});
  observe(queue,now+1,[],[]);
  const idle=events(queue).filter(item=>item.event.kind==='idle').map(item=>item.event.id);
  assert.equal(idle.length,2);
  queue.tickSuperagent(now+limits.pickupMs+limits.handlingMs+10);
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{
    const open=db.prepare(`SELECT e.id FROM watch_superagent_work w JOIN watch_events e USING(seq)
      WHERE e.kind='idle' AND w.handled IS NULL AND w.escalated IS NULL ORDER BY e.seq`).all().map(row=>String(row.id));
    const newest=db.prepare(`SELECT id FROM watch_events WHERE kind='idle' ORDER BY seq DESC LIMIT 1`).get()!.id;
    assert.deepEqual(open,[newest],'only the newest idle event stays pending');
  }finally{db.close();}
  assert.ok(queue.superagents.log().some(row=>row.action==='supersede idle'&&row.superagent==='system'));
  assert.ok(!events(queue).some(item=>item.event.kind==='escalation'),'neither escalates');
});

test('revoke and continue-dependants run under owner authority for the goal\'s project, logged under the identity; another project\'s is refused (#76 review)',async t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  const project={id:'sample',repo:fixtureGit(state).repo,target:'main',checks:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject(project);
  store.registerProject({...project,id:'other'});
  ensureTemporalRoute(store,project);
  const goal=store.createIntake(project.id,'Hold a ticket.',{project});
  store.close();
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  queue.superagents.permissions('lookout',['owner'],[],{project:'other'});
  await queue.requirePrivateSuperagentQueue();
  // Temporal and the dependent plan are doubles: each records what the command asked for.
  const calls=join(state,'calls.jsonl'),record=`import {appendFileSync} from 'node:fs';const record=value=>appendFileSync(${JSON.stringify(calls)},JSON.stringify(value)+'\\n');`;
  const run=cliDouble(state,{
    './temporal-assignment-status.ts':`${record}
      export const activeWorkerIntake=async()=>undefined;
      export const requestTemporalAnswer=async(_store,intake,_address,outcome,answer,audit)=>{record({kind:'revoke',intake,outcome,...answer});audit?.('revoke',answer.decision);return 'override';};`,
    // continue-dependants runs in owner-ways.ts, shared with superagent answer (#973).
    'owner-ways.ts|./dependent-tickets.ts':`export const dependentOffers=(_store,intakes)=>new Map(intakes.map(item=>[item.id,{summary:{id:'offer-'+item.id}}]));`,
    'owner-ways.ts|./dashboard-actions.ts':`${record}
      export const performAction=async(_state,request)=>{record(request);return {ok:true,message:'Continued the dependent tickets.'};};`,
  },token,queue.state);
  const commands=[['revoke','--intake',goal.id,'capture','D1'],['continue-dependants',goal.id]];
  // Owner authority for another project does not cover a sample goal.
  for(const args of commands){
    const refused=run(args,'lookout');
    assert.equal(refused.status,1,args.join(' ')+'\n'+refused.stdout);
    assert.match(refused.stderr,/Missing permission 'owner'.*lookout holds owner authority for other only/s);
  }
  assert.ok(!existsSync(calls),'nothing was asked for');
  queue.superagents.permissions('lookout',['owner'],[],{project:'sample'});
  for(const args of commands){
    const done=run(args,'lookout');
    assert.equal(done.status,0,args.join(' ')+'\n'+done.stderr);
  }
  assert.deepEqual(readFileSync(calls,'utf8').trim().split('\n').map(line=>JSON.parse(line)),
    [{kind:'revoke',intake:goal.id,outcome:'capture',decision:'D1'},{kind:'continue-dependants',intake:goal.id,offer:'offer-'+goal.id}]);
  const log=queue.superagents.log('lookout');
  assert.ok(log.some(row=>row.action==='revoke'&&row.result==='ok'&&row.authority==='owner'&&row.reason==='D1'),'the revoke is the identity\'s, as owner');
  for(const action of ['revoke','continue-dependants'])
    assert.ok(log.some(row=>row.action===action&&row.result==='requested'&&row.authority==='owner'&&row.reason==='Project sample'),action);
});
