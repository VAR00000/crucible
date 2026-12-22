import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {service,factoryWorkflows} from './service.mjs';

// A required contribution that fails before its first commit did nothing; the one that depends on it is skipped.
// Neither may become a note: the owner's outcome ends with a reason naming the contribution that failed first.
test('a required contribution that failed before committing anything, and its dependent, keep the owner blocked',{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-required-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Baseline.\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'p',repo,target:'main',maxRepairRounds:1,checks:[{name:'whitespace',kind:'test',executable:'git',args:['diff','--check']}]};
  const base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner')),instructions=captureInstructions(root),id=randomUUID();
  const setup="const fs=require('node:fs'),cp=require('node:child_process');const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8'}).trim();";
  const author={id:randomUUID(),directory:join(root,'author'),cwd:workspace.path,instructions,executable:process.execPath,stdin:'Assemble a and b.',args:['-e',setup+`
    const input=fs.readFileSync(0,'utf8');
    if(!input.includes('Returned contributions:\\n')){fs.writeFileSync('CONTRACT.md','Shared contract.\\n');git('add','.');git('commit','-m','shared draft');
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),assignments:[{key:'a',effect:'change',outcome:'Write a',acceptance:['Add a.md']},
        {key:'b',effect:'change',outcome:'Write b',acceptance:['Add b.md'],dependencies:['a']}]}));
    }else console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`]};
  const review=setup+`const input=JSON.parse(fs.readFileSync(0,'utf8').split('Verification candidate:\\n').at(-1));
    console.log(JSON.stringify({candidate:input.candidate,pass:true,findings:[],evidence:['read']}));`;
  const verifier={id:randomUUID(),directory:join(root,'verifier'),cwd:workspace.path,instructions,executable:process.execPath,args:['-e',review]};
  const server=await service(root),connection=await NativeConnection.connect({address:server.address}),client=new Client({connection:server.connection, namespace: server.namespace});
  try{
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
      prepareAssignments:async(...args)=>(await activities.prepareAssignments(...args)).map(child=>({...child,
        invocation:{...child.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',child.key==='a'
          ?"console.error('a cannot start: missing tool');process.exit(1);"
          :setup+"fs.writeFileSync('b.md','b\\n');git('add','b.md');git('commit','-m','b');console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));"]},
        review:{...child.review,invocation:{...child.review.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',review]}}}))}});
    const result=await worker.runUntil(async()=>(await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,
      args:[author,[],{invocation:verifier,base,project,deliver:true,team:{id:'t',outcome:'Both',acceptance:['a and b'],directory:join(root,'team'),project}}]})).result());
    assert.notEqual(result.delivery?.status,'delivered');
    assert.equal(result.verification?.status,'unavailable');
    assert.equal(result.contributionNotes,undefined,'neither failed contribution became a note');
    assert.match(result.verification.findings[0],/^Required contribution a did not complete successfully/);
    assert.match(result.verification.findings[1],/^Required contribution b did not complete successfully: A required contribution has not passed/);
  }finally{await connection.close();await server.close();}
});
