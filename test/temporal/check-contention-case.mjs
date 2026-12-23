import {herdrCoreTestSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {GitDelivery} from '../../src/project/git.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {executeFixtureCommand,factoryWorkflows,privateCheckRuntime,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();
import {fileURLToPath} from 'node:url';
import {serializedCheck} from '../../src/checks/serialized-check.ts';

export function checkContentionCase(mode){
test(`contention handles ${mode}`,{skip:herdrCoreTestSkip(`contention handles ${mode}`),timeout:180_000},async t=>{
  const normal=mode==='runner peer'||mode==='agent peer',agent=mode==='agent peer',bounded=mode==='hung peer'||mode==='retry limit';
  const root=mkdtempSync(join(tmpdir(),'hf-check-contention-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'base.txt'),'base');await command('add','.');await command('commit','-m','base');
  const ready=join(root,'holder-ready'),release=join(root,'release-holder'),released=join(root,'holder-released'),attempts=join(root,'attempts.txt');
  const head="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
  const failure=mode==='assertion with peer'?'AssertionError: expected 10, got 20':'Error: listen EADDRINUSE';
  const check={name:'system',kind:'test',executable:process.execPath,
    timeoutMs:mode==='hung peer'?10_000:55_000,args:['-e',head+`
    if(fs.existsSync('holder.txt')){
      fs.writeFileSync(${JSON.stringify(ready)},'ready');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){
        fs.writeFileSync(${JSON.stringify(released)},'released');clearInterval(timer);
      }},50);
    }else{
      fs.appendFileSync(${JSON.stringify(attempts)},${normal?"git('rev-parse','HEAD')":"'attempt'"}+'\\n');
      if(!fs.existsSync(${JSON.stringify(released)})){
        if(${mode==='assertion with peer'})console.log('ok 1 - EADDRINUSE is handled');
        console.error(${JSON.stringify(failure)});process.exit(1);
      }
    }`]};
  const project={id:'contention',repo,target:'main',checks:[check],maxRepairRounds:1};
  const base=await git.target(project),queue=randomUUID();
  const assignment=async key=>{
    const workspace=await git.create(project,randomUUID(),join(root,key+'-workspace'));
    const role=(name,body)=>({id:randomUUID(),directory:join(root,key+'-'+name),cwd:workspace.path,executable:process.execPath,args:['-e',head+body],timeoutMs:90000});
    return [role('developer',`fs.writeFileSync('${key}.txt','change');git('add','.');git('commit','-m','candidate');`),[],
      {invocation:role('verifier',`console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['reviewed']}));`),base,project,repair:normal}];
  };
  const holder=await assignment('holder'),contender=await assignment('contender');
  if(mode==='hung peer'||mode==='runner peer')holder[2].project={...project,checks:[{...check,timeoutMs:90_000}]};
  const previousSlots=process.env.HERDR_FACTORY_VERIFICATION_SLOTS;
  process.env.HERDR_FACTORY_VERIFICATION_SLOTS='2';
  t.after(()=>previousSlots===undefined?delete process.env.HERDR_FACTORY_VERIFICATION_SLOTS:process.env.HERDR_FACTORY_VERIFICATION_SLOTS=previousSlots);
  const runtime=await privateCheckRuntime(root,fileURLToPath(new URL('../../',import.meta.url)));
  let {activities}=runtime;
  const {executeInvocation:executeCheck,stopInvocation:stopCheck}=activities;
  activities={...activities,executeInvocation:spec=>spec.checkName?executeCheck(spec):executeFixtureCommand(spec),
    stopInvocation:spec=>spec.checkName?stopCheck(spec):'stopped'};
  // Model the race where each peer has just finished at the time its liveness is queried.
  if(mode==='retry limit'){
    let probes=0;
    const sharedChecksRunning=activities.sharedChecksRunning;
    activities={...activities,sharedChecksRunning:owners=>++probes<4?false:sharedChecksRunning(owners)};
  }
  const server=await startTemporal();
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:queue,...await factoryWorkflows(),activities});
  const client=new Client({connection:server.connection, namespace: server.namespace});
  const start=(key,args)=>client.workflow.start('invocationProof',{workflowId:queue+'-'+key,taskQueue:queue,args});
  const until=async predicate=>{
    for(let i=0;i<320;i++){if(await predicate())return;await delay(200);}
    assert.fail('Timed out waiting for the fixture check');
  };
  await worker.runUntil(async()=>{
    let first,agentCheck,second,secondResult;
    try{
      if(agent){
        writeFileSync(join(holder[0].cwd,'holder.txt'),'hold');
        agentCheck=await runtime.adapter.launch({...holder[0],...serializedCheck(holder[0].cwd,check,repo)});
      }else if(mode!=='pattern alone')first=await start('holder',holder);
      if(mode!=='pattern alone')await until(()=>existsSync(ready));
      second=await start('contender',contender);
      secondResult=second.result();
      secondResult.catch(()=>{});
      const checkAttempts=()=>readFileSync(attempts,'utf8').trim().split(/\r?\n/);
      if(!normal){
        await until(()=>existsSync(attempts));
        const timeout=new AbortController();
        try{
          const result=await Promise.race([secondResult,delay(28_000,undefined,{signal:timeout.signal}).then(()=>assert.fail('Contention wait exceeded the configured check budget'))]);
          assert.equal(result.verification?.status,'rejected');
          assert.match(result.verification.findings[0],mode==='assertion with peer'?/AssertionError/:/EADDRINUSE/);
          if(bounded){
            assert.match(result.verification.findings[0],/contention was suspected/i);
            assert.equal(checkAttempts().length,mode==='hung peer'?1:3,'at most two retries and no retry while a peer stays active');
          }else{
            assert.doesNotMatch(result.verification.findings[0],/contention/i);
            assert.equal(checkAttempts().length,1,'the gate check runs once, with no contention retry');
            const report=await second.query('workflowReports');
            assert.equal(report.events.some(event=>event.stage==='CheckContention'||
              event.stage==='Waiting'&&event.detail?.includes('concurrent run')),false);
          }
        }finally{timeout.abort();}
        return;
      }
      await until(async()=>{
        const report=await second.query('workflowReports').catch(()=>undefined);
        if(report?.events.some(event=>event.stage==='Waiting'&&event.detail?.includes('concurrent run')))return true;
        assert.equal((await second.describe()).status.name,'RUNNING','an overlapping check should wait for its peer');
      });
      // A real Runner Activity owns the peer. Keep it alive beyond the previous hard-coded 30s ceiling.
      if(mode==='runner peer')await delay(32_000);
      assert.equal(checkAttempts().length,1,'waiting consumes no check attempt');
      writeFileSync(release,'continue');
      const result=await secondResult,results=first?[await first.result(),result]:[result];
      assert.ok(results.every(item=>item.verification?.pass&&item.repairs===0),JSON.stringify(results).slice(0,2000));
      assert.deepEqual(checkAttempts(),[result.verification.candidate,result.verification.candidate]);
      assert.equal(results.flatMap(item=>item.checks??[]).filter(check=>check.contentionSuggestion?.includes('Mark this check exclusive')).length,1);
    }finally{
      writeFileSync(release,'continue');
      await Promise.allSettled([first?.cancel(),second?.cancel()]);
      await Promise.allSettled([first?.result(),secondResult]);
      if(agentCheck){
        try{await until(()=>existsSync(released));}
        finally{await runtime.adapter.stop(agentCheck);}
      }
    }
  });
});
}
