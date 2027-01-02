import {spawn} from 'node:child_process';
import {once} from 'node:events';
import type {TicketBinding} from '../work/tickets.ts';
import {randomUUID} from 'node:crypto';
import {closeSync,existsSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,relative,sep} from 'node:path';
import {FactoryStore} from '../store.ts';
import {factoryRoot} from '../dashboard-launch.ts';
import {pausedNote,readFactoryPause} from '../work/factory-pause.ts';
import {approvalPresentation,writeApprovalAnswer,type NativeApprovalView} from '../guard/native-command-approvals.ts';
import {invocationDirectories,temporalWorkflowUrl} from './dashboard-data.ts';
import {repositoryProjectFile} from '../agents/backend-config.ts';
import {projectFile} from '../project/project-file.ts';
export {projectFile,recordedProjectFile,rememberProjectFile} from '../project/project-file.ts';
import {recoverIntakeDeliveryStart} from '../work/intake-workflow.ts';
import {runningQuestion} from '../state/planning-question.ts';
import {dependentOffers,type GoalReport,verifyDependentOffer} from '../work/dependent-tickets.ts';
import {retainedTicketReports} from '../work/ticket-verdict.ts';
import {deliveryState} from '../project/delivery-start.ts';
import {PlanReturned} from '../work/goal-dependencies.ts';
import {workerApprovalWatchKey} from '../superagent/watch-events.ts';
import {chatMarkerVariables} from '../contracts/chat-cli.ts';
import {providerLimit,providerOffline,providerSignedOut} from '../agents/claude-worker.ts';
import {serviceUnreachable} from '../platform/unreachable-service.ts';

/**
 * The live invocation whose approval record holds this request, still pending and within its wait.
 * `active` are the run's invocation directories from Temporal; without them the goal's artifacts are searched.
 */
function pendingRequestDirectory(state:string,intake:string,invocation:string,thread:string,request:string|number,active?:string[]){
  const root = join(state,'native',intake,'artifacts');
  const candidates = active===undefined ? invocationDirectories(root) : active.filter(directory=>{
    const path=relative(root,directory);
    return !!path&&!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep);
  });
  for (const directory of candidates) {
    try {
      if (JSON.parse(readFileSync(join(directory,'invocation.json'),'utf8')).id!==invocation) continue;
      if (!existsSync(join(directory,'started.json')) || ['result.json','stop-requested.json','deadline.json','deadline-observed.json','tree-stop-error.json']
        .some(file=>existsSync(join(directory,file)))) return;
      const record = JSON.parse(readFileSync(join(directory,'native-approvals.json'),'utf8'));
      const found:NativeApprovalView|undefined = record?.invocation===invocation && Array.isArray(record.requests) ? record.requests.find((item:NativeApprovalView)=>
        item?.thread===thread && item.requestId===request && item.status==='pending') : undefined;
      const deadline=Date.parse(found?.waitUntil??'');
      if (!found || !(deadline>Date.now())) return;
      return {directory,deadline,declineOnly:approvalPresentation(found).declineOnly};
    } catch {/* Not this invocation. */}
  }
  return;
}

/**
 * Answers the pending worker request behind a superagent's worker-prompt event, as the owner's Approve or Decline on the dashboard does.
 * Used by an identity with owner authority for the goal's project (#929, #904). `key` is the event's watch key.
 */
export function answerWorkerRequestByKey(state:string,intake:{id:string;temporalAdmission?:{runId?:string;namespace:string;workflowId:string}|null},
  keys:string[],action:'approve'|'decline'):{ok:boolean;message:string}{
  const admission=intake.temporalAdmission;
  if (!admission?.runId) return {ok:false,message:'This goal is not running.'};
  const run=temporalWorkflowUrl(process.env.HERDR_TEMPORAL_UI??'http://localhost:8233',admission.namespace,admission.workflowId,admission.runId);
  for (const directory of invocationDirectories(join(state,'native',intake.id,'artifacts'))) {
    let record:{invocation?:string;requests?:NativeApprovalView[]};
    try {record=JSON.parse(readFileSync(join(directory,'native-approvals.json'),'utf8'));} catch {continue;}
    const invocation=record?.invocation;
    if (typeof invocation!=='string' || !Array.isArray(record.requests)) continue;
    const item=record.requests.find(request=>request?.status==='pending'&&keys.includes(workerApprovalWatchKey(run,invocation,request.thread,request.requestId)));
    if (!item) continue;
    const found=pendingRequestDirectory(state,intake.id,invocation,item.thread,item.requestId,[directory]);
    if (!found) break;
    if (action==='approve' && found.declineOnly) return {ok:false,message:'This request can only be declined here; answer it in the worker terminal instead.'};
    if (!writeApprovalAnswer(found.directory,{invocation,thread:item.thread,requestId:item.requestId,decision:action==='approve'?'accept':'decline',by:'dashboard'},found.deadline))
      return {ok:false,message:'This request was already answered or its deadline passed.'};
    return {ok:true,message:(action==='approve'?'Approval':'Decline')+' sent; the worker applies it within seconds.'};
  }
  return {ok:false,message:'That request is no longer waiting: the worker, its terminal or the deadline already answered it, or the worker stopped.'};
}

/**
 * An owner action the CLI runs here: `crucible retry` and `crucible continue-dependants`. The dashboard is read-only (#976):
 * every owner action goes through the superagent or the CLI.
 */
export interface ActionRequest {kind:'retry'|'continue-dependants'; intake:string; text?:string; revision?:number;
  /** The dependent continuation `continue-dependants` starts. */
  offer?:string;
  /** The ticket `retry` runs again. */
  outcome?:string}
export interface ActionResult {ok:boolean; message:string}

/**
 * The ticket Run again delivers: the named outcome's own binding, only while it is not delivered. Without a name, only a single
 * stopped ticket is unambiguous.
 */
export function retryBinding(bindings:TicketBinding[],outcome?:string):{binding?:TicketBinding;error?:string} {
  const runnable = (binding:TicketBinding) => !!binding.ticket && binding.settlement?.outcome!=='Delivered';
  if (outcome!==undefined) {
    const binding = bindings.find(item=>item.outcome===outcome);
    if (!binding) return {error:'That ticket is not part of this goal.'};
    if (!binding.ticket) return {error:'That ticket has no tracker ticket to run again.'};
    if (binding.settlement?.outcome==='Delivered') return {error:'That ticket was delivered; there is nothing to run again.'};
    return {binding};
  }
  const candidates = bindings.filter(runnable);
  return candidates.length===1 ? {binding:candidates[0]} : {error:candidates.length ? 'Say which ticket to run again.' : 'Only stopped work with a ticket can be run again.'};
}

/**
 * Runs a factory command detached, as the human would from a terminal; its output goes to a log beside the state.
 * The dashboard's owner key already authorized the action, so the command drops the Claude Code and superagent markers
 * the dashboard inherited from whatever started it, such as the connected chat during chat-only onboarding (#835).
 */
async function runCli(state:string,args:string[]):Promise<LaunchedCommand> {
  const directory = join(state,'dashboard','actions');
  mkdirSync(directory,{recursive:true});
  const id = new Date().toISOString().replace(/[:.]/g,'-')+'-'+args[0];
  const path = join(directory,id+'.log'), log = openSync(path,'a');
  try {
    const child = spawn(process.execPath,['--no-warnings',join(factoryRoot,'src','cli.ts'),...args,...(args[0]==='intake'?['--json']:[]),'--state',state],
      {cwd:factoryRoot,env:ownerCommandEnvironment(process.env),detached:true,stdio:['ignore',log,log],windowsHide:true});
    const exited = once(child,'exit').then(([code])=>code as number|null);
    exited.catch(()=>{});
    await once(child,'spawn');
    child.unref();
    return {log:path,exited};
  } finally {closeSync(log);}
}
/** A command that goes on by itself: where it writes, and its exit code once it ends. */
interface LaunchedCommand {log:string;exited:Promise<number|null>}

const acceptedWithinMs=60_000;
/**
 * Why a command that was just launched refused its work, or undefined once `accepted` sees the work. `unsure` when neither happened in time. The command writes only to its
 * log, so without this nobody who asked for it hears of a refusal (#1466).
 */
async function launchRefusal(launched:unknown,accepted:()=>boolean,within=acceptedWithinMs):Promise<{reason:string;unsure?:true}|undefined> {
  const {log,exited}=(launched??{}) as Partial<LaunchedCommand>;
  if(!log||!exited)return;
  let code:number|null|undefined;
  exited.then(value=>{code=value;},()=>{code=null;});
  for(const until=Date.now()+within;Date.now()<until;await new Promise(resolve=>setTimeout(resolve,200))){
    if(accepted()||code===0)return;
    if(code===undefined)continue;
    const written=readFileSync(log,'utf8').trim(),errors=[...written.matchAll(/^[A-Z]\w*: /gm)],last=errors.at(-1);
    return {reason:(last?written.slice(last.index+(last[0]==='Error: '?last[0].length:0)):written.split('\n').slice(-3).join('\n')).trim()||
      `The command ended without a reason. Its log is ${log}.`};
  }
  return {unsure:true,reason:`After ${Math.round(within/1000)} seconds the new request does not exist yet, and nothing refused it. Look at crucible status in a minute, before you run it again. Its log is ${log}.`};
}
const inheritedMarkers=[...chatMarkerVariables,'CRUCIBLE_SUPERAGENT_TOKEN','CRUCIBLE_SUPERAGENT_RUN','CRUCIBLE_SUPERAGENT_WAKE','CRUCIBLE_SUPERAGENT_NAME','CRUCIBLE_SUPERAGENT_SESSION'];
function ownerCommandEnvironment(env:NodeJS.ProcessEnv):NodeJS.ProcessEnv {
  const owner={...env};
  // Windows environment names are case-insensitive, so match them that way.
  for (const name of Object.keys(owner)) if (inheritedMarkers.includes(name.toUpperCase())) delete owner[name];
  return owner;
}
/** Whether a stop says nothing about the work itself: a service, a limit or a sign-in was missing for a while. */
function passingCause(text:string):boolean {
  if(/\bF\d+:|\b(?:findings?|verifier|reviewer|acceptance|invariant|tests?|checks?)\b/i.test(text))return false;
  return serviceUnreachable(text)||/\b(?:needs? a (?:fresh|new) sign-in|sign-in (?:has )?(?:expired|ran out|run out)|not (?:signed|logged) in)\b/i.test(text)||
    text.split(/\n|(?<=[.:])\s+/).some(part=>!!(providerSignedOut(part)??providerOffline(part)??providerLimit(part)));
}
function message(state:string,text:string,extension='txt'):string {
  const directory = join(state,'dashboard','actions');
  mkdirSync(directory,{recursive:true});
  const file = join(directory,randomUUID()+'.'+extension);
  writeFileSync(file,text,'utf8');
  return file;
}

export async function performAction(state:string,request:ActionRequest,options:{launch?:(args:string[])=>Promise<unknown>;
  report?:GoalReport;onError?:(error:unknown)=>void;acceptedWithinMs?:number}={}):Promise<ActionResult> {
  const result=await takeAction(state,request,options);
  return result.ok&&readFactoryPause(state)?{ok:true,message:`${result.message} ${pausedNote}`}:result;
}

async function takeAction(state:string,request:ActionRequest,options:{launch?:(args:string[])=>Promise<unknown>;
  report?:GoalReport;onError?:(error:unknown)=>void;acceptedWithinMs?:number}):Promise<ActionResult> {
  const launch = options.launch ?? (args=>runCli(state,args));
  const text = typeof request.text==='string' ? request.text.trim() : '';
  if (!request.intake) return {ok:false,message:'No goal was named.'};
  const store = new FactoryStore(join(state,'factory.sqlite'));
  try {
    const intake = store.intakes().find(item=>item.id===request.intake);
    if (!intake) return {ok:false,message:'That goal no longer exists.'};
    switch (request.kind) {
      case 'retry': {
        const current=await recoverIntakeDeliveryStart(store,intake);
        const recovered=deliveryState(current);
        if(recovered.kind==='ended'&&recovered.failure&&!current.dashboardDismissedAt&&!request.outcome){
          if(request.revision!==undefined&&request.revision!==intake.revision)
            return {ok:false,message:'The delivery start changed. Refresh Needs you.'};
          await launch(['delegate',current.id,String(current.revision)]);
          return {ok:true,message:'Starting delivery from the retained plan.'};
        }
        const project = intake.temporalProject ?? store.project(intake.project),reports=options.report?undefined:retainedTicketReports(state);
        const file = intake.projectConfigFile ?? repositoryProjectFile(project.repo) ?? projectFile(state,project);
        if(recovered.kind!=='running'&&!(recovered.kind==='ended'&&recovered.admission))
          return {ok:false,message:'Only stopped work with a ticket can be run again.'};
        const bindings=store.tickets(intake.id);
        const chosen = retryBinding(bindings,request.outcome);
        if (!chosen.binding) return {ok:false,message:chosen.error!};
        const key=chosen.binding.outcome;
        const ticket = chosen.binding.ticket!;
        if (!file) return {ok:false,message:`No project file is known for ${project.id}.`};
        // The planner reads a reason as something to settle. A cause that comes and goes is none: the owner runs it again because it is over.
        const reason = !text ? '' : ' Its previous run stopped: '+(passingCause(text)
          ?'for a cause outside the work that comes and goes, such as a lost connection, a service that did not answer, a usage limit or a sign-in. This turn runs, so it is over. Ask nothing about it and plan the ticket as it is written.':text);
        const runId=recovered.admission!.runId!,report=options.report?.(runId);
        const running=deliveryState(current,undefined,undefined,report).kind==='running'&&report?.runId===runId&&report.status==='RUNNING';
        if(running&&!report.receipts.some(receipt=>receipt.key===key&&receipt.status==='Blocked'&&!receipt.cancelled))
          return {ok:false,message:'Only stopped work with a ticket can be run again.'};
        let evidence:string|undefined;
        if(report?.runId===runId&&report.status==='COMPLETED'){
          try{evidence=message(state,JSON.stringify(report),'json');}
          catch(error){options.onError?.(error);}
        }
        const before=new Set(store.intakes(intake.project).map(item=>item.id));
        const launched=await launch(['intake',file,message(state,`Deliver the existing ticket ${ticket.url} again (ticket ref ${ticket.url}).${reason}`),
          '--retry-from',`${intake.id}/${key}`,...(evidence?['--retry-report',evidence]:[])]);
        const refusal=await launchRefusal(launched,()=>store.intakes(intake.project)
          .some(item=>!before.has(item.id)&&item.retryFrom?.intake===intake.id&&item.retryFrom.outcome===key),options.acceptedWithinMs);
        if(refusal)return {ok:false,message:refusal.unsure?refusal.reason:`${ticket.url} was not started again. ${refusal.reason}`};
        // The CLI is already running. A concurrent intake update must not turn its launch into a failed action.
        // Tickets that waited for a cancelled one still wait for the owner's choice, so the goal keeps standing under Needs you (#1246).
        const undecided=dependentOffers(store,store.intakes(intake.project),options.report??(id=>reports?.[id]?.value)).has(intake.id);
        try {if(!undecided&&!running&&!runningQuestion(intake))store.updateIntake(intake.id,intake.revision,{dashboardDismissedAt:new Date().toISOString()});}
        catch (error) {options.onError?.(error);}
        return {ok:true,message:`Sent to the Orchestrator to run ${ticket.url} again.`};
      }
      case 'continue-dependants': {
        const reports = options.report ? undefined : retainedTicketReports(state);
        const read = options.report ?? (runId=>reports?.[runId]?.value);
        const find = () => dependentOffers(store,store.intakes(intake.project),read).get(intake.id);
        const stale={ok:false,message:'This continuation changed or was already started. Refresh Needs you.'};
        const offer=find();
        if(offer&&'reason' in offer)return {ok:false,message:offer.reason};
        if(!offer||offer.summary.id!==request.offer)return stale;
        const problem=await verifyDependentOffer(offer);
        if(problem)return {ok:false,message:problem.reason};
        const continued=store.claimDependentIntake(intake,()=>{
          const current=find();
          return current&&'summary' in current&&current.summary.id===offer.summary.id?current.draft:undefined;
        });
        if(!continued)return stale;
        try{await launch(['delegate',continued.id,String(continued.revision)]);}
        catch(error){
          options.onError?.(error);
          return {ok:false,message:error instanceof PlanReturned?error.message:'Delivery could not start. The retained plan is ready under Needs you.'};
        }
        const {count}=offer.summary;
        return {ok:true,message:`Starting ${count} dependent ${count===1?'ticket':'tickets'} with the original briefs`+
          (offer.summary.without?`, without ${offer.summary.without.join(' and ')}.`:'.')};
      }
    }
    return {ok:false,message:'Unknown action.'};
  } catch (error) {
    options.onError?.(error);
    return {ok:false,message:error instanceof Error ? error.message.slice(0,300) : 'The action failed.'};
  } finally {store.close();}
}
