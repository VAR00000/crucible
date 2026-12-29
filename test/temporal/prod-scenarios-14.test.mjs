import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {Context} from '@temporalio/activity';
import * as activities from '../../src/temporal/activities.mjs';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {coverlet} from '../coverlet-report.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {brief,goAsk,scenario,src,withWorker} from './prod-harness.mjs';
import {watchPlanningTurns} from '../../src/temporal/planning-recovery.ts';
import {clearFactoryPause,writeFactoryPause} from '../../src/work/factory-pause.ts';
import {stuckNote} from './prod-stuck-note.mjs';

// Production scenarios, split from prod-scenarios-3.test.mjs, which came near the per-file time limit (15 min on Windows CI).

// Public #69: the owner retires a project. A draft still waiting refuses the removal and names the command that ends it; once it is
// discarded the preview lists what goes and what stays, the removal saves a backup and leaves no trace of the project's goals in the
// dashboard, status or watcher, the repository keeps the delivered commit, and the same ID registers again as a new project. A
// superagent with owner authority then previews and removes the new project with --as and the repeated ID.
test('prod scenario: the owner removes a retired project with delivered goals and registers the same ID again; a superagent with owner authority removes it after the preview',{timeout:900_000},async t=>{
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const write=(invocation,name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    if(invocation.checkName&&!role){write(invocation,'invocation.json',invocation);}
    else write(invocation,'invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'feature-'+invocation.id.slice(0,8)+'.txt'),'feature');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add the feature');
      write(invocation,'stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      const candidate=git(invocation.cwd,'rev-parse','HEAD');
      if(invocation.finalReviewAttempt==='single')
        write(invocation,'stdout.log',{candidate,pass:true,findings:[],conformance:[],evidence:['Observed the change'],goalEvidence:['The change is on the candidate']});
      else{
        const task=suppliedAssignment(readInvocationInput(invocation));
        write(invocation,'stdout.log',{candidate,pass:true,findings:[],evidence:['Source review observed the change'],
          criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }
    }else if(invocation.checkName!==undefined||invocation.checkTier){
      write(invocation,'result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
      return {state:'completed',directory:invocation.directory,exitCode:0};
    }else return activities.executeInvocation(invocation);
    write(invocation,'result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
  s.deliver.push(always);
  const json=async(args,as)=>JSON.parse((await(as?s.superagent(args):s.owner(args))).stdout);
  let goal;
  await s.worker.runUntil(async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    // The goal's workflow ends: delivered where the Runner's contained publication runs (Windows); on a Linux sandbox that refuses it, the
    // goal ends blocked at publication. Either way it is finished work of a retired project.
    await s.waitFor('the goal to finish',async()=>{
      await s.poll();
      const admission=s.store.intake(goal.id).temporalAdmission;
      const status=admission?.runId&&(await s.client.getHandle(admission.workflowId,admission.runId).describe()).status.name;
      return status&&status!=='RUNNING'||undefined;
    },300_000).catch(async error=>assert.fail(error.message+await stuckNote(s,goal.id,[])));
    await s.poll();
  // The finished goal's work stays on main. Another request is still waiting for the owner.
  const delivered=git(s.state+'/repo','rev-parse','main');
  s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
  await s.owner(['intake',s.config,s.request,'--json']);
  const draft=s.store.intakes().find(item=>item.id!==goal.id);
  assert.ok(draft,'a second request waits for the owner');

  // Refused while it waits, with the exact command that ends it.
  const refused=await s.run.async(['project','remove','sample','--confirm','sample']);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,new RegExp(`crucible discard ${draft.id}`));
  await s.owner(['discard',draft.id]);

  // The preview lists what goes and what stays, and changes nothing.
  const preview=await json(['project','remove','sample','--dry-run','--json']);
  assert.deepEqual(preview.blocking,[]);
  assert.ok(preview.removes.goals>=2&&preview.removes.evidence.length>=1,JSON.stringify(preview.removes));
  assert.match(preview.keeps.text,/repository folder/);
  assert.ok(s.store.projects().some(item=>item.id==='sample'));
  const removal=['project','remove','sample','--confirm','sample','--json'];
  // A goal that ended without landing (a Linux sandbox that refuses publication) leaves commits only on its branch: the removal needs its own flag.
  if(preview.unlanded.length){
    const unconfirmed=await s.run.async(removal);
    assert.equal(unconfirmed.status,1);
    assert.match(unconfirmed.stderr,/--discard-unlanded/);
    removal.push('--discard-unlanded');
  }
  const gone=await json(removal);
  assert.ok(gone.backups.length>=1);
  // Nothing of the project is left: not in the dashboard, status, setup status or the watcher.
  const view=await s.poll();
  assert.ok(![...view.needsYou,...view.running,...view.drafts,...view.history].some(item=>item.project==='sample'||[goal.id,draft.id].includes(item.id)));
  assert.ok(!(view.projects??[]).some(item=>item.id==='sample'));
  assert.deepEqual((await json(['status'])).goals.filter(item=>item.project==='sample'),[]);
  const setup=await s.run.async(['setup','status','sample','--json']);
  assert.match(setup.stdout,/"registered":\s*false/,'setup status no longer lists the project as registered');
  assert.deepEqual(s.store.projects(),[]);
  assert.deepEqual(s.queue.superagents.snapshot().events.filter(item=>item.event.project==='sample'||[goal.id,draft.id].includes(item.event.goal)),[]);
  assert.equal(git(s.state+'/repo','rev-parse','main'),delivered,'the delivered commit stays on main');
  assert.ok(git(s.state+'/repo','branch','--list','factory/*')==='','Crucible\'s branches are gone');
  assert.ok(existsSync(s.config),'crucible.json stays');

  // The same ID registers again as a new project.
  s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
  await s.owner(['intake',s.config,s.request,'--json']);
  const fresh=s.store.intakes();
  assert.equal(fresh.length,1);
  assert.equal(fresh[0].project,'sample');
  assert.ok(![goal.id,draft.id].includes(fresh[0].id));
  assert.deepEqual(s.store.list('sample'),[]);

  // A superagent with owner authority removes it after the preview.
  await s.owner(['discard',fresh[0].id]);
  const refusedAs=await s.run.async(['project','remove','sample','--dry-run'],s.name);
  assert.equal(refusedAs.status,1,'without owner authority the superagent is refused');
  await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
  const seen=await json(['project','remove','sample','--dry-run','--json'],true);
  assert.equal(seen.project.id,'sample');
  assert.equal((await s.run.async(['project','remove','sample'],s.name)).status,1,'the removal repeats the project ID');
  await s.superagent(['project','remove','sample','--confirm','sample']);
  assert.deepEqual(s.store.projects(),[]);
  assert.ok(s.queue.superagents.log(s.name).some(row=>row.action==='project remove'&&row.authority==='owner'&&row.result==='ok'));
  });
});

// Rehearsal fault 88: the owner paused Crucible and then filed a request, which started a worker and was delivered while the page said
// "Paused". Here the CLI has the real worker start. The pause record is what `crucible pause` leaves, removing it is the last step of
// `crucible resume`, and the watch is the one the resumed worker runs.
test('prod scenario: a request filed while Crucible is paused is kept and starts no worker, and starts by itself after resume',{timeout:600_000},async t=>{
  const real=`export * from ${src('temporal/worker-startup.mjs')};`;
  const s=await scenario(t,{modules:Object.fromEntries(['temporal/console-turn.mjs','temporal/delegate-intake.mjs']
    .map(parent=>[parent+'|./worker-startup.mjs',real]))});
  const submitted=join(s.state,'brief.json');
  writeFileSync(submitted,JSON.stringify({...brief,outcome:'Also answer in JSON.\n\n'+brief.outcome}));
  await withWorker(s,async()=>{
    writeFactoryPause(s.state,{version:1,since:new Date().toISOString(),by:'owner',phase:'paused',goals:[],schedules:[],listeners:[],
      stopped:[],autostart:[],states:[s.state]});
    const note=/Crucible is paused\. This is kept and starts after crucible resume\./;
    const filed=await s.owner(['intake',s.config,s.request]);
    assert.match(filed.stdout,note);
    assert.match((await s.owner(['submit',s.config,submitted])).stdout,note);
    assert.equal(s.store.runnerOwner(),undefined,'no worker was started');
    assert.deepEqual([s.prompts.length,s.roles.length,s.store.intakes().map(item=>item.waitsForResume)],[0,0,[true,true]]);
    const view=await s.poll();
    assert.deepEqual(view.running.map(goal=>goal.step),['Waits for crucible resume','Waits for crucible resume']);

    s.replies.push({message:'Starting.',notes:'Use JSON.',brief,ready:true,start:true});
    clearFactoryPause(s.state);
    const stop=new AbortController(),watch=watchPlanningTurns(s.store,s.state,s.client,s.binding,stop.signal);
    try{
      await s.waitFor('both requests to start',()=>s.store.intakes().every(item=>item.temporalAdmission?.runId)||undefined,120_000);
      await s.waitFor('a Developer to start',()=>s.roles.length>0||undefined);
    }finally{stop.abort();await watch;}
    assert.equal(s.prompts.length,1,'the kept request was planned once');
  });
});

// Public #71 (Windows, 1.4.2-canary.20261216): a Developer's commit started a graph refresh inside the PostToolUse hook with the 5.5 s default
// budget, which also had to cover taking the lease and checking the existing graph. Verifiers' startup indexing of the same small repository took
// 4.3 s and 6.5 s, so both refreshes ended `Error: Codebase Memory budget exhausted` and overwrote codebase-memory-index.json, so a graph that was
// ready at startup read `failed`. The refresh now runs in a detached, lease-guarded process after the commit: the hook returns at once and tells the
// worker its graph is older than HEAD, an index that needs 7 s (more than the old budget) finishes, and the refresh has its own state beside the
// startup receipt. The Codebase Memory CLI is a double (the real binary is not installed here): a preloaded module answers `cli index_repository`
// after 7 s; every other part is production code, including the hook CLI, the detached runner, the lease and the worker's exit settle.
test('prod scenario: a Developer commits, the graph refresh takes longer than the old 5.5 s budget, and the worker is never held up by it',{timeout:600_000},async t=>{
  const s=await scenario(t);
  const {startGraph}=await import('./graph-refresh-sim.mjs');
  const {codebaseMemoryProjectId,CODEBASE_MEMORY_SERVER}=await import('../../src/memory/codebase-memory.ts');
  const {readRefreshState,settleBackgroundRefresh}=await import('../../src/memory/codebase-memory-refresh.ts');
  const {DEFAULT_CODEBASE_MEMORY_LIMITS}=await import('../../src/memory/codebase-memory-limits.ts');
  const {spawnSync}=await import('node:child_process');
  const {existsSync,mkdirSync,mkdtempSync,readFileSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {fileURLToPath}=await import('node:url');
  assert.ok(DEFAULT_CODEBASE_MEMORY_LIMITS.hookRefreshSeconds>5.5,'the default budget is longer than the one that ran out');
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const fake=join(s.state,'fake-codebase-memory.cjs');
  writeFileSync(fake,`const {basename}=require('node:path');
if(basename(process.argv[1]??'')==='cli'){
  const command=process.argv[4];
  const answer=data=>process.stdout.write(JSON.stringify({content:[{type:'text',text:JSON.stringify(data)}]}));
  const projects=JSON.parse(process.env.FAKE_CBM_PROJECTS??'[]');
  // Blocks the process, so the missing cli main module is never loaded; the index takes longer than the old 5.5 s budget.
  if(command==='index_repository')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,7000);
  answer(command==='list_projects'?{projects}:{status:'indexed'});process.exit(0);
}`);
  const hookCli=fileURLToPath(new URL('../../src/mvp-hook-cli.ts',import.meta.url));
  const runs=[];
  const respond=async invocation=>{
    const role=invocation.agent?.role;
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    write('invocation.json',invocation);
    if(role==='developer'){
      // The role works for longer than the activity's heartbeat window, as a real one does: it heartbeats, or the activity is retried.
      const activity=Context.current(),beat=setInterval(()=>activity.heartbeat({invocation:invocation.id,directory:invocation.directory}),1000);
      const before=git(invocation.cwd,'rev-parse','HEAD');
      startGraph(invocation.directory,invocation.cwd,before);
      const startup=readFileSync(join(invocation.directory,'codebase-memory-index.json'),'utf8');
      const project=codebaseMemoryProjectId(invocation.cwd),guard=join(invocation.directory,'mvp-guard');mkdirSync(guard,{recursive:true});
      // The account cache and runtime roots are short in production; under the deep invocation directory the lease database path passes Windows MAX_PATH.
      const short=mkdtempSync(join(tmpdir(),'cbm-')),cache=join(short,'cache'),runtime=join(short,'runtime');mkdirSync(cache,{recursive:true});mkdirSync(runtime,{recursive:true});
      const policy=join(guard,'policy.json');
      writeFileSync(policy,JSON.stringify({version:1,invocation:invocation.id,mode:'change',cwd:invocation.cwd,snapshot:{directory:invocation.directory},allowedPaths:null,
       refreshCodebaseMemory:true,codebaseMemory:{server:CODEBASE_MEMORY_SERVER,project,workspace:invocation.cwd,executable:process.execPath,cache,runtime,providerArgs:['--bound']}}));
      writeFileSync(join(invocation.cwd,'divide-'+randomUUID().slice(0,8)+'.txt'),'divide');
      git(invocation.cwd,'add','-A');
      git(invocation.cwd,'commit','-m','Add divide');
      const head=git(invocation.cwd,'rev-parse','HEAD');
      // The commit's PostToolUse hook, as Claude runs it (the Codex and Copilot payloads are covered by test/codebase-memory-refresh.test.ts).
      const started=Date.now();
      const hook=spawnSync(process.execPath,[hookCli,'claude',policy],{cwd:invocation.cwd,encoding:'utf8',windowsHide:true,timeout:60_000,
       input:JSON.stringify({hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command:'git commit -m "Add divide"'},cwd:invocation.cwd}),
       env:{...process.env,CBM_CACHE_DIR:cache,CBM_RUNTIME_DIR:runtime,NODE_OPTIONS:`--require ${JSON.stringify(fake)}`,
        FAKE_CBM_PROJECTS:JSON.stringify([{name:project,root_path:invocation.cwd}])}});
      const hookMs=Date.now()-started;
      assert.equal(hook.status,0,hook.stderr);
      const context=JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
      const running=readRefreshState(invocation.directory);
      // The worker's own end: it waits for the running refresh (the exit settle), as the invocation worker does before it publishes the result.
      const settled=await settleBackgroundRefresh(invocation.directory,60_000);
      clearInterval(beat);
      runs.push({hookMs,context,running,settled,before,head,startup,after:readFileSync(join(invocation.directory,'codebase-memory-index.json'),'utf8'),
       lease:existsSync(join(invocation.directory,'codebase-memory-index-lease.json')),directory:invocation.directory});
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
    }else if(invocation.checkName!==undefined||invocation.checkTier){
      write('stdout.log',{message:'The check passes.'});
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
  s.deliver.push(always);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the Developer\'s refresh to finish',()=>runs.length>0||undefined,180_000);
    const run=runs[0];
    assert.ok(run.hookMs<6500,`the hook returned in ${run.hookMs} ms, long before the 7 s index finished (it no longer waits for it)`);
    assert.equal(run.running.status,'running',JSON.stringify(run));assert.equal(run.running.graphCommit,run.before,JSON.stringify(run));
    assert.match(run.context,new RegExp(`older commit: graph ${run.before.slice(0,10)}, HEAD ${run.head.slice(0,10)}`));
    const refreshLog=(()=>{try{return readFileSync(join(run.directory,'codebase-memory-refresh.log'),'utf8');}catch{return '(no refresh log)';}})();
    assert.equal(run.settled.status,'refreshed',JSON.stringify(run.settled)+'\n'+refreshLog);assert.equal(run.settled.graphCommit,run.head);
    assert.equal(run.after,run.startup,'the startup receipt is as startup left it (the refresh has its own state)');
    assert.equal(run.lease,false,'no lease is left');
    // The goal continues: its Verifier passes the change.
    await s.waitFor('the review to pass',async()=>s.goalOf(await s.poll(),goal.id)?.outcomes?.some(outcome=>outcome.reviews?.some(review=>review.pass))||undefined,180_000);
    await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,240_000);
    for(const intake of s.store.intakes()){
      const admission=intake.temporalAdmission;
      if(admission?.runId)await s.client.getHandle(admission.workflowId,admission.runId).terminate('Scenario finished').catch(()=>{});
    }
    await s.poll();
  });
});

// Public #73: the project's coverage check read a coverlet report (`branch="True"`) as having no branches at all, so a `minBranches`
// failed with "no branch data" and a ratchet never saw its branch total. The owner runs `crucible setup status --verify-checks` on
// the project (the same command and evaluator a delivery's coverage check uses); it now reads coverlet's totals. This needs no delivery.
test('prod scenario: a project whose coverage command writes a coverlet report is verified with its branch totals',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const writer=`require('node:fs').writeFileSync('coverage.cobertura.xml',${JSON.stringify(coverlet)})`;
  const configure=minBranches=>{
    writeFileSync(s.config,JSON.stringify({id:'sample',repo:'.',target:'main',parallelism:{maxParallelTickets:3},
      checks:[{name:'check',executable:process.execPath,args:['-v']}],
      coverage:{executable:process.execPath,args:['-e',writer],report:'coverage.cobertura.xml',minLines:80,minBranches}}));
    s.git('add','crucible.json');
    s.git('commit','-m','Configure coverage '+minBranches);
  };
  const verify=async()=>JSON.parse((await s.owner(['setup','status','sample','--verify-checks','--json'])).stdout).checks;
  // The scenario needs the worker only to close the harness cleanly: nothing is delivered.
  await withWorker(s,async()=>{
    // The report has 5 of 6 lines and 1 of 2 branches: a 40% minimum passes and a 60% minimum fails on the number, not on "no branch data".
    configure(40);
    const passing=await verify();
    assert.equal(passing.results.find(item=>item.name==='coverage')?.exitCode,0,JSON.stringify(passing));
    assert.equal(passing.results.find(item=>item.name==='coverage')?.failure,undefined,JSON.stringify(passing));
    configure(60);
    const failing=await verify();
    assert.equal(failing.status,'failing');
    assert.match(failing.reason,/coverage failed: branches coverage 50% is below the minimum 60%/);
    assert.doesNotMatch(failing.reason,/no branch/i);
  });
});

// Public #72: with one superagent registered and connected to a live chat, `crucible doctor --json` failed its only required row,
// "Superagent listeners" ("Goals are running. Resume a superagent listener or send a heartbeat."), while Crucible delivered messages to
// that chat and `setup status` said `chat: connected`. The row counted heartbeats alone, and a connected chat sends none. The doctor row
// now counts what the Superagent page counts. The scenario runs a goal (its Developer working, no delivery needed) and asks the same
// function `doctor` uses (superagentListenerRow) with the goals the dashboard shows running.
test('prod scenario: doctor does not fail the superagent listener row while the superagent chat is connected and a goal runs',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const {superagentListenerRow}=await import('../../src/install/installer.ts');
  const {DatabaseSync}=await import('node:sqlite');
  let goal;
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the Developer to work',()=>s.roles.length>0||undefined,120_000);
    const view=await s.waitFor('the goal to show as running',async()=>{
      const polled=await s.poll();
      return polled.running.some(item=>item.id===goal.id)?polled:undefined;
    });
    const running=async()=>view.running.length>0;
    // Registered, no chat, no heartbeat: nothing reaches the superagent, and the row fails with the fix.
    const before=await superagentListenerRow(s.state,running);
    assert.equal(before.row.ok,false);
    assert.match(before.row.note,/Goals are running and no superagent is reachable.*lookout: no chat is connected/);
    // The chat connects; no heartbeat is sent. setup status reports it, and doctor passes the row and says how it is reached.
    s.queue.connectSuperagentChat({name:s.name},'owner-chat',Date.now());
    const agents=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent.agents;
    assert.equal(agents.find(agent=>agent.name===s.name)?.chat,'connected');
    const connected=await superagentListenerRow(s.state,running);
    assert.equal(connected.row.ok,true,connected.row.note);
    assert.equal(connected.row.note,'1 of 1 reachable (chat connected).');
    assert.equal(connected.health.listening,0,'the chat sent no heartbeat');
    // A delivery to the chat fails: the page says "Chat unreachable", and the row fails again and says how to reconnect.
    const db=new DatabaseSync(join(s.state,'watcher','queue.sqlite'));
    try{db.prepare("UPDATE watch_superagent_chats SET failure='Message held by permission mode.' WHERE name=?").run(s.name);}finally{db.close();}
    const failed=await superagentListenerRow(s.state,running);
    assert.equal(failed.row.ok,false);
    assert.equal(failed.row.required,true);
    assert.match(failed.row.note,/lookout: its chat is unreachable\. Reconnect it from the chat with crucible superagent connect --as lookout/);
    // Reconnecting from the chat clears the failure and the row passes again.
    s.queue.connectSuperagentChat({name:s.name},'owner-chat',Date.now());
    assert.equal((await superagentListenerRow(s.state,running)).row.ok,true);
  });
});

// Public #74: `crucible setup status <project> --verify-checks` ran the project's top-level `mutation` check without HERDR_MUTATION_FILES
// (only the invocation worker set it), so a mutation command that exits non-zero without it was reported "failing, mutation exited with
// code 1" although a delivery passes it. The owner's command now runs it as a delivery does, with an empty list, and says so. No delivery needed.
test('prod scenario: setup status --verify-checks runs the mutation check with HERDR_MUTATION_FILES and reports it as verified with no changed files',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const command=survivors=>`if(process.env.HERDR_MUTATION_FILES===undefined){console.error('HERDR_MUTATION_FILES is required');process.exit(1);}`+
    `if(JSON.parse(process.env.HERDR_MUTATION_FILES).length!==0)process.exit(2);console.log(${JSON.stringify(JSON.stringify(survivors))})`;
  const configure=(survivors,maxSurvivors)=>{
    writeFileSync(s.config,JSON.stringify({id:'sample',repo:'.',target:'main',parallelism:{maxParallelTickets:3},
      checks:[{name:'check',executable:process.execPath,args:['-v']}],
      mutation:{executable:process.execPath,args:['-e',command(survivors)],maxSurvivors}}));
    s.git('add','crucible.json');
    s.git('commit','-m','Configure mutation '+survivors.length);
  };
  const verify=async()=>JSON.parse((await s.owner(['setup','status','sample','--verify-checks','--json'])).stdout).checks;
  await withWorker(s,async()=>{
    configure([],0);
    const passing=await verify();
    const mutation=passing.results.find(item=>item.name==='mutation');
    assert.equal(mutation?.exitCode,0,JSON.stringify(passing));
    assert.match(mutation.note,/Verified with no changed files, not as a full mutation run/);
    assert.notEqual(passing.status,'failing',passing.reason);
    // The report is validated as a delivery does: survivors above maxSurvivors fail it, up to maxSurvivors pass.
    configure(['a.js:3 flipped','b.js:9 removed'],1);
    const surviving=await verify();
    assert.equal(surviving.status,'failing');
    assert.match(surviving.reason,/mutation failed: Mutation check found 2 surviving mutants \(maximum 1\)/);
    configure(['a.js:3 flipped'],1);
    assert.notEqual((await verify()).status,'failing');
  });
});

// Portal faults 68 and 95: the chat went on naming holds that had been answered elsewhere, and answered "is anything wrong?" from memory.
test('prod scenario: a question the chat was told about goes away elsewhere and the chat hears once that it is over',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const {chatMessage}=await import('../../src/superagent/superagent-chat.ts');
  await withWorker(s,async()=>{
    s.queue.superagents.heartbeat({name:s.name});
    s.queue.connectSuperagentChat({name:s.name},'owner-chat',Date.now(),'another-chat');
    s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    const send=()=>{
      const claim=s.queue.reserveChatSend(s.name,Date.now(),5_000);
      if(claim)s.queue.settleChatSend(claim,undefined,0);
      return claim&&chatMessage(claim);
    };
    await s.waitFor('the question to reach the chat',async()=>{await s.poll();return /^Crucible: needs-owner/.test(send()??'')||undefined;},120_000);
    await s.owner(['discard',goal.id]);
    const sent=[];
    await s.waitFor('the chat to hear that it is over',async()=>{
      await s.poll();
      const text=send();
      if(text)sent.push(text);
      return sent.some(item=>/^Crucible: over \(1\)/.test(item))||undefined;
    },60_000);
    await s.poll();
    for(let text=send();text;text=send())sent.push(text);
    assert.equal(sent.filter(item=>/^Crucible: over/.test(item)).length,1);
    assert.doesNotMatch(sent.join('\n'),/Which format/);
    const status=JSON.parse((await s.superagent(['status','--json'])).stdout);
    assert.deepEqual(status.troubles,[]);
    assert.match(status.troublesNote,/whether something is wrong is not known/,'no dashboard process runs here');
  });
});

// Portal round 9: with only the default permissions a superagent let a ticket that contradicts itself go on, and the Developer was told that the
// owner had said so. A re-check of a request whose worker waits at its terminal said that it goes on.
test('prod scenario: a superagent passes on that a contradiction stays as written only with the owner\'s authority, and a worker at its terminal is no work that goes on',{timeout:300_000},async t=>{
  const s=await scenario(t),repo=dirname(s.config);
  mkdirSync(join(repo,'docs/invariants'),{recursive:true});
  writeFileSync(join(repo,'docs/invariants/text.md'),'# Text\n\n## TEXT-001\nEvery response is plain text.\n');
  s.git('add','docs');s.git('commit','-m','Record the rule');
  s.deliver.push(invocation=>{
    const candidate=execFileSync('git',['rev-parse','HEAD'],{cwd:invocation.cwd,encoding:'utf8'}).trim();
    for(const [name,value] of [['invocation.json',invocation],['stdout.log',{candidate,waiting:{kind:'requirements',reason:'The list of names lacks it.',resumeCondition:'One side changes.',
      conflicts:['The response is JSON.','TEXT-001'],evidence:['seen']}}],['result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0}]])
      writeFileSync(join(invocation.directory,name),JSON.stringify(value));
    return {state:'completed',directory:invocation.directory,exitCode:0};
  });
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes(),why='The list is right now.';
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    const {inspectTemporalGoalReports}=await import('../../src/work/temporal-assignment-status.ts');
    const {key}=await s.waitFor('the contradiction',async()=>(await inspectTemporalGoalReports(s.store,goal.id,s.binding.address).catch(()=>undefined))
      ?.progress?.find(item=>item.needs?.cause.passages?.length===2&&item.needs.goOn),120_000);
    // Nobody has looked yet, so the hold has no event: the command itself is refused.
    const refused=async args=>{
      const {status,stdout,stderr}=await s.run.async(args,s.name);
      assert.notEqual(status,0,stdout);
      assert.match(stdout+stderr,/neither passage has to change is the owner's decision/);
    };
    await refused(['recheck','--intake',goal.id,key,'--reason',why]);
    const event=await s.waitFor('the event',async()=>{await s.poll();return s.planningEvent(goal.id);});
    await refused(['recheck','--intake',goal.id,key,'--reason',why]);
    await s.superagent(['superagent','claim',event]);
    await refused(['superagent','answer',event,s.wayFile('recheck',why)]);
    assert.equal(s.roles.length,1,'the Developer did not go on');
    await s.owner(['superagent','permissions',s.name,'--grant','amend']);
    await s.superagent(['superagent','claim',event]);
    await s.superagent(['superagent','answer',event,s.wayFile('recheck',why)]);
    const developer=await s.waitFor('the Developer to go on',()=>s.roles[1],120_000);
    assert.match(readInvocationInput(developer),/The owner says that neither passage has to change/);
    const logged=s.queue.superagents.log(s.name).filter(row=>row.authority==='owner').map(row=>[row.action,row.decision,row.goal,row.outcome]);
    assert.deepEqual(logged,[['recheck','Neither passage of the ticket has to change.',goal.id,key]]);

    const again=async(...ticket)=>s.run.async(['recheck','--intake',goal.id,...ticket]);
    for(const ticket of [[],[key]])assert.equal(JSON.parse((await again(...ticket)).stdout).status,'running');
    writeFileSync(join(developer.directory,'terminal-prompt.json'),JSON.stringify({state:'blocked',kind:'prompt'}));
    for(const ticket of [[],[key]]){
      const {status,stderr}=await again(...ticket);
      assert.equal(status,1);
      assert.match(stderr,/A worker of this request waits for you/);
    }
  });
});
