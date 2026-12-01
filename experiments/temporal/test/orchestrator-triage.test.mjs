import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {bundleWorkflowCode,NativeConnection} from '@temporalio/worker';
import {fileURLToPath} from 'node:url';
import {createFactoryWorker} from '../create-worker.mjs';
import {GitDelivery} from '../../../src/git.ts';
import {exclusiveCheckKey} from '../../../src/project.ts';
import {FactoryStore} from '../../../src/store.ts';
import {ensureTemporalRoute} from '../../../src/temporal-route.ts';
import {applyBackendRebind,recordBackendRebind} from '../../../src/backend-rebind.ts';
import * as activities from '../activities.mjs';
import {factoryWorkflows,privateCheckRuntime,service} from './service.mjs';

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
const invariant='External access has two host classes. The public reader uses only the release host.';
export const noConflict={verdict:'no-conflict',permitsForbidden:'no',bounded:'yes',changesPublicBehavior:'no',settles:'yes',conflicts:[],
  citations:[invariant],cases:[{finding:'F1',decided:'The reader reports the observed date as undated.'},{finding:'F2',decided:'The reader reports the next unsupported format as undated.'}]};

/** Runs one ticket until it gets the expected rule or owner answer. */
export async function triageScenario(t,{decision=ruling,review=noConflict,passWhen='Settled by Orchestrator (conservative)',
  triageScript,drive,contradict=false,undefinedTerm=false,developerAsks=false,boundRoles=false,
  ticketOutcome='Capture Feed releases inside the window',ticketAcceptance=acceptance,
  term='dated item',finding='A new pubDate corner is accepted',className=mechanism,roundFindings,oversizedAdr=false,missingRules,
  autoApply=true,upgrade=false,exclusiveFull=false,bindRemainder=activities.bindSplitRemainder}={}){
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
  const project={id:'triage',repo,target:'main',checks:[{name:exclusiveFull?'full':'unit',kind:'test',executable:process.execPath,args:['-e',''],
    ...(exclusiveFull?{tier:'full',exclusive:true}:{})}],maxRepairRounds:5,
    ...(autoApply===null?{}:{triage:{autoApply}}),...(missingRules?{architecture:{rules:missingRules}}:{})};
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const inputs=join(root,'developer-inputs.jsonl'),verifierInputs=join(root,'verifier-inputs.jsonl');
  const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:120000});
  const author=role('developer',`const input=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(inputs)},JSON.stringify(input)+'\\n');
    if(${developerAsks}&&input.includes('Repair attempt')&&!input.includes('Settled by Orchestrator')){
      console.log(JSON.stringify({rulingRequest:{class:${JSON.stringify(className)},term:${JSON.stringify(term)},inputClass:'dates with uncertain zone or year format'}}));
      process.exit(0);
    }
    fs.appendFileSync('feed.py','# corner\\n');git('add','feed.py');git('commit','-m','repair');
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
    console.log(JSON.stringify(input.includes(${JSON.stringify(passWhen)})||rounds&&!current?{candidate:head,pass:true,findings:[],evidence:['judged by the rule']}
      :{candidate:head,pass:false,findings:[decision?'Z timestamps are refused':current?.finding??${JSON.stringify(finding)}],
        ledger:[{finding:1,class:${JSON.stringify(className)},readingPoint:current?.readingPoint??'publication_instant',
          ...(current?.repeatOf?{repeatOf:current.repeatOf}:{}),...(${undefinedTerm}?{kind:'undefined-term',term:${JSON.stringify(term)},inputClass:${JSON.stringify(finding)}}:{}),
          ...(decision?{contradicts:{decision,cites:${JSON.stringify(acceptance[0])}}}:{})}],evidence:['read feed.py']}));`);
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
    const actual=JSON.parse(execFileSync(effective.executable,effective.args,{encoding:'utf8',timeout:5000,windowsHide:true}));
    launched.push(actual);
    mkdirSync(invocation.directory,{recursive:true});
    for (const [name,value] of Object.entries(receipts(invocation.id,invocation.directory,actual.cli,actual.model)))
      writeFileSync(join(invocation.directory,name+(name==='rollout'?'.jsonl':'.json')),
        name==='rollout'?value.map(row=>JSON.stringify(row)).join('\n'):JSON.stringify(value));
    writeFileSync(join(invocation.directory,'stdout.log'),JSON.stringify(preparedAnswers.get(invocation.id)));
    return {state:'completed',exitCode:0,directory:invocation.directory};
  };
  const server=await service(root);t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const holderReady=join(root,'holder-ready'),release=join(root,'release-holder');
  let checkRuntime,holder;
  if(exclusiveFull){
    checkRuntime=(await privateCheckRuntime(root,fileURLToPath(new URL('../../../',import.meta.url)))).activities;
    const holdingWorkspace=await git.create(project,randomUUID(),join(root,'sibling'));
    holder={...role('sibling-check',`fs.writeFileSync(${JSON.stringify(holderReady)},'ready');
      const ticker=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(ticker);},25);`),
      cwd:holdingWorkspace.path,checkName:'full',checkTier:'full',verificationSlot:true,exclusiveCheck:exclusiveCheckKey(repo,'full')};
  }
  let oldWorker,upgraded=false,prepareAttempts=0,remainderBindings=0;
  const repairAdmissions=[];
  const workerOptions={connection,taskQueue:id,activities:{...activities,
    executeInvocation:async invocation=>{
      if(oldWorker&&!upgraded&&invocation.stdin?.includes('Repair attempt')){
        upgraded=true;
        oldWorker.shutdown();
      }
      return preparedAnswers.has(invocation.id)?runDecisionFixture(invocation)
        :invocation.checkName&&checkRuntime?checkRuntime.executeInvocation(invocation):activities.executeInvocation(invocation);
    },
    stopInvocation:(spec,...args)=>(spec.checkName&&checkRuntime?checkRuntime:activities).stopInvocation(spec,...args),
    readAssignments:(...args)=>{
      if(args[0].stdin?.includes('Repair attempt'))repairAdmissions.push(args[5]);
      return activities.readAssignments(...args);
    },
    bindSplitRemainder:(...args)=>{
      remainderBindings++;
      return bindRemainder(...args);
    },
    prepareOrchestratorTriage:async request=>{
      prepareAttempts++;
      const real=await activities.prepareOrchestratorTriage(request);
      triages.push(real.context);
      if(oversizedAdr||missingRules&&real.finding?.includes(missingRules))return real;
      const output=typeof decision==='function'?decision(real.context):decision;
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
  const client=new Client({connection:server.connection});
  const team={id:'feed',outcome:ticketOutcome,acceptance:ticketAcceptance,directory:join(root,'team'),project,
    ...(boundRoles?{backend:{configuration,commands:Object.fromEntries(Object.entries(commands).map(([cli,command])=>[cli,{...command,args:[]}]))}}:{})};
  let route={state:join(root,'factory.sqlite'),admission:'temporal',attempt:'fixture'},intake='intake';
  if(exclusiveFull){
    const store=new FactoryStore(route.state);
    try{
      ensureTemporalRoute(store,project);
      intake=store.createIntake(project.id,ticketOutcome,{project}).id;
      route=store.temporalRouteForIntake(intake);
    }finally{store.close();}
  }
  const reviewSpec={invocation:verifier,base,project,repair:true,team,temporalRoute:route,ticket:{intake,key:'feed'},
    ...(exclusiveFull?{deliver:true}:{})};
  const seen=[];
  let handle;
  if(upgrade){
    const source=join(root,'pre-upgrade'),archive=join(root,'main.tar');
    const checkout=fileURLToPath(new URL('../../../',import.meta.url));
    mkdirSync(source);
    execFileSync('git',['archive','-o',archive,'05da125c','src','experiments/temporal','tsconfig.json','package.json'],{cwd:checkout});
    execFileSync('tar',['-xf','main.tar','-C','pre-upgrade'],{cwd:root});
    symlinkSync(join(checkout,'node_modules'),join(source,'node_modules'),'junction');
    const logger=Object.fromEntries(['log','trace','debug','info','warn','error'].map(name=>[name,()=>{}]));
    const workflowBundle=await bundleWorkflowCode({workflowsPath:join(source,'experiments','temporal','workflows.ts'),logger});
    oldWorker=await createFactoryWorker({...workerOptions,workflowBundle,shutdownGraceTime:'20 seconds'});
    const running=oldWorker.run(),deadline=new AbortController();
    try{
      handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,[],reviewSpec]});
      await Promise.race([running,delay(60_000,undefined,{signal:deadline.signal}).then(()=>assert.fail('the main repair did not start'))]);
    }finally{
      deadline.abort();
      oldWorker.shutdown();
      await running;
    }
    assert.ok(upgraded,'the main worker reached a live repair before replacement');
  }
  const worker=await createFactoryWorker({...workerOptions,...await factoryWorkflows()});
  const result=await worker.runUntil(async()=>{
    let sibling,ended;
    try{
      if(holder){
        sibling=await client.workflow.start('invocationProof',{workflowId:id+'-sibling',taskQueue:id,args:[holder]});
        for(let attempt=0;attempt<200&&!existsSync(holderReady);attempt++)await delay(100);
        assert.ok(existsSync(holderReady),'the sibling acquired the exclusive full-check lock');
      }
      handle??=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,[],reviewSpec]});
      ended=handle.result().then(value=>({value}),error=>({error}));
      for(let attempt=0;attempt<2000;attempt++){
        let reports;
        try{reports=await handle.query('workflowReports');}catch{/* Starting. */}
        if(reports)seen.push(reports);
        if(reports&&await drive?.(handle,reports,root,{prepareAttempts,triages,repairAdmissions}))continue;
        const done=await Promise.race([ended,delay(200).then(()=>undefined)]);
        if(done){
          if('error' in done)throw done.error;
          return {...done.value,reports:await handle.query('workflowReports')};
        }
      }
      assert.fail('the ticket did not finish');
    }catch(error){
      await handle?.cancel().catch(()=>{});
      await ended;
      throw error;
    }finally{
      if(sibling){
        writeFileSync(release,'continue');
        assert.equal((await sibling.result()).exitCode,0,'the sibling check finished and released the lock');
      }
    }
  });
  const lines=file=>existsSync(file)?readFileSync(file,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)):[];
  return {result,triages,reviews,seen,developer:lines(inputs),verifier:lines(verifierInputs),root,launched,repairAdmissions,prepareAttempts,remainderBindings};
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

test('default-off triage recommends the cleared narrowing ruling and records its dry-run outcome',{timeout:120_000},async t=>{
  const answer=answerOnce(suggestions=>{
    const recommended=suggestions.find(item=>item.recommended);
    assert.equal(recommended?.decision?.kind,'rule');
    assert.equal(recommended.decision.ruling.title,ruling.title);
    return recommended;
  });
  const {result,seen,developer}=await triageScenario(t,{autoApply:null,passWhen:'Settled by the owner, ruling 1',
    drive:async(handle,reports)=>{
      assert.ok(reports.decided?.every(decision=>decision.by==='owner')??true,'the Orchestrator applied the rule');
      if(reports.decided?.length||!reports.needs)return false;
      assert.equal(reports.needs.ask.ruleCard.summary[1],ruling.proposalSummary);
      assert.equal(reports.needs.autoApply?.wouldApply,true);
      assert.match(reports.needs.autoApply.reason,/cleared/);
      const {memo}=await handle.describe();
      assert.deepEqual(memo.triageAutoApply,{hold:reports.needs.id,...reports.needs.autoApply});
      return answer(handle,reports);
    }});
  assert.ok(seen.some(reports=>reports.needs?.ask),'the owner saw the proposal before it applied');
  assert.equal(result.verification.pass,true);
  assert.equal(result.reports.decided[0].by,'owner');
  assert.ok(developer.every(input=>!input.includes('Settled by Orchestrator')));
});

test('a second-rejection hold survives exclusive full-check contention without an extra repair',{timeout:120_000},async t=>{
  let approved=false,queued=false;
  const answer=answerOnce(suggestions=>suggestions.find(item=>item.recommended));
  const countAuthors=root=>readFileSync(join(root,'developer-inputs.jsonl'),'utf8').trim().split(/\r?\n/).length;
  const {result,developer,triages}=await triageScenario(t,{autoApply:false,exclusiveFull:true,passWhen:'Settled by the owner, ruling 1',
    drive:async(handle,reports,root)=>{
      if(reports.needs&&!approved){
        assert.equal(countAuthors(root),2,'the second rejection stopped source repair');
        assert.equal(reports.needs.ask?.ruleCard?.fullRule.includes(ruling.rule),true);
        assert.equal(reports.needs.autoApply?.wouldApply,true);
        assert.equal(reports.events.some(event=>event.check?.tier==='full'),false,'full checks require a signed review');
        await delay(250);
        assert.deepEqual((await handle.query('workflowReports')).needs,reports.needs);
        assert.equal(countAuthors(root),2);
        approved=await answer(handle,reports);
        return approved;
      }
      if(approved&&!queued){
        const check=reports.events.find(event=>event.stage==='Checking'&&event.check?.tier==='full');
        if(!check||!existsSync(join(check.directory,'verification-queued.json')))return false;
        assert.equal(existsSync(join(check.directory,'verification-started.json')),false);
        assert.equal(reports.needs,undefined);
        assert.equal(countAuthors(root),3,'only the accepted ruling starts another Developer attempt');
        await delay(250);
        assert.equal(existsSync(join(check.directory,'verification-started.json')),false);
        assert.equal((await handle.query('workflowReports')).needs,undefined);
        assert.equal(countAuthors(root),3);
        queued=true;
        writeFileSync(join(root,'release-holder'),'continue');
      }
      return false;
    }});
  assert.ok(approved&&queued,JSON.stringify(result.delivery??result.verification??result).slice(0,1200));
  assert.equal(developer.length,3);
  assert.equal(triages.length,1);
  assert.deepEqual(result.repairKinds,{verifier:2,check:0,merge:0});
  assert.equal(result.delivery?.status,'delivered');
  assert.equal(result.integrationChecks[0]?.exitCode,0);
});

const split={decision:'split',title:'Keep the capture separate',acceptance:[acceptance[0]],
  remainder:{outcome:'Document availability',acceptance:[acceptance[1]]},separable:'The documentation can be delivered separately.'};

test('off triage recommends the split without binding a remainder',{timeout:120_000},async t=>{
  const instruction='Owner: proceed on the current ticket.';
  let inspected=false;
  const {result,remainderBindings}=await triageScenario(t,{autoApply:false,decision:split,passWhen:instruction,drive:async(handle,reports)=>{
    if(inspected)return false;
    assert.equal(reports.decided?.length??0,0,'triage must wait for the owner');
    if(!reports.needs?.ask)return false;
    assert.equal(reports.needs.ask.suggestions.find(item=>item.recommended).decision?.kind,'split');
    assert.ok(reports.needs.ask.ruleCard?.fullRule.includes(split.remainder.outcome));
    assert.equal(reports.needs.autoApply?.wouldApply,true);
    assert.match(reports.needs.autoApply.reason,/cleared/);
    inspected=true;
    await handle.executeUpdate('amendAssignment',{args:[{instruction,expectedRevision:reports.controlRevision}]});
    return true;
  }});
  assert.equal(result.verification.pass,true);
  assert.ok(inspected);
  assert.equal(remainderBindings,0);
});

test('a failed owner split reopens the hold with the filing error and can be retried',{timeout:120_000},async t=>{
  const reason='The tracker is unavailable';
  let firstHold,answerId,attempts=0,retried=false;
  const {result,remainderBindings}=await triageScenario(t,{autoApply:false,decision:split,passWhen:'Settled by the owner: split',
    bindRemainder:()=>++attempts===1?{unconfirmed:reason}:{local:true},
    drive:async(handle,reports)=>{
      const hold=reports.needs;
      if(!hold?.ask||retried||hold.id===firstHold)return false;
      assert.equal(reports.decided?.length??0,0);
      if(firstHold){
        assert.deepEqual(hold.ask.failedAnswer,{id:answerId,reason});
        retried=true;
      }else{
        assert.equal(attempts,0);
        assert.equal(hold.ask.failedAnswer,undefined);
        firstHold=hold.id;
        answerId=hold.ask.suggestions.find(item=>item.decision?.kind==='split').id;
      }
      await handle.executeUpdate('answerHold',{args:[{hold:hold.id,answer:answerId,expectedRevision:reports.controlRevision}]});
      return true;
    }});
  assert.equal(remainderBindings,2);
  assert.equal(result.verification.pass,true);
  assert.equal(result.reports.decided[0].by,'owner');
});

test('orchestrator triage: a conservative ruling the reviewer clears is applied without the owner',{timeout:300_000},async t=>{
  const {result,triages,reviews,seen,developer}=await triageScenario(t);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,1500));
  assert.equal(triages.length,1);
  assert.equal(triages[0].stop,'replan');
  assert.equal(triages[0].recurringClass,mechanism);
  assert.equal(reviews.length,1,'an independent reviewer judged the ruling');
  assert.ok(seen.every(reports=>!reports.needs),'the owner was never asked');
  const [decided]=result.reports.decided;
  assert.equal(decided.title,'One accepted pubDate format');
  assert.equal(decided.status,'active');
  assert.equal(decided.by,'orchestrator');
  assert.deepEqual(decided.impact.nowRejected,['two-digit years','named zones']);
  assert.deepEqual(decided.scope,ruling.scope);
  assert.equal(decided.review.verdict,'no-conflict');
  assert.deepEqual(decided.review.overrules,[],'the decision records which earlier findings it overrules');
  assert.match(decided.id,/^D-/);
  assert.equal(developer.length,3,'two rejections, then one repair under the rule');
  assert.match(developer.at(-1),/Settled by Orchestrator \(conservative\), ruling 1 for "boundary: Feed pubDate parsing"/);
  assert.match(developer.at(-1),/Generate tests across the covered input class and its limits through the real entry point/);
  assert.deepEqual(decided.review.citations,[invariant],'architecture invariant past the old excerpt was recognized');
  assert.ok(result.reports.events.some(event=>event.stage==='Decided'&&/Orchestrator decided: One accepted pubDate format/.test(event.detail)));
});

test('orchestrator triage: a weakening ruling becomes one owner question, answered by hold and answer id',{timeout:300_000},async t=>{
  const {result,reviews,seen,developer}=await triageScenario(t,{
    decision:{...ruling,nowAccepted:['Release requests missing a previously required date']},
    passWhen:'Settled by the owner, ruling 1',drive:answerOnce(suggestions=>suggestions.find(item=>item.recommended))});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,1500));
  assert.equal(reviews.length,0,'a ruling the validator refuses is never offered for automatic review');
  const asked=seen.find(reports=>reports.needs?.ask).needs;
  assert.equal(asked.kind,'replan');
  assert.match(asked.ask.why,/newly accepts/);
  assert.match(asked.ask.ruleCard.summary[2],/Would allow Release requests/i);
  assert.ok(asked.ask.suggestions.every(item=>item.id&&item.amendment));
  assert.match(developer.at(-1),/Settled by the owner, ruling 1/);
  assert.equal(result.reports.decided[0].by,'owner');
});

test('orchestrator triage: cancelling the triage turn stops its process',{timeout:300_000},async t=>{
  let amended=false;
  const {result}=await triageScenario(t,{passWhen:'Owner: keep the acceptance as written.',
    // The Orchestrator's turn takes long; the owner amends meanwhile.
    triageScript:root=>`require('node:fs').writeFileSync(${JSON.stringify(join(root,'triage.pid'))},String(process.pid));setTimeout(()=>{},120000);`,
    drive:async(handle,reports,root)=>{
      const pid=join(root,'triage.pid');
      if(amended||!existsSync(pid))return false;
      amended=true;
      await handle.signal('amend','Owner: keep the acceptance as written.');
      const triage=Number(readFileSync(pid,'utf8'));
      const alive=()=>{try{process.kill(triage,0);return true;}catch{return false;}};
      for(let wait=0;wait<150&&alive();wait++)await delay(200);
      assert.equal(alive(),false,'the triage process was stopped');
      return true;
    }});
  assert.equal(amended,true);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
});

test('orchestrator triage: a ruling the reviewer objects to goes to the owner with the objection shown',{timeout:300_000},async t=>{
  // The review-1 case: acceptance also requires Z timestamps; classifying them as undated passes the text validator.
  const objection={...noConflict,verdict:'conflict',permitsForbidden:'yes',conflicts:[{source:'acceptance',line:acceptance[0],why:'Z timestamps are dated items the acceptance requires; the ruling refuses them'}],citations:[acceptance[0]]};
  const {result,reviews,seen,developer}=await triageScenario(t,{autoApply:false,review:objection,
    decision:{...ruling,rule:'A dated observation has a numeric offset. Classify Z observations as undated. Judge release requests only for dated observations.'},
    passWhen:'Owner: keep the acceptance as written.',drive:answerOnce(suggestions=>suggestions.find(item=>item.recommended))});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  assert.equal(reviews.length,1);
  const {ask:asked,autoApply}=seen.find(reports=>reports.needs?.ask).needs;
  assert.equal(autoApply?.wouldApply,false);
  assert.match(autoApply.reason,/requirement conflict/);
  assert.match(asked.why,/Z timestamps are dated items/);
  assert.equal(asked.review.verdict,'conflict');
  assert.match(asked.suggestions.find(item=>item.recommended).why,/Preserves the current rules/);
  assert.equal(result.reports.decided,undefined,'nothing was decided without the owner');
  assert.doesNotMatch(developer.at(-1),/Classify Z observations/);
});

test('orchestrator triage: Override revokes the decision by id, restores the brief and returns the ticket to the owner',{timeout:300_000},async t=>{
  let revoked=false,answered=false;
  const {result,developer}=await triageScenario(t,{passWhen:'Owner: keep the acceptance as written.',
    drive:async(handle,reports)=>{
      const active=reports.decided?.find(item=>item.status==='active');
      if(!revoked&&active){
        revoked=true;
        await handle.executeUpdate('revokeDecision',{args:[{decision:active.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      if(revoked&&!answered&&reports.needs?.ask){
        answered=true;
        assert.match(reports.needs.reason,/revoked decision D-/);
        const keep=reports.needs.ask.suggestions.find(item=>item.label==='Keep the acceptance');
        await handle.executeUpdate('answerHold',{args:[{hold:reports.needs.id,answer:keep.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      return false;
    }});
  assert.equal(revoked&&answered,true);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  const [decision]=result.reports.decided;
  assert.equal(decision.status,'revoked');
  assert.ok(decision.revokedAt);
  assert.doesNotMatch(developer.at(-1),/Settled by Orchestrator/,'the effective brief no longer contains the revoked ruling');
  assert.match(developer.at(-1),/Owner: keep the acceptance as written\./);
});

test('orchestrator triage: the first rejection after a rule returns its history for a scope decision',{timeout:300_000},async t=>{
  const scopeAnswer={decision:'ask-owner',question:'Which date formats should we support?',suggestions:[
    {label:'Keep the current formats',consequence:'The supported formats stay the same.',recommended:true,why:'It keeps the limits explicit.',amendment:'Owner: keep the existing date formats.'},
    {label:'Separate the other dates',consequence:'Review the other formats separately.',amendment:'Owner: separate the other date formats.'}]};
  const {result,triages,seen,verifier}=await triageScenario(t,{passWhen:'Owner: keep the existing date formats',contradict:true,
    decision:context=>context.afterRuling?scopeAnswer:ruling,drive:answerOnce(suggestions=>suggestions.find(item=>item.recommended))});
  assert.ok(verifier.some(input=>/Settled by Orchestrator/.test(input)),'the Verifier reviewed under the ruling');
  assert.equal(triages.length,2);
  assert.equal(triages[1].afterRuling,true);
  assert.match(triages[1].ledger,/Z timestamps are refused/);
  assert.equal(triages[1].contradiction?.cites,acceptance[0]);
  assert.match(triages[1].priorRules[0],/Out of scope, not a finding/);
  const asked=seen.find(reports=>reports.needs?.ask).needs;
  assert.match(asked.reason,/same problem returned after a rule was applied/);
  assert.equal(result.reports.decided.length,1);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
});

test('orchestrator triage: an undefined term skips repair and one malformed answer is corrected',{timeout:300_000},async t=>{
  const {result,triages,developer}=await triageScenario(t,{undefinedTerm:true,
    decision:context=>context.previousError?ruling:{...ruling,nowAccepted:'nothing'}});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,2,'initial implementation followed by scoped repair');
  assert.match(triages[0].reason,/does not define "dated item"/);
  assert.match(triages[1].previousError,/impact statement/);
  assert.equal(triages.length,2);
});

test('orchestrator triage: the Developer can request a rule instead of patching one example',{timeout:300_000},async t=>{
  const {result,triages,developer}=await triageScenario(t,{developerAsks:true});
  assert.equal(result.verification.pass,true);
  assert.equal(triages.length,1);
  assert.match(triages[0].reason,/does not define "dated item"/);
  assert.match(developer[1],/return rulingRequest/);
});

test('unrelated date-reader and amount-writer findings do not stop workflow repair under boundary: validation',{timeout:120_000},async t=>{
  const {result,triages,developer}=await triageScenario(t,{className:'boundary: validation',roundFindings:[
    {finding:'Date reader accepts invalid dates',readingPoint:'readDate'},
    {finding:'Amount writer emits invalid totals',readingPoint:'writeAmount',repeatOf:'F1'},
  ],drive:(_handle,_reports,_root,{triages})=>assert.equal(triages.length,0,'unrelated findings stopped repair')});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,3);
  assert.equal(triages.length,0);
});

for(const [name,options,problem] of [
  ['an oversized pinned ADR',{oversizedAdr:true},/docs\/adr\/oversized\.md.*8 MiB/],
  ['a missing configured rules file',{missingRules:'rules/required.md'},/rules\/required\.md.*pinned/],
])test(`${name} reaches the owner after a single triage preparation`,{timeout:120_000},async t=>{
  const instruction='Owner: proceed with the readable requirement sources.';
  let answered=false;
  const {prepareAttempts,seen,result}=await triageScenario(t,{...options,undefinedTerm:true,passWhen:instruction,
    drive:async(handle,reports,_root,{prepareAttempts})=>{
      assert.ok(prepareAttempts<=1,'the unreadable ADR retried triage preparation');
      if(answered||!reports.needs)return false;
      assert.match(reports.needs.reason,problem);
      assert.match(reports.needs.findings[0],problem);
      assert.equal(reports.decided?.length??0,0);
      answered=true;
      await handle.executeUpdate('amendAssignment',{args:[{instruction,expectedRevision:reports.controlRevision}]});
      return true;
    }});
  assert.equal(prepareAttempts,1);
  assert.ok(seen.some(reports=>reports.needs));
  assert.equal(result.verification.pass,true);
});

test('a main workflow replays and continues its live repair with legacy triage rules',{timeout:120_000},async t=>{
  const {result,repairAdmissions,triages}=await triageScenario(t,{upgrade:true,roundFindings:[
    {finding:'Date reader accepts invalid dates',readingPoint:'readDate'},
  ],drive:(_handle,_reports,_root,{repairAdmissions})=>{
    assert.deepEqual(repairAdmissions.filter(Boolean),[],'a replayed legacy workflow enabled rulingRequest in a live repair');
  }});
  assert.ok(repairAdmissions.length);
  assert.equal(result.verification.pass,true);
  assert.equal(triages.length,0);
});

const rulingCases=[
  {term:'fast architecture check name resolution',finding:'The lint missed an annotated assignment.',
    criterion:'An adapter owns external access. The fast architecture check guards the ordinary Python binding forms.',
    rule:'Resolve names using Python symtable scopes.',
    forms:['direct import','import alias','annotated assignment','enclosing-scope binding','parameter binding'],
    outOfScope:'Adversarial dynamic indirection is outside static lint coverage and still subject to the behavioral check.',
    result:'The fast check resolves the annotated assignment in its Python scope.'},
  {term:'labelled wire credit',finding:'A Northwire credit after the story body was counted as independent corroboration.',
    criterion:'Credited Northwire or Metro Press wire copy counts as one source.',
    rule:'Recognize bounded Northwire and Metro Press credit tokens. Position, label, delimiter, prefix and suffix no longer matter.',
    predicate:'The normalized credit contains the standalone token Northwire or the adjacent tokens Metro Press',
    outOfScope:'Lookalike substrings do not count as credits.',
    result:'The Northwire copy after the body counts as one wire source.'},
  {term:'one sentence',finding:'A standfirst with an abbreviation passed as one sentence.',
    criterion:'A standfirst must be one sentence.',
    rule:'Require one terminal mark. Refuse internal full stops except between digits.',
    predicate:'The standfirst has one terminal punctuation mark and no other full stops outside digit pairs',
    outOfScope:'Abbreviations with a full stop outside digit pairs are refused.',
    result:'The standfirst with an abbreviation is rejected.'},
];
for(const example of rulingCases)test(`A conservative ruling clears ${example.term} on distinct executed model families`,{timeout:120_000},async t=>{
  const proposal={...ruling,title:example.term,mechanism:`boundary: ${example.term}`,rule:example.rule,
    readingPoint:`One reader for ${example.term}.`,test:`Generate cases through the real entry point. ${example.result}`,
    verifier:example.result,verifierScope:`Check the stated scope of ${example.term}.`,narrows:`the cases covered by ${example.term}`,
    nowRejected:[],acceptanceLinesTouched:[example.criterion],problemSummary:example.finding,proposalSummary:example.rule,
    scope:{risk:'ordinary',outOfScope:example.outOfScope,...(example.forms?{forms:example.forms}:{test:{domain:example.term,predicate:example.predicate}})}};
  const {result,reviews,launched,developer}=await triageScenario(t,{decision:proposal,boundRoles:true,undefinedTerm:true,
    className:proposal.mechanism,term:example.term,finding:example.finding,ticketOutcome:example.criterion,ticketAcceptance:[example.criterion],
    review:{...noConflict,citations:[example.criterion],cases:[{finding:'F1',decided:example.result}]},
    drive:(_handle,reports)=>{assert.equal(reports.needs,undefined,JSON.stringify(reports.needs));}});
  assert.equal(result.verification.pass,true);
  assert.deepEqual(launched.map(({cli,model})=>[cli,model]),[['codex','gpt-6-luna'],['claude','claude-haiku-5-5']]);
  assert.ok(launched[1].args.includes('--model')&&launched[1].args.includes('claude-haiku-5-5'));
  const [record]=result.reports.decided;
  assert.ok(reviews[0].prompt.includes(record.text)&&developer.at(-1).includes(record.text));
  assert.deepEqual(record.review.models,{proposer:'codex:luna',reviewer:'claude:haiku'});
});

const credential={...ruling,title:'Bound credential representations',mechanism:'boundary: credential reader',
  rule:'Inspect only plain text, escaped JSON and UTF-32.',readingPoint:'The credential reader owns the covered formats.',
  test:'Check the three formats through import and inspect the resulting diagnostic.',verifier:'Confirm a credential does not enter a diagnostic.',
  verifierScope:'Check the listed inbound formats through import.',narrows:'the set of inbound encodings',nowRejected:[],
  problemSummary:'A credential reached an import diagnostic.',proposalSummary:'Check three inbound encodings.',
  scope:{risk:'security',forms:['plain text','escaped JSON','UTF-32'],outOfScope:'Other encodings are refused.',
    residualRisk:'Unsupported encodings could contain credential-like text.'}};
const credentialTicket={className:credential.mechanism,term:'credential encoding',finding:'An encoded credential reached an import diagnostic.',
  ticketOutcome:'Import credentials safely',ticketAcceptance:['Imported credentials stay out of diagnostics.']};

test('Triage rejects an open-ended credential rule twice before holding for the owner',{timeout:120_000},async t=>{
  let held=false;
  const {result,triages,reviews,developer}=await triageScenario(t,{boundRoles:true,undefinedTerm:true,...credentialTicket,
    decision:{...credential,rule:'Inspect any representation the application reads.'},passWhen:'Owner: keep the current credential limits.',
    drive:async(handle,reports)=>{
      if(held||!reports.needs)return false;
      held=true;
      await handle.signal('amend','Owner: keep the current credential limits.');
      return true;
    }});
  assert.equal(held,true);
  assert.equal(result.verification.pass,true);
  assert.equal(triages.length,2);
  assert.equal(triages[1].previousError,'unbounded');
  assert.deepEqual(reviews,[]);
  assert.ok(developer.every(input=>!input.includes('Inspect any representation')));
});

test('Triage sends a credential follow-up that permits new inputs to owner approval',{timeout:120_000},async t=>{
  const {result,triages,reviews,seen}=await triageScenario(t,{boundRoles:true,undefinedTerm:true,...credentialTicket,
    decision:context=>context.afterRuling?{...credential,scopeDecision:true,nowAccepted:['CSV quote doubling'],
      rule:'Inspect plain text, escaped JSON, UTF-32 and CSV with doubled quotation marks.',
      scope:{...credential.scope,forms:[...credential.scope.forms,'CSV quote doubling']}}:credential,
    passWhen:'Owner: keep the acceptance as written.',drive:async(handle,reports)=>{
      const needs=reports.needs;
      if(!needs)return false;
      assert.match(needs.ask?.why??'',/newly accepts/);
      assert.equal(needs.ask.suggestions.find(option=>option.decision)?.recommended,undefined);
      const answer=needs.ask.suggestions.find(option=>!option.decision);
      await handle.executeUpdate('answerHold',{args:[{hold:needs.id,answer:answer.id,expectedRevision:reports.controlRevision}]});
      return true;
    }});
  assert.equal(result.verification.pass,true);
  assert.deepEqual(triages.map(ctx=>ctx.afterRuling===true),[false,true]);
  assert.equal(reviews.length,1);
  assert.ok(seen.some(reports=>reports.needs?.ask?.ruleCard));
  assert.equal(result.reports.decided.length,1);
});
