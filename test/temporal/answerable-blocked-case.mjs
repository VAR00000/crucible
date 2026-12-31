import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {Client,WorkflowClient} from '@temporalio/client';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {FactoryStore} from '../../src/store.ts';
import {ensureTemporalRoute} from '../../src/project/temporal-route.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {executeFixtureCommand,factoryWorkflows,sharedTemporalService} from './service.mjs';
import {connectTemporalWorker} from '../../src/temporal/worker-connection.mjs';
import {assignmentFingerprint} from '../../src/temporal/assignment-client.ts';
import {inspectTemporalGoalReports,requestTemporalRecheck} from '../../src/work/temporal-assignment-status.ts';
import {fakeTrackerTools} from '../fake-tracker.ts';
import {settleTicket} from '../../src/work/tickets.ts';
import {showTicketProgress} from '../../src/work/ticket-progress.ts';
import {runningGoals} from '../../scripts/activate.mjs';
import {openTickets} from '../../src/work/tickets.ts';
import {readFindingsLedger} from '../../src/temporal/ledger-store.mjs';

const startTemporal=sharedTemporalService();

export function answerableBlockedCase(mode){
test(`a ticket at a ${mode} can continue and release its dependent`,{skip:herdrCoreSkip,timeout:180_000},async t=>{
  const amend=mode==='source cap',deadEnd=mode==='dead end',conflict=mode==='requirements conflict',race=mode==='amendment race',linkedRetry=mode==='linked answer retry';
  const rulingCap=mode==='check cap with ruling',linkedTerm=mode==='linked undefined term';
  const missingTool="'fixture-lint' is not recognized as an internal or external command,";
  const missingOutput=missingTool+'\noperable program or batch file.';
  const root=mkdtempSync(join(tmpdir(),'hf-recheck-goal-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'base.txt'),'base');await command('add','.');await command('commit','-m','base');
  const permit=join(root,'allow-checks'),settled=join(root,'date-rule'),runs=join(root,'roles.log');
  const incompleteHandoff=join(root,'incomplete-handoff');
  const checkConfig=deadEnd?join(repo,'crucible.json'):undefined;
  const checkRuns=join(root,'recorded-check.log'),replacement=join(root,'replacement-check.log');
  const traceCheck=file=>`require('node:fs').appendFileSync(${JSON.stringify(file)},'check\\n');`;
  const ticket=mode==='check cap'?{tracker:'github',id:'13',url:'https://github.com/acme/widgets/issues/13'}:undefined;
  const trackerTools=(ticket||linkedTerm)&&fakeTrackerTools(root);
  if(trackerTools){
    for(const key of ['GH_EXECUTABLE','FAKE_TRACKER_LOG']){
      const previous=process.env[key];
      process.env[key]=trackerTools.env[key];
      t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
    }
  }
  const project={id:'recheck',repo,target:'main',maxRepairRounds:1,concurrency:1,checks:[{name:deadEnd?'lint':'full',kind:'test',tier:deadEnd?'fast':'full',executable:process.execPath,
    args:['-e',amend||linkedTerm?'':`${deadEnd?traceCheck(checkRuns):''}if(!require('node:fs').existsSync(${JSON.stringify(permit)})){console.error(${JSON.stringify(deadEnd?missingOutput:'fixture check failed')});process.exit(1);}`]}],
    ...(checkConfig?{configFile:checkConfig}:{}),
    ...(trackerTools?{tracker:{type:'github',repo:'acme/widgets'}}:{}),...(rulingCap||linkedTerm?{triage:{narrowingRounds:2}}:{})};
  if(checkConfig){
    writeFileSync(checkConfig,JSON.stringify(project));
    await command('add','crucible.json');await command('commit','-m','Capture the original check command');
  }
  const base=await git.target(project),id=randomUUID();
  const args=async key=>{
    const workspace=await git.create(project,randomUUID(),join(root,key+'-workspace'));
    const role=(name,body)=>({id:`${id}-${key}-${name}`,directory:join(root,`${key}-${name}`),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
      args:['-e',`const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();
        fs.appendFileSync(${JSON.stringify(runs)},${JSON.stringify(`${key}-${name}\n`)});${body}`]});
    return [role('developer',`if(!${deadEnd||conflict}||!fs.existsSync('${key}.txt')){fs.appendFileSync('${key}.txt','x');git('add','.');git('commit','-m','candidate');}`),[],
      {invocation:role('verifier',`const pass=${amend?`fs.existsSync(${JSON.stringify(permit)})`:linkedTerm&&key==='first'?`fs.existsSync(${JSON.stringify(settled)})`:'true'};
        const ambiguous=${linkedTerm}&&fs.existsSync(${JSON.stringify(permit)});
        console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass,findings:pass?[]:[ambiguous?'The date format is undefined.':'The fixture needs an owner ruling.'],
          ...(ambiguous&&!pass?{ledger:[{finding:1,class:'boundary: date parsing',kind:'undefined-term',term:'date format',inputClass:'dates with named time zones'}]}:{}),evidence:['reviewed']}));`),base,project,repair:true,deliver:true,
        ...((deadEnd||conflict||rulingCap||linkedTerm)&&key==='first'?{team:{id,outcome:'Deliver the first ticket',acceptance:['First file'],directory:root,project}}:{})}];
  };
  const first=await args('first'),second=await args('second');
  const triages=[],amendment='Use the fixture check with its restored inputs.',dateRule='Accept RFC 1123 dates with a numeric offset.';
  const firstNotice=Promise.withResolvers(),ticketNotice=Promise.withResolvers();
  let gateNotice=rulingCap,held,recheckWhileFiling;
  const server=await startTemporal();
  const connection=await connectTemporalWorker(server.address);t.after(()=>connection.close());
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
    executeInvocation:async spec=>{
      if(!deadEnd||!spec.checkName)return executeFixtureCommand(spec);
      // Re-check compares the recorded environment with the Runner's environment.
      assert.equal(spec.executable,process.execPath);
      assert.equal(spec.args[0],'-e');
      return activities.executeInvocation(spec);
    },stopInvocation:async()=> 'stopped',
    announceBlockedTicket:async(...args)=>{
      if(gateNotice){
        gateNotice=false;
        const timeout=new AbortController();
        try{await Promise.race([firstNotice.promise,delay(15_000,undefined,{signal:timeout.signal})]);}
        finally{timeout.abort();}
      }
      await activities.announceBlockedTicket(...args);
      await activities.announceBlockedTicket(...args); // Retry after the tracker accepted the first call.
      ticketNotice.resolve();
    },
    readGoalPlan:async()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']}],
    readGoalConcurrency:async()=>1,acquireGoalSlot:async()=>true,releaseGoalSlot:async()=>{},goalSlotYielded:async()=>{},
    prepareGoalOutcome:async(_manifest,item)=>{
      const [owner,children,review]=({first,second})[item.key];
      return [owner,children,{...review,ownerResponseTimeoutMs:60_000,temporalRoute:store.temporalRouteForIntake(intake.id),
        ...((ticket||deadEnd||rulingCap||linkedTerm)&&item.key==='first'?{ticket:{intake:intake.id,key:item.key}}:{})}];
    },
    prepareOrchestratorTriage:async request=>{
      const {context}=await activities.prepareOrchestratorTriage(request);
      triages.push({context,location:request.location});
      return {context,invocation:{id:request.id,directory:request.directory,cwd:request.owner.cwd,executable:process.execPath,args:['-e','']}};
    },
    readOrchestratorTriage:async(_directory,context)=>({kind:'ask-owner',question:'Which input is accepted?',why:'The owner can settle the input.',
      suggestions:[{id:'A1',label:'Use the proposed ruling',consequence:'The accepted input is explicit.',amendment:context.stop==='replan'?dateRule:amendment},
        ...(rulingCap?[{id:'A2',label:'Split the ticket',consequence:'File separate documentation.',amendment,
          decision:{kind:'split',split:{kind:'split',title:'Keep the full check here',acceptance:['First file'],
            remainder:{outcome:'Document the full check',acceptance:['Explain its inputs']},separable:'Documentation can follow separately.'}}}]:[])],
      ...(rulingCap?{ruleCard:{summary:['The check stopped.','Use its restored inputs.','Keep the check required.'],why:'This needs your decision.',fullRule:amendment}}:{})}),
    bindSplitRemainder:async()=>{
      recheckWhileFiling=await held.executeUpdate('recheck');
      return {unconfirmed:'The fixture tracker did not confirm the split.'};
    },
    readAssignments:async invocation=>rulingCap&&existsSync(incompleteHandoff)?{finding:'The reopened attempt has an incomplete handoff.'}
      :conflict&&invocation.directory.includes('-repair-')&&!existsSync(permit)?{candidate:await git.candidate(invocation.cwd),
      waiting:{kind:'requirements',reason:'The accepted requirements conflict.',conflicts:['Keep the file unchanged.','Change the file.'],evidence:['Both are mandatory.'],resumeCondition:'Resolve the conflict.'}}:{},
    prepareAggregateGoalReview:async(_manifest,outcomes,identity,unpublished)=>({outcomes,candidate:unpublished.candidate,
      target:await git.target(project),fingerprint:'fixture',invocation:{id:identity,directory:join(root,identity),cwd:repo,
        executable:process.execPath,args:['-e','']}}),
    readAggregateGoalReview:async(_manifest,prepared)=>({pass:true,candidate:prepared.candidate,directory:prepared.invocation.directory,findings:[],evidence:['both candidates reviewed']})}});
  const client=new Client({connection:server.connection, namespace: server.namespace});
  const state=join(root,'state');mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));t.after(()=>store.close());
  ensureTemporalRoute(store,project);
  let intake=store.createIntake(project.id,'Deliver both fixture tickets.',{project,
    brief:{outcome:'Deliver both',acceptance:['Both files'],dependencies:[]}});
  let parent,configuration,answer;
  if(linkedRetry||linkedTerm){
    configuration=join(root,'crucible.json');answer=join(root,'answer.txt');
    writeFileSync(configuration,JSON.stringify(project));writeFileSync(answer,'Use JSON.');
    project.configFile=configuration;
    const draft=store.createIntake(project.id,'Start one outcome and discuss another.',{project,backend:null,
      brief:{outcome:'Capture existing records',acceptance:['Capture records'],dependencies:[]}});
    parent=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,
      temporalAdmission:{workflowId:'parent',runId:'retained',taskQueue:id,fingerprint:'fixture',namespace:server.namespace,revision:0},
      messages:[...draft.messages,{role:'assistant',content:'What format should the next outcome use?'}]});
    const linked=store.continueIntakePlanning(parent.id,parent.revision,'Use JSON.',project,null);
    intake=store.updateIntake(linked.id,linked.revision,{ready:true,start:true,pending:false,brief:intake.brief,
      ...(linkedTerm?{plan:[{key:'first',outcome:'Export the records',acceptance:['First file'],dependencies:[]},
        {key:'second',outcome:'Write the export summary',acceptance:['Second file'],dependencies:['first']}]}:{}),
      messages:[...linked.messages,{role:'assistant',content:'JSON reporting is underway.'}]});
  }
  let linkedTicket;
  if(linkedTerm){
    store.claimTicket({intake:parent.id,outcome:'outcome',title:'Capture existing records',ticket:{tracker:'github',id:'13',url:'https://github.com/acme/widgets/issues/13'}});
    const opened=await openTickets(store,intake.id,{env:trackerTools.env});
    linkedTicket=opened.tickets.find(binding=>binding.outcome==='first')?.ticket;
    assert.ok(linkedTicket,opened.notice);
    assert.notEqual(linkedTicket.url,store.tickets(parent.id)[0].ticket.url);
  }
  const inputs=[{path:'fixture',sha256:'fixture'}],fingerprint=assignmentFingerprint(inputs);
  const admission={revision:intake.revision,address:server.address,namespace:server.namespace,taskQueue:id,workflowType:'goalWorkflow',fingerprint};
  const retained=store.recordTemporalAdmission(intake.id,admission);
  if(ticket)store.claimTicket({intake:intake.id,outcome:'first',title:'First ticket',ticket});
  store.claimTemporalStart(intake.id,retained.workflowId);
  const cli=(...args)=>promisify(execFile)(process.execPath,[fileURLToPath(new URL('../../src/cli.ts',import.meta.url)),
    ...args,'--state',state],{windowsHide:true,timeout:30_000,env:{...process.env,LOCALAPPDATA:root,HERDR_TEMPORAL_ADDRESS:server.address,HERDR_FACTORY_DASHBOARD:'off'}});
  await worker.runUntil(async()=>{
    const handle=await client.workflow.start('goalWorkflow',{workflowId:retained.workflowId,taskQueue:id,args:inputs,memo:{assignmentFingerprint:fingerprint}});
    store.recordTemporalAdmission(intake.id,admission,handle.firstExecutionRunId);
    held=client.workflow.getHandle(retained.workflowId+'/outcome/first');
    const look=()=>showTicketProgress(store,({id})=>inspectTemporalGoalReports(store,id,server.address,'dashboard'));
    const waitForHold=async(previous,allowFinished=false)=>{
      const deadline=Date.now()+60_000;
      let last,status;
      while(Date.now()<deadline){
        const report=await held.query('workflowReports').catch(()=>undefined);
        if(report?.needs&&report.needs.id!==previous)return report;
        if(report)last=report.events.slice(-4).map(({stage,detail})=>({stage,detail}));
        status=(await handle.describe()).status.name;
        if(status!=='RUNNING'){
          if(allowFinished)return;
          break;
        }
        await delay(200);
      }
      assert.fail('The outcome did not publish the expected owner hold. '+JSON.stringify({status,last,triage:triages.map(({context})=>context.reason)}));
    };
    let report=await waitForHold();
    // Required checks gate the Verifier (#748): a check stop is never reviewed, so Re-check has no signed review to retain.
    const gateStop=deadEnd||!!ticket;
    const originalReviewRuns=gateStop?readFileSync(runs,'utf8').split(/\r?\n/).filter(role=>role==='first-verifier').length:undefined;
    if(gateStop)assert.equal(originalReviewRuns,0,'the failing required check stops each attempt before the Verifier');
    assert.equal(report?.needs?.kind,amend||conflict||linkedTerm?'decision':'recheck','the stopped outcome stays answerable');
    if(deadEnd){
      assert.equal(triages.length,1,'an unchanged candidate with a missing tool goes through triage');
      assert.equal(triages[0].context.stop,'recheck',JSON.stringify({triage:triages[0].context.reason,tail:triages[0].context.checkTail,
        events:report.events.slice(-8).map(({stage,detail,candidate})=>({stage,detail,candidate}))}));
      assert.equal(triages[0].context.checkSetup,true);
      assert.match(triages[0].context.checkTail,/fixture-lint/);
      assert.match(report.needs.reason,/lint.*exit code 1/);
      assert.ok(report.needs.reason.includes(missingTool));
      assert.match(report.needs.reason,/Last output: operable program or batch file\./);
      assert.ok(report.needs.ask?.suggestions.length);
    }
    if(amend)assert.match(report.needs.findings[0],/owner ruling/);
    if(conflict){
      assert.match(report.needs.findings.join(' '),/accepted requirements conflict/);
      assert.deepEqual([report.needs.cause.passages,report.needs.cause.lastAnswer],[['Keep the file unchanged.','Change the file.'],undefined]);
      // An answer that settles neither side brings the question back, and the hold says which answer that was.
      const answer=join(root,'half-answer.txt');writeFileSync(answer,'The file is fine.');
      await cli('amend','--intake',intake.id,String(report.controlRevision),randomUUID(),answer,'first');
      report=await waitForHold(report.needs.id);
      assert.deepEqual(report.needs.cause.passages,['Keep the file unchanged.','Change the file.']);
      assert.match(report.needs.cause.lastAnswer,/The file is fine\./);
    }
    assert.equal((await handle.describe()).status.name,'RUNNING');
    assert.ok((await handle.query('controlState')).waitingFor.some(item=>item.outcome==='second'&&item.prerequisites[0].key==='first'));
    if(ticket){
      await Promise.race([ticketNotice.promise,delay(15_000,undefined,{ref:false,signal:t.signal})
        .then(()=>assert.fail('The owner notice activity did not finish'))]);
      const comments=trackerTools.calls().filter(call=>call.args[1]==='comment');
      assert.equal(comments.length,1);
      assert.equal(comments[0].args[2],ticket.url);
      assert.match(comments[0].stdin,/blocked[\s\S]*Re-check it once the cause is gone\. Otherwise a decision is needed/i);
      assert.deepEqual((await runningGoals([state]))[0].blockedTickets,[{key:'first',url:ticket.url}]);
      assert.equal(store.tickets(intake.id)[0].settlement,undefined);
      await look();
      assert.deepEqual(trackerTools.shown('gh',ticket.id).labels,['in progress','blocked'],'the ticket shows that its work started and waits');
    }
    if(amend||conflict)await assert.rejects(cli('recheck','--intake',intake.id,'first'),/crucible amend/);
    if(linkedRetry){
      const repeated=JSON.parse((await cli('intake',configuration,answer,parent.id,'--json')).stdout);
      assert.equal(repeated.id,intake.id);
      assert.equal(repeated.status.status,'RUNNING');
      assert.equal(store.intakes(project.id).filter(item=>item.continuationOf===parent.id).length,1);
    }
    if(checkConfig){
      const before=readFileSync(checkRuns,'utf8').length;
      const config=readFileSync(checkConfig,'utf8');
      const lastEvent=report.events.at(-1)?.sequence??0;
      const hold=report.needs.id;
      writeFileSync(checkConfig,JSON.stringify({...project,checks:[{...project.checks[0],args:['-e',traceCheck(replacement)]}]}));
      const request=await cli('recheck','--intake',intake.id,'first');
      assert.equal(JSON.parse(request.stdout).status,'recheck-requested');
      report=await waitForHold(hold,true);
      assert.equal(existsSync(replacement),false,'Re-check must never run the replacement command');
      assert.ok(readFileSync(checkRuns,'utf8').length>before,
        'Re-check reruns the recorded command. '+JSON.stringify({hold,next:report?.needs?.id,
          events:report?.events.filter(event=>event.sequence>lastEvent).map(({stage,detail,invocation})=>({stage,detail,invocation}))}));
      assert.ok(report?.needs,'editing the project configuration does not release the hold');
      assert.match(report.needs.reason,/exit code 1/);
      assert.equal(report.needs.reason.split('\n').at(-1),'Wrong command? Fix crucible.json in the project, commit it, then cancel and start the request again.');
      writeFileSync(checkConfig,config);
      writeFileSync(permit,'ready');
    }else if(!rulingCap)writeFileSync(permit,'ready');
    if(rulingCap){
      assert.equal(report.needs.autoApply,undefined);
      assert.equal(triages[0].context.bounded,true);
      assert.equal(triages[0].context.ownerDecides,true);
      assert.equal(report.needs.ask?.ruleCard?.fullRule,amendment);
      const reviewed=await git.candidate(first[0].cwd);
      try{
        await git.command(first[0].cwd,'checkout','--detach',base);
        const request=await cli('recheck','--intake',intake.id,'first');
        assert.equal(JSON.parse(request.stdout).status,'recheck-requested');
        await assert.rejects(held.executeUpdate('answerHold',{args:[{hold:report.needs.id,answer:'A1',expectedRevision:report.controlRevision}]}),
          error=>/Re-check request is already in progress/.test(error.cause?.message??error.message));
      }finally{firstNotice.resolve();}
      const restoredHold=await waitForHold(report.needs.id);
      assert.match(restoredHold.needs.reason,/no longer holds the reviewed candidate/);
      assert.deepEqual(restoredHold.needs.ask,report.needs.ask);
      assert.deepEqual(restoredHold.needs.autoApply,report.needs.autoApply);
      await git.command(first[0].cwd,'checkout','--detach',reviewed);
      await held.executeUpdate('recheck');
      report=await waitForHold(restoredHold.needs.id);
      assert.deepEqual(report.needs.ask,restoredHold.needs.ask,'an unsuccessful Re-check keeps the question on the same candidate');
      assert.deepEqual(report.needs.autoApply,restoredHold.needs.autoApply);
      await held.executeUpdate('answerHold',{args:[{hold:report.needs.id,answer:'A2',expectedRevision:report.controlRevision}]});
      report=await waitForHold(report.needs.id);
      assert.equal(recheckWhileFiling?.status,'not-applicable','Re-check cannot interrupt the owner answer');
      assert.equal(report.needs.ask.failedAnswer.id,'A2');
      const countAttempts=()=>readFileSync(runs,'utf8').trim().split(/\r?\n/).filter(role=>role==='first-developer').length;
      const beforeAmendment=countAttempts();
      writeFileSync(incompleteHandoff,'1');
      await held.signal('amend','Reopen the check while the environment is still unavailable.');
      report=await waitForHold(report.needs.id);
      assert.equal(report.needs.kind,'decision');
      assert.match(report.needs.reason,/incomplete handoff/);
      assert.equal(countAttempts(),beforeAmendment+1,'an environmental amendment allows exactly one new Developer attempt');
      assert.equal(triages.length,1,'the failed reopened attempt goes directly back to the owner');
      unlinkSync(incompleteHandoff);
      writeFileSync(permit,'ready');
      const file=join(root,'ruling.txt');writeFileSync(file,amendment);
      const request=await cli('amend','--intake',intake.id,String(report.controlRevision),randomUUID(),file,'first');
      assert.equal(JSON.parse(request.stdout).pendingAmendments,1);
    }else if(linkedTerm){
      assert.equal(triages.length,0,'the first rejection spends the one-round limit');
      const file=join(root,'ruling.txt');
      const submit=async(revision,instruction)=>{
        writeFileSync(file,instruction);
        const request=await cli('amend','--intake',intake.id,String(revision),randomUUID(),file,'first');
        assert.equal(JSON.parse(request.stdout).pendingAmendments,1);
      };
      await submit(report.controlRevision,amendment);
      const next=await waitForHold(report.needs.id);
      assert.match(next.needs.reason,/date format|Stopped after 2 repair rounds/);
      assert.equal(triages.length,0,'the amended brief also has a one-round limit');
      assert.equal(readFileSync(runs,'utf8').trim().split(/\r?\n/).filter(role=>role==='first-verifier').length,2);
      const location={state:store.temporalRouteForIntake(intake.id).state,intake:intake.id,key:'first'};
      assert.match(JSON.stringify(readFindingsLedger(location).entries),/date format/);
      assert.deepEqual(readFindingsLedger({...location,intake:parent.id,key:'outcome'}).entries,[]);
      const calls=trackerTools.calls().filter(call=>/Crucible is blocked/i.test(call.stdin));
      assert.ok(calls.length&&calls.every(call=>call.args[2]===linkedTicket.url));
      writeFileSync(settled,'ready');
      await submit(next.controlRevision,dateRule);
    }else if(race){
      const create=WorkflowClient.prototype._createWorkflowHandle;
      const apply=()=>held.executeUpdate('amendAssignment',{args:[{expectedRevision:report.controlRevision,instruction:'Apply the new ruling.'}]});
      const hook=t.mock.method(WorkflowClient.prototype,'_createWorkflowHandle',function(...args){
        const workflow=create.apply(this,args);
        if(workflow.workflowId!==held.workflowId)return workflow;
        const update=workflow.executeUpdate.bind(workflow);
        workflow.executeUpdate=async(name,...input)=>{if(name==='recheck')await apply();return update(name,...input);};
        return workflow;
      });
      const previousNamespace=process.env.HERDR_TEMPORAL_NAMESPACE;
      process.env.HERDR_TEMPORAL_NAMESPACE=server.namespace;
      try{
        const response=await requestTemporalRecheck(store,intake.id,server.address,'first',report.needs.id);
        assert.notEqual(response.status,'recheck-requested','the Re-check must report the amendment won the race');
        assert.match(response.reason,/amendment|no reviewed candidate|hold is no longer open/i);
      }finally{
        hook.mock.restore();
        if(previousNamespace===undefined)delete process.env.HERDR_TEMPORAL_NAMESPACE;else process.env.HERDR_TEMPORAL_NAMESPACE=previousNamespace;
      }
    }else if(!amend&&!conflict){
      const request=await cli('recheck','--intake',intake.id,'first');
      assert.equal(JSON.parse(request.stdout).status,'recheck-requested');
    }else{
      const ruling=join(root,'ruling.txt');writeFileSync(ruling,'Run another round with the fixture restored.');
      const request=await cli('amend','--intake',intake.id,String(report.controlRevision),randomUUID(),ruling,'first');
      assert.equal(JSON.parse(request.stdout).pendingAmendments,1);
    }
    const result=await handle.result();
    assert.deepEqual(result.outcomes.map(item=>item.status),['Delivered','Delivered'],JSON.stringify(result));
    if(ticket){
      assert.equal(trackerTools.calls().filter(call=>/Crucible is blocked/i.test(call.stdin)).length,1);
      await settleTicket(store,intake.id,'first',{outcome:'Delivered'});
      await look();
      assert.deepEqual(trackerTools.shown('gh',ticket.id).labels,[],'a delivered ticket keeps no mark');
    }
    const roles=readFileSync(runs,'utf8').trim().split(/\r?\n/);
    if(amend||conflict||race)assert.equal(roles.filter(role=>role==='first-developer').length,amend?2:conflict?4:3,'an amendment runs the Developer again');
    if(rulingCap){
      assert.equal(roles.filter(role=>role==='first-developer').length,4,'each amendment authorizes one new attempt');
      assert.match(JSON.stringify(readFindingsLedger(triages[0].location).entries),/restored inputs/);
    }else if(linkedTerm)assert.equal(roles.filter(role=>role==='first-developer').length,3);
    else if(gateStop)assert.equal(roles.filter(role=>role==='first-verifier').length,1,
      'the Verifier reviews the candidate once, after Re-check passes the recorded checks');
    else if(!conflict&&!race&&!linkedRetry)assert.equal(roles.filter(role=>role==='first-verifier').length,2,
      'Re-check retains the signed review under the recorded check policy');
    await assert.rejects(cli('recheck','--intake',intake.id,'first'),/closed[\s\S]*crucible intake/);
  });
});
}
