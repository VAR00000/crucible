import {readFileSync} from 'node:fs';
import {setTimeout} from 'node:timers/promises';
import type {FactoryStore} from '../store.ts';
import {openNativeFactory,type NativeBinding,type NativeTool} from './native-tools.ts';
import type {SessionModels} from '../agents/native-model.ts';
import type {NativeHelperHooks,NativeDelegationEvent} from '../agents/native-helpers.ts';
import {relayDelegationReports,jobActivity,jobActivitySignature} from '../work/workflow-reports.ts';
import {nativeDelegationSystemMessage} from '../guard/native-delegation-policy.ts';
import {refreshNativeInstructions,type SessionAgents,type SessionTasks} from './native-instruction-refresh.ts';
import {wakeCopilotReports,observeCopilotReport,reconcileCopilotReports,type CopilotReportSession} from '../agents/copilot-reports.ts';
import {GlassboxReviewLedger,recoverGlassboxCompletions} from '../checks/glassbox-review.ts';
import {join as pathJoin} from 'node:path';
import {collectTemporalWorkflowReports,collectRunnerApprovalReports,finalReviewSummary,type TemporalReportReader} from '../work/temporal-workflow-reports.ts';
import {nativeForegroundMeter} from './native-foreground-cost.ts';
import {drainCopilotInbox,foregroundSendInbox} from '../superagent/copilot-chat.ts';

type Log=(message:string,options:{level:'info'|'warning'})=>Promise<unknown>;
interface NativeSession extends CopilotReportSession {
  sessionId:string;log:Log;rpc?:{model:SessionModels;agent?:SessionAgents;tasks?:SessionTasks};
  on?:(handler:(event:NativeDelegationEvent)=>void)=>()=>void;
}

export async function relayTemporalGoalReports(store:FactoryStore,id:string,seen:Map<string,string>,log:Log,eligible:()=>boolean,read?:TemporalReportReader):Promise<void>{
  if(store.intake(id).native){
    if(!eligible())return;
    for(const report of await collectTemporalWorkflowReports(store,id,seen,read)){
      if(!eligible())return;
      await log(report.message,{level:report.level});seen.set(report.key,report.signature);
    }
    return;
  }
  const admission=store.intake(id).temporalAdmission;
  if(admission?.workflowType!=='goalWorkflow'||!admission.runId||!eligible())return;
  const prefix=JSON.stringify(['temporal-report',id,admission.runId]);
  const terminal=prefix+'final';
  if(seen.has(terminal))return;
  const {inspectTemporalGoalReceipts}=await import('../work/temporal-assignment-status.ts');
  const snapshot=await inspectTemporalGoalReceipts(store,id,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233').catch(()=>undefined);
  if(!snapshot||snapshot.runId!==admission.runId)return;
  const pending=snapshot.receipts.filter(receipt=>!seen.has(prefix+JSON.stringify(receipt.key)));
  for(const receipt of pending.slice(0,8)){
    if(!eligible())return;
    const name=receipt.key.replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,120);
    await log(`Temporal outcome · ${name} — ${receipt.status}.`,{level:receipt.status==='Blocked'?'warning':'info'});
    seen.set(prefix+JSON.stringify(receipt.key),'reported');
  }
  if(pending.length>8||snapshot.status==='RUNNING'||!eligible())return;
  const negative=snapshot.status!=='COMPLETED'||snapshot.aggregate===false||snapshot.receipts.some(receipt=>receipt.status==='Blocked');
  const summary=finalReviewSummary(snapshot);
  await log(`Temporal goal · ${snapshot.status}.${summary}`,{level:negative?'warning':'info'});
  seen.set(terminal,'reported');
}

export async function relayWorkerReports(store:FactoryStore,id:string,seen:Map<string,string>,log:Log,glassboxDatabase?:string):Promise<void>{
  const intake=store.intake(id);
  await relayDelegationReports(intake.native,seen,log);
  const receipt=intake.native?.receipt;
  if(receipt?.error&&receipt.input===intake.native?.input?.id&&seen.get('answer:'+id)!==JSON.stringify(receipt)){
    await log(`Orchestrator: the saved reply could not be applied: ${receipt.error}. The human request remains retained.`,{level:'warning'});
    seen.set('answer:'+id,JSON.stringify(receipt));
  }
  for(const job of store.conversationAssignments(intake)){
    const coordination=intake.coordination?.job===job.id?intake.coordination.reason:job.coordinationRequest?.reason;
    const reason=job.waiting?.reason??job.feedback?.[0]??'';
    const signature=jobActivitySignature(job,reason,coordination),previous=seen.get(job.id);
    if(previous===signature)continue;
    const name=(job.effect==='result'?'Contributor ':'Developer ')+job.id.slice(0,8);
    if(coordination)await log(`${name} → Orchestrator: ${coordination}. Coordination stays inside the delegated goal.`,{level:'info'});
    else if(job.phase==='Waiting'&&job.waitingFor==='contributions')
      await log(`${name} → Orchestrator: waiting for ${job.contributions?.length??0} assigned contributions. Next: collect their evidence and assemble the complete outcome.`,{level:'info'});
    else if(job.phase==='Contributed')
      await log(`${name} → Orchestrator: Contributed ${job.candidate}. Independent evidence: ${job.verification?.directory}. Next: owner ${job.assignment?.parent} assembles and verifies the combined candidate.`,{level:'info'});
    else if(job.phase==='Waiting')await log(`${name} → Orchestrator: ${reason}. ${job.waiting?.kind==='requirements'
      ?'The requirements need clarification; reply in this Orchestrator conversation.'
      :'The Orchestrator retains the problem and recovery. Worker terminals are watch-only; reply here if you want to steer.'}`,{level:job.waiting?.kind==='requirements'?'warning':'info'});
    else if(job.phase==='Working'&&(previous?.includes('"Waiting"')||job.recovery?.lastEvent==='quality-diagnosis-required'))
      await log(`Orchestrator → ${name}: diagnose and repair the reported problem within the delegated goal. ${reason}`,{level:'info'});
    else if(job.phase==='Completed'&&job.result)
      await log(`${name} → Orchestrator: Completed. ${job.result.summary} Result: ${job.result.fingerprint}. Independent evidence: ${job.verification?.directory}.`,{level:'info'});
    else if(['Delivered','Cancelled','Paused'].includes(job.phase))
      await log(`${name} → Orchestrator: ${job.phase}${job.deliveredCommit?' at '+job.deliveredCommit:''}.`,{level:'info'});
    else {const activity=jobActivity(job);if(activity)await log(activity,{level:'info'});}
    seen.set(job.id,signature);
  }
  if(glassboxDatabase){
    const ledger=new GlassboxReviewLedger(glassboxDatabase);
    try{for(const {record,revision} of ledger.pending(id)){
      const key=`glassbox:${record.id}:${revision.revision}`;if(seen.get(key)===revision.signature)continue;
      await log(`Orchestrator: Glassbox review ${record.glassboxId} revision ${revision.revision} completed at ${record.url}. Snapshot ${record.snapshotId}; comparison ${record.mode} ${record.base} → ${record.head}. Submitted comments: ${JSON.stringify(revision.comments)}. Reconcile each comment against current code before routing it.`,{level:'info'});
      seen.set(key,revision.signature);
    }}finally{ledger.close();}
  }
}

type ForegroundHooks=Omit<NativeHelperHooks,'onAgentStop'>&{
  onUserPromptSubmitted:(input:{cwd:string;prompt:string;agentId?:string},invocation:{sessionId:string})=>unknown;
  onAgentStop:(input:{stopReason?:string;agentId?:string})=>unknown;
};

export async function observeFactory(connect:(config:{tools:NativeTool[];hooks:ForegroundHooks;systemMessage:ReturnType<typeof nativeDelegationSystemMessage>})=>Promise<NativeSession>,filename:string):Promise<void>{
  let session:Awaited<ReturnType<typeof connect>>|undefined;
  const factory=openNativeFactory(filename,()=>session?.rpc?.model),initial=factory.binding(),store=factory.store;
  const meter=nativeForegroundMeter(factory,filename);
  const seen=new Map<string,string>();
  const pending:NativeDelegationEvent[]=[];
  let observationError:string|undefined;
  let idle=false,idleGeneration=0,checkedGeneration=0;
  const retainEvents=()=>{
    while(pending.length){
      observeCopilotReport(store,factory.binding().intake,pending[0]!,initial.token);
      factory.observeDelegation(pending[0]!);pending.shift();
    }
    observationError=undefined;
  };
  let unsubscribe:(()=>void)|undefined;
  const join=async()=>{
    idle=false;
    let observedEvent=false;
    const connectedSession=factory.binding().session,instructions=factory.instructions(connectedSession);
    const hooks:ForegroundHooks={...factory.hooks,
      onUserPromptSubmitted:(input,invocation)=>meter.submit({...input,sessionId:invocation.sessionId}),
      onAgentStop:input=>meter.stop(input.stopReason??'end_turn',input.agentId)};
    unsubscribe?.();session=await connect({tools:factory.tools,hooks,systemMessage:nativeDelegationSystemMessage(instructions,()=>factory.instructions(connectedSession))});
    const joinedSession=session.sessionId;
    unsubscribe=session.on?.(event=>{
      observedEvent=true;
      if(event.type==='session.idle'&&!event.agentId){idle=true;idleGeneration++;}
      if((['user.message','assistant.turn_start'].includes(event.type)&&!event.agentId)||event.type==='subagent.started'){idle=false;idleGeneration++;}
      if(!['session.idle','session.error','assistant.turn_start','assistant.turn_end','user.message','system.message','tool.execution_start','tool.execution_progress','tool.execution_complete','subagent.started','subagent.completed','subagent.failed','assistant.message','skill.invoked'].includes(event.type))return;
      pending.push(event.type==='system.message'?{...event,sessionId:joinedSession}:event);
      try{retainEvents();}catch(error){observationError=String(error);}
    });
    await reconcileCopilotReports(store,factory.binding().intake,session,initial.token);
    const generation=idleGeneration;
    // Empty descendant inventory is only a cold bootstrap fallback. It cannot
    // override observed root activity or promote a child event to root idle.
    if(!idle&&!observedEvent&&session.rpc?.tasks){
      const tasks=await session.rpc.tasks.list();
      if(!observedEvent&&generation===idleGeneration&&!tasks.tasks.some(task=>!['idle','completed','failed','cancelled'].includes(task.status))){idle=true;idleGeneration++;}
    }
  };
  // `crucible send` messages for this foreground arrive as the human's own input (#786). They have their own timer, so a
  // long pass of the report loop below never delays them past the sender's wait.
  let draining=false;
  const sends=setInterval(()=>{
    const current=session;
    if(draining||!current?.send)return;
    draining=true;
    let inbox:string;
    try{inbox=foregroundSendInbox(initial.state,factory.binding().intake);}catch{draining=false;return;}
    drainCopilotInbox(inbox,request=>current.send!({prompt:request.text,mode:'enqueue',clientTurnId:request.id}))
      .catch(()=>{/* A request stays in the inbox for the next pass. */}).finally(()=>{draining=false;});
  },500);
  try{
    await join();
    while(true){
      const binding=JSON.parse(readFileSync(filename,'utf8')) as NativeBinding,intake=store.intake(binding.intake);
      if(binding.token!==initial.token||intake.native?.owner?.token!==initial.token)return;
      if(session!.sessionId!==binding.session)await join();
      if(idle&&idleGeneration!==checkedGeneration&&!pending.length){
        const generation=idleGeneration;checkedGeneration=generation;
        const priorReport=intake.native?.workflowReports?.pending;
        if(priorReport&&priorReport.owner!==initial.token){
          try{await reconcileCopilotReports(store,intake.id,session!,initial.token);}
          catch(error){await session!.log(`Orchestrator: prior workflow report reconciliation remains unfinished: ${String(error)}`,{level:'warning'});}
        }
        try{
          const refreshed=await refreshNativeInstructions(store,filename,binding,session!.rpc,()=>idle&&idleGeneration===generation&&!pending.length);
          if(refreshed==='activity')
            await session!.log('Orchestrator: guidance definition refreshed while new activity arrived. Its use by that activity is unverified; the next eligible native context must confirm the loaded revision.',{level:'warning'});
          else if(refreshed==='supplied')
            await session!.log('Orchestrator: updated guidance supplied at the idle checkpoint. The next native context must confirm the loaded revision.',{level:'info'});
        }catch(error){await session!.log(`Orchestrator: guidance refresh remains unfinished: ${String(error)}. It can retry at the next idle checkpoint.`,{level:'warning'});}
      }
      try{retainEvents();}catch(error){observationError=String(error);}
      if(observationError&&seen.get('delegation-error')!==observationError){
        await session!.log(`Orchestrator: delegate evidence could not be retained: ${observationError}. The observed events remain queued for retry.`,{level:'warning'});
        seen.set('delegation-error',observationError);
      }
      if(!observationError)seen.delete('delegation-error');
      await relayWorkerReports(store,intake.id,seen,(message,options)=>session!.log(message,options));
      if(!observationError&&idle&&!pending.length){
        const database=pathJoin(initial.state,'factory.sqlite');await recoverGlassboxCompletions(database);
        const ledger=new GlassboxReviewLedger(database);
        let extra:{key:string;payload:unknown;signature:string;event?:string}[]=[];
        try{extra=ledger.pending(intake.id).map(({record,revision})=>({key:`glassbox:${record.id}:${revision.revision}`,
          signature:revision.signature,payload:{reviewId:record.glassboxId,reviewUrl:record.url,revision:revision.revision,
           mode:record.mode,base:record.base,head:record.head,snapshotId:record.snapshotId,job:record.job,comments:revision.comments}}));}
        finally{ledger.close();}
        const reportSeen=new Map(Object.entries(store.intake(intake.id).native?.workflowReports?.seen??{}));
        extra.push(...collectRunnerApprovalReports(store,intake.id,reportSeen),
          ...(await collectTemporalWorkflowReports(store,intake.id,reportSeen)).filter(report=>!report.payload.check));
        await wakeCopilotReports(store,intake.id,session!,()=>{
          const current=factory.context().intake;
          return idle&&!pending.length&&current.id===intake.id&&!current.native?.owner?.retiring;
        },extra,meter.report);
      }
      await setTimeout(1000);
    }
  }finally{clearInterval(sends);unsubscribe?.();factory.close();}
}
