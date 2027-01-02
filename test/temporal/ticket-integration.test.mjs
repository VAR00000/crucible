import '../require-harness.ts';
import {caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import {Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {defaultPayloadConverter} from '@temporalio/common';
import {NativeConnection} from '@temporalio/worker';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {assignmentFingerprint} from '../../src/work/assignment-fingerprint.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter,readInvocationResult} from '../../src/agents/herdr.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {temporalPublicationProcess} from '../../src/state/repository-ownership.ts';
import {FactoryStore} from '../../src/store.ts';
import {inspectTemporalGoalReports,requestTemporalRecheck} from '../../src/work/temporal-assignment-status.ts';
import {ensureTemporalRoute} from '../../src/project/temporal-route.ts';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {openTickets} from '../../src/work/tickets.ts';
import {captureGoalManifest} from '../../src/temporal/goal-preparation.ts';
import {acquireSourceSlot} from '../../src/temporal/source-slots.mjs';
import {waitForActivityAdmission} from '../../src/temporal/goal-admission.ts';
import {integrationRunMs} from '../../src/temporal/ticket-integration.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import * as activities from '../../src/temporal/activities.mjs';
import {reservePublication} from '../../src/temporal/publication-ownership.mjs';
import {fakeTrackerTools} from '../fake-tracker.ts';
import {acquireFixtureDispatchSlot,executeFixtureCommand,factoryWorkflows,privateTemporalService,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();
const firstWave=['alpha','beta','gamma'];
const files=['implementation.txt','tests.txt'];
const fixtureGit=String.raw`
  const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
  const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const files=${JSON.stringify(files)};
`;

const cases={merge:'three overlapping tickets deliver in one integration round',
  dirty:'a dirty target holds the verified joint candidate past the integration deadline',
  collision:'an untracked collision holds the verified joint candidate until Re-check',
  reject:'a rejected integration returns each verified ticket to its delivery path',
  'lost-ack':'a settlement timeout and a lost final reply cannot repeat a landed publication',
  'resumed-publication':'settlement recovers the merge published under a resumed invocation',
  'external-publication':'a merge of the group that somebody else published is verified again for each ticket',
  'lossy-publication':'work that a merge by somebody else lost is not delivered until it is back on the target',
  pause:'a dashboard pause after offers excludes that ticket from joint publication',
  resume:'a ticket paused during collection can offer again after resume and get a reply',
  cancel:'a ticket cancelled during joint verification is excluded from delivery',
  'refused-close':'a ticket the tracker refuses to close after delivery says why in the worker log'};

async function eventually(read,message,budget=15_000,signal){
  const deadline=Date.now()+budget;
  do{
    signal?.throwIfAborted();
    const observed=await read();
    if(observed)return observed;
    await delay(50,undefined,{signal});
  }while(Date.now()<deadline);
  assert.fail(typeof message==='function'?message():message);
}

async function waitAtFixtureGate(spec,gate){
  const context=Context.current();
  const heartbeat=()=>context.heartbeat({invocation:spec.id,directory:spec.directory});
  heartbeat();
  const timer=setInterval(heartbeat,1000);
  try{await Promise.race([gate,context.cancelled]);}
  finally{clearInterval(timer);}
}

const testTimeoutMs=120_000;
for(const [mode,name] of Object.entries(cases))test(name,
  {timeout:testTimeoutMs},async t=>{
  if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
  const fail=mode==='reject';
  const blockedPath=mode==='dirty'?files[0]:mode==='collision'?'joint-addition.txt':undefined;
  const external=mode==='external-publication'||mode==='lossy-publication',separate=fail||external;
  const recovering=external||['lost-ack','resumed-publication'].includes(mode);
  const keys=mode==='pause'||mode==='cancel'?['alpha','gamma']:mode==='resume'||blockedPath?firstWave.slice(0,2):firstWave;
  const authorsStarted=new Set(),draftsReady=Promise.withResolvers();
  const root=mkdtempSync(join(tmpdir(),'hf-int-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');
  await command('config','user.name','Fixture');await command('config','user.email','fixture@example.invalid');
  for(const file of files)writeFileSync(join(repo,file),'baseline\n');
  await command('add','.');await command('commit','-m','base');
  const checkedFiles=mode==='merge'||mode==='refused-close'||fail||recovering?files:files.slice(0,1);
  const checks=checkedFiles.map((file,index)=>({name:file,kind:'test',tier:index?'full':'fast',executable:process.execPath,args:['-e',
    `const fs=require('node:fs'),assert=require('node:assert/strict');assert.match(fs.readFileSync(${JSON.stringify(file)},'utf8'),/^baseline/m);`]}));
  const project={id:'overlap',repo,target:'main',concurrency:3,cleanChecks:false,checks,maxRepairRounds:4,
    tracker:{type:'github',repo:'acme/widgets'}};
  const tracker=fakeTrackerTools(root);
  for(const key of ['GH_EXECUTABLE','FAKE_TRACKER_LOG']){
    const previous=process.env[key];process.env[key]=tracker.env[key];
    t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
  }
  if(mode==='refused-close'){
    process.env.FAKE_TRACKER_REJECT_CLOSE='https://github.com/acme/widgets/issues/43';
    t.after(()=>delete process.env.FAKE_TRACKER_REJECT_CLOSE);
  }
  mkdirSync(join(root,'state'));
  const store=new FactoryStore(join(root,'state','factory.sqlite'));
  t.after(()=>store.close());
  ensureTemporalRoute(store,project);
  const acceptance=keys.map(key=>'Keep '+key+' in the implementation and its tests');
  const brief={outcome:'Deliver the behaviors',acceptance,dependencies:[]};
  const intake=store.createIntake(project.id,brief.outcome,{project,brief});
  const plan=keys.map((key,index)=>({key,outcome:caseOutcome('Implement '+key,acceptance[index]),acceptance:[acceptance[index]],covers:[index],dependencies:[]}));
  store.updateIntake(intake.id,intake.revision,{brief,plan,ready:true,pending:false,instructions:captureInstructions(root)});
  const {tickets}=await openTickets(store,intake.id);
  assert.equal(tickets.filter(binding=>binding.ticket).length,keys.length);
  const manifest=await captureGoalManifest(store,intake.id,store.intake(intake.id).revision,join(root,'goal'));
  const route=store.temporalRouteForIntake(intake.id);
  const base=await git.target(project),id=randomUUID();
  const integrations=[],publications=[],repairs=[],checksOnMerge=[];
  let blocked;
  let publishedCommit,settlementAttempts=0;
  let preparing=false,verifyingJoint=false;
  const prepareAllowed=Promise.withResolvers(),jointVerifyAllowed=Promise.withResolvers();
  const sourceVerifier=new Map(),verifyAllowed=Promise.withResolvers();
  const jointVerifiers=new Set();
  const role=(spec,script)=>({id:spec.id,directory:spec.directory,cwd:spec.cwd,stdin:spec.stdin,
    executable:process.execPath,timeoutMs:15000,args:['-e',fixtureGit+script]});
  const verdict=(pass,evidence,followUps=[])=>`console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:${pass},findings:${pass}?[]:['Merged behavior was lost'],
    criteria:[{met:${pass},note:'Inspected both files'}],evidence:[${JSON.stringify(evidence)}],followUps:${JSON.stringify(followUps)}}));`;
  const submitted="console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),summary:'Submitted the fixture',evidence:['Checked the files']}));";
  const loop=`for(const file of files)assert.ok(fs.readFileSync(file,'utf8').split(/\\r?\\n/).includes`;
  const authorKey=new Map();
  const publicationScript=fileURLToPath(new URL('../../src/temporal/publication-worker.mjs',import.meta.url));
  t.mock.method(HerdrAdapter.prototype,'find',async()=>undefined);
  t.mock.method(HerdrAdapter.prototype,'observe',async handle=>readInvocationResult(handle));
  t.mock.method(HerdrAdapter.prototype,'stop',async()=>{});
  t.mock.method(HerdrAdapter.prototype,'launch',async(spec,beforeStart)=>{
    assert.equal(spec.executable,process.execPath);
    assert.equal(spec.args[0],publicationScript);
    await beforeStart?.();
    const script=`process.argv[2]=${JSON.stringify(spec.args[1])};import(${JSON.stringify(pathToFileURL(publicationScript).href)}).catch(e=>{console.error(e);process.exitCode=1;});`;
    await executeFixtureCommand({...spec,args:['-e',script]});
    writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
    return {id:spec.id,directory:spec.directory,address:'fixture'};
  });
  const server=mode==='dirty'?await privateTemporalService(root,{persistent:false,timeSkipping:true}):await startTemporal();
  if(mode==='dirty')t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});
  t.after(()=>connection.close());
  const interceptor=mode==='lost-ack'?'integration-timeout':mode==='dirty'?'integration-time-skip':undefined;
  const interceptors=interceptor?[fileURLToPath(new URL(`../fixtures/temporal/${interceptor}.mjs`,import.meta.url))]:[];
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(interceptors),activities:{...activities,
    acquireDispatchSlot:acquireFixtureDispatchSlot,
    acquireGoalSlot:async(_manifest,owner,wait)=>{
      const {info,cancellationSignal:signal}=Context.current();
      const execution={...info.workflowExecution,address:server.address,namespace:info.workflowNamespace};
      const acquire=()=>acquireSourceSlot(project,route,owner,undefined,{execution,signal,isLive:async()=>true});
      return wait?waitForActivityAdmission(acquire):acquire();
    },
    prepareGoalOutcome:async(...args)=>{
      const [author,children,review]=await activities.prepareGoalOutcome(...args),key=args[1].key;
      authorKey.set(author.id,key);
      sourceVerifier.set(review.invocation.id,key);
      return [role(author,String.raw`const key=${JSON.stringify(key)};
        const repairing=fs.readFileSync(0,'utf8').includes('Repair attempt');
        if(repairing&&fs.existsSync(git('rev-parse','--git-path','MERGE_HEAD'))){
          for(const file of files){
            const lines=[...git('show','HEAD:'+file).split('\n'),...git('show','MERGE_HEAD:'+file).split('\n')];
            fs.writeFileSync(file,[...new Set(lines)].sort().join('\n')+'\n');
          }
        }else for(const file of files)fs.appendFileSync(file,key+'\n');
        git('add','--',...files);git('commit','-m',key);${submitted}`),children,
      {...review,invocation:role(review.invocation,`${mode==='lossy-publication'?`const kept=files.every(file=>fs.readFileSync(file,'utf8').split(/\\r?\\n/).includes(${JSON.stringify(key)}));`:
        `const kept=true;${loop}(${JSON.stringify(key)}));`}${verdict('kept',key,[{kind:'wrong-result',note:'Wrong in '+key}])}`)}];
    },
    prepareGoalIntegration:async(...args)=>{
      if(mode==='pause'&&!integrations.length){
        preparing=true;
        await prepareAllowed.promise;
      }
      const prepared=await activities.prepareGoalIntegration(...args);
      if('finding' in prepared)return prepared;
      const [author,children,review]=prepared.args;
      const commits=Object.fromEntries(review.integrationMembers.map(({key,candidate})=>[key,candidate]));
      const members=Object.keys(commits);
      if(mode==='merge'||mode==='reject')assert.deepEqual(members,keys);
      assert.deepEqual(prepared.files,files);
      assert.deepEqual(prepared.conflicts,files);
      for(const {acceptance:criteria} of review.integrationMembers)for(const criterion of criteria)assert.ok(author.stdin.includes(criterion));
      integrations.push({commits,review:review.invocation.directory,worktree:author.cwd});
      jointVerifiers.add(review.invocation.id);
      return {...prepared,args:[role(author,String.raw`
        const members=${JSON.stringify(members)};
        for(const [index,key] of members.entries()){
          const patch=fs.readFileSync(require('node:path').join(${JSON.stringify(author.directory)},'ticket-'+(index+1)+'.diff'),'utf8');
          assert.ok(patch.includes('+'+key));
        }
        for(const file of files){
          assert.ok(fs.readFileSync(file,'utf8').includes('<<<<<<<'));
          fs.writeFileSync(file,[...git('show','HEAD:'+file).split('\n'),...members,''].join('\n'));
        }
        const added=${mode==='collision'}?['joint-addition.txt']:[];
        for(const file of added)fs.writeFileSync(file,'verified addition');
        git('add','--',...files,...added);git('commit','-m','Resolve ticket integration');${submitted}`),children,
      {...review,invocation:role(review.invocation,`
        const patch=fs.readFileSync(${JSON.stringify(join(review.invocation.directory,'resolutions.diff'))},'utf8');
        for(const file of files)assert.ok(patch.includes(file));
        for(const key of ${JSON.stringify(members)})${loop}(key));${verdict(!fail,'merge resolutions',[{kind:'wrong-result',note:'Wrong in the merge'}])}`)}]};
    },
    executeInvocation:async spec=>{
      const key=authorKey.get(spec.id);
      if(key){
        authorsStarted.add(key);
        if(authorsStarted.size===keys.length)draftsReady.resolve();
        await waitAtFixtureGate(spec,draftsReady.promise);
      }
      if(mode==='resume'&&['beta','gamma'].includes(sourceVerifier.get(spec.id)))await waitAtFixtureGate(spec,verifyAllowed.promise);
      if(mode==='cancel'&&jointVerifiers.has(spec.id)&&integrations.length===1){
        verifyingJoint=true;
        await waitAtFixtureGate(spec,jointVerifyAllowed.promise);
      }
      if(spec.stdin?.includes('Repair attempt'))repairs.push(spec.id);
      if(spec.checkName&&integrations.some(item=>item.worktree===spec.cwd))checksOnMerge.push(spec.checkName);
      return executeFixtureCommand(spec);
    },
    deliverCandidate:async(...args)=>{
      const [,review,outcome,policy]=args,group=review.integrationGroup;
      if(group&&blockedPath&&!blocked){
        writeFileSync(join(repo,blockedPath),'owner change');
        blocked={candidate:outcome.verification.candidate};
      }
      if(group&&mode==='resumed-publication'){
        const resumed={id:randomUUID(),directory:join(root,'resumed')};
        const candidate=outcome.verification.candidate;
        const common=await command('rev-parse','--path-format=absolute','--git-common-dir');
        using lock=new DatabaseSync(join(common,'herdr-factory-owner.sqlite'));
        lock.exec('BEGIN IMMEDIATE');
        reservePublication(lock,{state:resumed.directory,owner:{pid:process.pid,identity:processIdentity(process.pid)},
          effect:{kind:'temporal-delivery',invocation:resumed.id,candidate,base,publication:temporalPublicationProcess(resumed)},
          integration:{...group,policyHash:policy.policyHash}},route);
        await git.publish(project,candidate,base);
        lock.exec('COMMIT');
        publishedCommit=candidate;
        await command('commit','--allow-empty','-m','Target advanced after the interrupted publication');
        return {status:'unavailable',finding:'The resumed publisher lost its completion.'};
      }
      if(group&&external){
        // The lossy merge has every ticket's commit as a parent and the work of the first ticket only.
        const candidate=outcome.verification.candidate;
        const tree=await command('rev-parse',(mode==='lossy-publication'?review.integrationMembers[0].candidate:candidate)+'^{tree}');
        const parents=[base,...review.integrationMembers.map(member=>member.candidate).reverse()];
        publishedCommit=await command('commit-tree',tree,...parents.flatMap(parent=>['-p',parent]),'-m','An independent merge');
        assert.notEqual(publishedCommit,candidate);
        await git.publish(project,publishedCommit,base);
        return {status:'unavailable',finding:'A different publisher advanced the target.'};
      }
      const result=await activities.deliverCandidate(...args);
      if(result.status==='delivered'){
        publications.push({...result,members:review.integrationMembers?.map(member=>member.key)});
        if(group&&mode==='lost-ack'){
          publishedCommit=result.commit;
          return {status:'unavailable',finding:'Simulated lost Activity completion after observed Git publication'};
        }
      }
      return result;
    },
    settleIntegrationPublication:async(...args)=>{
      if(mode==='lost-ack'&&++settlementAttempts===1){
        await delay(2500);
        throw Error('Simulated dropped settlement attempt');
      }
      return activities.settleIntegrationPublication(...args);
    },
    prepareAggregateGoalReview:async(_manifest,outcomes,identity)=>{
      const candidate=await git.target(project);
      if(mode==='merge')assert.deepEqual(outcomes.map(item=>item.deliveredCommit),keys.map(()=>candidate));
      const invocation=role({id:identity,directory:join(root,identity),cwd:repo},'');
      return {invocation,candidate,target:candidate,fingerprint:'fixture'};
    },
    readAggregateGoalReview:async(_manifest,prepared,directory)=>({pass:true,candidate:prepared.candidate,directory,findings:[],evidence:['Reviewed the aggregate']}),
  }});
  const client=new Client({connection:server.connection, namespace: server.namespace});
  const args=[manifest],fingerprint=assignmentFingerprint(args);
  const admission={revision:store.intake(intake.id).revision,address:server.address,namespace:server.namespace,taskQueue:id,
    workflowType:'goalWorkflow',fingerprint};
  const workflowId=blockedPath?store.recordTemporalAdmission(intake.id,admission).workflowId:id;
  const result=await worker.runUntil(async()=>{
    if(blockedPath)assert.ok(store.claimTemporalStart(intake.id,workflowId));
    const goal=await client.workflow.start('goalWorkflow',{workflowId,taskQueue:id,args,memo:{assignmentFingerprint:fingerprint}});
    if(blockedPath)store.recordTemporalAdmission(intake.id,admission,goal.firstExecutionRunId);
    const outcome=key=>client.workflow.getHandle(`${workflowId}/outcome/${key}`);
    const signals=async(name,key)=>(await goal.fetchHistory()).events.filter(event=>{
      const signal=event.workflowExecutionSignaledEventAttributes;
      return signal?.signalName===name&&defaultPayloadConverter.fromPayload(signal.input.payloads[0]).key===key;
    }).length;
    try{
      if(mode==='pause'){
        await eventually(()=>preparing,'the group did not reach preparation',30_000);
        const gamma=outcome('gamma');
        const receipt=await gamma.executeUpdate('setAssignmentPaused',{args:[{paused:true,expectedRevision:0}]});
        assert.equal(receipt.pausedByUser,true);
        prepareAllowed.resolve();
        await eventually(async()=>{
          const receipts=await goal.query('outcomeReceipts');
          return receipts.some(receipt=>receipt.key!=='gamma'&&receipt.status==='Delivered');
        },'no unpaused ticket delivered');
        assert.equal((await gamma.query('controlState')).phase,'Paused');
        assert.doesNotMatch(await command('show','main:'+files[0]),/^gamma$/m);
        assert.equal(store.tickets(intake.id).find(binding=>binding.outcome==='gamma').settlement,undefined);
        await gamma.executeUpdate('setAssignmentPaused',{args:[{paused:false,expectedRevision:receipt.controlRevision}]});
      }
      if(mode==='resume'){
        const alpha=outcome('alpha');
        await eventually(()=>signals('offerTicketIntegration','alpha'),'alpha did not offer its candidate',30_000);
        await alpha.signal('pause');
        await eventually(async()=>(await alpha.query('controlState')).phase==='Paused','alpha did not pause');
        await eventually(()=>signals('withdrawTicketIntegration','alpha'),'the offer was not withdrawn');
        await alpha.signal('resume');
        await eventually(async()=>await signals('offerTicketIntegration','alpha')>=2,'the resumed ticket did not offer again');
        verifyAllowed.resolve();
      }
      if(mode==='cancel'){
        await eventually(()=>verifyingJoint,'the group did not reach verification',30_000);
        const gamma=outcome('gamma');
        await gamma.cancel();
        await assert.rejects(gamma.result(),{name:'WorkflowFailedError'});
        jointVerifyAllowed.resolve();
      }
      if(blockedPath){
        const {candidate}=await eventually(()=>blocked,'joint publication did not reach delivery',35_000);
        const openHold=(previousId)=>eventually(async()=>{
          const {aggregateHold}=await inspectTemporalGoalReports(store,intake.id,server.address,'dashboard');
          return aggregateHold?.cause.kind==='joint-publication'&&aggregateHold.id!==previousId?aggregateHold:undefined;
        },'the joint publication did not open a hold');
        let hold=await openHold();
        assert.ok(hold.reason.includes(JSON.stringify(blockedPath)));
        assert.equal(await git.target(project),base);
        assert.deepEqual(publications,[]);
        const recheck=id=>requestTemporalRecheck(store,intake.id,server.address,undefined,id);
        if(mode==='collision'){
          const previousId=hold.id;
          // Naming one of its tickets reaches the joint hold too, instead of saying that the work goes on.
          assert.equal((await requestTemporalRecheck(store,intake.id,server.address,keys[0])).status,'recheck-requested');
          hold=await openHold(previousId);
          assert.ok(hold.reason.includes(JSON.stringify(blockedPath)));
          assert.equal((await recheck(previousId)).status,'not-applicable');
          assert.equal(await git.target(project),base);
        }
        if(mode==='dirty'){
          const {children}=await goal.query('activeWorkerViews');
          const joint=children.find(child=>child.startsWith(workflowId+'/integration/'));
          assert.ok(joint);
          await eventually(async()=>{
            const reports=await Promise.all(keys.map(key=>outcome(key).query('workflowReports')));
            return reports.every(({ticketIntegration})=>ticketIntegration?.workflowId===joint&&!ticketIntegration.deadlineAt);
          },'the participating tickets did not suspend their integration deadlines');
          const events=(await goal.fetchHistory()).events;
          const timer=events.find(event=>Number(event.timerStartedEventAttributes?.startToFireTimeout?.seconds)===integrationRunMs/1000);
          assert.ok(timer&&events.some(event=>String(event.timerCanceledEventAttributes?.startedEventId)===String(timer.eventId)),
            'the goal did not cancel its integration deadline during the hold');
          const {workflowService}=server.connection,namespace=server.namespace;
          await server.connection.withDeadline(Date.now()+15_000,async()=>{
            // Temporal skips the child clocks while the parent waits for their results.
            for(const id of [joint,...keys.map(key=>outcome(key).workflowId)]){
              const workflowExecution={workflowId:id},handle=client.workflow.getHandle(id);
              await handle.signal('fixtureAdvanceClock');
              await eventually(async()=>(await handle.fetchHistory()).events.some(event=>
                Number(event.timerStartedEventAttributes?.startToFireTimeout?.seconds)===35*60),`no clock timer for ${id}`);
              await workflowService.updateWorkflowExecutionOptions({namespace,workflowExecution,
                workflowExecutionOptions:{timeSkippingConfig:{enabled:true,fastForwardConfig:{id:randomUUID(),duration:{seconds:36*60}}}},
                updateMask:{paths:['time_skipping_config']}});
              const elapsed=await eventually(()=>handle.query('fixtureElapsed'),`clock did not advance for ${id}`,4000);
              assert.ok(elapsed>=35*60_000,`${id} advanced only ${elapsed} ms`);
              await workflowService.updateWorkflowExecutionOptions({namespace,workflowExecution,
                workflowExecutionOptions:{timeSkippingConfig:{enabled:false}},updateMask:{paths:['time_skipping_config']}});
            }
          });
          assert.equal((await openHold()).id,hold.id);
          writeFileSync(join(repo,blockedPath),'baseline\n');
        }
        else unlinkSync(join(repo,blockedPath));
        assert.equal((await recheck(mode==='collision'?undefined:hold.id)).status,'recheck-requested');
        await eventually(()=>publications.some(item=>item.commit===candidate),'the verified joint candidate did not publish');
      }
      return await server.connection.withDeadline(Date.now()+75_000,()=>goal.result());
    }
    catch(error){await goal.cancel();throw error;}
    finally{prepareAllowed.resolve();verifyAllowed.resolve();jointVerifyAllowed.resolve();}
  });
  const deliveredKeys=keys.filter(key=>mode!=='cancel'||key!=='gamma');
  assert.deepEqual(result.outcomes.map(({key,status})=>[key,status]),keys.map(key=>[key,deliveredKeys.includes(key)?'Delivered':'Blocked']));
  const head=await git.target(project);
  const deliveredCommit=external?undefined:publishedCommit??head;
  for(const file of files)assert.deepEqual((await command('show',head+':'+file)).split(/\r?\n/).sort(),[...deliveredKeys,'baseline'].sort());
  if(mode==='cancel'){
    assert.ok(publications.every(item=>!item.members?.includes('gamma')));
    return;
  }
  if(mode==='pause'||mode==='resume')return;
  assert.equal(integrations.length,1,'one joint integration attempt');
  assert.equal(publications.length,separate?3:recovering&&mode!=='lost-ack'?0:1,'tickets publish individually only when Crucible did not land the group');
  assert.equal(result.aggregate.pass,true);
  if(!fail){
    if(mode==='lossy-publication')assert.ok(repairs.length>=2,'the tickets whose work was lost are repaired');
    else assert.deepEqual(repairs,[]);
    assert.deepEqual([...new Set(checksOnMerge)].sort(),checkedFiles);
    if(publications.length&&!external)assert.equal(publications[0].base,base);
    for(const commit of Object.values(integrations[0].commits))assert.equal(await git.hasCommitAncestor(repo,commit,head),true);
  }
  const reviewed=new Map();
  for(const receipt of result.outcomes){
    const child=client.workflow.getHandle(receipt.workflowId);
    const outcome=await child.result();
    assert.equal(outcome.ticketIntegration.state,separate?'fallback':'delivered');
    if(fail)assert.match(outcome.ticketIntegration.reason,/Merged behavior was lost/);
    else if(external){
      // What each ticket's own review passed is what the ticket delivered, on top of the merge.
      assert.equal(outcome.delivery.commit,outcome.verification.candidate);
      reviewed.set(receipt.key,outcome.delivery.commit);
      assert.equal(await git.hasCommitAncestor(repo,publishedCommit,outcome.delivery.commit),true);
    }else{
      assert.equal(outcome.verification.candidate,integrations[0].commits[receipt.key]);
      assert.equal(outcome.delivery.commit,deliveredCommit);
      assert.notEqual(outcome.verification.directory,integrations[0].review);
      assert.equal(receipt.verifiedCandidate,outcome.verification.candidate);
      assert.equal(receipt.deliveredCommit,deliveredCommit);
    }
  }
  const closeCalls=()=>tracker.calls().filter(call=>call.args[1]==='close');
  // Why a ticket stayed open: what its settlement kept and what the worker logged (#1278).
  const workerLog=join(dirname(route.state),'worker.log');
  const refusals=()=>existsSync(workerLog)?readFileSync(workerLog,'utf8').split('\n').filter(line=>line.includes('ticket-not-closed')):[];
  const closeEvidence=()=>{
    return [...store.tickets(intake.id).filter(binding=>!binding.settlement?.closed).map(binding=>binding.outcome+': '+JSON.stringify(
      binding.settlement?{outcome:binding.settlement.outcome,pending:binding.settlement.pending,error:binding.settlement.error}:'no settlement')),
    ...refusals()].join('\n');
  };
  if(mode==='refused-close'){
    const [line]=await eventually(()=>refusals().length&&refusals(),()=>'The refused close was not logged.\n'+closeEvidence(),30_000,t.signal);
    assert.match(line,/"outcome":"gamma".*HTTP 422: close rejected/);
    return;
  }
  let open=keys;
  const bindings=await eventually(()=>{
    const observed=store.tickets(intake.id);
    open=keys.filter(key=>!observed.some(binding=>binding.outcome===key&&binding.settlement?.closed));
    return open.length===0&&closeCalls().length>=keys.length?observed:undefined;
  },()=>`Ticket settlement incomplete. Still open: ${open.join(', ')||'none'}. Tracker closes: ${closeCalls().length}/${keys.length}.\n${closeEvidence()}`,testTimeoutMs/2,t.signal);
  assert.equal(bindings.filter(binding=>binding.settlement?.outcome==='Delivered').length,keys.length);
  assert.equal(closeCalls().length,keys.length);
  // A ticket closed because of the outside merge would name that merge.
  if(external)for(const binding of bindings)assert.equal(binding.settlement.commit,reviewed.get(binding.outcome));
  if(!separate)for(const binding of bindings){
    assert.equal(binding.settlement.commit,deliveredCommit);
    assert.equal(binding.settlement.verifiedCandidate,integrations[0].commits[binding.outcome]);
  }
  // #1146: what each review noted, and once what the review of their merge noted, reaches the goal and the closing comments.
  if(mode==='merge'){
    assert.deepEqual(result.outcomes.flatMap(receipt=>receipt.followUps??[]).sort(),[...keys.map(key=>'Wrong in '+key),'Wrong in the merge']);
    const comments=JSON.stringify(tracker.calls());
    for(const note of [...keys.map(key=>'Wrong in '+key),'Wrong in the merge'])assert.ok(comments.includes('- '+note),note+' is in a closing comment');
  }
  if(recovering){
    assert.ok(publishedCommit);
    const reflog=(await command('reflog','show','--format=%H','refs/heads/main')).split(/\r?\n/);
    assert.equal(reflog.filter(commit=>commit===publishedCommit).length,1);
    if(mode==='lost-ack'){
      assert.equal(settlementAttempts,2);
      const goal=client.workflow.getHandle(id),history=await goal.fetchHistory();
      const first=history.events.find(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='settleIntegrationPublication');
      assert.ok(first&&history.events.some(event=>String(event.activityTaskTimedOutEventAttributes?.scheduledEventId)===String(first.eventId)),
        'The first settlement must time out before recovery');
      const withdrawals=history.events.filter(event=>event.workflowExecutionSignaledEventAttributes?.signalName==='withdrawTicketIntegration');
      assert.ok(withdrawals.some(event=>defaultPayloadConverter.fromPayload(event.workflowExecutionSignaledEventAttributes.input.payloads[0]).key==='alpha'));
    }
  }
});
