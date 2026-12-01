import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../create-worker.mjs';
import {GitDelivery} from '../../../src/git.ts';
import * as activities from '../activities.mjs';
import {service,factoryWorkflows} from './service.mjs';
import {specificFinding} from '../outcome-reason.ts';

// A Blocked receipt names its own cause, and an outcome waiting on it names that prerequisite and its cause,
// so the ticket, status --intake and the dashboard show the finding instead of a generic aggregate sentence.
test('blocked receipts carry the real finding, and a dependent outcome names the blocked prerequisite and its reason',async()=>{
  assert.equal(specificFinding(["Stopped after 2 repair rounds; the Verifier's last findings follow.",'Required check npm test did not pass']),
    'Required check npm test did not pass (Stopped after 2 repair rounds)');
  assert.equal(specificFinding(['Only finding']),'Only finding');
  const root=mkdtempSync(join(tmpdir(),'hf-blocked-reasons-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Baseline');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'blocked',repo,target:'main',maxRepairRounds:1,checks:[{name:'whitespace',kind:'test',executable:'git',args:['diff','--check']}]};
  const id=randomUUID(),server=await service(root),native=await NativeConnection.connect({address:server.address}),client=new Client({connection:server.connection});
  try{
    const worker=await createFactoryWorker({connection:native,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
      readGoalPlan:async()=>[{key:'first',effect:'change',dependencies:[]},{key:'second',effect:'change',dependencies:['first']},{key:'third',effect:'change',dependencies:[]}],
      readGoalConcurrency:async()=>3,
      acquireGoalSlot:async()=>true,releaseGoalSlot:async()=>{},
      prepareGoalOutcome:async(_manifest,item,identity)=>{
        const workspace=await git.create(project,identity,join(root,item.key));
        // The first Developer leaves a tracked edit uncommitted every time: a repair round, then the cap.
        const author={id:identity,directory:join(root,item.key+'-dev'),cwd:workspace.path,executable:process.execPath,timeoutMs:60000,
          agent:{role:'developer',name:item.key,task:item.key},args:['-e',item.key==='third'?'process.exit(3)':`const fs=require('node:fs'),cp=require('node:child_process');
            fs.writeFileSync('${item.key}.md','${item.key}');cp.execFileSync('git',['add','${item.key}.md']);cp.execFileSync('git',['commit','--allow-empty','-m','${item.key}']);
            fs.appendFileSync('README.md',' dirty');console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()}));`]};
        const verifier={id:identity+'-verifier',directory:join(root,identity+'-verifier'),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
          agent:{role:'verifier',name:'v',task:'v'},args:['-e',`console.log(JSON.stringify({candidate:require('node:child_process').execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),pass:true,findings:[],evidence:['read']}))`]};
        return [author,[],{base:workspace.base,invocation:verifier,project,deliver:true,repair:true}];
      }}});
    const result=await worker.runUntil(async()=>{
      const handle=await client.workflow.start('goalWorkflow',{workflowId:id,taskQueue:id,args:[{path:'fixture',sha256:'fixture'}]});
      return handle.result();
    });
    const [first,second,third]=result.outcomes;
    // A Developer that only exits still names the role, the exit and where its evidence is.
    assert.equal(third.status,'Blocked');
    assert.match(third.reason,/^The Developer exited with exit code 3, without a result; evidence: .*third-dev/);
    assert.equal(first.status,'Blocked');
    assert.match(first.reason,/^Commit or discard these uncommitted changes to tracked files, then submit again: README\.md \(Stopped after 1 repair rounds\)$/);
    assert.equal(second.status,'Blocked');assert.deepEqual(second.blockedBy,['first']);
    assert.match(second.reason,/^Waits for first, which is blocked: Commit or discard these uncommitted changes/);
    assert.match(result.aggregate.finding,/first: .*Commit or discard[\s\S]*second: Waits for first[\s\S]*third: The Developer exited/);
  }finally{await native.close();await server.close();}
});
