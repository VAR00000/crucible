import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {Context} from '@temporalio/activity';
import * as activities from '../../src/temporal/activities.mjs';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {stopOwnedProcess} from '../../src/platform/windows-job.ts';
import {onceOnlySteps,queueControls,runningGoalControls,setGoalPaused} from '../../src/install/factory-pause-host.ts';
import {pauseFactory,resumeFactory} from '../../src/work/factory-pause.ts';
import {loadProject} from '../../src/project/project.ts';
import {brief,goAsk,scenario,withWorker} from './prod-harness.mjs';
import {deliverEverything,delivered} from './prod-roles.mjs';

// Production scenarios, continued from prod-scenarios-3.test.mjs.

// #929 (2026-12-17): a superagent scoped to project "compass" with owner authority for it was asked to deal with project "compass-dmf". It
// recommended removing the project and told the owner to widen its scope "on the Superagent page. That's another change only you can make."
// The owner wants parity: what the owner asks the superagent in the chat, it does. Under owner authority it widens its own scope and owner
// authority, discards the waiting request and removes the other project, and the owner sees a notice for each change it made as owner.
test('prod scenario: a superagent scoped to one project removes another project the owner asks about, widening its own scope and owner authority itself',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const git=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
  const otherRepo=join(s.state,'other-repo'),otherConfig=join(otherRepo,'crucible.json');
  mkdirSync(otherRepo,{recursive:true});
  git(otherRepo,'init','-q','-b','main');
  writeFileSync(otherConfig,JSON.stringify({id:'other',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}]}));
  git(otherRepo,'add','crucible.json');
  git(otherRepo,'commit','-q','-m','Configure Crucible');
  s.store.registerProject(loadProject(otherConfig));
  // The production setup: the identity listens to one project and holds owner authority for it.
  await s.owner(['superagent','scope',s.name,'--project','sample']);
  await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
  await withWorker(s,async()=>{
    // The other project has a request still waiting for the owner.
    s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
    await s.owner(['intake',otherConfig,s.request,'--json']);
    const draft=s.store.intakes().find(item=>item.project==='other');
    assert.ok(draft);
    await s.poll();

    // The owner asks the superagent to remove it. Outside its owner authority, the refusal names what the superagent runs itself.
    const refused=await s.run.async(['project','remove','other','--dry-run'],s.name);
    assert.equal(refused.status,1);
    // Owner authority no longer needs a wider listening scope (public #84); widening the scope too still works.
    assert.match(refused.stderr,/crucible superagent permissions lookout --grant owner --as lookout.*Its listening scope stays as it is/s);
    assert.doesNotMatch(refused.stderr,/only you|Superagent page/);
    await s.superagent(['superagent','scope',s.name,'--all-projects']);
    await s.superagent(['superagent','permissions',s.name,'--grant','owner','--project','other']);
    assert.deepEqual(s.queue.superagents.get(s.name).ownerProjects,['sample','other']);

    // The preview names the waiting request and the command that ends it; the superagent runs it, then removes the project.
    const preview=JSON.parse((await s.superagent(['project','remove','other','--dry-run','--json'])).stdout);
    assert.deepEqual(preview.blocking.map(item=>item.end),[`crucible discard ${draft.id}`]);
    await s.superagent(['discard',draft.id]);
    await s.superagent(['project','remove','other','--confirm','other']);
    assert.deepEqual(s.store.projects().map(item=>item.id),['sample']);
    const view=await s.poll();
    assert.ok(!(view.projects??[]).some(item=>item.id==='other'));
    assert.ok(![...view.needsYou,...view.running,...view.drafts,...view.history].some(item=>item.id===draft.id));

    // The owner sees each change the superagent made as owner on the dashboard, and the action log names the identity.
    const notices=s.queue.chatUnreachableLines().join('\n');
    assert.match(notices,/lookout used owner authority: crucible superagent scope lookout --all-projects\./);
    assert.match(notices,/lookout used owner authority: crucible superagent permissions lookout --grant owner --project other\./);
    assert.match(notices,/lookout used owner authority: crucible project remove other\./);
    const log=s.queue.superagents.log(s.name);
    assert.ok(log.some(row=>row.action==='discard'&&row.authority==='owner'));
    assert.ok(log.some(row=>row.action==='project remove'&&row.authority==='owner'&&row.result==='ok'));
  });
});

// #76 (2026-12-17): a connected superagent held owner authority for all projects and every permission, and the owner said "do
// anything I can do, so I do not have to click". Routine notices about its own owner commands and an idle event missed their
// pick-up and were escalated; it could not close the escalations the owner then held ("own escalation, which only the owner
// decides"), had no CLI for "mark this notice handled", and a complete from another shell of the same chat, minutes after its claim,
// was refused with "Claim this event in the current session before acting."
test('prod scenario: a superagent with owner authority for all projects closes escalations and notices itself, and routine notices do not escalate',{timeout:300_000},async t=>{
  const {watchObservation}=await import('../../src/superagent/watch-events.ts');
  const s=await scenario(t);
  // The dashboard's detector observes the view with the owner notices, as it does in production. A question that waits is not idle.
  const observe=async(idle=false)=>{
    const view=await s.data.refresh(),observation=watchObservation({...view,banners:[...view.banners,...s.queue.chatUnreachableLines()]});
    if(idle)observation.candidates.push({key:'idle',event:{kind:'idle',project:null,goal:null,ticket:null,reason:'No active goals remain.'}});
    s.queue.observe(observation);
    return view;
  };
  await withWorker(s,async()=>{
    await s.owner(['superagent','scope',s.name,'--all-projects']);
    await s.owner(['superagent','permissions',s.name,'--grant','owner,schedule,cancel,discard,dismiss,pause,resume,manage,amend']);
    // Owner commands the superagent ran for the owner leave notices.
    await s.superagent(['superagent','permissions',s.name,'--grant','note']);
    await s.superagent(['superagent','scope',s.name,'--all-projects']);
    s.replies.push({message:'Which format?',notes:'',ready:false,ownerPending:true});
    await s.owner(['intake',s.config,s.request,'--json']);
    const draft=s.store.intakes().find(item=>item.project==='sample');
    await observe();
    const asked=s.planningEvent(draft.id);
    assert.ok(asked);
    // Ten minutes pass without a pick-up.
    s.queue.tickSuperagent(Date.now()+11*60_000);
    const snapshot=s.queue.superagents.snapshot(),byId=new Map(snapshot.events.map(item=>[item.event.id,item.event]));
    const escalated=snapshot.events.filter(item=>item.event.kind==='escalation').map(item=>byId.get(item.event.relatedEvent));
    assert.ok(escalated.some(event=>event.kind==='needs-owner'),'the unanswered question is escalated');
    assert.deepEqual(escalated.filter(event=>/used owner authority/.test(event.detail??'')),[],'routine owner-authority notices are not escalated');
    const escalation=snapshot.events.find(item=>item.event.kind==='escalation'&&byId.get(item.event.relatedEvent).kind==='needs-owner').event;
    assert.equal(escalation.superagent,s.name);

    // Its own escalation: owner authority for all projects decides it as the owner would.
    await s.superagent(['superagent','claim',escalation.id]);
    await s.superagent(['superagent','complete',escalation.id,'--reason','The owner asked me to handle it in the chat.']);
    // The notices: the dashboard's Mark handled, from the CLI.
    const notices=snapshot.events.filter(item=>item.event.kind==='banner'&&/used owner authority/.test(item.event.detail??'')).map(item=>item.event.id);
    assert.equal(notices.length,2);
    for(const id of notices)await s.superagent(['notify','handled',id]);
    assert.deepEqual(s.queue.chatUnreachableLines(),[]);
    // The Needs you item: the draft's Discard, from the CLI.
    await s.superagent(['discard',draft.id]);
    const view=await observe(true);
    assert.ok(!view.needsYou.some(goal=>goal.id===draft.id));
    const log=s.queue.superagents.log(s.name);
    assert.equal(log.filter(row=>row.action==='mark warning handled'&&row.authority==='owner').length,3);

    // A claim the chat made minutes ago: its lease lapsed, and complete from another shell of the chat is accepted.
    const idle=s.queue.superagents.snapshot().events.find(item=>item.event.kind==='idle'&&item.status!=='handled').event.id;
    s.queue.tickSuperagent(Date.now()+11*60_000);
    assert.ok(!s.queue.superagents.snapshot().events.some(item=>item.event.relatedEvent===idle),'a routine idle notice is not escalated');
    await s.superagent(['superagent','claim',idle]);
    s.queue.tickSuperagent(Date.now()+3*60_000);
    await s.superagent(['superagent','complete',idle,'--reason','Nothing runs; told the owner.']);
    assert.ok(s.queue.superagents.log(s.name).some(row=>row.action==='renew claim'&&row.event===idle));
  });
});

// Public #77 (2026-12-17, release 2026.12.17.2): the owner asked the chat superagent to send a design request through intake on the
// grill-with-docs route. The Orchestrator returned round 1, seven numbered questions each with a recommendation and its reasoning, and the
// superagent condensed them into one multiple-choice prompt ("accept all recommendations" or two variants) the owner could not follow.
// The round is the owner's: the event says so, the brief carries every question, and an answer needs the owner's decision for each,
// with or without owner authority.
test('prod scenario: a grill-with-docs round reaches the superagent marked for the owner, and only the owner\'s decision per question answers it',{timeout:300_000},async t=>{
  const {chatMessage}=await import('../../src/superagent/superagent-chat.ts');
  const s=await scenario(t);
  const round='Route: grill-with-docs.\n\nRound 1.\n\n'+Array.from({length:7},(_,index)=>
    `${index+1}. **Decision ${index+1}**: which way should the export handle case ${index+1}?\n   Recommended: the first option, because the glossary already names it.`).join('\n\n');
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    const request=join(s.state,'design.txt');
    writeFileSync(request,'Design the CSV export through the grill-with-docs route.');
    s.replies.push({message:round,notes:'Round 1 asked.',ready:false,ownerPending:true});
    await s.superagent(['intake',s.config,request,'--json']);
    const draft=s.store.intakes().find(item=>item.messages[0]?.content.includes('grill-with-docs'));
    const id=await s.waitFor('the round 1 event',async()=>{await s.poll();return s.planningEvent(draft.id);});
    const event=s.queue.superagents.snapshot().events.find(item=>item.event.id===id).event;
    assert.deepEqual([event.reason,event.route,event.audience],['An Orchestrator planning reply is needed.','grill-with-docs','owner']);
    const message=chatMessage({name:s.name,tool:'claude',session:'chat',lease:'lease',generation:'generation',attempt:1,seq:1,event});
    assert.match(message,/^Audience: owner\b[^\n]*every question[^\n]*in full/m);
    await s.superagent(['superagent','claim',id]);
    const text=(await s.superagent(['superagent','brief',id])).stdout;
    assert.match(text,/^Owner round: grill-with-docs, questions 1-7\./m);
    const json=JSON.parse((await s.superagent(['superagent','brief',id,'--json'])).stdout);
    assert.deepEqual(json.ownerRound,{route:'grill-with-docs',audience:'owner',questions:[1,2,3,4,5,6,7]});
    assert.equal(json.goal.question.trim(),round,'the brief carries all seven questions with their recommendations');
    const answer=async value=>{
      const file=join(s.state,`answer-${Math.random().toString(36).slice(2)}.json`);
      writeFileSync(file,JSON.stringify(value));
      await s.run.async(['superagent','claim',id],s.name);
      return s.run.async(['superagent','answer',id,file,'--json'],s.name);
    };
    // The reported condensation is refused, and owner authority does not get past it.
    const condensed={decision:'Accept all recommendations.',reason:'The owner chose option A of three.'};
    for(const grant of [false,true]){
      if(grant)await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
      const refused=await answer(condensed);
      assert.equal(refused.status,1,refused.stdout);
      assert.match(refused.stderr,/owner's own decision for each question/);
    }
    assert.equal(s.prompts.length,1,'no planning turn ran for a refused answer');
    // The superagent put the round to the owner in full in the chat; their decisions go back in one answer.
    s.replies.push({message:'Plan settled; waiting for your go.',notes:'Decisions recorded.',brief,ready:true,start:false,ownerPending:true});
    const decisions=Array.from({length:7},(_,index)=>({question:index+1,decision:index===3?'No: keep the current behaviour.':'Yes, as you recommend.'}));
    const accepted=await answer({ownerDecisions:decisions,reason:'The owner answered each question in the chat.'});
    assert.equal(accepted.status,0,accepted.stderr);
    await s.waitFor('the next planning turn',()=>s.prompts.length===2||undefined);
    for(const line of ['Q1: Yes, as you recommend.','Q4: No: keep the current behaviour.','Q7: Yes, as you recommend.'])
      assert.ok(s.prompts[1].includes(line),line);
    assert.match(s.prompts[1],/The owner's own decisions for this round, relayed by superagent lookout/);
  });
});

// Moved from prod-scenarios-12.test.mjs, which took more than 10 minutes on Windows CI: a worker that dies at once does not hold its ticket
// for ever (#1164).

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
    for(const [kind,label,next] of [['developer','Run the Developer again','check'],['check','Re-check','verifier'],['verifier','Start the review']]){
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
