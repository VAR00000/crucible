import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {ApplicationFailure} from '@temporalio/common';
import {Connection,WorkflowClient,WorkflowNotFoundError,WorkflowUpdateFailedError} from '@temporalio/client';
import {FactoryStore} from '../src/store.ts';
import {controlRoutedAssignment,routedAssignmentStatus} from '../src/work/temporal-assignment-status.ts';

test('CLI status gives the selected outcome revision accepted by amend, pause and resume',t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-control-cli-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state=join(root,'state'),hook=join(root,'hook.mjs'),message=join(root,'amend.txt');
  mkdirSync(state);
  execFileSync('git',['init','-q','-b','main'],{cwd:root,windowsHide:true});
  const project={id:'fixture',repo:root,target:'main',checks:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const admission={workflowId:'goal',runId:'goal-run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0,
    workflowType:'goalWorkflow' as const};
  let intake:string;
  try{
    store.registerProject(project);
    store.fenceDrainedRepository(root,'fixture');
    store.selectTemporalRoute(root,'fixture');
    const created=store.createIntake(project.id,'Control the assignment',{project});
    store.updateIntake(created.id,created.revision,{temporalAdmission:admission});
    intake=created.id;
  }finally{store.close();}
  const ledger=join(root,'control.json');
  const goalLedger=join(root,'goal-control.json');
  writeFileSync(ledger,JSON.stringify({controlRevision:1,pausedByUser:false,revision:0,pendingAmendments:1}));
  writeFileSync(goalLedger,JSON.stringify({controlRevision:8,pausedByUser:false,phase:'Running'}));
  writeFileSync(message,'Use the corrected acceptance.');
  // Stand in at the SDK boundary while using the CLI parser, routed status and update client.
  const sdk=import.meta.resolve('@temporalio/client');
  writeFileSync(hook,`
    import assert from 'node:assert/strict';
    import {readFileSync,writeFileSync} from 'node:fs';
    import {Connection,WorkflowClient,WorkflowUpdateFailedError} from ${JSON.stringify(sdk)};
    const admission=${JSON.stringify(admission)};
    const goal={...admission,type:admission.workflowType,memo:{assignmentFingerprint:admission.fingerprint},status:{name:'RUNNING'}};
    const route={state:'dispatched',workflowId:'goal/outcome/alpha',runId:'exact-child'};
    const child={...goal,...route,type:'invocationProof',parentExecution:goal};
    Connection.prototype.ensureConnected=async()=>{};
    WorkflowClient.prototype.getHandle=function(id,run,{followRuns}){
      const selected=id===goal.workflowId?goal:child;
      assert.deepEqual([id,run??selected.runId,followRuns],[selected.workflowId,selected.runId,false]);
      const ledger=selected===goal?${JSON.stringify(goalLedger)}:${JSON.stringify(ledger)};
      const current=()=>JSON.parse(readFileSync(ledger,'utf8'));
      return {
        describe:async()=>selected,
        query:async(name,key)=>{
          if(name==='outcomeControl'){ assert.equal(key,'alpha');return route; }
          if(name==='outcomeExecutions')return [{key:'alpha',workflowId:child.workflowId}];
          return name==='controlState'?current():{children:[]};
        },
        startUpdate:async(name,{updateId,args:[request]})=>{
          if(name==='controlOutcome'){assert.equal(request.key,'alpha');return {result:async()=>route};}
          const control=current();
          assert.ok(updateId);
          if(request.expectedRevision!==control.controlRevision)
            throw new WorkflowUpdateFailedError('Workflow Update failed',new Error('stale revision: current is '+control.controlRevision));
          assert.ok(['amendAssignment','setAssignmentPaused'].includes(name));
          if(name==='amendAssignment')control.pendingAmendments++;
          else control.pausedByUser=request.paused;
          control.controlRevision++;
          writeFileSync(ledger,JSON.stringify(control));
          return {result:async()=>control};
        },
      };
    };
  `);
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const run=(command:string,...args:string[])=>spawnSync(process.execPath,
    ['--import',pathToFileURL(hook).href,cli,command,'--intake',intake,'--state',state,...args],
    {cwd:root,env:{...process.env,LOCALAPPDATA:root,CRUCIBLE_INSTALL_STATE:state},encoding:'utf8',timeout:15_000});
  const status=(outcome=['alpha'])=>{
    const result=run('status',...outcome);
    assert.equal(result.status,0,result.stderr);
    assert.equal([...result.stdout.matchAll(/"\w*revision"\s*:/gi)].length,1,result.stdout);
    return JSON.parse(result.stdout);
  };
  for(const [index,command] of ['amend','pause','resume'].entries()){
    const previous=status();
    assert.equal(previous.controlRevision,index+1);
    const args=command==='amend'?[message,'alpha']:['alpha'];
    const stale=run(command,String(index),'stale-'+command,...args);
    assert.equal(stale.status,1,stale.stderr);
    assert.match(stale.stderr,new RegExp('stale revision: current is '+(index+1)));
    assert.deepEqual(status(),previous);
    const accepted=run(command,String(previous.controlRevision),'accepted-'+command,...args);
    assert.equal(accepted.status,0,accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).controlRevision,index+2);
  }
  const final=status();
  assert.equal(final.control.pausedByUser,false);
  assert.equal(final.control.pendingAmendments,2);
  for(const [index,command] of ['pause','resume'].entries()){
    const previous=status([]);
    assert.equal(previous.controlRevision,index+8);
    const stale=run(command,String(index+7),'stale-goal-'+command);
    assert.equal(stale.status,1,stale.stderr);
    assert.match(stale.stderr,new RegExp('stale revision: current is '+(index+8)));
    assert.deepEqual(status([]),previous);
    const accepted=run(command,String(previous.controlRevision),'accepted-goal-'+command);
    assert.equal(accepted.status,0,accepted.stderr);
    assert.equal(JSON.parse(accepted.stdout).controlRevision,index+9);
  }
});

test('a control that reaches a goal which has just ended says so in plain words',async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-late-control-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  execFileSync('git',['init','-q','-b','main'],{cwd:root,windowsHide:true});
  store.registerProject({id:'fixture',repo:root,target:'main',checks:[]});
  store.fenceDrainedRepository(root,'fixture');
  store.selectTemporalRoute(root,'fixture');
  const intake=store.createIntake('fixture','Control the goal');
  const admission={workflowId:'goal',runId:'goal-run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0,workflowType:'goalWorkflow' as const};
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:admission});
  let status='RUNNING',ends='COMPLETED',result:unknown=[{key:'a',status:'Delivered'}];
  const late=()=>new WorkflowNotFoundError('workflow execution already completed','goal','goal-run');
  let failure:Error=late();
  const client={options:{namespace:'default'},getHandle:()=>({
    describe:async()=>({...admission,type:'goalWorkflow',memo:{assignmentFingerprint:'fixture'},status:{name:status}}),
    result:async()=>result,startUpdate:async()=>{status=ends;throw failure;},
  })} as unknown as WorkflowClient;
  const send=(command:Parameters<typeof controlRoutedAssignment>[3])=>{status='RUNNING';return controlRoutedAssignment(client,store,intake.id,command);};
  const control={updateId:'late',expectedRevision:0};
  await assert.rejects(send({kind:'pause',...control}),{message:'This work has been delivered, so there is nothing left to pause. Nothing was changed. For more work, send a new request.'});
  await assert.rejects(send({kind:'resume',...control}),/has been delivered, so there is nothing left to resume/);
  result={outcomes:[{key:'a',status:'Blocked'}]};
  await assert.rejects(send({kind:'amend',instruction:'x',...control}),/has already ended, so there is nothing left to change/);
  ends='CANCELLED';
  await assert.rejects(send({kind:'pause',...control}),/was cancelled, so there is nothing left to pause/);
  failure=new WorkflowUpdateFailedError('Workflow Update failed',ApplicationFailure.nonRetryable('closed','AcceptedUpdateCompletedWorkflow'));
  await assert.rejects(send({kind:'pause',...control}),/was cancelled, so there is nothing left to pause/);
  // A goal that still runs keeps the reason of its failure.
  ends='RUNNING';failure=late();
  await assert.rejects(send({kind:'pause',...control}),/already completed/);
});

test('outcome control retries keep their parent identity through dispatch and bind child updates to the exact run',async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-outcome-route-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  execFileSync('git',['init','-q','-b','main'],{cwd:root,windowsHide:true});
  const project={id:'fixture',repo:root,target:'main',checks:[]};
  store.registerProject(project);
  store.fenceDrainedRepository(root,'fixture');
  store.selectTemporalRoute(root,'fixture');
  const intake=store.createIntake(project.id,'Control the outcome',{project});
  const admission={workflowId:'goal',runId:'goal-run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',revision:0,
    workflowType:'goalWorkflow' as const};
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:admission});
  const goalExecution={...admission,type:admission.workflowType,memo:{assignmentFingerprint:admission.fingerprint},status:{name:'RUNNING'}};
  const route={state:'dispatched',workflowId:'goal/outcome/alpha',runId:'child-run'};
  const childExecution={...goalExecution,...route,type:'invocationProof',parentExecution:goalExecution};
  let dispatch=false;
  const receipts=new Map<string,unknown>();
  const calls:{runId:string;name:string;id:string}[]=[];
  const pending={controlRevision:2,pausedByUser:true,phase:'Paused',pendingAmendments:1};
  const getHandle=(id:string,runId:string,{followRuns}:{followRuns:boolean})=>{
    const execution=id===admission.workflowId?goalExecution:childExecution;
    assert.deepEqual([id,runId,followRuns],[execution.workflowId,execution.runId,false]);
    return {
      describe:async()=>execution,
      query:async(name:string)=>{
        if(name==='outcomeControl')return dispatch?route:{state:'pending',control:pending};
        if(name==='controlState')return {...pending,controlRevision:id===admission.workflowId?8:2};
        return {children:[]};
      },
      startUpdate:async(name:string,{updateId,args:[request]}:{updateId:string;args:[{kind?:string;expectedRevision:number;paused?:boolean}]})=>{
        calls.push({runId,name,id:updateId});
        // The Temporal service retains one result per update ID per run.
        const key=JSON.stringify([runId,updateId]);
        if(!receipts.has(key)){
          if(runId===admission.runId){
            assert.equal(name,'controlOutcome');
            receipts.set(key,dispatch?route:pending);
          }else{
            assert.deepEqual([name,request.expectedRevision,request.paused],['setAssignmentPaused',2,false]);
            receipts.set(key,{...pending,controlRevision:3,pausedByUser:false,phase:'Running'});
          }
        }
        return {result:async()=>receipts.get(key)};
      },
    };
  };
  const connection=Connection.lazy();
  t.after(()=>connection.close());
  const client=new WorkflowClient({connection,namespace:admission.namespace});
  t.mock.method(client,'getHandle',getHandle as unknown as typeof client.getHandle);
  assert.equal((await routedAssignmentStatus(client,store,intake.id)).control?.controlRevision,8);
  assert.equal((await routedAssignmentStatus(client,store,intake.id,'alpha')).control?.controlRevision,2);
  const amend={kind:'amend' as const,outcome:'alpha',expectedRevision:1,updateId:'amend-once',instruction:'Correct the work.'};
  assert.deepEqual(await controlRoutedAssignment(client,store,intake.id,amend),pending);
  dispatch=true;
  assert.deepEqual(await controlRoutedAssignment(client,store,intake.id,amend),pending);
  assert.equal((await routedAssignmentStatus(client,store,intake.id,'alpha')).runId,route.runId);
  const resume={kind:'resume' as const,outcome:'alpha',expectedRevision:2,updateId:'resume-once'};
  const applied={...pending,controlRevision:3,pausedByUser:false,phase:'Running'};
  assert.deepEqual(await controlRoutedAssignment(client,store,intake.id,resume),applied);
  assert.deepEqual(await controlRoutedAssignment(client,store,intake.id,resume),applied);
  assert.deepEqual(calls,[
    {runId:'goal-run',name:'controlOutcome',id:'["alpha","amend-once"]'},
    {runId:'goal-run',name:'controlOutcome',id:'["alpha","amend-once"]'},
    {runId:'goal-run',name:'controlOutcome',id:'["alpha","resume-once"]'},
    {runId:'child-run',name:'setAssignmentPaused',id:'resume-once'},
    {runId:'goal-run',name:'controlOutcome',id:'["alpha","resume-once"]'},
    {runId:'child-run',name:'setAssignmentPaused',id:'resume-once'},
  ]);
});
