import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/git.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {sharedTemporalService,factoryWorkflows} from './service.mjs';

const startTemporal=sharedTemporalService();

export function verificationCase(outcome){
test(`Temporal independently assesses ${outcome} verdict against the committed candidate`,{skip:herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-review-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Temporal Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Original documentation.\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const base=await git.target({repo,target:'main'}),workspace=await git.create({repo,target:'main'},randomUUID(),join(root,'owner'));
  const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
  const client=new Client({connection:server.connection, namespace: server.namespace}),id=randomUUID();
  const contribution={id:randomUUID(),directory:join(root,'contribution'),cwd:workspace.path,executable:process.execPath,
    args:['-e',"console.log('Retained documentation review context')"]};
  const author={id,directory:join(root,'author'),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
    args:['-e',`const fs=require('node:fs'),cp=require('node:child_process');fs.appendFileSync(${JSON.stringify(join(root,'author-launches'))},'author');fs.writeFileSync('README.md','Incomplete documentation.\\n');
      cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m','candidate']);
      ${outcome==='dirty'?"fs.appendFileSync('README.md','Unfinished author work');":''}`]};
  const check={id:randomUUID(),directory:join(root,'check'),cwd:workspace.path,executable:outcome==='check-missing'?join(root,'missing-check.exe'):process.execPath,timeoutMs:15000,
    args:['-e',`const fs=require('node:fs'),cp=require('node:child_process');
      if(!fs.readFileSync('README.md','utf8').includes('Incomplete'))process.exit(2);
      ${outcome==='check-mutates'?"fs.appendFileSync('README.md','Check changed source');cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m','check mutation']);":''}
      console.log('Observed candidate documentation');process.exit(${outcome==='check-fail'?1:0});`]};
  const reviewer={id:randomUUID(),directory:join(root,'reviewer'),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
    stdin:'Independently check the requested documentation. Preserve source.',
    args:['-e',`const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
      const input=fs.readFileSync(0,'utf8'),assignment=JSON.parse(input.split('Verification candidate:\\n')[1]);
      ${outcome==='pause-review'?`fs.writeFileSync(${JSON.stringify(join(root,'review-started'))},'started');
        while(!fs.existsSync(${JSON.stringify(join(root,'review-release'))}))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);`:''}
      assert.equal(assignment.base,${JSON.stringify(base)});
      assert.equal(assignment.candidate,cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim());
      assert.match(fs.readFileSync('README.md','utf8'),/Incomplete/);
      ${outcome==='check-pass'?`assert.equal(assignment.checks.length,1);assert.equal(assignment.checks[0].candidate,assignment.candidate);
        assert.equal(assignment.checks[0].exitCode,0);assert.match(fs.readFileSync(require('node:path').join(assignment.checks[0].directory,'stdout.log'),'utf8'),/Observed candidate documentation/);`:''}
      ${outcome==='crashed'?'process.exit(1);':''}
      ${outcome==='modified'?"fs.writeFileSync('README.md','Reviewer authored a repair');cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m','unauthorized reviewer edit']);":''}
      console.log(JSON.stringify({candidate:${outcome==='stale'?JSON.stringify(base):'assignment.candidate'},pass:${outcome!=='reject'},
        findings:${JSON.stringify(outcome==='reject'?['Required usage example is missing']:[])},
        evidence:${JSON.stringify(outcome==='no-evidence'?[]:['Inspected README.md at supplied candidate'])}}));`]};
  try{
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),
      activities:outcome==='slow-read'?{...activities,reviewCandidate:async(...args)=>{
        await new Promise(resolve=>setTimeout(resolve,6500));return activities.reviewCandidate(...args);
      }}:activities});
    const result=await worker.runUntil(async()=>{
      let timer;
      try{
        const workflow=await client.workflow.start('invocationProof',{
          workflowId:id,taskQueue:id,args:[author,outcome==='pause-review'?[{invocation:contribution}]:[],{invocation:reviewer,base,...(outcome.startsWith('check-')||outcome==='pause-review'?{checks:[check]}:{})}]});
        if(outcome==='pause-review'){
          const until=async predicate=>{const end=Date.now()+30000;while(Date.now()<end){if(await predicate())return;await delay(50);}assert.fail('Review control was not observed');};
          await until(()=>existsSync(join(root,'review-started')));await workflow.signal('pause');
          await until(async()=>(await workflow.query('controlState')).phase==='Paused');
          writeFileSync(join(workspace.path,'README.md'),'Incomplete documentation.\nManual correction retained.\n');
          await git.command(workspace.path,'commit','-am','manual paused correction');
          writeFileSync(join(root,'review-release'),'continue');await workflow.signal('resume');
        }
        return await Promise.race([workflow.result(),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Verifier observation did not produce a terminal assessment')),60000);})]);}
      finally{clearTimeout(timer);}
    });
    // A plain verdict bound to the unchanged candidate is accepted as given, also without an evidence list.
    const expectedPass=['pass','no-evidence','slow-read','check-pass','pause-review'].includes(outcome);
    assert.equal(result.verification?.pass,expectedPass,'Only a verdict for the unchanged candidate can pass');
    // An uncommitted tracked edit goes back to the Developer as a repair finding, not an unavailable ending.
    // A required check that cannot launch is a failing check too, so it gets a Developer repair before any triage (#748).
    assert.equal(result.verification.status,expectedPass?'passed':['reject','check-fail','check-missing','dirty'].includes(outcome)?'rejected':'unavailable');
    if(outcome==='dirty')assert.match(result.verification.findings[0],/^Commit or discard these uncommitted changes to tracked files, then submit again: README\.md$/);
    if(outcome==='pause-review'){
      assert.equal(readFileSync(join(root,'author-launches'),'utf8'),'author');
      assert.equal(result.contributions[0].directory,contribution.directory);
      assert.equal(result.contributions[0].exitCode,0);
      assert.notEqual(result.verification.directory,reviewer.directory);
      assert.notEqual(result.checks[0].directory,check.directory);
      assert.equal(result.checks[0].candidate,await git.candidate(workspace.path));
      assert.equal(result.verification.candidate,await git.candidate(workspace.path));
      assert.match(readFileSync(join(workspace.path,'README.md'),'utf8'),/Manual correction retained/);
      assert.equal(await git.target({repo,target:'main'}),base);return;
    }
    if(outcome.startsWith('check-')){
      assert.equal(result.checks.length,1);assert.equal(result.checks[0].directory,check.directory);
      assert.equal(result.checks[0].base,base);
      if(outcome==='check-missing'){
        assert.ok(result.checks[0].exitCode<0,'A failed native launch retains its platform error exit code');
        assert.equal(result.checks[0].failureCode,'ENOENT');assert.match(result.checks[0].failure,/missing-check/);
      }else assert.equal(result.checks[0].exitCode,outcome==='check-fail'?1:0);
      assert.equal(existsSync(join(reviewer.directory,'invocation.json')),outcome==='check-pass');
      assert.equal(await git.target({repo,target:'main'}),base);
      if(outcome==='check-mutates')assert.notEqual(result.checks[0].candidate,await git.candidate(workspace.path));
      else assert.equal(result.checks[0].candidate,await git.candidate(workspace.path));
      return;
    }
    if(outcome==='dirty'){
      assert.equal(result.verification.candidate,undefined);
      assert.equal(existsSync(join(reviewer.directory,'invocation.json')),false,'A dirty candidate cannot start independent review');
      assert.match(readFileSync(join(workspace.path,'README.md'),'utf8'),/Unfinished author work/);
      assert.equal(await git.target({repo,target:'main'}),base);
      return;
    }
    if(outcome==='reject')assert.deepEqual(result.verification.findings,['Required usage example is missing']);
    if(outcome==='modified')assert.notEqual(result.verification.candidate,await git.candidate(workspace.path));
    else assert.equal(result.verification.candidate,await git.candidate(workspace.path));
    assert.equal(result.verification.directory,reviewer.directory);
    assert.equal(await git.target({repo,target:'main'}),base,'A rejected candidate must not reach the delivery target');
  }finally{await connection.close();}
});
}
