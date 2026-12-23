import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {FactoryStore} from '../../src/store.ts';
import {fakeTrackerTools} from '../fake-tracker.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {service,factoryWorkflows} from './service.mjs';
import {specificFinding} from '../../src/temporal/outcome-reason.ts';

// A Blocked receipt names its own cause, and an outcome waiting on it names that prerequisite and its cause,
// so the ticket, status --intake and the dashboard show the finding instead of a generic aggregate sentence.
for(const ownerRoute of [false,true])test(`blocked receipts preserve the real finding ${ownerRoute?'after the owner response deadline':'without an owner route'}`,{skip: herdrCoreSkip, timeout:120_000},async t=>{
  assert.equal(specificFinding(["Stopped after 2 repair rounds; the Verifier's last findings follow.",'Required check npm test did not pass']),
    'Required check npm test did not pass (Stopped after 2 repair rounds)');
  assert.equal(specificFinding(['Only finding']),'Only finding');
  const root=mkdtempSync(join(tmpdir(),'hf-blocked-reasons-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Baseline');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'blocked',repo,target:'main',maxRepairRounds:1,checks:[{name:'whitespace',kind:'test',executable:'git',args:['diff','--check']}],
    ...(ownerRoute?{tracker:{type:'github',repo:'acme/widgets'}}:{})};
  const state=join(root,'factory.sqlite');
  const tracker=ownerRoute?fakeTrackerTools(root):undefined;
  const store=ownerRoute?new FactoryStore(state):undefined;
  t.after(()=>store?.close());
  const intake=store?.createIntake(project.id,'Deliver tracked fixture',{project});
  if(tracker){
    for(const key of ['GH_EXECUTABLE','FAKE_TRACKER_LOG']){
      const previous=process.env[key];
      process.env[key]=tracker.env[key];
      t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
    }
    store.claimTicket({intake:intake.id,outcome:'first',title:'First ticket',
      ticket:{tracker:'github',id:'13',url:'https://github.com/acme/widgets/issues/13'}});
  }
  const id=randomUUID(),server=await service(root),native=await NativeConnection.connect({address:server.address}),client=new Client({connection:server.connection, namespace: server.namespace});
  try{
    const worker=await createFactoryWorker({connection:native, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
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
        return [author,[],{base:workspace.base,invocation:verifier,project,deliver:true,repair:true,
          ...(ownerRoute?{temporalRoute:{state,admission:'temporal',attempt:'fixture'},ownerResponseTimeoutMs:2_000,
            ...(item.key==='first'?{ticket:{intake:intake.id,key:item.key}}:{})}:{})}];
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
    if(ownerRoute){
      assert.match(first.waiting.resumeCondition,/owner response window expired/);
      assert.equal(store.tickets(intake.id)[0].settlement?.reason,first.reason);
      const comments=tracker.calls().filter(call=>call.args[1]==='comment'&&call.stdin.includes('expired waiting for the owner'));
      assert.equal(comments.length,1);
      assert.match(comments[0].stdin,/run it again \(`crucible retry`\)/);
    }
    assert.equal(second.status,'Blocked');assert.deepEqual(second.blockedBy,['first']);
    assert.match(second.reason,/^Waits for first, which is blocked: Commit or discard these uncommitted changes/);
    assert.match(result.aggregate.finding,/first: .*Commit or discard[\s\S]*second: Waits for first[\s\S]*third: The Developer exited/);
  }finally{await native.close();await server.close();}
});
