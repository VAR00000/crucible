import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {GitDelivery} from '../../src/project/git.ts';
import {readInvocationInput} from '../../src/contracts/invocation-input.ts';
import {readRetainedSourceVerdict} from '../../src/checks/source-verdict.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService(activities);
const common=`const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();`;

async function review(id,author,verifier,base,project){
  const server=await startTemporal();
  const client=new Client({connection:server.connection,namespace:server.namespace});
  return server.run(()=>client.workflow.execute('invocationProof',{workflowId:id,taskQueue:server.taskQueue,
    args:[author,[],{invocation:verifier,base,project,repair:true}]}));
}

// All first-pass Verifiers receive the passed candidate gate. Their findings still combine in one repair.
export function reviewAndCheckCase(size,firstPassVerifiers){
test(
  `first-pass findings after the candidate gate combine into one repair (${size===1?'inline':`${firstPassVerifiers} compact verdicts`})`,{skip:herdrCoreSkip,timeout:240_000},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-review-checks-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'a.txt'),'a');await command('add','.');await command('commit','-m','base');
  const times=join(root,'times.jsonl'),inputs=join(root,'inputs.jsonl');
  const stamp=(name,phase)=>`fs.appendFileSync(${JSON.stringify(times)},JSON.stringify([${JSON.stringify(name)},${JSON.stringify(phase)}])+'\\n');`;
  const check={name:'unit',kind:'test',tier:'fast',executable:process.execPath,args:['-e',common+stamp('check','passed')]};
  const project={id:'concurrent',repo,target:'main',checks:[check],maxRepairRounds:3,review:{firstPassVerifiers}};
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:40000});
  const author=role('developer',`const input=fs.readFileSync(0,'utf8');fs.appendFileSync(${JSON.stringify(inputs)},JSON.stringify(input)+'\\n');
    if(input.includes('Repair attempt')){fs.rmSync('bug.txt');fs.writeFileSync('feature.txt','done');git('add','-A');git('commit','-m','repair both');}
    else{fs.writeFileSync('bug.txt','bug');git('add','.');git('commit','-m','work');}`);
  const verifier=role('verifier',stamp('verifier','start')+`const head=git('rev-parse','HEAD');`+
    `console.log(JSON.stringify(fs.existsSync('feature.txt')?{candidate:head,pass:true,findings:[],evidence:['feature present']}
      :{candidate:head,pass:false,findings:['feature.txt is missing'],ledger:[{finding:1,class:'criterion: feature file'}],evidence:['read the tree '.repeat(${size})]}));`);
  const result=await review(id,author,verifier,base,project);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,1200));
  const developer=readFileSync(inputs,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.equal(developer.length,2,'one repair round fixed both');
  const repair=JSON.parse(developer[1].split('Repair evidence:\n').at(-1));
  const {findings,evidence,verdictReferences}=repair.verification;
  assert.deepEqual(findings.slice(0,firstPassVerifiers),Array(firstPassVerifiers).fill('feature.txt is missing'));
  assert.deepEqual(evidence.slice(0,firstPassVerifiers),Array(firstPassVerifiers).fill('read the tree '.repeat(size)));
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
  assert.equal(repair.checks[0].exitCode,0);
  assert.deepEqual(result.repairKinds,{verifier:1,check:0,merge:0});
  const stamps=readFileSync(times,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.deepEqual(stamps[0],['check','passed']);
  assert.deepEqual(stamps.slice(1,firstPassVerifiers+1),Array(firstPassVerifiers).fill(['verifier','start']));
});
}
