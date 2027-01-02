import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {herdrCoreTestSkip} from '../fixture-prerequisites.ts';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,readdirSync,} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {setTimeout} from 'node:timers/promises';
import {ApplicationFailure,Context} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {defaultPayloadConverter} from '@temporalio/common';
import {NativeConnection,Worker} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import * as factoryActivities from '../../src/temporal/activities.mjs';
import {sharedTemporalService,factoryWorkflows,privateCheckRuntime} from './service.mjs';
import {bundledNpmCli} from '../../src/platform/npm-cli.ts';

const startTemporal=sharedTemporalService();

export const REPAIR_MODES=['repair','source-rereview','still-broken-rereview','unrelated-rereview','bounded-repair-artifact','policy-repair','deadline-check-repair','deadline-environment-repair','deadline-delayed-recovery','changed-check-environment','restored-check-launcher','restored-explicit-check-launcher','restored-quoted-check-launcher','missing-check-launcher','legacy-check-launcher','restored-check-executable','restored-check-executable-with-cmd-builtin','same-candidate-rejected','frozen-candidate','large-verifier-repair','interrupt-large-verifier-repair','amend-large-verifier-repair','cancel','native-repair','native-check-repair','native-interrupt-review','native-interrupt-final-review','native-interrupt-model-review','native-interrupt-model-parent-pause','round-cap'];
/** One scenario; the test files that import this module each register a share of REPAIR_MODES, so they can run in parallel. */
export function repairCase(mode){
// These modes restore an npm script launcher written as a cmd.exe shim (.cmd), which only Windows runs.
// Missing-launcher detection reads npm's cmd.exe lifecycle, and the builtin mode relies on cmd.exe's case-insensitive ECHO.
const windowsLauncher=(['restored-check-launcher','restored-explicit-check-launcher','restored-quoted-check-launcher',
  'missing-check-launcher','legacy-check-launcher'].includes(mode)
  &&process.platform!=='win32'&&'The check launcher is a cmd.exe shim, which runs only on Windows')
  ||(mode==='restored-check-executable-with-cmd-builtin'&&process.platform!=='win32'&&'The check is a cmd.exe builtin, which runs only on Windows');
test(`Temporal ${mode} retains completed contributions and fresh worker sessions`,{skip: windowsLauncher||herdrCoreTestSkip(`Temporal ${mode} retains completed contributions and fresh worker sessions`)},async t=>{
  const boundedArtifact=mode==='bounded-repair-artifact';
  const cancel=mode==='cancel';
  const finalReview=mode==='native-interrupt-final-review';
  const interruptReview=mode.startsWith('native-interrupt-');
  const interruptedRepair=mode==='interrupt-large-verifier-repair';
  const amendedRepair=mode==='amend-large-verifier-repair';
  const largeVerdict=mode.endsWith('large-verifier-repair');
  const policyRepair=mode==='policy-repair',frozen=mode==='frozen-candidate',sameCandidate=mode==='same-candidate-rejected'||frozen;
  const freeze='Keep the submitted commit unchanged',expected='Document the complete usage example';
  const builtinCheck=mode==='restored-check-executable-with-cmd-builtin';
  const executableRepair=mode==='restored-check-executable'||builtinCheck,legacyCheck=mode==='legacy-check-launcher';
  const quotedLauncher=mode==='restored-quoted-check-launcher';
  const explicitLauncher=mode==='restored-explicit-check-launcher'||quotedLauncher;
  const launcherMissing=mode==='missing-check-launcher',launcherCheck=mode==='restored-check-launcher'||explicitLauncher||launcherMissing||legacyCheck;
  const toolCheck=launcherCheck||executableRepair;
  const delayedRecovery=mode==='deadline-delayed-recovery';
  const deadlineEnvironment=mode==='deadline-environment-repair'||delayedRecovery,deadlineRepair=mode==='deadline-check-repair'||deadlineEnvironment;
  const environmentRepair=mode==='changed-check-environment'||deadlineEnvironment;
  const checkRepair=mode==='native-check-repair'||environmentRepair||toolCheck||deadlineRepair;
  const rereview=mode.endsWith('-rereview');
  const stillBroken=mode==='still-broken-rereview',unrelated=mode==='unrelated-rereview';
  const checkBefore=mode==='check-before-rereview';
  // Every candidate stays incomplete: the second rejection's findings reach the second repair, then the cap ends it.
  const roundCap=mode==='round-cap';
  const deliver=rereview||finalReview||checkRepair||largeVerdict||policyRepair;
  const verdictMarker=['Detailed','evidence','for','the','rejected','source'].join(' ');
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-repair-')),repo=join(root,'repo'),git=new GitDelivery();
  const activities=toolCheck
    ?(await privateCheckRuntime(root,fileURLToPath(new URL('../../',import.meta.url)))).activities
    :factoryActivities;
  const tooling=join(root,'recovered-tooling'),originalPath=process.env.PATH;
  const tool='factory-fixture-check',npmCli=process.env.npm_execpath??bundledNpmCli();
  const launcherDirectory=quotedLauncher?'tool dir':explicitLauncher?'tools':'node_modules/.bin';
  const executable=join(root,'node.exe');
  if(environmentRepair)t.after(()=>{process.env.PATH=originalPath;});
  mkdirSync(repo);await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');
  await git.command(repo,'config','user.email','proof@example.invalid');writeFileSync(join(repo,'README.md'),'Baseline');
  if(launcherCheck){
    const path=`.\\${launcherDirectory}\\${tool}.cmd`;
    // npm passes the script to cmd.exe /d /s /c, which consumes the outer pair.
    const script=quotedLauncher?`""${path}""`:explicitLauncher?path:tool;
    writeFileSync(join(repo,'.gitignore'),explicitLauncher?launcherDirectory+'/\n':'node_modules/\n');
    writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{check:script}}));
  }
  if(builtinCheck)writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{check:'EcHo factory fixture check passed'}}));
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'repair',repo,target:'main',checks:[{name:'documentation',kind:'test',executable:process.execPath,runOnIntegration:true,
    ...(deadlineRepair?{timeoutMs:8000}:{}),
    args:['-e',String.raw`const fs=require('node:fs'),assert=require('node:assert/strict');
      const documentation=fs.readFileSync('README.md','utf8');fs.appendFileSync(${JSON.stringify(join(root,'checks'))},'check\n');
      if(${deadlineRepair}&&(${deadlineEnvironment}? !process.env.PATH.includes(${JSON.stringify(tooling)}) : documentation!=='Complete usage example')){
        fs.writeFileSync(${JSON.stringify(join(root,'check-pid'))},String(process.pid));
        setInterval(()=>{},100);
      }else{
        if(${checkBefore})assert.notEqual(documentation,'Still incomplete');
        else if(${checkRepair})assert.equal(documentation,'Complete usage example');
        else assert.ok(documentation);
        if(${environmentRepair})assert.ok(process.env.PATH.includes(${JSON.stringify(tooling)}));
      }`]}]};
  // These scenarios repair the Developer's own tool environment (an ignored launcher): only the opt-out runs checks
  // there. By default a check runs in a clean checkout and must bootstrap such tools itself (check-tiers covers it).
  if(launcherCheck)project.cleanChecks=false;
  if(roundCap)project.maxRepairRounds=2;
  if(policyRepair||amendedRepair||deadlineRepair||rereview&&!checkBefore)project.qualityPolicy={mode:'project-checks',reason:'No configured language collector'};
  if(toolCheck){
    project.qualityPolicy={mode:'project-checks',reason:'No configured language collector'};
    project.checks[0]={...project.checks[0],...(executableRepair
      ?{executable,args:builtinCheck?[npmCli,'run','check']:['-e',"console.log('factory fixture check passed')"]}
      :{executable:process.execPath,args:[npmCli,'run','check']})};
    if(mode==='restored-check-executable')project.checks.unshift({kind:'test',name:'paid check',executable:process.execPath,
      args:['-e',`require('node:fs').appendFileSync(${JSON.stringify(join(root,'paid-check'))},'passed\\n')`]});
  }
  const base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner'));
  const launcher=join(workspace.path,launcherDirectory,tool+'.cmd');
  if(launcherCheck)mkdirSync(dirname(launcher),{recursive:true});
  const server=await startTemporal();
  const connection=await NativeConnection.connect({address:server.address});
  const client=new Client({connection:server.connection, namespace: server.namespace}),id=randomUUID();
  const amendment='Complete the revised usage example.';
  const child={id:randomUUID(),directory:join(root,'child'),cwd:root,executable:process.execPath,timeoutMs:15000,
    args:['-e',String.raw`require('node:fs').appendFileSync(${JSON.stringify(join(root,'contributions'))},'contribution\n');console.log('Research contribution: include a complete usage example.');`]};
  let owner={id,directory:join(root,'author'),cwd:workspace.path,executable:process.execPath,timeoutMs:60000,
    stdin:'Document the complete usage example. Retain the supplied research contribution.',
    args:['-e',String.raw`const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
      process.on('uncaughtException',error=>{fs.appendFileSync(${JSON.stringify(join(root,'author-error.log'))},String(error.stack)+'\n');process.exit(1);});
      const input=fs.readFileSync(0,'utf8'),repair=input.includes('Repair evidence:\n');assert.ok(input.startsWith('Document the complete usage example.'));
      const amended=${amendedRepair}&&input.includes(${JSON.stringify(amendment)});
      if(amended){assert.equal(repair,false);assert.equal(input.split('Document the complete usage example.').length,2);}
      fs.appendFileSync(${JSON.stringify(join(root,'authors'))},'author\n');
      if(repair&&${sameCandidate})fs.writeFileSync(${JSON.stringify(join(root,'repair-input'))},input);
      if(repair){const json=input.split('Repair evidence:\n')[1];
        const evidence=JSON.parse(${interruptedRepair}?json:json.split('\n')[0]);assert.equal(evidence.contributions.length,1);
        if(${interruptedRepair})assert.ok(input.indexOf('Recovery evidence:\n')>0&&input.indexOf('Recovery evidence:\n')<input.indexOf('Repair evidence:\n'));
        if(${policyRepair}){
          assert.match(evidence.verification.findings[0],/leftover Git conflict markers/);
        }else if(${checkRepair}||${checkBefore}&&evidence.verification.directory===evidence.checks[0]?.directory){
          assert.match(evidence.verification.findings[0],/^Required check .* did not pass/);
          assert.equal(evidence.verification.gateRejected,true);
          if(${launcherCheck}){
            assert.ok(evidence.checks[0].exitCode>0);
            assert.match(fs.readFileSync(require('node:path').join(evidence.checks[0].directory,'stderr.log'),'utf8'),/factory-fixture-check.*not recognized/);
          }else if(${deadlineRepair}){
            assert.equal(evidence.checks[0].failureCode,'INVOCATION_DEADLINE');
            assert.match(evidence.verification.findings[0],/budget 8000 ms/);
            const pid=Number(fs.readFileSync(${JSON.stringify(join(root,'check-pid'))},'utf8'));
            // A killed check left to a container init that never reaps it stays a zombie on Linux; it no longer runs.
            const ended=()=>{
              try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return true;throw error;}
              if(process.platform!=='linux')return false;
              let stat;
              try{stat=fs.readFileSync('/proc/'+pid+'/stat','utf8');}catch(error){if(error.code==='ENOENT')return true;throw error;}
              // Only an orphan counts: a zombie still parented by its check supervisor would be a reaping leak.
              const [,state,parent]=/\) (\S) (\d+) /.exec(stat)??[];
              return /[ZX]/.test(state??'')&&parent==='1';
            };
            // Windows ends the processes of a job a moment after the job itself.
            const until=Date.now()+10000;
            while(!ended()&&Date.now()<until)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
            assert.ok(ended(),'the timed-out check was stopped');
          }else if(${executableRepair}){
            assert.equal(evidence.checks.at(-1).failureCode,'ENOENT');
          }else{assert.deepEqual(evidence.verification.evidence,['Observed completed, exit code 1']);
            assert.match(evidence.verification.findings[0],/output ends:[\s\S]*AssertionError/,'The repair sees the failed check output');}
          assert.equal(evidence.checks[0].candidate,evidence.verification.candidate);
          assert.equal(evidence.checks[0].base,${JSON.stringify(base)});
        }else {
          assert.ok(evidence.verification.findings.includes('Usage example incomplete'),JSON.stringify(evidence.verification.findings));
          assert.ok((evidence.checks??[]).every(check=>check.state==='completed'&&check.exitCode===0),
            'Only passed candidate checks precede a Verifier rejection');
          if(${largeVerdict})assert.equal(evidence.verification.evidence[0],${JSON.stringify(verdictMarker.split(' '))}.join(' ')+' original source evidence'.repeat(12000));
        }}
      if(repair&&${toolCheck}){
        if(${executableRepair})fs.copyFileSync(process.execPath,${JSON.stringify(executable)});
        else if(!${launcherMissing})fs.writeFileSync(${JSON.stringify(launcher)},'@echo factory fixture check passed\r\n');
        console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()}));
      }
      else if(repair&&${environmentRepair}){
        fs.mkdirSync(${JSON.stringify(tooling)});
        console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()}));
      }
      else if(repair&&${sameCandidate}&&!(${!frozen}&&input.includes('already reviewed your response'))){
        fs.writeFileSync(${JSON.stringify(join(root,'repair-input'))},input);
        if(fs.readFileSync(${JSON.stringify(join(root,'authors'))},'utf8').split('\n').length>(${frozen}?3:4))process.exit(1);
        if(${frozen})console.log(JSON.stringify({waiting:{kind:'requirements',reason:'Fixing the example requires a source change',
          resumeCondition:'Lift the source freeze',conflicts:${JSON.stringify([freeze,expected])},evidence:['Reviewed the rejected example']}}));
      }
      else if(repair&&${cancel||amendedRepair}){fs.writeFileSync(${JSON.stringify(join(root,'repairing'))},'active');setInterval(()=>{},100);}
      else{
        const partial=repair&&${stillBroken||checkBefore}&&fs.readFileSync(${JSON.stringify(join(root,'authors'))},'utf8')==='author\nauthor\n';
        if(repair&&${unrelated})cp.execFileSync('git',['reset','--hard',${JSON.stringify(base)}]);
        fs.writeFileSync('README.md',${roundCap}?'Incomplete usage example, attempt '+fs.readFileSync(${JSON.stringify(join(root,'authors'))},'utf8').length:partial?'Still incomplete':repair||amended||${environmentRepair||toolCheck}?'Complete usage example':${policyRepair}?'Complete usage example\n<<<<<<< ours\n=======\n>>>>>>> theirs\n':'Incomplete usage example');
        cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m',repair?'repair':'initial candidate']);
        if(${frozen})console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()}));}`]};
  let reviewer={id:randomUUID(),directory:join(root,boundedArtifact?'reviewer-'+'a'.repeat(169):'reviewer'),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
    args:['-e',String.raw`const fs=require('node:fs'),cp=require('node:child_process');fs.appendFileSync(${JSON.stringify(join(root,'reviews'))},'review\n');
      const input=fs.readFileSync(0,'utf8'),context=JSON.parse(input.split('Verification candidate:\n')[1].split('\n')[0]);
      require('node:assert/strict').equal(context.contributions?.length,1,'Review must receive the retained contribution on every attempt');
      require('node:assert/strict').match(fs.readFileSync(require('node:path').join(context.contributions[0].directory,'stdout.log'),'utf8'),/contribution/);
      if(${checkRepair})require('node:assert/strict').equal(cp.execFileSync('git',['rev-parse','refs/heads/main'],{encoding:'utf8'}).trim(),${JSON.stringify(base)});
      if(${rereview})fs.appendFileSync(${JSON.stringify(join(root,'review-contexts'))},JSON.stringify(context)+'\n');
      const documentation=fs.readFileSync('README.md','utf8');
      const pass=${deadlineRepair||mode==='native-check-repair'}||(${policyRepair}?documentation.split('\n')[0]:documentation)==='Complete usage example';
      const findings=pass?[]:${rereview}&&documentation==='Incomplete usage example'
        ?['Usage example incomplete','Required command missing']:['Usage example incomplete'];
      if(pass&&${amendedRepair})require('node:assert/strict').equal(context.repairReview,undefined);
      if(pass&&${largeVerdict&&!amendedRepair}){
        const assert=require('node:assert/strict');
        assert.match(context.repairReview?.verdictSha256??'',/^[a-f0-9]{64}$/);
        assert.ok(fs.readFileSync(context.repairReview.verdict,'utf8').includes(${JSON.stringify(verdictMarker.split(' '))}.join(' ')));
      }
      console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),pass,
        ...(context.genericQualityReview?{genericQualityReview:{fingerprint:context.genericQualityReview.fingerprint,evidence:['Reviewed completed command evidence']}}:{}),
        findings,evidence:!pass&&${largeVerdict}?
          [${JSON.stringify(verdictMarker.split(' '))}.join(' ')+' original source evidence'.repeat(12000)]:['Read committed usage example']}));`]};
  if(mode.startsWith('native-')){
    const previousHome=process.env.COPILOT_HOME,fixtureHome=join(root,'copilot');
    process.env.COPILOT_HOME=fixtureHome;
    t.after(()=>{
      if(previousHome===undefined)delete process.env.COPILOT_HOME;
      else process.env.COPILOT_HOME=previousHome;
    });
    const native=(spec,role)=>{
      assert.equal(spec.executable,process.execPath);
      const script=join(root,role+'.cjs');
      // Native role input starts with the Codebase Memory capability line (disabled here); the fixtures read the assignment after it.
      const body=spec.args[1].replace("fs.readFileSync(0,'utf8')","fs.readFileSync(require('node:path').join(process.argv[process.argv.indexOf('--add-dir')+1],'stdin.txt'),'utf8').replace(/^Codebase Memory capability is disabled[^\\n]*\\n\\n/,'')");
      writeFileSync(script,String.raw`
        const session=process.argv[process.argv.indexOf('--session-id')+1];
        require('node:assert/strict').match(session,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,'Native session IDs must be UUIDs');
        let answer;console.log=value=>{answer=value;};
        ${mode.includes('model')?String.raw`
          const modelFs=require('node:fs'),modelPath=require('node:path');
          require('node:assert/strict').equal(process.argv[process.argv.indexOf('--model')+1],'${testModel.modelId}');
          require('node:assert/strict').equal(process.argv[process.argv.indexOf('--reasoning-effort')+1],'low');
          modelFs.writeFileSync(modelPath.join(process.argv[process.argv.indexOf('--add-dir')+1],'model-selection.json'),JSON.stringify({session,modelId:'${testModel.modelId}',reasoningEffort:'low'}));
        `:''}
        ${mode.startsWith('native-interrupt-')&&role==='verifier'?`if(!require('node:fs').existsSync(${JSON.stringify(join(root,'review-started'))})&&${finalReview?"require('node:fs').readFileSync('README.md','utf8')==='Complete usage example'":'true'}){
          require('node:fs').writeFileSync(${JSON.stringify(join(root,'review-started'))},'ready');
          for(;;)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
        }`:''}
        ${body}
        const path=require('node:path');
        require('node:assert/strict').equal(process.env.COPILOT_HOME,${JSON.stringify(fixtureHome)});
        const state=path.join(process.env.COPILOT_HOME,'session-state',session);
        fs.mkdirSync(state,{recursive:true});
        const event=(type,data)=>fs.appendFileSync(path.join(state,'events.jsonl'),JSON.stringify({type,data})+'\n');
        event('session.start',{sessionId:session,context:{cwd:process.cwd()}});
        event('user.message',{content:process.argv[process.argv.indexOf('-i')+1]});
        event('assistant.message',{content:answer??JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),summary:'Candidate committed'})});
        event('assistant.turn_end',{turnId:'finished'});
        process.stdin.setRawMode(true);process.stdin.on('data',data=>{if(data.toString().includes('/exit'))process.exit(0)});
      `);
      return {...spec,args:[script,'--model',testModel.modelId,'--reasoning-effort','low'],nativeCopilot:true,codebaseMemory:false,
        instructions:captureInstructions(root),agent:{role,name:role+' native repair fixture'}};
    };
    owner=native(owner,'developer');reviewer=native(reviewer,'verifier');
  }
  let changedVerdict,interrupted,interruptedCheck,launchesAtPause;
  const checkLaunches=[],rejectedChecks=new Map(),settledReviews=new Set();
  try{
    const unchangedPoll=Promise.withResolvers();
    let unchangedProbes=0;
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),
      activities:{...activities,async changedFailedCheckInputs(...args){
        const changed=await activities.changedFailedCheckInputs(...args);
        if(delayedRecovery&&!changed&&++unchangedProbes===2)unchangedPoll.resolve();
        return changed;
      },async executeInvocation(invocation){
        if(invocation.checkName==='documentation')checkLaunches.push(invocation);
        if(legacyCheck&&[owner.id+'-check-0',owner.id+'-check-0-recheck'].includes(invocation.id)){
          const observed=await activities.executeInvocation(invocation);
          const file=join(invocation.directory,'result.json'),{retryCheckInputs,missingCheckLauncher,...legacy}=JSON.parse(readFileSync(file,'utf8'));
          if(!retryCheckInputs||missingCheckLauncher!==true)
            throw ApplicationFailure.nonRetryable('The native check did not retain the missing launcher and its retry inputs','TestAssertion');
          writeFileSync(file,JSON.stringify(legacy));
          const {missingCheckLauncher:_,...legacyObservation}=observed;
          return legacyObservation;
        }
        if(environmentRepair&&invocation.id===owner.id+'-repair-1'){
          const observed=await activities.executeInvocation(invocation);
          if(!delayedRecovery&&observed.exitCode===0&&existsSync(tooling))process.env.PATH=originalPath+';'+tooling;
          return observed;
        }
        if(!interruptedRepair||invocation.backend?.cli!=='codex')return activities.executeInvocation(invocation);
        if(!interrupted){
          interrupted=invocation.directory;
          return {state:'interrupted',directory:interrupted,failure:'Simulated loss of the repair pane before launch'};
        }
        const {backend,agent,...fixture}=invocation;
        return activities.executeInvocation(fixture);
      },async readVerification(...args){
        const verdict=await activities.readVerification(...args);
        const rejected=verdict.status==='rejected'&&!checkRepair&&!policyRepair;
        if(rejected||interruptReview&&verdict.pass){
          const context=Context.current();
          const handle=client.workflow.getHandle(context.info.workflowExecution.workflowId);
          const {invocation}=await handle.query('resumeCheckpoint');
          const directory=join(invocation.directory,'check-0');
          settledReviews.add(directory);
          if(!rejected)return verdict;
          // A passing gate must already be recorded before the independent verdict.
          const deadline=Date.now()+20000;
          while(Date.now()<deadline){
            const {events}=await handle.query('workflowReports');
            if(events.some(event=>event.directory===directory&&['CheckPassed','CheckFailed'].includes(event.stage))){
              rejectedChecks.set(verdict.directory,directory);
              return verdict;
            }
            await setTimeout(50,undefined,{signal:context.cancellationSignal});
          }
          throw ApplicationFailure.nonRetryable(`Candidate check did not pass before rejected review ${verdict.directory}`);
        }
        return verdict;
      },async prepareSourceRepair(...args){
        if(largeVerdict){
          const file=join(reviewer.directory,'stdout.log'),original=readFileSync(file,'utf8'),changed=JSON.parse(original);
          changed.evidence[0]+=' Changed repair evidence.';
          writeFileSync(file,JSON.stringify(changed)+'\n');
          try{
            changedVerdict={result:await activities.prepareSourceRepair(...args),target:await git.target(project)};
          }finally{writeFileSync(file,original);}
        }
        const prepared=await activities.prepareSourceRepair(...args);
        return interruptedRepair&&prepared.stdinArtifact
          ?{...prepared,backend:{cli:'codex'},agent:{role:'developer',name:'Repair interruption fixture'}}:prepared;
      }}});
    await worker.runUntil(async()=>{
      const workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,
        workflowExecutionTimeout:'3 minutes',args:[owner,[{invocation:child}],{invocation:reviewer,base,project,repair:true,
        ...(frozen?{team:{id,outcome:expected,acceptance:[freeze,expected],directory:join(root,'team'),project}}:{}),
        ...(deliver?{deliver:true}:{})}]});
      if(launcherMissing||legacyCheck){
        // An unchanged missing launcher waits for Re-check on the retained candidate.
        const deadline=Date.now()+45_000;
        try{
          let report;
          while(!report?.needs&&Date.now()<deadline){
            report=await workflow.query('workflowReports').catch(()=>undefined);
            if(!report?.needs)await setTimeout(200);
          }
          assert.equal(report?.needs?.kind,'recheck',JSON.stringify({needs:report?.needs,events:report?.events.slice(-8).map(({stage,detail,invocation})=>({stage,detail,invocation}))}));
          assert.match(report.needs.reason,/factory-fixture-check/);
          // A failed gate stops before independent review (#748), so the Verifier has not run.
          assert.equal(existsSync(join(root,'reviews')),false);
          await Worker.runReplayHistory({...await factoryWorkflows()},await workflow.fetchHistory(),id);
        }finally{await workflow.cancel();}
        return;
      }
      if(delayedRecovery){
        const until=Date.now()+120000;
        let waiting,report;
        while(!waiting&&Date.now()<until){
          report=await workflow.query('workflowReports');
          waiting=report.events.find(event=>event.stage==='Waiting'&&event.detail?.includes('Watching its execution environment'));
          if(!waiting)await setTimeout(250);
        }
        assert.ok(waiting,'Diagnosed timeout must stay live until its environment changes: '+
          JSON.stringify({needs:report?.needs,events:report?.events.slice(-6).map(({stage,detail,invocation})=>({stage,detail,invocation}))}));
        // The workflow must complete a second probe without re-running the check.
        await unchangedPoll.promise;
        assert.equal(readFileSync(join(root,'checks'),'utf8'),'check\n');
        process.env.PATH=originalPath+';'+tooling;
      }
      if(amendedRepair){
        const deadline=Date.now()+40000;
        while(!existsSync(join(root,'repairing'))&&Date.now()<deadline)await setTimeout(50);
        assert.ok(existsSync(join(root,'repairing')),'Amend the assignment while the retained repair is running');
        await workflow.signal('amend',amendment);
      }
      if(interruptReview){
        const deadline=Date.now()+40000;
        while(!existsSync(join(root,'review-started'))&&Date.now()<deadline)await setTimeout(50);
        assert.ok(existsSync(join(root,'review-started')));
        const {invocation}=await workflow.query('resumeCheckpoint');
        interruptedCheck={directory:join(invocation.directory,'check-0'),candidate:await git.candidate(workspace.path)};
        const interrupted=finalReview?JSON.parse(readFileSync(reviewer.directory+'-repair-1/invocation.json','utf8')):reviewer;
        const adapter=new HerdrAdapter(),handle=await adapter.find(interrupted);assert.ok(handle);
        if(mode.endsWith('parent-pause')){
          await workflow.signal('pause');
          const pausedBy=Date.now()+30000;
          while((await workflow.query('controlState')).phase!=='Paused'&&Date.now()<pausedBy)await setTimeout(50);
          assert.equal((await workflow.query('controlState')).phase,'Paused');
          assert.notEqual((await adapter.observe(handle)).state,'running');
          launchesAtPause=checkLaunches.length;
          await workflow.signal('resume');
        }else await adapter.stop(handle);
      }
      if(cancel){
        const deadline=Date.now()+40000;
        while(!existsSync(join(root,'repairing'))&&Date.now()<deadline)await setTimeout(50);
        assert.ok(existsSync(join(root,'repairing')),'The owner must begin its repair before cancellation');
        await workflow.cancel();await assert.rejects(workflow.result(),/cancel/i);
        const invocation=JSON.parse(readFileSync(join(owner.directory+'-repair-1','invocation.json'),'utf8'));
        const adapter=new HerdrAdapter(),handle=await adapter.find(invocation);
        assert.notEqual((await adapter.observe(handle)).state,'running');
      }else{
        const result=await workflow.result();assert.equal(result.repairs,amendedRepair?0:sameCandidate&&!frozen?3:stillBroken||checkBefore?2:1,JSON.stringify(result));
        if(!checkRepair&&!checkBefore){
          assert.equal(result.repairKinds.check,0,'Passing candidate gates do not use a check repair round');
          for(const attempt of result.repairHistory.attempts.filter(item=>item.kind==='verifier'))
            assert.ok((attempt.checks??[]).every(check=>check.state==='completed'&&check.exitCode===0));
        }
        const assertCheckLaunches=()=>{
          for(const directory of rejectedChecks.keys())assert.ok(result.repairHistory.attempts.some(attempt=>
            attempt.verification?.status==='rejected'&&attempt.verification.directory===directory),
          `A discarded speculative launch must belong to the rejected attempt ${directory}`);
          const settled=new Set(rejectedChecks.values());
          const attempts=result.repairHistory.attempts;
          const receipts=[...(result.checks??[]),...(result.integrationChecks??[]),...attempts.flatMap(attempt=>attempt.checks??[])];
          for(const receipt of receipts.filter(check=>check.name==='documentation')){
            settled.add(receipt.directory);
            if(receipt.directory.endsWith('-recheck'))settled.add(receipt.directory.slice(0,-'-recheck'.length));
          }
          // A native Verifier can recover within the same source attempt. Its recorded verdict then settles that attempt.
          const abandoned=interruptedCheck&&!settledReviews.has(interruptedCheck.directory)?interruptedCheck:undefined;
          if(launchesAtPause!==undefined)assert.ok(abandoned,'The acknowledged pause supersedes the interrupted attempt');
          if(abandoned){
            const extra=checkLaunches.filter(spec=>spec.directory===abandoned.directory);
            assert.ok(extra.length<=1,'An interrupted attempt may launch its speculative check once');
            if(extra.length)assert.equal(extra[0].checkAdmission.candidate,abandoned.candidate);
            assert.ok(!settled.has(abandoned.directory),'An interrupted attempt must discard its check receipt');
            assert.ok(!attempts.some(attempt=>attempt.checks?.some(check=>
              check.directory===abandoned.directory&&check.state==='completed'&&check.exitCode===0)),
              'An interrupted attempt must not retain a passing check');
            assert.ok(!attempts.some(attempt=>attempt.kind==='check'&&attempt.directory===dirname(abandoned.directory)),
              'An interrupted attempt must not charge a check repair round');
            if(launchesAtPause!==undefined)assert.ok(!checkLaunches.slice(launchesAtPause).some(spec=>spec.directory===abandoned.directory),
              'No check from an interrupted attempt can launch after the pause is acknowledged');
          }
          assert.deepEqual(checkLaunches.filter(spec=>spec.directory!==abandoned?.directory).map(spec=>spec.directory).sort(),
            [...settled].sort(),'One launch per settled check and its explicit retry, including rejected candidates');
        };
        if(rereview){
          const contexts=readFileSync(join(root,'review-contexts'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
          assert.equal(contexts.length,stillBroken?3:2);
          assert.equal(contexts[0].repairReview,undefined);
          for(let index=1;index<contexts.length;index++){
            const {repairReview,candidate}=contexts[index],previous=contexts[index-1];
            if(unrelated){
              assert.equal(await git.hasCommitAncestor(repo,previous.candidate,candidate),false);
              assert.equal(repairReview,undefined);
              continue;
            }
            assert.ok(repairReview,'A repaired descendant must receive the rejected review and repair diff');
            assert.equal(repairReview.rejectedCandidate,previous.candidate);
            assert.equal(repairReview.candidate,candidate);
            assert.deepEqual(repairReview.findings,index===1
              ?['Usage example incomplete','Required command missing']:['Usage example incomplete']);
            assert.match(await git.command(repo,...repairReview.diff.slice(1)), /\+(?:Still incomplete|Complete usage example)/);
          }
          if(stillBroken)assert.equal(result.repairHistory.attempts[1].verification.status,'rejected');
          if(checkBefore){
            const failed=result.repairHistory.attempts[1];
            assert.equal(failed.verification.status,'rejected');
            assert.equal(failed.verification.directory,failed.checks[0].directory);
            assert.equal(failed.checks[0].exitCode,1);
          }
          assert.equal(result.delivery?.status,'delivered',JSON.stringify(result.verification));
          assert.equal(result.verification.candidate,contexts.at(-1).candidate);
          assert.equal(result.checks[0].candidate,result.delivery.commit);
          assert.equal(result.checks[0].exitCode,0);
          assert.equal(await git.target(project),result.delivery.commit);
          assertCheckLaunches();
          await Worker.runReplayHistory({...await factoryWorkflows()},await workflow.fetchHistory(),id);
          return;
        }
        if(toolCheck){
          const first=result.repairHistory.attempts[0],candidate=await git.candidate(workspace.path);
          assert.ok(first.checks?.length,JSON.stringify(result));
          const failed=first.checks.at(-1);
          const readReceipt=(check,name)=>JSON.parse(readFileSync(join(check.directory,name+'.json'),'utf8'));
          assert.equal(first.candidate,candidate);
          assert.equal(failed.candidate,candidate);
          assert.equal(failed.base,base);
          if(executableRepair)assert.ok(failed.exitCode<0,'Windows retained the failed executable launch');
          else assert.equal(failed.exitCode,1);
          assert.equal(readFileSync(join(root,'authors'),'utf8'),'author\nauthor\n');
          assert.equal(readFileSync(join(root,'contributions'),'utf8'),'contribution\n');
          assert.equal(readFileSync(join(root,'reviews'),'utf8'),'review\n');
          if(explicitLauncher){
            const check=result.checks?.[0]??failed;
            t.diagnostic(JSON.stringify({workflow:id,repairs:result.repairs,candidate,base,policyHash:first.policyHash,
              original:{invocation:failed.invocation,exitCode:failed.exitCode},
              observed:{invocation:check.invocation,exitCode:check.exitCode},
              sameEnvironment:readReceipt(check,'started').checkEnvironment===readReceipt(failed,'started').checkEnvironment}));
          }
          assert.equal(result.delivery?.status,'delivered',JSON.stringify(result));
          assert.equal(result.verification.directory,reviewer.directory+'-repair-1');
          const fresh=result.checks.at(-1);
          if(mode==='restored-check-executable'){
            assert.equal(readFileSync(join(root,'paid-check'),'utf8'),'passed\npassed\n');
            assert.equal(result.checks[0].carriedFrom,undefined);
          }
          assert.equal(fresh.exitCode,0);
          assert.equal(fresh.candidate,candidate);
          assert.equal(fresh.base,base);
          assert.notEqual(fresh.invocation,failed.invocation);
          assert.equal(fresh.policyHash,first.policyHash);
          assert.equal(readReceipt(fresh,'started').checkEnvironment,readReceipt(failed,'started').checkEnvironment);
          assert.match(readFileSync(join(fresh.directory,'stdout.log'),'utf8'),/factory fixture check passed/);
          assert.equal(await git.target(project),candidate);
          assertCheckLaunches();
          await Worker.runReplayHistory({...await factoryWorkflows()},await workflow.fetchHistory(),id);
          return;
        }
        if(roundCap){
          assert.equal(result.verification?.status,'unavailable',JSON.stringify(result));
          assert.match(result.verification.findings[0],/^Stopped after 1 repair round;/);
          assert.deepEqual(result.verification.findings.slice(1),['Usage example incomplete']);
          assert.equal(readFileSync(join(root,'reviews'),'utf8'),'review\nreview\n');
          assert.equal(await git.target(project),base);
          assertCheckLaunches();
          return;
        }
        if(sameCandidate){
          if(frozen){
            assert.equal(result.verification.status,'unavailable');
            assert.equal(result.verification.resumeCondition,'Lift the source freeze');
            assert.deepEqual(result.verification.evidence,['Reviewed the rejected example']);
            assert.equal(result.delivery,undefined);
            assert.ok((result.checks??[]).every(check=>check.exitCode===0),'A frozen candidate retains only passing candidate receipts');
            assert.ok(!result.integrationChecks?.length,'A rejected candidate cannot reach integration checks');
            assert.equal(await git.target(project),base,'A rejected candidate cannot change the target');
            assert.equal(readFileSync(join(root,'reviews'),'utf8'),'review\n');
          }else{
            // The unchanged candidate is the Developer's rebuttal and is reviewed once more; returning it unchanged
            // again goes back without another review, and the changed candidate then passes.
            assert.equal(result.verification?.pass,true,existsSync(join(root,'author-error.log'))?readFileSync(join(root,'author-error.log'),'utf8'):'Last repair input: '+readFileSync(join(root,'repair-input'),'utf8').slice(-2500));
            assert.equal(readFileSync(join(root,'reviews'),'utf8'),'review\nreview\nreview\n');
            assert.match(readFileSync(join(root,'repair-input'),'utf8'),/already reviewed your response/);
            assert.equal(result.checks.length,1);
            assert.equal(result.checks[0].candidate,result.verification.candidate);
          }
          assertCheckLaunches();
          await Worker.runReplayHistory({...await factoryWorkflows()},await workflow.fetchHistory(),id);
          return;
        }
        assert.equal(result.verification?.pass,true,'Repair must reach a fresh successful verifier: '+(existsSync(join(root,'author-error.log'))?readFileSync(join(root,'author-error.log'),'utf8'):JSON.stringify(result).slice(0,3000)));
        assert.equal(result.contributions.length,1);assert.equal(result.checks[0].candidate,await git.candidate(workspace.path));
        // Speculative checks can start on a rejected or interrupted revision. Only the approved revision reaches integration.
        const candidate=result.verification.candidate;
        assert.equal(result.checks.length,1);
        assert.ok(result.checks.every(check=>check.candidate===candidate&&check.exitCode===0));
        assert.equal(result.integrationChecks?.length??0,deliver?1:0);
        assert.ok((result.integrationChecks??[]).every(check=>check.candidate===candidate&&check.exitCode===0));
        assertCheckLaunches();
        if(checkRepair){
          assert.equal(result.delivery?.status,'delivered',result.delivery?.finding);
          assert.equal(result.integrationChecks[0].candidate,result.verification.candidate);
          assert.notEqual(result.integrationChecks[0].directory,result.checks[0].directory);
          if(environmentRepair)assert.equal(result.repairHistory.attempts[0].candidate,result.delivery.commit);
        }
        if(boundedArtifact){
          const physical=result.verification.directory;
          assert.match(physical,/[/\\]invocation-[0-9a-f-]{36}$/);
          const manifest=JSON.parse(readFileSync(join(physical,'invocation.json'),'utf8'));
          assert.equal(manifest.id,reviewer.id+'-repair-1');
          assert.ok(existsSync(join(reviewer.directory,'invocation.json')),'The original registered directory retains its manifest');
        }
        if(finalReview){assert.equal(result.delivery?.status,'delivered',result.delivery?.finding);assert.notEqual(result.verification.directory,reviewer.directory+'-repair-1');}
        assert.equal(readFileSync(join(root,'reviews'),'utf8'),
          policyRepair||checkRepair?'review\n':'review\nreview\n');
        if(deadlineRepair)await Worker.runReplayHistory({...await factoryWorkflows()},await workflow.fetchHistory(),id);
        if(mode==='native-repair'||checkRepair&&!environmentRepair&&!deadlineRepair||mode==='native-interrupt-model-review'){
          const authorRepair=JSON.parse(readFileSync(owner.directory+'-repair-1/invocation.json','utf8'));
          const reviewerRepair=JSON.parse(readFileSync(reviewer.directory+'-repair-1/invocation.json','utf8'));
          assert.equal(new Set([owner.id,reviewer.id,authorRepair.id,reviewerRepair.id]).size,4,'Every native session needs a distinct identity');
          if(mode==='native-interrupt-model-review'){
            const completed=await activities.prepareResume(result.execution);
            assert.deepEqual(completed.model,{modelId:testModel.modelId,reasoningEffort:'low'});
            assert.deepEqual(completed.observation.model,completed.model);
          }
          await Worker.runReplayHistory({...await factoryWorkflows()},await workflow.fetchHistory(),id);
        }
        if(largeVerdict){
          assert.match(changedVerdict?.result.finding??'',/Retained independent verdict changed/);
          assert.equal(changedVerdict.target,base);
          assert.equal(result.delivery?.status,'delivered',result.delivery?.finding);
          if(amendedRepair){
            assert.equal(result.amendment.revision,1);
            assert.ok(JSON.parse(readFileSync(join(owner.directory+'-repair-1','invocation.json'),'utf8')).stdinArtifact);
          }else assert.ok(JSON.parse(readFileSync(join(result.directory,'invocation.json'),'utf8')).stdinArtifact);
          if(interruptedRepair){assert.ok(interrupted);assert.notEqual(result.directory,interrupted);}
          assert.ok(readFileSync(join(reviewer.directory,'stdout.log'),'utf8').includes(verdictMarker));
          const history=await workflow.fetchHistory();
          for(const event of history.events){
            const payloads=event.activityTaskScheduledEventAttributes?.input?.payloads
              ??event.activityTaskCompletedEventAttributes?.result?.payloads
              ??event.startChildWorkflowExecutionInitiatedEventAttributes?.input?.payloads
              ??event.workflowExecutionCompletedEventAttributes?.result?.payloads??[];
            assert.ok(payloads.every(payload=>!(JSON.stringify(defaultPayloadConverter.fromPayload(payload))??'').includes(verdictMarker)),
              'Repair consumes the retained verdict through an artifact, without inlining it in history');
          }
          await Worker.runReplayHistory({...await factoryWorkflows()},history,id);
        }
        if(mode.endsWith('parent-pause'))await Worker.runReplayHistory({...await factoryWorkflows()},await workflow.fetchHistory(),id);
      }
    });
    assert.equal(readFileSync(join(root,'authors'),'utf8'),'author\n'.repeat(sameCandidate&&!frozen?4:amendedRepair||stillBroken||checkBefore?3:2));
    assert.equal(readFileSync(join(root,'contributions'),'utf8'),amendedRepair?'contribution\ncontribution\n':'contribution\n');
    assert.equal(await git.target(project),deliver&&!launcherMissing&&!legacyCheck?await git.candidate(workspace.path):base);
  }finally{
    try{
      for(const entry of readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory())){
        const directory=join(root,entry.name);
        if(!existsSync(join(directory,'invocation.json')))continue;
        const invocation=JSON.parse(readFileSync(join(directory,'invocation.json'),'utf8')),adapter=new HerdrAdapter(),handle=await adapter.find(invocation);
        if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
      }
    }finally{
      await connection.close();
    }
  }
});
}
