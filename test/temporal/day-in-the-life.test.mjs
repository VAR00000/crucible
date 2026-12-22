import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Context} from '@temporalio/activity';
import * as activities from '../../src/temporal/activities.mjs';
import {recoverPlanningTurns,watchPlanningTurns} from '../../src/temporal/planning-recovery.ts';
import {watchObservation} from '../../src/superagent/watch-events.ts';
import {withSuperagentDashboard} from '../../src/dashboard/dashboard-superagent.ts';
import {withStallNotices} from '../../src/dashboard/dashboard-stall-view.ts';
import {suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {caseOutcome} from '../case-fixture.ts';
import {openCostHolds} from '../../src/dashboard/cost-hold-view.ts';
import {loadProject} from '../../src/project/project.ts';
import {startGrantFreshness} from '../../src/superagent/superagent-start.ts';
import {brief,goAsk,routeQuestion,scenario} from './prod-harness.mjs';
import {ExitLedger,PausingLedger,readGraphRecord,stuckStates} from './stuck-state-oracle.mjs';
import {OwnerAttention,glanceProblems} from './owner-attention-oracle.mjs';
import {afterDeveloperCommit,graphModes,startGraph} from './graph-refresh-sim.mjs';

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
  const finish=new Set(),heldReviews=new Set(),omitReviews=new Set(),edits=new Map(),log=[],graphRuns=[];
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
      // The real wrapper records the launch (its manifest, then started.json) before the role does anything, so a power-off leaves both and
      // the stop that a pause, an Override or a revoke sends can acknowledge the cancellation (a manifest-less launch is refused as unreconciled).
      mkdirSync(invocation.directory,{recursive:true});writeFileSync(join(invocation.directory,'invocation.json'),JSON.stringify(invocation));
      writeFileSync(join(invocation.directory,'started.json'),JSON.stringify({id:invocation.id,startedAt:new Date().toISOString()}));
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
      // #71: the worker started with a ready graph; its commit is followed by a graph refresh (one that succeeds, one that runs out of time,
      // one whose runner a restart killed, in turn), and the worker ends. The oracle reads the receipts at every checkpoint.
      startGraph(invocation.directory,invocation.cwd,worktreeGit(invocation.cwd,'rev-parse','HEAD'));
      worktreeGit(invocation.cwd,'add','-A');
      worktreeGit(invocation.cwd,'commit','-m','Add the part');
      const mode=graphModes[graphRuns.length%graphModes.length];
      const steps=await afterDeveloperCommit(invocation.directory,invocation.id,invocation.cwd,mode);
      // The worker's graph answers for the commit it ended at. Crucible may later move the same worktree (integrating a moved target, #943),
      // and that later commit is not this worker's to index.
      graphRuns.push({label:`${goal?.slice(0,8)} developer ${mode}`,directory:invocation.directory,cwd:invocation.cwd,mode,steps,
        head:worktreeGit(invocation.cwd,'rev-parse','HEAD')});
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
  let lastView,step='start';
  // The owner's phone, subscribed on the dashboard: every push it gets is checked against what the dashboard shows.
  const attention=new OwnerAttention({now});
  t.after(()=>attention.close());
  const tick=async()=>{
    const view=await s.data.refresh();
    for(const goal of view.history)if(goal.state==='delivered')delivered.add(goal.id);
    const chatLines=s.queue.chatUnreachableLines();
    const observed=chatLines.length?{...view,banners:[...view.banners,...chatLines]}:view;
    s.queue.reportDetector(now());
    s.queue.observe(watchObservation({...observed,at:new Date(now()).toISOString()},undefined,s.data.stallObservations));
    s.queue.tickSuperagent(now());
    await attention.observe(s.queue,view,at(step));
    jump=0;
    lastView=view;
    return view;
  };

  const findings=[],ledger=new ExitLedger(),pausingGoals=new PausingLedger();
  /** What `crucible doctor` reports of deliveries (offline: the recorded receipts and the target), for the oracle's delivery-warning rules (#65, #66). */
  const auditFor=async()=>{
    const {auditConsistency}=await import('../../src/install/consistency-audit.ts');
    const {resolveLanding}=await import('../../src/work/land-cli.ts');
    const {findings:all}=await auditConsistency(s.store,{offline:true});
    return {findings:all.filter(finding=>finding.kind==='delivery-missing'),
      accepts:(goal,outcome)=>{try{resolveLanding(s.state,s.store,goal,outcome);}catch(error){return error.message;}},
      recorded:(goal,outcome)=>s.store.tickets(goal).some(ticket=>ticket.outcome===outcome&&ticket.settlement?.outcome==='Delivered'&&!ticket.settlement.pending)};
  };
  /** Runs the oracle on a settled state and keeps what it finds; the test fails at the end with every finding. */
  // A state the worker or the dashboard leaves within seconds (a start being read back, an answer being acknowledged, a
  // re-check being applied, a waiting start retried after its dependency delivered) is not stuck: a problem counts only when it
  // is still there after `graceMs` of dashboard polls.
  const graceMs=30_000;
  // A delivered goal that changed the checks leaves the start grant stale (#52) until the owner, or the superagent holding owner authority (#67), re-approves.
  let checksChanged=false;
  const staleGrants=async()=>{
    if(!checksChanged)return [];
    const identity=s.queue.superagents.get(s.name),stale=[];
    for(const grant of identity.startGrants??[]){
      const freshness=await startGrantFreshness(s.state,s.name,grant);
      if(freshness&&'changes' in freshness)stale.push({name:s.name,project:grant.project,fix:freshness.fix,
        owner:!!(identity.ownerProjects?.includes(grant.project)||identity.ownerProjects?.includes('*'))});
    }
    return stale;
  };
  /**
   * What the health commands say now (#72, #74): the doctor's own "Superagent listeners" decision with the goals the dashboard shows
   * running, and, when `verify` is set, `crucible setup status --verify-checks` on the project. The oracle compares both with what
   * the owner can see work: a connected chat that is reachable, and a check a delivery passed.
   */
  const healthOf=async(view,verify)=>{
    const {superagentListenerRow}=await import('../../src/install/installer.ts');
    const {row}=await superagentListenerRow(s.state,async()=>view.running.length+view.needsYou.length>0);
    const chats=s.queue.superagents.snapshot(now()).registrations.filter(item=>item.reach.chatConnected).map(item=>item.name);
    const health={doctor:{row,chats}};
    // #923: whatever a delivery did to the project file, it still loads.
    try{loadProject(s.config,undefined,s.state);}catch(error){health.projectFile={error:error.message};}
    if(verify){
      const {checks}=JSON.parse((await s.owner(['setup','status','sample','--verify-checks','--json'])).stdout);
      health.verify={failing:(checks.results??[]).filter(item=>item.exitCode!==0||item.failure).map(item=>item.name),
        // A delivered goal passed every check configured when it ran; the walk never removes a check.
        passedInDelivery:delivered.size?(checks.configured??[]).map(item=>item.name):[]};
    }
    return health;
  };
  let captured=0;
  const checkpoint=async(label,settling=[],{verify=false}={})=>{
    let view,problems;
    step=label;
    for(const deadline=Date.now()+graceMs;;await delay(1000)){
      view=await tick();
      const events=s.queue.superagents.snapshot(now()).events;
      const graphs=graphRuns.flatMap(run=>{try{return [readGraphRecord(run.label,run.directory,run.cwd,{head:run.head})];}catch{return [];}});
      const health=await healthOf(view,verify);
      problems=[...stuckStates({view,store:s.store,events,settling:new Set(settling),audit:await auditFor(),staleGrants:await staleGrants(),graphs,health,costHolds:openCostHolds(s.state)}),...ledger.loops(view),
        // The owner reads every goal's status at a glance on the dashboard.
        ...glanceProblems(view).filter(problem=>!settling.some(id=>problem.includes(id)))];
      if(!problems.length||Date.now()>deadline)break;
    }
    ledger.settle(view);
    problems.push(...pausingGoals.checkpoint(view));
    for(const problem of problems)findings.push(`${at(label)}: ${problem}`);
    // The portal walk (scripts/portal-walk/walk.mjs) serves each checkpoint's owner view, with the superagent records, to a browsing agent.
    if(process.env.PORTAL_WALK_CAPTURE){
      const superagent=s.queue.superagents.snapshot(now(),[...view.needsYou,...view.running,...view.drafts,...view.history].map(goal=>goal.id));
      writeFileSync(join(process.env.PORTAL_WALK_CAPTURE,`${String(++captured).padStart(2,'0')}.json`),
        JSON.stringify({label:at(label),view:{...withStallNotices(withSuperagentDashboard(view,superagent),s.queue.openStalls()),superagent}}));
    }
    // Each phone push was worth reading: about a goal under Needs you, and not the same hold again.
    findings.push(...attention.take());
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
      const {queueControls,runningGoalControls,setGoalPaused,onceOnlySteps}=await import('../../src/install/factory-pause-host.ts');
      return host={state:s.state,actor:'owner',now:()=>new Date(now()),sleep:ms=>delay(ms),print:()=>{},
        goals:()=>runningGoalControls([s.state]),pauseGoal:(goal,id)=>setGoalPaused(goal,true,id),resumeGoal:(goal,id)=>setGoalPaused(goal,false,id),
        onceOnly:()=>onceOnlySteps([s.state]),...queueControls(s.state,'owner'),
        stopProcesses:async()=>['worker'],startProcesses:async()=>['worker'],setAutostart:async()=>[]};
    };
    return {
      pause:async()=>(await import('../../src/work/factory-pause.ts')).pauseFactory(await make(),{timeoutMs:60_000,pollMs:500}),
      resume:async()=>(await import('../../src/work/factory-pause.ts')).resumeFactory(await make()),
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
    let retiring=(seed^0x5eed1e55)>>>0;
    let removals=0;
    const retire=()=>{retiring=(retiring+0x6D2B79F5)>>>0;let x=retiring;x=Math.imul(x^x>>>15,x|1);x^=x+Math.imul(x^x>>>7,x|61);return ((x^x>>>14)>>>0)/4294967296;};
    // The owner's clicks from a terminal (#76) draw from a generator of their own too, so a seed's other draws stay as they were.
    let clicking=(seed^0xc11c4ed5)>>>0;
    const click=()=>{clicking=(clicking+0x6D2B79F5)>>>0;let x=clicking;x=Math.imul(x^x>>>15,x|1);x^=x+Math.imul(x^x>>>7,x|61);return ((x^x>>>14)>>>0)/4294967296;};
    /** Runs `args` as the owner, or as the superagent under owner authority the owner grants for it (`--project` when named) and revokes after (#76). */
    const asOwner=async(bySuperagent,args,project)=>{
      if(!bySuperagent)return s.run.async(args);
      const scope=project?['--project',project]:[];
      await s.owner(['superagent','permissions',s.name,'--grant','owner',...scope]);
      try{
        const results=[];
        for(const command of Array.isArray(args[0])?args:[args])results.push(await s.run.async(command,s.name));
        return results.find(result=>result.status!==0)??results.at(-1);
      }finally{await s.owner(['superagent','permissions',s.name,'--revoke','owner',...scope]);}
    };
    /**
     * The owner's way out of a hold. The dashboard is read-only (#976): the owner answers in the superagent chat, so the way is a CLI
     * command, run by the owner or, on the clicks' coin, by the superagent under owner authority (#76). An answer to the hold
     * goes through the hold's superagent event, which every owner hold raises.
     */
    const ownerWay=async(goal,need,way,event)=>{
      const bySuperagent=click()<0.5,outcome=way.outcome??need.outcome;
      const answer=async value=>{
        if(!event)return {status:1,stderr:'the hold raised no superagent event to answer it through'};
        const file=join(s.state,randomUUID()+'.json');
        writeFileSync(file,JSON.stringify({answer:value,reason:'The owner chose this way out.'}));
        const claim=['superagent','claim',event.event.id],respond=['superagent','answer',event.event.id,file,'--json'];
        // The owner answers without claiming; the superagent claims first.
        return bySuperagent?asOwner(true,[claim,respond],'sample'):s.run.async(respond);
      };
      // A way out is also an answer on the event (#973): a coin picks the answer verb or the way's own command.
      if(event&&['recheck','continue-dependants'].includes(way.action)&&click()<0.5){
        const respond=['superagent','answer',event.event.id,s.wayFile(way.action,'The owner chose this way out.'),'--json'];
        return bySuperagent?asOwner(true,[['superagent','claim',event.event.id],respond],'sample'):s.run.async(respond);
      }
      switch(way.action){
        case 'amend':return answer(way.answer);
        case 'approve':return answer('approve');
        case 'recheck':return asOwner(bySuperagent,['recheck','--intake',goal.id,...outcome?[outcome]:[]],'sample');
        case 'continue-dependants':return asOwner(bySuperagent,['continue-dependants',goal.id],'sample');
        case 'start':return asOwner(bySuperagent,['delegate',goal.id,String(goal.revision)],'sample');
        case 'dispatch-as-is':return asOwner(bySuperagent,['delegate',goal.id,String(goal.revision),'--dispatch-as-is'],'sample');
        case 'pause':case 'resume':{
          const status=await s.run.async(['status','--intake',goal.id,'--json']);
          const revision=status.status===0?JSON.parse(status.stdout).controlRevision:undefined;
          if(revision===undefined)return {status:1,stderr:'status --intake gave no control revision: '+status.stderr.trim()};
          return asOwner(bySuperagent,[way.action,'--intake',goal.id,String(revision),randomUUID(),...outcome?[outcome]:[]],'sample');
        }
      }
      return {status:1,stderr:`no command for ${way.action}`};
    };
    // Goals by the request that opened them; a request that waited starts under its own or a continuation's id.
    const goals=new Map(),trail=[],squashed=new Map(),changing=new Set(),revokes=new Set();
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
      // A final review whose reviewer omitted its evidence arrays offers Integrate on the reviewer pass (an owner answer A1).
      const accept=omitReviews.has(goal.id)?need.suggestions.find(item=>item.action==='amend'&&item.answer):undefined;
      // A Developer or Verifier that a power-off killed again and again holds with an answer that runs it again.
      const again=!accept&&need.suggestions.find(item=>item.action==='amend'&&item.answer&&(/^Run the (?:Developer|review) again$/.test(item.label)||
        // Only the hold a revoked decision raises (not the Orchestrator's or the target's holds that offer the same label).
        item.label==='Keep the acceptance'&&/How should ".*" be judged now\?/.test(need.summary)));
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
        // Either may answer it: the superagent with `superagent answer` {answer}, or the owner through the superagent route.
        if(event&&bySuperagent&&(await s.run.async(['superagent','claim',event.event.id],s.name)).status===0){
          const file=join(s.state,randomUUID()+'.json');
          writeFileSync(file,JSON.stringify({answer:again.answer,reason:'The offered way out is the one that fits the held ticket.'}));
          const answered=await s.run.async(['superagent','answer',event.event.id,file,'--json'],s.name);
          if(answered.status!==0)findings.push(`${at('walk '+seed)}: the superagent's offered ${way.label} on ${goal.id} was refused: ${answered.stderr.trim()}`);
          return `superagent ${way.label} on ${goal.id}`;
        }
        const result=await ownerWay(goal,need,way,event);
        if(result.status!==0)findings.push(`${at('walk '+seed)}: the owner's offered ${way.label} on ${goal.id} was refused: ${result.stderr.trim()}`);
        return `owner ${way.label} on ${goal.id}`;
      }
      if(accept){
        omitReviews.delete(goal.id);
        // The answer is the owner's alone: a superagent without owner authority is refused it and escalates; with the authority
        // the owner delegated (granted for this answer and revoked after) it takes the answer, as the owner's own answer does.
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
        const result=await ownerWay(goal,need,way,event);
        if(result.status!==0)findings.push(`${at('walk '+seed)}: the owner's offered ${way.label} on ${goal.id} was refused: ${result.stderr.trim()}`);
        return `owner ${way.label} on ${goal.id}`;
      }
      // Continue on Needs you has its CLI route (#76): the superagent runs it under owner authority for the project, on the clicks' own coin.
      if(way.action==='continue-dependants'&&click()<0.5){
        const continued=await asOwner(true,['continue-dependants',goal.id],'sample');
        if(continued.status!==0)findings.push(`${at('walk '+seed)}: the superagent's continue-dependants on ${goal.id} under owner authority was refused: ${continued.stderr.trim()}`);
        return `superagent with owner authority: ${way.label} on ${goal.id}`;
      }
      if(way.action==='recheck'&&event&&bySuperagent&&(await s.run.async(['superagent','claim',event.event.id],s.name)).status===0){
        const done=await s.run.async(['superagent','answer',event.event.id,s.wayFile('recheck','The reviewer is back.')],s.name);
        if(done.status!==0)findings.push(`${at('walk '+seed)}: the superagent's offered ${way.label} on ${goal.id} was refused: ${done.stderr.trim()}`);
        return `superagent ${way.label} on ${goal.id}`;
      }
      const result=await ownerWay(goal,need,way,event);
      if(result.status!==0)findings.push(`${at('walk '+seed)}: the owner's offered ${way.label} on ${goal.id} was refused: ${result.stderr.trim()}`);
      return `owner ${way.label} on ${goal.id}`;
    };
    // The superagent's next request is refused while its start grant is stale, so a stale grant is left first, by whichever way the coin picks.
    const freshGrant=async()=>{
      const grant=s.queue.superagents.get(s.name).startGrants?.find(item=>item.project==='sample');
      const freshness=grant&&await startGrantFreshness(s.state,s.name,grant);
      if(freshness&&'changes' in freshness)await reapprove(random()<0.5,`walk ${seed}`);
    };
    // The ticket of a running goal has a decision on record (the Orchestrator's ruling is written to the ticket's ledger by the
    // production activity that records it), and the owner overrides it with `revoke --intake`, from the superagent chat or, on
    // a coin, as the superagent under owner authority (#76, public follow-up #934). The ticket returns to the owner, whose
    // way out the end of the walk takes; the oracle reads the state after it.
    const revokeDecision=async bySuperagent=>{
      const open=live().filter(root=>admitted(root)&&!finish.has(admitted(root)));
      for(const root of open){
        const intake=current(root),workflow=intake.temporalAdmission.workflowId;
        for(const ticket of s.store.tickets(intake.id)){
          const key=ticket.outcome;
          if(revokes.has(intake.id+'\0'+key))continue;
          const child=await s.client.getHandle(`${workflow}/outcome/${key}`).describe().catch(()=>undefined);
          if(child?.status.name!=='RUNNING')continue;
          revokes.add(intake.id+'\0'+key);
          const id='D-'+randomUUID();
          await activities.recordTicketDecision({state:join(s.state,'factory.sqlite'),intake:intake.id,key},{id,kind:'rule',title:'One accepted format',
            text:'Accept only one format; every other form is reported undated.',by:'orchestrator',at:new Date().toISOString(),status:'active',settles:'format class'});
          const view=await tick(),shown=s.goalOf(view,intake.id)?.outcomes?.find(outcome=>outcome.key===key)?.decisions?.find(item=>item.id===id);
          if(!shown)findings.push(`${at('walk '+seed)}: the dashboard does not show decision ${id} of ${intake.id}/${key}`);
          const revoked=await asOwner(bySuperagent,['revoke','--intake',intake.id,key,id],'sample');
          if(revoked.status!==0)findings.push(`${at('walk '+seed)}: ${bySuperagent?'the superagent under owner authority':'the owner'} could not revoke ${id} of ${intake.id}/${key}: ${(revoked.stderr||revoked.stdout).trim().slice(0,300)}`);
          // The ticket returns to the owner with the revoked-decision hold; a ticket that stays "Pausing" or shows no hold is a finding (#934).
          const holdShown=async()=>{
            for(const deadline=Date.now()+60_000;Date.now()<deadline;await delay(1000)){
              const goal=s.goalOf(await tick(),intake.id);
              if((goal?.needs??(goal?.need?[goal.need]:[])).some(need=>!need.answered&&need.kind!=='external-wait'&&/How should ".*" be judged now\?/.test(need.summary)))return 'hold';
              // Delivering a ticket whose decision was just revoked is wrong, not a way out.
              if(delivered.has(intake.id))return 'delivered';
            }
            return 'none';
          };
          const shownHold=await holdShown();
          if(shownHold==='delivered')findings.push(`${at('walk '+seed)}: ${intake.id}/${key} was delivered right after decision ${id} was revoked`);
          else if(shownHold==='none')findings.push(`${at('walk '+seed)}: no revoked-decision hold appeared on ${intake.id}/${key} after ${id} was revoked`);
          return `${bySuperagent?'superagent with owner authority':'owner'} revokes decision ${id} on ${intake.id}/${key}`;
        }
      }
      return undefined;
    };
    const actions={
      open:async()=>{
        await freshGrant();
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
        await freshGrant();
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
        // The owner answers the escalated question with their own reply (crucible intake <file> <message> <goal>): the plan settles and starts.
        s.replies.push({message:'Settled.',notes:'Use JSON.',brief,ready:true,start:true,ownerPending:false});
        const reply=join(s.state,randomUUID()+'.txt');
        writeFileSync(reply,'Use JSON, and start it.');
        const result=await s.run.async(['intake',s.config,reply,current(opened.id).id,'--json']);
        if(result.status!==0)findings.push(`${at('walk '+seed)}: the owner's answer to the escalated question of ${opened.id} was refused: ${result.stderr.trim().slice(-600)}`);
        return `superagent escalates ${opened.id} after the same answer 3 times; owner ${result.status===0?'answers':'is refused'}`;
      },
      // A grill-with-docs round is the owner's (public #77): the superagent's own answer is refused, with or without owner authority,
      // and the owner's decision for each question, relayed in one answer, settles and starts the plan.
      grilling:async()=>{
        await freshGrant();
        const before=new Set(s.store.intakes().map(item=>item.id)),request=join(s.state,'grill.txt');
        writeFileSync(request,'Use JSON, designed through the grill-with-docs route.');
        s.replies.push({message:'Route: grill-with-docs.\n\n1. JSON or YAML? Recommended: JSON.\n\n2. Pretty-printed? Recommended: no.',notes:'Round 1.',ready:false,ownerPending:true});
        await s.superagent(['intake',s.config,request,'--json']);
        const opened=s.store.intakes().find(item=>!before.has(item.id));
        goals.set(opened.id,{});
        const asked=await waitFor('the grilling round',()=>s.planningEvent(opened.id));
        const file=join(s.state,randomUUID()+'.json');
        writeFileSync(file,JSON.stringify({decision:'Accept all recommendations.',reason:'I chose for the owner.'}));
        const own=[['superagent','claim',asked],['superagent','answer',asked,file,'--json']];
        const condensed=random()<0.5?await asOwner(true,own,'sample'):(await s.run.async(own[0],s.name),await s.run.async(own[1],s.name));
        if(condensed.status===0)findings.push(`${at('walk '+seed)}: the superagent's own answer to the grilling round of ${opened.id} was applied`);
        // Owner authority neither continues the round's request nor messages its Orchestrator around it.
        const around=join(s.state,'grill-answers.txt');
        writeFileSync(around,'1. JSON 2. No');
        for(const [label,command] of [['intake continuation',['intake',s.config,around,opened.id,'--json']],['send',['send',opened.id,around,'--reason','Ask around the round.']]]){
          const result=await asOwner(true,command,'sample');
          if(result.status===0||!/owner's own decision for each question/.test(result.stderr))
            findings.push(`${at('walk '+seed)}: the superagent's ${label} around the grilling round of ${opened.id} under owner authority was not refused: ${result.status} ${result.stderr.trim()}`);
        }
        await s.run.async(['superagent','claim',asked],s.name);
        s.replies.push({message:'Settled.',notes:'Use JSON.',brief,ready:true,start:true,ownerPending:false});
        writeFileSync(file,JSON.stringify({ownerDecisions:[{question:1,decision:'JSON.'},{question:2,decision:'No.'}],reason:'The owner answered each question in the chat.'}));
        const relayed=await s.run.async(['superagent','answer',asked,file,'--json'],s.name);
        if(relayed.status!==0)findings.push(`${at('walk '+seed)}: the owner's decisions for the grilling round of ${opened.id} were refused: ${relayed.stderr.trim()}`);
        return `superagent relays the owner's grilling decisions for ${opened.id}`;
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
      // A goal adds a check to the project file; once it delivers, the start grant is stale and the superagent's next request is refused.
      checks:async()=>{
        const waiting=live().filter(root=>admitted(root)&&!finish.has(admitted(root))&&!edits.has(admitted(root)));
        if(!waiting.length)return 'nothing to add a check to';
        const id=admitted(pick(waiting)),name='lint'+edits.size;
        edits.set(id,cwd=>{
          const file=join(cwd,'crucible.json'),project=JSON.parse(readFileSync(file,'utf8'));
          writeFileSync(file,JSON.stringify({...project,checks:[...project.checks,{name,executable:process.execPath,args:['-e','0']}]}));
        });
        changing.add(id);
        checksChanged=true;
        return `${id} will add the ${name} check`;
      },
      // The stale grant is left by the owner's re-grant or by the superagent itself under owner authority, whichever the coin picks.
      reapprove:async()=>{
        if(![...changing].some(id=>delivered.has(current(id).id)))return 'no delivered goal changed the checks';
        const identity=s.queue.superagents.get(s.name),grant=identity.startGrants?.find(item=>item.project==='sample');
        const freshness=grant&&await startGrantFreshness(s.state,s.name,grant);
        if(!freshness||!('changes' in freshness))return 'the start grant holds';
        const bySuperagent=random()<0.5;
        await reapprove(bySuperagent,`walk ${seed}`);
        return `${bySuperagent?'superagent re-approves':'owner re-approves'} its stale start grant`;
      },
      // The owner retires the project (#69): with every goal finished, `project remove` previews and removes it, nothing the watcher, the
      // dashboard or the consistency audit reports refers to it afterwards, and the next request registers the same ID as a new project.
      // Or the owner asks the superagent, which removes it under owner authority (#929) and leaves the owner a notice.
      remove:async()=>{
        const open=s.store.intakes().filter(item=>!item.dashboardDismissedAt&&!delivered.has(item.id));
        if(live().length||!s.store.intakes().length||open.length)return 'goals are still open: not removing the project';
        const removed=s.store.intakes().map(item=>item.id),jobs=s.store.list('sample').map(job=>job.id);
        // Its own sequence, so the retire draws and recorded seeds stay as they were.
        const bySuperagent=((Math.imul(seed+1,0x9E3779B1)^++removals)>>>0)%2===1,as=bySuperagent?s.name:undefined;
        if(bySuperagent)await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
        const preview=await s.run.async(['project','remove','sample','--dry-run','--json'],as);
        if(preview.status!==0)findings.push(`${at('walk '+seed)}: the removal preview failed: ${(preview.stderr||preview.stdout).trim().slice(0,300)}`);
        else if(JSON.parse(preview.stdout).blocking.length)findings.push(`${at('walk '+seed)}: the preview blocks finished goals: ${preview.stdout.slice(0,300)}`);
        const done=await s.run.async(['project','remove','sample','--confirm','sample','--json'],as);
        if(done.status!==0){findings.push(`${at('walk '+seed)}: removing the finished project was refused: ${(done.stderr||done.stdout).trim().slice(0,400)}`);return 'removal refused';}
        if(bySuperagent&&!s.queue.chatUnreachableLines().some(line=>line.includes(`${s.name} used owner authority: crucible project remove sample`)))
          findings.push(`${at('walk '+seed)}: the superagent removed the project as owner, but the owner has no notice of it`);
        goals.clear();
        const gone=new Set([...removed,...jobs]),view=await tick();
        const mentions=text=>[...gone].some(word=>word&&text.includes(word))||/\bsample\b/.test(text);
        if(s.store.projects().length||s.store.intakes().length)findings.push(`${at('walk '+seed)}: records of the removed project remain`);
        for(const item of s.queue.superagents.snapshot(now()).events)
          if(gone.has(item.event.goal)||item.event.project==='sample')findings.push(`${at('walk '+seed)}: the watcher still holds ${item.event.kind} ${item.event.id} of the removed project`);
        for(const banner of view.banners)if(mentions(JSON.stringify(banner)))findings.push(`${at('walk '+seed)}: a warning still names the removed project: ${JSON.stringify(banner).slice(0,200)}`);
        for(const item of [...view.needsYou,...view.running,...view.drafts,...view.history])if(gone.has(item.id))findings.push(`${at('walk '+seed)}: the dashboard still shows ${item.id}`);
        const {auditConsistency}=await import('../../src/install/consistency-audit.ts');
        const audit=await auditConsistency(s.store,{address:s.binding.address,namespace:s.binding.namespace});
        for(const finding of audit.findings)if(mentions(finding.line))findings.push(`${at('walk '+seed)}: the consistency audit (doctor) still reports: ${finding.line}`);
        // The same ID registers again as a new project, and its first request starts as on day one.
        // Registering takes the owner's first request; the owner then grants the superagent again (removal took its grants) and discards that draft.
        const before=new Set(s.store.intakes().map(item=>item.id));
        s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
        await s.owner(['intake',s.config,s.request,'--json']);
        const first=s.store.intakes().find(item=>!before.has(item.id));
        await s.owner(['superagent','permissions',s.name,'--grant','start,recheck','--project','sample']);
        await s.owner(['discard',first.id]);
        const id=await request('a request after the removal');
        goals.set(id,{});
        return `${bySuperagent?'superagent under owner authority':'owner'} removes the finished project and the next request registers it again (${id})`;
      },
      // #76: what the owner clears from a terminal: an owner-authority notice and an escalation marked handled
      // (an escalation of a sample hold claimed and completed by the superagent under owner authority for sample), and a schedule paused
      // and resumed (owner authority for all projects). The owner or the superagent acts, whichever the clicks' coin picks.
      clicks:async()=>{
        const bySuperagent=click()<0.5,who=bySuperagent?'superagent with owner authority':'owner',done=[];
        const refused=(what,result)=>{if(result.status!==0)findings.push(`${at('walk '+seed)}: the ${who}'s ${what} was refused: ${(result.stderr||result.stdout).trim().slice(0,300)}`);};
        const notices=new Set(s.queue.superagents.selfApprovalNotices()),events=s.queue.superagents.snapshot(now()).events;
        const notice=events.find(item=>item.event.kind==='banner'&&notices.has(item.event.detail)&&!item.handledAt);
        if(notice){
          refused('notify handled on a notice',await asOwner(bySuperagent,['notify','handled',notice.event.id,'--reason','Reviewed in the action log.'],'sample'));
          if(s.queue.superagents.selfApprovalNotices().includes(notice.event.detail))findings.push(`${at('walk '+seed)}: the notice ${notice.event.id} stayed after notify handled`);
          done.push('marks a notice handled');
        }
        const escalation=events.find(item=>item.event.kind==='escalation'&&item.event.project==='sample'&&item.status!=='handled'&&!item.handledAt&&item.escalationOpen!==false);
        if(escalation){
          const id=escalation.event.id;
          refused('close of an escalation',await asOwner(bySuperagent,bySuperagent?[['superagent','claim',id],['superagent','complete',id,'--reason','The owner asked for it in the chat.']]:
            ['notify','handled',id],'sample'));
          done.push(`closes escalation ${id.slice(0,8)}`);
        }
        if(!s.queue.superagents.schedules().some(item=>item.name==='daily'))await s.owner(['schedule','add','daily','--name',s.name,'--at','2099-01-01T09:00:00Z']);
        const paused=s.queue.superagents.schedules().find(item=>item.name==='daily').paused;
        refused(`schedule ${paused?'resume':'pause'}`,await asOwner(bySuperagent,['schedule',paused?'resume':'pause','daily']));
        if(s.queue.superagents.schedules().find(item=>item.name==='daily').paused===paused)findings.push(`${at('walk '+seed)}: schedule ${paused?'resume':'pause'} left the schedule as it was`);
        done.push(`${paused?'resumes':'pauses'} the daily schedule`);
        // Override of a ticket's decision (#76, #934), on the same coin. It draws nothing itself, but it changes the state that later steps draw their choices from (exitAction's open holds), so a seed that revokes replays a different walk after it.
        const overridden=await revokeDecision(bySuperagent);
        if(overridden)done.push(overridden);
        return `${who} ${done.join(', ')}`;
      },
      later:async()=>{const hours=1+Math.floor(random()*3);pass(hours);return `${hours} h later`;},
      // #65, #66: the owner squash-merges what one or two delivered goals changed into one commit outside Crucible (as a PR squash
      // does): the commit has another patch ID, sometimes carries an extra edit and sometimes rewrites a delivered file. Main then holds
      // the squash and none of the delivered commits.
      squash:async()=>{
        const units=[];
        for(const intake of s.store.intakes())for(const ticket of s.store.tickets(intake.id))
          if(ticket.settlement?.outcome==='Delivered'&&!ticket.settlement.pending&&ticket.settlement.commit)units.push({goal:intake.id,commit:ticket.settlement.commit});
        const head=git('rev-parse','refs/heads/main'),order=git('rev-list','--first-parent','--reverse','refs/heads/main').split('\n');
        const where=unit=>order.indexOf(squashed.get(unit.goal)?.tip??unit.commit);
        const onMain=units.filter(unit=>where(unit)>=0).sort((a,b)=>where(a)-where(b));
        const fresh=[...new Set(onMain.filter(unit=>!squashed.has(unit.goal)).map(unit=>unit.goal))];
        if(!fresh.length)return 'nothing delivered to squash';
        const picked=new Set([fresh.at(-1)]);
        if(fresh.length>1&&random()<0.4)picked.add(fresh.at(-2));
        const chosen=onMain.filter(unit=>picked.has(unit.goal)),first=Math.min(...chosen.map(where));
        if(onMain.some(unit=>!picked.has(unit.goal)&&where(unit)>first)||Math.max(...chosen.map(where))!==order.length-1)return 'main moved on, nothing squashed';
        const before=onMain.filter(unit=>!picked.has(unit.goal)&&where(unit)<first).at(-1);
        const base=before?order[where(before)]:order[0];
        const coin=random(),extra=coin<0.35?'none':coin<0.7?'new':'rewrite';
        let tree=git('rev-parse',head+'^{tree}');
        if(extra!=='none'){
          const env={...process.env,GIT_INDEX_FILE:join(s.state,'squash-index-'+randomUUID().slice(0,8))};
          const plumbing=(input,...args)=>execFileSync('git',args,{cwd:repo,env,input,encoding:'utf8'}).trim();
          plumbing(undefined,'read-tree',head);
          const path=extra==='new'?'review-edit-'+step+'.txt':plumbing(undefined,'diff','--name-only',base,head).split('\n').find(name=>/^part-/.test(name));
          if(path){
            const blob=plumbing('Edited by the owner while squashing\n','hash-object','-w','--stdin');
            plumbing(undefined,'update-index','--add','--cacheinfo',`100644,${blob},${path}`);
            tree=plumbing(undefined,'write-tree');
          }
        }
        const tip=git('commit-tree',tree,'-p',base,'-m','Squash of the goal PR');
        git('update-ref','refs/heads/main',tip,head);
        // The owner's checkout follows the squash, as `git pull` after a forge squash-merge or a local `git merge --squash` leaves it.
        // A moved ref alone leaves the index and files at the old head: the owner's own edit then reads as uncommitted, and the next
        // delivery rightly stops at "Commit or stash" (#946).
        git('read-tree','-m','-u',head,tip);
        for(const goal of picked)squashed.set(goal,{base,tip});
        return `owner squash-merges ${[...picked].join(' + ')} into one commit (${extra} extra edit)`;
      },
      // The owner hand-lands every goal the dashboard still warns about, with the range of the squash, as `crucible land` is offered.
      land:async()=>{
        const view=await tick();
        const warned=[...view.history,...view.needsYou,...view.running].flatMap(goal=>(goal.outcomes??[])
          .filter(outcome=>outcome.step==='Delivery not confirmed'&&squashed.has(goal.id)).map(outcome=>({goal:goal.id,key:outcome.key})));
        if(!warned.length)return 'nothing warned';
        for(const {goal,key} of warned){
          const {base,tip}=squashed.get(goal);
          const landed=await s.run.async(['land',goal,`${base}..${tip}`,'--outcome',key]);
          if(landed.status!==0)findings.push(`${at('walk '+seed)}: crucible land on ${goal} --outcome ${key} was refused: ${(landed.stdout+landed.stderr).trim().slice(0,300)}`);
        }
        return `owner lands ${warned.map(item=>item.goal+'/'+item.key).join(', ')} by hand`;
      },
    };
    let step=0;
    const run=async()=>{
      while(step<steps){
        step++;
        const drawn=pick(['open','open','finish','finish','exit','later','restart','night','pause','send','stubborn','endstart','poweroff','squash','land','checks','reapprove','grilling']);
        // The owner retires a project whose goals are all finished (#69). A generator of its own decides, so a seed's other draws stay as they were.
        const name=!live().length&&s.store.intakes().length&&retire()<0.5?'remove':drawn;
        if(name==='open'&&live().length>=3)continue;
        if(['restart','night','pause'].includes(name)){trail.push(name);return name;}
        trail.push(await actions[name]());
        await settle();
        await checkpoint(`walk ${seed} step ${step}: ${trail.at(-1)}`);
        // The owner's clicks from a terminal follow some steps, on their own coin (#76).
        if(click()<0.4){
          trail.push(await actions.clicks());
          await checkpoint(`walk ${seed} step ${step}: ${trail.at(-1)}`);
        }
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
        await actions.land();
        await delay(1000);
      }
      // Every squashed goal is landed once the owner acts on the warning, and then neither the dashboard nor doctor warns.
      await actions.land();
      await checkpoint(`walk ${seed}: all delivered`);
      for(const deadline=Date.now()+graceMs;;await delay(1000)){
        const view=await tick(),audit=await auditFor();
        const warned=[...view.history,...view.needsYou,...view.running].filter(goal=>(goal.outcomes??[]).some(outcome=>outcome.step==='Delivery not confirmed'));
        if(!warned.length&&!audit.findings.length)break;
        if(Date.now()>deadline){
          findings.push(`${at('walk '+seed)}: after landing by hand, warnings remain: dashboard ${warned.map(goal=>goal.id).join(', ')||'none'}; doctor ${audit.findings.map(item=>item.line).join(' | ')||'none'}`);
          break;
        }
      }
    });
    return trail;
  };
  /**
   * Leaves a stale start grant by the way the grant offers: the superagent re-approves it itself from its chat when the owner granted it
   * owner authority (granted for this and revoked after), or the owner re-grants it with `superagent permissions` (#67, #42).
   */
  const reapprove=async(bySuperagent,label)=>{
    if(bySuperagent){
      await s.owner(['superagent','permissions',s.name,'--grant','owner','--project','sample']);
      await checkpoint(`${label}: the stale grant names the self-approval route`);
      const done=await s.run.async(['superagent','permissions',s.name,'--grant','start','--project','sample','--reason','A delivered goal added a check.'],s.name);
      if(done.status!==0)findings.push(`${at(label)}: the superagent's self-approval was refused: ${done.stderr.trim()}`);
      await s.owner(['superagent','permissions',s.name,'--revoke','owner','--project','sample']);
    }else{
      const granted=await s.run.async(['superagent','permissions',s.name,'--grant','start','--project','sample']);
      if(granted.status!==0)findings.push(`${at(label)}: the owner's re-approval was refused: ${granted.stderr.trim()}`);
    }
    checksChanged=false;
    await checkpoint(`${label}: start grant re-approved`);
  };
  /** Waits until no planning turn runs and every scripted reply was read. */
  const settle=()=>s.waitFor('the Factory to settle',async()=>{await tick();return !s.store.intakes().some(item=>item.pending);},60_000);
  return {walk,request,pauseHost,reapprove,markChecksChanged:()=>{checksChanged=true;},graphRuns,s,git,finish,heldReviews,edits,tick,checkpoint,waitFor,goal,delivered:deliveredGoal,boot,powerOff,terminateAll,current,answer,findings,ledger,now,attention,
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
      await d.checkpoint('installed and connected',[],{verify:true});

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
      await d.checkpoint('goal A delivered',[],{verify:true});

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
      await d.checkpoint('chat reconnected',[],{verify:true});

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
      // superagent and the owner are told, the next start is refused with what changed, and the owner re-approves it.
      goalD=await d.request('goal D');
      d.edits.set(goalD,cwd=>{
        const file=join(cwd,'crucible.json');
        writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file,'utf8')),checks:[{name:'check',executable:process.execPath,args:['-e','0']}],
          // The documented mutation contract (#74): changed paths come from HERDR_MUTATION_FILES, and the command fails without it.
          mutation:{executable:process.execPath,args:['-e',"if(process.env.HERDR_MUTATION_FILES===undefined)process.exit(1);console.log('[]')"]}}));
      });
      d.finish.add(goalD);
      d.markChecksChanged();
      await d.delivered(goalD);
      await d.checkpoint('goal D delivered with new checks',[],{verify:true});
      const stale=JSON.parse((await s.owner(['setup','status','sample','--json'])).stdout).superagent;
      assert.notEqual(stale.registration.status,'done','setup status no longer says the superagent may start work');
      s.replies.push({message:routeQuestion,notes:'Suggest a route.',ready:false,ownerPending:true});
      const refused=await s.run.async(['intake',s.config,s.request,'--json'],s.name);
      assert.notEqual(refused.status,0,'a stale start grant opens no request');
      assert.match(refused.stderr,/check/,'the refusal names what changed');
      s.replies.length=0;
      await d.checkpoint('stale start grant');
      // The owner granted the superagent owner authority for the project: it re-approves the grant itself from its chat.
      // (The random walk takes the owner's own way out as well.)
      await d.reapprove(true,'goal D');
      assert.equal(s.queue.superagents.log().filter(row=>row.action==='self-approve start').length,1,'the self-approval is in the action log');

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
      await s.superagent(['superagent','answer',event,s.wayFile('recheck','The reviewer is back.')]);
      await d.delivered(goalE);
      await d.checkpoint('goal E delivered after its re-check');
      d.advance(6);
      await d.checkpoint('day 2 evening');
    });

    // Day 3: the owner pauses the whole Factory with a goal running, and resumes it later.
    d.powerOff(13);
    const pausing=d.pauseHost();
    await d.boot(await s.newWorker(),async()=>{
      await d.checkpoint('day 3 boot',[],{verify:true});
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
  t.diagnostic(`owner attention over three days: ${JSON.stringify(d.attention.report())}`);
  assert.deepEqual(d.findings,[],'the stuck-state oracle found these during the day');
  assertGraphRuns(d.graphRuns);
});

/** #71: each Developer's graph after its commit: the receipts say what happened, at the right commit, and no lease is left. */
function assertGraphRuns(runs){
  assert.ok(runs.length>0,'a Developer ran with a ready graph');
  for(const run of runs){
    const record=readGraphRecord(run.label,run.directory,run.cwd,{head:run.head}),state=record.refresh;
    assert.equal(record.leaseLeft,false,`${run.label}: no lease is left`);
    assert.equal(record.startup.status,'indexed',`${run.label}: the startup receipt keeps its own state`);
    if(run.mode==='timeout'){
      assert.equal(state.status,'failed',run.label);assert.match(state.error,/budget exhausted/);
      assert.notEqual(state.graphCommit,record.head,`${run.label}: the graph is honestly at the older commit`);
      assert.equal(state.graphCommit,record.startup.commit);
    }else{
      assert.equal(state.status,'refreshed',`${run.label}: ${JSON.stringify(state)}`);assert.equal(state.graphCommit,record.head);
    }
    if(run.mode==='restart')assert.deepEqual(run.steps[0],'settled:failed',`${run.label}: the interrupted refresh was settled, then redone`);
  }
}

test('day in the life: a Developer commit followed by a graph refresh, one that runs out of time and a restart during one, each read by the oracle',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-day-graph-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const runs=[];
  for(const mode of graphModes){
    const cwd=join(root,'work-'+mode),directory=join(root,'invocation-'+mode);mkdirSync(cwd,{recursive:true});
    const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
    git('init','-q','-b','main');git('commit','-qm','base','--allow-empty');
    startGraph(directory,cwd,git('rev-parse','HEAD'));
    git('commit','-qm','Add the part','--allow-empty');
    const run={label:'developer '+mode,directory,cwd,mode,steps:await afterDeveloperCommit(directory,'invocation-'+mode,cwd,mode)};
    runs.push(run);
    const graphs=[readGraphRecord(run.label,directory,cwd)];
    assert.deepEqual(stuckStates({view:{running:[],needsYou:[],drafts:[],history:[]},store:{projects:()=>[],intakes:()=>[]},events:[],graphs}),[],mode);
  }
  assertGraphRuns(runs);
  // The oracle would have caught the reported state: a graph that says it is current at an older commit.
  const stale=readGraphRecord('stale',runs[0].directory,runs[0].cwd);stale.refresh={...stale.refresh,graphCommit:stale.startup.commit};
  assert.match(stuckStates({view:{running:[],needsYou:[],drafts:[],history:[]},store:{projects:()=>[],intakes:()=>[]},events:[],graphs:[stale]}).join('\n'),/#71/);
  const noProblem={view:{running:[],needsYou:[],drafts:[],history:[]},store:{projects:()=>[],intakes:()=>[]},events:[]};
  assert.match(stuckStates({...noProblem,health:{projectFile:{error:'Invalid project check command'}}}).join('\n'),/#923.*Invalid project check/);
  assert.deepEqual(stuckStates({...noProblem,health:{}}),[]);
});

// Fixed seeds keep CI deterministic; DAY_IN_THE_LIFE_SEEDS=<count> explores that many new seeds (printed on failure), and a
// comma-separated list of seeds (DAY_IN_THE_LIFE_SEEDS=2807601974,4006628417) replays those.
const requested=String(process.env.DAY_IN_THE_LIFE_SEEDS??''),listed=requested.split(',').map(Number).filter(seed=>Number.isInteger(seed)&&seed>1000);
const explore=Number(requested)||0;
const seeds=listed.length?listed:explore?Array.from({length:explore},()=>Math.floor(Math.random()*2**32)):[20261215];
for(const seed of seeds)test(`day in the life: random walk, seed ${seed}`,{timeout:600_000},async t=>{
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const d=await day(t);
  // In-process Temporal reads reach the scenario's Temporal service and namespace.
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
    t.diagnostic(`seed ${seed}: owner attention ${JSON.stringify(d.attention.report())}`);
  }finally{await d.terminateAll();}
  assert.deepEqual(d.findings,[],`seed ${seed}, steps: ${trail.join(' | ')}`);
});
