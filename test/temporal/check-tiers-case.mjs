import {herdrCoreTestSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {checkEnvironment} from '../../src/checks/check-environment.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {executeFixtureCommand,factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();

export function checkTierCase(mode){
test('check stages with '+mode,{skip:mode!=='final repair round'&&herdrCoreTestSkip('check stages with '+mode),timeout:90_000},async t=>{
    const root=mkdtempSync(join(tmpdir(),'hf-tiers-')),repo=join(root,'repo'),git=new GitDelivery();
    mkdirSync(repo);
    const command=(...args)=>git.command(repo,...args);
    await command('init','-b','main');
    await command('config','user.name','Proof');
    await command('config','user.email','proof@example.invalid');
    writeFileSync(join(repo,'target.txt'),'original');
    if(mode==='ignored generated input')writeFileSync(join(repo,'.gitignore'),'generated.cjs\ncheck-cache\n');
    await command('add','.');await command('commit','-m','baseline');
    const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
    const runs=join(root,'runs.jsonl'),recheckFlag=join(root,'recheck'),reviewed=join(root,'reviewed');
    const checks=['system','unit'].map((name,index)=>({name,kind:'test',executable:process.execPath,
      ...(mode==='untiered'?{}:{tier:index?'fast':'full',runOnIntegration:mode==='fresh fast integration'&&index===1}),
      args:['-e',common+`fs.appendFileSync(${JSON.stringify(runs)},JSON.stringify([${JSON.stringify(name)},git('rev-parse','HEAD'),fs.readFileSync('target.txt','utf8'),process.cwd()])+'\\n');`+
        (mode==='integration repair'&&!index?`if(fs.existsSync(${JSON.stringify(reviewed)})&&fs.readFileSync('change.txt','utf8')!=='fixed'){console.error('system: missing repair');process.exit(1);}`:'')+
        (mode==='ignored generated input'&&index?"require('./change.cjs');fs.writeFileSync('check-cache',git('rev-parse','HEAD'));":'')+
        (mode==='ignored generated input'&&!index?"require('node:assert/strict').equal(fs.readFileSync('check-cache','utf8'),git('rev-parse','HEAD'));":'')+
        (mode==='final repair round'&&!index?"console.error('system: missing repair '+fs.readFileSync('change.txt','utf8'));process.exit(1);":'')+
        (mode==='publication recheck failure'&&index?`if(fs.existsSync(${JSON.stringify(recheckFlag)})){console.error('unit: publication input failed');process.exit(1);}`:'')]}));
    if(mode==='ignored generated input')checks.reverse();
    const project={id:'tiers',repo,target:'main',checks,maxRepairRounds:mode==='publication recheck failure'?0:mode==='ignored generated input'?2:1};
    const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
    const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:15000});
    const author=role('developer',mode==='ignored generated input'?`const repair=fs.existsSync('change.cjs');
      if(repair){
        const findings=fs.readFileSync(0,'utf8');
        require('node:assert/strict').match(findings,/Cannot find module.*generated.cjs/);
        require('node:assert/strict').match(findings,/This check ran in a clean checkout of commit/);
        require('node:assert/strict').equal(fs.readFileSync('generated.cjs','utf8'),'module.exports = 1;');
        git('add','-f','generated.cjs');
      }else{
        fs.writeFileSync('generated.cjs','module.exports = 1;');
        fs.writeFileSync('change.cjs',"require('./generated.cjs');");
        git('add','change.cjs');
      }
      git('commit','-m',repair?'commit generated input':'candidate');`:`const repair=fs.existsSync('change.txt');
      if(repair)require('node:assert/strict').match(fs.readFileSync(0,'utf8'),/system: missing repair/);
      fs.writeFileSync('change.txt',repair?'fixed':'submitted');git('add','change.txt');git('commit','-m',repair?'repair':'candidate');`);
    const verifier=role('verifier',`fs.writeFileSync(${JSON.stringify(reviewed)},'reviewed');`+
      "console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['Read the committed change']}));");
    t.mock.method(HerdrAdapter.prototype,'checkEnvironment',async()=>checkEnvironment());
    const server=await startTemporal();
    const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
    const args=[author,[],{invocation:verifier,base,project,repair:true,deliver:true,concurrentDelivery:true}];
    let moved=false,requestedFresh=false;
    const advance=async()=>{
      writeFileSync(join(repo,'target.txt'),'updated');await command('add','target.txt');await command('commit','-m','advance target');
      moved=true;
    };
    const worker=await createFactoryWorker({connection, namespace: server.namespace,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
      readGoalPlan:async()=>[{key:'change',effect:'change',dependencies:[]}],
      readGoalConcurrency:async()=>1,acquireGoalSlot:async()=>true,releaseGoalSlot:async()=>{},prepareGoalOutcome:async()=>args,
      deliverCandidate:async(...request)=>{
        if(mode==='moved at publication'&&!moved)await advance();
        if(mode==='publication recheck failure'&&!requestedFresh){
          requestedFresh=true;
          unlinkSync(join(request[2].checks.find(check=>check.name==='unit').directory,'result.json'));
          writeFileSync(recheckFlag,'1');
        }
        return activities.deliverCandidate(...request);
      },
      executeInvocation:async spec=>{
        const observation=await executeFixtureCommand(spec);
        if(mode==='moved target'&&!moved&&spec.id===author.id+'-check-1'&&observation.exitCode===0){
          await advance();
        }
        return observation;
      }}});
    const client=new Client({connection:server.connection, namespace: server.namespace});
    const execute=(workflowId,args)=>client.workflow.execute('invocationProof',{workflowId,taskQueue:id,args});
    const result=await worker.runUntil(async()=>{
      if(mode==='final repair round'){
        const receipts=await client.workflow.execute('goalWorkflow',{workflowId:id,taskQueue:id,args:[{path:'fixture',sha256:'fixture'}]});
        assert.equal(receipts[0].status,'Blocked');
        assert.match(receipts[0].reason,/Required check system did not pass[\s\S]*system: missing repair submitted/);
        return client.workflow.getHandle(receipts[0].workflowId).result();
      }
      if(mode==='two outcomes'){
        const sibling=await git.create(project,randomUUID(),join(root,'sibling-workspace'));
        const siblingAuthor={...role('sibling',`fs.writeFileSync('sibling.txt','first');git('add','sibling.txt');git('commit','-m','first outcome');`),cwd:sibling.path};
        const siblingVerifier={...verifier,id:id+'-sibling-verifier',cwd:sibling.path,directory:join(root,'sibling-verifier')};
        const first=await execute(id+'-first',[siblingAuthor,[],{...args[2],invocation:siblingVerifier}]);
        assert.equal(first.delivery?.status,'delivered',JSON.stringify(first.verification));
        assert.equal(await git.target(project),first.delivery.commit);
        const second=await execute(id,args);
        assert.equal(second.delivery?.base,first.delivery.commit);
        return second;
      }
      return execute(id,args);
    });
    const executed=readFileSync(runs,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
    if(mode==='final repair round'||mode==='publication recheck failure'){
      assert.equal(await git.target(project),base);
      assert.equal(result.repairs,0);assert.equal(result.verification.status,'unavailable');
      assert.equal(result.delivery,undefined);
      assert.match(result.verification.findings.join('\n'),mode==='final repair round'?/system: missing repair submitted/:/unit: publication input failed/);
      assert.deepEqual(executed.map(([name])=>name),mode==='final repair round'?['system']:['system','unit','system','unit']);
      return;
    }
    assert.equal(result.delivery?.status,'delivered',JSON.stringify(result.verification));
    const tip=await git.target(project);
    assert.equal(tip,result.delivery.commit);
    const candidateRuns=result.checks.filter(check=>!check.carriedFrom);
    const integrationRuns=result.integrationChecks.filter(check=>!check.reusedFrom&&!check.carriedFrom);
    if(mode==='ignored generated input'){
      assert.equal(result.repairs,1);
      assert.deepEqual(executed.map(([name])=>name),['unit','unit','system','system']);
      assert.ok(executed.slice(0,1).every(([,commit])=>commit!==tip));
      assert.ok(executed.slice(1).every(([,commit])=>commit===tip));
      assert.equal(readFileSync(join(repo,'generated.cjs'),'utf8'),'module.exports = 1;');
      assert.equal(candidateRuns[0].checkWorkspace,'clean');
      assert.notEqual(candidateRuns[0].cwd,workspace.path);
      assert.equal(integrationRuns[0].cwd,candidateRuns[0].cwd);
      assert.notEqual(executed[0][3],executed[1][3],'a repair uses a fresh checkout generation');
      assert.equal(executed[1][3],executed[3][3],'the candidate and integration checks share the same attempt');
      assert.equal(candidateRuns[0].execution.cwd,executed[1][3]);
      assert.equal(existsSync(executed[0][3]),false);
      assert.equal(existsSync(executed[1][3]),false);
      assert.equal(readFileSync(join(workspace.path,'generated.cjs'),'utf8'),'module.exports = 1;');
      assert.equal(existsSync(join(workspace.path,'check-cache')),false);
    }else if(mode==='untiered'){
      assert.deepEqual(executed.map(([name])=>name),['system','unit']);
      assert.equal(candidateRuns.length,2);assert.equal(integrationRuns.length,0);
    }else if(mode==='two outcomes'){
      assert.deepEqual(executed.map(([name])=>name),['system','unit','system','system','unit','system']);
      assert.deepEqual(executed.map(([,commit])=>commit),[result.delivery.base,result.delivery.base,result.delivery.base,tip,tip,tip]);
      assert.equal(readFileSync(join(repo,'sibling.txt'),'utf8'),'first');
      assert.equal(readFileSync(join(repo,'change.txt'),'utf8'),'submitted');
    }else if(mode==='fresh fast integration'){
      assert.deepEqual(executed.map(([name])=>name),['system','unit','system','unit']);
      assert.deepEqual(integrationRuns.map(check=>check.tier),['full','fast']);
      assert.ok(executed.every(([,commit])=>commit===tip));
    }else if(mode==='moved target'||mode==='moved at publication'){
      assert.ok(moved);
      assert.deepEqual(executed.map(([name,,input])=>[name,input]),[['system','original'],['unit','original'],
        ...(mode==='moved at publication'?[['system','original']]:[]),['system','updated'],['unit','updated'],['system','updated']]);
      assert.ok(executed.slice(-3).every(([,commit])=>commit===tip));
      // The candidate gates rerun on the moved tip; integration reruns only the full check and reuses the fast receipt of the same commit.
      assert.deepEqual(candidateRuns.map(check=>[check.tier,check.candidate]),[['full',tip],['fast',tip]]);
      assert.deepEqual(integrationRuns.map(check=>check.invocation),[candidateRuns[0].invocation+'-integration']);
      assert.deepEqual(result.integrationChecks.filter(check=>check.reusedFrom).map(check=>[check.reusedFrom,check.candidate]),[[candidateRuns[1].invocation,tip]]);
    }else{
      assert.deepEqual(executed.map(([name])=>name),mode==='integration repair'?['system','unit','system','system','system','unit','system']:['system','unit','system']);
      assert.equal(candidateRuns.length,2);assert.match(candidateRuns[1].invocation,/-check-1$/);
      assert.equal(integrationRuns.length,1);assert.match(integrationRuns[0].invocation,/-check-0-integration$/);
      assert.equal(result.repairs,mode==='integration repair'?1:0);
      assert.equal(executed.at(-1)[1],tip);
    }
  });
}
