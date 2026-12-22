import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,watch} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker,Runtime,DefaultLogger} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {ApplicationFailure,Context} from '@temporalio/activity';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {checkEnvironment} from '../../src/checks/check-environment.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {acquireFixtureDispatchSlot,executeFixtureCommand,sharedTemporalService,factoryWorkflows} from './service.mjs';
import {acquireSourceSlot,releaseSourceSlot} from '../../src/temporal/source-slots.mjs';
import {waitForActivityAdmission} from '../../src/temporal/goal-admission.ts';

Runtime.install({logger:new DefaultLogger('WARN')});
const startTemporal=sharedTemporalService();
export const PARALLEL_SOURCE_KINDS=['independent-repair','overlap','single-slot','dependency','pause-restart','cancel','failed-final','competing-goal','competing-slot','competing-dependencies','dependency-admission-failure','post-admission-failure','amend-refreshed','running-check','lost-ack','moved-target'];
/** One scenario; the test files that import this module each register a share of PARALLEL_SOURCE_KINDS, so they can run in parallel. */
export function parallelSourceCase(kind){
test(`independent source delivery: ${kind}`, {skip:herdrCoreSkip,timeout:kind==='competing-dependencies'?300000:180000}, async t=>{
  const root=mkdtempSync(join(process.env.HERDR_TEMPORAL_SCRATCH??tmpdir(),'hf-parallel-source-')),repo=join(root,'repo'),git=new GitDelivery();
  console.log('EVIDENCE',root);
  mkdirSync(repo);await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');
  await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Baseline');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const capacity=['single-slot','competing-slot'].includes(kind)?1:['competing-goal','moved-target'].includes(kind)?3:2;
  const project={id:'parallel',repo,target:'main',concurrency:capacity,checks:[{name:'documentation',kind:'test',executable:process.execPath,
    ...(kind==='running-check'?{runOnIntegration:true}:{}),
    args:['-e',"require('node:assert/strict').equal(require('node:fs').readFileSync('README.md','utf8'),'Baseline')"]}]};
  const base=await git.target(project),id=randomUUID(),prepared=[],deliveries=[],aggregateReviews=[],contenders=new Set();
  const independentRepair=kind==='independent-repair';
  const competingDependencies=kind==='competing-dependencies',rootSlots=new Set(),earlyFinalSlots=new Set();
  const failedPreparation=Promise.withResolvers();
  const lateFailure=kind==='post-admission-failure';
  const failSibling=Promise.withResolvers();
  const competingSlotAdmission=Promise.withResolvers();
  const publicationReturned=Promise.withResolvers();let amendmentDelayed=false,pendingCheckInjected=false,otherPublished=false;
  const publicationAttempts=[];
  let server,native,worker,running,handle,competitor;
  const stopWorker=async()=>{
    if(worker?.getState()==='RUNNING')worker.shutdown();
    await running;
  };
  const starts=key=>existsSync(join(root,key+'.started'));
  async function waitForStarts(...keys){
    const started=Promise.withResolvers();
    const check=()=>{if(keys.every(starts))started.resolve();};
    const cancelled=()=>started.reject(Error('Timed out waiting for fixture start: '+keys.filter(key=>!starts(key)).join(', ')));
    const watcher=watch(root,check).on('error',started.reject);
    try{
      t.signal.throwIfAborted();
      t.signal.addEventListener('abort',cancelled,{once:true});
      check();
      await started.promise;
    }finally{
      watcher.close();
      t.signal.removeEventListener('abort',cancelled);
    }
  }
  t.mock.method(HerdrAdapter.prototype,'checkEnvironment',async()=>checkEnvironment());
  if(kind==='amend-refreshed'||kind==='running-check'){
    const observe=HerdrAdapter.prototype.observe;
    // Install once for the case. A sibling delivery can overlap this observer and finish first.
    t.mock.method(HerdrAdapter.prototype,'observe',async function(handle){
      const observed=await observe.call(this,handle);
      if(observed.state!=='completed')return observed;
      const context=Context.current();
      if(context.info.activityType!=='deliverCandidate')return observed;
      if(kind==='running-check'&&!pendingCheckInjected&&handle.id.endsWith('-check-0-integration')){
        pendingCheckInjected=true;
        return {state:'running'};
      }
      if(kind==='amend-refreshed'&&!amendmentDelayed&&observed.exitCode===0&&handle.id.endsWith('-publication')&&
        context.info.workflowExecution.workflowId===id+'/outcome/second'){
        amendmentDelayed=true;
        publicationReturned.resolve();
        const heartbeat=setInterval(()=>context.heartbeat({delayedPublicationAcknowledgement:true}),1000);
        try{await context.cancelled;}finally{clearInterval(heartbeat);}
      }
      return observed;
    });
  }
  try{
  server=await startTemporal();native=await NativeConnection.connect({address:server.address});
  const connection=server.connection,client=new Client({connection, namespace: server.namespace});
  let writers=0,maximumWriters=0;
  const workflowOptions={connection:native,namespace:server.namespace,taskQueue:id,shutdownForceTime:10_000,...await factoryWorkflows(),
    activities:{...activities,
      acquireDispatchSlot:acquireFixtureDispatchSlot,
      // Keep native Developers and publishers. The canned checks and reviews only need their command receipts.
      executeInvocation:spec=>spec.agent?.role!=='developer'&&
        spec.executable===process.execPath&&spec.args[0]==='-e'?executeFixtureCommand(spec):activities.executeInvocation(spec),
      readGoalPlan:async manifest=>{
        const other=manifest.path==='other-goal';
        const keys=competingDependencies||kind==='dependency-admission-failure'
          ?(other?['other','other-dependent','other-final']:['first','first-dependent','second']):
          other?['other']:['first','second'];
        return keys.map((key,index)=>({key,effect:'change',dependencies:
          key.endsWith('-dependent')||(['competing-dependencies','dependency-admission-failure','dependency','moved-target'].includes(kind)&&index===keys.length-1&&index>0)
            ?[keys[index-1]]:[]}));
      },
      readGoalConcurrency:async()=>capacity,
      acquireGoalSlot:async(_manifest,owner,wait)=>{
        const acquire=async()=>{
          const key=owner.split('/').at(-1);
          if(competingDependencies&&['second','other-final'].includes(key)){
            // Hold final requests outside SQLite until the two real roots own capacity.
            if(rootSlots.size<2)return false;
            if(!existsSync(join(root,'release')))earlyFinalSlots.add(key);
          }
          const {workflowExecution,workflowNamespace:namespace}=Context.current().info;
          const execution={...workflowExecution,address:server.address,namespace};
          const granted=await acquireSourceSlot(project,undefined,owner,undefined,{execution,isLive:async()=>true});
          if(kind==='competing-slot'&&key==='other')competingSlotAdmission.resolve(granted);
          if(granted&&['first','other'].includes(key))rootSlots.add(key);
          return granted;
        };
        return wait?waitForActivityAdmission(acquire):acquire();
      },
      releaseGoalSlot:async(_manifest,owner)=>releaseSourceSlot(project,undefined,owner),
      prepareGoalOutcome:async(_manifest,item,identity)=>{
        if((kind==='dependency-admission-failure'||lateFailure)&&item.key==='first'){
          if(lateFailure)await failSibling.promise;
          failedPreparation.resolve();
          throw ApplicationFailure.nonRetryable('Goal no longer owns the selected Temporal route');
        }
        const workspace=await git.create(project,identity,join(root,item.key));
        const author={id:identity,directory:join(root,item.key+'-dev'),cwd:workspace.path,executable:process.execPath,timeoutMs:60000,
          agent:{role:'developer',name:'Controlled '+item.key,task:'Document '+item.key},
          args:['-e',`const fs=require('node:fs'),cp=require('node:child_process'),input=fs.readFileSync(0,'utf8');
            if(input.includes('Repair attempt'))fs.writeFileSync(${JSON.stringify(join(root,'repair.started'))},process.cwd(),{flag:'wx'});
            else if(input.includes('Accepted assignment amendments'))fs.writeFileSync('amended.md','amended');
            else fs.writeFileSync(${JSON.stringify(join(root,item.key+'.started'))},process.cwd(),{flag:'wx'});
            const release=${independentRepair&&item.key==='first'?
              `input.includes('Repair attempt')?${JSON.stringify(join(root,'release-repair'))}:${JSON.stringify(join(root,'release-first'))}`:
              JSON.stringify(join(root,'release'))};
            const timer=setInterval(()=>{if(!fs.existsSync(release))return;clearInterval(timer);
            ${kind==='failed-final'&&item.key==='second'?'process.exit(1);':''}
            ${independentRepair&&item.key==='first'?`if(input.includes('Repair attempt')){fs.appendFileSync('first.md',' repaired');cp.execFileSync('git',['commit','-am','repair first']);return;}`:''}
            fs.writeFileSync('${item.key}.md','${item.key}');cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m','${item.key}']);},50);`]};
        const verifier={id:identity+'-verifier',directory:join(root,identity+'-verifier'),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
          agent:{role:'verifier',name:'Independent '+item.key,task:'Check '+item.key},
          args:['-e',`const cp=require('node:child_process'),fs=require('node:fs');const content=fs.readFileSync('${item.key}.md','utf8');
            ${independentRepair&&item.key==='first'?`if(content==='first'){
              console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),pass:false,findings:['Repair first.md'],evidence:['Read first.md']}));process.exit(0);
            }`:''}
            require('node:assert/strict').equal(content,${JSON.stringify(independentRepair&&item.key==='first'?'first repaired':item.key)});
            console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),pass:true,findings:[],evidence:['Read ${item.key}.md']}));`]};
        prepared.push({key:item.key,author,base:workspace.base});
        return [author,[],{base:workspace.base,invocation:verifier,project,deliver:true,repair:independentRepair&&item.key==='first'}];
      },
      prepareAggregateGoalReview:async(_manifest,outcomes,identity,unpublished)=>{
        const candidate=unpublished?.candidate??await git.target(project),target=await git.target(project);
        const workspace=await git.create(project,identity,join(root,'aggregate-'+identity),candidate);
        aggregateReviews.push({outcomes,unpublished,target});
        const keys=outcomes.map(item=>item.key);
        const invocation={id:identity,directory:join(root,identity),cwd:workspace.path,executable:process.execPath,args:['-e',
          `const fs=require('node:fs');for(const key of ${JSON.stringify(keys)})require('node:assert/strict').equal(fs.readFileSync(key+'.md','utf8'),${independentRepair?"key==='first'?'first repaired':key":'key'});`]};
        return {invocation,candidate,target,fingerprint:'fixture',outcomes};
      },
      readAggregateGoalReview:async(_manifest,prepared)=>({pass:true,candidate:prepared.candidate,directory:prepared.invocation.directory,findings:[],evidence:['Both files checked by aggregate process']}),
      deliverCandidate:async(...args)=>{
        publicationAttempts.push({owner:args[0].directory,candidate:args[2].verification.candidate,base:args[2].verification.base});
        writers++;maximumWriters=Math.max(maximumWriters,writers);
        try{
          const context=Context.current(),workflowId=context.info.workflowExecution.workflowId;
          const first=id+'/outcome/first',other=id+'-other-goal/outcome/other';
          if(['competing-goal','moved-target'].includes(kind)&&(workflowId===first||workflowId===other)){
            // Reconciliation replaces the author invocation before it can reach publication.
            contenders.add(workflowId);
            const deadline=Date.now()+30_000;
            while(contenders.size<2||kind==='moved-target'&&workflowId===first&&!otherPublished){
              if(Date.now()>=deadline)throw ApplicationFailure.nonRetryable('Competing publication did not reach its barrier');
              context.heartbeat({waitingForCompetingPublication:true});
              await delay(100,undefined,{signal:context.cancellationSignal});
            }
          }
          const result=await activities.deliverCandidate(...args);
          if(workflowId===other&&result.status==='delivered')otherPublished=true;
          deliveries.push({result,owner:args[0].directory,workspace:args[0].cwd,verification:args[2].verification,checks:args[2].checks,
            integrationChecks:args[2].integrationChecks??[],policyHash:args[3]?.policyHash});
          if(kind==='lost-ack'&&result.status==='delivered'&&deliveries.filter(item=>item.result.commit===result.commit).length===1)
            throw Error('Lost publication Activity acknowledgement after successful Git effect');
          return result;
        }
        finally{writers--;}
      },
    }};
  worker=await createFactoryWorker(workflowOptions);running=worker.run();void running.catch(()=>{});
  handle=await client.workflow.start('goalWorkflow',{workflowId:id,taskQueue:id,args:[{path:'fixture',sha256:'fixture'}]});
      try{
        if(lateFailure){
          await waitForStarts('second');
          failSibling.resolve();
          await failedPreparation.promise;
          assert.deepEqual((await handle.query('activeWorkerViews')).children,[id+'/outcome/second']);
          writeFileSync(join(root,'release'),'finish independent outcome');
          const second=await client.workflow.getHandle(id+'/outcome/second').result();
          assert.equal(second.delivery?.status,'delivered');
          assert.equal(await git.target(project),second.delivery.commit);
          await assert.rejects(handle.result(),error=>{
            for(let cause=error;cause;cause=cause.cause)
              if(cause.message==='Goal no longer owns the selected Temporal route')return true;
            return false;
          });
          await Worker.runReplayHistory({workflowBundle:workflowOptions.workflowBundle},await handle.fetchHistory(),id);
          return;
        }
        if(kind==='dependency-admission-failure'){
          await failedPreparation.promise;
          await assert.rejects(connection.withDeadline(Date.now()+10000,()=>handle.result()),error=>{
            for(let cause=error;cause;cause=cause.cause)
              if(cause.message==='Goal no longer owns the selected Temporal route')return true;
            return false;
          });
          assert.deepEqual(prepared,[],'The final author must never start after fatal sibling preparation');
          assert.equal(await git.target(project),base);
          return;
        }
        if(competingDependencies)
          competitor=await client.workflow.start('goalWorkflow',{workflowId:id+'-other-goal',taskQueue:id,args:[{path:'other-goal',sha256:'fixture'}]});
        const serial=['single-slot','competing-slot','dependency','competing-dependencies'].includes(kind);
        // Moved target has two contending goals, but its second author waits
        // for the first outcome so only the intended target move forces rechecks.
        const secondWaits=serial||kind==='moved-target';
        await waitForStarts('first',...(competingDependencies?['other']:secondWaits?[]:['second']));
        if(competingDependencies){
          const {waitingFor}=await handle.query('controlState');
          assert.deepEqual(waitingFor.find(item=>item.outcome==='first-dependent'),{
            outcome:'first-dependent',kind:'dependency',prerequisites:[{key:'first',workflowId:id+'/outcome/first'}],
          });
        }
        if(secondWaits)assert.equal(starts('second'),false,'The dependent or single-slot Developer must wait');
        else assert.notEqual(readFileSync(join(root,'first.started'),'utf8'),readFileSync(join(root,'second.started'),'utf8'));
        if(kind==='dependency')assert.deepEqual((await handle.query('controlState')).waitingFor,[{
          outcome:'second',kind:'aggregate',prerequisites:[{key:'first',workflowId:id+'/outcome/first'}],
        }]);
        if(kind==='cancel'){
          await handle.cancel();await assert.rejects(handle.result(),/cancel/i);
          assert.equal(await git.target(project),base);assert.equal(deliveries.length,0);
          competitor=await client.workflow.start('goalWorkflow',{workflowId:id+'-after-cancel',taskQueue:id,args:[{path:'other-goal',sha256:'fixture'}]});
          await waitForStarts('other');
          await competitor.cancel();await assert.rejects(competitor.result(),/cancel/i);
          const adapter=new HerdrAdapter();
          for(const {author}of prepared)assert.notEqual((await adapter.observe(await adapter.find(author))).state,'running');
          writeFileSync(join(root,'proof.json'),JSON.stringify({kind,base,prepared,cancelled:true}));
          const history=await handle.fetchHistory();
          writeFileSync(join(root,'history.json'),JSON.stringify(history));
          await Worker.runReplayHistory({workflowBundle:workflowOptions.workflowBundle},history,id);
          return;
        }
        if(kind==='pause-restart')await handle.executeUpdate('setAssignmentPaused',{args:[{paused:true,expectedRevision:0}]});
        if(['competing-goal','competing-slot','moved-target'].includes(kind)){
          competitor=await client.workflow.start('goalWorkflow',{workflowId:id+'-other-goal',taskQueue:id,
            args:[{path:'other-goal',sha256:'fixture'}]});
          if(kind==='competing-slot'){
            assert.equal(await competingSlotAdmission.promise,false,'The competing goal must wait for the occupied project slot');
            assert.equal(starts('other'),false,'One configured project slot must cover both real goals');
          }
        }
        if(independentRepair){
          writeFileSync(join(root,'release-first'),'release first author');
          await waitForStarts('repair');
          assert.equal(await git.target(project),base);
        }
        writeFileSync(join(root,'release'),'release');
        if(independentRepair){
          const second=client.workflow.getHandle(id+'/outcome/second');
          const reviewDeadline=Date.now()+20000;
          let history;
          do{
            history=await second.fetchHistory();
            if(history.events.some(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='reviewCandidate'))break;
            await delay(200);
          }while(Date.now()<reviewDeadline);
          writeFileSync(join(root,'second-before-repair-release.json'),JSON.stringify(history));
          assert.ok(history.events.some(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='reviewCandidate'),
            'Independent second candidate must reach review while first repair is active');
          const delivered=await second.result();
          assert.equal(delivered.verification?.pass,true);
          assert.equal(delivered.delivery?.status,'delivered');
          assert.equal(await git.target(project),delivered.delivery.commit);
          assert.equal(readFileSync(join(repo,'second.md'),'utf8'),'second');
          assert.equal(existsSync(join(repo,'first.md')),false);
          const receiptDeadline=Date.now()+5000;
          let receipts;
          do{
            receipts=await handle.query('outcomeReceipts');
            if(receipts.length)break;
            await delay(100);
          }while(Date.now()<receiptDeadline);
          assert.deepEqual(receipts.map(receipt=>receipt.key),['second']);
          assert.equal(aggregateReviews.length,0);
          assert.equal((await handle.query('controlState')).waitingFor,undefined);
          writeFileSync(join(root,'release-repair'),'release first repair');
        }
        if(kind==='amend-refreshed'){
          const second=client.workflow.getHandle(id+'/outcome/second');
          await Promise.race([publicationReturned.promise,second.result().then(result=>{
            assert.fail('Second outcome settled before its publication was held: '+JSON.stringify(result.delivery??result.verification??result));
          })]);
          await second.executeUpdate('amendAssignment',
            {args:[{instruction:'Add amended.md after reconciling the completed publication',expectedRevision:0}]});
        }
        if(kind==='pause-restart'){
          const deadline=Date.now()+20000;
          while((await handle.query('controlState')).phase!=='Paused'&&Date.now()<deadline)await delay(100);
          assert.equal((await handle.query('controlState')).phase,'Paused');
          worker.shutdown();await running;
          assert.equal(deliveries.length,0,'A paused goal cannot publish');
          worker=await createFactoryWorker(workflowOptions);running=worker.run();void running.catch(()=>{});
          assert.equal((await handle.query('controlState')).phase,'Paused','Restart preserves explicit pause');
          await handle.executeUpdate('setAssignmentPaused',{args:[{paused:false,expectedRevision:1}]});
        }
        const result=await handle.result();
        if(kind==='failed-final'){
          assert.deepEqual(result.outcomes.map(item=>item.status),['Delivered','Blocked']);assert.equal(result.aggregate.pass,false);
          assert.equal(deliveries.filter(item=>item.result.status==='delivered').length,1);
          writeFileSync(join(root,'proof.json'),JSON.stringify({kind,base,prepared,deliveries,result}));
          return;
        }
        assert.deepEqual(result.outcomes.map(item=>item.status),Array(competingDependencies?3:2).fill('Delivered'));assert.equal(result.aggregate.pass,true);
        if(kind==='dependency'){
          const [aggregate]=aggregateReviews;
          assert.equal(aggregate.unpublished.key,'second');
          assert.deepEqual(aggregate.outcomes.map(({key,status})=>[key,status]),[['first','Delivered'],['second','Verified']]);
          assert.equal(aggregate.target,aggregate.outcomes[0].candidate);
        }
        if(independentRepair)assert.equal(aggregateReviews[0].unpublished,undefined);
        const competitorResult=competitor?await competitor.result():undefined;
        writeFileSync(join(root,'proof.json'),JSON.stringify({kind,base,prepared,deliveries,result,competitorResult},null,2));
        if(competingDependencies){
          assert.deepEqual([...earlyFinalSlots],[],'Finals must stay out of the shared queue while their dependent siblings cannot acquire a slot');
          assert.deepEqual(competitorResult.outcomes.map(item=>item.status),Array(3).fill('Delivered'));
          assert.equal(competitorResult.aggregate.pass,true);
        }else if(competitor)assert.equal(competitorResult[0].status,'Delivered');
        if(serial&&!competingDependencies)assert.equal(maximumWriters,1);
        const successful=deliveries.filter(item=>item.result.status==='delivered');
        const publishers=[...new Map(publicationAttempts.map(item=>[item.owner,item])).values()].filter(item=>existsSync(join(item.owner+'-publication','result.json')));
        const commits=[...new Set(publishers.map(item=>item.candidate))];assert.equal(commits.length,competingDependencies?6:competitor||kind==='amend-refreshed'?3:2);
        for(const item of publishers){
          const receipt=JSON.parse(readFileSync(join(item.owner+'-publication','stdout.log'),'utf8'));
          assert.equal(receipt.candidate,item.candidate);assert.equal(receipt.base,item.base);
        }
        const publications=publishers.map(item=>({
          start:Date.parse(JSON.parse(readFileSync(join(item.owner+'-publication','started.json'),'utf8')).startedAt),
          end:Date.parse(JSON.parse(readFileSync(join(item.owner+'-publication','result.json'),'utf8')).completedAt),
        })).sort((a,b)=>a.start-b.start);
        for(let index=1;index<publications.length;index++)assert.ok(publications[index].start>=publications[index-1].end,'Actual native Git publishers must never overlap');
        if(kind==='competing-goal'){assert.ok(maximumWriters>1,'Competing goals must reach publication concurrently');assert.ok(deliveries.some(item=>['busy','moved'].includes(item.result.status)));}
        for(const item of successful){assert.equal(item.policyHash,item.result.policyHash);assert.equal(item.verification.base,item.result.base);}
        if(kind==='moved-target')assert.ok(deliveries.some(item=>item.workspace===join(root,'first')&&item.result.status==='moved'));
        for(const moved of deliveries.filter(item=>item.result.status==='moved')){
          const refreshed=successful.find(item=>item.workspace===moved.workspace);
          assert.ok(refreshed);assert.notEqual(refreshed.verification.directory,moved.verification.directory);
          // A reconciled candidate's checks may run at integration only: a fresh check run, on the new base, is what matters.
          const fresh=refreshed.checks[0]??refreshed.integrationChecks[0];
          assert.ok(fresh,'the reconciled candidate was checked again');
          assert.notEqual(fresh.invocation,(moved.checks[0]??moved.integrationChecks[0])?.invocation);assert.equal(fresh.base,refreshed.verification.base);
          assert.notEqual(refreshed.verification.base,moved.verification.base);
        }
        const reflog=(await git.command(repo,'reflog','show','--format=%H','refs/heads/main')).split('\n');
        for(const commit of commits)assert.equal(reflog.filter(value=>value===commit).length,1,'Lost acknowledgement must not duplicate a target update');
        const final=deliveries.at(-1);assert.notEqual(final.verification.base,base);
        assert.ok(final.checks.every(check=>check.base===final.verification.base&&check.candidate===final.verification.candidate));
        assert.equal(await git.target(project),final.verification.candidate);
        for(const commit of commits)await git.command(repo,'merge-base','--is-ancestor',commit,final.verification.candidate);
        if(competitor)assert.equal(readFileSync(join(repo,'other.md'),'utf8'),'other');
        if(kind==='amend-refreshed')assert.equal(readFileSync(join(repo,'amended.md'),'utf8'),'amended');
        if(kind==='running-check')assert.equal(pendingCheckInjected,true,'Publication observed and retried a running integration check');
        writeFileSync(join(root,'proof.json'),JSON.stringify({kind,base,prepared,deliveries,aggregateReviews,publicationAttempts,publishers,
          maximumConcurrentDeliveryActivities:maximumWriters,result,competitorResult},null,2));
        const history=await handle.fetchHistory();
        if(kind==='dependency'){
          const firstCompleted=history.events.findIndex(event=>event.childWorkflowExecutionCompletedEventAttributes?.workflowExecution?.workflowId===id+'/outcome/first');
          const secondStarted=history.events.findIndex(event=>event.startChildWorkflowExecutionInitiatedEventAttributes?.workflowId===id+'/outcome/second');
          assert.ok(firstCompleted>=0&&firstCompleted<secondStarted,'The dependent Developer must wait for the first outcome to complete');
        }
        writeFileSync(join(root,'history.json'),JSON.stringify(history));
        await Worker.runReplayHistory({workflowBundle:workflowOptions.workflowBundle},history,id);
      }catch(error){
        failSibling.resolve();
        writeFileSync(join(root,'release'),'cleanup');
        await connection.withDeadline(Date.now()+5_000,()=>
          Promise.allSettled([handle?.cancel(),competitor?.cancel()]));
        throw error;
      }
  }finally{
    try{await stopWorker();}
    finally{await native?.close();}
  }
});
}
