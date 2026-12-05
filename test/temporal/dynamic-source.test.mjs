import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection,Worker} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/git.ts';
import {captureInstructions} from '../../src/engineering-skills.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {acquireFixtureDispatchSlot,executeFixtureCommand,sharedTemporalService,factoryWorkflows} from './service.mjs';

const startTemporal=sharedTemporalService();

for(const conflict of [false,true])test('dynamic source contributors share the unpublished draft and only the verified owner delivers'+(conflict?' after resolving a conflict':''),{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-source-team-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  await git.command(repo,'config','core.autocrlf','false');
  writeFileSync(join(repo,'README.md'),'Documentation baseline.\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'p',repo,target:'main',checks:[{name:'whitespace',kind:'test',executable:'git',args:['diff','--check']}]};
  const base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner')),instructions=captureInstructions(root),id=randomUUID();
  const setup="const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8'}).trim();";
  const author={id:randomUUID(),directory:join(root,'author'),cwd:workspace.path,instructions,executable:process.execPath,stdin:'Create independently verified documentation contributions.',args:['-e',setup+`
    const input=fs.readFileSync(0,'utf8');assert.equal(git('rev-parse','main'),${JSON.stringify(base)});
    if(!input.includes('Returned contributions:\\n')){fs.writeFileSync('CONTRACT.md','Shared unpublished contract.\\n');git('add','.');git('commit','-m','shared draft');
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),assignments:['overview','usage'].map(key=>({key,effect:'change',outcome:'Write '+key+' documentation',acceptance:['Add '+key+'.md using the shared contract',...(${conflict}?['Describe '+key+' in README.md']:[])]}))}));
    }else{const children=JSON.parse(input.split('Returned contributions:\\n').at(-1));assert.equal(children.length,2);
      for(const child of children){assert.equal(child.assignment.phase,'Contributed');assert.equal(child.delivery,undefined);
        try{git('cherry-pick',child.verification.candidate);}catch(error){
          assert.equal(${conflict},true);assert.match(git('status','--porcelain'),/UU README.md/);
          assert.equal(git('rev-parse','main'),${JSON.stringify(base)},'Conflicted source must remain unpublished');
          const contributions=children.map(item=>({candidate:item.verification.candidate,content:git('show',item.verification.candidate+':README.md')}));
          fs.writeFileSync(${JSON.stringify(join(root,'conflict-evidence.json'))},JSON.stringify({contributions,status:git('status','--porcelain')}));
          fs.writeFileSync('README.md',contributions.map(item=>item.content).join('\\n')+'\\n');git('add','README.md');git('cherry-pick','--continue');
        }}
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));}`]};
  const reviewScript=files=>setup+`
    const input=JSON.parse(fs.readFileSync(0,'utf8').split('Verification candidate:\\n').at(-1));assert.equal(git('rev-parse','HEAD'),input.candidate);
    assert.match(fs.readFileSync('CONTRACT.md','utf8'),/Shared unpublished contract/);
    for(const path of ${JSON.stringify(files)})assert.match(fs.readFileSync(path,'utf8'),/Uses the shared contract/);
    ${conflict?`for(const path of ${JSON.stringify(files)})assert.ok(fs.readFileSync('README.md','utf8').includes(path.replace('.md','')+': Uses the shared contract.'),'Integrated README must retain every assigned contribution');`:''}
    console.log(JSON.stringify({candidate:input.candidate,pass:true,findings:[],evidence:['Inspected shared contract and documentation files at '+input.candidate]}));`;
  const verifier={id:randomUUID(),directory:join(root,'verifier'),cwd:workspace.path,instructions,executable:process.execPath,args:['-e',reviewScript(['overview.md','usage.md'])]};
  const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address}),client=new Client({connection:server.connection, namespace: server.namespace}),prepared=[];
  try{
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
      acquireDispatchSlot:acquireFixtureDispatchSlot,
      executeInvocation:spec=>spec.executable===process.execPath&&spec.args[0]==='-e'
        ?executeFixtureCommand(spec):activities.executeInvocation(spec),
      prepareAssignments:async(...args)=>{
        const children=await activities.prepareAssignments(...args);prepared.push(...children);
        return children.map(child=>({...child,invocation:{...child.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',setup+`
          assert.equal(git('rev-parse','main'),${JSON.stringify(base)});assert.match(fs.readFileSync('CONTRACT.md','utf8'),/Shared unpublished contract/);
          fs.writeFileSync(${JSON.stringify(child.key+'.md')},'Uses the shared contract.\\n');
          ${conflict?`fs.writeFileSync('README.md',${JSON.stringify(child.key+': Uses the shared contract.\n')});`:''}
          git('add','.');git('commit','-m',${JSON.stringify(child.key)});
          console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));`]},review:{...child.review,
            invocation:{...child.review.invocation,nativeCopilot:false,executable:process.execPath,args:['-e',reviewScript([child.key+'.md'])]}}}));
      }}});
    let history;
    const result=await worker.runUntil(async()=>{const workflow=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,
      args:[author,[],{invocation:verifier,base,project,deliver:true,team:{id:'documentation',outcome:'Document the shared contract',acceptance:['Overview and usage both use the contract',...(conflict?['README retains both overview and usage contributions']:[])],directory:join(root,'team'),project}}]});
      const result=await workflow.result();history=await workflow.fetchHistory();return result;});
    assert.equal(result.delivery?.status,'delivered','Only the assembled, independently checked source may reach the target. '+JSON.stringify({
      delivery:result.delivery,verification:result.verification,failure:result.failure,exitCode:result.exitCode,
    }));
    assert.equal(prepared.length,2);assert.notEqual(prepared[0].review.base,base,'Contributors must start from the owner draft, not the published target');
    assert.equal(prepared[0].review.base,prepared[1].review.base);assert.equal(new Set(prepared.map(c=>c.invocation.cwd)).size,2);
    assert.equal(await git.target(project),result.delivery.commit);assert.equal(await git.command(repo,'status','--porcelain'),'');
    assert.match(readFileSync(join(repo,'overview.md'),'utf8'),/Uses the shared contract/);assert.match(readFileSync(join(repo,'usage.md'),'utf8'),/Uses the shared contract/);
    if(conflict){
      const evidence=JSON.parse(readFileSync(join(root,'conflict-evidence.json'),'utf8'));assert.match(evidence.status,/UU README.md/);
      assert.equal(evidence.contributions.length,2);
      for(const [index,contribution]of evidence.contributions.entries()){
        assert.equal(await git.candidate(prepared[index].invocation.cwd),contribution.candidate,'Conflict repair preserves each contributor commit');
        assert.ok(readFileSync(join(repo,'README.md'),'utf8').includes(contribution.content));
      }
      assert.equal(result.verification.candidate,result.delivery.commit);
    }
    await Worker.runReplayHistory({...await factoryWorkflows()},history,id);
  }finally{await connection.close();}
});
