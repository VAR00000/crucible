import {herdrCoreTestSkip} from '../fixture-prerequisites.ts';
import {caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Client} from '@temporalio/client';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {FactoryStore} from '../../src/store.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {workerEvents} from '../../src/runtime/worker-log.ts';
import {checkWatchQueueLocation} from '../../src/superagent/watch-security.ts';
import {stopOwnedProcess} from '../../src/platform/windows-job.ts';
import {startRoutedGoal} from '../../src/temporal/assignment-client.ts';
import {factoryTaskQueue} from '../../src/temporal/worker-queue.mjs';
import {factoryWorkflowBundleFile,service} from './service.mjs';
import {buildScopedVerificationJob} from '../verification-slot-fixture.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const execute=promisify(execFile);
const checkout=fileURLToPath(new URL('../../',import.meta.url));

async function until(observe, description, ms=50_000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    const result=await observe();
    if(result)return result;
    await delay(100);
  }
  assert.fail(description);
}

export function workerSupervisionCase(exhaust){
const name=exhaust
  ?'repeated worker launch failures reach the restart limit and appear in the dashboard banner'
  :'the dashboard restarts a killed worker, adopts the in-flight writer and completes the same goal';
test(name,{skip:herdrCoreTestSkip(name),timeout:170_000},async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows process and Herdr ownership');
  const temporal=temporalFixtureCli(checkout,process.cwd());
  const executable=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
  if(!statSync(temporal,{throwIfNoEntry:false})?.isFile())return t.skip(`Temporal CLI is missing at ${temporal}`);
  if(!statSync(executable,{throwIfNoEntry:false})?.isFile())return t.skip(`Herdr Core CLI is missing at ${executable}`);
  const root=mkdtempSync(join(tmpdir(),'hf-worker-supervision-'));
  const runtime=join(root,'runtime'),state=join(root,'state'),repo=join(root,'repo');
  const markers={started:join(root,'writer-starts'),release:join(root,'release'),fail:join(root,'fail-startup')};
  const environment={...process.env,LOCALAPPDATA:join(root,'localappdata'),HERDR_FACTORY_DASHBOARD:'off',
    TEMPORAL_CLI:temporal,HERDR_CORE_PATH:executable,
    HC_SESSION:'supervision-'+randomUUID(), XDG_STATE_HOME:join(root,'hc-state'), XDG_CONFIG_HOME:join(root,'hc-config')};
  for(const name of ['HC_SOCKET','HC_TERMINAL_ID','HF_DASHBOARD_PREVIEW','HF_DASHBOARD_ROUTE_STATE','SSH_CONNECTION','SSH_CLIENT','SSH_TTY'])
    delete environment[name];
  const core=async (...args)=>JSON.parse((await execute(environment.HERDR_CORE_PATH,[...args,'--json'],
    {env:environment,windowsHide:true,timeout:15_000})).stdout);
  for(const directory of [state,repo,runtime,environment.LOCALAPPDATA])mkdirSync(directory);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  let server,goal,dashboard,dashboardClosed,passed=false;
  try{
    for(const path of ['src','experiments/temporal','deploy/temporal','scripts','tools/dashboard','package.json'])
      cpSync(join(checkout,path),join(runtime,path),{recursive:true});
    symlinkSync(join(checkout,'node_modules'),join(runtime,'node_modules'),'junction');
    const jobs=join(runtime,'scripts','windows-job.cs');
    buildScopedVerificationJob(jobs,runtime,randomUUID());
    const host=join(runtime,'src','temporal','worker-host.mjs');
    const hostSource=readFileSync(host,'utf8');
    const workflowsPath="workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)),";
    assert.ok(hostSource.includes(workflowsPath));
    const bundle=await factoryWorkflowBundleFile();
    writeFileSync(host,hostSource.replace(workflowsPath,`workflowBundle: {codePath:${JSON.stringify(bundle)}},`));
    const activities=join(runtime,'src','temporal','activities.mjs'), argsFile=join(root,'outcome.json');
    const production=readFileSync(activities,'utf8');
    assert.match(production,/goalSlotYielded,prepareGoalOutcome,/);
    // Substitute deterministic role commands at the preparation boundary. Workflow replay, checks,
    // Herdr execution, delivery, and both production process entry points are exercised.
    writeFileSync(activities,production.replace('goalSlotYielded,prepareGoalOutcome,','goalSlotYielded,')+
      `\nexport async function prepareGoalOutcome(){return JSON.parse(readFileSync(${JSON.stringify(argsFile)},'utf8'));}\n`);
    const worker=join(runtime,'src','temporal','run-worker.mjs');
    const entry=readFileSync(worker,'utf8');
    writeFileSync(worker,`import {existsSync,writeSync} from 'node:fs';
      if(existsSync(${JSON.stringify(markers.fail)})){
        writeSync(2,'fixture diagnostic before ownership\\n');
        process.exit(17);
      }
    `+entry);

    const git=new GitDelivery();
    await git.command(repo,'init','-b','main');
    await git.command(repo,'config','user.name','Supervision fixture');
    await git.command(repo,'config','user.email','fixture@example.invalid');
    writeFileSync(join(repo,'README.md'),'baseline');
    await git.command(repo,'add','README.md');
    await git.command(repo,'commit','-m','baseline');
    const project={id:'supervision',repo,target:'main',checks:[{name:'readme',kind:'test',executable:process.execPath,
      args:['-e',"require('node:assert/strict').equal(require('node:fs').readFileSync('README.md','utf8'),'recovered')"]}]};
    store.registerProject(project);
    assert.deepEqual(store.fenceDrainedRepository(repo,'supervision'),[]);
    assert.deepEqual(store.selectTemporalRoute(repo,'supervision'),[]);
    const draft=store.createIntake(project.id,'Recover one delivery', {project});
    const intake=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,instructions:captureInstructions(state),
      brief:{outcome:caseOutcome('Recover one delivery','README says recovered'),acceptance:['README says recovered'],dependencies:[]}});
    const route=store.temporalRouteForIntake(intake.id);
    const workspace=await git.create(project,randomUUID(),join(root,'workspace'));
    const author={id:randomUUID(),directory:join(root,'author'),cwd:workspace.path,executable:process.execPath,timeoutMs:120_000,
      args:['-e',`const fs=require('node:fs'),cp=require('node:child_process');
        fs.appendFileSync(${JSON.stringify(markers.started)},'one writer');
        const timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(markers.release)}))return;
          clearInterval(timer);fs.writeFileSync('README.md','recovered');cp.execFileSync('git',['add','README.md']);cp.execFileSync('git',['commit','-m','candidate']);
        },100);`]};
    const reviewer={id:randomUUID(),directory:join(root,'reviewer'),cwd:workspace.path,executable:process.execPath,timeoutMs:15_000,
      args:['-e',`const fs=require('node:fs'),cp=require('node:child_process');
        require('node:assert/strict').equal(fs.readFileSync('README.md','utf8'),'recovered');
        console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
          pass:true,findings:[],evidence:['README inspected']}));`]};
    writeFileSync(argsFile,JSON.stringify([author,[],{invocation:reviewer,base:await git.target(project),project,deliver:true,temporalRoute:route}]));

    server=await service(root);
    environment.HERDR_TEMPORAL_ADDRESS=server.address;
    environment.HERDR_TEMPORAL_NAMESPACE=server.namespace;
    const client=new Client({connection:server.connection, namespace: server.namespace});
    goal=await startRoutedGoal(client.workflow,store,intake.id,intake.revision,factoryTaskQueue(route.state),join(root,'goal'));
    const originalRun=store.intake(intake.id).temporalAdmission.runId;
    const cli=(...args)=>execute(process.execPath,[join(runtime,'src','cli.ts'),...args,'--state',state],
      {env:environment,windowsHide:true,timeout:45_000});
    assert.equal(JSON.parse((await cli('run','--intake',intake.id)).stdout).worker,'ready');
    const original=store.runnerOwner(), childFile=join(author.directory,'child.json');
    const child=await until(()=>existsSync(markers.started)&&existsSync(childFile)&&JSON.parse(readFileSync(childFile,'utf8')),
      'A retained native writer did not start');
    assert.equal(processIdentity(child.childPid),child.childIdentity);
    const outcomes=await goal.query('outcomeExecutions');
    const outcome=client.workflow.getHandle(outcomes[0].workflowId);
    await until(async()=>(await outcome.describe()).raw.pendingActivities?.some(item=>
      item.activityType?.name==='executeInvocation'&&item.lastHeartbeatTime),'The writer Activity did not heartbeat');
    assert.equal(stopOwnedProcess(original.pid,original.identity),'stopped');
    assert.equal(processIdentity(child.childPid),child.childIdentity);
    const status=await cli('status','--intake',intake.id);
    // Diagnostics for a runner that still looks alive right after its kill.
    if(!/^No worker is running for this state/m.test(status.stderr))
      assert.fail(status.stderr+JSON.stringify({original,owner:store.runnerOwner(),alive:store.runnerIsAlive(),
        identity:processIdentity(original.pid),events:workerEvents(state).slice(-8)}));
    const recorded=JSON.parse(status.stdout);
    assert.equal(recorded.runId,originalRun);
    assert.equal(recorded.status,'RUNNING');
    if(!exhaust){
      // The worker from the previous release deletes its owner row in finally.
      using database=new DatabaseSync(join(state,'factory.sqlite'));
      assert.equal(database.prepare('DELETE FROM runner_lock WHERE id=1').run().changes,1);
      assert.equal(store.runnerOwner(),undefined);
    }
    if(exhaust)writeFileSync(markers.fail,'fail subsequent workers');

    dashboard=spawn(process.execPath,[join(runtime,'src','dashboard.ts'),'--state',state,'--port','0'],
      {env:environment,windowsHide:true,stdio:['ignore','pipe','inherit']});
    dashboardClosed=once(dashboard,'close');
    let output='';
    dashboard.stdout.on('data',chunk=>{output+=chunk;});
    const address=await until(()=>/http:\/\/127\.0\.0\.1:\d+/.exec(output)?.[0],'The isolated dashboard did not start');
    const banners=async()=>{
      const request=await fetch(address+'/api/dashboard',{signal:AbortSignal.timeout(8_000)});
      return (await request.json()).snapshot?.banners?.join('\n')??'';
    };
    if(exhaust){
      const banner=await until(async()=>{
        const lines=await banners();
        return /restarts are failing/.test(lines)&&lines;
      },'The dashboard never reported exhausted restarts');
      assert.match(banner,/3 attempts.*code 17/);
      assert.match(banner,/Last Factory worker exit/);
      const events=workerEvents(state);
      assert.equal(events.filter(event=>event.event==='restart').length,3);
      const earlyExits=events.filter(event=>event.event==='exit'&&event.code===17);
      assert.equal(earlyExits.length,3);
      for(const exit of earlyExits){
        assert.equal(exit.reason,'exited with code 17, cause unknown');
        assert.match(exit.stderr,/fixture diagnostic before ownership/);
        assert.ok(typeof exit.uptimeMs==='number'&&exit.uptimeMs>0);
      }
      assert.equal(store.runnerIsAlive(),false);
    }else{
      await until(()=>store.runnerIsAlive()&&store.runnerOwner().pid!==original.pid,'The dashboard did not restart the worker');
      await until(()=>workerEvents(state).some(event=>event.event==='invocation-recovery'&&event.invocation===author.id&&event.action==='adopted'),
        'The replacement Worker did not adopt the in-flight invocation');
      assert.equal(processIdentity(child.childPid),child.childIdentity);
      writeFileSync(markers.release,'continue');
      const result=await server.connection.withAbortSignal(t.signal,()=>goal.result());
      assert.deepEqual(result.map(outcome=>outcome.status),['Delivered']);
      assert.equal((await goal.describe()).runId,originalRun);
      assert.equal(readFileSync(markers.started,'utf8'),'one writer');
      assert.equal(readFileSync(join(repo,'README.md'),'utf8'),'recovered');
      assert.ok(workerEvents(state).some(event=>event.event==='exit'&&event.pid===original.pid));
      // Stopping the dashboard before it observes the ending would leave the goal shown as running (suite consistency audit).
      await until(()=>{
        const queue=join(checkWatchQueueLocation(state),'watcher','queue.sqlite');
        if(!existsSync(queue))return true;
        using database=new DatabaseSync(queue,{readOnly:true});
        const document=database.prepare('SELECT document FROM watch_checkpoint WHERE id=1').get()?.document;
        return !document||!JSON.parse(String(document)).active?.includes(intake.id);
      },'The dashboard did not observe the delivered goal end');
    }
    passed=true;
  }finally{
    try{
      if(dashboard){if(dashboard.exitCode===null&&dashboard.signalCode===null)dashboard.kill();await dashboardClosed;}
      if(goal)await server.connection.withDeadline(Date.now()+5_000,()=>goal.cancel()).catch(()=>{});
      if(server){
        const {terminals}=await core('ls','--all');
        for(const terminal of terminals){
          const detail=await core('get',terminal.address);
          // On Windows the dashboard's supervision relaunches the state's own dashboard as a labelled Core terminal (src/dashboard-launch.ts).
          const ownDashboard=!!detail.labels?.['factory-dashboard']&&detail.argv?.includes(state);
          assert.ok(detail.labels?.['factory-state']===state || detail.labels?.['factory-invocation'] || ownDashboard,JSON.stringify(detail));
          // A terminal started with --rm (the dashboard) is gone once it stops.
          const removed=error=>/"kind":"not_found"/.test(String(error?.stderr??error?.message??error));
          const stopped=async()=>{
            try{return (await core('get',terminal.address)).state==='finished';}
            catch(error){if(removed(error))return 'removed';throw error;}
          };
          if(detail.state==='live')await core('kill',terminal.address).catch(error=>{if(!removed(error))throw error;});
          await until(stopped,'An owned terminal did not stop',10_000);
          await core('rm',terminal.address).catch(error=>{if(!removed(error))throw error;});
        }
      }
    }finally{
      try{
        if(server)await execute(environment.HERDR_CORE_PATH,['server','stop'],{env:environment,windowsHide:true,timeout:15_000});
      }finally{
        await server?.close();
        store.close();
        if(passed)rmSync(root,{recursive:true,force:true});
        else console.error('Supervision fixture evidence retained at',root);
      }
    }
  }
});
}
