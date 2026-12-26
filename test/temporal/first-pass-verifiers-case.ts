import '../require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {test} from 'node:test';
import {ApplicationFailure} from '@temporalio/activity';
import {Client,type Connection} from '@temporalio/client';
import {GitDelivery} from '../../src/project/git.ts';
import type {Invocation} from '../../src/agents/herdr.ts';
import {loadProject} from '../../src/project/project.ts';
import type {invocationProof} from '../../src/temporal/invocation-workflow.ts';
import type {InvocationOutcome} from '../../src/temporal/invocation-types.ts';

const {sharedTemporalService,executeFixtureCommand}=await import(new URL('./service.mjs',import.meta.url).href) as {
  sharedTemporalService(activities:Record<string,unknown>):()=>Promise<{
    connection:Connection;namespace:string;taskQueue:string;run<T>(work:()=>Promise<T>):Promise<T>;
  }>;
  executeFixtureCommand(spec:Invocation):Promise<InvocationOutcome>;
};
const activities=await import(new URL('../../src/temporal/activities.mjs',import.meta.url).href);
const {evidenceReferences}=await import(new URL('../../src/temporal/evidence-references.mjs',import.meta.url).href) as {
  evidenceReferences(identity:{workflowId:string;runId:string},result:InvocationOutcome):{verification?:{secondOpinion?:string}};
};
const attempts=new Map<string,string[]>();
/** What the workflow says each review was, without the id that binds it to that run. */
const purposes=new Map<string,object|undefined>();
const crashed=new Set<string>();
const startTemporal=sharedTemporalService({...activities,acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
  stopInvocation(spec:Invocation){
    assert.ok(crashed.delete(spec.id),'Fence the exact failed invocation before retrying or finishing');
    return 'unstarted';
  },
  async executeInvocation(spec:Invocation){
    const name=basename(spec.directory);
    if(name.startsWith('verifier')){
      attempts.get(dirname(spec.directory))!.push(name);
      const {run,...purpose}=spec.purpose??{run:spec.id};
      assert.equal(run,spec.id);
      purposes.set(name,purpose);
    }
    // An answer without its closing bracket, as after the session's own reminder.
    if(spec.args[2]==='broken'&&name==='verifier'||spec.args[2]==='broken-twice')
      return executeFixtureCommand({...spec,args:['-e',spec.args[1]!.replace('}))','}).slice(0,-1))')]});
    if(/-pass-\d/.test(name)){
      const mode=spec.args[2];
      if(mode==='crash' || mode==='recover'&&!name.endsWith('-retry')){
        crashed.add(spec.id);
        throw ApplicationFailure.nonRetryable('Fixture Verifier crashed');
      }
      if(mode==='exit'||mode==='exit-third'&&name.includes('-pass-3'))
        return executeFixtureCommand({...spec,args:['-e','process.exit(7)']});
    }
    return executeFixtureCommand(spec);
  },
});

const cases=[
  {label:'one Verifier by default',mode:'exit',pass:true},
  {label:'a fresh Verifier after an answer in broken JSON (#1236)',mode:'broken',pass:true},
  {label:'only one fresh Verifier after broken JSON',mode:'broken-twice',pass:false},
  {label:'retry a crashed extra Verifier',mode:'recover',review:{firstPassVerifiers:2},pass:true},
  {label:'block after a repeated extra Verifier crash',mode:'crash',review:{firstPassVerifiers:2},pass:false,reason:/Fixture Verifier crashed/},
  {label:'block after a repeated nonzero exit',mode:'exit',review:{firstPassVerifiers:2},pass:false,reason:/Exit code 7/},
  {label:'allow partial review only with project opt-in',mode:'exit',review:{firstPassVerifiers:2,allowPartialVerifiers:true},pass:true,reason:/Exit code 7/},
];
for(const {label,mode,review,pass,reason} of cases)test(label,{timeout:120_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-first-pass-'));
  attempts.set(root,[]);
  t.after(()=>{
    attempts.delete(root);
    rmSync(root,{recursive:true,force:true});
  });
  const repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Fixture');
  await git.command(repo,'config','user.email','fixture@example.invalid');
  writeFileSync(join(repo,'feature.txt'),'done\n');
  await git.command(repo,'add','.');
  await git.command(repo,'commit','-m','candidate already present');
  const project=loadProject(join(repo,'crucible.json'),JSON.stringify({
    id:'review-fixture',repo:'.',target:'main',checks:[{name:'unit',executable:process.execPath,args:['-e','']}],review,
  }));
  const base=await git.target(project);
  const role=(name:string,args:string[]):Invocation=>({
    id:randomUUID(),directory:join(root,name),cwd:repo,executable:process.execPath,args,timeoutMs:15_000,
  });
  const author=role('developer',['-e','']);
  const verifier=role('verifier',['-e',`console.log(JSON.stringify({candidate:${JSON.stringify(base)},pass:true,findings:[],evidence:['Read feature.txt']}));`,mode]);
  const server=await startTemporal(),client=new Client({connection:server.connection,namespace:server.namespace});
  await server.run(async()=>{
    const handle=await client.workflow.start<typeof invocationProof>('invocationProof',{
      workflowId:author.id,taskQueue:server.taskQueue,args:[author,[],{invocation:verifier,base,project,deliver:true}],
      workflowExecutionTimeout:'1 minute',
    });
    const result=await handle.result();
    assert.equal(crashed.size,0);
    assert.deepEqual(attempts.get(root)?.sort(),review?['verifier','verifier-pass-2','verifier-pass-2-retry']:mode.startsWith('broken')?['verifier','verifier-fresh']:['verifier']);
    if(mode==='broken-twice')assert.match(result.verification?.findings[0]??'',/no structured result/);
    assert.equal(result.verification?.pass,pass);
    if(review)assert.deepEqual(['verifier','verifier-pass-2','verifier-pass-2-retry'].map(name=>purposes.get(name)),[{},{pass:2},{pass:2,recovery:true}]);
    assert.equal(result.verification?.status,pass?'passed':'unavailable');
    assert.equal(result.delivery?.status,pass?'delivered':undefined);
    const {verification}=evidenceReferences({workflowId:handle.workflowId,runId:handle.firstExecutionRunId},result);
    if(reason){
      assert.match(result.secondOpinion??'',/^1 of 2 Verifiers completed\./);
      assert.match(result.secondOpinion??'',reason);
      assert.equal(verification?.secondOpinion,result.secondOpinion);
      if(!pass)assert.equal(result.verification?.findings[0],result.secondOpinion);
    }else{
      assert.equal(result.secondOpinion,undefined);
    }
  });
});

test('all configured Verifiers review a repair after a candidate with conflict markers', {timeout:120_000},async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-first-pass-repair-'));
  attempts.set(root,[]);
  t.after(()=>{
    attempts.delete(root);
    rmSync(root,{recursive:true,force:true});
  });
  const repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Fixture');
  await git.command(repo,'config','user.email','fixture@example.invalid');
  writeFileSync(join(repo,'feature.txt'),'baseline\n');
  await git.command(repo,'add','.');
  await git.command(repo,'commit','-m','baseline');
  const project=loadProject(join(repo,'crucible.json'),JSON.stringify({
    id:'review-fixture',repo:'.',target:'main',checks:[{name:'unit',executable:process.execPath,args:['-e','']}],
    review:{firstPassVerifiers:3,allowPartialVerifiers:false},
  }));
  const id=randomUUID(),workspace=await git.create(project,id,join(root,'worktree'));
  const role=(name:string,script:string,...args:string[]):Invocation=>({
    id:randomUUID(),directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',script,...args],timeoutMs:15_000,
  });
  const author=role('developer',String.raw`
    const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
    const input=fs.readFileSync(0,'utf8'),repair=input.includes('Repair evidence:\n');
    if(repair)assert.match(input,/leftover Git conflict markers/);
    fs.writeFileSync('feature.txt',repair?'done\n':'<<<<<<< ours\nours\n=======\ntheirs\n>>>>>>> theirs\n');
    cp.execFileSync('git',['add','feature.txt']);
    cp.execFileSync('git',['commit','-m',repair?'remove conflict markers':'submit candidate']);
  `);
  const verifier=role('verifier',String.raw`
    const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
    assert.equal(fs.readFileSync('feature.txt','utf8'),'done\n');
    const candidate=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
    console.log(JSON.stringify({candidate,pass:true,findings:[],evidence:['Read feature.txt']}));
  `,'exit-third');
  const server=await startTemporal(),client=new Client({connection:server.connection,namespace:server.namespace});
  await server.run(async()=>{
    const handle=await client.workflow.start<typeof invocationProof>('invocationProof',{
      workflowId:id,taskQueue:server.taskQueue,args:[author,[],{invocation:verifier,base:workspace.base,project,deliver:true,repair:true}],
      workflowExecutionTimeout:'1 minute',
    });
    const result=await handle.result();
    assert.deepEqual(attempts.get(root)?.sort(),[
      'verifier-repair-1','verifier-repair-1-pass-2','verifier-repair-1-pass-3','verifier-repair-1-pass-3-retry',
    ]);
    assert.equal(result.repairs,1);
    assert.equal(result.repairHistory?.attempts[0]?.verification?.status,'rejected');
    assert.equal(result.repairHistory?.attempts[0]?.secondOpinion,undefined);
    assert.equal(result.verification?.status,'unavailable');
    assert.match(result.secondOpinion??'',/^2 of 3 Verifiers completed\. Verifier 3 failed twice: Exit code 7/);
    assert.equal(result.delivery,undefined);
    assert.equal(await git.target(project),workspace.base);
  });
});
