import '../require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {projectFile} from '../../src/project/project-file.ts';
import {loadProject} from '../../src/project/project.ts';
import {fakeTrackerTools} from '../fake-tracker.ts';
import {scenario,src,goAsk,brief,withWorker} from './prod-harness.mjs';
import {git,deliverEverything,startGoal,} from './prod-roles.mjs';

// Production scenarios, continued from prod-scenarios-7.test.mjs: names that people choose or change are never identities (#1045, #1046),
// and two people never start one ticket without knowing it (#1113).

async function deliverGoal(s,config){
  const goal=await startGoal(s,config);
  await s.waitFor('the goal to deliver',async()=>(await s.poll()).history.some(item=>item.id===goal.id&&item.state==='delivered')||undefined,240_000);
  return goal.id;
}

test('prod scenario: the owner renames a project\'s folder after a delivery; one command moves the project, its history stays and the next goal delivers there',{timeout:600_000},async t=>{
  // The delivery checks and the publication need the Runner's contained check owner, which this Linux container's sandbox refuses.
  if(process.platform!=='win32'&&!process.env.CRUCIBLE_PROD_CHECKS)return t.skip('The contained check owner needs Windows');
  const s=await scenario(t);
  deliverEverything(s);
  const old=dirname(s.config),renamed=join(dirname(old),'webshop'),config=join(renamed,'crucible.json');
  await withWorker(s,async()=>{
    const first=await deliverGoal(s,s.config);
    await s.owner(['superagent','scope',s.name,'--project','sample']);
    // An older goal whose history the Temporal server no longer has.
    const expired=s.store.createIntake('sample','Old work',{backend:null,project:s.store.intake(first).temporalProject}).id;
    const database=new DatabaseSync(s.store.filename),delivered=s.store.intake(first),lost=randomUUID();
    database.prepare('UPDATE intakes SET document=? WHERE id=?').run(JSON.stringify({...delivered,id:expired,
      temporalAdmission:{...delivered.temporalAdmission,workflowId:'expired-'+lost,runId:lost}}),expired);
    database.close();
    renameSync(old,renamed);

    // Before: a second project, or "run crucible init" without an end. Now every place names the one command.
    const refused=await s.run.async(['intake',config,s.request,'--json']);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.match(refused.stderr,/no longer exists.*run crucible setup sync in it/s);
    assert.match((await s.poll()).projects.find(project=>project.id==='sample').warnings.join(' '),/no longer exists.*crucible setup sync/);
    const moved=await s.owner(['setup','sync','--project',renamed]);
    assert.match(moved.stdout,/Moved project sample from .* to .*webshop/);

    assert.deepEqual(s.store.projects().map(project=>[project.id,project.repo]),[['sample',renamed]]);
    const view=await s.poll();
    assert.equal(s.goalOf(view,first)?.state,'delivered','the delivered goal is still on the dashboard');
    assert.ok(!s.goalOf(view,first).outcomes?.some(outcome=>outcome.step==='Delivery not confirmed'));
    assert.deepEqual(view.projects.map(project=>[project.id,project.name]),[['sample','sample']]);

    const second=await deliverGoal(s,config);
    assert.equal(git(renamed,'merge-base','--is-ancestor',s.store.tickets(second)[0].settlement.commit,'main'),'');
    assert.equal(s.queue.list().find(item=>item.name===s.name)?.project,'sample','the superagent still listens to the same project');

    // A folder that is gone for good: the project can still be removed, as the refusal of a second clone says.
    renameSync(renamed,old+'-gone');
    assert.match((await s.owner(['project','remove','sample','--dry-run'])).stdout,/Remove project sample/);
    renameSync(old+'-gone',renamed);
  });
});

// Faults 132, 140 and 300 of the dashboard run: the ticket held at once, but nobody could read the hold until the folder had its old name again.
test('prod scenario: the project\'s folder is renamed while the Developer works; Now and the superagent hear it while it is away',{timeout:300_000},async t=>{
  const s=await scenario(t),repo=dirname(s.config),away=repo+'-away';
  // A process that uses the folder keeps Windows from renaming it, so there it can take a few tries.
  const move=async(from,to)=>s.waitFor('the folder to move',()=>{try{renameSync(from,to);return true;}catch(error){if(process.platform!=='win32')throw error;}});
  deliverEverything(s,async invocation=>{
    if(invocation.agent?.role!=='developer')return;
    await move(repo,away);
    // Its worktree has no repository now, so it ends without a commit.
    for(const [name,value] of Object.entries({'invocation.json':invocation,'stdout.log':{message:'I could not commit it.'},'result.json':{id:invocation.id,completedAt:new Date().toISOString(),exitCode:0}}))
      writeFileSync(join(invocation.directory,name),JSON.stringify(value));
    return {state:'completed',directory:invocation.directory,exitCode:0};
  });
  const told=(goal,planning)=>s.queue.superagents.snapshot().events.find(({event,status})=>event.kind==='needs-owner'&&event.goal===goal&&event.reason!==planning&&status!=='handled');
  await withWorker(s,async()=>{
    const goal=await startGoal(s,s.config);
    await s.waitFor('the folder to go',()=>existsSync(away));
    try{
      const view=await s.waitFor('Now to ask',async()=>{const view=await s.poll();return view.needsYou.some(item=>item.id===goal.id)?view:undefined;},60_000);
      assert.match(JSON.stringify(s.goalOf(view,goal.id)),/The folder of project sample, .*, no longer exists\. Give it its old name and place back, and running work goes on\./);
      assert.deepEqual(s.goalOf(view,goal.id).outcomes.map(({state,needsOwner})=>[state,needsOwner]),[['waiting','recheck']],'nothing says that an agent works');
      await s.waitFor('the superagent to be told',async()=>{await s.poll();return told(goal.id,'An Orchestrator planning reply is needed.');},20_000);
      const {stdout}=await s.owner(['status','--intake',goal.id]);
      assert.doesNotMatch(stdout,/UNAVAILABLE/);
    }finally{await move(away,repo);}
  });
});

test('prod scenario: a second folder with the same name gets its own project, and a copy of the project file takes nothing from the first',{timeout:300_000},async t=>{
  const s=await scenario(t);
  const first=dirname(s.config),clone=join(s.state,'clone','repo'),other=join(s.state,'other','sample');
  mkdirSync(clone,{recursive:true});mkdirSync(other,{recursive:true});
  for(const repo of [clone,other]){git(repo,'init','-b','main');git(repo,'commit','--allow-empty','-m','Start');}
  // init commits with the owner's own Git identity, which a CI runner does not have.
  git(other,'config','user.name','Owner');git(other,'config','user.email','owner@example.invalid');
  cpSync(s.config,join(clone,'crucible.json'));
  await withWorker(s,async()=>{
    // The refused request used to make the first project read its queue and checks from the second folder.
    const refused=await s.run.async(['intake',join(clone,'crucible.json'),s.request,'--json']);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.ok(refused.stderr.includes(`The project ID sample already belongs to ${first}.`),refused.stderr);
    assert.equal(s.store.intakes().length,0);
    assert.equal(projectFile(s.state,s.store.project('sample')),s.config);

    const created=await s.owner(['init',other,'--check','unit=node --version','--yes']);
    assert.match(created.stdout,/The project ID is sample-2, because sample already belongs to/);
    assert.equal(JSON.parse(readFileSync(join(other,'crucible.json'),'utf8')).id,'sample-2');
    assert.deepEqual((await s.poll()).projects.map(project=>[project.id,project.name]),[['sample','sample'],['sample-2','sample-2']],
      'the dashboard shows the IDs that commands take');

    // The superagent uses the name it sees; a folder name is answered with the ID instead of a scope that never hears anything.
    await s.owner(['superagent','scope',s.name,'--project','sample-2']);
    const unknown=await s.run.async(['superagent','scope',s.name,'--project','other']);
    assert.notEqual(unknown.status,0);
    assert.match(unknown.stderr,/No registered project has the ID other\. Registered: sample \(.*\), sample-2 \(.*\)\./);
    assert.equal(s.queue.list().find(item=>item.name===s.name)?.project,'sample-2');
  });
});

// The command and the Worker's recovery both poll the issue read. Here the Worker is always first: while the command reads, or (live run,
// day 8) in the half second between two of its reads.
for(const [when,modules] of [
  ['while the command reads it',{'temporal/console-turn.mjs|./intake-turn-client.ts':`
    import {reconcileIntakeTurn as reconcile} from ${src('temporal/intake-turn-client.ts')};
    export * from ${src('temporal/intake-turn-client.ts')};
    export async function reconcileIntakeTurn(client,store,id){
      if(store.intake(id).temporalTurnIssue)await reconcile(client,store,id);
      return reconcile(client,store,id);
    }`}],
  ['before the command reads it',{'temporal/console-turn.mjs|./assignment-client.ts':`
    import {reconcileIntakeTurn as reconcile} from ${src('temporal/intake-turn-client.ts')};
    import {startRoutedIntakeTurn as start} from ${src('temporal/assignment-client.ts')};
    export * from ${src('temporal/assignment-client.ts')};
    export async function startRoutedIntakeTurn(client,store,id,...rest){
      const started=await start(client,store,id,...rest);
      for(let n=0;n<50&&store.intake(id).temporalTurnIssue;n++){await reconcile(client,store,id);await new Promise(done=>setTimeout(done,200));}
      return started;
    }`}],
  ['before the command has recorded its start',{'temporal/console-turn.mjs|./assignment-client.ts':`
    import {reconcileIntakeTurn as reconcile} from ${src('temporal/intake-turn-client.ts')};
    import {startRoutedIntakeTurn as start} from ${src('temporal/assignment-client.ts')};
    export * from ${src('temporal/assignment-client.ts')};
    export async function startRoutedIntakeTurn(client,store,id,...rest){
      const reading=!!store.intake(id).temporalTurnIssue,started=await start(client,store,id,...rest);
      for(let n=0;n<50&&store.intake(id).temporalTurnIssue;n++){await reconcile(client,store,id);await new Promise(done=>setTimeout(done,200));}
      return reading?start(client,store,id,...rest):started;
    }`}],
])test(`prod scenario: a request that names an issue is planned, also when the Worker stores the issue ${when} (#1111)`,{timeout:180_000},async t=>{
  const s=await scenario(t,{modules});
  const url='https://github.com/example/sample/issues/7';
  writeFileSync(s.request,'Build '+url);
  s.replies.push({url,number:7,title:'Use JSON',body:'The response is JSON.',comments:[],state:'OPEN',updatedAt:'2026-12-23T07:00:00Z'},
    {message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
  await withWorker(s,async()=>{
    await s.owner(['intake',s.config,s.request,'--json']);
    const [request]=s.store.intakes();
    assert.deepEqual([request.pending,request.ready,request.sources?.map(source=>source.url)],[false,true,[url]]);
    assert.equal(s.goalOf(await s.poll(),request.id)?.question,goAsk);
  });
});

test('prod scenario: the owner sends a request again after its command stopped; it is planned, also when the Worker stored the issue read meanwhile (#1111)',{timeout:180_000},async t=>{
  // The first command stops before it reads anything back. The second finds the read pending, and the Worker stores it first.
  const stopped=join(mkdtempSync(join(tmpdir(),'hf-issue-read-')),'stopped');
  t.after(()=>rmSync(dirname(stopped),{recursive:true,force:true}));
  const s=await scenario(t,{modules:{'temporal/console-turn.mjs|./intake-turn-client.ts':`
    import {existsSync,writeFileSync} from 'node:fs';
    import {reconcileIntakeTurn as reconcile} from ${src('temporal/intake-turn-client.ts')};
    export * from ${src('temporal/intake-turn-client.ts')};
    export async function reconcileIntakeTurn(client,store,id){
      if(!existsSync(${JSON.stringify(stopped)})){writeFileSync(${JSON.stringify(stopped)},'');throw Error('the first command stopped');}
      for(let n=0;n<50&&store.intake(id).temporalTurnIssue;n++){await reconcile(client,store,id);await new Promise(done=>setTimeout(done,200));}
      return reconcile(client,store,id);
    }`}});
  const url='https://github.com/example/sample/issues/7';
  writeFileSync(s.request,'Build '+url);
  s.replies.push({url,number:7,title:'Use JSON',body:'The response is JSON.',comments:[],state:'OPEN',updatedAt:'2026-12-23T07:00:00Z'},
    {message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
  await withWorker(s,async()=>{
    await assert.rejects(s.owner(['intake',s.config,s.request,'--json']),/the first command stopped/);
    const [request]=s.store.intakes();
    assert.ok(request.temporalTurn?.runId&&request.pending);
    await s.owner(['intake',s.config,s.request,request.id,'--json']);
    assert.deepEqual([s.store.intake(request.id).ready,s.store.intakes().length],[true,1]);
  });
});

/** A project with a GitHub tracker, where bob already has the issues in `held`. */
async function withTeammate(t,held){
  const s=await scenario(t),tracker=fakeTrackerTools(s.state);
  const env={GH_EXECUTABLE:tracker.env.GH_EXECUTABLE,FAKE_TRACKER_LOG:tracker.env.FAKE_TRACKER_LOG,
    FAKE_TRACKER_ASSIGNED:JSON.stringify(Object.fromEntries(held.map(issue=>[issue,['bob']])))};
  const prior=Object.keys(env).map(name=>[name,process.env[name]]);
  Object.assign(process.env,env);
  t.after(()=>{for(const [name,value] of prior)if(value===undefined)delete process.env[name];else process.env[name]=value;});
  writeFileSync(s.config,JSON.stringify({...JSON.parse(readFileSync(s.config,'utf8')),tracker:{type:'github',repo:'acme/widgets'}}));
  s.git('commit','-am','Add the tracker');
  s.store.registerProject(loadProject(s.config));
  /** Plans a request that names the issue; the plan settles and waits for the go. */
  const plan=async(issue,intake=s.owner)=>{
    // The planning turn reads the issue first.
    s.replies.push({url:'https://github.com/acme/widgets/issues/'+issue,number:issue,title:'Use JSON',body:'Use JSON.',comments:[],state:'OPEN',updatedAt:'2026-12-01T10:00:00Z'},
      {message:goAsk,notes:'Use JSON.',brief,ready:true,start:false,ownerPending:true});
    await intake(['intake',s.config,s.request,'--issue',String(issue),'--json']);
    return s.store.intakes().map(item=>item.id).find(id=>s.store.intake(id).requestedIssue?.id===String(issue));
  };
  return {...s,plan,assigned:()=>JSON.parse(readFileSync(tracker.env.FAKE_TRACKER_LOG+'.gh.assigned','utf8')),
    asks:issue=>`#${issue} is assigned to bob, who may already be working on it. Start it anyway, or discard the plan.`};
}

test('prod scenario: a teammate already works on the issue; the owner is told before anything starts, and can start it anyway',{timeout:300_000},async t=>{
  const s=await withTeammate(t,[12]);
  const start=id=>s.run.async(['delegate',id,String(s.store.intake(id).revision)]);
  await withWorker(s,async()=>{
    const taken=await s.plan(12),refused=await start(taken);
    assert.notEqual(refused.status,0,refused.stdout);
    assert.ok(refused.stderr.includes(s.asks(12)),refused.stderr);
    const waiting=s.goalOf({...await s.poll(),running:[],drafts:[],history:[]},taken);
    assert.ok(waiting?.question?.includes(s.asks(12)),JSON.stringify(waiting));
    assert.equal(s.store.intake(taken).temporalAdmission,undefined);

    // The owner runs the command that the refusal names.
    const again=/To start it anyway: crucible (delegate \S+ \d+)/.exec(refused.stderr)?.[1];
    assert.ok(again,refused.stderr);
    const started=await s.run.async(again.split(' '));
    assert.equal(started.status,0,started.stderr);
    assert.deepEqual(s.assigned(),{12:['bob','crucible']});
    await s.waitFor('the goal to run with no question left',async()=>(await s.poll()).running.some(goal=>goal.id===taken)||undefined);

    // A free issue starts at once and is the owner's from then on, so the teammate's Crucible asks before it takes it.
    const free=await s.plan(13),first=await start(free);
    assert.equal(first.status,0,first.stderr);
    assert.deepEqual(s.assigned()['13'],['crucible']);
  });
});

test('prod scenario: a superagent with the start grant brings the taken issue back to the chat, and starts it once the owner says so',{timeout:300_000},async t=>{
  const s=await withTeammate(t,[12]);
  await withWorker(s,async()=>{
    await s.owner(['superagent','permissions',s.name,'--grant','start','--project','sample']);
    const id=await s.plan(12,s.superagent);
    const answer=async()=>{
      await s.poll();
      const event=s.planningEvent(id),file=join(s.state,'start.json');
      await s.superagent(['superagent','claim',event]);
      writeFileSync(file,JSON.stringify({decision:'start',reason:'The owner said so in the chat.'}));
      s.replies.push({message:'Starting it.',notes:'Use JSON.',brief,ready:true,start:true});
      return {event,...await s.run.async(['superagent','answer',event,file,'--json'],s.name)};
    };
    const refused=await answer();
    assert.notEqual(refused.status,0,refused.stdout);
    assert.ok(refused.stderr.includes(s.asks(12)),refused.stderr);
    assert.ok((await s.poll()).needsYou.find(goal=>goal.id===id)?.question?.includes(s.asks(12)));
    const started=await answer();
    assert.notEqual(started.event,refused.event,'the teammate is a question of its own');
    assert.equal(started.status,0,started.stderr);
    assert.deepEqual(s.assigned(),{12:['bob','crucible']});
    await s.waitFor('the goal to run',async()=>(await s.poll()).running.some(goal=>goal.id===id)||undefined);
  });
});
