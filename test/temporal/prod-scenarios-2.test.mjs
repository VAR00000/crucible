import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync,} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import * as activities from '../../src/temporal/activities.mjs';
import {formatCaseBlock} from '../../src/checks/closed-cases.ts';
import {caseOutcome} from '../case-fixture.ts';
import {loadProject} from '../../src/project/project.ts';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {DatabaseSync} from 'node:sqlite';
import {startGoalWaiters} from '../../src/temporal/planning-recovery.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';

/*
 * Production scenarios: the flows the owner and a connected superagent run, end to end through the real CLI, a real
 * Temporal service and worker, the real planning-turn reader and delivery admission, the dashboard snapshot, and the
 * watcher queue that the superagent reads. Only the model replies are scripted, and a delivery role waits instead of
 * launching a CLI.
 *
 * The superagent tests elsewhere replace planning and delivery with stubs and hand-build each hold, and the dashboard
 * tests leave the superagent out. Each half passed while the joined flow failed for the owner (public #37, #38), so
 * these scenarios keep every join real.
 */

import {assertDelivering,brief,goAsk,grantedRequest,routeQuestion,scenario,withWorker} from './prod-harness.mjs';

// Continued from prod-scenarios.test.mjs, which reached the per-file time limit (15 min on Windows CI).

// Public #61: a ticket's source review had passed, but the final reviewer returned `pass:true` without its "evidence" and
// "goalEvidence" arrays. Both re-checks refused the same way and the hold reached the superagent with no answer to give. The same
// reviewer is now asked once to resubmit; if it still omits them, the hold names the fields and the reviewer run, and offers to
// integrate on the reviewer's pass and the Verifier's recorded evidence.
async function missingEvidenceFinalReview(t,{corrects}){
  // The delivery checks need the Runner's contained check owner, which this Linux container's sandbox refuses.
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const reviewers=[];
  const respond=invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    write('invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'feature-'+randomUUID().slice(0,8)+'.txt'),'feature');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add the feature');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const candidate=git(invocation.cwd,'rev-parse','HEAD');
      if(invocation.finalReviewAttempt==='single'){
        reviewers.push(invocation);
        const asked=/Your final review verdict was refused/.test(readInvocationInput(invocation)??'');
        write('stdout.log',{candidate,pass:true,findings:[],conformance:[],
          ...(corrects&&asked?{evidence:['Observed the integrated change'],goalEvidence:['Both outcomes are on the candidate']}:{})});
      }else{
        const task=suppliedAssignment(readInvocationInput(invocation));
        write('stdout.log',{candidate,pass:true,findings:[],evidence:['Source review observed the change'],
          criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  for(let n=0;n<14;n++)s.deliver.push(respond);
  const goalBrief={outcome:'Add both parts',acceptance:['Both parts exist'],dependencies:[]};
  const plan=[
    {key:'first',outcome:caseOutcome('Add the first part','The first part exists'),acceptance:['The first part exists'],covers:[0],dependencies:[]},
    {key:'second',outcome:caseOutcome('Add the second part','The second part exists'),acceptance:['The second part exists'],covers:[0],
      dependencies:[{on:'first',reason:'Extends the file that the first part adds, so the second part file needs it first.'}]}];
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','recheck','--project','sample']);
    await s.owner(['superagent','permissions',s.name,'--grant','answer','--project','sample']);
    s.replies.push({message:goAsk,notes:'Both parts.',brief:goalBrief,plan,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    const delivered=()=>s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id)||undefined,240_000);
    if(corrects){
      await delivered();
      assert.equal(reviewers.length,2,'the reviewer and its one correction turn');
      assert.match(readInvocationInput(reviewers[1]),/Missing or malformed: evidence, goalEvidence\./);
      assert.equal(s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id).length,0,'no hold reached the superagent');
      return;
    }
    const hold=await s.waitFor('the final review hold',async()=>{
      const view=await s.poll();
      return s.goalOf(view,goal.id)?.outcomes.find(item=>item.needsOwner==='recheck');
    },300_000);
    assert.equal(reviewers.length,2,'one correction turn, then the hold: '+hold.reason);
    assert.match(hold.reason,/Missing or malformed: evidence, goalEvidence\./);
    assert.ok(hold.reason.includes('Reviewer run '+reviewers[1].id),hold.reason);
    assert.ok(hold.reason.includes(reviewers[1].directory),hold.reason);
    const event=await s.waitFor('the hold reaches the superagent',()=>s.planningEvent(goal.id)??
      s.queue.superagents.snapshot().events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&item.status!=='handled')?.event.id);
    await s.superagent(['superagent','claim',event]);
    // The answer that integrates on the reviewer's pass is the owner's alone: a default superagent is offered only Re-check.
    const unoffered=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.equal(unoffered.proposal,null,JSON.stringify(unoffered.proposal));
    assert.deepEqual(unoffered.ways.map(way=>way.answer),['recheck'],JSON.stringify(unoffered.ways));
    // A Re-check that fails the same way says so on the new hold's event; the brief names it by its resume condition.
    await s.superagent(['superagent','answer',event,s.wayFile('recheck','The reviewer may resubmit.')]);
    const second=await s.waitFor('the repeated hold',async()=>{
      await s.poll();
      return s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&item.status!=='handled'&&
        item.event.id!==event).at(-1)?.event.id;
    },240_000);
    await s.superagent(['superagent','claim',second]);
    const file=join(s.state,'accept.json');
    writeFileSync(file,JSON.stringify({answer:'A1',reason:'The reviewer passed; the source review recorded its evidence.'}));
    const refused=await s.run.async(['superagent','answer',second,file,'--json'],s.name);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.match(refused.stdout+refused.stderr,/owner/i);
    // Owner authority the owner delegated over the project gives it, recommended by no one.
    await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
    const repeated=JSON.parse((await s.superagent(['superagent','brief',second,'--json'])).stdout);
    assert.match(repeated.resumeCondition,/fail(s)? the same way/);
    assert.deepEqual(repeated.proposal.suggestions.map(item=>[item.id,item.recommended]),[['A1',undefined]]);
    assert.ok(repeated.commands.some(command=>command.startsWith('crucible superagent answer ')),JSON.stringify(repeated.commands));
    const answered=await s.run.async(['superagent','answer',second,file,'--json'],s.name);
    assert.equal(answered.status,0,answered.stdout+answered.stderr);
    await delivered();
  });
}

test('prod scenario: a final reviewer that left out its evidence arrays resubmits once and the goal delivers',{timeout:600_000},async t=>{
  await missingEvidenceFinalReview(t,{corrects:true});
});

test('prod scenario: a final reviewer that still omits its evidence holds with its fields and run named, and the offered answer integrates',{timeout:600_000},async t=>{
  await missingEvidenceFinalReview(t,{corrects:false});
});

// Issue #62: a large Codebase Memory cache made `list_projects` slower than the fixed 15 s limit, so the check failed and finished goals' graphs were never removed.
test('prod scenario: 32 stored graphs make listing slow, the check still succeeds, retirement deletes the finished goal graph and orphans are pruned (#62)',{timeout:120_000},async t=>{
  const {codebaseMemoryProjectId,observeCodebaseMemoryProject,retireCodebaseMemoryProject,pruneCodebaseMemoryGraphs,admitIndexedCodebaseMemory,codebaseMemoryGuidance,codebaseMemoryProviderArgs}=
    await import('../../src/memory/codebase-memory.ts');
  const root=mkdtempSync(join(tmpdir(),'hf-cbm-62-')),state=join(root,'state'),scripts=join(root,'cli'),cache=join(root,'cache'),previous=process.cwd();
  mkdirSync(scripts,{recursive:true});mkdirSync(cache);
  t.after(()=>{process.chdir(previous);rmSync(root,{recursive:true,force:true});});
  const worktree=name=>join(state,'worktrees',name,'work');
  const finished=worktree('finished'),running=worktree('running');mkdirSync(finished,{recursive:true});mkdirSync(running,{recursive:true});
  // 30 graphs of long-finished goals whose worktrees are already gone, the finished goal's own graph, the running goal's and a user graph.
  const stored=[...Array.from({length:30},(_,i)=>({name:codebaseMemoryProjectId(worktree('old-'+i)),root_path:worktree('old-'+i)})),
    {name:codebaseMemoryProjectId(finished),root_path:finished},{name:codebaseMemoryProjectId(running),root_path:running},
    {name:'my-own-project',root_path:join(root,'user','project')}];
  assert.equal(stored.length,33);
  for(const item of stored)writeFileSync(join(cache,item.name+'.db'),'graph');
  const file=join(scripts,'projects.json'),counter=join(scripts,'listings');
  writeFileSync(file,JSON.stringify(stored));writeFileSync(counter,'0');
  // Stand-in for codebase-memory-mcp: the first listing hangs silently (a stalled process); later listings take 3 s but report progress throughout.
  writeFileSync(join(scripts,'cli'),`const fs=require('node:fs');const list=JSON.parse(fs.readFileSync(${JSON.stringify(file)},'utf8'));
    const reply=value=>process.stdout.write(JSON.stringify({content:[{type:'text',text:JSON.stringify(value)}]}));
    const command=process.argv[4];
    if(command==='delete_project'){const name=JSON.parse(process.argv[5]).project;fs.writeFileSync(${JSON.stringify(file)},JSON.stringify(list.filter(item=>item.name!==name)));reply({status:'deleted'});}
    else{const n=Number(fs.readFileSync(${JSON.stringify(counter)},'utf8'))+1;fs.writeFileSync(${JSON.stringify(counter)},String(n));
      if(n===1)setInterval(()=>{},1000);
      else{let ticks=0;const timer=setInterval(()=>{process.stderr.write('reading graph metadata\\n');if(++ticks===15){clearInterval(timer);reply({projects:list});}},200);}}`);
  process.chdir(scripts);
  const environment={CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:join(root,'runtime')};
  // The default (real) runner and the Factory's own limits, shrunk so the scenario runs in seconds: any call silent for 1 s is stalled, a progressing 3 s listing is not.
  const limits={stallSeconds:1,perGraphSeconds:0,ceilingMinutes:5,attempts:3,hookRefreshSeconds:5.5};
  const executable=process.execPath;
  const check=await observeCodebaseMemoryProject(executable,running,environment,undefined,undefined,limits);
  assert.equal(check.status,'present','the existing-graph check survives a stalled first listing and a listing slower than the stall limit');
  assert.ok(Number(readFileSync(counter,'utf8'))>=2,'the failed check was retried');
  // The goal ended and its worktree is removed: the graph goes with it.
  const outcome=await retireCodebaseMemoryProject(executable,finished,environment,undefined,async()=>rmSync(finished,{recursive:true,force:true}),limits);
  assert.equal(outcome,'deleted');
  assert.ok(!JSON.parse(readFileSync(file,'utf8')).some(item=>item.name===codebaseMemoryProjectId(finished)));
  // Graphs of worktrees that vanished earlier are orphans; the running goal's and the user's graph stay.
  const pruned=await pruneCodebaseMemoryGraphs(executable,[state],environment,undefined,limits);
  assert.equal(pruned.deleted.length,30);assert.deepEqual(pruned.failed,[]);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).map(item=>item.name).sort(),[codebaseMemoryProjectId(running),'my-own-project'].sort());
  // A check that still fails leaves the worker's brief saying the graph is unavailable, for every backend.
  const ready={status:'ready',version:'0.12.1',executable,workspace:running};
  for(const cli of ['claude','codex','copilot']){
    const admitted=admitIndexedCodebaseMemory(cli,ready,{indexed:false,reason:'Command failed: cli --quiet --json list_projects'},codebaseMemoryProviderArgs(cli,running,executable));
    assert.deepEqual(admitted.providerArgs,[]);
    assert.match(codebaseMemoryGuidance(admitted.memory),/unavailable in this session; do not call them/);
  }
});

// Public #63, as the owner saw it: a Temporal goal was held and the superagent's fallback was Ask the Orchestrator, but nothing
// named the Orchestrator's session: not status, not the hold's brief, not the help. The brief now offers the ready `crucible send`
// (or says that none is live and what to run instead), status names the session, and `send` takes the goal alone.
test('prod scenario: a superagent reads a held goal\'s brief, runs the offered crucible send and the Orchestrator gets the message',{timeout:600_000},async t=>{
  const s=await scenario(t);
  const {appendFileSync}=await import('node:fs');
  const {drainCopilotInbox,foregroundSendInbox}=await import('../../src/superagent/copilot-chat.ts');
  const {processIdentity}=await import('../../src/platform/process-identity.ts');
  const {nativeWorkerJournalPath}=await import('../../src/agents/native-worker.ts');
  const copilotHome=process.env.COPILOT_HOME;
  process.env.COPILOT_HOME=join(s.state,'copilot-home');
  t.after(()=>{if(copilotHome===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=copilotHome;});
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  writeFileSync(s.config,JSON.stringify({id:'sample',repo:'.',target:'main',parallelism:{maxParallelTickets:3},
    checks:[{name:'check',executable:process.execPath,args:['-e','console.error("Error: port 8080 is already in use");process.exit(1)']}]}));
  git(dirname(s.config),'add','crucible.json');
  git(dirname(s.config),'commit','-m','Use a check that needs a busy port');
  s.store.registerProject(loadProject(s.config));
  const respond=invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    write('invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'feature.txt'),'feature');
      git(invocation.cwd,'add','-A');
      if(git(invocation.cwd,'status','--porcelain'))git(invocation.cwd,'commit','-m','Add the feature');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const task=suppliedAssignment(readInvocationInput(invocation));
      write('stdout.log',{candidate:git(invocation.cwd,'rev-parse','HEAD'),pass:true,findings:[],evidence:['Observed the change'],
        criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  for(let n=0;n<6;n++)s.deliver.push(respond);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [plan]=s.store.intakes();
    await s.owner(['delegate',plan.id,String(s.store.intake(plan.id).revision)]);
    await s.waitFor('the ticket to wait for a re-check',async()=>{
      const view=await s.poll();
      return s.goalOf(view,plan.id)?.outcomes.find(item=>item.needsOwner==='recheck');
    },240_000);
    await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);

    // Every goal here runs on the Temporal route with no interactive foreground: status says so and the brief names the way that works.
    const eventId=()=>s.queue.superagents.snapshot().events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===plan.id)?.event.id;
    const event=await s.waitFor('the hold event',async()=>{await s.poll();return eventId();});
    const bare=JSON.parse((await s.superagent(['status','--intake',plan.id,'--json'])).stdout);
    assert.equal(bare.orchestrator.route,'temporal');
    assert.deepEqual(bare.orchestrator.sessions,[]);
    const bareBrief=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.ok(bareBrief.commands.some(command=>command.startsWith('crucible intake ')&&command.includes('crucible.json')),JSON.stringify(bareBrief.commands));
    const message=join(s.state,'ask.txt');
    writeFileSync(message,'Why is the reviewer evidence missing?');
    const none=await s.run.async(['send',plan.id,message,'--reason','The reviewer cannot run.'],s.name);
    assert.equal(none.status,3,none.stderr+none.stdout);
    assert.match(JSON.parse(none.stdout).instead,/crucible intake <project\.json> <message\.txt>/);

    // The goal's Orchestrator foreground is live (a Copilot CLI Orchestrator whose extension takes sends from its inbox).
    const session=randomUUID(),identity=processIdentity(process.pid);
    const foreground=s.store.createNativeIntake('sample',{session,backend:{cli:'copilot',model:'model-free',reasoning:'low'},
      owner:{pid:process.pid,identity,token:randomUUID(),terminal:'pane',inputReady:true}});
    s.store.updateIntake(plan.id,s.store.intake(plan.id).revision,{temporalForeground:foreground.id});
    const journal=nativeWorkerJournalPath(session),received=[];
    mkdirSync(dirname(journal),{recursive:true});
    appendFileSync(journal,JSON.stringify({type:'session.start',data:{sessionId:session}})+'\n');
    let running=true;
    const extension=(async()=>{
      while(running){
        await drainCopilotInbox(foregroundSendInbox(s.state,foreground.id),async request=>{
          received.push(request.text);
          appendFileSync(journal,JSON.stringify({type:'user.message',data:{content:request.text,messageId:'message-'+received.length,clientTurnId:request.id}})+'\n');
          return 'message-'+received.length;
        });
        await delay(10);
      }
    })();
    try{
      const status=JSON.parse((await s.superagent(['status','--intake',plan.id,'--json'])).stdout);
      assert.deepEqual(status.orchestrator.sessions,[{session,cli:'copilot',live:true,intake:foreground.id}]);
      const brief=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
      assert.equal(brief.orchestrator.sessions[0].session,session);
      const offered=brief.commands.find(command=>command.startsWith('crucible send '));
      assert.ok(offered,JSON.stringify(brief.commands));
      // The superagent runs the offered line, with its own message file and reason.
      const [,,goal,file]=offered.split(' ');
      assert.equal(goal,plan.id);
      assert.equal(file,'message.txt');
      const sent=await s.run.async(['send',goal,message,'--reason','The reviewer cannot run.'],s.name);
      assert.equal(sent.status,0,sent.stderr+sent.stdout);
      assert.equal(JSON.parse(sent.stdout).status,'accepted');
      assert.deepEqual(received,['Why is the reviewer evidence missing?'],'the Orchestrator received the message');
      assert.ok(s.queue.superagents.snapshot().log.some(entry=>entry.superagent===s.name&&entry.action==='send'&&entry.authority==='owner'&&entry.result==='ok'));
      // The same text sent again after it was delivered is a new message, not a repeat of the accepted one (round-3 review).
      const again=await s.run.async(['send',goal,message,'--reason','Nudge again.'],s.name);
      assert.equal(again.status,0,again.stderr+again.stdout);
      assert.deepEqual(received,['Why is the reviewer evidence missing?','Why is the reviewer evidence missing?'],'a repeated message is delivered');
      // Owner-only stays: without the owner grant the same command is refused and sends nothing more.
      await s.owner(['superagent','permissions',s.name,'--revoke','owner','--project','sample']);
      const refused=await s.run.async(['send',goal,message,'--reason','Again.'],s.name);
      assert.notEqual(refused.status,0);
      assert.match(refused.stderr,/Missing permission 'owner'/);
      assert.equal(received.length,2);
    }finally{running=false;await extension;}
  });
});


// Public #64, as the owner saw it: a settled plan named another goal as a dependency, the Factory was updated while it
// waited, the dependency was delivered, and the plan never started: "Delivery admission stalled", and neither the planning
// event nor `crucible run` could start it. The update (an activation in progress) refuses the start the worker makes when
// the dependency lands; that start is now retried until it is admitted, a start that ended is re-issued from the same
// settled plan by `crucible superagent answer` or `crucible run`, and the hold says so.
async function dependentPlan64(s){
  s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
  await s.owner(['intake',s.config,s.request,'--json']);
  const [running]=s.store.intakes();
  await s.owner(['delegate',running.id,String(s.store.intake(running.id).revision)]);
  await s.waitFor('the Developer to start',()=>s.roles.length>0);
  await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
  s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
  await s.superagent(['intake',s.config,s.request,'--json']);
  const request=s.store.intakes().find(item=>item.id!==running.id);
  await s.poll();
  const route=s.planningEvent(request.id);
  await s.superagent(['superagent','claim',route]);
  s.replies.push({message:'Settled. Starting.',notes:'Use JSON.',brief:{...brief,dependencies:[running.id]},ready:true,start:true,ownerPending:false});
  const file=join(s.state,'proceed64.json');
  writeFileSync(file,JSON.stringify({decision:'proceed',reason:'The person asked for it in the chat.'}));
  // A plan that waits on a goal is a success: the answer exits 0 and says what it waits on.
  const waiting=await s.run.async(['superagent','answer',route,file,'--json'],s.name);
  assert.equal(waiting.status,0,waiting.stderr);
  assert.equal(JSON.parse(waiting.stdout).status,'waiting',waiting.stdout);
  const current=()=>s.store.intakes().filter(item=>item.id===request.id||item.continuationOf===request.id).at(-1);
  assert.equal(current().startWait?.goal,running.id);
  const delivered=()=>{
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[running.id],uncertain:[],candidates:[]});
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+running.id,
      event:{kind:'goal-ended',goal:running.id,project:'sample',ticket:null,reason:'Goal delivered.',state:'delivered'},stable:true,history:true}]});
  };
  // The activation marker of `crucible update`: every start of a goal is refused while it holds.
  const marker=join(dirname(fileURLToPath(import.meta.url)),'..','..','.factory','activate.lock');
  const updating={begin:()=>{mkdirSync(dirname(marker),{recursive:true});writeFileSync(marker,'update');},end:()=>rmSync(marker,{force:true})};
  return {running,request,current,delivered,updating};
}

test('prod scenario: a plan that waited on a goal starts when it is delivered even though an update refused the first start',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {current,delivered,updating}=await dependentPlan64(s);
    const errors=[];
    const pass=()=>startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,(_event,detail)=>errors.push(detail.detail));
    delivered();
    updating.begin();
    t.after(()=>updating.end());
    await pass();
    assert.match(errors.at(-1)??'',/activation is in progress/);
    assert.equal(current().temporalAdmission,undefined);
    assert.equal(current().start,true,'the start stays asked for');
    const view=await s.poll();
    assert.doesNotMatch(s.goalOf(view,current().id)?.step??'',/waiting on goal/,'the goal it waited for has landed');
    updating.end();
    await pass();
    const started=await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    assert.equal(started.startWait,undefined);
    assert.equal(started.deliveryStartFailure,undefined);
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
  });
});

test('prod scenario: a settled plan whose start ended is started again by the planning event and by crucible run',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,current,delivered,updating}=await dependentPlan64(s);
    delivered();
    updating.begin();
    t.after(()=>updating.end());
    const {recoverPlanningTurns}=await import('../../src/temporal/planning-recovery.ts');
    const stall=()=>{
      const intake=current();
      s.store.updateIntake(intake.id,intake.revision,{deliveryStartAt:Date.now()-60*60_000});
    };
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    // The start stalls while the update runs: it is re-issued once, then ends.
    for(let attempt=0;attempt<2;attempt++){
      stall();
      await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal);
    }
    const ended=current();
    assert.match(ended.deliveryStartFailure??'',/no record of an issued workflow start/);
    assert.equal(ended.temporalAdmission,undefined);
    const status=JSON.parse((await s.owner(['status','--intake',ended.id])).stdout);
    assert.equal(status.status,'DELIVERY_START_ENDED');
    updating.end();

    // The planning event of the ended start offers the start that works, in the brief and in the answer.
    const view=await s.poll();
    assert.equal(s.goalOf(view,ended.id)?.step,'Delivery admission stalled');
    const event=s.planningEvent(ended.id);
    assert.ok(event,'the ended start raises a planning event');
    await s.superagent(['superagent','claim',event]);
    const read=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.ok(read.commands.some(command=>command.startsWith('crucible superagent answer '+event)),JSON.stringify(read.commands));
    assert.match(read.ruling??'',/start/i);
    await s.decide(event,'start');
    const started=await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    assert.equal(started.deliveryStartFailure,undefined);
    assert.equal(s.planningEvent(request.id),undefined,'the plan event is handled');
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
  });
});

test('prod scenario: crucible run starts a settled plan whose start ended, or names the command that does',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {current,delivered,updating}=await dependentPlan64(s);
    delivered();
    updating.begin();
    t.after(()=>updating.end());
    const {recoverPlanningTurns}=await import('../../src/temporal/planning-recovery.ts');
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    for(let attempt=0;attempt<2;attempt++){
      const intake=current();
      s.store.updateIntake(intake.id,intake.revision,{deliveryStartAt:Date.now()-60*60_000});
      await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal);
    }
    const ended=current();
    assert.ok(ended.deliveryStartFailure);
    // While the update still runs the start is refused, and the refusal names the command to run afterwards.
    const refused=await s.run.async(['run','--intake',ended.id]);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.match(refused.stderr,/activation is in progress/);
    assert.match(refused.stderr,new RegExp('crucible run --intake '+ended.id));
    updating.end();
    const rerun=await s.owner(['run','--intake',ended.id]);
    assert.match(rerun.stdout,/"worker": "ready"/);
    const started=await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    assert.equal(started.deliveryStartFailure,undefined);
  });
});

// Live run: a superagent's answer closed its own hold while the dashboard poll watched, and the command reported a failure
// ("Claim this event in the current session before acting.") although the answer had worked and the plan had moved on.
test('prod scenario: an answer that closes its own planning hold is reported as applied while the watcher sees it gone',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,route,current}=await grantedRequest(s);
    s.replies.push({message:'Should error responses be JSON too?',notes:'Use JSON.',ready:false,ownerPending:true});
    await s.decide(route,'proceed');
    await s.poll();
    const asked=s.planningEvent(current().id);
    assert.ok(asked,'the follow-up question reaches the superagent');
    await s.superagent(['superagent','claim',asked]);
    // The answer moves the question on: the watcher observes the goal without that hold while the planning turn runs, as its
    // continuous polling does in production, and closes the hold under the claimant before its decision finishes applying.
    const reply={message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:true,ownerPending:true};
    s.replies.push({toJSON(){
      s.queue.observe({time:new Date().toISOString(),complete:true,active:[current().id],uncertain:[],candidates:[]});
      return reply;
    }});
    await s.decide(asked,'Yes, errors are JSON too.');
    const log=s.queue.superagents.log().filter(row=>row.event===asked);
    assert.ok(log.some(row=>row.action==='answer'&&row.result==='handled'),JSON.stringify(log));
    assert.ok(!log.some(row=>row.result==='failed'),JSON.stringify(log));
    const db=new DatabaseSync(join(s.state,'watcher','queue.sqlite'));
    try{
      const work=db.prepare(`SELECT w.applied,w.handled FROM watch_superagent_work w JOIN watch_events e USING(seq) WHERE e.id=?`).get(asked);
      assert.ok(work.applied!=null&&work.handled!=null,JSON.stringify(work));
    }finally{db.close();}
    assert.ok(current().ready,'the plan moved on');
    // Live run 3: the reply said start while still marking the owner pending. The answering superagent holds the start grant, so
    // the plan starts on its answer. The go question stays open as a planning event; the superagent's "start" closes it and
    // reaches no new planning turn (that turn left the goal "planning / Delivery not started yet").
    await s.waitFor('the delivery workflow to start',()=>current().temporalAdmission?.runId);
    const go=await s.waitFor('the go question to reach the superagent',async()=>{await s.poll();return s.planningEvent(current().id);});
    assert.notEqual(go,asked,'the go is a new event, not the closed one');
    await s.superagent(['superagent','claim',go]);
    await s.decide(go,'start');
    assert.ok(!s.queue.superagents.log().some(row=>row.event===go&&row.result==='failed'));
    await assertDelivering(s,request,current);
    assert.equal(s.store.intakes().filter(intake=>intake.continuationOf===request.id).length,0,'no second planning turn on the running goal');
  });
});

// Live run 3, the same flow when the reply does not start: the plan waits for the go, and the "start" answer reaches delivery.
test('prod scenario: a go answered after a settled plan that did not start reaches delivery',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,route,current}=await grantedRequest(s);
    s.replies.push({message:'Should error responses be JSON too?',notes:'Use JSON.',ready:false,ownerPending:true});
    await s.decide(route,'proceed');
    await s.poll();
    const asked=s.planningEvent(current().id);
    assert.ok(asked,'the follow-up question reaches the superagent');
    await s.superagent(['superagent','claim',asked]);
    s.replies.push({message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(asked,'Yes, errors are JSON too.');
    assert.ok(current().ready&&!current().start,'the plan waits for the go');
    const go=await s.waitFor('the go question to reach the superagent',async()=>{await s.poll();return s.planningEvent(current().id);});
    assert.notEqual(go,asked,'the go is a new event, not the closed one');
    await s.superagent(['superagent','claim',go]);
    s.replies.push({message:goAsk,notes:'Use JSON, errors included.',brief,ready:true,start:false,ownerPending:true});
    await s.decide(go,'start');
    assert.ok(!s.queue.superagents.log().some(row=>row.event===go&&row.result==='failed'));
    await assertDelivering(s,request,current);
  });
});

// Live run: after the answer to "What observable result should count as acceptance...?" the hold became "The Orchestrator could
// not write a case list after your answer", and the owner's reply and the superagent's answer were both refused with that text.
test('prod scenario: a case-list hold the Orchestrator could not settle takes another answer from the owner and from a superagent',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const vague={outcome:'Add divide(a, b)',acceptance:['It works.'],dependencies:[]};
    const {route,current}=await grantedRequest(s);
    const holdEvent=async question=>{
      const view=await s.poll();
      assert.match(s.goalOf(view,current().id)?.question??'',question);
      const event=s.planningEvent(current().id);
      assert.ok(event,'the hold reaches the superagent');
      await s.superagent(['superagent','claim',event]);
      return event;
    };
    const planned={notes:'Add divide.',brief:vague,ready:true,start:true,ownerPending:true};
    s.replies.push({message:'Starting the change.',...planned});
    await s.decide(route,'proceed');
    const asked=await holdEvent(/What observable result should count as acceptance/);
    // The Orchestrator still writes no case list after the first answer: the hold is exhausted.
    s.replies.push({message:'Starting the change.',...planned});
    await s.decide(asked,'divide(a, b) returns the quotient.');
    const exhausted=await holdEvent(/could not write a case list after your answer/);
    const dashboard=s.goalOf(await s.poll(),current().id);
    assert.ok(dashboard.actions.includes('reply'),JSON.stringify(dashboard.actions));
    // The owner answers again from the dashboard's reply command: it issues a new planning turn, and fails the same way.
    const text=join(s.state,'again.txt');
    writeFileSync(text,'divide(6, 3) returns 2.');
    s.replies.push({message:'Starting the change.',...planned});
    await s.owner(['intake',s.config,text,current().id]);
    await s.waitFor('the retried planning turn',()=>!current().pending);
    const again=await holdEvent(/could not write a case list after your answer/);
    assert.notEqual(again,exhausted);
    // The superagent answers the same hold: the Orchestrator now writes the case list and the plan settles.
    s.replies.push({message:goAsk,notes:'Add divide.',brief:{outcome:'Add divide(a, b)\n\n'+formatCaseBlock(
      [{id:'quotient',text:'divide(6, 3) returns 2.'}]),acceptance:['divide(6, 3) returns 2.'],dependencies:[]},ready:true,start:false,ownerPending:true});
    await s.decide(again,'divide(6, 3) returns 2 and divide(1, 0) throws.');
    const settled=current();
    assert.equal(settled.caseHold,undefined);
    assert.equal(settled.ready,true);
    assert.equal(s.goalOf(await s.poll(),settled.id)?.step,'Plan settled; waiting for your go');
  });
});

// Round-2 review of #64: `crucible run --intake` started a settled plan whose start ended for any superagent holding the
// default `restart` permission, a restart answer started on any reply, and an owner-cancelled start could be restarted.
test('prod scenario: only the owner starts an ended plan with crucible run, and only a start answer restarts it from the planning event',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {request,current,delivered,updating}=await dependentPlan64(s);
    delivered();
    updating.begin();
    t.after(()=>updating.end());
    const {recoverPlanningTurns}=await import('../../src/temporal/planning-recovery.ts');
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    for(let attempt=0;attempt<2;attempt++){
      const intake=current();
      s.store.updateIntake(intake.id,intake.revision,{deliveryStartAt:Date.now()-60*60_000});
      await recoverPlanningTurns(s.store,s.client,s.binding,new AbortController().signal);
    }
    assert.ok(current().deliveryStartFailure);
    updating.end();
    // A superagent with only the default permissions (restart, no start grant) does not start the plan.
    await s.owner(['superagent','permissions',s.name,'--revoke','start','--project','sample']);
    const plain=await s.run.async(['run','--intake',current().id],s.name);
    assert.equal(current().temporalAdmission,undefined,plain.stdout+plain.stderr);
    assert.doesNotMatch(plain.stdout,/"started"/);
    // The start grant that admitted the request restarts it with a start answer, not with any reply.
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    await s.poll();
    const event=s.planningEvent(request.id);
    assert.ok(event,'the ended start raises a planning event');
    await s.superagent(['superagent','claim',event]);
    const reply=join(s.state,'reply64.json');
    writeFileSync(reply,JSON.stringify({decision:'looks fine, thanks',reason:'The person asked.'}));
    const stray=await s.run.async(['superagent','answer',event,reply,'--json'],s.name);
    assert.notEqual(stray.status,0,stray.stdout);
    assert.match(stray.stderr+stray.stdout,/start/i);
    assert.equal(current().temporalAdmission,undefined);
    // An owner-cancelled start is not restarted by anyone but a new request: no start answer, no run, no restart offer.
    const cancelled=current();
    s.store.updateIntake(cancelled.id,cancelled.revision,{deliveryStartFailure:'Delivery was cancelled before it started.'});
    await s.poll();
    const again=s.planningEvent(request.id)??event;
    await s.run.async(['superagent','claim',again],s.name);
    const brief64=await s.run.async(['superagent','brief',again,'--json'],s.name);
    assert.doesNotMatch(brief64.stdout,/ended before any workflow was issued/);
    writeFileSync(reply,JSON.stringify({decision:'start',reason:'The person asked.'}));
    const refused=await s.run.async(['superagent','answer',again,reply,'--json'],s.name);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.equal(current().temporalAdmission,undefined);
    const owner=await s.run.async(['run','--intake',current().id]);
    assert.equal(current().temporalAdmission,undefined,owner.stdout+owner.stderr);
  });
});

// Live run (L2): "Once subtract(a, b) is delivered, add divide(a, b)" was sent while subtract was another goal of the same
// project, and the Orchestrator asked every turn for subtract's job ID because its context never listed the project's goals.
test('prod scenario: a request that waits for another goal of the project names it from the planning context and starts when it is delivered',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [first]=s.store.intakes();
    await s.owner(['delegate',first.id,String(s.store.intake(first.id).revision)]);
    await s.waitFor('the first goal to start',()=>s.roles.length>0);
    // The planner resolves the dependency from the goals its context lists, as the live Orchestrator now can.
    const planner={toJSON(){
      const listed=/"projectGoals":\s*\[[\s\S]*?"id":\s*"([^"]+)"[\s\S]*?"status":\s*"(\w+)"/.exec(s.prompts.at(-1)??'');
      if(!listed)return {message:'Has the first goal been delivered, and what is its job ID?',notes:'Waiting for the ID.',ready:false,ownerPending:true};
      return {message:'Settled. Starting once it is delivered.',notes:'Depends on '+listed[1],brief:{...brief,dependencies:[listed[1]]},ready:true,start:true,ownerPending:false};
    }};
    s.replies.push(planner);
    const text=join(s.state,'dependent.txt');
    writeFileSync(text,'Once the first goal is delivered, also return the status as JSON.');
    // The start is refused for the goal it depends on and the request waits for it.
    const asked=await s.run.async(['intake',s.config,text,'--json']);
    assert.equal(asked.status,0,'a plan that waits for another goal is a success: '+asked.stderr);
    assert.match(asked.stderr+asked.stdout,/"status": "waiting"/);
    assert.match(asked.stderr+asked.stdout,new RegExp(`Starts by itself when goal ${first.id} `));
    const second=s.store.intakes().find(item=>item.id!==first.id);
    const listed=s.prompts.at(-1);
    assert.match(listed,/"projectGoals"/);
    assert.ok(listed.includes(first.id),'the planning context lists the first goal');
    assert.match(listed,/"status":\s*"running"/);
    const current=()=>s.store.intakes().filter(item=>item.id===second.id||item.continuationOf===second.id).at(-1);
    await s.waitFor('the dependent request to wait for the first goal',()=>current().startWait?.goal===first.id);
    assert.equal(current().temporalAdmission?.runId,undefined,'it does not start before the first goal is delivered');
    assert.equal(s.roles.length,1);
    // The live run: a superagent with a start grant answers "proceed" on a planning hold whose plan depends on the running goal.
    // The plan waits and starts by itself: the answer exits 0 and says it is waiting, instead of reporting a failure.
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
    const viaText=join(s.state,'dependent-superagent.txt');
    writeFileSync(viaText,'Once the first goal is delivered, also return the error status as JSON.');
    await s.superagent(['intake',s.config,viaText,'--json']);
    const third=s.store.intakes().find(item=>![first.id,second.id].includes(item.id)&&!item.continuationOf);
    await s.poll();
    const hold=s.planningEvent(third.id);
    assert.ok(hold,'the route question reaches the superagent');
    await s.superagent(['superagent','claim',hold]);
    s.replies.push(planner);
    const answered=await s.decide(hold,'proceed');
    assert.deepEqual([JSON.parse(answered.stdout).status,JSON.parse(answered.stdout).goal],['waiting',first.id],answered.stdout);
    const thirdNow=()=>s.store.intakes().filter(item=>item.id===third.id||item.continuationOf===third.id).at(-1);
    assert.equal(thirdNow().startWait?.goal,first.id);
    assert.equal(thirdNow().temporalAdmission?.runId,undefined);
    assert.equal(s.roles.length,1);
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[first.id],uncertain:[],candidates:[]});
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+first.id,
      event:{kind:'goal-ended',goal:first.id,project:'sample',ticket:null,reason:'Goal delivered.',state:'delivered'},stable:true,history:true}]});
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
  });
});

// Live run (L3): a planning hold that got the same answer again and again re-asked the same question, each round a full
// Orchestrator turn. After three identical answers the superagent is not offered the answer and escalates it to the owner.
test('prod scenario: a planning question that comes back after three identical answers is no longer offered to the superagent and goes to the owner',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    const {route,current}=await grantedRequest(s);
    // The live planner rewords its question every round: only the answers repeat (round-3 review).
    let asked=0;
    const ask=()=>({message:['Has subtract(a, b) been delivered, and what is its job ID?','What is the job ID of the delivered subtract(a, b)?','Which job ID did subtract(a, b) land under?','Please give the job ID for subtract(a, b).'][asked++%4],notes:'Waiting for the ID.',ready:false,ownerPending:true});
    s.replies.push(ask());
    await s.decide(route,'proceed');
    const hold=async()=>{
      await s.poll();
      const event=s.planningEvent(current().id);
      assert.ok(event,'the question reaches the superagent');
      await s.run.async(['superagent','claim',event],s.name);
      return event;
    };
    let event=await hold();
    for(let round=0;round<3;round++){
      const read=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
      assert.ok(read.commands.some(command=>command.startsWith('crucible superagent answer '+event)),`round ${round}: the answer is offered: ${JSON.stringify(read.commands)}`);
      s.replies.push(ask());
      await s.decide(event,'It was delivered a minute ago.');
      event=await hold();
    }
    // Three identical answers have each brought the same question back: the hold goes to the owner.
    const read=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    assert.ok(!read.commands.some(command=>command.startsWith('crucible superagent answer ')),JSON.stringify(read.commands));
    assert.match(read.ruling??'',/identical answers/);
    assert.match(read.ruling??'',/notify escalate/);
    const file=join(s.state,'again64.json');
    writeFileSync(file,JSON.stringify({decision:'It was delivered a minute ago.',reason:'The person asked.'}));
    const before=s.store.intakes().length;
    const refused=await s.run.async(['superagent','answer',event,file,'--json'],s.name);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.match(refused.stderr+refused.stdout,/identical answers/);
    assert.equal(s.store.intakes().length,before,'no further planning turn was issued');
    assert.equal(s.replies.length,0);
    // The owner still answers it, from the dashboard's reply or the terminal: the cap binds the superagent, not the person.
    assert.ok(s.goalOf(await s.poll(),current().id)?.actions.includes('reply'));
    const ownerRead=JSON.parse((await s.owner(['superagent','brief',event,'--json'])).stdout);
    assert.ok(ownerRead.commands.some(command=>command.startsWith('crucible superagent answer '+event)),`the owner's brief offers the answer: ${JSON.stringify(ownerRead.commands)}`);
    assert.doesNotMatch(ownerRead.ruling??'',/identical answers/);
    s.replies.push(ask());
    const answered=await s.run.async(['superagent','answer',event,file,'--json']);
    assert.equal(answered.status,0,answered.stderr+answered.stdout);
    await s.waitFor('the owner answer to reach a planning turn',()=>s.replies.length===0||undefined);
  });
});

// Round-3 review of #61-64 (L2): the dependency was submitted seconds earlier and is still planning when the dependent is planned.
test('prod scenario: a request that depends on a goal that is still planning waits for it and starts after it is delivered',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [first]=s.store.intakes();
    assert.equal(s.store.intake(first.id).temporalAdmission,undefined,'the first goal has not started: it is still planning');
    const planner={toJSON(){
      const listed=/"projectGoals":\s*\[[\s\S]*?"id":\s*"([^"]+)"[\s\S]*?"status":\s*"(\w+)"/.exec(s.prompts.at(-1)??'');
      if(!listed)return {message:'What is the job ID of the first goal?',notes:'Waiting for the ID.',ready:false,ownerPending:true};
      return {message:'Settled. Starting once it is delivered.',notes:'Depends on '+listed[1],brief:{...brief,dependencies:[listed[1]]},ready:true,start:true,ownerPending:false};
    }};
    s.replies.push(planner);
    const text=join(s.state,'dependent-planning.txt');
    writeFileSync(text,'Once the first goal is delivered, also return the status as JSON.');
    const asked=await s.run.async(['intake',s.config,text,'--json']);
    assert.match(s.prompts.at(-1),/"status":\s*"planning"/,'the planning context lists the first goal as planning');
    assert.equal(asked.status,0,'the wait is a success: '+asked.stderr);
    assert.match(asked.stderr+asked.stdout,/Starts by itself when goal/,'the plan waits instead of returning to its owner');
    const second=s.store.intakes().find(item=>item.id!==first.id);
    const current=()=>s.store.intakes().filter(item=>item.id===second.id||item.continuationOf===second.id).at(-1);
    await s.waitFor('the dependent request to wait for the first goal',()=>current().startWait?.goal===first.id);
    assert.equal(current().temporalAdmission?.runId,undefined);
    assert.doesNotMatch(current().messages.at(-1)?.content??'',/cannot start/,'the plan did not return to its owner');
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    assert.equal(current().temporalAdmission?.runId,undefined,'it still waits while the first goal is only planning');
    assert.ok(current().startWait,'and keeps waiting');
    // The owner's own commands report the wait as a status, not a failure.
    const delegated=await s.owner(['delegate',current().id,String(current().revision)]);
    assert.deepEqual([JSON.parse(delegated.stdout).status,JSON.parse(delegated.stdout).goal],['waiting',first.id],delegated.stdout);
    const rerun=await s.owner(['run','--intake',current().id]);
    assert.equal(JSON.parse(rerun.stdout).started?.status,'waiting',rerun.stdout);
    assert.ok(current().startWait,'the wait is kept');
    // The first goal starts and is delivered; only then does the dependent start.
    await s.owner(['delegate',first.id,String(s.store.intake(first.id).revision)]);
    await s.waitFor('the first goal to start',()=>s.roles.length>0);
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    assert.equal(current().temporalAdmission?.runId,undefined,'it does not start while the first goal runs');
    assert.equal(s.roles.length,1);
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[first.id],uncertain:[],candidates:[]});
    s.queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],candidates:[{key:'ended-'+first.id,
      event:{kind:'goal-ended',goal:first.id,project:'sample',ticket:null,reason:'Goal delivered.',state:'delivered'},stable:true,history:true}]});
    await startGoalWaiters(s.store,s.state,s.binding,new AbortController().signal,()=>{});
    await s.waitFor('the dependent goal to start',()=>current().temporalAdmission?.runId?current():undefined,30_000);
    await s.waitFor('the second Developer to start',()=>s.roles.length>1);
  });
});

// Live day-in-the-life run: the host lost power while a goal's Developer was working (SIGKILL of the dashboard and the worker). After
// the reboot the worker found the Developer's process gone and reported it interrupted without a result. The ticket ended Blocked
// ("The Developer ended interrupted with exit code unavailable, without a result"), with no retry, no hold and no way out for the
// owner. The interrupted Developer now runs again in its retained worktree and the goal delivers.
test('prod scenario: the worker and the Developer are killed mid-turn, the host reboots, and the goal still delivers',{timeout:600_000},async t=>{
  // The delivery checks need the Runner's contained check owner, which this Linux container's sandbox refuses.
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const developers=[];
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    if(role!=='developer'||developers.length)write('invocation.json',invocation);
    if(role==='developer'){
      developers.push(invocation);
      if(developers.length===1){
        // The power-off: the Developer's process started, wrote part of its work and is gone; the rebooted worker observes no result.
        const adapter=new HerdrAdapter();
        const handle=await adapter.launch({id:invocation.id,directory:invocation.directory,cwd:invocation.cwd,executable:process.execPath,
          args:['-e','setInterval(() => {}, 1000)']});
        await adapter.stop(handle);
        write('invocation.json',invocation);
        writeFileSync(join(invocation.cwd,'partial-work.txt'),'half done');
        return {state:'interrupted',directory:invocation.directory};
      }
      // The retry runs in the same worktree and keeps the work the first run left.
      assert.equal(readFileSync(join(invocation.cwd,'partial-work.txt'),'utf8'),'half done');
      git(invocation.cwd,'add','-A');
      if(git(invocation.cwd,'status','--porcelain'))git(invocation.cwd,'commit','-m','Add the feature');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const candidate=git(invocation.cwd,'rev-parse','HEAD');
      if(invocation.finalReviewAttempt==='single')
        write('stdout.log',{candidate,pass:true,findings:[],conformance:[],evidence:['Observed the change'],goalEvidence:['The change is on the candidate']});
      else{
        const task=suppliedAssignment(readInvocationInput(invocation));
        write('stdout.log',{candidate,pass:true,findings:[],evidence:['Source review observed the change'],
          criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  for(let n=0;n<8;n++)s.deliver.push(respond);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the interrupted Developer to run again',()=>developers.length>1,60_000);
    await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,240_000);
    assert.equal(developers.length,2,'the interrupted Developer ran again once');
    assert.notEqual(developers[1].id,developers[0].id,'the interrupted invocation is fenced');
    assert.equal(developers[1].cwd,developers[0].cwd,'in its retained worktree');
    assert.match(readInvocationInput(developers[1])??developers[1].stdin??'',/Recover the interrupted native assignment/);
    const view=await s.poll();
    assert.ok(!view.needsYou.some(item=>item.id===goal.id),'the owner has nothing to answer');
    assert.equal(s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id).length,0);
  });
});

// Round-4 review of #61-64: only a direct two-goal cycle was caught. A plan that waits through goals that wait on one another and
// come back to it waited for ever; it now returns to its owner at once, naming the loop.
test('prod scenario: plans that wait on one another through three goals return the closing plan to its owner instead of waiting for ever',{timeout:300_000},async t=>{
  const s=await scenario(t);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [first]=s.store.intakes();
    const dependent=async(text,on)=>{
      s.replies.push({message:'Settled. Starting once it is delivered.',notes:'Depends on '+on,brief:{...brief,dependencies:[on]},ready:true,start:true,ownerPending:false});
      const file=join(s.state,'dependent-'+randomUUID()+'.txt');
      writeFileSync(file,text);
      const asked=await s.run.async(['intake',s.config,file,'--json']);
      assert.equal(asked.status,0,'the wait is a success: '+asked.stderr);
      return s.store.intakes().find(item=>!known.has(item.id)&&(known.add(item.id),true));
    };
    const known=new Set([first.id]);
    const second=await dependent('Once the first goal is delivered, also return the status as JSON.',first.id);
    const third=await dependent('Once the second goal is delivered, also print a summary.',second.id);
    const current=id=>s.store.intakes().filter(item=>item.id===id||item.continuationOf===id).at(-1);
    await s.waitFor('both dependents to wait',()=>current(second.id).startWait?.goal===first.id&&current(third.id).startWait?.goal===second.id);
    // The first goal's plan is revised to wait for the third: first -> third -> second -> first, with nobody able to start.
    const planned=current(first.id);
    s.store.updateIntake(planned.id,planned.revision,{brief:{...planned.brief,dependencies:[third.id]}});
    const delegated=await s.run.async(['delegate',first.id,String(current(first.id).revision)]);
    assert.notEqual(delegated.status,0,'the closing plan does not wait');
    assert.match(delegated.stderr+delegated.stdout,/depends on itself through/);
    assert.equal(current(first.id).startWait,undefined);
    assert.equal(current(first.id).temporalAdmission?.runId,undefined);
    assert.match(delegated.stderr+delegated.stdout,/The plan returns to its owner to decide/);
    assert.equal(s.roles.length,0,'nothing started');
  });
});
