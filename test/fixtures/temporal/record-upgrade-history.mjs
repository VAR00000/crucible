// Record from a checkout before contribution capture was versioned. Run this script with an output JSON path, then scrub local metadata and gzip the history.
// Records, with this (old) checkout's workflows and activities, the histories the upgrade replay test needs.
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../../src/temporal/create-worker.mjs';
import {historyToJSON} from '@temporalio/common/lib/proto-utils';
import {GitDelivery} from '../../../src/git.ts';
import {captureInstructions} from '../../../src/engineering-skills.ts';
import * as activities from '../../../src/temporal/activities.mjs';
import {service,factoryWorkflows} from '../../temporal/service.mjs';

const out=process.argv[2];
const root=mkdtempSync(join(tmpdir(),'hf-record-upgrade-')),repo=join(root,'repo');mkdirSync(repo);
const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
writeFileSync(join(repo,'README.md'),'Baseline.\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
const project={id:'p',repo,target:'main',maxRepairRounds:1,checks:[{name:'whitespace',kind:'test',executable:'git',args:['diff','--check']}]};
const base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner')),instructions=captureInstructions(root),id=randomUUID();
const heads=join(root,'heads');mkdirSync(heads);
const setup="const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path'),assert=require('node:assert/strict');const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8'}).trim();";
const author={id:randomUUID(),directory:join(root,'author'),cwd:workspace.path,instructions,executable:process.execPath,stdin:'Assemble.',args:['-e',setup+`
  const input=fs.readFileSync(0,'utf8');
  if(!input.includes('Returned contributions:\\n')){fs.writeFileSync('CONTRACT.md','Shared contract.\\n');git('add','.');git('commit','-m','shared draft');
    console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),assignments:['bootstrap','docs'].map(key=>({key,effect:'change',outcome:'Write '+key,acceptance:['Add '+key+'.md']}))}));
  }else{
    for(const key of ['bootstrap','docs']){const file=path.join(${JSON.stringify(heads)},key);if(fs.existsSync(file))git('cherry-pick',fs.readFileSync(file,'utf8').trim());}
    console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));}`]};
const reviewScript=files=>setup+`
  const input=JSON.parse(fs.readFileSync(0,'utf8').split('Verification candidate:\\n').at(-1));
  console.log(JSON.stringify({candidate:input.candidate,pass:true,findings:[],evidence:['Read at '+input.candidate]}));`;
const verifier={id:randomUUID(),directory:join(root,'verifier'),cwd:workspace.path,instructions,executable:process.execPath,args:['-e',reviewScript([])]};
const contributor=key=>setup+`
  fs.writeFileSync(${JSON.stringify(key+'.md')},'Contribution.\\n');git('add',${JSON.stringify(key+'.md')});git('commit','--allow-empty','-m',${JSON.stringify(key)});
  const head=path.join(${JSON.stringify(heads)},${JSON.stringify(key)});if(!fs.existsSync(head))fs.writeFileSync(head,git('rev-parse','HEAD'));
  ${key==='bootstrap'?"for(const dir of ['.runtime','.tools']){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'generated.bin'),'generated');}":"fs.appendFileSync('README.md','Edited and never committed.\\n');"}
  console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`;
const server=await service(root),connection=await NativeConnection.connect({address:server.address}),client=new Client({connection:server.connection});
try{
  const worker=await createFactoryWorker({connection,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
    prepareAssignments:async(...args)=>(await activities.prepareAssignments(...args)).map(child=>({...child,invocation:{...child.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',contributor(child.key)]},
      review:{...child.review,invocation:{...child.review.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',reviewScript([child.key+'.md'])]}}}))}});
  const histories={};
  const result=await worker.runUntil(async()=>{
    const workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,
      args:[author,[],{invocation:verifier,base,project,deliver:true,team:{id:'foundation',outcome:'Foundation',acceptance:['Both'],directory:join(root,'team'),project}}]});
    const result=await workflow.result();
    const pending=[id];
    while(pending.length){
      const workflowId=pending.shift(),history=await client.workflow.getHandle(workflowId).fetchHistory();
      histories[workflowId]=JSON.parse(historyToJSON(history));
      for(const event of history.events??[]){const child=event.startChildWorkflowExecutionInitiatedEventAttributes?.workflowId;if(child)pending.push(child);}
    }
    return result;});
  writeFileSync(out,JSON.stringify({recordedAt:'legacy-contribution-capture',root:id,status:result.verification?.status,findings:result.verification?.findings,histories},null,1));
  console.log('recorded',Object.keys(histories).length,'histories; owner',result.verification?.status,result.verification?.findings?.[0]);
}finally{await connection.close();await server.close();}
