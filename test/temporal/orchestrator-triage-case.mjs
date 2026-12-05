import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {bundleWorkflowCode,NativeConnection} from '@temporalio/worker';
import {fileURLToPath} from 'node:url';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/git.ts';
import {exclusiveCheckKey} from '../../src/project.ts';
import {FactoryStore} from '../../src/store.ts';
import {settleObservedDelivery} from '../../src/tickets.ts';
import {ensureTemporalRoute} from '../../src/temporal-route.ts';
import {assignmentFingerprint} from '../../src/temporal/assignment-client.ts';
import {applyBackendRebind,recordBackendRebind} from '../../src/backend-rebind.ts';
import {resolveNarrowingRounds} from '../../src/backend-config.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {fakeTrackerTools} from '../fake-tracker.ts';
import {acquireFixtureDispatchSlot,executeFixtureCommand,factoryWorkflows,privateCheckRuntime,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

// The roles print deterministic answers. The production readers validate them against a real Git worktree and ledger.
export const mechanism='boundary: Feed pubDate parsing';
export const acceptance=['capture_feed requests a release for every dated item inside the window','Invariant 13: when in doubt, the item is not available'];
export const ruling={decision:'rule',title:'One accepted pubDate format',mechanism,conservative:true,
  rule:'Accept only RFC 1123 with a four-digit year and a numeric offset after collapsing whitespace; every other form is UNDATED with a reason.',
  readingPoint:'One function publication_instant(item) is the only place the feed date is read.',
  test:'A generated test through capture_feed: valid shapes dated, every mutated field undated.',
  verifier:'A finding must show a release request for text outside the format or a refused item whose text matches it.',
  narrows:'what counts as a dated item, in the direction of invariant 13 and ADR 0002',
  nowRejected:['two-digit years','named zones'],nowAccepted:[],acceptanceLinesTouched:[],invariantsTouched:[],
  verifierScope:'Judges the pubDate class by the one accepted format.',
  scope:{test:{domain:'Publication dates',predicate:'RFC 1123 syntax with a four-digit year and numeric offset after collapsing whitespace'},outOfScope:'Other date formats are undated.',risk:'ordinary'},
  changesPublicBehavior:false,problemSummary:'Publication dates still use inconsistent formats.',proposalSummary:'Use one date format with a numeric offset.'};
export const invariant='External access has two host classes. The public reader uses only the release host.';
export const noConflict={verdict:'no-conflict',permitsForbidden:'no',bounded:'yes',changesPublicBehavior:'no',settles:'yes',conflicts:[],
  citations:[invariant],cases:[{finding:'F1',decided:'The reader reports the observed date as undated.'},{finding:'F2',decided:'The reader reports the next unsupported format as undated.'}]};

export const fixtureTriageCommands={executeCheck:executeFixtureCommand,prepareResume:invocation=>{
  // The controlled Node role exited without leaving a Core terminal to reconcile.
  assert.equal(invocation.executable,process.execPath);
  assert.equal(invocation.args[0],'-e');
  return {};
}};

/** Runs one ticket until it gets the expected rule or owner answer. */
export async function triageScenario(t,{decision=ruling,review=noConflict,passWhen='Settled by Orchestrator (conservative)',
  triageScript,drive,contradict=false,undefinedTerm=false,developerAsks=false,boundRoles=false,
  ticketOutcome='Capture Feed releases inside the window',ticketAcceptance=acceptance,
  term='dated item',finding='A new pubDate corner is accepted',className=mechanism,roundFindings,oversizedAdr=false,missingRules,
  autoApply=true,upgrade=false,exclusiveFull=false,trackedGoal=false,narrowingRounds,bindRemainder=activities.bindSplitRemainder,
  recordDecision=activities.recordTicketDecision,prepareResume=activities.prepareResume,executeCheck=activities.executeInvocation,
  seedTicket,passingCriteria,patchActivationCallback,contributionFinding,unchangedDuringRepair=false,
  environmentalCheck=false,recordRejection=activities.recordFindingsRejection,maxRepairRounds=5,
  checkTimeoutMs,sharedChecksRunning=activities.sharedChecksRunning,changedFailedCheckInputs=activities.changedFailedCheckInputs}={}){
  const root=mkdtempSync(join(tmpdir(),'hf-triage-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'feed.py'),'# parser');
  writeFileSync(join(repo,'ARCHITECTURE.md'),`# Architecture\n\n${'Implementation notes. '.repeat(450)}\n\n## Invariants\n\n10. **${invariant}**\n`);
  if(oversizedAdr){
    mkdirSync(join(repo,'docs','adr'),{recursive:true});
    writeFileSync(join(repo,'docs','adr','oversized.md'),Buffer.alloc(8*1024*1024+1,65));
  }
  await command('add','.');await command('commit','-m','base');
  const project={id:'triage',repo,target:'main',checks:[{name:exclusiveFull?'full':'unit',kind:'test',executable:process.execPath,
    args:['-e',environmentalCheck?`if (!require('node:fs').existsSync(${JSON.stringify(join(root,'environment-ready'))})) {
      console.error(${JSON.stringify(typeof environmentalCheck==='string'?environmentalCheck:'port is busy')}); process.exit(17);
    }`:''],
    ...(environmentalCheck?{tier:'full'}:{}),
    ...(checkTimeoutMs?{timeoutMs:checkTimeoutMs}:{}),
    ...(exclusiveFull?{tier:'full',exclusive:true}:{})}],maxRepairRounds,
    ...(autoApply===null?{}:{triage:{autoApply,...(narrowingRounds===undefined?{}:{narrowingRounds})}}),
    ...(trackedGoal?{tracker:{type:'github',repo:'acme/widgets'}}:{}),...(missingRules?{architecture:{rules:missingRules}}:{})};
  const tracker=trackedGoal?fakeTrackerTools(root):undefined;
  if(tracker)for(const key of ['GH_EXECUTABLE','FAKE_TRACKER_LOG']){
    const previous=process.env[key];
    process.env[key]=tracker.env[key];
    t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
  }
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const inputs=join(root,'developer-inputs.jsonl'),verifierInputs=join(root,'verifier-inputs.jsonl');
  const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:120000});
  const author=role('developer',`const input=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(inputs)},JSON.stringify(input)+'\\n');
    if(${developerAsks}&&input.includes('Repair attempt')&&!input.includes('Settled by Orchestrator')){
      console.log(JSON.stringify({rulingRequest:{class:${JSON.stringify(className)},term:${JSON.stringify(term)},inputClass:'dates with uncertain zone or year format'}}));
      process.exit(0);
    }
    if(!${unchangedDuringRepair}||!input.includes('Repair attempt')){
      fs.appendFileSync('feed.py','# corner\\n');
    ${trackedGoal?`fs.writeFileSync('publish_releases',input.includes('narrow this ticket')?'off\\n':'on\\n');git('add','publish_releases');`:''}
      git('add','feed.py');git('commit','-m','repair');
    }
    console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),summary:'done',evidence:['ran'],
      ...(${upgrade}&&input.includes('Repair attempt')?{rulingRequest:{class:'boundary: validation',term:'dated item',inputClass:'dates'}}:{})}));`);
  author.stdin='Capture Feed releases.';
  // Every review finds a new corner of the same mechanism until the expected ruling text arrives.
  // With `contradict`, the first review under the Orchestrator's ruling cites the acceptance line the decision contradicts.
  const verifier=role('verifier',`const input=fs.readFileSync(0,'utf8'),head=git('rev-parse','HEAD');
    const file=${JSON.stringify(verifierInputs)},round=fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\\n').length:0;
    fs.appendFileSync(file,JSON.stringify(input)+'\\n');
    const rounds=${JSON.stringify(roundFindings)},current=rounds?.[round];
    const decision=${contradict}&&input.includes('Settled by Orchestrator (conservative)')?/"decision":"(D-[0-9a-f-]+)"/.exec(input)?.[1]:undefined;
    const amended=input.includes(${JSON.stringify(passWhen)});
    if(${trackedGoal}&&amended&&input.includes('narrow this ticket'))require('node:assert/strict').equal(fs.readFileSync('publish_releases','utf8').trim(),'off');
    console.log(JSON.stringify(amended||rounds&&!current?{candidate:head,pass:true,findings:[],evidence:['judged by the rule'],criteria:${JSON.stringify(passingCriteria)}}
      :{candidate:head,pass:false,findings:[decision?'Z timestamps are refused':current?.finding??${JSON.stringify(finding)}],
        ledger:[{finding:1,class:current?.class??${JSON.stringify(className)},readingPoint:current?.readingPoint??'publication_instant',
          ...(current?.acceptance?{acceptance:current.acceptance}:{}),
          ...(current?.repeatOf?{repeatOf:current.repeatOf}:{}),...(${undefinedTerm}?{kind:'undefined-term',term:${JSON.stringify(term)},inputClass:${JSON.stringify(finding)}}:{}),
          ...(decision?{contradicts:{decision,cites:${JSON.stringify(acceptance[0])}}}:{})}],evidence:['read feed.py']}));`);
  const children=[];
  if(contributionFinding){
    const childProject={...project,maxRepairRounds:2,
      ...(contributionFinding.checkTier?{checks:project.checks.map(check=>({...check,tier:contributionFinding.checkTier}))}:{})};
    const child=await git.create(childProject,randomUUID(),join(root,'contribution'));
    const invocation={...role('contributor',`
      fs.appendFileSync('helper.txt','helper\\n');
      git('add','helper.txt');git('commit','-m','Update helper');
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`),cwd:child.path};
    const childVerifier={...role('contribution-verifier',`
      const pass=${!!contributionFinding.pass}||fs.readFileSync(0,'utf8').includes(${JSON.stringify(passWhen)});
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass,
        findings:pass?[]:[${JSON.stringify(contributionFinding.finding)}],ledger:pass?[]:[${JSON.stringify(contributionFinding.note)}],
        evidence:['Reviewed helper.txt']}));`),cwd:child.path};
    children.push({key:'helper',invocation,review:{invocation:childVerifier,base,project:childProject,repair:true,sourceContribution:true}});
  }
  const triages=[],reviews=[];
  const receipts=(id,directory,cli,model)=>{
    const path=join(directory,'rollout.jsonl');
    return {'native-session':{id,provider:cli,session:id},'model-selection':{session:id,modelId:model,resolvedModel:model},
      ...(cli==='codex'?{'native-checkpoint':{id,provider:cli,session:id,path},'native-receipts':{thread:id,turn:'answer'},
        rollout:[{type:'session_meta',payload:{id}},{type:'turn_context',payload:{turn_id:'answer',model}}]}
        :{'claude-completion':{version:1,id,provider:cli,session:id,model}})};
  };
  const fixture=(request,script,cli,model)=>{
    const receipt=`const fs=require('node:fs'),path=require('node:path');
      for (const [name,value] of Object.entries(${JSON.stringify(receipts(request.id,request.directory,cli,model))}))
        fs.writeFileSync(path.join(${JSON.stringify(request.directory)},name+(name==='rollout'?'.jsonl':'.json')),
          name==='rollout'?value.map(row=>JSON.stringify(row)).join('\\n'):JSON.stringify(value));`;
    return {id:request.id,directory:request.directory,cwd:request.owner.cwd,executable:process.execPath,args:['-e',receipt+script],timeoutMs:120000};
  };
  const print=value=>`console.log(${JSON.stringify(JSON.stringify(value))})`;
  const reviewEvent=(value,provider,session)=>{
    const content=JSON.stringify(value);
    return {type:'assistant.message',provider,...(provider==='codex'?{threadId:session,turnId:'answer'}:{final:true}),
      data:{content,...(provider==='codex'?{reviewMessages:[content]}:{})}};
  };
  const triage={cli:'codex',model:'gpt-6-luna',reasoning:'low'},rulingReview={cli:'claude',model:'claude-haiku-5-5',reasoning:'low'};
  const configuration={version:1,roles:{orchestrator:triage,developer:triage,verifier:triage,triage,rulingReview}};
  const commands=Object.fromEntries([triage,rulingReview].map(({cli,model})=>[cli,{executable:process.execPath,
    args:['-e',`console.log(JSON.stringify({cli:${JSON.stringify(cli)},model:${JSON.stringify(model)},args:process.argv.slice(1)}));`,'--']}]));
  const selection={configuration,commands},preparedAnswers=new Map(),launched=[];
  const runDecisionFixture=async invocation=>{
    recordBackendRebind(invocation,selection);
    const effective=applyBackendRebind(invocation);
    assert.equal(effective.executable,process.execPath);
    assert.equal(effective.backend.reasoning,'low');
    const actual=JSON.parse(execFileSync(effective.executable,effective.args,{encoding:'utf8',timeout:5000,windowsHide:true}));
    assert.equal(actual.model,effective.backend.model);
    launched.push(actual);
    mkdirSync(invocation.directory,{recursive:true});
    for (const [name,value] of Object.entries(receipts(invocation.id,invocation.directory,actual.cli,actual.model)))
      writeFileSync(join(invocation.directory,name+(name==='rollout'?'.jsonl':'.json')),
        name==='rollout'?value.map(row=>JSON.stringify(row)).join('\n'):JSON.stringify(value));
    writeFileSync(join(invocation.directory,'stdout.log'),JSON.stringify(preparedAnswers.get(invocation.id)));
    return {state:'completed',exitCode:0,directory:invocation.directory};
  };
  const server=await startTemporal();
  const connection=await NativeConnection.connect({address:server.address});
  let pollingWorker,polling;
  t.after(async()=>{
    try{
      if(pollingWorker?.getState()==='RUNNING')pollingWorker.shutdown();
      await polling?.catch(()=>{});
    }finally{await connection.close();}
  });
  const holderReady=join(root,'holder-ready'),release=join(root,'release-holder');
  let checkRuntime,holder;
  if(exclusiveFull){
    checkRuntime=(await privateCheckRuntime(root,fileURLToPath(new URL('../../',import.meta.url)))).activities;
    const holdingWorkspace=await git.create(project,randomUUID(),join(root,'sibling'));
    holder={...role('sibling-check',`fs.writeFileSync(${JSON.stringify(holderReady)},'ready');
      const ticker=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(ticker);},25);`),
      cwd:holdingWorkspace.path,checkName:'full',checkTier:'full',verificationSlot:true,exclusiveCheck:exclusiveCheckKey(repo,'full')};
  }
  let oldWorker,upgraded=false,prepareAttempts=0,remainderBindings=0;
  const repairAdmissions=[],deliveryBriefs=[];
  const workerOptions={connection,namespace:server.namespace,taskQueue:id,shutdownForceTime:10_000,activities:{...activities,
    ...(trackedGoal?{
      readGoalPlan:async()=>[{key:'feed',effect:'change',dependencies:[]}],readGoalConcurrency:async()=>1,
      acquireGoalSlot:async()=>true,releaseGoalSlot:async()=>{},goalSlotYielded:async()=>{},
      prepareGoalOutcome:async()=>[author,children,reviewSpec],acquireDispatchSlot:acquireFixtureDispatchSlot,
      deliverCandidate:async(owner,review,outcome,policy)=>{
        // The workflow and real assessment gate delivery. Publish the exact candidate without a Core terminal.
        deliveryBriefs.push(review.team.acceptance);
        const {candidate,base,pass}=outcome.verification;
        assert.equal(pass,true);
        assert.equal(await git.target(project),base);
        assert.equal(await git.candidate(owner.cwd),candidate);
        await command('merge','--ff-only',candidate);
        return {status:'delivered',commit:candidate,base,policyHash:policy.policyHash};
      },
    }:{}),
    executeInvocation:async invocation=>{
      if(oldWorker&&!upgraded&&invocation.stdin?.includes('Repair attempt')){
        upgraded=true;
        oldWorker.shutdown();
      }
      if(preparedAnswers.has(invocation.id))return runDecisionFixture(invocation);
      if(invocation.checkName&&checkRuntime)return checkRuntime.executeInvocation(invocation);
      if(exclusiveFull||upgrade||triageScript)return activities.executeInvocation(invocation);
      return invocation.checkName
        ?executeCheck===activities.executeInvocation?executeCheck(invocation):executeCheck(invocation,{command})
        :executeFixtureCommand(invocation);
    },
    sharedChecksRunning,
    changedFailedCheckInputs,
    stopInvocation:(spec,...args)=>(spec.checkName&&checkRuntime?checkRuntime:activities).stopInvocation(spec,...args),
    readAssignments:(...args)=>{
      if(args[0].stdin?.includes('Repair attempt'))repairAdmissions.push(args[5]);
      return activities.readAssignments(...args);
    },
    bindSplitRemainder:(...args)=>{
      remainderBindings++;
      return bindRemainder(...args);
    },
    recordTicketDecision:recordDecision,
    recordFindingsRejection:recordRejection,
    prepareResume,
    prepareOrchestratorTriage:async request=>{
      prepareAttempts++;
      const real=await activities.prepareOrchestratorTriage(request);
      triages.push(real.context);
      if(oversizedAdr||missingRules&&real.finding?.includes(missingRules))return real;
      const output=typeof decision==='function'?await decision(real.context):decision;
      if(boundRoles){preparedAnswers.set(request.id,output);return real;}
      return {context:real.context,invocation:fixture(request,triageScript?.(root)??print(output),'claude','claude-haiku-5-5')};
    },
    prepareRulingReview:async request=>{
      const real=await activities.prepareRulingReview(request);
      reviews.push({...request,prompt:real.invocation?.stdin});
      const output=typeof review==='function'?review(real.invocation?.stdin):review;
      if(boundRoles){preparedAnswers.set(request.id,reviewEvent(output,rulingReview.cli,request.id));return real;}
      return {...real,invocation:fixture(request,print(reviewEvent(output,'codex',request.id)),'codex','gpt-6-luna')};
    },
    readRulingReview:(directory,context,independent,execution)=>activities.readRulingReview(directory,context,independent,boundRoles?execution:{
      ...execution,proposed:{...execution.proposed,backend:{cli:'claude'}},
      reviewed:execution.reviewed&&{...execution.reviewed,backend:{cli:'codex'}},
    }),
  }};
  const client=new Client({connection:server.connection, namespace: server.namespace});
  const team={id:'feed',outcome:ticketOutcome,acceptance:ticketAcceptance,directory:join(root,'team'),project,
    ...(boundRoles?{backend:{configuration,commands:Object.fromEntries(Object.entries(commands).map(([cli,command])=>[cli,{...command,args:[]}]))}}:{})};
  let route={state:join(root,'factory.sqlite'),admission:'temporal',attempt:'fixture'},intake='intake';
  const manifest={path:'fixture',sha256:'fixture'};
  let admission,goalId;
  if(exclusiveFull||trackedGoal){
    const store=new FactoryStore(route.state);
    try{
      ensureTemporalRoute(store,project);
      const brief={outcome:ticketOutcome,acceptance:ticketAcceptance,dependencies:[]};
      const draft=store.createIntake(project.id,ticketOutcome,{project,...(trackedGoal?{brief}:{})});
      intake=draft.id;
      if(trackedGoal){
        const ready=store.updateIntake(intake,draft.revision,{ready:true,pending:false,plan:[{key:'feed',...brief}]});
        const ticket={tracker:'github',id:'13',url:'https://github.com/acme/widgets/issues/13'};
        store.claimTicket({intake,outcome:'feed',title:ticketOutcome,ticket});
        await seedTicket?.(store,project,ticket);
        admission={revision:ready.revision,address:server.address,namespace:server.namespace,taskQueue:id,workflowType:'goalWorkflow',
          fingerprint:assignmentFingerprint([manifest])};
        goalId=store.recordTemporalAdmission(intake,admission).workflowId;
        store.claimTemporalStart(intake,goalId);
      }
      route=store.temporalRouteForIntake(intake);
    }finally{store.close();}
  }
  const reviewSpec={invocation:verifier,base,project,repair:true,team,temporalRoute:route,ticket:{intake,key:'feed'},
    ...(trackedGoal?{narrowingRounds:resolveNarrowingRounds(process.env.LOCALAPPDATA,project.triage)}:{}),
    ...(exclusiveFull||trackedGoal?{deliver:true}:{})};
  const seen=[];
  let handle,goal;
  if(upgrade){
    const source=join(root,'pre-upgrade'),archive=join(root,'main.tar');
    const checkout=fileURLToPath(new URL('../../',import.meta.url));
    mkdirSync(source);
    execFileSync('git',['archive','-o',archive,'05da125c','src','experiments/temporal','tsconfig.json','package.json'],{cwd:checkout});
    execFileSync('tar',['-xf','main.tar','-C','pre-upgrade'],{cwd:root});
    symlinkSync(join(checkout,'node_modules'),join(source,'node_modules'),'junction');
    const logger=Object.fromEntries(['log','trace','debug','info','warn','error'].map(name=>[name,()=>{}]));
    const workflowBundle=await bundleWorkflowCode({workflowsPath:join(source,'experiments','temporal','workflows.ts'),logger});
    oldWorker=await createFactoryWorker({...workerOptions,workflowBundle,shutdownGraceTime:'20 seconds',shutdownForceTime:30_000});
    pollingWorker=oldWorker;
    polling=oldWorker.run();void polling.catch(()=>{});
    const deadline=new AbortController();
    try{
      handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,[],reviewSpec]});
      await Promise.race([polling,delay(60_000,undefined,{signal:deadline.signal}).then(()=>assert.fail('the main repair did not start'))]);
    }finally{
      deadline.abort();
      if(oldWorker.getState()==='RUNNING')oldWorker.shutdown();
      await polling;
    }
    assert.ok(upgraded,'the main worker reached a live repair before replacement');
  }
  pollingWorker=await createFactoryWorker({...workerOptions,...await factoryWorkflows(),patchActivationCallback});
  polling=pollingWorker.runUntil(async()=>{
    let sibling;
    try{
      if(holder){
        sibling=await client.workflow.start('invocationProof',{workflowId:id+'-sibling',taskQueue:id,args:[holder]});
        for(let attempt=0;attempt<200&&!existsSync(holderReady);attempt++)await delay(100);
        assert.ok(existsSync(holderReady),'the sibling acquired the exclusive full-check lock');
      }
      if(trackedGoal){
        goal=await client.workflow.start('goalWorkflow',{workflowId:goalId,taskQueue:id,args:[manifest],memo:{assignmentFingerprint:admission.fingerprint}});
        const store=new FactoryStore(route.state);
        try{store.recordTemporalAdmission(intake,admission,goal.firstExecutionRunId);}finally{store.close();}
        handle=client.workflow.getHandle(goalId+'/outcome/feed');
      }
      handle??=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,children,reviewSpec]});
      const ended=(goal??handle).result().then(value=>({value}),error=>({error}));
      for(let attempt=0;attempt<2000;attempt++){
        let reports;
        try{reports=await handle.query('workflowReports');}catch{/* Starting. */}
        if(reports)seen.push(reports);
        if(reports&&drive&&await server.connection.withAbortSignal(t.signal,
          ()=>drive(handle,reports,root,{prepareAttempts,triages,repairAdmissions,ended,intake,address:server.address})))continue;
        const done=await Promise.race([ended,delay(200).then(()=>undefined)]);
        if(done){
          if('error' in done)throw done.error;
          if(sibling){
            writeFileSync(release,'continue');
            assert.equal((await sibling.result()).exitCode,0,'the sibling check finished and released the lock');
          }
          return {...(goal?await handle.result():done.value),reports:await handle.query('workflowReports'),...(goal?{goal:done.value}:{})};
        }
      }
      assert.fail('the ticket did not finish');
    }catch(error){
      if(sibling)writeFileSync(release,'continue');
      await server.connection.withDeadline(Date.now()+5_000,()=>
        Promise.allSettled([(goal??handle)?.cancel(),sibling?.cancel()]));
      throw error;
    }
  });
  const result=await polling;
  if(tracker&&result.delivery?.status==='delivered'){
    const store=new FactoryStore(route.state);
    try{
      const binding=await settleObservedDelivery(store,intake,result.goal[0],{env:tracker.env});
      assert.equal(binding?.settlement?.closed,true);
    }finally{store.close();}
  }
  const lines=file=>existsSync(file)?readFileSync(file,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)):[];
  return {result,triages,reviews,seen,developer:lines(inputs),verifier:lines(verifierInputs),root,launched,repairAdmissions,prepareAttempts,remainderBindings,
    trackerCalls:tracker?.calls(),deliveryBriefs};
}

/** Answers the current owner question once with the answer `pick` chooses, through the same update the dashboard uses. */
export const answerOnce=pick=>{
  let answered=false;
  return async(handle,reports)=>{
    if(answered||!reports.needs?.ask)return false;
    answered=true;
    const answer=pick(reports.needs.ask.suggestions);
    await handle.executeUpdate('answerHold',{args:[{hold:reports.needs.id,answer:answer.id,expectedRevision:reports.controlRevision}]});
    return true;
  };
};
