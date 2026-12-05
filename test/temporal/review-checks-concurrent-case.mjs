import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {GitDelivery} from '../../src/git.ts';
import {readInvocationInput} from '../../src/invocation-input.ts';
import {readRetainedSourceVerdict} from '../../src/source-verdict.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService(activities);
const common=`const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();
  const waitFor=predicate=>{const deadline=Date.now()+30000;
    while(!predicate()){
      if(Date.now()>=deadline)throw Error('The peer command did not reach its barrier');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);
    }};`;

async function review(id,author,verifier,base,project,checkGate){
  const server=await startTemporal();
  const client=new Client({connection:server.connection, namespace: server.namespace});
  return server.run(async()=>{
    const handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:server.taskQueue,
      args:[author,[],{invocation:verifier,base,project,repair:true}]});
    try{
      if(checkGate){
        // The command can exit before the Workflow has received its failed check. Release the review only after that receipt.
        const deadline=Date.now()+30_000;
        let failed=false;
        while(!failed&&Date.now()<deadline){
          const reports=await server.connection.withDeadline(deadline,()=>handle.query('workflowReports')).catch(()=>undefined);
          failed=reports?.events.some(event=>event.stage==='CheckFailed'&&event.directory===checkGate.directory)??false;
          if(!failed)await delay(50);
        }
        assert.ok(failed,'The Workflow retained the failed check before review could reject');
        writeFileSync(checkGate.release,'check failure observed');
      }
      return await handle.result();
    }catch(error){
      await server.connection.withDeadline(Date.now()+5_000,()=>handle.terminate('Fixture failed')).catch(()=>{});
      throw error;
    }
  });
}

// The candidate's fast check runs beside its source review; a rejection and a check failure reach the Developer as one
// repair round instead of two.
export function reviewAndCheckCase(size,firstPassVerifiers){
test(
  `review and candidate check combine into one repair (${size===1?'inline':`${firstPassVerifiers} compact verdicts`})`,{skip:herdrCoreSkip,timeout:240_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-review-checks-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'a.txt'),'a');await command('add','.');await command('commit','-m','base');
  const times=join(root,'times.jsonl'),inputs=join(root,'inputs.jsonl'),reviewsStarted=join(root,'reviews-started');
  const stamp=(name,phase)=>`fs.appendFileSync(${JSON.stringify(times)},JSON.stringify([${JSON.stringify(name)},${JSON.stringify(phase)},Date.now()])+'\\n');`;
  // The check fails while bug.txt exists and finishes inside the review, so both reach the Developer together.
  const check={name:'unit',kind:'test',tier:'fast',executable:process.execPath,args:['-e',common+stamp('check','start')+
    `if(fs.existsSync('bug.txt'))waitFor(()=>fs.existsSync(${JSON.stringify(reviewsStarted)})&&fs.statSync(${JSON.stringify(reviewsStarted)}).size>=${firstPassVerifiers});`+
    stamp('check','end')+"if(fs.existsSync('bug.txt')){"+stamp('check','failed')+"console.error('unit: 1 failing (bug.txt present)');process.exit(1);}"]};
  const project={id:'concurrent',repo,target:'main',checks:[check],maxRepairRounds:3,review:{firstPassVerifiers}};
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:40000});
  const author=role('developer',`const input=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(inputs)},JSON.stringify(input)+'\\n');
    if(input.includes('Repair attempt')){fs.rmSync('bug.txt');fs.writeFileSync('feature.txt','done');git('add','-A');git('commit','-m','repair both');}
    else{fs.writeFileSync('bug.txt','bug');git('add','.');git('commit','-m','work');}`);
  const checkGate={directory:join(author.directory,'check-0'),release:join(root,'release-review')};
  const verifier=role('verifier',stamp('verifier','start')+`if(!fs.existsSync('feature.txt')){
    fs.appendFileSync(${JSON.stringify(reviewsStarted)},'1');waitFor(()=>fs.existsSync(${JSON.stringify(checkGate.release)}));
  }const head=git('rev-parse','HEAD');`+stamp('verifier','end')+
    `console.log(JSON.stringify(fs.existsSync('feature.txt')?{candidate:head,pass:true,findings:[],evidence:['feature present']}
      :{candidate:head,pass:false,findings:['feature.txt is missing'],ledger:[{finding:1,class:'criterion: feature file'}],evidence:['read the tree '.repeat(${size})]}));`);
  const result=await review(id,author,verifier,base,project,checkGate);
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

}

// A rejected review does not wait for the check that runs beside it: the check is cancelled and joined.
export function reviewCancelsCheckCase(){
test('a rejection cancels the slow check beside it and the repair starts at once',{skip:herdrCoreSkip,timeout:240_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-review-cancel-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'a.txt'),'a');await command('add','.');await command('commit','-m','base');
  const times=join(root,'times.jsonl'),checkStarted=join(root,'check-started');
  const stamp=(name,phase)=>`fs.appendFileSync(${JSON.stringify(times)},JSON.stringify([${JSON.stringify(name)},${JSON.stringify(phase)},Date.now()])+'\\n');`;
  // The first candidate's check can only finish through cancellation.
  const check={name:'unit',kind:'test',tier:'fast',executable:process.execPath,args:['-e',common+stamp('check','start')+
    `if(!fs.existsSync('feature.txt')){fs.writeFileSync(${JSON.stringify(checkStarted)},'started');setInterval(()=>{},1000);}
     else{${stamp('check','end')}}`]};
  const project={id:'cancel',repo,target:'main',checks:[check],maxRepairRounds:3};
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:90000});
  const author=role('developer',`const input=fs.readFileSync(0,'utf8');`+stamp('developer','start')+`
    if(input.includes('Repair attempt')){fs.writeFileSync('feature.txt','done');git('add','-A');git('commit','-m','repair');}
    else{fs.writeFileSync('work.txt','w');git('add','.');git('commit','-m','work');}`);
  const verifier=role('verifier',`if(!fs.existsSync('feature.txt'))waitFor(()=>fs.existsSync(${JSON.stringify(checkStarted)}));
    const head=git('rev-parse','HEAD');console.log(JSON.stringify(fs.existsSync('feature.txt')?{candidate:head,pass:true,findings:[],evidence:['ok']}
      :{candidate:head,pass:false,findings:['feature.txt is missing'],ledger:[{finding:1,class:'criterion: feature file'}],evidence:['read the tree']}));`);
  const result=await review(id,author,verifier,base,project);
  assert.equal(result.verification?.pass,true,JSON.stringify(result).slice(0,1500));
  const stamps=readFileSync(times,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const checkStart=stamps.find(([who])=>who==='check')[2],repair=stamps.filter(([who])=>who==='developer')[1][2];
  assert.ok(repair-checkStart<45_000,'the repair did not wait for the slow check: '+JSON.stringify(stamps));
});
}
