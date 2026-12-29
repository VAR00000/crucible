import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {FactoryStore} from '../store.ts';
import {directAddress} from '../platform/temporal-address.ts';

/**
 * Update with goals in flight (#870). A release can take over running goals when every open workflow's history
 * replays on the release's workflow code: Temporal then continues each goal on the new worker exactly where the old
 * one stopped. A role that was running when the worker stopped starts again, as after any worker restart.
 */
export interface OpenWorkflow {
  state:string; address:string; namespace:string; workflowId:string; runId:string; workflowType:string;
  intake?:string; title?:string;
  /** Steps running now that would be lost if the worker stopped; update waits for them. */
  onceOnly?:OnceOnlyStep[];
}

interface Execution {workflowId:string;runId?:string;address?:string;namespace?:string}
/** A step running now that Temporal will not start again if the worker stops (it has no retries left). */
export interface OnceOnlyStep {activityType:string;attempt:number;maximumAttempts:number}
type Describe = (execution:Required<Pick<Execution,'workflowId'>>&Execution) =>
  Promise<{running:boolean;runId:string;workflowType:string;children:{workflowId:string;runId:string}[];onceOnly:OnceOnlyStep[]}|undefined>;
type History = (workflow:OpenWorkflow) => Promise<string>;
export interface TemporalReader {describe:Describe;history:History;close():Promise<void>}

/** Reads open workflows and their histories through the Temporal client, one connection per endpoint. */
export async function temporalReader():Promise<TemporalReader> {
  const {Client,Connection,WorkflowNotFoundError}=await import('@temporalio/client');
  const {historyToJSON}=await import('@temporalio/common/proto-utils');
  const connections=new Map<string,ReturnType<typeof Connection.lazy>>();
  const client=(address='127.0.0.1:7233',namespace='default')=>{
    let connection=connections.get(address);
    if(!connection)connections.set(address,connection=Connection.lazy({...directAddress(address),connectTimeout:5_000}));
    return new Client({connection,namespace}).workflow;
  };
  return {
    async describe({workflowId,runId,address,namespace}){
      try{
        const execution=await client(address,namespace).getHandle(workflowId,runId).describe();
        const children=(execution.raw.pendingChildren??[]).flatMap(child=>child.workflowId&&child.runId?[{workflowId:child.workflowId,runId:child.runId}]:[]);
        // PENDING_ACTIVITY_STATE_STARTED: a worker holds it now. A stopped worker fails it for good when no retries remain.
        const onceOnly=(execution.raw.pendingActivities??[]).flatMap(activity=>{
          const attempt=activity.attempt??0,maximumAttempts=activity.maximumAttempts??0;
          return Number(activity.state)===2&&maximumAttempts>0&&attempt>=maximumAttempts?
            [{activityType:activity.activityType?.name??'activity',attempt,maximumAttempts}]:[];
        });
        return {running:!execution.closeTime,runId:execution.runId,workflowType:execution.type,children,onceOnly};
      }catch(error){
        if(error instanceof WorkflowNotFoundError)return;
        throw error;
      }
    },
    async history({workflowId,runId,address,namespace}){
      return historyToJSON(await client(address,namespace).getHandle(workflowId,runId).fetchHistory());
    },
    async close(){await Promise.all([...connections.values()].map(connection=>connection.close()));},
  };
}

/** Every running workflow of the states' goals and planning turns, with the child workflows they wait on. */
export async function openWorkflows(states:string[],reader:TemporalReader):Promise<OpenWorkflow[]> {
  const found=new Map<string,OpenWorkflow>();
  const visit=async(state:string,execution:Execution,labels:Pick<OpenWorkflow,'intake'|'title'>)=>{
    const described=await reader.describe(execution);
    if(!described?.running)return;
    const address=execution.address??'127.0.0.1:7233',namespace=execution.namespace??'default';
    const key=JSON.stringify([address,namespace,execution.workflowId,described.runId]);
    if(found.has(key))return;
    found.set(key,{state,address,namespace,workflowId:execution.workflowId,runId:described.runId,workflowType:described.workflowType,...labels,
      ...(described.onceOnly.length?{onceOnly:described.onceOnly}:{})});
    for(const child of described.children)await visit(state,{...child,address,namespace},labels);
  };
  for(const state of states){
    const file=join(state,'factory.sqlite');
    if(!existsSync(file))continue;
    const store=new FactoryStore(file,{readOnly:true});
    let roots:{execution:Execution;labels:Pick<OpenWorkflow,'intake'|'title'>}[];
    try{
      roots=store.intakes().flatMap(intake=>[intake.temporalAdmission,intake.temporalTurn,...(intake.temporalTurnHistory??[])]
        .flatMap(work=>work?.workflowId?[{execution:work as Execution,labels:{intake:intake.id,...(intake.brief?.outcome?{title:intake.brief.outcome}:{})}}]:[]));
    }finally{store.close();}
    for(const {execution,labels} of roots)await visit(state,execution,labels);
  }
  return [...found.values()];
}

export const onceOnlyNames=(workflows:OpenWorkflow[]):string=>
  [...new Set(workflows.flatMap(workflow=>workflow.onceOnly??[]).map(step=>step.activityType))].join(', ');

/** Why update stops before it changed anything. An agent's run that a restart already interrupted can wait for its usage limit for hours (#1137). */
export function onceOnlyRefusal(workflows:OpenWorkflow[]):string {
  const waiting=workflows.filter(workflow=>workflow.onceOnly?.length);
  return `${describeOpen(waiting)} is running a step that would be lost if the worker stopped (${onceOnlyNames(waiting)}). Run update again in a few minutes.`+
    (waiting.some(workflow=>workflow.onceOnly!.some(step=>step.activityType==='executeInvocation'))
      ?' If its agent waits for a usage limit, that can take hours: crucible pause ends the wait and keeps every goal. Then run update, and crucible resume after it.':'');
}

export interface ReplayResult {workflow:OpenWorkflow;error?:string}

/**
 * Replays each history with the release checked out at `release`, through that release's own
 * `scripts/replay-history.mjs` and dependencies, so the check uses exactly the workflow code the new worker will run.
 */
export function replayOnRelease(release:string,histories:{workflow:OpenWorkflow;json:string}[],{
  node=process.execPath,timeout=600_000,
}={}):ReplayResult[] {
  if(!histories.length)return [];
  const scratch=mkdtempSync(join(release,'.update-replay-'));
  try{
    const files=histories.map((item,index)=>{
      const file=join(scratch,`history-${index}.json`);
      writeFileSync(file,item.json);
      return file;
    });
    const result=spawnSync(node,[join(release,'scripts','replay-history.mjs'),...files],
      {cwd:release,encoding:'utf8',timeout,windowsHide:true});
    if(result.error)throw Error('The history replay could not run. '+result.error.message,{cause:result.error});
    const lines=`${result.stdout}\n${result.stderr}`.split(/\r?\n/);
    return histories.map((item,index)=>{
      const line=lines.find(text=>text.startsWith(files[index]+' '));
      if(line?.endsWith('replay ok'))return {workflow:item.workflow};
      return {workflow:item.workflow,error:(line && / events — (.*)$/.exec(line)?.[1])||
        (result.status===0?'The replay reported no result':`The replay exited with ${result.status??result.signal}: `+
          (result.stderr.trim().split(/\r?\n/).slice(-3).join(' ')||'no output'))};
    });
  }finally{rmSync(scratch,{recursive:true,force:true});}
}

/** The worker protocol a checkout declares in src/store.ts. */
export function workerProtocol(source:string):number|undefined {
  const value=/^export const TEMPORAL_WORKER_PROTOCOL\s*=\s*(\d+)\s*;/m.exec(source)?.[1];
  return value===undefined?undefined:Number(value);
}

export function installedWorkerProtocol(root:string):number|undefined {
  try{return workerProtocol(readFileSync(join(root,'src','store.ts'),'utf8'));}catch{return;}
}

/** An open goal's title can be its whole request; the first line, cut short, is enough to recognize it. */
function shortTitle(title:string):string{
  const line=title.trim().split('\n',1)[0]!.trim();
  return line.length>100?line.slice(0,99).trimEnd()+'…':line;
}

export function describeOpen(workflows:OpenWorkflow[]):string {
  const goals=new Map<string,OpenWorkflow>();
  for(const workflow of workflows)goals.set(workflow.intake??workflow.workflowId,workflow);
  return [...goals.values()].map(workflow=>workflow.title?.trim()?`"${shortTitle(workflow.title)}"`:workflow.intake??workflow.workflowId).join(', ');
}
