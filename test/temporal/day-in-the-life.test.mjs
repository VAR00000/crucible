import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import * as activities from '../../src/temporal/activities.mjs';
import {recoverPlanningTurns,watchPlanningTurns} from '../../src/temporal/planning-recovery.ts';
import {watchObservation} from '../../src/watch-events.ts';
import {suppliedAssignment} from '../../src/invariant-verdict.ts';
import {readInvocationInput} from '../../src/invocation-input.ts';
import {caseOutcome} from '../case-fixture.ts';
import {dashboardSuperagentStartGrant} from '../../src/dashboard-superagent.ts';
import {performAction} from '../../src/dashboard-actions.ts';
import {brief,goAsk,routeQuestion,scenario} from './prod-harness.mjs';
import {ExitLedger,stuckStates} from './stuck-state-oracle.mjs';

/*
 * A day in the life (#907): one install, one state directory, several days of the owner and a connected superagent, with
 * the stuck-state oracle after every step.
 *
 * The production scenarios each replay one reported bug from fresh state, so they only look backwards. Most public bugs came
 * from state that a previous day, a restart or an update left behind (#50-#58, #64), and from holds no actor could leave.
 * This test keeps one install across simulated days: goals deliver while others wait on them, the machine is off overnight,
 * the worker is replaced as an update replaces it, checks change under a start grant, and a final review is held and
 * re-checked. The worker runs the production startup recovery and observation loop; the dashboard tick does what the
 * dashboard process does each poll. Only model replies are scripted.
 *
 * Simulated time reaches the watcher queue's clock only (see `pass` below).
 */

const hour=3_600_000;
const twoTickets=[
  {key:'first',outcome:caseOutcome('Add the first part','The first part exists'),acceptance:['The first part exists'],covers:[0],dependencies:[]},
  {key:'second',outcome:caseOutcome('Add the second part','The second part exists'),acceptance:['The second part exists'],covers:[0],
    dependencies:[{on:'first',reason:'Extends the file that the first part adds, so the second part file needs it first.'}]}];
const goalOfDirectory=directory=>/[\\/]native[\\/]([^\\/]+)[\\/]/.exec(directory)?.[1];

async function day(t){
  const s=await scenario(t);
  const repo=dirname(s.config);
  const git=(...args)=>execFileSync('git',['-c','user.name=Owner','-c','user.email=owner@example.invalid',...args],{cwd:repo,encoding:'utf8'}).trim();
  const worktreeGit=(cwd,...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();

  // Delivery roles. A goal in `finish` completes its roles; any other goal's Developer and Verifier keep working, as a long run does.
  const finish=new Set(),heldReviews=new Set(),omitReviews=new Set(),edits=new Map(),log=[];
  // A power-off kills the running role: its next runs end `interrupted` with no result file and no failure, as the restarted
  // worker reports them. A count of 1 is retried by itself; three Developer runs, or four Verifier runs (Copilot resumes in place once per run and the ticket reruns once), hold for the owner.
  const vanishDeveloper=new Map(),vanishVerifier=new Map();
  const vanishes=(table,goal)=>{const left=table.get(goal)??0;if(left)table.set(goal,left-1);return left>0;};
  const respond=async invocation=>{
    const goal=goalOfDirectory(invocation.directory),role=invocation.agent?.role??'check';
    log.push(`${goal?.slice(0,8)} ${role}${invocation.finalReviewAttempt?' (final review)':''}`);
    // A role of a goal that is not finishing works until the goal may finish, or until its worker stops.
    if(role==='developer'||role==='verifier'){
      const context=Context.current();
      // The real wrapper records the launch before the role does anything, so a power-off leaves started.json.
      mkdirSync(invocation.directory,{recursive:true});writeFileSync(join(invocation.directory,'started.json'),JSON.stringify({id:invocation.id,startedAt:new Date().toISOString()}));
      if(role==='developer'&&vanishes(vanishDeveloper,goal))return {state:'interrupted',directory:invocation.directory};
      while(!finish.has(goal)){
        if(role==='developer'&&vanishes(vanishDeveloper,goal))return {state:'interrupted',directory:invocation.directory};
        if(context.cancellationSignal.aborted)throw context.cancellationSignal.reason??Error('Cancelled');
        context.heartbeat({invocation:invocation.id,directory:invocation.directory});
        await delay(500,undefined,{signal:context.cancellationSignal}).catch(()=>{});
      }
    }
    const write=(name,value)=>writeFileSync(join(invocation.directory,name),typeof value==='string'?value:JSON.stringify(value));
    write('invocation.json',invocation);
    if(role==='developer'){
      writeFileSync(join(invocation.cwd,'part-'+randomUUID().slice(0,8)+'.txt'),'part');
      edits.get(goal)?.(invocation.cwd);
      worktreeGit(invocation.cwd,'add','-A');
      worktreeGit(invocation.cwd,'commit','-m','Add the part');
      write('stdout.log',{message:'Done.'});
    }else if(role==='verifier'){
      if(!invocation.finalReviewAttempt&&vanishes(vanishVerifier,goal)){log.push(`${goal?.slice(0,8)} verifier vanished`);return {state:'interrupted',directory:invocation.directory};}
      const candidate=worktreeGit(invocation.cwd,'rev-parse','HEAD');
      if(invocation.finalReviewAttempt==='single'){
        if(heldReviews.has(goal))return {state:'completed',directory:invocation.directory,exitCode:1,failure:'The reviewer is unavailable'};
        // A reviewer that passes the goal but leaves out its evidence arrays (#61): the hold offers Integrate on the reviewer pass.
        write('stdout.log',{candidate,pass:true,findings:[],conformance:[],...omitReviews.has(goal)?{}:{evidence:['Observed the integrated change'],
          goalEvidence:['Every outcome is on the integrated candidate']}});
      }else{
        const task=suppliedAssignment(readInvocationInput(invocation));
        write('stdout.log',{candidate,pass:true,findings:[],evidence:['Observed the change'],
          criteria:(task?.acceptance??[]).map(()=>({met:true,note:'Verified'}))});
      }
    }else return activities.executeInvocation(invocation);
    write('result.json',{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0});
    return {state:'completed',directory:invocation.directory,exitCode:0};
  };
  // Every delivery role takes this path, however many runs a walk makes (checks, reruns after power-offs and pauses); a role
  // whose goal is not finishing waits until its worker stops. A fixed supply ran out on a long walk, and the harness then
  // parks the next role for good: a Verifier that never returns looked like a goal stuck at "Verifier reviewing".
  const always=invocation=>{s.deliver.unshift(always);return respond(invocation);};
  s.deliver.push(always);

  // Simulated time: hours that pass (an evening, a night with the machine off) reach the watcher queue's clock, which runs pick-up
  // and handling deadlines, downtime and the boot grace, at the next dashboard tick. The tick after that is on the wall clock
  // again: every other clock (Temporal, the worker's own events, process and file times) stays real, and an offset that stayed
  // would make every event the worker raises look hours overdue.
  let jump=0,elapsed=0;
  const now=()=>Date.now()+jump;
  const at=label=>`${label} (day ${Math.floor(elapsed/(24*hour))+1})`;
  const pass=hours=>{jump+=hours*hour;elapsed+=hours*hour;};

  /** One dashboard poll, as the dashboard process runs it (src/dashboard.ts advanceWatch), at the simulated time. */
  const delivered=new Set();
  let lastView;
  const tick=async()=>{
    const view=await s.data.refresh();
    for(const goal of view.history)if(goal.state==='delivered')delivered.add(goal.id);
    const chatLines=s.queue.chatUnreachableLines();
    const observed=chatLines.length?{...view,banners:[...view.banners,...chatLines]}:view;
    s.queue.reportDetector(now());
    s.queue.observe(watchObservation({...observed,at:new Date(now()).toISOString()},undefined,s.data.stallObservations));
    s.queue.tickSuperagent(now());
    jump=0;
    lastView=view;
    return view;
  };

  const findings=[],ledger=new ExitLedger();
  /** Runs the oracle on a settled state and keeps what it finds; the test fails at the end with every finding. */
  // A state the worker or the dashboard leaves within seconds (a start being read back, an answer being acknowledged, a
  // re-check being applied, a waiting start retried after its dependency delivered) is not stuck: a problem counts only when it
  // is still there after `graceMs` of dashboard polls.
  const graceMs=30_000;
  const checkpoint=async(label,settling=[])=>{
    let view,problems;
    for(const deadline=Date.now()+graceMs;;await delay(1000)){
      view=await tick();
      const events=s.queue.superagents.snapshot(now()).events;
      problems=[...stuckStates({view,store:s.store,events,settling:new Set(settling)}),...ledger.loops(view)];
      if(!problems.length||Date.now()>deadline)break;
    }
    ledger.settle(view);
    for(const problem of problems)findings.push(`${at(label)}: ${problem}`);
    return view;
  };
  /** What every unfinished goal is doing, by `crucible status`, for a timeout's message. */
  const statuses=async()=>(await Promise.all(s.store.intakes().filter(intake=>intake.temporalAdmission?.runId).map(async intake=>{
    const status=await s.run.async(['status','--intake',intake.id]);
    return `${intake.id}: ${status.stdout.trim().slice(0,1500)||status.stderr.trim()}`;
  }))).join('\n');
  const waitFor=(label,check,timeoutMs=120_000)=>s.waitFor(at(label),async()=>{await tick();return check();},timeoutMs)
    .catch(async error=>assert.fail(`${error.message}\nroles: ${log.slice(-12).join(', ')}\nfindings so far:\n${findings.join('\n')}\n`+
      `dashboard:\n${lastView?[...lastView.needsYou,...lastView.running,...lastView.drafts,...lastView.history].map(goal=>`${goal.id} ${goal.state}: ${goal.step} ${JSON.stringify(goal.needs??goal.need)}`).join('\n'):'none'}\n`+
      `status:\n${await statuses().catch(problem=>String(problem))}`));
  const goal=async id=>s.goalOf(await tick(),id);
  const deliveredGoal=id=>waitFor(`goal ${id} to deliver`,async()=>(await goal(id))?.state==='delivered'||undefined,300_000);

  /** Runs `work` with a worker that does what the production worker host does: startup recovery, then the observation loop. */
  const boot=async(worker,work)=>worker.runUntil(async()=>{
    const stop=new AbortController();
    await recoverPlanningTurns(s.store,s.client,s.binding,stop.signal);
    const observing=watchPlanningTurns(s.store,s.state,s.client,s.binding,stop.signal);
    try{return await work();}
    finally{stop.abort();await observing.catch(()=>{});}
  });
  /** The machine is off: no detector heartbeat, no worker, no dashboard, for `hours`. */
  const powerOff=hours=>pass(hours);
  const terminateAll=async()=>{
    for(const intake of s.store.intakes()){
      const admission=intake.temporalAdmission;
      if(admission?.runId)await s.client.getHandle(admission.workflowId,admission.runId).terminate('Scenario finished').catch(()=>{});
    }
    // The dashboard records the ended runs, as it does in production. A poll error must not hide the scenario's own failure.
    await s.poll().catch(error=>console.error('Final dashboard poll failed:',error));
  };
  const current=id=>s.store.intakes().filter(item=>item.id===id||item.continuationOf===id).at(-1);
  const answer=async(event,decision)=>{
    const file=join(s.state,randomUUID()+'.json');
    writeFileSync(file,JSON.stringify({decision,reason:'The person asked for it in the chat.'}));
    return s.run.async(['superagent','answer',event,file,'--json'],s.name);
  };
  /** The superagent opens a request, answers the route question with proceed, and the goal starts. Returns the goal id. */
  const request=async(label,{plan}={})=>{
    const before=new Set(s.store.intakes().map(item=>item.id));
    s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
    await s.superagent(['intake',s.config,s.request,'--json']);
    const opened=s.store.intakes().find(item=>!before.has(item.id));
    const route=await waitFor(label+'\'s route question',()=>s.planningEvent(opened.id));
    await s.superagent(['superagent','claim',route]);
    s.replies.push({message:goAsk,notes:'Use JSON.',brief:plan?{outcome:'Add both parts',acceptance:['Both parts exist'],dependencies:[]}:brief,
      ...(plan?{plan}:{}),ready:true,start:false,ownerPending:true});
    const proceeded=await answer(route,'proceed');
    assert.equal(proceeded.status,0,proceeded.stderr);
    return (await waitFor(label+' to start',()=>current(opened.id).temporalAdmission?.runId?current(opened.id):undefined)).id;
  };
  /** The owner's crucible pause and resume, on this test's worker in place of the installed processes. */
  const pauseHost=()=>{
    let host;
    const make=async()=>{
      if(host)return host;
      const {queueControls,runningGoalControls,setGoalPaused,onceOnlySteps}=await import('../../src/factory-pause-host.ts');
      return host={state:s.state,actor:'owner',now:()=>new Date(now()),sleep:ms=>delay(ms),print:()=>{},
        goals:()=>runningGoalControls([s.state]),pauseGoal:(goal,id)=>setGoalPaused(goal,true,id),resumeGoal:(goal,id)=>setGoalPaused(goal,false,id),
        onceOnly:()=>onceOnlySteps([s.state]),...queueControls(s.state,'owner'),
        stopProcesses:async()=>['worker'],startProcesses:async()=>['worker'],setAutostart:async()=>[]};
    };
    return {
      pause:async()=>(await import('../../src/factory-pause.ts')).pauseFactory(await make(),{timeoutMs:60_000,pollMs:500}),
      resume:async()=>(await import('../../src/factory-pause.ts')).resumeFactory(await make()),
    };
  };
  /**
   * A seeded random walk over the owner's and the superagent's actions (#907): open requests (some waiting on another goal,
   * some split in two tickets), let goals finish (some with an unavailable final reviewer), take the way out a hold offers,
   * restart the worker as an update does, switch the machine off overnight, pause and resume the Factory. The oracle runs
   * after every step, a way out that is refused is a finding, and at the end every goal must deliver once its work can finish.
   */
  const walk=async(seed,steps)=>{
    let state=seed>>>0;
    const random=()=>{state=(state+0x6D2B79F5)>>>0;let x=state;x=Math.imul(x^x>>>15,x|1);x^=x+Math.imul(x^x>>>7,x|61);return ((x^x>>>14)>>>0)/4294967296;};
    const pick=items=>items[Math.floor(random()*items.length)];
    // Goals by the request that opened them; a request that waited starts under its own or a continuation's id.
    const goals=new Map(),trail=[];
    const admitted=root=>{const intake=current(root);return intake.temporalAdmission?.runId?intake.id:undefined;};
    const live=()=>[...goals.keys()].filter(root=>!delivered.has(current(root).id));
    // Ways out the walk can take with scripted models. A reply, an answer or a retry starts a planning turn that has no scripted
    // reply in the walk, and compose, review and open hand the owner a text box or a file: the walk notes them and moves on.
    const scripted=new Set(['recheck','continue-dependants','dispatch-as-is','start','pause','resume','approve']);
    // A need is one hold: the same words raised again (a new hold id) after its answer need an answer of their own.
    const needKey=(goal,need)=>goal.id+'\0'+need.summary+'\0'+(need.suggestions?.find(item=>item.hold)?.hold??'');
    const exitAction=async(acted)=>{
      const view=await tick();
      const open=[...view.needsYou,...view.running,...view.drafts].flatMap(goal=>(goal.needs??(goal.need?[goal.need]:[]))
        .filter(need=>!need.answered&&!need.deferred&&need.kind!=='external-wait'&&!acted?.has(needKey(goal,need)))
        .map(need=>({goal,need})));
      if(!open.length)return 'no open hold';
      const {goal,need}=pick(open);
      // A final review whose reviewer omitted its evidence arrays offers Integrate on the reviewer pass (a dashboard amend with answer A1).
      const accept=omitReviews.has(goal.id)?need.suggestions.find(item=>item.action==='amend'&&item.answer):undefined;
      // A Developer or Verifier that a power-off killed again and again holds with an answer that runs it again.
      const again=!accept&&need.suggestions.find(item=>item.action==='amend'&&item.answer&&/^Run the (?:Developer|review) again$/.test(item.label));
      const way=accept??again??need.suggestions.find(item=>item.primary&&!item.rare)??need.suggestions.find(item=>!item.rare);
      if(!way)return `no way out on ${goal.id}`;
      if(!accept&&!again&&!scripted.has(way.action))return `${way.label} on ${goal.id} left (not scripted)`;
      acted?.add(needKey(goal,need));
      heldReviews.delete(goal.id);
      const event=s.queue.superagents.snapshot(now()).events.find(item=>item.event.kind==='needs-owner'&&item.event.goal===goal.id&&item.status!=='handled');
      ledger.took(goal.id,need,way.label);
      // The superagent takes a Re-check it can still claim; one escalated to the owner after a missed pick-up is the owner's.
      // The coin is drawn every time, so a seed replays the same walk.
      const bySuperagent=random()<0.5;
      if(again){
        // Either may answer it: the superagent with `superagent answer` {answer}, or the owner on the dashboard.
        if(event&&bySuperagent&&(await s.run.async(['superagent','claim',event.event.id],s.name)).status===0){
          const file=join(s.state,randomUUID()+'.json');
          writeFileSync(file,JSON.stringify({answer:again.answer,reason:'The role was interrupted by a restart; the host is stable again.'}));
          const answered=await s.run.async(['superagent','answer',event.event.id,file,'--json'],s.name);
          if(answered.status!==0)findings.push(`${at('walk '+seed)}: the superagent's offered ${way.label} on ${goal.id} was refused: ${answered.stderr.trim()}`);
          return `superagent ${way.label} on ${goal.id}`;
        }
        const result=await performAction(s.state,{kind:'amend',intake:goal.id,outcome:way.outcome,hold:way.hold,answer:way.answer,revision:goal.revision},
          {launch:args=>s.owner(args)});
        if(!result.ok)findings.push(`${at('walk '+seed)}: the owner's offered ${way.label} on ${goal.id} was refused: ${result.message}`);
        return `owner ${way.label} on ${goal.id}`;
      }
      if(accept){
        omitReviews.delete(goal.id);
        // The answer is the owner's alone: a superagent without owner authority is refused it and escalates; with the authority
        // the owner delegated (granted for this answer and revoked after) it takes the answer, as the owner's dashboard does.
        if(event&&bySuperagent&&(await s.run.async(['superagent','claim',event.event.id],s.name)).status===0){
          const file=join(s.state,randomUUID()+'.json');
          writeFileSync(file,JSON.stringify({answer:accept.answer,reason:'The reviewer passed; the source review recorded its evidence.'}));
          const refused=await s.run.async(['superagent','answer',event.event.id,file,'--json'],s.name);
          if(refused.status===0)findings.push(`${at('walk '+seed)}: a superagent without owner authority integrated on the reviewer pass of ${goal.id}`);
          await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
          const answered=await s.run.async(['superagent','answer',event.event.id,file,'--json'],s.name);
          await s.owner(['superagent','permissions',s.name,'--revoke','owner','--project','sample']);
          if(answered.status!==0)findings.push(`${at('walk '+seed)}: the superagent's delegated ${way.label} on ${goal.id} was refused: ${answered.stderr.trim()}`);
          return `superagent with owner authority: ${way.label} on ${goal.id}`;
        }
        const result=await performAction(s.state,{kind:'amend',intake:goal.id,outcome:way.outcome,hold:way.hold,answer:way.answer,revision:goal.revision},
          {launch:args=>s.owner(args)});
        if(!result.ok)findings.push(`${at('walk '+seed)}: the owner's offered ${way.label} on ${goal.id} was refused: ${result.message}`);
        return `owner ${way.label} on ${goal.id}`;
      }
      if(way.action==='recheck'&&event&&bySuperagent&&(await s.run.async(['superagent','claim',event.event.id],s.name)).status===0){
        const done=await s.run.async(['superagent','recheck',event.event.id,'--reason','The reviewer is back.'],s.name);
        if(done.status!==0)findings.push(`${at('walk '+seed)}: the superagent's offered ${way.label} on ${goal.id} was refused: ${done.stderr.trim()}`);
        return `superagent ${way.label} on ${goal.id}`;
      }
      const result=await performAction(s.state,{kind:way.action==='answer'?'reply':way.action,intake:goal.id,outcome:way.outcome??need.outcome,
        hold:way.hold,answer:way.answer,revision:goal.revision},
        {launch:args=>s.owner(args)});
      if(!result.ok)findings.push(`${at('walk '+seed)}: the owner's offered ${way.label} on ${goal.id} was refused: ${result.message}`);
      return `owner ${way.label} on ${goal.id}`;
    };
    const actions={
      open:async()=>{
        const depends=live().length&&random()<0.3?pick(live()):undefined,split=random()<0.4;
        if(depends){
          const before=new Set(s.store.intakes().map(item=>item.id));
          s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
          await s.superagent(['intake',s.config,s.request,'--json']);
          const opened=s.store.intakes().find(item=>!before.has(item.id));
          const route=await waitFor('the route question',()=>s.planningEvent(opened.id));
          await s.superagent(['superagent','claim',route]);
          s.replies.push({message:'Settled.',notes:'Use JSON.',brief:{...brief,dependencies:[depends]},ready:true,start:true,ownerPending:false});
          await answer(route,'proceed');
          await waitFor('the request to wait or start',()=>current(opened.id).startWait||current(opened.id).temporalAdmission?.runId);
          goals.set(opened.id,{waitsOn:depends});
          return `superagent opens ${opened.id} after ${depends}`;
        }
        const id=await request('a request',split?{plan:twoTickets}:{});
        goals.set(id,{split});
        return `superagent opens ${id}${split?' (two tickets)':''}`;
      },
      finish:async()=>{
        const waiting=live().filter(root=>admitted(root)&&!finish.has(admitted(root)));
        if(!waiting.length)return 'nothing to finish';
        const root=pick(waiting),id=admitted(root);
        if(goals.get(root).split){const coin=random();if(coin<0.3)heldReviews.add(id);else if(coin<0.55)omitReviews.add(id);}
        finish.add(id);
        return `${id} finishes${heldReviews.has(id)?' (reviewer unavailable)':omitReviews.has(id)?' (reviewer omits its evidence)':''}`;
      },
      exit:exitAction,
      // The machine loses power with a goal's roles running: its Developer vanishes (once, or three times in a row, which holds), or
      // its Verifier vanishes four times (which holds). Each hold's answer runs the role again, and the goal delivers.
      poweroff:async()=>{
        const running=live().filter(root=>admitted(root)&&!finish.has(admitted(root))&&!vanishDeveloper.get(admitted(root))&&!vanishVerifier.get(admitted(root)));
        if(!running.length)return 'nothing running to lose';
        const id=admitted(pick(running)),coin=random();
        if(coin<0.4)vanishDeveloper.set(id,1);
        else if(coin<0.7)vanishDeveloper.set(id,3);
        else vanishVerifier.set(id,4);
        return `power-off kills the ${coin<0.7?'Developer':'Verifier'} of ${id}${coin<0.4?'':' again and again'}`;
      },
      // `crucible send` by goal: the text repeats an earlier one ("continue"), and a goal with no live Orchestrator session says so.
      send:async()=>{
        const ids=live().map(admitted).filter(Boolean);
        if(!ids.length)return 'nothing to send to';
        const id=pick(ids),file=join(s.state,randomUUID()+'.txt');
        writeFileSync(file,'Continue');
        const sent=await s.run.async(['send',id,file]);
        let status;try{status=JSON.parse(sent.stdout).status;}catch{}
        if(sent.status===1||!status)findings.push(`${at('walk '+seed)}: crucible send on ${id} neither sent nor said why: exit ${sent.status}: ${(sent.stdout+sent.stderr).trim().slice(0,300)}`);
        return `owner sends to ${id}: ${status}`;
      },
      // A superagent that gives the same answer to the same question until the limit stops and escalates; the owner then answers.
      stubborn:async()=>{
        const before=new Set(s.store.intakes().map(item=>item.id));
        s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
        await s.superagent(['intake',s.config,s.request,'--json']);
        const opened=s.store.intakes().find(item=>!before.has(item.id));
        goals.set(opened.id,{});
        const event=()=>s.planningEvent(current(opened.id).id)??s.planningEvent(opened.id);
        let asked=await waitFor('the route question',event),previous=asked;
        for(let round=0;round<3;round++){
          await s.superagent(['superagent','claim',asked]);
          s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
          const proceeded=await answer(asked,'proceed');
          if(proceeded.status!==0)findings.push(`${at('walk '+seed)}: round ${round+1} of the same answer on ${opened.id} was refused: ${proceeded.stderr.trim()}`);
          await settle();
          previous=asked;
          asked=await waitFor('the question again',()=>{const next=event();return next&&next!==previous?next:undefined;});
        }
        await s.superagent(['superagent','claim',asked]);
        const again=await answer(asked,'proceed');
        if(again.status===0)findings.push(`${at('walk '+seed)}: a fourth identical answer on ${opened.id} was applied`);
        // A refused answer gives up the claim; the superagent claims again to escalate.
        await s.run.async(['superagent','claim',asked],s.name);
        const escalated=await s.run.async(['notify','escalate',asked],s.name);
        if(escalated.status!==0)findings.push(`${at('walk '+seed)}: the superagent could not escalate the repeated question of ${opened.id}: ${escalated.stderr.trim()}`);
        // The owner answers on the dashboard: the plan settles and starts.
        s.replies.push({message:'Settled.',notes:'Use JSON.',brief,ready:true,start:true,ownerPending:false});
        let launched='';
        const result=await performAction(s.state,{kind:'reply',intake:current(opened.id).id,text:'Use JSON, and start it.',revision:current(opened.id).revision},
          {launch:args=>s.owner(args).catch(error=>{launched=error.message;throw error;})});
        if(!result.ok)findings.push(`${at('walk '+seed)}: the owner's answer to the escalated question of ${opened.id} was refused: ${result.message} ${launched.slice(-600)}`);
        return `superagent escalates ${opened.id} after the same answer 3 times; owner ${result.ok?'answers':'is refused'}`;
      },
      // A start that waits on a goal either ends (the owner restarts it with run --intake, or the superagent with a start answer) or is
      // cancelled (only the owner restarts a cancelled start; the superagent's answer is refused).
      endstart:async()=>{
        const waiting=live().filter(root=>{const intake=current(root);return goals.get(root).waitsOn&&intake.startWait&&!intake.temporalAdmission?.runId;});
        if(!waiting.length)return 'no start waits';
        const root=pick(waiting),intake=current(root),cancel=random()<0.4,bySuperagent=random()<0.5;
        if(cancel){
          if([...goals.values()].some(item=>item.waitsOn===root))return `${root} is depended on`;
          const cancelled=await s.run.async(['cancel','--intake',intake.id]);
          if(cancelled.status!==0)return `cancel of ${intake.id} refused`;
          goals.delete(root);
          await tick();
          const event=s.planningEvent(intake.id);
          if(event&&(await s.run.async(['superagent','claim',event],s.name)).status===0){
            const refused=await answer(event,'start');
            if(refused.status===0)findings.push(`${at('walk '+seed)}: a superagent's start answer restarted the cancelled start of ${intake.id}`);
          }
          return `owner cancels the waiting start of ${intake.id}`;
        }
        try{s.store.updateIntake(intake.id,intake.revision,{deliveryStartFailure:'Delivery could not start: no record of an issued workflow start.'});}
        catch{return `${intake.id} changed`;}
        await tick();
        const event=bySuperagent?s.planningEvent(intake.id):undefined;
        if(event&&(await s.run.async(['superagent','claim',event],s.name)).status===0){
          const started=await answer(event,'start');
          if(started.status!==0)findings.push(`${at('walk '+seed)}: the superagent's start answer on the ended start of ${intake.id} was refused: ${started.stderr.trim()}`);
          return `superagent starts the ended start of ${intake.id} again`;
        }
        const rerun=await s.run.async(['run','--intake',intake.id]);
        if(rerun.status!==0||!/"worker": "ready"/.test(rerun.stdout))findings.push(`${at('walk '+seed)}: crucible run --intake on the ended start of ${intake.id} failed: ${(rerun.stdout+rerun.stderr).trim().slice(0,300)}`);
        return `owner starts the ended start of ${intake.id} with run --intake`;
      },
      later:async()=>{const hours=1+Math.floor(random()*3);pass(hours);return `${hours} h later`;},
    };
    let step=0;
    const run=async()=>{
      while(step<steps){
        step++;
        const name=pick(['open','open','finish','finish','exit','later','restart','night','pause','send','stubborn','endstart','poweroff']);
        if(name==='open'&&live().length>=3)continue;
        if(['restart','night','pause'].includes(name)){trail.push(name);return name;}
        trail.push(await actions[name]());
        await settle();
        await checkpoint(`walk ${seed} step ${step}: ${trail.at(-1)}`);
      }
    };
    const pausing=pauseHost();
    for(let next=await boot(s.worker,run);next;){
      if(next==='night')pass(8+Math.floor(random()*8));
      if(next==='pause'){
        const paused=await boot(await s.newWorker(),async()=>(await pausing.pause()).status);
        assert.equal(paused,'paused');
      }
      next=await boot(await s.newWorker(),async()=>{
        if(next==='pause')assert.equal((await pausing.resume()).status,'resumed');
        await checkpoint(`walk ${seed} step ${step}: after ${next}`);
        return run();
      });
    }
    // The end of the walk: every goal's work can now finish, and every goal must deliver without anyone else acting.
    await boot(await s.newWorker(),async()=>{
      for(const id of live())finish.add(id);
      heldReviews.clear();
      // Each need gets its way out once; a re-check in flight is not taken again.
      const acted=new Set();
      const deadline=Date.now()+300_000;
      for(;;){
        const view=await tick();
        const pending=live();
        for(const root of pending)if(admitted(root))finish.add(admitted(root));
        if(!pending.length)break;
        if(Date.now()>deadline)assert.fail(`walk ${seed}: these goals never delivered: ${pending.map(root=>current(root).id).join(', ')}\n`+
          `${[...view.needsYou,...view.running,...view.drafts,...view.history].filter(goal=>pending.some(root=>current(root).id===goal.id)).map(goal=>
            `  ${goal.id.slice(0,8)} ${goal.state}: ${goal.step}; needs: ${JSON.stringify((goal.needs??[goal.need]).filter(Boolean).map(need=>({kind:need.kind,summary:need.summary?.slice(0,160),answered:need.answered,
              deferred:need.deferred,ways:need.suggestions?.map(item=>item.label)})))}; tickets: ${JSON.stringify((goal.outcomes??[]).map(outcome=>[outcome.key,outcome.state,outcome.step]))}`).join('\n')}\n`+
          `steps: ${trail.join(' | ')}\nroles (${log.length} runs): ${log.filter(line=>pending.some(root=>line.startsWith(current(root).id.slice(0,8)))).slice(-30).join(' | ')}\nfindings:\n${findings.join('\n')}`);
        // A hold can show on a goal that still lists under Running; every open need gets its way out, whichever list shows it.
        await exitAction(acted);
        await delay(1000);
      }
      await checkpoint(`walk ${seed}: all delivered`);
    });
    return trail;
  };
  /** Waits until no planning turn runs and every scripted reply was read. */
  const settle=()=>s.waitFor('the Factory to settle',async()=>{await tick();return !s.store.intakes().some(item=>item.pending);},60_000);
  return {walk,request,pauseHost,s,git,finish,heldReviews,edits,tick,checkpoint,waitFor,goal,delivered:deliveredGoal,boot,powerOff,terminateAll,current,answer,findings,ledger,now,
    advance:pass};
}

test('day in the life: an owner and a superagent across three days of one install, with the stuck-state oracle after every step',{timeout:600_000},async t=>{
  // Delivery checks run under the Runner's contained check owner, which this Linux container's sandbox refuses ("outside its
  // recorded containment"); Windows CI runs the whole day.
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const d=await day(t),{s}=d;
  let goalA,goalB,goalC,goalD,goalE,goalF;
  try{
    // Day 1, morning. The owner grants the superagent start and re-check for the project, and its chat connects.
    await d.boot(s.worker,async()=>{
      await s.owner(['superagent','permissions',s.name,'--grant','start,recheck','--project','sample']);
      s.queue.superagents.heartbeat({name:s.name},d.now());
      s.queue.connectSuperagentChat({name:s.name},'chat',d.now());
      await d.checkpoint('installed and connected');

      // Goal A: the superagent opens the request, answers the route question, and the goal delivers.
      s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
      await s.superagent(['intake',s.config,s.request,'--json']);
      const requestA=s.store.intakes()[0];
      const route=await d.waitFor('the route question to reach the superagent',()=>s.planningEvent(requestA.id));
      await d.checkpoint('route question asked');
      await s.superagent(['superagent','claim',route]);
      s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
      const proceeded=await d.answer(route,'proceed');
      assert.equal(proceeded.status,0,proceeded.stderr);
      goalA=(await d.waitFor('goal A to start',()=>d.current(requestA.id).temporalAdmission?.runId?d.current(requestA.id):undefined)).id;
      d.finish.add(goalA);
      await d.delivered(goalA);
      await d.checkpoint('goal A delivered');

      // Goal B: the owner starts a longer goal; its Developer is still working at the end of the day.
      s.replies.push({message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
      await s.owner(['intake',s.config,s.request,'--json']);
      const requestB=s.store.intakes().find(item=>item.id!==requestA.id&&!item.continuationOf&&item.id!==goalA);
      await s.owner(['delegate',requestB.id,String(s.store.intake(requestB.id).revision)]);
      goalB=(await d.waitFor('goal B to start',()=>d.current(requestB.id).temporalAdmission?.runId?d.current(requestB.id):undefined)).id;
      await d.waitFor('goal B to show running',async()=>(await d.goal(goalB))?.state==='running'||undefined);
      await d.checkpoint('goal B running');

      // Goal C: the superagent asks for follow-up work that builds on goal B, so its settled plan waits for B to land.
      s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
      await s.superagent(['intake',s.config,s.request,'--json']);
      const requestC=s.store.intakes().find(item=>![requestA.id,requestB.id,goalA,goalB].includes(item.id)&&!item.continuationOf);
      const routeC=await d.waitFor('goal C\'s route question',()=>s.planningEvent(requestC.id));
      await s.superagent(['superagent','claim',routeC]);
      s.replies.push({message:'Settled.',notes:'Use JSON.',brief:{...brief,dependencies:[goalB]},ready:true,start:true,ownerPending:false});
      await d.answer(routeC,'proceed');
      goalC=await d.waitFor('goal C to wait on goal B',()=>d.current(requestC.id).startWait?.goal===goalB?d.current(requestC.id).id:undefined);
      await d.checkpoint('goal C waits on goal B');
      d.advance(9);
      await d.checkpoint('evening');
    });

    // Night: the machine is off for 14 hours.
    d.powerOff(14);

    // Day 2, morning. The machine boots, the worker recovers, the chat connects again.
    await d.boot(await s.newWorker(),async()=>{
      await d.checkpoint('boot');
      s.queue.superagents.heartbeat({name:s.name},d.now());
      s.queue.connectSuperagentChat({name:s.name},'chat',d.now());
      const escalations=s.queue.superagents.snapshot(d.now()).events.filter(item=>item.event.kind==='escalation');
      assert.deepEqual(escalations.map(item=>item.event.reason),[],'nothing escalates for the night the machine was off');
      await d.checkpoint('chat reconnected');

      // Goal B's Developer finishes; B delivers, and goal C starts by itself and delivers too.
      d.finish.add(goalB);
      await d.delivered(goalB);
      await d.checkpoint('goal B delivered',[goalC]);
      const startedC=await d.waitFor('goal C to start by itself',()=>{
        const intake=s.store.intakes().find(item=>item.id===goalC||item.continuationOf===goalC);
        return intake?.temporalAdmission?.runId?intake.id:undefined;
      });
      d.finish.add(startedC);
      await d.delivered(startedC);
      await d.checkpoint('goal C delivered');

      // Goal D, started by the superagent, changes the project's checks. Its delivery makes the start grant stale: the
      // superagent and the owner are told, the next start is refused with what changed, and the owner re-approves on the dashboard.
      goalD=await d.request('goal D');
      d.edits.set(goalD,cwd=>{
        const file=join(cwd,'crucible.json');
        writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,'utf8')),checks:[{name:'check',executable:process.execPath,args:['-e','0']}]}));
      });
      d.finish.add(goalD);
      await d.delivered(goalD);
      await d.checkpoint('goal D delivered with new checks');
      const stale=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent;
      assert.notEqual(stale.registration.status,'done','setup status no longer says the superagent may start work');
      s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
      const refused=await s.run.async(['intake',s.config,s.request,'--json'],s.name);
      assert.notEqual(refused.status,0,'a stale start grant opens no request');
      assert.match(refused.stderr,/check/,'the refusal names what changed');
      s.replies.length=0;
      await d.checkpoint('stale start grant');
      const granted=await dashboardSuperagentStartGrant(s.state,{kind:'superagent-start-grant',name:s.name,project:'sample'});
      assert.equal(granted.ok,true,granted.message);
      await d.checkpoint('owner re-approved on the dashboard');

      // Goal E: two tickets, so the goal ends with a final review. It is still running at noon, when an update replaces the worker.
      goalE=await d.request('goal E',{plan:twoTickets});
      await d.waitFor('goal E to show running',async()=>(await d.goal(goalE))?.state==='running'||undefined);
      await d.checkpoint('goal E running');
      d.advance(4);
    });

    // Day 2, noon: crucible update stops the worker, and the new release's worker takes the running goal over.
    await d.boot(await s.newWorker(),async()=>{
      await d.checkpoint('after the update');
      // The final reviewer is unavailable: the goal holds its last ticket for a re-check, which reaches the superagent.
      d.heldReviews.add(goalE);
      d.finish.add(goalE);
      const hold=await d.waitFor('goal E\'s final review hold',async()=>{
        const shown=await d.goal(goalE);
        const need=(shown?.needs??[]).find(item=>item.kind==='re-check'&&!item.answered);
        return need?{shown,need}:undefined;
      },300_000);
      await d.checkpoint('goal E held for a re-check');
      const event=await d.waitFor('the hold to reach the superagent',()=>s.queue.superagents.snapshot(d.now()).events.find(item=>
        item.event.kind==='needs-owner'&&item.event.goal===goalE&&item.status!=='handled')?.event.id);
      await s.superagent(['superagent','claim',event]);
      d.heldReviews.delete(goalE);
      d.ledger.took(goalE,hold.need,'the superagent\'s Re-check');
      await s.superagent(['superagent','recheck',event,'--reason','The reviewer is back.']);
      await d.delivered(goalE);
      await d.checkpoint('goal E delivered after its re-check');
      d.advance(6);
      await d.checkpoint('day 2 evening');
    });

    // Day 3: the owner pauses the whole Factory with a goal running, and resumes it later.
    d.powerOff(13);
    const pausing=d.pauseHost();
    await d.boot(await s.newWorker(),async()=>{
      await d.checkpoint('day 3 boot');
      goalF=await d.request('goal F');
      await d.waitFor('goal F to show running',async()=>(await d.goal(goalF))?.state==='running'||undefined);
      const paused=await pausing.pause();
      assert.equal(paused.status,'paused',paused.summary);
      await d.checkpoint('factory paused');
    });
    d.advance(2);
    await d.boot(await s.newWorker(),async()=>{
      const resumed=await pausing.resume();
      assert.equal(resumed.status,'resumed',resumed.summary);
      await d.checkpoint('factory resumed');
      d.finish.add(goalF);
      await d.delivered(goalF);
      await d.checkpoint('goal F delivered');
    });
  }finally{
    await d.terminateAll();
  }
  assert.deepEqual(d.findings,[],'the stuck-state oracle found these during the day');
});

// Fixed seeds keep CI deterministic; DAY_IN_THE_LIFE_SEEDS=<count> explores that many new seeds (printed on failure).
const explore=Number(process.env.DAY_IN_THE_LIFE_SEEDS)||0;
const seeds=explore?Array.from({length:explore},()=>Math.floor(Math.random()*2**32)):[20261215];
for(const seed of seeds)test(`day in the life: random walk, seed ${seed}`,{timeout:600_000},async t=>{
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const d=await day(t);
  // Dashboard actions reach the scenario's Temporal service and namespace.
  const binding={HERDR_TEMPORAL_ADDRESS:d.s.binding.address,HERDR_TEMPORAL_NAMESPACE:d.s.binding.namespace};
  const previous=Object.fromEntries(Object.keys(binding).map(name=>[name,process.env[name]]));
  Object.assign(process.env,binding);
  t.after(()=>{for(const [name,value] of Object.entries(previous))if(value===undefined)delete process.env[name];else process.env[name]=value;});
  let trail=[];
  try{
    await d.s.owner(['superagent','permissions',d.s.name,'--grant','start,recheck','--project','sample']);
    d.s.queue.superagents.heartbeat({name:d.s.name},d.now());
    d.s.queue.connectSuperagentChat({name:d.s.name},'chat',d.now());
    trail=await d.walk(seed,Number(process.env.DAY_IN_THE_LIFE_STEPS)||16);
    t.diagnostic(`seed ${seed}: ${trail.join(' | ')}`);
  }finally{await d.terminateAll();}
  assert.deepEqual(d.findings,[],`seed ${seed}, steps: ${trail.join(' | ')}`);
});
