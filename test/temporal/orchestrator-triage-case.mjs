import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {fileURLToPath} from 'node:url';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {exclusiveCheckKey} from '../../src/contracts/exclusive-check-key.ts';
import {FactoryStore} from '../../src/store.ts';
import {settleObservedDelivery} from '../../src/work/tickets.ts';
import {ensureTemporalRoute} from '../../src/project/temporal-route.ts';
import {assignmentFingerprint} from '../../src/temporal/assignment-client.ts';
import {applyBackendRebind,recordBackendRebind} from '../../src/agents/backend-rebind.ts';
import {resolveNarrowingRounds} from '../../src/agents/backend-config.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../../src/checks/invariant-verdict.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {readInitialFindingsRulings} from '../../src/temporal/ledger-store.mjs';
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

/**
 * Runs one ticket until it gets the expected rule or owner answer. With `changedRule`, the answer changes recorded rule 10 to that
 * text; with `unplanned` the first work changes it already, unasked. With `finalReviews`, the ticket is the last of its goal, and the list gets the outcomes that each final review is given.
 */
export async function triageScenario(t,{decision=ruling,review=noConflict,passWhen='Settled by the owner',
  triageScript,drive,acceptProposals=!drive,contradict=false,undefinedTerm=false,developerAsks=false,boundRoles=false,
  ticketOutcome='Capture Feed releases inside the window',ticketAcceptance=acceptance,
  term='dated item',finding='A new pubDate corner is accepted',className=mechanism,roundFindings,oversizedAdr=false,missingRules,
  autoApply=true,exclusiveFull=false,trackedGoal=false,narrowingRounds,bindRemainder=activities.bindSplitRemainder,
  recordDecision=activities.recordTicketDecision,prepareResume=activities.prepareResume,executeCheck=activities.executeInvocation,
  seedTicket,seedLedger,passingCriteria,changedRule,unplanned=false,finalReviews,reviewOptions,contributionFinding,unchangedDuringRepair=false,pollMs=200,
  environmentalCheck=false,checkScript,prepareCheckWorkspace=activities.prepareCheckWorkspace,recordRejection=activities.recordFindingsRejection,maxRepairRounds=5,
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
  const verifierInputs=join(root,'verifier-inputs.jsonl');
  const environmentReady=join(root,'environment-ready');
  const scopedCheck=environmentalCheck&&roundFindings?.some(finding=>finding?.acceptance);
  // Let the first review establish the fixture's scope evidence before the check failure.
  const afterFirstReview=scopedCheck
    ?`require('node:fs').existsSync(${JSON.stringify(verifierInputs)}) && `:'';
  const project={id:'triage',repo,target:'main',checks:[{name:exclusiveFull?'full':'unit',kind:'test',executable:process.execPath,
    args:['-e',checkScript?checkScript(root):environmentalCheck?`if (${afterFirstReview}!require('node:fs').existsSync(${JSON.stringify(environmentReady)})) {
      console.error(${JSON.stringify(typeof environmentalCheck==='string'?environmentalCheck:'port is busy')}); process.exit(17);
    }`:''],
    ...(environmentalCheck?{tier:'full'}:{}),
    ...(checkTimeoutMs?{timeoutMs:checkTimeoutMs}:{}),
    ...(exclusiveFull?{tier:'full',exclusive:true}:{})}],maxRepairRounds,
    ...(narrowingRounds===undefined?{}:{triage:{narrowingRounds}}),
    ...(trackedGoal?{tracker:{type:'github',repo:'acme/widgets'}}:{}),...(missingRules?{architecture:{rules:missingRules}}:{})};
  const tracker=trackedGoal?fakeTrackerTools(root):undefined;
  if(tracker)for(const key of ['GH_EXECUTABLE','FAKE_TRACKER_LOG']){
    const previous=process.env[key];
    process.env[key]=tracker.env[key];
    t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
  }
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const inputs=join(root,'developer-inputs.jsonl');
  const contributorInputs=join(root,'contributor-inputs.jsonl'),contributionVerifierInputs=join(root,'contribution-verifier-inputs.jsonl');
  const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:120000});
  const author=role('developer',`const input=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(inputs)},JSON.stringify(input)+'\\n');
    ${scopedCheck&&environmentalCheck===true?`if(input.includes('Reopen the check.'))fs.writeFileSync(${JSON.stringify(environmentReady)},'ready');`:''}
    if(${developerAsks}&&input.includes('Repair attempt')&&!input.includes('Settled by ')){
      console.log(JSON.stringify({rulingRequest:{class:${JSON.stringify(className)},term:${JSON.stringify(term)},inputClass:'dates with uncertain zone or year format'}}));
      process.exit(0);
    }
    if(!${unchangedDuringRepair}||!input.includes('Repair attempt')){
      fs.appendFileSync('feed.py','# corner\\n');
    ${trackedGoal?`fs.writeFileSync('publish_releases',input.includes('narrow this ticket')?'off\\n':'on\\n');git('add','publish_releases');`:''}
      if(${!!changedRule}&&(${unplanned}||input.includes(${JSON.stringify(passWhen)}))){fs.writeFileSync('ARCHITECTURE.md','## Invariants\\n\\n10. '+${JSON.stringify(changedRule)}+'\\n');git('add','ARCHITECTURE.md');}
      git('add','feed.py');git('commit','-m','repair');
    }
    console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),summary:'done',evidence:['ran']}));`);
  author.stdin='Capture Feed releases.';
  // Every review finds a new corner of the same mechanism until the expected ruling text arrives.
  // With `contradict`, the first review under the Orchestrator's ruling cites the acceptance line the decision contradicts.
  const verifier=role('verifier',`const input=fs.readFileSync(0,'utf8'),head=git('rev-parse','HEAD');
    const file=${JSON.stringify(verifierInputs)},round=fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\\n').length:0;
    fs.appendFileSync(file,JSON.stringify(input)+'\\n');
    const rounds=${JSON.stringify(roundFindings)},current=rounds?.[round];
    const decision=${contradict}&&input.includes('Settled by ')?/"decision":"(D-[0-9a-f-]+)"/.exec(input)?.[1]:undefined;
    const amended=input.includes(${JSON.stringify(passWhen)});
    if(${trackedGoal}&&amended&&input.includes('narrow this ticket'))require('node:assert/strict').equal(fs.readFileSync('publish_releases','utf8').trim(),'off');
    const invariants=${!!changedRule}?[{index:10,status:amended||${unplanned}?'changed':'held',evidence:'read feed.py'}]:undefined;
    console.log(JSON.stringify(amended||${unplanned}||rounds&&!current?{candidate:head,pass:true,findings:[],evidence:['judged by the rule'],criteria:${JSON.stringify(passingCriteria)},invariants}
      :{candidate:head,pass:false,invariants,criteria:current?.criteria,findings:[decision?'Z timestamps are refused':current?.finding??${JSON.stringify(finding)}],
        ledger:[{finding:1,class:current?.class??${JSON.stringify(className)},readingPoint:current?.readingPoint??'publication_instant',
          ...(current?.acceptance?{acceptance:current.acceptance}:{}),
          ...(current?.repeatOf?{repeatOf:current.repeatOf}:{}),...(${undefinedTerm}?{kind:'undefined-term',term:${JSON.stringify(term)},inputClass:${JSON.stringify(finding)}}:{}),
          ...(decision?{contradicts:{decision,cites:${JSON.stringify(acceptance[0])}}}:{})}],evidence:['read feed.py']}));`);
  verifier.stdin=ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',outcome:ticketOutcome,acceptance:ticketAcceptance,
    ...(changedRule?{architecture:{invariants:[{index:10,rule:invariant}]}}:{})})+ROLE_EVIDENCE;
  const children=[];
  if(contributionFinding){
    const childProject={...project,maxRepairRounds:2,
      ...(contributionFinding.checkTier?{checks:project.checks.map(check=>({...check,tier:contributionFinding.checkTier}))}:{})};
    const child=await git.create(childProject,randomUUID(),join(root,'contribution'));
    const invocation={...role('contributor',`
      fs.appendFileSync(${JSON.stringify(contributorInputs)},JSON.stringify(fs.readFileSync(0,'utf8'))+'\\n');
      fs.appendFileSync('helper.txt','helper\\n');
      git('add','helper.txt');git('commit','-m','Update helper');
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`),cwd:child.path,stdin:'Update the helper.'};
    const childVerifier={...role('contribution-verifier',`
      const input=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(contributionVerifierInputs)},JSON.stringify(input)+'\\n');
      const pass=${!!contributionFinding.pass}||input.includes(${JSON.stringify(passWhen)});
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass,
        findings:pass?[]:[${JSON.stringify(contributionFinding.finding)}],ledger:pass?[]:[${JSON.stringify(contributionFinding.note)}],
        checkSuggestions:${JSON.stringify(contributionFinding.checkSuggestions??[])},
        evidence:['Reviewed helper.txt']}));`),cwd:child.path};
    children.push({key:'helper',invocation,review:{invocation:childVerifier,base,project:childProject,repair:true,sourceContribution:true,
      ...(contributionFinding.livePatches?{livePatches:contributionFinding.livePatches}:{})},
      ...(contributionFinding.amendments?{amendments:contributionFinding.amendments}:{})});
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
  const triage={cli:'codex',model:testModel.modelId,reasoning:'low'},rulingReview={cli:'claude',model:'claude-haiku-5-5',reasoning:'low'};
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
  let prepareAttempts=0,remainderBindings=0;
  const deliveryBriefs=[];
  const workerOptions={connection,namespace:server.namespace,taskQueue:id,shutdownForceTime:10_000,activities:{...activities,
    ...(trackedGoal?{
      readGoalPlan:async()=>[{key:'feed',effect:'change',dependencies:[]}],readGoalConcurrency:async()=>1,
      acquireGoalSlot:async()=>true,releaseGoalSlot:async()=>{},goalSlotYielded:async()=>{},
      prepareGoalOutcome:async()=>[author,children,reviewSpec],acquireDispatchSlot:acquireFixtureDispatchSlot,
    }:{}),
    ...(trackedGoal||finalReviews?{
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
    ...(finalReviews?{
      prepareAggregateGoalReview:async(_manifest,outcomes,identity,unpublished)=>{
        finalReviews.push(outcomes);
        return {candidate:unpublished.candidate,target:base,fingerprint:'fixture',invocation:{...role('final-'+identity,''),cwd:repo}};
      },
      readAggregateGoalReview:async(_manifest,{candidate,invocation})=>({pass:true,candidate,directory:invocation.directory,findings:[],evidence:['both outcomes reviewed']}),
    }:{}),
    executeInvocation:async invocation=>{
      if(preparedAnswers.has(invocation.id))return runDecisionFixture(invocation);
      if(invocation.checkName&&checkRuntime)return checkRuntime.executeInvocation(invocation);
      if(exclusiveFull||triageScript)return activities.executeInvocation(invocation);
      return invocation.checkName
        ?executeCheck===activities.executeInvocation?executeCheck(invocation):executeCheck(invocation,{command})
        :executeFixtureCommand(invocation);
    },
    sharedChecksRunning,
    prepareCheckWorkspace,
    changedFailedCheckInputs,
    stopInvocation:(spec,...args)=>(spec.checkName&&checkRuntime?checkRuntime:activities).stopInvocation(spec,...args),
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
      // autoApply:false replays the triage context a workflow started before 1.4.3 recorded (#970): ruling review and dry run.
      if(autoApply===false&&real.context){delete real.context.ownerDecides;real.context.autoApply=false;}
      // 'legacy-apply' is the context of a workflow started before 1.4.3 with triage.autoApply on: it still applies (#970).
      if(autoApply==='legacy-apply'&&real.context){delete real.context.ownerDecides;real.context.autoApply=true;real.context.autonomy='conservative';}
      triages.push(real.context);
      if(oversizedAdr||missingRules&&real.finding?.includes(missingRules))return real;
      const proposed=typeof decision==='function'?await decision(real.context):decision;
      const output=real.context.requireCaseList&&['rule','split','narrow'].includes(proposed?.decision)&&proposed.caseBlock===undefined
        ?{...proposed,caseBlock:'```crucible-cases\n{"cases":[{"id":"pubdate","text":"Read dated items with numeric offsets"}]}\n```'}
        :proposed;
      if(boundRoles){preparedAnswers.set(request.id,output);return real;}
      return {context:real.context,invocation:fixture(request,triageScript?.(root)??print(output),'claude','claude-haiku-5-5')};
    },
    prepareRulingReview:async request=>{
      const real=await activities.prepareRulingReview(request);
      reviews.push({...request,prompt:real.invocation?.stdin});
      const output=typeof review==='function'?review(real.invocation?.stdin):review;
      if(boundRoles){preparedAnswers.set(request.id,reviewEvent(output,rulingReview.cli,request.id));return real;}
      return {...real,invocation:fixture(request,print(reviewEvent(output,'codex',request.id)),'codex',testModel.modelId)};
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
  if(exclusiveFull||trackedGoal||finalReviews){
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
  const location={state:route.state,intake,key:'feed'};
  await seedLedger?.(location);
  const initialLedgerView=seedLedger&&readInitialFindingsRulings(location);
  const reviewSpec={invocation:verifier,base,project,repair:true,team,temporalRoute:route,ticket:{intake,key:'feed'},
    ...(initialLedgerView?{initialLedgerView}:{}),
    ...(trackedGoal?{narrowingRounds:resolveNarrowingRounds(process.env.LOCALAPPDATA,project.triage)}:{}),
    ...(finalReviews?{aggregate:{manifest,key:'feed',outcomes:[]}}:{}),
    ...(exclusiveFull||trackedGoal||finalReviews?{deliver:true}:{}),...reviewOptions};
  const seen=[];
  let handle,goal;
  // Since #970 only the owner applies a proposal. With acceptProposals (the default without a drive), the owner accepts
  // each recommended proposal once, before the test's own drive sees the reports.
  const accepted=new Set(),own=drive;
  if(acceptProposals&&autoApply!==false&&autoApply!=='legacy-apply')drive=async(handle,reports,...rest)=>{
    const hold=reports.needs,proposal=hold?.ask?.suggestions.find(item=>item.recommended&&item.decision);
    // A report polled before the answer landed still shows the answered hold.
    if(hold?.id&&accepted.has(hold.id))return false;
    if(hold?.id&&proposal){
      accepted.add(hold.id);
      await handle.executeUpdate('answerHold',{args:[{hold:hold.id,answer:proposal.id,expectedRevision:reports.controlRevision}]});
      return true;
    }
    return own?await own(handle,reports,...rest):false;
  };
  pollingWorker=await createFactoryWorker({...workerOptions,...await factoryWorkflows()});
  polling=pollingWorker.runUntil(async()=>{
    let sibling;
    // The drive starts the sibling once the gates it must not block have run.
    const holdExclusiveCheck=async()=>{
      sibling=await client.workflow.start('invocationProof',{workflowId:id+'-sibling',taskQueue:id,args:[holder]});
      for(let attempt=0;attempt<200&&!existsSync(holderReady);attempt++)await delay(100);
      assert.ok(existsSync(holderReady),'the sibling acquired the exclusive full-check lock');
    };
    try{
      if(trackedGoal){
        goal=await client.workflow.start('goalWorkflow',{workflowId:goalId,taskQueue:id,args:[manifest],memo:{assignmentFingerprint:admission.fingerprint}});
        const store=new FactoryStore(route.state);
        try{store.recordTemporalAdmission(intake,admission,goal.firstExecutionRunId);}finally{store.close();}
        handle=client.workflow.getHandle(goalId+'/outcome/feed');
      }
      handle??=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,children,reviewSpec]});
      const ended=(goal??handle).result().then(value=>({value}),error=>({error}));
      // Bounded by time so a fast poll gets as long as the default one.
      for(const deadline=Date.now()+400_000;Date.now()<deadline;){
        let reports;
        try{reports=await handle.query('workflowReports');}catch{/* Starting. */}
        if(reports)seen.push(reports);
        if(reports&&drive&&await server.connection.withAbortSignal(t.signal,
          ()=>drive(handle,reports,root,{prepareAttempts,triages,ended,intake,address:server.address,...(holder?{holdExclusiveCheck}:{})})))continue;
        const done=await Promise.race([ended,delay(pollMs).then(()=>undefined)]);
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
  let checkSuggestions;
  if(tracker&&result.delivery?.status==='delivered'){
    const store=new FactoryStore(route.state);
    try{
      const binding=await settleObservedDelivery(store,intake,result.goal[0],{env:tracker.env});
      assert.equal(binding?.settlement?.closed,true);
      checkSuggestions=store.tickets(intake).find(ticket=>ticket.outcome==='feed')?.checkSuggestions;
    }finally{store.close();}
  }
  const lines=file=>existsSync(file)?readFileSync(file,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)):[];
  return {result,triages,reviews,seen,developer:lines(inputs),verifier:lines(verifierInputs),contributor:lines(contributorInputs),contributionVerifier:lines(contributionVerifierInputs),root,launched,prepareAttempts,remainderBindings,
    trackerCalls:tracker?.calls(),deliveryBriefs,checkSuggestions};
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
