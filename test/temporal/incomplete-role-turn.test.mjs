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
import {readInvocationResult} from '../../src/agents/herdr.ts';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {factoryWorkflows,sharedTemporalService} from './service.mjs';

const startTemporal=sharedTemporalService();
const incomplete='Error: Incomplete response returned, reason: max_output_tokens';
const exhausted='The model returned an incomplete response twice.';
const died='RoleProcessKilled: Claude Code ended before it gave a result (exit code 143)';
const vanished='The Verifier ended without a result twice: its process was interrupted, for example by a host restart or a stop.';
const changed='The model returned an incomplete response after changing files.';

for(const [name,failures,role='verifier',edit] of [['one incomplete response',[incomplete]],['two incomplete responses',[incomplete,incomplete]],
  ['a missing result',[null]],['two missing results',[null,null]],
  ['a Verifier that ended with an exit code',[died]],['two Verifiers that ended with an exit code',[died,died]],['a missing final answer',['Error: Codex role completed without a final answer']],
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
          id:invocation.id,exitCode:failures[index]?-1:0,failure:failures[index],...(failures[index]===died?{failureCode:'ROLE_PROCESS_KILLED'}:{}),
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
        assert.deepEqual(reply,{finding:'The intake role did not complete successfully: '+failures[0].replace('Error: ',''),directory:intake.directory});
        assert.equal(attempts.length,1);
        return;
      }
      const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:root,sha256:'fixture'}]});
      const child=client.workflow.getHandle(taskQueue+'/outcome/review');
      let ask;
      if(role==='verifier'&&failures.length===2&&[null,died].includes(failures[0])){
        // A Verifier gone twice holds with its own answer, and the answer runs the review again without the Developer.
        let report;
        for(const deadline=Date.now()+15_000;!report?.needs&&Date.now()<deadline;await new Promise(resolve=>setTimeout(resolve,100)))
          report=await child.query('workflowReports').catch(()=>undefined);
        ask=report?.needs?.ask;
        assert.ok(ask,'the twice-vanished Verifier holds with an ask: '+JSON.stringify(report?.needs));
        assert.equal(ask.suggestions[0].label,'Run the review again');
        await child.executeUpdate('answerHold',{args:[{hold:report.needs.id,answer:ask.suggestions[0].id,expectedRevision:report.controlRevision}]});
      }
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
      if(![incomplete,null,died].includes(failures[0])&&role==='verifier'){
        assert.equal(attempts.length,1,JSON.stringify(receipt));
        assert.equal(receipt.status,'Blocked');
        assert.equal(result.verification.directory,attempts[0].directory);
        assert.deepEqual(result.verification.findings,['Independent verifier did not complete successfully']);
        assert.equal(verdicts,0);
        return;
      }
      if(ask){
        assert.equal(receipt.status,'Delivered',JSON.stringify(receipt));
        assert.equal(attempts.length,3,'two vanished reviews, then the review the owner asked for');
        assert.equal(otherRuns,1,'the Developer does not run again');
        assert.equal(verdicts,1);
        assert.equal(reports.events.filter(event=>event.stage==='NeedsOwner').length,1);
        return;
      }
      assert.equal(attempts.length,2,JSON.stringify(receipt));
      assert.notEqual(attempts[0].id,attempts[1].id);
      assert.notEqual(attempts[0].directory,attempts[1].directory);
      assert.deepEqual(attempts.map(run=>run.purpose),[undefined,{run:attempts[1].id,recovery:true}],'the workflow says why it ran the role again');
      assert.equal(attempts[0].cwd,attempts[1].cwd);
      assert.equal(attempts[0].stdin,attempts[1].stdin);
      assert.equal(otherRuns,1);
      assert.equal(result.repairs,0);
      assert.equal(result.repairKinds?.verifier??0,0);
      assert.equal(reports.events.filter(event=>event.stage==='Rejected').length,0);
      const holds=reports.events.filter(event=>event.stage==='NeedsOwner');
      if(failures.length===2){
        assert.equal(receipt.status,'Blocked');
        const expected=failures[0]===null?vanished:exhausted;
        assert.equal(receipt.reason,expected);
        assert.equal(result.verification.status,'unavailable');
        assert.deepEqual(result.verification.findings,[expected]);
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

// The day-in-the-life walk (#61): a two-ticket goal is paused and resumed, then a power-off kills Verifiers (two in all, shared by the
// goal's tickets) and the Developers finish. Whichever tickets lose their Verifier, the goal ends Delivered: a ticket whose Verifier was
// gone twice holds with "Run the review again" and the owner's answer A1 runs the review.
for(const [name,vanishLimit,concurrency,holdPause,dependent] of [['two vanished Verifiers on tickets that run side by side',2,2,false],['one vanished Verifier',1,2,false],
  ['two vanished Verifiers on one ticket, paused and resumed while the hold waits',2,1,true],
  ['two vanished Verifiers on the ticket that waits for the first',2,2,false,true]])
  test('a paused and resumed two-ticket goal with '+name+' delivers',{timeout:90_000},async t=>{
    if(!existsSync(temporalFixtureCli(process.cwd())))return t.skip('Temporal fixture CLI is unavailable');
    const root=mkdtempSync(join(tmpdir(),'hf-vanished-pair-')),taskQueue=randomUUID(),base='a'.repeat(40);
    const server=await startTemporal(),connection=await NativeConnection.connect({address:server.address});
    t.after(()=>connection.close());
    const client=new Client({connection:server.connection,namespace:server.namespace});
    const project={id:'fixture',repo:root,target:'main',checks:[],maxRepairRounds:1};
    const spec=id=>({id,cwd:root,directory:join(root,id),executable:process.execPath,args:[]});
    const finish=Promise.withResolvers();
    let vanishes=0;
    const worker=await createFactoryWorker({connection,namespace:server.namespace,taskQueue,...await factoryWorkflows(),activities:{
      readGoalPlan:()=>['first','second'].map(key=>({key,effect:'change',dependencies:key==='second'&&dependent?['first']:[]})),
      readGoalConcurrency:()=>concurrency,acquireGoalSlot:()=>true,releaseGoalSlot:()=>{},goalSlotYielded:()=>{},
      prepareGoalOutcome:(_manifest,{key})=>[{...spec(key),stdin:'Complete the assignment.',agent:{role:'developer',name:'Developer'}},[],
        {invocation:{...spec(key+'-verifier'),agent:{role:'verifier',name:'Verifier'}},base,project,repair:true,deliver:true}],
      acquireDispatchSlot:()=>({admitted:true}),releaseDispatchSlot:()=>{},
      async executeInvocation(invocation){
        mkdirSync(invocation.directory,{recursive:true});
        if(invocation.agent?.role==='developer'){await finish.promise;}
        if(invocation.agent?.role==='verifier'){
          if(vanishes<vanishLimit&&(!dependent||invocation.id.includes('second')||invocation.directory.includes('second'))){vanishes++;return {state:'interrupted',directory:invocation.directory};}
        }
        writeFileSync(join(invocation.directory,'result.json'),JSON.stringify({id:invocation.id,exitCode:0}));
        return {...readInvocationResult(invocation),directory:invocation.directory};
      },
      readDeliveryBase:()=>base,reviewCandidate:()=>({candidate:base}),preparePolicy:()=>({checks:[],policyHash:'fixture'}),
      readVerification:invocation=>({candidate:base,base,pass:true,status:'passed',findings:[],evidence:['Reviewed the candidate'],directory:invocation.directory}),
      prepareAggregateGoalReview:(_manifest,_outcomes,_identity,_unpublished,_retained,id)=>({invocation:{...spec(id),cwd:'aggregate'},candidate:base,target:base,fingerprint:id}),
      readAggregateGoalReview:(_manifest,prepared,directory)=>({status:'passed',pass:true,repairable:false,candidate:base,fingerprint:prepared.fingerprint,directory,findings:[],evidence:['Checked the goal']}),
    }});
    await worker.runUntil(async()=>{
      const handle=await client.workflow.start('goalWorkflow',{workflowId:taskQueue,taskQueue,args:[{path:root,sha256:'fixture'}]});
      const tickets=['first','second'].map(key=>client.workflow.getHandle(taskQueue+'/outcome/'+key));
      const until=async(label,read)=>{
        for(const deadline=Date.now()+30_000;Date.now()<deadline;await new Promise(resolve=>setTimeout(resolve,100))){
          const value=await read().catch(()=>undefined);
          if(value)return value;
        }
        assert.fail('timed out: '+label);
      };
      await until('a Developer running',async()=>(await Promise.all(tickets.map(ticket=>ticket.query('workflowReports').catch(()=>({events:[]}))))).some(report=>report.events.length)||undefined);
      const paused=await handle.executeUpdate('setAssignmentPaused',{args:[{paused:true,expectedRevision:0}]});
      assert.equal(paused.pausedByUser,true);
      const resumed=await handle.executeUpdate('setAssignmentPaused',{args:[{paused:false,expectedRevision:paused.controlRevision}]});
      assert.equal(resumed.pausedByUser,false);
      finish.resolve();
      // Each ticket that holds gets the owner's answer A1, as the dashboard and the superagent give it.
      let answers=0;
      const seen=new Set();
      const done=handle.result().then(()=>true,error=>{throw error;});
      for(let settled=false;!settled;){
        settled=await Promise.race([done,new Promise(resolve=>setTimeout(()=>resolve(false),300))]);
        if(settled)break;
        for(const ticket of tickets){
          const report=await ticket.query('workflowReports').catch(()=>undefined);
          const ask=report?.needs?.ask;
          if(!ask||seen.has(report.needs.id))continue;
          seen.add(report.needs.id);
          assert.equal(ask.suggestions[0].label,'Run the review again');
          if(holdPause&&!answers){
            const control=await handle.query('controlState').catch(()=>undefined);
            const down=await handle.executeUpdate('setAssignmentPaused',{args:[{paused:true,expectedRevision:control.controlRevision}]});
            await handle.executeUpdate('setAssignmentPaused',{args:[{paused:false,expectedRevision:down.controlRevision}]});
          }
          await ticket.executeUpdate('answerHold',{args:[{hold:report.needs.id,answer:'A1',expectedRevision:report.controlRevision,
            // A superagent's answer names what it chose: the label here, because the answer amends nothing (#1190).
            ...(dependent?{superagentDecision:ask.suggestions[0].label}:{})}]}).then(()=>answers++,()=>{});
        }
      }
      const goal=await handle.result();
      const receipts=goal.outcomes??goal;
      assert.deepEqual(receipts.map(receipt=>receipt.status),['Delivered','Delivered'],JSON.stringify(receipts));
      if(concurrency===1||dependent)assert.equal(answers,1,'the ticket that lost its Verifier twice held once and was answered: '+[...seen]);
    });
  });
