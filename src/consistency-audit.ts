import {WorkflowNotFoundError,type WorkflowClient} from '@temporalio/client';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {GoalOutcomeReceipt} from './assignment-result.ts';
import {endedCiExportLock} from './ci-export-lock.ts';
import {GitDelivery} from './git.ts';
import {intakeProject} from './intake-workflow.ts';
import {samePath,stateLocation} from './path-identity.ts';
import {FactoryStore,type Intake,type TemporalAdmission} from './store.ts';
import {closeHandledWatchWarning,handledWatchWarnings} from './superagent-queue.ts';
import {reconcileDeliveryStart,recordedGoalChild,recordedTemporalAssignment,withTemporalIntake} from './temporal-assignment-status.ts';
import {deliveryStartProblem,deliveryState} from './delivery-start.ts';
import {reconcileIntakeTurn} from './temporal/intake-turn-client.ts';
import type {TemporalReportSnapshot} from './temporal-workflow-reports.ts';
import {retainedDeliveryCandidate,retainedTicketReports} from './ticket-verdict.ts';
import {settleObservedDelivery} from './tickets.ts';
import {checkWatchQueueLocation} from './watch-security.ts';

type Field='temporalTurn'|'temporalAdmission';
type Kind='intake-closed'|'goal-closed'|'warning-handled'|'delivery-missing'|'lock-ended'|'delivery-start';
interface Finding {kind:Kind;line:string;repair?:()=>boolean|Promise<boolean>}
interface Binding {address:string;namespace:string;taskQueue:string}
type Options={address?:string;env?:NodeJS.ProcessEnv;offline?:boolean;namespace?:string};
const git=new GitDelivery();

function currentRun(store:FactoryStore,id:string,field:Field,retained:TemporalAdmission){
  const route=store.temporalRouteForIntake(id),current=store.intake(id)[field];
  return !!route&&samePath(route.state,store.filename)&&current?.runId===retained.runId&&
    current?.workflowId===retained.workflowId&&(retained.routeAttempt===undefined||route.attempt===retained.routeAttempt);
}

const isClosed=(status:string)=>['COMPLETED','FAILED','CANCELLED','TERMINATED','TIMED_OUT'].includes(status);
const fullCommit=(commit:unknown)=>typeof commit==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit)
  ?commit.toLowerCase():undefined;
function deliveryCommit(store:FactoryStore,intake:Intake,receipt:GoalOutcomeReceipt){
  return fullCommit(receipt.deliveredCommit)??fullCommit(receipt.satisfaction?.commit)??
    retainedDeliveryCandidate(store.filename,intake,receipt.key,receipt.evidenceDirectory);
}

function retainedPublication(receipt:GoalOutcomeReceipt,report:TemporalReportSnapshot|undefined,run:string|undefined){
  if(!receipt.workflowId||!run||report?.runId!==run||!Array.isArray(report.progress))return;
  const outcome=report.progress.find(progress=>progress?.key===receipt.key&&progress.workflowId===receipt.workflowId&&
    progress.executionStatus==='COMPLETED');
  if(Array.isArray(outcome?.events))return fullCommit(outcome.events.findLast(event=>event?.stage==='Delivered')?.candidate);
}

type RecordedGoal=Awaited<ReturnType<typeof recordedTemporalAssignment>>;
async function publishedCommit(client:WorkflowClient,parent:RecordedGoal['execution'],receipt:GoalOutcomeReceipt){
  if(!receipt.workflowId)return;
  try{
    const {execution,handle}=await recordedGoalChild(client,parent,receipt.workflowId);
    if(execution.status.name!=='COMPLETED')return;
    const result=await handle.result() as {delivery?:{status?:string;commit?:string}}|undefined;
    if(result?.delivery?.status==='delivered')return fullCommit(result.delivery.commit);
  }catch(error){if(!(error instanceof WorkflowNotFoundError))throw error;}
}

async function goalReceipts({execution,handle}:RecordedGoal){
  if(execution.type!=='goalWorkflow'||execution.status.name!=='COMPLETED')return [];
  const result=await handle.result() as GoalOutcomeReceipt[]|{outcomes:GoalOutcomeReceipt[]};
  const receipts=Array.isArray(result)?result:result?.outcomes;
  if(!Array.isArray(receipts)||receipts.some(receipt=>!receipt||typeof receipt.key!=='string'||typeof receipt.status!=='string'))
    throw Error('Could not read the recorded goal receipts');
  return receipts;
}

async function applyGoalDeliveries(client:WorkflowClient,store:FactoryStore,intake:Intake,signal?:AbortSignal,env?:NodeJS.ProcessEnv){
  const retained=intake.temporalAdmission!;
  const recorded=await recordedTemporalAssignment(client,store,intake.id);
  const receipts=await goalReceipts(recorded);
  const project=intakeProject(store,intake);
  const canSettle=()=>!signal?.aborted&&currentRun(store,intake.id,'temporalAdmission',retained);
  const report=retainedTicketReports(stateLocation(store.filename))[retained.runId!]?.value;
  for(const receipt of receipts){
    if(!canSettle())return;
    if(receipt.status!=='Delivered')continue;
    const binding=store.tickets(intake.id).find(ticket=>ticket.outcome===receipt.key);
    if(!binding||binding.pending||binding.settlement&&!binding.settlement.pending)continue;
    const commit=deliveryCommit(store,intake,receipt)??fullCommit(binding.settlement?.commit)??
      retainedPublication(receipt,report,retained.runId)??
      await publishedCommit(client,recorded.execution,receipt);
    if(commit&&await git.containsDelivery(project,commit)&&canSettle()){
      await settleObservedDelivery(store,intake.id,{...receipt,deliveredCommit:commit},{capturedProject:project,canSettle,env});
    }
  }
}

function ciRepositories(store:FactoryStore){
  const repositories=new Map<string,string>();
  const remember=(repository:string)=>repositories.set(repository.toLowerCase(),repository);
  for(const scope of store.ciExportScopes())remember(scope.repository);
  for(const project of store.projects())for(const check of project.ciChecks??[]){
    if(check.export)remember(check.export.repository);
  }
  return repositories.values();
}

/** Reconcile delivery receipts and CI locks belonging to this worker before advertising readiness. */
export async function recoverRecordedResults(store:FactoryStore,client:WorkflowClient,binding:Binding,signal:AbortSignal,
  reportError:(error:unknown)=>void){
  for(const repository of ciRepositories(store))try{
    if(signal.aborted)return;
    endedCiExportLock(repository,process.env)?.release();
  }catch(error){reportError(error);}
  const matches=(admission:TemporalAdmission|undefined)=>admission?.runId&&admission.namespace===binding.namespace&&
    admission.taskQueue===binding.taskQueue&&(!admission.address||admission.address===binding.address);
  for(const intake of store.intakes()){
    if(signal.aborted)return;
    try{
      if(intake.temporalAdmission?.workflowType==='goalWorkflow'&&matches(intake.temporalAdmission)&&
        store.tickets(intake.id).some(ticket=>!ticket.pending&&(!ticket.settlement||ticket.settlement.pending))&&
        currentRun(store,intake.id,'temporalAdmission',intake.temporalAdmission)){
        await client.connection.withDeadline(Date.now()+5_000,()=>applyGoalDeliveries(client,store,intake,signal));
      }
    }catch(error){if(!signal.aborted&&!(error instanceof WorkflowNotFoundError))reportError(error);}
  }
}

function watcherState(state:string){
  if(!existsSync(join(state,'watcher','queue.sqlite')))return;
  return join(checkWatchQueueLocation(state),'watcher','queue.sqlite');
}

function readWatcher(path:string){
  const db=new DatabaseSync(path,{readOnly:true,timeout:1000});
  try{
    db.exec('BEGIN');
    const hasCheckpoint=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='watch_checkpoint' AND type='table'").get();
    const checkpoint=hasCheckpoint&&db.prepare('SELECT document FROM watch_checkpoint WHERE id=1').get()?.document;
    const active:unknown=typeof checkpoint==='string'?JSON.parse(checkpoint).active:undefined;
    const current=db.prepare("SELECT 1 FROM pragma_table_info('watch_events') WHERE name='acknowledged'").get()&&
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name='watch_superagent_work' AND type='table'").get();
    return {active:new Set<string>(Array.isArray(active)?active:[]),warnings:current?handledWatchWarnings(db):[]};
  }finally{db.close();}
}

function writeWatcher(state:string,path:string,write:(db:DatabaseSync)=>boolean){
  if(watcherState(state)!==path)return false;
  const db=new DatabaseSync(path,{timeout:1000});
  try{return write(db);}finally{db.close();}
}

/** Failed reads are reported separately from observed drift. */
export function auditConsistency(store:FactoryStore,options?:Options){
  return auditStateConsistency(stateLocation(store.filename),store,options);
}

export async function auditStateConsistency(state:string,store:FactoryStore|undefined,
  {address,env=process.env,offline=false,namespace}:Options={}){
  const findings:Finding[]=[],unavailable:string[]=[];
  const repairStore=async (apply:(writer:FactoryStore)=>Promise<boolean>)=>{
    if(!store)return false;
    const writer=new FactoryStore(store.filename);
    try{return await apply(writer);}finally{writer.close();}
  };
  const readTemporal=<T>(reader:FactoryStore,intake:Intake,field:Field,use:(client:WorkflowClient)=>Promise<T>)=>
    withTemporalIntake(reader,intake.id,address??'127.0.0.1:7233',use,field,undefined,
      intake[field]?.address??address);
  let watcher:string|undefined,active=new Set<string>(),watcherReadError:{path:string;error:unknown}|undefined;
  try{
    watcher=watcherState(state);
    if(watcher){
      const path=watcher,observed=readWatcher(path);
      active=observed.active;
      for(const {id,kind} of observed.warnings)findings.push({kind:'warning-handled',
        line:`The ${kind} ${id} is still open after its event was handled.`,
        repair:()=>writeWatcher(state,path,db=>closeHandledWatchWarning(db,id))});
    }
  }catch(error){
    watcherReadError={path:watcher??join(state,'watcher','queue.sqlite'),error};
    unavailable.push('Could not read the watcher state.');
  }

  const reports=retainedTicketReports(state);
  const projects=new Map(store?.projects().map(project=>[project.id,project]));
  if(store)for(const intake of store.intakes()){
    const admission=intake.temporalAdmission;
    const binding=admission??intake.temporalTurn;
    const selected=!namespace||!binding||binding.namespace===namespace&&(!binding.address||binding.address===address);
    const run=admission?.runId,report=run?reports[run]?.value:undefined;
    const delivery=deliveryState(intake,projects.get(intake.project),Date.now(),report);
    const startProblem=selected&&delivery.kind!=='ended'&&deliveryStartProblem(delivery);
    if(startProblem){
      findings.push({kind:'delivery-start',line:`Intake ${intake.id}. ${startProblem.step}. ${startProblem.reason}`,
        ...(!offline||delivery.kind==='queued'?
          {repair:()=>repairStore(writer=>reconcileDeliveryStart(writer,intake,address??'127.0.0.1:7233'))}:{})});
    }
    const tickets=store.tickets(intake.id);
    const displayedRunning=active.has(intake.id);
    const savedReceipts=report?.runId===run&&Array.isArray(report?.receipts)?report.receipts:[];
    const finishedReport=report?.runId===run&&Array.isArray(report?.receipts)&&delivery.kind==='ended'&&!report.progressUnavailable;
    const needsPublication=(receipt:GoalOutcomeReceipt)=>receipt?.status==='Delivered'&&receipt.workflowId&&
      !deliveryCommit(store,intake,receipt)&&!retainedPublication(receipt,report,run)&&
      !tickets.some(ticket=>ticket.outcome===receipt.key&&fullCommit(ticket.settlement?.commit));
    const canReadDeliveries=intake.temporalAdmission?.workflowType==='goalWorkflow'&&(
      savedReceipts.some(needsPublication)||
      !finishedReport&&tickets.some(ticket=>!ticket.pending&&(!ticket.settlement||ticket.settlement.pending||
        ticket.settlement.outcome==='Delivered'&&!fullCommit(ticket.settlement.commit))));
    let observedReceipts:GoalOutcomeReceipt[]=[];
    const publications=new Map<string,string>();
    for(const field of ['temporalTurn','temporalAdmission'] as const){
      const retained=intake[field],planning=field==='temporalTurn';
      if(offline||!retained?.runId||namespace&&(retained.namespace!==namespace||retained.address&&retained.address!==address)||
        !(planning?intake.pending:displayedRunning||canReadDeliveries))continue;
      try{
        if(!currentRun(store,intake.id,field,retained))continue;
        const status=await readTemporal(store,intake,field,async client=>{
          const recorded=await recordedTemporalAssignment(client,store,intake.id,field);
          if(!planning&&canReadDeliveries)try{
            observedReceipts=await goalReceipts(recorded);
            for(const receipt of [...savedReceipts,...observedReceipts]){
              if(!needsPublication(receipt)||publications.has(receipt.key))continue;
              const commit=await publishedCommit(client,recorded.execution,receipt);
              if(commit)publications.set(receipt.key,commit);
            }
          }catch{unavailable.push(`Could not read the delivery receipts for goal ${intake.id}.`);}
          return recorded.execution.status.name;
        });
        if(planning?!isClosed(status):!displayedRunning||
          deliveryState(intake,undefined,undefined,{runId:retained.runId,status}).kind!=='ended')continue;
        findings.push({kind:planning?'intake-closed':'goal-closed',
          line:planning?`Intake ${intake.id} is pending after its planning workflow ended (${status}).`:
            `Goal ${intake.id} is still shown as running after its workflow ended (${status}).`,
          repair:()=>repairStore(async writer=>{
            if(!currentRun(writer,intake.id,field,retained))return false;
            return readTemporal(writer,intake,field,async client=>{
              if(planning){
                const before=writer.intake(intake.id);
                return before.pending&&(await reconcileIntakeTurn(client,writer,intake.id)).revision!==before.revision;
              }
              const {execution}=await recordedTemporalAssignment(client,writer,intake.id,field);
              if(!isClosed(execution.status.name)||!watcher)return false;
              if(retained.workflowType==='goalWorkflow')await applyGoalDeliveries(client,writer,intake,undefined,env);
              if(!currentRun(writer,intake.id,field,retained))return false;
              return writeWatcher(state,watcher,db=>db.prepare(`UPDATE watch_checkpoint
                SET document=json_set(document,'$.active',json((SELECT json_group_array(value)
                  FROM json_each(document,'$.active') WHERE value<>?)))
                WHERE id=1 AND EXISTS (SELECT 1 FROM json_each(document,'$.active') WHERE value=?)`)
                .run(intake.id,intake.id).changes>0);
            });
          })});
      }catch(error){
        if(!(error instanceof WorkflowNotFoundError&&!planning&&!displayedRunning))
          unavailable.push(`Could not verify the Temporal workflow for ${planning?'intake':'goal'} ${intake.id}.`);
      }
    }
    const deliveries=new Map<string,Set<string|undefined>>();
    const add=(key:string,commit:string|undefined)=>{
      const commits=deliveries.get(key)??new Set<string|undefined>();
      commits.add(fullCommit(commit));
      deliveries.set(key,commits);
    };
    for(const receipt of [...savedReceipts,...observedReceipts]){
      if(receipt?.status==='Delivered')add(receipt.key,deliveryCommit(store,intake,receipt)??
        fullCommit(tickets.find(ticket=>ticket.outcome===receipt.key)?.settlement?.commit)??
        retainedPublication(receipt,report,run)??publications.get(receipt.key));
    }
    for(const {outcome,settlement} of tickets){
      if(settlement?.outcome==='Delivered'&&!settlement.pending)add(outcome,settlement.commit);
    }
    for(const {id,phase,deliveredCommit} of store.conversationAssignments(intake)){
      if(phase==='Delivered')add(id,deliveredCommit);
    }
    const checked=new Map<string,boolean>();
    for(const [key,commits] of deliveries)for(const commit of commits)try{
      if(!commit){
        if(commits.size===1)unavailable.push(`Delivery not verifiable for ${key} on goal ${intake.id}. No delivered commit was retained.`);
        continue;
      }
      if(!checked.has(commit))checked.set(commit,await git.containsDelivery(intakeProject(store,intake),commit));
      if(!checked.get(commit))findings.push({kind:'delivery-missing',
        line:`Delivery ${key} for goal ${intake.id} has no matching change on the target branch or main for commit ${commit}.`});
    }catch{unavailable.push(`Could not verify the target branch or main for delivery ${key} on goal ${intake.id}.`);}
  }
  if(store)for(const repository of ciRepositories(store))try{
    const lock=endedCiExportLock(repository,env);
    if(lock)findings.push({kind:'lock-ended',line:`The CI export lock on ${repository} is still held after the worker for ${lock.ticket} ended.`,
      repair:lock.release});
  }catch{unavailable.push(`Could not verify the CI export lock on ${repository}.`);}
  return {findings,unavailable,watcherReadError};
}
