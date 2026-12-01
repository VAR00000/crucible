import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../create-worker.mjs';
import {GitDelivery} from '../../../src/git.ts';
import {readInvocationInput} from '../../../src/invocation-input.ts';
import {readRetainedSourceVerdict} from '../../../src/source-verdict.ts';
import * as activities from '../activities.mjs';
import {factoryWorkflows,service} from './service.mjs';

// The candidate's fast check runs beside its source review; a rejection and a check failure reach the Developer as one
// repair round instead of two.
for(const [size,firstPassVerifiers] of [[1,1],[800,1],[800,2]])test(
  `review and candidate check combine into one repair (${size===1?'inline':`${firstPassVerifiers} compact verdicts`})`,{timeout:240_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-review-checks-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'a.txt'),'a');await command('add','.');await command('commit','-m','base');
  const times=join(root,'times.jsonl'),inputs=join(root,'inputs.jsonl');
  const stamp=(name,phase)=>`fs.appendFileSync(${JSON.stringify(times)},JSON.stringify([${JSON.stringify(name)},${JSON.stringify(phase)},Date.now()])+'\\n');`;
  const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim(),wait=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);";
  // The check fails while bug.txt exists and finishes inside the review, so both reach the Developer together.
  const check={name:'unit',kind:'test',tier:'fast',executable:process.execPath,args:['-e',common+stamp('check','start')+
    "wait(2000);"+stamp('check','end')+"if(fs.existsSync('bug.txt')){"+stamp('check','failed')+"console.error('unit: 1 failing (bug.txt present)');process.exit(1);}"]};
  const project={id:'concurrent',repo,target:'main',checks:[check],maxRepairRounds:3,review:{firstPassVerifiers}};
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:20000});
  const author=role('developer',`const input=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(inputs)},JSON.stringify(input)+'\\n');
    if(input.includes('Repair attempt')){fs.rmSync('bug.txt');fs.writeFileSync('feature.txt','done');git('add','-A');git('commit','-m','repair both');}
    else{fs.writeFileSync('bug.txt','bug');git('add','.');git('commit','-m','work');}`);
  const verifier=role('verifier',stamp('verifier','start')+`wait(15000);const head=git('rev-parse','HEAD');`+stamp('verifier','end')+
    `console.log(JSON.stringify(fs.existsSync('feature.txt')?{candidate:head,pass:true,findings:[],evidence:['feature present']}
      :{candidate:head,pass:false,findings:['feature.txt is missing'],ledger:[{finding:1,class:'criterion: feature file'}],evidence:['read the tree '.repeat(${size})]}));`);
  const server=await service(root);t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const worker=await createFactoryWorker({connection,taskQueue:id,...await factoryWorkflows(),activities});
  const client=new Client({connection:server.connection});
  const result=await worker.runUntil(()=>client.workflow.execute('invocationProof',{workflowId:id,taskQueue:id,
    args:[author,[],{invocation:verifier,base,project,repair:true}]}));
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,1200));
  const developer=readFileSync(inputs,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.equal(developer.length,2,'one repair round fixed both');
  const repair=JSON.parse(developer[1].split('Repair evidence:\n').at(-1));
  const {findings,evidence,verdictReferences}=repair.verification;
  assert.deepEqual(findings.slice(0,firstPassVerifiers),Array(firstPassVerifiers).fill('feature.txt is missing'));
  assert.deepEqual(evidence.slice(0,firstPassVerifiers),Array(firstPassVerifiers).fill('read the tree '.repeat(size)));
  assert.match(findings[firstPassVerifiers]??'',/Also, a check ran beside the review and failed[\s\S]*bug\.txt present/);
  if(firstPassVerifiers===2){
    assert.equal(verdictReferences.length,2);
    assert.equal(new Set(verdictReferences.map(ref=>ref.directory)).size,2);
    for(const {directory,verdictSha256} of verdictReferences){
      assert.match(verdictSha256,/^[a-f0-9]{64}$/);
      const verdict=readRetainedSourceVerdict(directory,verdictSha256);
      assert.equal(verdict.pass,false);
      assert.equal(verdict.candidate,repair.verification.candidate);
    }
    const repairedReview=JSON.parse(readFileSync(join(result.verification.directory,'invocation.json'),'utf8'));
    const context=JSON.parse(readInvocationInput(repairedReview).split('Verification candidate:\n').at(-1));
    assert.deepEqual(context.repairReview.verdicts,verdictReferences.map(({directory,verdictSha256})=>
      ({verdict:join(directory,'stdout.log'),verdictSha256})));
  }
  assert.equal(repair.checks.length,1);
  assert.equal(repair.checks[0].exitCode,1);
  assert.deepEqual(result.repairKinds,{verifier:1,check:0,merge:0});
  // In the first round the check started before the review ended and the review before the check ended.
  const stamps=readFileSync(times,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.equal(stamps.filter(([who,phase])=>who==='check'&&phase==='failed').length,1,
    'Only a passing source review can authorize a retry');
  const first=(name,phase)=>stamps.find(([who,what])=>who===name&&what===phase)[2];
  assert.ok(first("check","start")<first("verifier","end")&&first("verifier","start")<first("check","end"),JSON.stringify({stamps,timing:result.checks?.map(check=>check.verificationTiming),events:result.repairHistory}).slice(0,4000));
});

// A rejected review does not wait for the check that runs beside it: the check is cancelled and joined.
test('a rejection cancels the slow check beside it and the repair starts at once',{timeout:240_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-review-cancel-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'a.txt'),'a');await command('add','.');await command('commit','-m','base');
  const times=join(root,'times.jsonl');
  const stamp=(name,phase)=>`fs.appendFileSync(${JSON.stringify(times)},JSON.stringify([${JSON.stringify(name)},${JSON.stringify(phase)},Date.now()])+'\\n');`;
  const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim(),wait=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);";
  // The first candidate's check would take a minute.
  const check={name:'unit',kind:'test',tier:'fast',executable:process.execPath,args:['-e',common+stamp('check','start')+
    "if(!fs.existsSync('feature.txt'))wait(60000);"+stamp('check','end')]};
  const project={id:'cancel',repo,target:'main',checks:[check],maxRepairRounds:3};
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:90000});
  const author=role('developer',`const input=fs.readFileSync(0,'utf8');`+stamp('developer','start')+`
    if(input.includes('Repair attempt')){fs.writeFileSync('feature.txt','done');git('add','-A');git('commit','-m','repair');}
    else{fs.writeFileSync('work.txt','w');git('add','.');git('commit','-m','work');}`);
  const verifier=role('verifier',`wait(3000);const head=git('rev-parse','HEAD');console.log(JSON.stringify(fs.existsSync('feature.txt')?{candidate:head,pass:true,findings:[],evidence:['ok']}
      :{candidate:head,pass:false,findings:['feature.txt is missing'],ledger:[{finding:1,class:'criterion: feature file'}],evidence:['read the tree']}));`);
  const server=await service(root);t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const worker=await createFactoryWorker({connection,taskQueue:id,...await factoryWorkflows(),activities});
  const client=new Client({connection:server.connection});
  const result=await worker.runUntil(()=>client.workflow.execute('invocationProof',{workflowId:id,taskQueue:id,
    args:[author,[],{invocation:verifier,base,project,repair:true}]}));
  assert.equal(result.verification?.pass,true,JSON.stringify(result).slice(0,1500));
  const stamps=readFileSync(times,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const checkStart=stamps.find(([who])=>who==='check')[2],repair=stamps.filter(([who])=>who==='developer')[1][2];
  assert.ok(repair-checkStart<45_000,'the repair did not wait for the slow check: '+JSON.stringify(stamps));
});
