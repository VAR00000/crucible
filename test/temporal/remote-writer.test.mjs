import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fakeTrackerTools} from '../fake-tracker.ts';
import {Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {checkEnvironment} from '../../src/checks/check-environment.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {loadProject} from '../../src/project/project.ts';
import {FactoryStore} from '../../src/store.ts';
import {invocationTimeouts} from '../../src/platform/timeouts.ts';
import {hashSuperagentToken,superagentDefaults} from '../../src/superagent/superagent-queue.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {admitDispatch,dispatchKind,releaseDispatch} from '../../src/temporal/dispatch-slots.mjs';
import * as activities from '../../src/temporal/activities.mjs';
import {readRemoteWriterRequests,WatchQueue} from '../../src/superagent/watch-queue.ts';
import {remoteWriterPatchFile} from '../../src/agents/remote-writer.ts';
import {storeRemoteWriterPatch} from '../../src/agents/remote-writer-cli.ts';
import {acquireFixtureDispatchSlot,executeFixtureCommand,factoryWorkflows,service} from './service.mjs';
import {stop,until,worker} from './recovery-worker.mjs';

const git=new GitDelivery();

test('hosted Developer turns reuse Temporal dispatch and verification',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-remote-turn-'));
  const state=join(root,'state'),repo=join(root,'repo'),bare=join(root,'private.git');
  for(const path of [state,repo,bare])mkdirSync(path);
  new FactoryStore(join(state,'factory.sqlite')).close();
  const queue=new WatchQueue(state,{busyMs:2000,autoOwnerWake:false});
  let server,connection;
  t.after(async()=>{
    try{try{await connection?.close();}finally{await server?.close();}}
    finally{
      queue.close();
      rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  });
  const actor={name:'remote-fixture-chat'},token='sa_'+'a'.repeat(43);
  const connect=()=>{
    queue.installSuperagent({...superagentDefaults,name:actor.name,credential:'test',tokenHash:hashSuperagentToken(token),tool:'claude'});
    queue.connectSuperagentChat(actor,'fixture-superagent');
  };
  connect();
  const {env,calls}=fakeTrackerTools(root);
  for(const [key,value] of Object.entries({HERDR_TEMPORAL_FACTORY_STATE:state,GH_EXECUTABLE:env.GH_EXECUTABLE,
    FAKE_TRACKER_LOG:env.FAKE_TRACKER_LOG,FAKE_GH_VISIBILITY:'private',FAKE_TRACKER_FAIL:''})){
    const previous=process.env[key];
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
    process.env[key]=value;
  }
  const order=join(root,'order.txt'),config=join(root,'crucible.json');
  const checks=[{name:'read candidate',executable:process.execPath,args:['-e',
    `const fs=require('node:fs'); if(fs.readFileSync('change.txt','utf8')!=='cloud')process.exit(1); fs.appendFileSync(${JSON.stringify(order)},'check\\n');`]}];
  const settings={id:'fixture',repo,target:'main',checks,tracker:{type:'github',repo:'acme/tickets'}};
  writeFileSync(config,JSON.stringify(settings));
  assert.equal(loadProject(config,undefined,state).remoteWriters,undefined);
  writeFileSync(config,JSON.stringify({...settings,remoteWriters:{enabled:true}}));
  assert.deepEqual(loadProject(config,undefined,state).remoteWriters,{enabled:true,maxConcurrent:4});
  writeFileSync(config,JSON.stringify({...settings,remoteWriters:{enabled:true,maxConcurrent:1}}));
  const project=loadProject(config,undefined,state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(project);}finally{store.close();}
  await git.command(bare,'init','--bare','-b','main');
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Hosted Developer fixture');
  await git.command(repo,'config','user.email','fixture@example.invalid');
  await git.command(repo,'commit','--allow-empty','-m','baseline');
  await git.command(repo,'remote','add','origin',bare);
  await git.command(repo,'push','origin','main');
  const ssh=join(root,'fake-ssh.cjs'),transfers=join(root,'transfers.log'),rejectPush=join(root,'reject-push'),noCommits=join(root,'no-commits.git');
  const login='git'+'@github.com';
  writeFileSync(ssh,`
    const fs=require('node:fs'),{spawnSync}=require('node:child_process');
    const match=/^(git-receive-pack|git-upload-pack) '\\/acme\\/widgets[.]git'$/.exec(process.argv.at(-1));
    if(!match||!process.argv.slice(2,-1).includes(${JSON.stringify(login)}))process.exit(2);
    fs.appendFileSync(${JSON.stringify(transfers)},match[1]+'\\n');
    if(match[1]==='git-receive-pack'&&fs.existsSync(${JSON.stringify(rejectPush)})){
      process.stderr.write('Fixture refused push');process.exit(1);
    }
    const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
    process.exit(spawnSync('git',['-c','core.longpaths=true',match[1].slice(4),'.'],
      {cwd:fs.existsSync(${JSON.stringify(noCommits)})?${JSON.stringify(noCommits)}:${JSON.stringify(bare)},env,stdio:'inherit'}).status??2);
  `);
  const quote=path=>'"'+path.replaceAll('\\','/')+'"';
  await git.command(repo,'config','core.sshCommand',quote(process.execPath)+' '+quote(ssh));
  await git.command(repo,'config','ssh.variant','simple');
  await git.command(repo,'config','protocol.http.allow','never');
  await git.command(repo,'config','protocol.https.allow','never');
  await git.command(repo,'remote','set-url','--push','origin',`ssh://${login}/acme/widgets.git`);
  const base=await git.command(repo,'rev-parse','HEAD');
  server=await service(root);
  connection=await NativeConnection.connect({address:server.address});
  const client=new Client({connection:server.connection,namespace:server.namespace});
  const taskQueue=randomUUID(),bundle=await factoryWorkflows(),local=[];
  t.mock.method(HerdrAdapter.prototype,'checkEnvironment',async()=>checkEnvironment());
  const observations=new Map();
  t.mock.method(HerdrAdapter.prototype,'launch',async(spec,beforeStart)=>{
    assert.equal(spec.agent?.role,'developer');
    const {workflowId}=Context.current().info.workflowExecution;
    local.push({name:spec.agent.name,kind:await dispatchKind(spec.cwd,`${workflowId}/${spec.id}`)});
    await beforeStart?.();
    observations.set(spec.id,await executeFixtureCommand(spec));
    return {id:spec.id,directory:spec.directory,address:'fixture:'+spec.id};
  });
  t.mock.method(HerdrAdapter.prototype,'observe',async handle=>observations.get(handle.id));
  const make=async(name,enabled=true,review=false,runner,more={})=>{
    const id=randomUUID(),workspace=await git.create(project,id,join(root,'work-'+name),base);
    const author={id,directory:join(root,'dev-'+name),cwd:workspace.path,executable:process.execPath,args:['-e',''],
      stdin:'Commit there and never push. Read C:/local/instruction-bundle.\n\nAssignment:\n'+JSON.stringify({
        role:'developer',outcome:'Implement the fixture ticket.',architecture:{invariants:[{index:1,rule:'**Money is cents.** Never a float.'}],
          titles:{'docs/invariants/cloud.md':['CLOUD-001 **Output is text.**']}},acceptance:['The fixture contains cloud output.'],
        checkScheduler:['serialized-check-cli.ts'],recoveryReader:'recovery-evidence-cli.ts',artifactDirectory:'C:/local/artifacts',
      })+"\n\nBefore returning the role's JSON result",timeoutMs:name==='timeout'?8_000:name==='late-finish'?250:invocationTimeouts(project).developer,
      mvpGit:{branch:workspace.branch,base},agent:{role:'developer',name},
      ...(enabled?{remoteWriter:{project:project.id,goal:name,ticket:`fixture/${name}`,ticketLabel:name,
        maxConcurrent:project.remoteWriters.maxConcurrent,checks:['npm test','npm run check'],...(runner?{runner}:{}),
        ...(runner==='codex'?{codexEnvironment:'env-fixture'}:{}),
        ...(name==='privacy-error'?{}:{tracker:project.tracker}),...more}}:{})};
    const verifier={id:randomUUID(),directory:join(root,'verify-'+name),cwd:workspace.path,executable:process.execPath,
      args:['-e',`const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
      assert.equal(fs.readFileSync('change.txt','utf8'),'cloud');
      fs.appendFileSync(${JSON.stringify(order)},'verifier\\n');
      const candidate=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
      console.log(JSON.stringify({candidate,pass:true,evidence:['read committed source'],findings:[]}));`]};
    const args=review?[author,[],{base,project,invocation:verifier}]:[author];
    return {author,workspace,start:()=>client.workflow.start('invocationProof',{args,workflowId:id,taskQueue})};
  };
  const requests=goal=>readRemoteWriterRequests(state,{goal});
  const awaitRequest=async goal=>{
    await until(()=>requests(goal).length===1);
    return requests(goal)[0];
  };
  const start=(request)=>queue.reportRemoteWriter(request.id,{state:'started',sessionId:'cloud-'+request.goal,
    sessionUrl:'https://192.0.2.1/session/'+request.goal},actor);
  const cloudCommit=async request=>{
    const cloud=join(root,'cloud-'+request.goal);
    await git.command(root,'clone','-b',request.runBranch,bare,cloud);
    writeFileSync(join(cloud,'change.txt'),'cloud');
    await git.command(cloud,'add','change.txt');
    await git.command(cloud,'-c','user.name=Cloud fixture','-c','user.email=cloud@example.invalid','commit','-m','Write ticket');
    return cloud;
  };
  const finish=async request=>{
    const cloud=await cloudCommit(request);
    await git.command(cloud,'push','origin','refs/heads/'+request.runBranch);
    queue.reportRemoteWriter(request.id,{state:'finished',commit:await git.command(cloud,'rev-parse','HEAD')},actor);
  };

  const restarted=await make('restart',true,true);
  const first=await worker(t,root,server.address,taskQueue,'first-writer',false,'remote-writer-fixture');
  let replacement;
  try{
    const handle=await restarted.start();
    const started=start(await awaitRequest('restart'));
    assert.match(started.brief,/Implement the fixture ticket/);
    assert.match(started.brief,/The fixture contains cloud output/);
    assert.match(started.brief,/\n- \*\*Money is cents\.\*\* Never a float\.\ndocs\/invariants\/cloud\.md has the full text of these, which bind only part of the code:\n- CLOUD-001 \*\*Output is text\.\*\*\n/);
    assert.match(started.brief,/\nnpm test\nnpm run check/);
    assert.doesNotMatch(started.brief,/never push|C:\/local|checkScheduler|serialized-check|recovery-evidence/);
    await until(async()=>{
      const pending=(await handle.describe()).raw.pendingActivities?.find(item=>item.activityType?.name==='executeInvocation');
      return pending?.heartbeatDetails?.payloads?.some(payload=>{
        const details=JSON.parse(Buffer.from(payload.data).toString());
        return details.remoteWriter?.requestId===started.id&&details.remoteWriter?.sessionId===started.sessionId;
      });
    });
    assert.equal(await dispatchKind(repo,`${restarted.author.id}/${restarted.author.id}`),'remote');
    assert.match(await git.command(bare,'show',`refs/heads/${started.runBranch}:.claude/settings.json`),/PreToolUse/);
    assert.equal(await git.command(bare,'rev-parse',`refs/heads/${started.runBranch}^`),base);
    await stop(first);

    let reattached;
    replacement=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...bundle,
      maxHeartbeatThrottleInterval:'1 second',activities:{...activities,acquireDispatchSlot:acquireFixtureDispatchSlot,
        executeInvocation:async(spec,cost)=>{
          const context=Context.current();
          if(spec.agent?.role==='developer'){
            if(spec.id===restarted.author.id)reattached={attempt:context.info.attempt,details:context.info.heartbeatDetails};
            if(spec.agent.name==='disconnect-after-slot'&&await dispatchKind(spec.cwd,`${context.info.workflowExecution.workflowId}/${spec.id}`)==='remote')
              queue.removeSuperagent(actor.name);
            return activities.executeInvocation(spec,cost);
          }
          return executeFixtureCommand(spec);
        }}});
    await replacement.runUntil(async()=>{
      await until(()=>reattached);
      assert.ok(reattached.attempt>=2);
      assert.deepEqual(reattached.details.remoteWriter,{requestId:started.id,sessionId:started.sessionId});
      assert.deepEqual(requests('restart'),[started]);

      const localSlot={repo,owner:'local-fixture/agent',ticket:'local-ticket',kind:'agent',
        parallelism:{maxParallelTickets:1},sample:{cores:4,totalMemory:16*1024**3,freeMemory:10*1024**3,cpu:0.2,at:Date.now()},
        stale:()=>{throw Error('Local admission must not inspect remote workflows');}};
      try{assert.equal((await admitDispatch(localSlot)).admitted,true);}
      finally{await releaseDispatch(localSlot);}
      const full=await (await make('full')).start();
      assert.equal((await full.result()).exitCode,0);
      assert.deepEqual(requests('full'),[]);
      await finish(started);
      const result=await handle.result();
      assert.equal(result.exitCode,0);
      assert.equal(result.verification?.pass,true,JSON.stringify(result));
      assert.equal(await git.command(restarted.workspace.path,'rev-parse','HEAD^'),base);
      assert.equal(await git.command(bare,'rev-parse','main'),base);
      assert.equal(await git.command(bare,'branch','--list',started.runBranch),'');
      assert.match(readFileSync(order,'utf8'),/^check\r?\nverifier\r?\n/);
      assert.equal(requests('restart').length,1);
      assert.deepEqual(calls().at(0)?.args,['api','repos/acme/widgets','--hostname','github.com','--method','GET']);

      // Copilot returns its pull request branch; Codex cloud returns a diff (#782).
      const copilot=await (await make('copilot',true,false,'copilot')).start();
      const copilotRequest=start(await awaitRequest('copilot'));
      assert.equal(copilotRequest.runner,'copilot');
      assert.match(copilotRequest.brief,/pull request branch/);
      assert.match(await git.command(bare,'show',`refs/heads/${copilotRequest.runBranch}:.github/hooks/crucible-guard.json`),/preToolUse/);
      const copilotCloud=await cloudCommit(copilotRequest);
      await git.command(copilotCloud,'switch','-c','copilot/fix-fixture');
      await git.command(copilotCloud,'push','origin','copilot/fix-fixture');
      queue.reportRemoteWriter(copilotRequest.id,{state:'finished',branch:'copilot/fix-fixture'},actor);
      assert.equal((await copilot.result()).exitCode,0);
      assert.equal(await git.command(bare,'for-each-ref','--format=%(refname)','refs/heads/copilot','refs/heads/crucible'),'');
      const codex=await (await make('codex',true,false,'codex')).start();
      const codexRequest=start(await awaitRequest('codex'));
      assert.deepEqual([codexRequest.runner,codexRequest.codexEnvironment],['codex','env-fixture']);
      assert.match(codexRequest.brief,/git add -A.*git diff --cached --binary/);
      const codexCloud=await cloudCommit(codexRequest);
      const message=join(root,'codex-message.md');
      writeFileSync(message,'Done.\n\n```diff\n'+await git.command(codexCloud,'diff','--binary','HEAD^','HEAD')+'\n```\n');
      const {sha256}=storeRemoteWriterPatch(state,codexRequest.id,message);
      queue.reportRemoteWriter(codexRequest.id,{state:'finished',patchSha256:sha256},actor);
      assert.equal((await codex.result()).exitCode,0);
      assert.equal(await git.command(bare,'branch','--list',codexRequest.runBranch),'');
      assert.equal(existsSync(remoteWriterPatchFile(state,codexRequest.id)),false);

      const disabled=await (await make('disabled',false)).start();
      assert.equal((await disabled.result()).exitCode,0);
      assert.deepEqual(requests('disabled'),[]);

      for(const mode of ['failed','missing','cancel','timeout']){
        const fixture=await make(mode);
        const pending=await fixture.start();
        const request=start(await awaitRequest(mode));
        if(mode==='cancel'||mode==='timeout'){
          const cloud=await cloudCommit(request);
          if(mode==='cancel'){
            await pending.cancel();
            await assert.rejects(pending.result(),/cancel/i);
          }else{
            const outcome=await pending.result();
            assert.equal(outcome.exitCode,1);
            assert.match(outcome.failure,/exceeded its invocation deadline/);
          }
          assert.equal(requests(mode)[0].state,'cancelled');
          const notice=queue.reserveChatSend(actor.name,Date.now(),1_000);
          assert.equal(notice.session,'fixture-superagent');
          assert.equal(notice.event.kind,'remote-writer-cancelled');
          assert.equal(notice.event.relatedEvent,request.id);
          assert.equal(notice.event.remoteWriterSession,request.sessionId);
          queue.settleChatSend(notice,undefined,0);
          assert.equal(await git.command(bare,'branch','--list',request.runBranch),'');
          await git.command(cloud,'push','origin','refs/heads/'+request.runBranch);
          assert.throws(()=>queue.reportRemoteWriter(request.id,{state:'finished'},actor),/cancelled/);
          assert.equal(await git.command(fixture.workspace.path,'rev-parse','HEAD'),base);
          await git.command(bare,'branch','-D',request.runBranch);
        }else{
          if(mode==='missing')await git.command(bare,'branch','-D',request.runBranch);
          queue.reportRemoteWriter(request.id,mode==='failed'?{state:'failed',reason:'Cloud fixture failed'}:{state:'finished'},actor);
          const outcome=await pending.result();
          assert.equal(outcome.exitCode,1);
          assert.match(outcome.failure,mode==='failed'?/Cloud fixture failed/:/result intake failed.*remote ref/s);
        }
        assert.equal(await git.command(bare,'branch','--list',request.runBranch),'');
      }

      const late=await make('late-finish');
      const report=Promise.withResolvers();
      const requestWriter=WatchQueue.prototype.requestRemoteWriter;
      const enqueueLate=t.mock.method(WatchQueue.prototype,'requestRemoteWriter',function(input){
        const request=requestWriter.call(this,input);
        const started=start(request);
        const deadline=Date.parse(request.createdAt)+late.author.timeoutMs;
        // Run inside the first poll sleep. Synchronous fixture Git keeps the push and report in the same timer turn.
        setTimeout(()=>{
          try{
            const cloud=join(root,'cloud-late-finish');
            const runGit=(cwd,...args)=>execFileSync('git',['-c','core.longpaths=true',...args],{cwd,encoding:'utf8',windowsHide:true}).trim();
            assert.ok(Date.now()>=deadline);
            runGit(root,'clone','-b',request.runBranch,bare,cloud);
            writeFileSync(join(cloud,'change.txt'),'late cloud result');
            runGit(cloud,'add','change.txt');
            runGit(cloud,'-c','user.name=Cloud fixture','-c','user.email=cloud@example.invalid','commit','-m','Late result');
            runGit(cloud,'push','origin','refs/heads/'+request.runBranch);
            const commit=runGit(cloud,'rev-parse','HEAD');
            report.resolve(queue.reportRemoteWriter(request.id,{state:'finished',commit},actor));
          }catch(error){report.reject(error);}
        },Math.max(1,deadline-Date.now()+1));
        return started;
      });
      const lateTurn=await late.start();
      const [lateResult,finishedLate]=await Promise.all([lateTurn.result(),report.promise]);
      enqueueLate.mock.restore();
      assert.equal(lateResult.exitCode,1);
      assert.match(lateResult.failure,/exceeded its invocation deadline/);
      const expired=requests('late-finish')[0];
      assert.equal(expired.state,'cancelled');
      assert.equal(expired.reason,lateResult.failure);
      const lateNotice=queue.reserveChatSend(actor.name,Date.now(),1_000);
      assert.equal(lateNotice?.event.kind,'remote-writer-cancelled');
      assert.equal(lateNotice.event.relatedEvent,finishedLate.id);
      assert.equal(lateNotice.event.remoteWriterSession,finishedLate.sessionId);
      queue.settleChatSend(lateNotice,undefined,0);
      assert.equal(await git.command(late.workspace.path,'rev-parse','HEAD'),base);
      assert.equal(await git.command(bare,'branch','--list',finishedLate.runBranch),'');

      const noSession=await (await make('no-session')).start();
      const requested=await awaitRequest('no-session');
      const setupFailure='max_tokens: Claude refused to create a hosted session';
      queue.reportRemoteWriter(requested.id,{state:'failed',reason:setupFailure},actor);
      assert.deepEqual(requests('no-session').map(item=>[item.state,item.reason,item.sessionId]),[['failed',setupFailure,undefined]]);
      const failed=await noSession.result();
      assert.equal(failed.exitCode,1);
      assert.equal(failed.failure,setupFailure);
      assert.equal(failed.failureCode,'REMOTE_WRITER_SESSION_CREATION_FAILED');
      assert.equal(await git.command(bare,'branch','--list',requested.runBranch),'');

      const assertLocal=async(name,reason,{noPush=true,more}={})=>{
        const before=readFileSync(transfers,'utf8');
        const {author,start}=await make(name,true,false,undefined,more);
        const handle=await start();
        const outcome=await handle.result();
        assert.equal(outcome.exitCode,0,JSON.stringify(outcome));
        assert.match(outcome.remoteWriterFallback,reason);
        assert.deepEqual(requests(name),[]);
        assert.equal(await dispatchKind(repo,`${author.id}/${author.id}`),undefined);
        if(noPush)assert.equal(readFileSync(transfers,'utf8'),before);
        assert.equal(await git.command(bare,'branch','--list','crucible/run/*'),'');
      };
      for(const visibility of ['public','internal','unknown']){
        process.env.FAKE_GH_VISIBILITY=visibility;
        await assertLocal(visibility,new RegExp(visibility==='unknown'?'visibility is unknown':visibility));
      }
      process.env.FAKE_GH_VISIBILITY='private';
      process.env.FAKE_TRACKER_FAIL='Fixture tracker unavailable';
      await assertLocal('privacy-error',/Fixture tracker unavailable/);
      process.env.FAKE_TRACKER_FAIL='';
      // Azure Repos: the clouds open GitHub repositories only, so the work goes through a private one there and origin gets nothing.
      const origin=await git.command(repo,'remote','get-url','--push','origin');
      await git.command(repo,'remote','set-url','--push','origin','https://dev.azure.com/acme/shop/_git/web');
      const tracker={type:'azure-devops',organization:'https://dev.azure.com/acme',project:'shop'};
      await assertLocal('azure-origin',/not on GitHub.*remoteWriters\.repository/,{more:{tracker}});
      const more={tracker,repository:`ssh://${login}/acme/widgets.git`};
      process.env.FAKE_GH_VISIBILITY='public';
      await assertLocal('azure-public-exchange',/must be private/,{more});
      process.env.FAKE_GH_VISIBILITY='private';
      mkdirSync(noCommits);
      await git.command(noCommits,'init','--bare','-b','main');
      await assertLocal('azure-empty-exchange',/remoteWriters\.repository is empty/,{noPush:false,more});
      rmSync(noCommits,{recursive:true});
      const exchange=await make('azure-exchange',true,false,undefined,more);
      const exchanged=await exchange.start();
      const handed=await awaitRequest('azure-exchange');
      assert.equal(handed.repositoryUrl,'https://github.com/acme/widgets.git');
      start(handed);
      await finish(handed);
      const delivered=await exchanged.result();
      assert.equal(delivered.exitCode,0,JSON.stringify(delivered));
      assert.equal(readFileSync(join(exchange.workspace.path,'change.txt'),'utf8'),'cloud');
      assert.equal(await git.command(bare,'branch','--list',handed.runBranch),'');
      await git.command(repo,'remote','set-url','--push','origin',origin);
      await assertLocal('disconnect-after-slot',/connected superagent chat/);
      connect();
      const requestRemoteWriter=WatchQueue.prototype.requestRemoteWriter;
      const enqueue=t.mock.method(WatchQueue.prototype,'requestRemoteWriter',function(input){
        if(input.goal==='disconnect-before-request')queue.removeSuperagent(actor.name);
        return requestRemoteWriter.call(this,input);
      });
      await assertLocal('disconnect-before-request',/connected superagent chat/,{noPush:false});
      enqueue.mock.restore();
      connect();
      writeFileSync(rejectPush,'reject');
      await assertLocal('push-error',/Fixture refused push/,{noPush:false});
      rmSync(rejectPush);
      queue.removeSuperagent(actor.name);
      await assertLocal('disconnected',/connected superagent chat/);
      assert.deepEqual(local,['full','disabled','public','internal','unknown','privacy-error','azure-origin','azure-public-exchange','azure-empty-exchange','disconnect-after-slot',
        'disconnect-before-request','push-error','disconnected'].map(name=>({name,kind:'agent'})));
    });
  }finally{await stop(first);}
});
