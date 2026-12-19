import {spawn} from 'node:child_process';
import {once} from 'node:events';
import type {TicketBinding} from './tickets.ts';
import {randomUUID} from 'node:crypto';
import {closeSync,existsSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,relative,resolve,sep} from 'node:path';
import {FactoryStore} from './store.ts';
import {factoryRoot} from './dashboard-launch.ts';
import {approvalPresentation,writeApprovalAnswer,type NativeApprovalView} from './native-command-approvals.ts';
import {invocationDirectories,temporalWorkflowUrl} from './dashboard-data.ts';
import {repositoryProjectFile} from './backend-config.ts';
import {openIntakeQuestion,recoverIntakeDeliveryStart,retireIntake} from './intake-workflow.ts';
import {dependentOffers,type GoalReport,verifyDependentOffer} from './dependent-tickets.ts';
import {retainedTicketReports} from './ticket-verdict.ts';
import {deliveryState} from './delivery-start.ts';
import {workerApprovalWatchKey} from './watch-events.ts';
import {chatMarkerVariables} from './chat-cli.ts';

/**
 * The live invocation whose approval record holds this request, still pending and within its wait.
 * `active` are the run's invocation directories from Temporal; without them the goal's artifacts are searched.
 */
export function pendingRequestDirectory(state:string,intake:string,invocation:string,thread:string,request:string|number,active?:string[]){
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

/** What the page can ask for. Every action goes through the same path as the CLI or the Orchestrator. */
export interface ActionRequest {kind:string; intake?:string; text?:string; project?:string; revision?:number;
  /** An existing tracker item (URL or id) a Start work request names. */
  issue?:string;
  /** The goal and ticket a Start work request came from (`start-request`); `goal` is also a superagent's watch scope (`superagent-scope`). */
  goal?:string; ticket?:string;
  releaseId?:string;
  offer?:string;
  name?:string; event?:string; paused?:boolean; grant?:import('./superagent-queue.ts').SuperagentPermission[]; revoke?:import('./superagent-queue.ts').SuperagentPermission[];
  /** The projects a superagent holds owner authority for after the change; `*` is every project. */
  ownerProjects?:string[];
  limits?:Partial<import('./superagent-queue.ts').WakeLimits>;
  events?:string[];
  /** The goal outcome a Re-check addresses. */
  outcome?:string;
  /** The worker request an approve or decline answers. */
  invocation?:string; thread?:string; request?:string|number;
  /** The open question and the answer the owner tapped, or the decision Override revokes. */
  hold?:string; answer?:string; decision?:string;
  /** Remove project: the project ID the owner typed, the superagent identities to remove with it, and the unlanded-commit confirmation. */
  confirm?:string; removeIdentities?:string[]; discardUnlanded?:boolean}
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

const projectsFile = (state:string) => join(state,'dashboard','projects.json');
/** The CLI records which project file a project was started with, so the page can continue its conversations. */
export function rememberProjectFile(state:string,project:string,file:string) {
  try {
    const known = readProjects(state);
    if (known[project]===resolve(file)) return;
    mkdirSync(join(state,'dashboard'),{recursive:true});
    writeFileSync(projectsFile(state),JSON.stringify({...known,[project]:resolve(file)},null,2));
  } catch {/* Only the page's reply box depends on it. */}
}
function readProjects(state:string):Record<string,string> {
  try {return JSON.parse(readFileSync(projectsFile(state),'utf8'));} catch {return {};}
}
export function recordedProjectFile(state:string,project:string):string|undefined {
  const file=readProjects(state)?.[project];
  return typeof file==='string' && isAbsolute(file)?file:undefined;
}
/** For new conversations, use the last file selected for the project or discover it in the repository. */
export function projectFile(state:string,project:{id:string;repo:string;configFile?:string}):string|undefined {
  const recorded = recordedProjectFile(state,project.id);
  if (recorded && existsSync(recorded)) return recorded;
  if (project.configFile && existsSync(project.configFile)) return project.configFile;
  return repositoryProjectFile(project.repo);
}

/**
 * Runs a factory command detached, as the human would from a terminal; its output goes to a log beside the state.
 * The dashboard's owner key already authorized the action, so the command drops the Claude Code and superagent markers
 * the dashboard inherited from whatever started it, such as the connected chat during chat-only onboarding (#835).
 */
export async function runCli(state:string,args:string[]):Promise<void> {
  const directory = join(state,'dashboard','actions');
  mkdirSync(directory,{recursive:true});
  const id = new Date().toISOString().replace(/[:.]/g,'-')+'-'+args[0];
  const log = openSync(join(directory,id+'.log'),'a');
  try {
    const child = spawn(process.execPath,['--no-warnings',join(factoryRoot,'src','cli.ts'),...args,...(args[0]==='intake'?['--json']:[]),'--state',state],
      {cwd:factoryRoot,env:ownerCommandEnvironment(process.env),detached:true,stdio:['ignore',log,log],windowsHide:true});
    await once(child,'spawn');
    child.unref();
  } finally {closeSync(log);}
}
const inheritedMarkers=[...chatMarkerVariables,'CRUCIBLE_SUPERAGENT_TOKEN','CRUCIBLE_SUPERAGENT_RUN','CRUCIBLE_SUPERAGENT_WAKE','CRUCIBLE_SUPERAGENT_NAME','CRUCIBLE_SUPERAGENT_SESSION'];
function ownerCommandEnvironment(env:NodeJS.ProcessEnv):NodeJS.ProcessEnv {
  const owner={...env};
  // Windows environment names are case-insensitive, so match them that way.
  for (const name of Object.keys(owner)) if (inheritedMarkers.includes(name.toUpperCase())) delete owner[name];
  return owner;
}
function message(state:string,text:string,extension='txt'):string {
  const directory = join(state,'dashboard','actions');
  mkdirSync(directory,{recursive:true});
  const file = join(directory,randomUUID()+'.'+extension);
  writeFileSync(file,text,'utf8');
  return file;
}

/** `active` gives a run's live invocation directories as the dashboard last read them from Temporal. */
export async function performAction(state:string,request:ActionRequest,options:{active?:(runId:string)=>string[]|undefined;
  busy?:(project:string)=>string|undefined;launch?:(args:string[])=>Promise<unknown>;report?:GoalReport;onError?:(error:unknown)=>void}={}):Promise<ActionResult> {
  if (request.kind==='dismiss-whats-new') {
    const {dismissWhatsNew} = await import('./dashboard-release.ts');
    return dismissWhatsNew(state,request.releaseId) ?
      {ok:true,message:'Release notes dismissed.'} : {ok:false,message:'The release changed. Open the latest release notes.'};
  }
  const launch = options.launch ?? (args=>runCli(state,args));
  const text = typeof request.text==='string' ? request.text.trim() : '';
  if (request.kind==='archive' || request.kind==='unarchive') {
    const {setArchived} = await import('./dashboard-archive.ts');
    const store = new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try {
      const project = store.projects().find(item=>item.id===request.project);
      if (!project) return {ok:false,message:'Choose a project.'};
      // Nothing that runs or waits for the owner is hidden away.
      const busy = request.kind==='archive' ? options.busy?.(project.id) : undefined;
      if (busy) return {ok:false,message:project.id+' is not archived: '+busy};
      setArchived(state,project.id,request.kind==='archive');
      return {ok:true,message:request.kind==='archive'?project.id+' is archived; its history stays. Show archived brings it back.':project.id+' is back.'};
    } finally {store.close();}
  }
  if (request.kind==='remove-project') {
    const {removeProject,RemovalRefused,keptIdentityNotice} = await import('./project-removal.ts');
    const store = new FactoryStore(join(state,'factory.sqlite'));
    try {
      const project = store.projects().find(item=>item.id===request.project);
      if (!project) return {ok:false,message:'Choose a project.'};
      if (request.confirm!==project.id) return {ok:false,message:'Type the project ID '+project.id+' to remove it. Nothing was removed.'};
      const busy = options.busy?.(project.id);
      if (busy) return {ok:false,message:project.id+' is not removed: '+busy};
      try {
        const result = await removeProject(state,store,project.id,{removeIdentities:Array.isArray(request.removeIdentities)?request.removeIdentities.filter(item=>typeof item==='string'):[],
          discardUnlanded:request.discardUnlanded===true});
        return {ok:true,message:project.id+' is removed. Database backup: '+(result.backups.join(', ')||'none')+'. The repository was not touched.'+(result.identitiesKept.length?' '+keptIdentityNotice(project.id,result.identitiesKept).replace(/\n/g,' '):'')};
      } catch (error) {
        if (error instanceof RemovalRefused) return {ok:false,message:error.message};
        throw error;
      }
    } finally {store.close();}
  }
  if (request.kind==='orchestrator') {
    if (!request.project) return {ok:false,message:'Choose a project first.'};
    const {openProjectOrchestrator} = await import('./dashboard-orchestrator.ts');
    return openProjectOrchestrator(state,request.project);
  }
  if (request.kind==='new') {
    if (!text) return {ok:false,message:'Describe the goal first.'};
    const store = new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try {
      const project = store.projects().find(item=>item.id===request.project);
      if (!project) return {ok:false,message:'Choose a project.'};
      const file = projectFile(state,project);
      if (!file) return {ok:false,message:`No project file is known for ${project.id}; start it once with crucible chat or intake.`};
      const issue = typeof request.issue==='string' ? request.issue.trim() : '';
      // The CLI runs detached, so refuse here what it would refuse; the resolved URL or id never reads as an option.
      let named:string|undefined;
      if (issue) {
        try {
          const {resolveRequestedIssue}=await import('./tracker.ts');
          named=resolveRequestedIssue(project,issue).url;
        } catch (error) {return {ok:false,message:error instanceof Error?error.message:String(error)};}
      }
      await launch(['intake',file,message(state,text),...(named?['--issue',named]:[])]);
      // New work on an archived project brings it back.
      (await import('./dashboard-archive.ts')).setArchived(state,project.id,false);
      return {ok:true,message:'Sent to the Orchestrator. Its answer appears here in a moment.'};
    } finally {store.close();}
  }
  if (!request.intake) return {ok:false,message:'No goal was named.'};
  const store = new FactoryStore(join(state,'factory.sqlite'));
  try {
    const intake = store.intakes().find(item=>item.id===request.intake);
    if (!intake) return {ok:false,message:'That goal no longer exists.'};
    const delivery=deliveryState(intake);
    const admitted = delivery.kind==='running'||delivery.kind==='ended'&&!!delivery.admission;
    switch (request.kind) {
      case 'reply': {
        if (!text) return {ok:false,message:'Write a reply first.'};
        if (intake.dashboardDismissedAt||(!admitted&&intake.continuedDependantsOf&&!intake.caseHold)||(admitted ? !openIntakeQuestion(intake) : intake.pending))
          return {ok:false,message:'The Orchestrator is not waiting for a reply on this goal.'};
        const project = intake.temporalProject ?? store.project(intake.project);
        const file = intake.projectConfigFile ?? repositoryProjectFile(project.repo) ?? projectFile(state,project);
        if (!file) return {ok:false,message:`No project file is known for ${project.id}; reply with crucible intake.`};
        const {recordOwnerHold}=await import('./superagent-actions.ts');
        const record=recordOwnerHold(state,intake.id,undefined,undefined,'planning');
        await launch(['intake',file,message(state,text),intake.id]);
        record('reply',text);
        return {ok:true,message:'Reply sent. The Orchestrator is answering.'};
      }
      case 'retry': {
        const current=await recoverIntakeDeliveryStart(store,intake);
        const recovered=deliveryState(current);
        if(recovered.kind==='ended'&&recovered.failure&&!current.dashboardDismissedAt&&!request.outcome){
          if(request.revision!==undefined&&request.revision!==intake.revision)
            return {ok:false,message:'The delivery start changed. Refresh Needs you.'};
          await launch(['delegate',current.id,String(current.revision)]);
          return {ok:true,message:'Starting delivery from the retained plan.'};
        }
        const project = intake.temporalProject ?? store.project(intake.project);
        const file = intake.projectConfigFile ?? repositoryProjectFile(project.repo) ?? projectFile(state,project);
        if(recovered.kind!=='running'&&!(recovered.kind==='ended'&&recovered.admission))
          return {ok:false,message:'Only stopped work with a ticket can be run again.'};
        const bindings=store.tickets(intake.id);
        const chosen = retryBinding(bindings,request.outcome);
        if (!chosen.binding) return {ok:false,message:chosen.error!};
        const key=chosen.binding.outcome;
        const ticket = chosen.binding.ticket!;
        if (!file) return {ok:false,message:`No project file is known for ${project.id}.`};
        const reason = text ? ` Its previous run stopped: ${text}` : '';
        const runId=recovered.admission!.runId!,report=options.report?.(runId);
        const running=deliveryState(current,undefined,undefined,report).kind==='running'&&report?.runId===runId&&report.status==='RUNNING';
        if(running&&!report.receipts.some(receipt=>receipt.key===key&&receipt.status==='Blocked'&&!receipt.cancelled))
          return {ok:false,message:'Only stopped work with a ticket can be run again.'};
        let evidence:string|undefined;
        if(report?.runId===runId&&report.status==='COMPLETED'){
          try{evidence=message(state,JSON.stringify(report),'json');}
          catch(error){options.onError?.(error);}
        }
        await launch(['intake',file,message(state,`Deliver the existing ticket ${ticket.url} again (ticket ref ${ticket.url}).${reason}`),
          '--retry-from',`${intake.id}/${key}`,...(evidence?['--retry-report',evidence]:[])]);
        // The CLI is already running. A concurrent intake update must not turn its launch into a failed action.
        try {if(!running&&!openIntakeQuestion(intake))store.updateIntake(intake.id,intake.revision,{dashboardDismissedAt:new Date().toISOString()});}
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
          return {ok:false,message:'Delivery could not start. The retained plan is ready under Needs you.'};
        }
        const {count}=offer.summary;
        return {ok:true,message:`Starting ${count} dependent ${count===1?'ticket':'tickets'} with the original briefs.`};
      }
      case 'dispatch-as-is': {
        if(admitted||intake.pending||intake.dashboardDismissedAt||!intake.caseHold||request.revision!==intake.revision||
          intake.native?.discussionOnly||intake.native?.codexGoalPaused||!store.temporalRouteForIntake(intake.id))
          return {ok:false,message:'This acceptance question is no longer current.'};
        await launch(['delegate',intake.id,String(intake.revision),'--dispatch-as-is']);
        return {ok:true,message:'Dispatch override requested.'};
      }
      case 'start': {
        if (admitted || !intake.ready || intake.pending) return {ok:false,message:'This plan is not waiting to start.'};
        await launch(['delegate',intake.id,String(request.revision??intake.revision)]);
        // A plan that depends on another goal waits for it and starts by itself: a success, shown as waiting.
        const wait=store.intake(intake.id).startWait;
        return {ok:true,message:wait&&!store.intake(intake.id).temporalAdmission?`Waiting for goal ${wait.goal} (${wait.title}); delivery starts by itself when it is delivered.`:'Starting delivery.'};
      }
      case 'discard': case 'dismiss':
        return await retireIntake(store,intake,request.kind);
      case 'pause': case 'resume': case 'cancel': {
        const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
        const status = await import('./temporal-assignment-status.ts');
        if (request.kind==='cancel') {
          if(delivery.kind==='idle'||delivery.kind==='ended'&&!delivery.failure&&!admitted)
            return {ok:false,message:'This goal is not running.'};
          const result=await status.requestTemporalControl(store,intake.id,address,{kind:'cancel'});
          const settled=deliveryState(store.intake(intake.id));
          const ended=result&&typeof result==='object'&&'status' in result&&result.status==='already-ended';
          return {ok:true,message:(settled.kind==='ended'&&settled.failure)||
            (ended?'Delivery already ended.':'Cancellation requested.')};
        }
        if (!admitted) return {ok:false,message:'This goal is not running.'};
        const control = await status.withTemporalIntake(store,intake.id,address,async client=>
          (await status.recordedTemporalAssignment(client,store,intake.id)).handle.query<{controlRevision:number}>('controlState'));
        await status.requestTemporalControl(store,intake.id,address,{kind:request.kind,expectedRevision:control.controlRevision,updateId:randomUUID()});
        return {ok:true,message:request.kind==='pause'?'Pausing. Workers stop at their next safe point.':'Resumed.'};
      }
      case 'recheck': {
        if (!admitted) return {ok:false,message:'This goal is not running.'};
        if (request.outcome!==undefined && (typeof request.outcome!=='string' || !request.outcome)) return {ok:false,message:'Invalid ticket key.'};
        if ((!request.outcome||request.hold!==undefined) && (typeof request.hold!=='string' || !request.hold))
          return {ok:false,message:'Refresh the dashboard to Re-check the current final review hold.'};
        const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
        const status = await import('./temporal-assignment-status.ts');
        const {recordOwnerHold}=await import('./superagent-actions.ts');
        const record=recordOwnerHold(state,intake.id,request.outcome,request.hold,request.outcome?'ticket':'final-review');
        const result=await status.requestTemporalRecheck(store,intake.id,address,request.outcome,request.hold);
        if(result.status==='recheck-requested')record('recheck','Re-check the same candidate.');
        return result.status==='recheck-requested'?{ok:true,message:'Re-check requested on the same candidate.'}
          :{ok:false,message:result.reason};
      }
      case 'amend': case 'revoke': {
        if (!admitted) return {ok:false,message:'This goal is not running.'};
        const wholeGoal = request.kind==='amend' && request.outcome===undefined && typeof request.hold==='string' && typeof request.answer==='string';
        if (!wholeGoal && (typeof request.outcome!=='string' || !request.outcome)) return {ok:false,message:'No ticket was named.'};
        const named = request.kind==='revoke'
          ? (typeof request.decision==='string' && request.decision ? {decision:request.decision} : undefined)
          : (typeof request.hold==='string' && typeof request.answer==='string' ? {hold:request.hold,answer:request.answer} : undefined);
        if (!named) return {ok:false,message:'No answer or decision was named.'};
        const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
        const status = await import('./temporal-assignment-status.ts');
        const {auditSuperagentCommand,recordOwnerHold}=await import('./superagent-actions.ts');
        const record='hold' in named?recordOwnerHold(state,intake.id,request.outcome,named.hold,wholeGoal?'final-review':'ticket'):
          (action:string,decision:string)=>auditSuperagentCommand(state,'owner',action,undefined,decision,'ok');
        const applied = await status.requestTemporalAnswer(store,intake.id,address,request.outcome,named,
          (action,decision)=>record(action,decision));
        return {ok:true,message:applied==='override'?'Override sent: the decision is revoked and the ticket asks you how to continue.':wholeGoal?'Answer applied; the goal integrates on the final reviewer\'s pass and the recorded evidence.':'Answer applied; the ticket continues with it.'};
      }
      case 'approve': case 'decline': {
        const admission=intake.temporalAdmission;
        if (!admission?.runId) return {ok:false,message:'This goal is not running.'};
        const {invocation,thread,request:requestId} = request;
        if (typeof invocation!=='string' || typeof thread!=='string' || (typeof requestId!=='string' && typeof requestId!=='number'))
          return {ok:false,message:'No worker request was named.'};
        const found = pendingRequestDirectory(state,intake.id,invocation,thread,requestId,options.active?.(admission.runId));
        if (!found) return {ok:false,message:'That request is no longer waiting: the worker, its terminal or the deadline already answered it, or the worker stopped.'};
        if (request.kind==='approve' && found.declineOnly) return {ok:false,message:'This request can only be declined here; answer it in the worker terminal instead.'};
        const {recordWorkerApproval}=await import('./superagent-actions.ts');
        const run=temporalWorkflowUrl(process.env.HERDR_TEMPORAL_UI??'http://localhost:8233',admission.namespace,admission.workflowId,admission.runId);
        const key=workerApprovalWatchKey(run,invocation,thread,requestId);
        const decision = request.kind==='approve' ? 'accept' : 'decline';
        if (!writeApprovalAnswer(found.directory,{invocation,thread,requestId,decision,by:'dashboard'},found.deadline))
          return {ok:false,message:'This request was already answered or its deadline passed.'};
        recordWorkerApproval(state,intake.id,key,request.kind);
        return {ok:true,message:(request.kind==='approve'?'Approval':'Decline')+' sent; the worker applies it within seconds.'};
      }
      case 'open': {
        const {openGoalWorkers} = await import('./herdr-view.ts');
        const result = await openGoalWorkers(store,intake.id);
        return {ok:result.terminals.length>0,message:result.terminals.length?'The worker terminal is open in Herdr.':result.message??'No worker is running.'};
      }
    }
    return {ok:false,message:'Unknown action.'};
  } catch (error) {
    options.onError?.(error);
    return {ok:false,message:error instanceof Error ? error.message.slice(0,300) : 'The action failed.'};
  } finally {store.close();}
}
