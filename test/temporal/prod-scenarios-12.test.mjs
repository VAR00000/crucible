import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {Context} from '@temporalio/activity';
import * as activities from '../../src/temporal/activities.mjs';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {stopOwnedProcess} from '../../src/platform/windows-job.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {formatCaseBlock} from '../../src/checks/closed-cases.ts';
import {onceOnlySteps,queueControls,runningGoalControls,setGoalPaused} from '../../src/install/factory-pause-host.ts';
import {onceOnlyRefusal,openWorkflows,temporalReader} from '../../src/install/update-carry-over.ts';
import {pauseFactory,resumeFactory} from '../../src/work/factory-pause.ts';
import {caseOutcome} from '../case-fixture.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {scenario,goAsk,brief,withWorker} from './prod-harness.mjs';
import {git,deliverEverything,startGoal,delivered} from './prod-roles.mjs';

// Production scenarios, split from prod-scenarios-8.test.mjs, which reached the per-file time limit (15 min on Windows CI): the review of a
// whole goal outlasts a restart and a usage limit (#1137), and a worker that dies at once does not hold its ticket for ever (#1164).

const fakeClaude=new URL('../fixtures/fake-claude.mjs',import.meta.url).href;

// Hard-project run (tarn, 2026-12-23): the host restarted while the Verifier reviewed the whole goal, and the Claude account reached its 5-hour
// limit. Nobody had judged anything, but the ticket went to Needs you: "Final review could not run: activity ScheduleToClose timeout". The review
// now starts again by itself, and only what the reviewer works counts against its time limit (#1137).
const twoParts={brief:{outcome:'Add both parts',acceptance:['Both parts exist'],dependencies:[]},plan:[
  {key:'first',outcome:caseOutcome('Add the first part','The first part exists'),acceptance:['The first part exists'],covers:[0],dependencies:[]},
  {key:'second',outcome:caseOutcome('Add the second part','The second part exists'),acceptance:['The second part exists'],covers:[0],
    dependencies:[{on:'first',reason:'Extends the file that the first part adds, so the second part file needs it first.'}]}]};
const lastTicket=(s,view,goal)=>s.goalOf(view,goal.id)?.outcomes.find(item=>item.key==='second');
async function deliversUnasked(s,goal){
  await s.waitFor('the goal to deliver',async()=>{
    const view=await s.poll();
    const ticket=lastTicket(s,view,goal);
    assert.equal(ticket?.needsOwner,undefined,JSON.stringify([ticket?.step,ticket?.reason]));
    return view.history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined;
  },240_000);
  assert.deepEqual(s.queue.superagents.snapshot().events.filter(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&/final review/i.test(item.event.reason??'')),[]);
}

test('prod scenario: the host restarts twice while the whole goal is reviewed; the review starts again by itself and the goal delivers (#1137)',{skip:herdrCoreSkip,timeout:600_000},async t=>{
  const s=await scenario(t),reviewers=[];
  deliverEverything(s,async invocation=>{
    if(invocation.finalReviewAttempt!=='single')return;
    if(!reviewers.includes(invocation.id))reviewers.push(invocation.id);
    if(reviewers.length>2)return;
    // The worker is gone for longer than its heartbeat allows. The restarted one looks for the reviewer that went with it and finds no result.
    if(Context.current().info.attempt===1)await delay(8000);
    return {state:'interrupted',directory:invocation.directory};
  });
  await withWorker(s,async()=>{
    const goal=await startGoal(s,s.config,twoParts);
    await deliversUnasked(s,goal);
    assert.equal(reviewers.length,3);
  });
});

/** The whole-goal reviewer as the real worker with a stand-in for the Claude CLI. A run that gets a `limit` ends its first turn at it. */
function realReviewer(t,s,limit){
  const home=process.env.CLAUDE_CONFIG_DIR,reviewers=[];
  process.env.CLAUDE_CONFIG_DIR=join(s.state,'claude-home');
  t.after(()=>{if(home===undefined)delete process.env.CLAUDE_CONFIG_DIR;else process.env.CLAUDE_CONFIG_DIR=home;});
  deliverEverything(s,invocation=>{
    if(invocation.finalReviewAttempt!=='single')return;
    if(!reviewers.some(({id})=>id===invocation.id))reviewers.push(invocation);
    const candidate=git(invocation.cwd,'rev-parse','HEAD'),run=reviewers.findIndex(({id})=>id===invocation.id)+1,cli=join(s.state,`claude-${run}.mjs`);
    if(!existsSync(cli)){
      const resets=limit(run);
      writeFileSync(cli,`Object.assign(process.env,${JSON.stringify({FAKE_CLAUDE_ARGS:join(s.state,'claude-args.json'),
        ...resets?{FAKE_CLAUDE_SCENARIO:'limit',FAKE_CLAUDE_LIMIT:`Claude AI usage limit reached|${Math.floor(resets/1000)}`}:{},
        FAKE_CLAUDE_ANSWER:JSON.stringify({candidate,pass:true,findings:[],conformance:[],evidence:['Observed the change'],goalEvidence:['Both parts are on the candidate']})})});\nawait import(${JSON.stringify(fakeClaude)});\n`);
    }
    return activities.executeInvocation({...invocation,executable:process.execPath,codebaseMemory:false,nativeCopilot:undefined,
      args:[cli,'--model','claude-haiku-5-5','--effort','low','--permission-mode','bypassPermissions'],
      backend:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}});
  });
  return reviewers;
}
const waitsForLimit=(s,goal)=>s.waitFor('the reviewer to wait for its limit',async()=>{
  const view=await s.poll(),ticket=lastTicket(s,view,goal);
  return /provider limit/.test(ticket?.step??'')?ticket:undefined;
},240_000);

test('prod scenario: the whole-goal reviewer reaches a usage limit that resets after its own time limit; it waits, goes on and the goal delivers (#1137)',{skip:herdrCoreSkip,timeout:600_000},async t=>{
  const s=await scenario(t);
  // The project gives its Verifiers 40 seconds. The provider says no for a minute.
  writeFileSync(s.config,JSON.stringify({...JSON.parse(readFileSync(s.config,'utf8')),timeouts:{verifier:40_000}}));
  git(dirname(s.config),'commit','-am','Verifiers get 40 seconds');
  const reviewers=realReviewer(t,s,()=>Date.now());
  await withWorker(s,async()=>{
    const goal=await startGoal(s,s.config,twoParts);
    const ticket=await waitsForLimit(s,goal);
    assert.match(ticket.step,/^Final review waiting for provider limit, resumes ~\d\d:\d\d$/);
    assert.equal(ticket.needsOwner,undefined);
    assert.equal(reviewers[0].timeoutMs,40_000);
    await deliversUnasked(s,goal);
    assert.equal(reviewers.length,1,'the same reviewer went on after the limit');
  });
});

test('prod scenario: the owner updates while the whole-goal reviewer waits hours for its limit; after a restart update names the way out, and pause and resume finish the goal (#1137)',{skip:herdrCoreSkip,timeout:600_000},async t=>{
  const s=await scenario(t),reviewers=realReviewer(t,s,run=>run===1&&Date.now()+5*3_600_000);
  const reader=await temporalReader();
  t.after(()=>reader.close());
  const held=async()=>(await openWorkflows([s.state],reader)).filter(workflow=>workflow.onceOnly);
  const host={state:s.state,actor:'owner',now:()=>new Date(),sleep:ms=>delay(ms),print:()=>{},
    goals:()=>runningGoalControls([s.state]),pauseGoal:(goal,id)=>setGoalPaused(goal,true,id),resumeGoal:(goal,id)=>setGoalPaused(goal,false,id),
    onceOnly:()=>onceOnlySteps([s.state]),...queueControls(s.state,'owner'),
    stopProcesses:async()=>['worker'],startProcesses:async()=>['worker'],setAutostart:async()=>[]};
  let goal;
  await s.worker.runUntil(async()=>{
    goal=await startGoal(s,s.config,twoParts);
    await waitsForLimit(s,goal);
    assert.deepEqual(await held(),[],'the review goes on after a restart, so update does not wait for it');
  });
  await (await s.newWorker()).runUntil(async()=>{
    const waiting=await s.waitFor('the restarted worker to take the reviewer over',async()=>{const open=await held();return open.length?open:undefined;},60_000);
    assert.match(onceOnlyRefusal(waiting),/\(executeInvocation\)\..*usage limit, that can take hours: crucible pause ends the wait/);
    assert.equal((await pauseFactory(host,{timeoutMs:60_000,pollMs:500})).status,'paused');
    assert.deepEqual(await held(),[],'nothing holds the update back now');
    assert.equal(reviewers.length,1);
  });
  // The stand-in replaced the command, and the review only starts again once the reviewer that it planned is confirmed stopped.
  writeFileSync(join(reviewers[0].directory,'invocation.json'),JSON.stringify(reviewers[0]));
  s.worker=await s.newWorker();
  await withWorker(s,async()=>{
    assert.equal((await resumeFactory(host)).status,'resumed');
    await deliversUnasked(s,goal);
    assert.equal(reviewers.length,2,'a new reviewer did the review');
  });
});

// The first spreadsheet run (#1146): a rejected review also noted a wrong result in code delivered earlier. The repair answered the blocker, the next
// review passed without repeating the note, and the superagent told the owner that nothing was missing.
test('prod scenario: a wrong result noted in a rejected review reaches the final reviewer and the superagent after the repair passes, and minor remarks do not (#1146)',{timeout:600_000},async t=>{
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const s=await scenario(t),defect='Redo after an undo adds a row to a sum (sum.mjs:4). The rule predates this change.',
    pageDefect='The page keeps a removed lock until it is reloaded (page.mjs:9).';
  const outcome=(key,text,dependencies=[])=>({key,outcome:`${text}\n\n${formatCaseBlock([{id:key,text}])}`,acceptance:[text],covers:[0],dependencies});
  const plan=[outcome('locks','Locked ranges refuse edits'),
    outcome('page','The page shows locked ranges',[{on:'locks',reason:'Shows the ranges that the first ticket adds, so it needs its file.'}])];
  const reviews=[],finals=[],repairs=[];
  const respond=invocation=>{
    const role=invocation.agent?.role,input=readInvocationInput(invocation)??'';
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),JSON.stringify(value));
    s.deliver.unshift(respond);
    if(role!=='developer'&&role!=='verifier')return activities.executeInvocation(invocation);
    write('invocation.json',invocation);
    if(role==='developer'){
      if(input.includes('Repair attempt'))repairs.push(input);
      writeFileSync(join(invocation.cwd,`part-${s.roles.length}.txt`),'part');
      git(invocation.cwd,'add','-A');git(invocation.cwd,'commit','-m','Add a part');
      write('stdout.log',{message:'Done.'});
    }else{
      const candidate=git(invocation.cwd,'rev-parse','HEAD'),verdict={candidate,pass:true,findings:[],evidence:['Observed the change']};
      if(invocation.finalReviewAttempt==='single'){
        finals.push(input);
        write('stdout.log',{...verdict,conformance:[],goalEvidence:['Both tickets are on the candidate'],
          followUps:[{kind:'wrong-result',note:pageDefect},{kind:'idea',note:'Rename the lock helper.'}]});
      }else{
        const [acceptance]=suppliedAssignment(input).acceptance;
        reviews.push(acceptance);
        write('stdout.log',reviews.length===1
          ?{...verdict,pass:false,criteria:[{met:false,note:'An edit in a locked range is accepted'}],findings:[{summary:'An edit in a locked range is accepted',case:'locks'}],
            followUps:[{kind:'wrong-result',note:defect},{kind:'test-gap',note:'Test a one-row range.'}]}
          :{...verdict,criteria:[{met:true,note:'Verified'}]});
      }
    }
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  s.deliver.push(respond);
  await withWorker(s,async()=>{
    s.replies.push({message:goAsk,notes:'Locks first.',brief:{outcome:'Add locked ranges',acceptance:['Locked ranges work'],dependencies:[]},plan,ready:true,start:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const [goal]=s.store.intakes();
    await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
    await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,300_000);
    assert.deepEqual(reviews,[plan[0].acceptance[0],plan[0].acceptance[0],plan[1].acceptance[0]],'the first ticket was rejected once');
    assert.equal(repairs.length,1);

    const status=JSON.parse((await s.superagent(['status','--intake',goal.id,'--json'])).stdout);
    const noted=status.outcomeReceipts.find(receipt=>receipt.key==='locks').followUps;
    assert.equal(noted?.length,1,'the superagent reads the wrong result and not the minor remark: '+JSON.stringify(status.outcomeReceipts));
    assert.ok(noted[0].startsWith(defect),noted[0]);
    assert.match(noted[0],/earlier review/,'the repair may have fixed it, so the note says that a later review passed without it');
    assert.equal(status.outcomeReceipts.find(receipt=>receipt.key==='page').followUps,undefined);
    assert.deepEqual(status.aggregate.followUps,[pageDefect]);
    assert.equal(finals.length,1);
    assert.ok(finals[0].includes(defect),'the review of the whole request judges it');
    assert.ok(!finals[0].includes('one-row range'));
    assert.ok(!repairs[0].includes(defect),'a note does not widen the repair');
  });
});

/**
 * A power-off in the first second of a worker: it wrote its start record and is gone before its containment receipt. Core lists its
 * terminal as finished after the restart.
 */
async function losePowerAtStart(invocation){
  const write=(name,value)=>writeFileSync(join(invocation.directory,name),JSON.stringify(value)),pidFile=join(invocation.directory,'pid');
  const core=async(...args)=>JSON.parse((await promisify(execFile)(process.env.HERDR_CORE_PATH??defaultHerdrCorePath(),args,{windowsHide:true})).stdout);
  write('invocation.json',invocation);
  write('containment-required.json',{id:invocation.id,version:2});
  const {address}=await core('run','--json','--bg','--no-parent','--label',`factory-invocation=${invocation.id}`,process.execPath,'-e',
    `require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000)`);
  const until=async check=>{for(const end=Date.now()+20_000;!await check();await delay(50))assert.ok(Date.now()<end,'The lost worker was not observed');};
  await until(()=>existsSync(pidFile)&&readFileSync(pidFile,'utf8'));
  const wrapperPid=Number(readFileSync(pidFile,'utf8')),wrapperIdentity=processIdentity(wrapperPid);
  write('started.json',{id:invocation.id,wrapperPid,wrapperIdentity,startedAt:new Date().toISOString()});
  stopOwnedProcess(wrapperPid,wrapperIdentity);
  await until(async()=>(await core('get','--json',address)).state==='finished');
}

/** Loses the first worker of each kind this way, and Crucible with it. The next worker process finds what is left, through the real activity. */
function losingPower(s,kinds){
  const lost=new Map(),runs=[];
  deliverEverything(s,invocation=>{
    const kind=invocation.agent?.role??(invocation.checkName?'check':undefined);
    runs.push([kind,invocation.id]);
    if(lost.get(kind)?.id===invocation.id)return activities.executeInvocation(invocation);
    if(lost.has(kind)||!kinds.includes(kind))return;
    return (async()=>{
      await losePowerAtStart(invocation);
      lost.set(kind,invocation);
      const {cancelled}=Context.current();
      return await cancelled;
    })();
  });
  return {lost,runs:kind=>new Set(runs.filter(run=>run[0]===kind).map(run=>run[1])).size};
}

async function submit(s){
  s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
  await s.owner(['intake',s.config,s.request,'--json']);
  const [goal]=s.store.intakes();
  await s.owner(['delegate',goal.id,String(s.store.intake(goal.id).revision)]);
  return goal;
}

// Hard-project run tarn-2 (#1164): the power went less than a second after the Developer of a ticket started. After the restart the ticket
// said "Developer working" for 50 minutes with no process, and its launch had failed the same way 118 times.
test('prod scenario: the power goes in the first second of a Developer and of a check, and each starts again by itself after the restart',{timeout:300_000},async t=>{
  const s=await scenario(t),power=losingPower(s,['developer','check']);
  let goal;
  await s.worker.runUntil(async()=>{
    goal=await submit(s);
    await s.waitFor('the Developer to be lost',()=>power.lost.has('developer'));
  });
  await (await s.newWorker()).runUntil(()=>s.waitFor('the Developer to finish and the check to be lost',()=>power.lost.has('check')));
  await withWorker({...s,worker:await s.newWorker()},async()=>{
    await delivered(s,goal);
    assert.equal(power.runs('developer'),2,'the lost Developer and one fresh one');
    assert.ok(power.runs('check')>1,'the lost check ran again as a new run');
    assert.ok(!(await s.poll()).needsYou.some(item=>item.id===goal.id));
    assert.ok(!s.queue.superagents.snapshot().events.some(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id),'nobody was asked');
  });
});

// The same run: the pause stayed at "Pausing", because it waited for the launch that never settled.
test('prod scenario: a pause settles after the power went in the first second of a Developer, and the resumed goal delivers',{timeout:300_000},async t=>{
  const s=await scenario(t),power=losingPower(s,['developer']);
  const host={state:s.state,actor:'owner',now:()=>new Date(),sleep:ms=>delay(ms),print:()=>{},
    goals:()=>runningGoalControls([s.state]),pauseGoal:(goal,id)=>setGoalPaused(goal,true,id),resumeGoal:(goal,id)=>setGoalPaused(goal,false,id),
    onceOnly:()=>onceOnlySteps([s.state]),...queueControls(s.state,'owner'),
    stopProcesses:async()=>['worker'],startProcesses:async()=>['worker'],setAutostart:async()=>[]};
  let goal;
  await s.worker.runUntil(async()=>{
    goal=await submit(s);
    await s.waitFor('the Developer to be lost',()=>power.lost.has('developer'));
  });
  await (await s.newWorker()).runUntil(async()=>{
    const paused=await pauseFactory(host,{timeoutMs:60_000,pollMs:500});
    assert.equal(paused.status,'paused',paused.summary);
    await s.waitFor('the ticket to be paused',async()=>s.goalOf(await s.poll(),goal.id)?.outcomes[0].step==='Paused'||undefined);
  });
  await withWorker({...s,worker:await s.newWorker()},async()=>{
    assert.equal((await resumeFactory(host)).status,'resumed');
    await delivered(s,goal);
    assert.equal(power.runs('developer'),2,'the lost Developer and one fresh one');
  });
});

// A launch that fails for good was tried again without an end and without a word. After its tries it counts as interrupted (the activity's
// own test), so each role runs again as a new run a few times and then asks, with the reason, instead of ending the goal.
test('prod scenario: a Developer, a check and a Verifier that can never start each ask with the reason, and the answer runs them again',{timeout:300_000},async t=>{
  const s=await scenario(t);
  let broken='developer';
  deliverEverything(s,invocation=>(invocation.agent?.role??(invocation.checkName?'check':undefined))===broken
    ?{state:'interrupted',directory:invocation.directory,launchFailure:'the disk is full'}:undefined);
  await withWorker(s,async()=>{
    const goal=await submit(s);
    for(const [kind,label,next] of [['developer','Run the Developer again','check'],['check','Re-check','verifier'],['verifier','Run the review again']]){
      assert.equal(broken,kind);
      const {need,way}=await s.waitFor(`the ${kind} to ask`,async()=>{
        const view=s.goalOf(await s.poll(),goal.id),needs=view?.needs??(view?.need?[view.need]:[]);
        for(const need of needs)for(const way of need.suggestions??[])if(way.label===label)return {need,way};
      },120_000);
      assert.match(JSON.stringify(need),/the disk is full/,'the hold names the reason');
      broken=next;
      const event=s.queue.superagents.snapshot().events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&item.status!=='handled');
      assert.ok(event,'the superagent hears of it');
      await s.owner(['superagent','answer',event.event.id,s.wayFile(way.answer??'recheck','The disk has room again.'),'--json']);
    }
    await delivered(s,goal);
  });
});
