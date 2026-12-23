import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {factoryWorkflows,service} from './service.mjs';

// Historical evidence can stop a standalone assignment or return through a contribution hold.
for(const mode of ['standalone','contribution']){
  test('historical-only rejection as '+mode,{skip: herdrCoreSkip, timeout:240_000},async t=>{
    const root=mkdtempSync(join(tmpdir(),'hf-owner-hold-')),repo=join(root,'repo'),git=new GitDelivery();
    mkdirSync(repo);
    const command=(...args)=>git.command(repo,...args);
    await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
    writeFileSync(join(repo,'a.txt'),'a');await command('add','.');await command('commit','-m','base');
    const project={id:'hold',repo,target:'main',checks:[{name:'unit',kind:'test',executable:process.execPath,args:['-e','']}],maxRepairRounds:3};
    const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
    const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
    const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:15000});
    const author=role('developer',"fs.appendFileSync('runs.txt','run\\n');git('add','runs.txt');git('commit','-m','work');");
    const verifier=role('verifier',`const head=git('rev-parse','HEAD');
      console.log(JSON.stringify({candidate:head,pass:false,findings:['The original RED run was never captured'],ledger:[{finding:1,historicalUnavailable:true,class:'AC7 | history | RED'}],evidence:['read the transcript']}));`);
    const server=await service(root);t.after(()=>server.close());
    const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities});
    const client=new Client({connection:server.connection, namespace: server.namespace});
    const review={invocation:verifier,base,project,repair:true,...(mode==='contribution'?{sourceContribution:true}:{})};
    await worker.runUntil(async()=>{
      const handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,[],review]});
      const result=await handle.result();
      assert.equal(result.verification.status,'unavailable');
      if(mode==='contribution'){
        // A contribution returns the decision request instead of waiting where no dashboard looks.
        assert.equal(result.verification.ownerHold?.kind,'decision');
        assert.match(result.verification.ownerHold.reason,/Owner decision needed[\s\S]*F1: The original RED run was never captured/);
        return;
      }
      assert.ok(result.verification.findings.includes('The original RED run was never captured'));
      assert.equal((await handle.query('workflowReports')).needs,undefined);
    });
  });
}
