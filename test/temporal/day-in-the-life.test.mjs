import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {brief,goAsk,routeQuestion} from './prod-harness.mjs';
import {readGraphRecord,stuckStates} from './stuck-state-oracle.mjs';
import {afterDeveloperCommit,graphModes,startGraph} from './graph-refresh-sim.mjs';
import {day,twoTickets} from './day-in-the-life-fixture.mjs';

test('day in the life: an owner and a superagent across three days of one install, with the stuck-state oracle after every step',{timeout:600_000},async t=>{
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
      // The same words would be refused as a repeat of the running goal.
      writeFileSync(s.request,'Then use JSON in the export too.');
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
  t.diagnostic(`questions that the days raised: ${Object.entries(d.questions).map(([kind,ids])=>ids.size+" "+kind).join(", ")||"none"}`);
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
