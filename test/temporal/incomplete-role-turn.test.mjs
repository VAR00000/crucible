import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {readInvocationResult} from '../../src/herdr.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {temporalFixtureCli} from '../../src/temporal-fixture-path.ts';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();
const incomplete='Error: Incomplete response returned, reason: max_output_tokens';
const exhausted='The model returned an incomplete response twice.';
const changed='The model returned an incomplete response after changing files.';

for(const [name,failures,role='verifier',edit] of [['one incomplete response',[incomplete]],['two incomplete responses',[incomplete,incomplete]],
  ['a missing result',[null]],['a missing final answer',['Error: Codex role completed without a final answer']],
  ['an unrelated CLI failure',['Error: Invalid configuration for max_output_tokens']],
  ['an incomplete intake turn',[incomplete],'intake'],
  ['a Developer turn limit with a clean worktree',['Error: Claude worker turn failed (error_max_turns): '],'developer'],
  ['an incomplete Developer who edited a project file',[incomplete],'developer','tracked'],
  ['an incomplete Developer who created an untracked file',[incomplete],'developer','untracked'],
  ['an incomplete Developer who committed a change',[incomplete],'developer','commit']]){
  test((role==='intake'?'planning with ':'goal with ')+name,{timeout:60_000},async t=>{
    if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
    const root=mkdtempSync(join(tmpdir(),'hf-model-retry-')),taskQueue=randomUUID();
    const server=await startTemporal();
    const connection=await NativeConnection.connect({address:server.address});
    t.after(()=>connection.close());
    const client=new Client({connection:server.connection,namespace:server.namespace});
    let base='a'.repeat(40),cwd=root;
    const git=(...args)=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd,encoding:'utf8'}).trim();
    if(role==='developer'){
      cwd=join(root,'project');
      mkdirSync(cwd);
      git('init','-b','main');
      writeFileSync(join(cwd,'project.txt'),'original\n');
      git('add','project.txt');
      git('commit','-m','Initial project');
      base=git('rev-parse','HEAD');
    }
    const project={id:'fixture',repo:cwd,target:'main',checks:[],maxRepairRounds:1};
    const spec=id=>({id,cwd,directory:join(root,id),executable:process.execPath,args:[]});
    const verifier={...spec('verifier'),stdin:'Review the retained revision.',backend:{cli:'codex'},agent:{role:'verifier',name:'Verifier'}};
    const author={...spec('author'),stdin:'Complete the assignment.',backend:{cli:'claude'},agent:{role:'developer',name:'Developer'}};
    const attempts=[];
    let otherRuns=0,verdicts=0;
    const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities:{
      readGoalPlan:()=>[{key:'review',effect:'change',dependencies:[]}],
      readGoalConcurrency:()=>1,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:()=>[author,[],{invocation:verifier,base,project,repair:true,deliver:true}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      executeInvocation(invocation){
        if((invocation.agent?.role??'intake')!==role){
          otherRuns++;
          return {state:'completed',exitCode:0,directory:invocation.directory};
        }
        const index=attempts.push(invocation)-1;
        if(edit){
          appendFileSync(join(cwd,edit==='untracked'?'extra.txt':'project.txt'),'partial edit\n');
          if(edit==='commit')git('commit','-am','Partial change');
        }
        mkdirSync(invocation.directory,{recursive:true});
        if(failures[index]!==null)writeFileSync(join(invocation.directory,'result.json'),JSON.stringify({
          id:invocation.id,exitCode:failures[index]?-1:0,failure:failures[index],
        }));
        return {...readInvocationResult(invocation),directory:invocation.directory};
      },
      readDeliveryBase:()=>base,reviewCandidate:()=>({candidate:base}),preparePolicy:()=>({checks:[],policyHash:'fixture'}),
      readVerification(invocation){
        verdicts++;
        return {candidate:base,base,pass:true,status:'passed',findings:[],evidence:['Reviewed the candidate'],directory:invocation.directory};
      },
    }});
    await worker.runUntil(async()=>{
      if(role==='intake'){
        const intake={...spec('intake'),nativeCopilot:true};
        const reply=await client.workflow.execute('intakeTurnWorkflow',{workflowId:taskQueue,taskQueue,args:[intake]});
        assert.deepEqual(reply,{finding:'The intake role did not complete successfully',directory:intake.directory});
        assert.equal(attempts.length,1);
        return;
      }
      const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:root,sha256:'fixture'}]});
      const child=client.workflow.getHandle(taskQueue+'/outcome/review');
      const goal=await server.connection.withDeadline(Date.now()+20_000,()=>handle.result());
      const [receipt]=goal.outcomes??goal;
      const result=await child.result();
      const reports=await child.query('workflowReports');
      if(edit){
        assert.equal(attempts.length,1,JSON.stringify(receipt));
        assert.equal(receipt.status,'Blocked');
        assert.equal(receipt.reason,changed);
        assert.equal(result.failure,changed);
        assert.equal(otherRuns,0);
        assert.equal(verdicts,0);
        assert.equal(readFileSync(join(cwd,edit==='untracked'?'extra.txt':'project.txt'),'utf8'),
          edit==='untracked'?'partial edit\n':'original\npartial edit\n');
        return;
      }
      if(failures[0]!==incomplete&&role==='verifier'){
        assert.equal(attempts.length,1,JSON.stringify(receipt));
        assert.equal(receipt.status,'Blocked');
        assert.equal(result.verification.directory,attempts[0].directory);
        assert.deepEqual(result.verification.findings,['Independent verifier did not complete successfully']);
        assert.equal(verdicts,0);
        return;
      }
      assert.equal(attempts.length,2,JSON.stringify(receipt));
      assert.notEqual(attempts[0].id,attempts[1].id);
      assert.notEqual(attempts[0].directory,attempts[1].directory);
      assert.equal(attempts[0].cwd,attempts[1].cwd);
      assert.equal(attempts[0].stdin,attempts[1].stdin);
      assert.equal(otherRuns,1);
      assert.equal(result.repairs,0);
      assert.equal(result.repairKinds?.verifier??0,0);
      assert.equal(reports.events.filter(event=>event.stage==='Rejected').length,0);
      const holds=reports.events.filter(event=>event.stage==='NeedsOwner');
      if(failures.length===2){
        assert.equal(receipt.status,'Blocked');
        assert.equal(receipt.reason,exhausted);
        assert.equal(result.verification.status,'unavailable');
        assert.deepEqual(result.verification.findings,[exhausted]);
        assert.equal(reports.events.filter(event=>event.stage==='Unavailable'&&event.directory===attempts[1].directory).length,1);
        assert.deepEqual(holds,[]);
        assert.equal(verdicts,0);
      }else{
        assert.equal(receipt.status,'Delivered');
        assert.deepEqual(holds,[]);
        assert.equal(verdicts,1);
      }
    });
  });
}
