import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreTestSkip} from '../fixture-prerequisites.ts';
import {loadProject} from '../../src/project/project.ts';
import {execFileSync,spawnSync} from 'node:child_process';
import {cpSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {ApplicationFailure,Context} from '@temporalio/activity';
import {setTimeout} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {defaultPayloadConverter} from '@temporalio/common';
import {NativeConnection,Worker} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {copilotCommand} from '../../src/agents/copilot.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {sharedTemporalService,factoryWorkflows} from './service.mjs';

const startTemporal=sharedTemporalService();

// A failed assertion inside an Activity must fail the run at once instead of being retried until the file times out.
const failFast=activity=>async(...args)=>{
  try{return await activity(...args);}
  catch(error){if(error?.code==='ERR_ASSERTION')throw ApplicationFailure.nonRetryable(String(error.message),'TestAssertion');throw error;}
};
/** One local-delivery scenario; delivery.test.mjs and delivery-recovery.test.mjs each register a coherent half. */
export function deliveryCase(kind){test(`Temporal reconciles ${kind} verified local delivery`,{skip: herdrCoreTestSkip(`Temporal reconciles ${kind} verified local delivery`)},async t=>{
  const lean=kind.startsWith('lean-');
  if(lean&&spawnSync('lean',['--version']).status!==0){
    if(process.env.CRUCIBLE_REQUIRE_LEAN==='1')assert.fail('CI requires Lean');
    return t.skip('Lean CLI unavailable');
  }
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-delivery-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');
  await git.command(repo,'config','user.email','proof@example.invalid');writeFileSync(join(repo,'README.md'),'Baseline');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'delivery',repo,target:'main',checks:[{name:'documentation',kind:'test',executable:process.execPath,
    ...(kind==='integration-failure'?{runOnIntegration:true}:{}),
    args:['-e',`require('node:assert/strict').equal(require('node:fs').readFileSync('README.md','utf8'),'Complete usage example');if(require('node:fs').existsSync(${JSON.stringify(join(root,'integration-fails'))}))process.exit(1);`]}]};
  if(lean){
    cpSync('docs/examples/lean',repo,{recursive:true});
    writeFileSync(join(repo,'escrow.mjs'),'export function release(pending){return {next:pending,paid:pending}}');
    await git.command(repo,'add','.');
    await git.command(repo,'commit','-m','Capture escrow policy and initial implementation');
    const config=join(repo,'crucible.json');
    if(kind==='lean-revised'){
      // An owner updates the baseline on the target before the next assignment captures its checks.
      const proof=join(repo,'Escrow.lean');
      writeFileSync(proof,readFileSync(proof,'utf8')+'\ntheorem closed : (release false).2 = false := by simp [release]\n');
      const policy=JSON.parse(readFileSync(config,'utf8'));
      policy.checks[0].theorems.push('closed');
      policy.checks[0].sha256=execFileSync(process.execPath,['digest.mjs'],{cwd:repo,encoding:'utf8'}).trim();
      writeFileSync(config,JSON.stringify(policy));
      await git.command(repo,'commit','-am','Approve the revised escrow guarantee');
    }
    project.checks=loadProject(config).checks;
  }
  // The candidate itself declares a property test that the captured checks do not have (#1173).
  const property=kind.startsWith('property-');
  const projectChecks=kind.startsWith('project-checks');
  const contribution=kind==='project-checks-contribution';
  const receiptRace=kind==='project-checks-race';
  const policyChange=kind==='project-checks-policy-change';
  if(projectChecks){
    project.timeouts={check:4500000};
    if(receiptRace)project.checks[0].runOnIntegration=true;
    project.checks.push({name:'JavaScript behavior',kind:'test',executable:process.execPath,
      ...(receiptRace?{timeoutMs:9000}:{}),
      args:['-e',"require('node:assert/strict').equal(require('./increment.cjs')(3),4)"]});
  }
  if(contribution||kind==='project-checks')for(const check of project.checks)check.runOnContribution=false;
  if(kind==='empty-checks')project.checks=[];
  const base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner'));
  writeFileSync(join(repo,'user-notes.txt'),'Preserve unfinished user notes');
  if(kind==='dirty-target')writeFileSync(join(repo,'README.md'),'Preserve unfinished tracked edits');
  const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
  const client=new Client({connection:server.connection, namespace: server.namespace}),id=randomUUID();
  const author={id,directory:join(root,'author'),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
    args:['-e',String.raw`const fs=require('node:fs'),cp=require('node:child_process');fs.writeFileSync('README.md','Complete usage example');
      ${property?`fs.writeFileSync('crucible.json',${JSON.stringify(JSON.stringify({id:'delivery',repo:'.',target:'main',checks:[
        {name:'DOC-001 property test',kind:'property',executable:process.execPath,args:['-e',`process.exit(${kind==='property-broken'?1:0})`]}]}))});`:''}
      ${lean?"fs.writeFileSync('escrow.mjs','export function release(pending){return {next:false,paid:pending}}');":''}
      ${kind==='lean-weakened'?"fs.writeFileSync('Escrow.lean','theorem releaseOnce : True := trivial');fs.writeFileSync('check.mjs','');":''}
      ${projectChecks?`fs.writeFileSync('increment.cjs',${JSON.stringify(kind==='project-checks-git-failure'?'module.exports=value=>value+1;\n<<<<<<< ours\n=======\n>>>>>>> theirs\n':'module.exports=value=>value+1;\n')});`:''}
      fs.appendFileSync(${JSON.stringify(join(root,'authors'))},'author\n');cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m','candidate']);`]};
  const verdictMarker='Detailed independent verifier output kept in its artifact';
  const largeEvidence=kind==='large-verdict'
    ?`${JSON.stringify(verdictMarker.split(' '))}.join(' ')+' source evidence'.repeat(20000)`
    :"'Inspected committed usage example'";
  const reviewer={id:randomUUID(),directory:join(root,'reviewer'),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
    args:['-e',String.raw`const fs=require('node:fs'),cp=require('node:child_process');require('node:assert/strict').equal(fs.readFileSync('README.md','utf8'),'Complete usage example');
      ${kind==='project-checks'?`fs.appendFileSync(${JSON.stringify(join(root,'reviews'))},${JSON.stringify('review\n')});`:''}
      const candidate=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
      const verdict={candidate,pass:true,findings:[],evidence:[${largeEvidence}]};
      ${projectChecks?String.raw`
        const assert=require('node:assert/strict');
        const context=JSON.parse(fs.readFileSync(0,'utf8').split('Verification candidate:\n')[1]);
        assert.equal(context.genericQualityReview,undefined,'A plain verdict needs no policy fingerprint');
        assert.equal(context.deterministicGate,true,'The deterministic project checks precede the code review');
        assert.deepEqual(context.checks.map(check=>[check.exitCode,check.execution.timeoutMs]),
          ${contribution}?[]:${receiptRace}?[[0,4500000],[0,9000]]:[[0,4500000],[0,4500000]]);
      `:''}
      console.log(JSON.stringify(verdict));`]};
  const review={invocation:reviewer,base,project,deliver:!contribution,sourceContribution:contribution};
  if(kind==='bound-source-review'){
    const previousHome=process.env.COPILOT_HOME;
    process.env.COPILOT_HOME=join(root,'copilot');
    t.after(()=>{if(previousHome===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previousHome;});
    const instructions=captureInstructions(root),acceptance=['Preserve the usage example'];
    const command=copilotCommand('verifier',{id,phase:'Verifying',generation:1,briefRevision:1,effect:'change',
      outcome:acceptance[0],acceptance,instructions,workspace},project);
    const script=join(root,'native-verifier.cjs');
    writeFileSync(script,String.raw`
      const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
      process.once('uncaughtException',error=>{fs.writeFileSync(${JSON.stringify(join(root,'native-verifier-error.log'))},String(error.stack));process.exit(1);});
      const session=process.argv[process.argv.indexOf('--session-id')+1],prompt=process.argv[process.argv.indexOf('-i')+1];
      const directory=process.argv[process.argv.lastIndexOf('--add-dir')+1];
      const input=fs.readFileSync(path.join(directory,'stdin.txt'),'utf8');
      const context=JSON.parse(input.split('\n\nVerification candidate:\n').at(-1).split('\n')[0]);
      const fixture=JSON.parse(input.split('\n\nAssignment:\n').at(-1).split('\n\nBefore returning the role')[0]);
      assert.deepEqual(fixture.reviewBinding,{candidate:context.candidate,base:context.base,briefRevision:1,policyHash:context.policyHash});
      assert.equal(fs.readFileSync('README.md','utf8'),'Complete usage example');
      const state=path.join(process.env.COPILOT_HOME,'session-state',session);fs.mkdirSync(state,{recursive:true});
      const event=(type,data)=>fs.appendFileSync(path.join(state,'events.jsonl'),JSON.stringify({type,data})+'\n');
      event('session.start',{sessionId:session,copilotVersion:'1.0.105',context:{cwd:process.cwd()}});
      event('user.message',{content:prompt});
      event('assistant.message',{content:JSON.stringify({candidate:context.candidate,pass:true,findings:[],evidence:['Inspected the required example'],
        mvpReview:{version:1,binding:fixture.reviewBinding,findings:[]}})});
      event('assistant.turn_end',{turnId:'checked'});
      process.stdin.setRawMode(true);process.stdin.on('data',data=>{if(data.toString().includes('/exit'))process.exit(0)});
    `);
    Object.assign(reviewer,{...command,executable:process.execPath,args:[script],mvpMode:'review',codebaseMemory:false,timeoutMs:30000});
    review.team={id,outcome:acceptance[0],acceptance,briefRevision:1,project,owner:id,directory:join(root,'team')};
    author.args[1]+="console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()}));";
  }
  let attempts=0,changedVerdict,raced,raceEvents,stalePolicy,lostReceipts=0;
  if(kind==='large-context'){
    author.stdin='Retained author context\n'+'a'.repeat(1200000);
    reviewer.stdin='Retained reviewer context\n'+'r'.repeat(450000);
  }
  const child={id:randomUUID(),directory:join(root,'child'),cwd:root,executable:process.execPath,timeoutMs:15000,
    args:['-e',"console.error('Required research failed');process.exit(1)"]};
  const intermediary={...child,id:randomUUID(),directory:join(root,'intermediary'),args:['-e',"console.log('Parent contribution returned')"]};
  const children=kind==='failed-child'?[{invocation:child}]:kind==='failed-grandchild'?[{invocation:intermediary,children:[{invocation:child}]}]:[];
  try{
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),
      activities:{...activities,
      // The target environment changes after the candidate's own check passed, so only the fresh integration run fails.
      executeInvocation:async invocation=>{
        const observed=await activities.executeInvocation(invocation);
        if(kind==='integration-failure'&&/-check-\d+$/.test(invocation.id)&&observed.exitCode===0)
          writeFileSync(join(root,'integration-fails'),'Required integration check now fails');
        return observed;
      },
      deliverCandidate:failFast(async(...args)=>{
        if(policyChange&&!stalePolicy){
          const [owner,review,outcome,policy,...rest]=args;
          stalePolicy={checks:outcome.checks,verification:outcome.verification};
          const refresh=await activities.deliverCandidate(owner,review,outcome,{...policy,policyHash:'a'.repeat(64)},...rest);
          assert.equal(await git.target(project),base);
          return refresh;
        }
        if(receiptRace&&!raced){
          raced=true;
          const [,review,outcome,policy]=args,receipt=outcome.checks[1],spec=policy.checks[1];
          assert.notEqual(outcome.integrationChecks[0].invocation,outcome.checks[0].invocation);
          assert.equal(outcome.integrationChecks[1].reusedFrom,receipt.invocation);
          const reusable=(check,evidence,policyHash=policy.policyHash)=>activities.canReuseCheck(check,evidence,
            outcome.verification.candidate,review.base,policyHash);
          assert.equal(await reusable(spec,{...receipt,base:receipt.candidate}),false);
          assert.equal(await reusable(spec,{...receipt,candidate:receipt.base}),false);
          assert.equal(await reusable(spec,{...receipt,exitCode:1}),false);
          assert.equal(await reusable(spec,receipt,'changed policy'),false);
          assert.equal(await reusable({...spec,args:['-e','process.exit(1)']},receipt),false);
          const environmentFile=join(receipt.directory,'started.json'),environment=readFileSync(environmentFile);
          writeFileSync(environmentFile,JSON.stringify({...JSON.parse(environment),checkEnvironment:'0'.repeat(64)}));
          try{assert.equal(await reusable(spec,receipt),false);}
          finally{writeFileSync(environmentFile,environment);}
          unlinkSync(join(receipt.directory,'result.json'));
          const recheck=await activities.deliverCandidate(...args);
          assert.deepEqual(recheck,{status:'recheck',index:1});
          assert.equal(await git.target(project),base);
          return recheck;
        }
        if(kind==='project-checks'){
          const [owner,review,outcome,...rest]=args;
          const incomplete=await activities.deliverCandidate(owner,review,{...outcome,integrationChecks:outcome.integrationChecks.slice(1)},...rest);
          assert.equal(incomplete.status,'unavailable');
          assert.match(incomplete.finding,/Required check evidence is incomplete/);
          const file=join(reviewer.directory,'stdout.log'),original=readFileSync(file,'utf8');
          const changed=JSON.parse(original);
          changed.evidence=['A different verdict'];
          writeFileSync(file,JSON.stringify(changed)+'\n');
          try{
            const rejected=await activities.deliverCandidate(...args);
            assert.equal(rejected.status,'unavailable');
            assert.match(rejected.finding,/Independent verdict changed/);
            assert.equal(await git.target(project),base);
          }finally{writeFileSync(file,original);}
        }
        if(kind==='bound-source-review')assert.ok(args[5],'The bound source review reaches delivery');
        if(kind==='large-verdict'){
          const file=join(reviewer.directory,'stdout.log'),original=readFileSync(file,'utf8');
          assert.ok(original.includes(verdictMarker));
          const changed=JSON.parse(original);
          changed.evidence[0]+=' Changed after the original independent verdict.';
          writeFileSync(file,JSON.stringify(changed)+'\n');
          try{
            changedVerdict={result:await activities.deliverCandidate(...args),target:await git.target(project)};
          }finally{writeFileSync(file,original);}
        }
        if(kind==='uncertain-effect'){
          // The dropped completion persists across Activity attempts.
          const original=HerdrAdapter.prototype.observe;
          HerdrAdapter.prototype.observe=async function(handle){
            const observed=await original.call(this,handle);
            if(handle.id.endsWith('-publication')&&observed.state==='completed'&&observed.exitCode===0){
              lostReceipts++;unlinkSync(join(handle.directory,'result.json'));
              return {state:'interrupted',failure:'Native publication completion record unavailable'};
            }
            return observed;
          };
          try{const first=await activities.deliverCandidate(...args);assert.equal(first.status,'unavailable');
            const second=await activities.deliverCandidate(...args);assert.equal(lostReceipts,1,'Retained uncertainty must prevent another Git writer');return second;
          }finally{HerdrAdapter.prototype.observe=original;}
        }
        if(kind==='cancel-before-publish'){
          const original=GitDelivery.prototype.command;let delayed=false;
          GitDelivery.prototype.command=async function(...input){
            if(!delayed){
              delayed=true;
              writeFileSync(join(root,'delivery-started'),'revalidating');
              const signal=Context.current().cancellationSignal;
              await setTimeout(120_000,undefined,{signal});
              assert.fail('The publication Activity did not observe cancellation');
            }
            return original.call(this,...input);
          };
          try{return await activities.deliverCandidate(...args);}finally{GitDelivery.prototype.command=original;}
        }
        const result=await activities.deliverCandidate(...args);attempts++;
        if(kind==='lost-ack'&&attempts===1&&result.status==='delivered')throw Error('Simulated lost Activity completion after observed Git publication');
        return result;
      })}});
    const workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,children,review]});
    if(kind==='cancel-before-publish'){
      await worker.runUntil(async()=>{
        const deadline=Date.now()+180_000;
        try{
          while(!existsSync(join(root,'delivery-started'))&&Date.now()<deadline)await setTimeout(50);
          assert.ok(existsSync(join(root,'delivery-started')),'Wait for the publication Activity to reach revalidation');
        }finally{await workflow.cancel();}
        await assert.rejects(workflow.result(),/cancel/i);
      });
      assert.equal(await git.target(project),base);return;
    }
    const result=await worker.runUntil(async()=>{
      if(kind==='dirty-target'){
        const deadline=Date.now()+30_000;
        let hold;
        while(Date.now()<deadline&&(await workflow.describe()).status.name==='RUNNING'){
          hold=(await workflow.query('workflowReports')).needs;
          if(hold)break;
          await setTimeout(100);
        }
        assert.equal(hold?.kind,'recheck');
        assert.match(hold.reason,/^Commit or stash "README\.md"\. These are changes in your own folder .+ that were never committed\./);
        assert.equal(await git.target(project),base);
        assert.equal(readFileSync(join(repo,'README.md'),'utf8'),'Preserve unfinished tracked edits');
        writeFileSync(join(repo,'README.md'),'Baseline');
        assert.deepEqual(await workflow.executeUpdate('recheck',{args:[{hold:hold.id}]}),{status:'recheck-requested'});
      }
      if(receiptRace){
        const result=await workflow.result();
        ({events:raceEvents}=await workflow.query('workflowReports'));
        return result;
      }
      if(kind!=='large-context')return workflow.result();
        while((await workflow.describe()).status.name==='RUNNING'){
          const history=await workflow.fetchHistory();
          const failure=history.events.find(event=>event.workflowTaskFailedEventAttributes?.failure?.message?.includes('payload'));
          assert.equal(failure,undefined,'Publication must not duplicate retained context beyond Temporal payload limits');
          await setTimeout(100);
        }
        return workflow.result();
    });
    if(kind==='bound-source-review'||kind==='project-checks'||receiptRace||policyChange)await Worker.runReplayHistory({...await factoryWorkflows()},await workflow.fetchHistory(),id);
    const candidate=await git.candidate(workspace.path);
    if(contribution){
      assert.equal(result.verification.pass,true,JSON.stringify(result.verification));
      assert.deepEqual(result.checks,[]);
      assert.deepEqual(result.assignment,{effect:'change',phase:'Contributed',candidate,base});
      assert.equal(await git.target(project),base);
      return;
    }
    if(projectChecks&&kind!=='project-checks'&&!receiptRace&&!policyChange){
      assert.equal(result.verification.status,'unavailable');
      assert.match(result.verification.findings.join('\n'),/leftover Git conflict markers/);
      assert.equal(existsSync(reviewer.directory),kind!=='project-checks-git-failure');
      assert.equal(await git.target(project),base);
      return;
    }
    if(kind==='project-checks'){
      assert.equal(readFileSync(join(root,'reviews'),'utf8'),'review\n');
      assert.equal(result.checks.length,2);
      assert.equal(result.integrationChecks.length,2);
      assert.deepEqual(result.integrationChecks.map(check=>check.reusedFrom),result.checks.map(check=>check.invocation));
      assert.ok(result.integrationChecks.every(check=>!existsSync(check.directory+'-integration')));
      assert.equal(await git.command(repo,'show','main:increment.cjs'),'module.exports=value=>value+1;');
      console.log('Matching receipt delivery:',JSON.stringify({base,candidate,review:result.verification.directory,
        checks:result.checks.map(check=>({invocation:check.invocation,exitCode:check.exitCode,policyHash:check.policyHash})),
        reused:result.integrationChecks.map(check=>check.reusedFrom),delivered:await git.target(project)}));
    }
    if(receiptRace){
      assert.ok(raced);
      assert.deepEqual(result.integrationChecks.map(check=>check.reusedFrom),[undefined,undefined]);
      assert.ok(result.integrationChecks.every((check,index)=>check.invocation!==result.checks[index].invocation));
      const recheck=raceEvents.filter(event=>event.invocation===result.integrationChecks[1].invocation&&event.check);
      assert.deepEqual(recheck.map(({stage,check})=>({stage,...check})),[
        {stage:'Checking',position:2,total:2,phase:'integration',tier:'fast',name:'JavaScript behavior',checkWorkspace:'clean'},
        {stage:'CheckPassed',position:2,total:2,phase:'integration',tier:'fast',name:'JavaScript behavior',checkWorkspace:'clean'},
      ]);
    }
    if(policyChange){
      assert.equal(result.verification.candidate,stalePolicy.verification.candidate);
      assert.notEqual(result.verification.directory,stalePolicy.verification.directory);
      assert.ok(result.checks.every((check,index)=>check.invocation!==stalePolicy.checks[index].invocation));
    }
    if(kind==='empty-checks'){
      // No configured check is a project configuration error: the outcome stops before any delivery attempt.
      assert.equal(result.delivery,undefined);
      assert.equal(result.verification.status,'unavailable');
      assert.match(result.verification.findings.join('\n'),/Declare at least one command under `checks`/);
      assert.equal(await git.target(project),base);
      return;
    }
    if(kind==='lean-weakened'){
      assert.notEqual(result.delivery?.status,'delivered');
      assert.equal(await git.target(project),base);
      assert.match(readFileSync(join(author.directory,'check-0','stderr.log'),'utf8'),/Protected Lean inputs changed/);
      return;
    }
    if(property){
      // Its own result, beside the captured check, on the ticket that adds it.
      assert.deepEqual(result.checks.map(check=>[check.name,check.property,check.exitCode]),
        [['documentation',undefined,0],['DOC-001 property test',true,kind==='property-broken'?1:0]]);
      if(kind==='property-broken'){
        assert.notEqual(result.delivery?.status,'delivered');
        assert.equal(await git.target(project),base);
        return;
      }
      assert.deepEqual(result.integrationChecks.map(check=>check.name),['documentation','DOC-001 property test']);
    }
    if(lean){
      const receipt=result.integrationChecks.at(-1);
      assert.equal(receipt?.exitCode,0,JSON.stringify(result.integrationChecks));
      assert.equal(receipt.reusedFrom,undefined);
      if(kind==='lean-revised')assert.match(readFileSync(join(author.directory,'check-0','stdout.log'),'utf8'),/'closed'/);
    }
    const blocked=['integration-failure','uncertain-effect','failed-child','failed-grandchild'].includes(kind);
    const nativeError=join(root,'native-verifier-error.log');
    assert.equal(result.delivery?.status,blocked?'unavailable':'delivered',JSON.stringify({delivery:result.delivery,
      verification:result.verification,emulator:existsSync(nativeError)?readFileSync(nativeError,'utf8'):undefined}));
    assert.equal(await git.target(project),blocked&&kind!=='uncertain-effect'?base:candidate);
    assert.equal(readFileSync(join(repo,'README.md'),'utf8'),blocked&&kind!=='uncertain-effect'?'Baseline':'Complete usage example');
    assert.equal(readFileSync(join(repo,'user-notes.txt'),'utf8'),'Preserve unfinished user notes');
    assert.equal(readFileSync(join(root,'authors'),'utf8'),'author\n');
    if(kind==='failed-child'||kind==='failed-grandchild'){
      assert.equal(result.verification.status,'unavailable');
      const failed=kind==='failed-child'?result.contributions[0]:result.contributions[0].contributions[0];
      assert.equal(failed.exitCode,1);
      assert.ok(result.verification.findings.some(finding=>finding.includes(child.directory)),'Retain the failed contribution identity');
      assert.equal(existsSync(reviewer.directory),false,'Unresolved required work must not reach final verification');
      assert.match(readFileSync(join(author.directory,'stdin.txt'),'utf8'),/Returned contributions/,'Owner must still receive failure evidence');
      assert.notEqual(candidate,base,'Preserve owner work for recovery');
    }
    if(!blocked){
      assert.equal(result.delivery.commit,candidate);
    }
    if(!blocked||kind==='uncertain-effect'){
      assert.equal((await git.command(repo,'reflog','show','--format=%H','refs/heads/main')).split('\n').filter(value=>value===candidate).length,1);
    }
    if(kind==='large-verdict'){
      assert.equal(changedVerdict?.result.status,'unavailable');
      assert.match(changedVerdict.result.finding,/Independent verdict changed/);
      assert.equal(changedVerdict.target,base);
      assert.match(result.verification.verdictSha256,/^[a-f0-9]{64}$/);
      assert.ok(Buffer.byteLength(JSON.stringify(result.verification))<8192);
      assert.ok(readFileSync(join(reviewer.directory,'stdout.log'),'utf8').includes(verdictMarker));
      const history=await workflow.fetchHistory();
      for(const event of history.events){
        const payloads=event.activityTaskScheduledEventAttributes?.input?.payloads
          ??event.activityTaskCompletedEventAttributes?.result?.payloads
          ??event.startChildWorkflowExecutionInitiatedEventAttributes?.input?.payloads
          ??event.workflowExecutionCompletedEventAttributes?.result?.payloads??[];
        assert.ok(payloads.every(payload=>!(JSON.stringify(defaultPayloadConverter.fromPayload(payload))??'').includes(verdictMarker)),
          'Detailed verifier evidence belongs in the retained local artifact');
      }
      await Worker.runReplayHistory({...await factoryWorkflows()},history,id);
    }
    if(kind==='lost-ack')assert.equal(attempts,2,'A retried Activity must reconcile the already-published commit');
  }finally{await connection.close();}
});}
