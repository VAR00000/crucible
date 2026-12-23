import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {existsSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {service,factoryWorkflows} from './service.mjs';

// One contributor left untracked generated directories, another left a tracked edit
// uncommitted after committing its work. The first is a repair round (ignore them), not a dead end; the second,
// already collected by the owner, cannot block the owner's clean candidate, which is what is verified.
test('unignored generated files are a repair round and a contribution the owner already holds cannot block its candidate',{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-capture-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  await git.command(repo,'config','core.autocrlf','false');
  writeFileSync(join(repo,'README.md'),'Baseline.\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'p',repo,target:'main',maxRepairRounds:1,checks:[{name:'whitespace',kind:'test',executable:'git',args:['diff','--check']}]};
  const base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner')),instructions=captureInstructions(root),id=randomUUID();
  const heads=join(root,'heads');mkdirSync(heads);
  const setup="const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path'),assert=require('node:assert/strict');const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8'}).trim();";
  const author={id:randomUUID(),directory:join(root,'author'),cwd:workspace.path,instructions,executable:process.execPath,stdin:'Assemble the bootstrap and the documentation.',args:['-e',setup+`
    const input=fs.readFileSync(0,'utf8');
    if(!input.includes('Returned contributions:\\n')){fs.writeFileSync('CONTRACT.md','Shared contract.\\n');git('add','.');git('commit','-m','shared draft');
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),assignments:['bootstrap','docs'].map(key=>({key,effect:'change',outcome:'Write '+key,acceptance:['Add '+key+'.md']}))}));
    }else{
      for(const key of ['bootstrap','docs'])git('cherry-pick',fs.readFileSync(path.join(${JSON.stringify(heads)},key),'utf8').trim());
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));}`]};
  const reviewScript=files=>setup+`
    const input=JSON.parse(fs.readFileSync(0,'utf8').split('Verification candidate:\\n').at(-1));assert.equal(git('rev-parse','HEAD'),input.candidate);
    for(const file of ${JSON.stringify(files)})assert.ok(fs.existsSync(file),file);
    console.log(JSON.stringify({candidate:input.candidate,pass:true,findings:[],evidence:['Read '+${JSON.stringify(files.join(', '))}+' at '+input.candidate]}));`;
  const verifier={id:randomUUID(),directory:join(root,'verifier'),cwd:workspace.path,instructions,executable:process.execPath,args:['-e',reviewScript(['CONTRACT.md','bootstrap.md','docs.md'])]};
  const contributor=key=>setup+`
    const input=fs.readFileSync(0,'utf8');
    if(input.includes('add them to .gitignore')){fs.writeFileSync('.gitignore','.runtime/\\n.tools/\\n');git('add','.gitignore');git('commit','-m','ignore generated directories');}
    fs.writeFileSync(${JSON.stringify(key+'.md')},'Contribution.\\n');git('add',${JSON.stringify(key+'.md')});git('commit','--allow-empty','-m',${JSON.stringify(key)});
    const head=path.join(${JSON.stringify(heads)},${JSON.stringify(key)});if(!fs.existsSync(head))fs.writeFileSync(head,git('rev-parse','HEAD'));
    ${key==='bootstrap'
      ?"for(const dir of ['.runtime','.tools']){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'generated.bin'),'generated');}"
      :"fs.appendFileSync('README.md','Edited and never committed.\\n');"}
    console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`;
  const server=await service(root),connection=await NativeConnection.connect({address:server.address}),client=new Client({connection:server.connection, namespace: server.namespace}),prepared=[];
  try{
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
      prepareAssignments:async(...args)=>{
        const children=await activities.prepareAssignments(...args);prepared.push(...children);
        return children.map(child=>({...child,invocation:{...child.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',contributor(child.key)]},
          review:{...child.review,invocation:{...child.review.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',reviewScript([child.key+'.md'])]}}}));
      }}});
    let history;
    const result=await worker.runUntil(async()=>{const workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,
      args:[author,[],{invocation:verifier,base,project,deliver:true,team:{id:'foundation',outcome:'Foundation',acceptance:['Bootstrap and documentation'],directory:join(root,'team'),project}}]});
      const result=await workflow.result();history=await workflow.fetchHistory();return result;});
    assert.equal(result.delivery?.status,'delivered',JSON.stringify({
      delivery:result.delivery,verification:result.verification,failure:result.failure,exitCode:result.exitCode,
    }));
    assert.equal(prepared.length,2);
    const bootstrap=result.contributions.find(child=>child.directory.includes(prepared.find(item=>item.key==='bootstrap').invocation.directory.split(/[\\/]/).at(-2)));
    assert.equal(bootstrap?.verification?.pass,true,'the bootstrap contributor ignored .runtime/ and .tools/ in its repair round');
    assert.equal(bootstrap?.repairs,1);
    assert.equal(result.contributionNotes?.length,1);
    assert.match(result.contributionNotes[0],/Contribution docs is already in the owner candidate and did not pass on its own: Commit or discard these uncommitted changes to tracked files, then submit again: README\.md \(Stopped after 1 repair rounds\)$/);
    for(const file of ['CONTRACT.md','bootstrap.md','docs.md'])assert.ok(existsSync(join(repo,file)),file);
    assert.ok(!existsSync(join(repo,'.runtime')),'generated directories stay out of the delivered candidate');
    assert.equal(readFileSync(join(repo,'README.md'),'utf8'),'Baseline.\n');
    await Worker.runReplayHistory({...await factoryWorkflows()},history,id);
  }finally{await connection.close();await server.close();}
});
