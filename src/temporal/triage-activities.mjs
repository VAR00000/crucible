// The Orchestrator's triage of a stopped ticket: building its turn and the independent ruling review, reading
// their answers, and the ticket's decision records (kept with its findings ledger across reruns).
import {existsSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {isAbsolute,join,relative,resolve} from 'node:path';
import {architectureRules} from '../architecture.ts';
import {backendIntakeCommand} from '../backend-command.ts';
import {CLI_BACKENDS,modelFamily,readTriageAutoApply,triageBindings} from '../backend-config.ts';
import {applyBackendRebind} from '../backend-rebind.ts';
import {isRuling,ledgerText,revokeRuling,rulingsView,upsertDecision} from '../findings-ledger.ts';
import {GitDelivery} from '../git.ts';
import {machineLeasesEnabled} from '../machine-lease-settings.ts';
import {judgeRulingReview,parseTriageDecision,rulingReviewPrompt,settleTriage,triagePrompt} from '../orchestrator-triage.ts';
import {finalReviewVerdict,RoleFormatError,roleResult} from '../role-result.ts';
import {FactoryStore} from '../store.ts';
import {commentTicketDecision,createRemainderTicket} from '../tickets.ts';
import {invocationTimeouts} from '../timeouts.ts';
import {readFindingsLedger,updateFindingsLedger} from './ledger-store.mjs';

const read=(path,limit)=>{try{return readFileSync(path,'utf8').slice(0,limit);}catch{return '';}};
const requirementLimit=8*1024*1024;
const requirementFailure=(source,error)=>new Error(`Cannot read requirement source "${source}": ${error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
  ?'exceeds the 8 MiB output limit':error.message}`);

function diskRequirement(source,path,optional=false){
  try{
    const info=statSync(path);
    if(!info.isFile())throw Error('is not a file');
    if(info.size>requirementLimit)throw Error('exceeds the 8 MiB output limit');
    const data=readFileSync(path);
    if(data.length>requirementLimit)throw Error('exceeds the 8 MiB output limit');
    return [{source,text:data.toString('utf8')}];
  }catch(error){
    if(optional&&error.code==='ENOENT')return [];
    throw requirementFailure(source,error);
  }
}

/** ARCHITECTURE.md, the ADRs and the house rules of the ticket's worktree, bounded. */
function architectureText(cwd,project){
  const parts=[],adr=join(cwd,'docs','adr');
  if(existsSync(join(cwd,'ARCHITECTURE.md')))parts.push('ARCHITECTURE.md:\n'+read(join(cwd,'ARCHITECTURE.md'),4000));
  try{for(const name of readdirSync(adr).filter(name=>/\.md$/i.test(name)).sort())parts.push(`docs/adr/${name}:\n`+read(join(adr,name),1500));}catch{/* No ADRs. */}
  for(const path of architectureRules(project))parts.push(`House rules ${path}:\n`+read(path,1500));
  return parts.join('\n\n').slice(0,8000)||undefined;
}

async function projectRequirements(cwd,project,base){
  const configured=project.architecture?.rules, rules=configured??'.factory/architecture.md';
  const contract=resolve(cwd,rules),local=relative(cwd,contract).replaceAll('\\','/');
  const inProject=local&&!isAbsolute(local)&&local!=='..'&&!local.startsWith('../');
  const names=['ARCHITECTURE.md','CONTEXT.md',...(inProject?[local]:[]),'docs/adr'];
  if(base){
    const git=new GitDelivery();
    const pinned=async(source,...args)=>{
      try{return await git.command(cwd,...args);}
      catch(error){throw requirementFailure(source,error);}
    };
    const files=(await pinned('pinned source list','--literal-pathspecs','ls-tree','-r','--name-only','-z',base,'--',...names)).split('\0').filter(Boolean);
    if(configured&&(!inProject||!files.includes(local)))
      throw requirementFailure(configured,Error('file is absent from the pinned tree'));
    const sources=files.filter(source=>names.includes(source)||source.startsWith('docs/adr/')&&/\.md$/i.test(source));
    const requirements=[];
    for(const source of sources)requirements.push({source,text:await pinned(source,'show',`${base}:${source}`)});
    return requirements;
  }
  const adr=join(cwd,'docs','adr');
  let decisions=[];
  try{decisions=readdirSync(adr,{withFileTypes:true}).filter(entry=>entry.isFile()&&/\.md$/i.test(entry.name)).map(entry=>`docs/adr/${entry.name}`).sort();}
  catch(error){if(error.code!=='ENOENT')throw requirementFailure('docs/adr',error);}
  return [...names.slice(0,-1).flatMap(source=>diskRequirement(source,join(cwd,source),!configured||source!==local)),
    ...decisions.flatMap(source=>diskRequirement(source,join(cwd,source))),...(inProject?[]:diskRequirement(rules,contract))];
}

/** A read-only turn on the triage or ruling-review backend (falling back to the orchestrator and verifier), built like a planning turn. */
function roleTurn(team,owner,role,prompt,request,bounded){
  const configuration=team.backend?.configuration;
  if(!configuration)return {finding:`No configured ${role} backend`};
  const bound={...configuration,roles:{...configuration.roles,orchestrator:triageBindings(configuration)[role]}};
  let command;
  try{command=backendIntakeCommand(bound,team.backend.commands??{})({id:'triage',messages:[],notes:'',sources:[],instructions:owner.instructions},team.project);}
  catch(error){return {finding:String(error?.message??error)};}
  const evidence=owner.directory&&existsSync(owner.directory)?[owner.directory]:[];
  const mvpSources=command.mvpReadSources?{
    mvpReadSources:{directories:[team.project.repo,...evidence],files:command.mvpReadSources.files},
    mvpGit:owner.mvpGit??(owner.routineApproval?.workspace&&{
      branch:owner.routineApproval.workspace.branch,base:owner.routineApproval.workspace.base}),
  }:{};
  if(evidence.length&&command.backend.cli!=='codex')command.args.push('--add-dir',...evidence);
  return {invocation:{...command,stdin:prompt,id:request.id,directory:request.directory,cwd:owner.cwd,
    ...mvpSources,
    ...(bounded?{decisionRole:role}:{}),
    modelObservation:1,timeoutMs:invocationTimeouts(team.project).verifier||30*60_000}};
}

// A remainder claim without its decision text is not a decision.
const orchestratorDecisions=ledger=>(ledger.decisions??[]).filter(record=>record.by==='orchestrator'&&record.text).length;

/** The triage turn with the Orchestrator's configured backend, and the context it decides on (ledger and decision count from the ticket). */
export async function prepareOrchestratorTriage(request){
  const {team,owner,location}=request,project=team.project,ledger=readFindingsLedger(location);
  const previous=request.bounded?request.context:undefined;
  const priorRules=()=>ledger.entries.filter(entry=>isRuling(entry)&&entry.class.toLowerCase()===request.recurringClass?.toLowerCase()).map(entry=>
      ledger.decisions?.find(record=>record.id===entry.decision&&record.status==='active')?.text??entry.summary);
  const context=previous?{...previous,previousError:request.previousError,previousAnswer:request.previousAnswer}
    :{stop:request.stop,reason:request.reason,brief:{outcome:team.outcome,acceptance:team.acceptance},
    ledger:request.ledger??ledgerText(ledger,request.bounded?request.recurringClass:undefined),verdicts:request.verdicts,
    ...(request.checkTail?{checkTail:request.checkTail}:{}),...(request.recurringClass?{recurringClass:request.recurringClass}:{}),
    ...(request.checkSetup?{checkSetup:true}:{}),
    ...(request.bounded?{bounded:true,
      ...(request.afterRuling?{afterRuling:true,priorRules:priorRules()}:{}),
      ...(request.contradiction?{contradiction:request.contradiction}:{})}
      :{architecture:architectureText(owner.cwd,project)}),
    autonomy:request.autonomy??project.autonomy??'conservative',rulings:orchestratorDecisions(ledger)};
  if(request.bounded&&!previous){
    try{
      context.autoApply=readTriageAutoApply(process.env.LOCALAPPDATA,project.triage);
      context.requirements=await projectRequirements(owner.cwd,project,request.base);
    }
    catch(error){return {finding:String(error.message),context};}
  }
  const turn=roleTurn(team,owner,'triage',triagePrompt(context),request,context.bounded);
  return {...turn,context};
}

/** The independent review of a proposed ruling on the Verifier's configured backend and model. */
export async function prepareRulingReview(request){
  const turn=roleTurn(request.team,request.owner,'rulingReview',rulingReviewPrompt(request.context,request.ruling),request,request.context.bounded);
  if(request.context.bounded)return turn;
  const configuration=request.team.backend?.configuration;
  // Keep the earlier activity contract for pre-patch histories.
  const bindings=configuration&&triageBindings(configuration);
  const independent=!!bindings&&modelFamily(bindings.triage)!==modelFamily(bindings.rulingReview);
  return {...turn,independent};
}

/** Use only provider evidence tied to the completed invocation, including a retained rebinding. */
export function observedRulingModel(invocation){
  return decisionEvidence(invocation)?.model;
}

function decisionEvidence(invocation,review=false){
  try{
    const spec=applyBackendRebind(invocation),{directory,id}=spec;
    const launch=JSON.parse(readFileSync(join(directory,'native-session.json'),'utf8'));
    if(launch.id!==id||!CLI_BACKENDS.includes(launch.provider)||launch.provider!==(spec.backend?.cli??(spec.nativeCopilot?'copilot':undefined))||
      typeof launch.session!=='string')return;
    const evidence=launch.provider==='codex'?codexDecision(directory,id,launch.session,review)
      :launch.provider==='copilot'?copilotDecision(directory,review)
      :claudeDecision(directory,id,launch.session,review);
    const model=evidence?.model;
    if(typeof model==='string'&&model.trim()){
      const observed=model.trim().replace(/^(?:openai|anthropic)[/:]/i,'');
      const cli=/^(gpt|o[0-9])/i.test(observed)?'codex':/^(claude[-_]|opus|sonnet|haiku|fable)/i.test(observed)?'claude':launch.provider;
      if(observed)return {...evidence,model:modelFamily({cli,model:observed})};
    }
  }catch{/* Unknown execution identity cannot clear a ruling. */}
}

const journal=directory=>readFileSync(join(directory,'stdout.log'),'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)).filter(event=>!event.agentId);
const assistantMessages=events=>events.filter(event=>event.type==='assistant.message');
const content=event=>typeof event?.data?.content==='string'?event.data.content.trim():'';
const hasOtherAnswer=events=>events.some(event=>content(event)&&(!event.data.toolRequests?.length||/(?<!\\)"verdict"\s*:/.test(content(event))));

function claudeDecision(directory,id,session,review){
  const receipt=JSON.parse(readFileSync(join(directory,'claude-completion.json'),'utf8'));
  if(receipt.version!==1||receipt.provider!=='claude'||receipt.id!==id||receipt.session!==session)return;
  if(!review)return {model:receipt.model};
  const events=journal(directory),start=events.findLastIndex(event=>event.type==='session.start'&&event.provider==='claude');
  const messages=assistantMessages(events.slice(start+1));
  const final=messages.pop();
  if(final?.provider!=='claude'||final.final!==true||final.data?.toolRequests?.length)return;
  const model=receipt.model;
  if(events[start]?.data?.model&&events[start].data.model!==model||
    [...messages,final].some(event=>event.data?.model&&event.data.model!==model))return;
  // Claude's worker publishes the terminal result after the streamed assistant message it repeats.
  if(content(messages.at(-1))===content(final)&&!messages.at(-1)?.data.toolRequests?.length)messages.pop();
  if(hasOtherAnswer(messages))return;
  return {model,verdict:finalReviewVerdict(content(final))};
}

function codexDecision(directory,id,session,review){
  const checkpoint=JSON.parse(readFileSync(join(directory,'native-checkpoint.json'),'utf8'));
  const receipt=JSON.parse(readFileSync(join(directory,'native-receipts.json'),'utf8'));
  if(checkpoint.id!==id||checkpoint.provider!=='codex'||checkpoint.session!==session||!isAbsolute(checkpoint.path)||
    receipt.thread!==session||typeof receipt.turn!=='string'||!receipt.turn)return;
  const rows=readFileSync(checkpoint.path,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  if(rows[0]?.type!=='session_meta'||rows[0].payload?.id!==session)return;
  const models=new Set(rows.filter(row=>row.type==='turn_context'&&row.payload?.turn_id===receipt.turn).map(row=>row.payload.model));
  if(models.size!==1)return;
  const model=[...models][0];
  if(!review)return {model};
  const [final,...other]=assistantMessages(journal(directory)).reverse();
  if(other.length||final?.provider!=='codex'||final.threadId!==session||final.turnId!==receipt.turn||final.data?.toolRequests?.length)return;
  const messages=final.data?.reviewMessages;
  if(!Array.isArray(messages)||messages.length!==1||messages[0]!==final.data.content)return;
  return {model,verdict:finalReviewVerdict(content(final))};
}

function copilotDecision(directory,review){
  const events=journal(directory);
  const end=events.findLastIndex(event=>event.type==='assistant.turn_end');
  const turn=events[end]?.data?.turnId;
  if(typeof turn!=='string'||!turn||events[end].data.aborted||events.slice(end+1).some(event=>
    ['assistant.turn_start','assistant.message'].includes(event.type)))return;
  const start=events.findLastIndex(event=>event.type==='assistant.turn_start'&&event.data?.turnId===turn);
  const messages=assistantMessages(events.slice(start+1,end));
  const final=messages.pop();
  if(!content(final)||final.data?.turnId!==turn||final.data.toolRequests?.length)return;
  const usage=events.filter(event=>event.type==='session.usage_record'&&event.data?.turnId===turn);
  const models=new Set(usage.map(event=>event.data.usage?.model));
  if(models.size!==1||events.slice(start+1,end).some(event=>event.type==='session.model_change'))return;
  const model=[...models][0];
  if(!review)return {model};
  if(hasOtherAnswer(messages))return;
  return {model,verdict:finalReviewVerdict(content(final))};
}

/** The last JSON object of a role's answer that has `field`. */
function answer(directory,field){
  let raw;
  try{raw=roleResult(directory);}catch{/* A print-mode line follows. */}
  if(!raw||!(field in raw))for(const line of read(join(directory,'stdout.log'),2_000_000).split(/\r?\n/)){
    try{const value=JSON.parse(line);if(value&&typeof value==='object'&&field in value)raw=value;}catch{/* Not JSON. */}
  }
  return raw&&field in raw?raw:undefined;
}

/** The decision the runtime may apply, after validation; a ruling still goes to the reviewer. */
export async function readOrchestratorTriage(directory,context){
  let raw;
  try{raw=context.bounded?roleResult(directory,'decision'):answer(directory,'decision');}
  catch(error){
    if(error instanceof RoleFormatError)return {kind:'invalid',finding:error.message,...(error.reply?{previousAnswer:error.reply.slice(0,10_000)}:{})};
  }
  if(!raw)return {kind:'invalid',finding:'The Orchestrator returned no decision'};
  const decision=settleTriage(parseTriageDecision(raw,context.bounded===true),context);
  return decision.kind==='invalid'&&context.bounded?{...decision,previousAnswer:JSON.stringify(raw).slice(0,10_000)}:decision;
}

/** The reviewer's answer as the runtime checked it: citations verbatim, every case of the class decided. */
export async function readRulingReview(directory,context,independent=true,execution){
  if(!context.bounded)return judgeRulingReview(directory?answer(directory,'verdict'):undefined,context,{independent});
  const proposer=execution&&observedRulingModel(execution.proposed);
  const evidence=directory&&execution?.reviewed?.directory===directory?decisionEvidence(execution.reviewed,true):undefined;
  const reviewer=evidence?.model;
  return judgeRulingReview(evidence?.verdict,context,{independent:!!proposer&&!!reviewer&&proposer!==reviewer,
    ruling:execution?.ruling,models:{proposer,reviewer}});
}

/** The ticket's decision records. */
export async function readTicketDecisions(location){
  return readFindingsLedger(location).decisions??[];
}

/** Records one decision by id (a retry adds nothing) and comments it on the ticket once. */
export async function recordTicketDecision(location,record){
  let current;
  await updateFindingsLedger(location,ledger=>{const next=upsertDecision(ledger,record);current=next.decisions.find(item=>item.id===record.id);return {ledger:next,view:undefined};});
  if(!current.commented){
    const store=new FactoryStore(location.state);
    try{
      const done=await commentTicketDecision(store,location.intake,location.key,[`Crucible decision ${record.id} (${record.by}): ${record.title}`,record.text,
        ...(record.review?[`Independent review: ${record.review.verdict}${record.review.objection?`: ${record.review.objection}`:''}.`]:[])].join('\n\n'));
      if(done.commented)await updateFindingsLedger(location,ledger=>({ledger:upsertDecision(ledger,{...current,commented:true}),view:undefined}));
    }finally{store.close();}
  }
  return readTicketDecisions(location);
}

/**
 * Binds a split's remainder to a ticket at most once, keyed by the decision id: claimed before the tracker is called, so a
 * lost acknowledgement never files it twice. `unconfirmed` means a claim exists without a confirmed ticket.
 */
export async function bindSplitRemainder(location,{decision,remainder}){
  let claimed;
  await updateFindingsLedger(location,ledger=>{
    const known=(ledger.decisions??[]).find(item=>item.id===decision);
    claimed=known?.remainder;
    if(claimed)return {ledger,view:undefined};
    return {ledger:upsertDecision(ledger,{id:decision,kind:'split',title:'',text:'',by:'orchestrator',at:new Date().toISOString(),status:'revoked',
      remainder:{...remainder,pending:true}}),view:undefined};
  });
  if(claimed?.url)return {url:claimed.url};
  if(claimed?.local)return {local:true};
  if(claimed?.pending)return {unconfirmed:'An earlier attempt to file the remainder was not confirmed; it is not filed again'};
  const store=new FactoryStore(location.state);
  let filed;
  try{filed=await createRemainderTicket(store,location.intake,location.key,decision,remainder);}finally{store.close();}
  if('failed' in filed)return {unconfirmed:filed.failed};
  await updateFindingsLedger(location,ledger=>{
    const known=(ledger.decisions??[]).find(item=>item.id===decision);
    return {ledger:upsertDecision(ledger,{...known,remainder:{...remainder,...('url' in filed?{url:filed.url}:{local:true})}}),view:undefined};
  });
  return 'url' in filed?{url:filed.url}:{local:true};
}

/** Withdraws a decision: its rulings settle nothing, its class counts again. */
export async function revokeTicketDecision(location,decision){
  const view=await updateFindingsLedger(location,ledger=>{const next=revokeRuling(ledger,decision,new Date().toISOString());return {ledger:next,view:rulingsView(next)};});
  return {view,decisions:await readTicketDecisions(location)};
}

/** Admits one invocation at its start against the project's parallelism and the machine. */
export async function acquireDispatchSlot(invocation,owner,workflowId,wait){
  return acquireDispatchSlotWithSample(invocation,owner,workflowId,wait);
}

export async function acquireDispatchSlotWithSample(invocation,owner,workflowId,wait,sample){
  const {admitDispatch,dispatchTicket}=await import('./dispatch-slots.mjs');
  const {Context}=await import('@temporalio/activity');
  let parallelism;
  try{
    const state=process.env.HERDR_TEMPORAL_FACTORY_STATE;
    if(state){const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      try{parallelism=store.projects().find(project=>invocation.cwd.toLowerCase().startsWith(project.repo.toLowerCase()))?.parallelism;}finally{store.close();}}
  }catch{/* Auto. */}
  let client;try{client=Context.current().client;}catch{/* Outside a worker. */}
  const stale=client?async other=>{
    try{const {status}=await client.workflow.getHandle(other.slice(0,other.lastIndexOf('/'))).describe();return status.name!=='RUNNING';}catch{return false;}
  }:undefined;
  const acquire=async()=>{
    try{return await admitDispatch({repo:invocation.cwd,owner,kind:invocation.checkName!==undefined||invocation.checkTier?'local':'agent',
      ticket:dispatchTicket(workflowId),parallelism,stale,sample:sample?.()});
    }catch{
      if(!machineLeasesEnabled())return {admitted:true};
      // Some direct invocations have no repository slot store. The native wrapper still takes a machine reservation.
      const {MachineLeases}=await import('../machine-leases.ts');
      const {leaseAdmissionBlocker}=await import('../parallelism.ts');
      const reason=leaseAdmissionBlocker(new MachineLeases().load());
      return reason?{admitted:false,reason:'queued: '+reason}:{admitted:true};
    }
  };
  if(!wait)return acquire();
  const {waitForActivityAdmission}=await import('./goal-admission.ts');
  await waitForActivityAdmission(async()=> (await acquire()).admitted);
  return {admitted:true};
}

export async function releaseDispatchSlot(invocation,owner){
  const {releaseDispatch}=await import('./dispatch-slots.mjs');
  try{await releaseDispatch({repo:invocation.cwd,owner});}catch{/* Nothing was held. */}
}
