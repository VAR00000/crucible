import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import * as activities from '../../src/temporal/activities.mjs';
import {caseOutcome} from '../case-fixture.ts';
import {loadProject} from '../../src/project/project.ts';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {brief,goAsk,scenario,withWorker} from './prod-harness.mjs';

// Continued from prod-scenarios.test.mjs, which reached the per-file time limit (15 min on Windows CI).

// Public #61: a ticket's source review had passed, but the final reviewer returned `pass:true` without its "evidence" and
// "goalEvidence" arrays. Both re-checks refused the same way and the hold reached the superagent with no answer to give. The same
// reviewer is now asked once to resubmit; if it still omits them, the hold names the fields and the reviewer run, and offers to
// integrate on the reviewer's pass and the Verifier's recorded evidence.
async function missingEvidenceFinalReview(t,{corrects}){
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
// named a way to do it: not status, not the hold's brief, not the help. Status and the brief now name `crucible intake`.
test('prod scenario: a superagent reads a held goal\'s brief, runs the offered crucible intake and the Orchestrator gets the message',{timeout:600_000},async t=>{
  const s=await scenario(t);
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

    // Status and the hold's brief name the way to ask.
    const eventId=()=>s.queue.superagents.snapshot().events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===plan.id)?.event.id;
    const event=await s.waitFor('the hold event',async()=>{await s.poll();return eventId();});
    const status=JSON.parse((await s.superagent(['status','--intake',plan.id,'--json'])).stdout);
    assert.match(status.orchestrator.ask.note,/crucible intake <project\.json> <message\.txt>/);
    const eventBrief=JSON.parse((await s.superagent(['superagent','brief',event,'--json'])).stdout);
    const offered=eventBrief.commands.find(command=>command.startsWith('crucible intake ')&&command.includes('crucible.json'));
    assert.ok(offered,JSON.stringify(eventBrief.commands));
    // The superagent runs the offered line with its own message file.
    const message=join(s.state,'ask.txt'),question='Why is the reviewer evidence missing on goal '+plan.id+'?';
    writeFileSync(message,question);
    s.replies.push({message:'The reviewer could not run its check.',notes:'',ready:false,ownerPending:false});
    const asked=await s.run.async(['intake',s.config,message,'--json'],s.name);
    assert.equal(asked.status,0,asked.stderr+asked.stdout);
    const request=s.store.intakes().find(item=>item.id!==plan.id);
    assert.equal(request.messages[0].content,question,'the Orchestrator received the message');
    // Owner-only stays: without the owner grant the same command is refused and records nothing more.
    await s.owner(['superagent','permissions',s.name,'--revoke','owner','--project','sample']);
    const count=s.store.intakes().length,refused=await s.run.async(['intake',s.config,message,'--json'],s.name);
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,/Missing permission/);
    assert.equal(s.store.intakes().length,count);
  });
});
