import {WorkflowNotFoundError,type WorkflowClient} from '@temporalio/client';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {GoalOutcomeReceipt} from '../work/assignment-result.ts';
import {endedCiExportLock} from '../checks/ci-export-lock.ts';
import {deliveryMatch} from '../project/delivery-match.ts';
import {distributionRoot} from '../platform/installation-profile.ts';
import {GitDelivery} from '../project/git.ts';
import {intakeProject} from '../work/intake-workflow.ts';
import {samePath,stateLocation} from '../platform/path-identity.ts';
import {FactoryStore,localLandingKey,type Intake,type TemporalAdmission} from '../store.ts';
import {closeHandledWatchWarning,handledWatchWarnings} from '../superagent/superagent-queue.ts';
import {reconcileDeliveryStart,recordedGoalChild,recordedTemporalAssignment,withTemporalIntake} from '../work/temporal-assignment-status.ts';
import {deliveryStartProblem,deliveryState} from '../project/delivery-start.ts';
import {reconcileIntakeTurn} from '../temporal/intake-turn-client.ts';
import type {TemporalReportSnapshot} from '../work/temporal-workflow-reports.ts';
import {retainedDeliveryCandidate,retainedTicketReports} from '../work/ticket-verdict.ts';
import {settleObservedDelivery} from '../work/tickets.ts';
import {checkWatchQueueLocation} from '../superagent/watch-security.ts';

type Field='temporalTurn'|'temporalAdmission';
type Kind='intake-closed'|'goal-closed'|'warning-handled'|'delivery-missing'|'lock-ended'|'delivery-start';
interface Finding {kind:Kind;line:string;repair?:()=>boolean|Promise<boolean>;goal?:string;outcome?:string}
interface Binding {address:string;namespace:string;taskQueue:string}
/** `install` is the installation the dashboard reads `main` from for a delivery that has no feature branch (the distribution root unless a test says otherwise). */
type Options={address?:string;env?:NodeJS.ProcessEnv;offline?:boolean;namespace?:string;install?:string};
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

async function applyGoalDeliveries(client:WorkflowClient,store:FactoryStore,intake:Intake,signal?:AbortSignal,env?:NodeJS.ProcessEnv,install=distributionRoot){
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
    // The same squash-aware decision as the dashboard and the audit below (#66).
    if(commit&&await deliveryMatch(project,install,commit,undefined,receipt.deliveredCommits??binding.settlement?.deliveredCommits,
      !!receipt.satisfaction||binding.settlement?.alreadySatisfied===true,git)!=='missing'&&canSettle()){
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
  {address,env=process.env,offline=false,namespace,install=distributionRoot}:Options={}){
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
    unavailable.push(`Could not read the watcher state: ${(error as Error).message}`);
  }

  const reports=retainedTicketReports(state);
  const checks:{intake:Intake;key:string;commit:string;base?:string;retained?:string[];satisfied:boolean}[]=[];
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
          }catch(error){unavailable.push(`Could not read the delivery receipts for goal ${intake.id}: ${(error as Error).message}`);}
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
              if(retained.workflowType==='goalWorkflow')await applyGoalDeliveries(client,writer,intake,undefined,env,install);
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
    // What the dashboard also knows of a delivery: its recorded base, retained range and whether it was already satisfied.
    interface Delivery {commit?:string;base?:string;retained?:string[];satisfied:boolean}
    const deliveries=new Map<string,Delivery[]>();
    const add=(key:string,commit:string|undefined,more:Partial<Delivery>={})=>{
      const known=deliveries.get(key)??[];
      const full=fullCommit(commit);
      const same=known.find(item=>item.commit===full);
      if(same)Object.assign(same,{base:same.base??more.base,retained:same.retained??more.retained,satisfied:same.satisfied||!!more.satisfied});
      else known.push({commit:full,satisfied:false,...more});
      deliveries.set(key,known);
    };
    const publicationBase=(key:string,commit:string|undefined)=>report?.progress?.find(progress=>progress?.key===key)?.events
      ?.findLast(event=>event?.stage==='Delivered'&&event.candidate===commit&&event.base)?.base;
    for(const receipt of [...savedReceipts,...observedReceipts]){
      if(receipt?.status!=='Delivered')continue;
      const settlement=tickets.find(ticket=>ticket.outcome===receipt.key)?.settlement;
      const commit=deliveryCommit(store,intake,receipt)??fullCommit(settlement?.commit)??
        retainedPublication(receipt,report,run)??publications.get(receipt.key);
      add(receipt.key,commit,{base:publicationBase(receipt.key,commit),retained:receipt.deliveredCommits??settlement?.deliveredCommits,
        satisfied:!!receipt.satisfaction||settlement?.alreadySatisfied===true});
    }
    for(const {outcome,settlement} of tickets){
      if(settlement?.outcome==='Delivered'&&!settlement.pending)add(outcome,settlement.commit,{base:publicationBase(outcome,settlement.commit),
        retained:settlement.deliveredCommits,satisfied:settlement.alreadySatisfied===true});
    }
    for(const {id,phase,deliveredCommit} of store.conversationAssignments(intake)){
      if(phase==='Delivered')add(id,deliveredCommit);
    }
    // Goals recorded before projects had ids (activation fixtures, old stores) have no project, so no landings either.
    const landings=intake.project?store.ticketLandings(intake.project):new Map<string,{commit?:string}>();
    for(const [key,list] of deliveries){
      const binding=tickets.find(ticket=>ticket.outcome===key);
      // An owner's hand landing (`crucible land`) is the recorded way out of an unconfirmed delivery.
      const landed=landings.get(binding?.ticket?binding.ticket.url:localLandingKey(intake.id,key));
      if(landed?.commit){deliveries.delete(key);continue;}
      for(const item of list){
        if(!item.commit){
          if(list.length===1)unavailable.push(`Delivery not verifiable for ${key} on goal ${intake.id}. No delivered commit was retained.`);
          continue;
        }
        checks.push({intake,key,...item,commit:item.commit});
      }
    }
  }
  // The squash check of a stacked goal reads the other goals' delivered commits, so it runs once every goal is read.
  const pool=(project:string)=>[...new Set(checks.filter(item=>item.intake.project===project).reverse().map(item=>item.commit))];
  const confirmed=new Map<string,Promise<string>>();
  for(const {intake,key,commit,base,retained,satisfied} of checks)try{
    const selected=intakeProject(store!,intake);
    const identity=JSON.stringify([selected.repo,selected.target,selected.delivery?.integration,commit,base,retained,satisfied]);
    if(!confirmed.has(identity))confirmed.set(identity,deliveryMatch(selected,install,commit,base,retained,satisfied,git,()=>pool(intake.project)));
    if(await confirmed.get(identity)==='missing')findings.push({kind:'delivery-missing',goal:intake.id,outcome:key,
      line:`Delivery ${key} for goal ${intake.id} is unconfirmed on the target branch or main for commit ${commit}: it may have been squash-merged `+
        `together with other changes. If its change is on the target, record it with crucible land ${intake.id} <base>..<tip> --outcome ${key} `+
        '(<base>..<tip> is the target range that holds the change).'});
  }catch(error){unavailable.push(`Could not verify the target branch or main for delivery ${key} on goal ${intake.id}: ${(error as Error).message}`);}
  if(store)for(const repository of ciRepositories(store))try{
    const lock=endedCiExportLock(repository,env);
    if(lock)findings.push({kind:'lock-ended',line:`The CI export lock on ${repository} is still held after the worker for ${lock.ticket} ended.`,
      repair:lock.release});
  }catch(error){unavailable.push(`Could not verify the CI export lock on ${repository}: ${(error as Error).message}`);}
  return {findings,unavailable,watcherReadError};
}
