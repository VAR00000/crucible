// The Orchestrator's triage of a stopped ticket: building its turn and the independent ruling review, reading
// their answers, and the ticket's decision records (kept with its findings ledger across reruns).
import {existsSync,readFileSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute,join,relative,resolve} from 'node:path';
import {ApplicationFailure} from '@temporalio/activity';
import {architectureRules} from '../checks/architecture.ts';
import {CLI_BACKENDS,modelFamily,triageBindings} from '../agents/backend-config.ts';
import {applyBackendRebind} from '../agents/backend-rebind.ts';
import {isRuling,ledgerForRun,ledgerText,revokeRuling,rulingsView,upsertDecision} from '../checks/findings-ledger.ts';
import {briefCaseList} from '../checks/closed-cases.ts';
import {GitDelivery} from '../project/git.ts';
import {judgeRulingReview,parseTriageDecision,refusedProposalQuestion,rulingReviewPrompt,settleTriage,triagePrompt} from '../checks/orchestrator-triage.ts';
import {finalReviewVerdict,RoleFormatError,roleResult} from '../checks/role-result.ts';
import {FactoryStore} from '../store.ts';
import {commentTicketDecision,createRemainderTicket} from '../work/tickets.ts';
import {readFindingsLedger,updateFindingsLedger} from './ledger-store.mjs';
import {roleTurn} from './decision-role-turn.ts';
import {remoteWriterFallbackFile} from '../agents/remote-writer.ts';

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

// Only decisions with recorded text count toward the Orchestrator's limit.
const orchestratorDecisions=ledger=>(ledger.decisions??[]).filter(record=>record.by==='orchestrator'&&record.text).length;

/** The triage turn with the Orchestrator's configured backend, and the context it decides on (ledger and decision count from the ticket). */
export async function prepareOrchestratorTriage(request){
  const {team,owner,location}=request,project=team.project,history=readFindingsLedger(location),ledger=ledgerForRun(history,location?.decisionRun);
  const previous=request.bounded?request.context:undefined;
  const priorRules=()=>ledger.entries.filter(entry=>isRuling(entry)&&entry.class.toLowerCase()===request.recurringClass?.toLowerCase()).map(entry=>
      ledger.decisions?.find(record=>record.id===entry.decision&&record.status==='active')?.text??entry.summary);
  const context=previous?{...previous,previousError:request.previousError,previousAnswer:request.previousAnswer}
    :{stop:request.stop,reason:request.reason,brief:{outcome:team.outcome,acceptance:team.acceptance},
    caseList:team.caseList===undefined?briefCaseList(team):team.caseList,
    ...(request.requireCaseList?{requireCaseList:true}:{}),
    ledger:request.ledger??ledgerText(ledger,request.bounded?request.recurringClass:undefined),verdicts:request.verdicts,
    ...(request.checkTail?{checkTail:request.checkTail}:{}),...(request.recurringClass?{recurringClass:request.recurringClass}:{}),
    ...(request.checkSetup?{checkSetup:true}:{}),
    ...(request.approach?{approach:true}:{}),
    ...(request.narrowing?{narrowing:request.narrowing}:{}),
    ...(request.narrowingRequest?{narrowingRequest:request.narrowingRequest}:{}),
    ...(request.canNarrow!==undefined?{canNarrow:request.canNarrow}:{}),
    ...(request.bounded?{bounded:true,
      ...(request.afterRuling?{afterRuling:true,priorRules:priorRules()}:{}),
      ...(request.contradiction?{contradiction:request.contradiction}:{})}
      :{architecture:architectureText(owner.cwd,project)}),
    ownerDecides:true,rulings:orchestratorDecisions(history)};
  if(request.bounded&&!previous){
    try{
      context.requirements=await projectRequirements(owner.cwd,project,request.base);
    }
    catch(error){return {finding:String(error.message),context};}
  }
  const turn=roleTurn(team,owner,'triage',triagePrompt(context),request,context.bounded);
  if(turn.invocation&&request.previousError)turn.invocation.purpose={run:request.id,recovery:true};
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
  const decision=settleTriage(parseTriageDecision(raw,context.bounded===true,context.narrowing,context.canNarrow,!!context.narrowingRequest),context);
  if(decision.kind!=='invalid')return decision;
  // The second refusal of a proposal becomes an owner question naming it (#1005).
  const asked=context.bounded?refusedProposalQuestion(raw,decision.finding,context):undefined;
  return asked??(context.bounded?{...decision,previousAnswer:JSON.stringify(raw).slice(0,10_000)}:decision);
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
  return ledgerForRun(readFindingsLedger(location),location.decisionRun).decisions??[];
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

export async function recordTriageDryRun(){
  // Kept only for workflows started before 1.4.3, which still schedule it; the dry run and its report were removed (#970).
}

/** Keeps the decision's lookup start time across attempts and retains a confirmed binding. */
export async function bindSplitRemainder(location,{decision,remainder,requireBoundTicket,retryUnconfirmed}){
  const record=await updateFindingsLedger(location,ledger=>{
    const known=ledger.decisions?.find(item=>item.id===decision);
    if(known)return {ledger,view:known};
    const started={id:decision,kind:'split',title:'',text:'',by:'orchestrator',at:new Date().toISOString(),status:'revoked'};
    return {ledger:upsertDecision(ledger,started),view:started};
  });
  if(record.remainder?.url)return {url:record.remainder.url};
  if(record.remainder?.local&&!requireBoundTicket)return {local:true};
  const store=new FactoryStore(location.state);
  let filed;
  try{filed=await createRemainderTicket(store,location.intake,location.key,decision,remainder,record.at,{requireBoundTicket});}
  finally{store.close();}
  if('failed' in filed){
    if(retryUnconfirmed)throw ApplicationFailure.retryable(filed.failed,'NarrowingFollowUpUnconfirmed');
    return {unconfirmed:filed.failed};
  }
  const bound='url' in filed?{url:filed.url}:{local:true};
  await updateFindingsLedger(location,ledger=>{
    const known=ledger.decisions?.find(item=>item.id===decision)??record;
    return {ledger:upsertDecision(ledger,{...known,remainder:{...remainder,...bound}}),view:undefined};
  });
  return bound;
}

/** Withdraws a decision: its rulings settle nothing, its class counts again. */
export async function revokeTicketDecision(location,decision){
  const view=await updateFindingsLedger(location,ledger=>{const next=revokeRuling(ledger,decision,new Date().toISOString());
    return {ledger:next,view:rulingsView(ledgerForRun(next,location.decisionRun))};});
  return {view,decisions:await readTicketDecisions(location)};
}

/** Admits one invocation at its start against the project's parallelism and the machine. */
// The shared git directory of an invocation's checkout, so linked worktrees share their repository's caps.
// A directory that does not resolve has no repository slot store: it takes the machine-wide admission below,
// as before, rather than failing admission or release on every retry and holding the ticket forever.
async function dispatchRepository(invocation){
  try{
    return realpathSync.native(await new GitDelivery().command(invocation.cwd,'rev-parse','--path-format=absolute','--git-common-dir'));
  }catch{return undefined;}
}

/**
 * Projects registered for one repository share its reservation store, so the tightest cap of any of them applies.
 * A new target needs a new project identity, which leaves several projects on one repository.
 */
export function strictestParallelism(list){
  const caps=list.filter(item=>item&&typeof item==='object');
  if(!caps.length)return list.find(item=>item!==undefined);
  const merged={};
  for(const item of caps)for(const [key,value] of Object.entries(item)){
    if(typeof value==='number')merged[key]=merged[key]===undefined?value:Math.min(merged[key],value);
  }
  return merged;
}

export async function acquireDispatchSlot(invocation,owner,workflowId,wait){
  return acquireDispatchSlotWithSample(invocation,owner,workflowId,wait);
}

// Crucible's own merge of a moved target is a few seconds of Git and no agent. It holds the finished ticket up, so it
// never waits for a place on the machine (#1192).
const ownMerge=workflowId=>/\/reconcile\/[^/]+$/.test(workflowId);

export async function acquireDispatchSlotWithSample(invocation,owner,workflowId,wait,sample){
  if(!invocation.agent&&ownMerge(workflowId))return {admitted:true};
  const {admitDispatch,dispatchTicket}=await import('./dispatch-slots.mjs');
  const {Context}=await import('@temporalio/activity');
  let parallelism;
  const stateRoot=process.env.HERDR_TEMPORAL_FACTORY_STATE;
  const repository=await dispatchRepository(invocation);
  if(repository&&stateRoot&&existsSync(join(stateRoot,'factory.sqlite'))){
    const store=new FactoryStore(join(stateRoot,'factory.sqlite'),{readOnly:true});
    let projects;
    try{projects=store.projects();}finally{store.close();}
    const matches=[];
    for(const project of projects){
      const path=join(project.repo,'.git');
      try{
        if(!existsSync(path))continue;
        const common=statSync(path).isDirectory()?realpathSync.native(path):await dispatchRepository({cwd:project.repo});
        if(common===repository)matches.push(project);
      }catch{/* A moved or broken project checkout cannot own this worktree. */}
    }
    parallelism=strictestParallelism(matches.map(project=>project.parallelism));
  }
  let client;try{client=Context.current().client;}catch{/* Outside a worker. */}
  const workflow=slot=>slot.slice(0,slot.lastIndexOf('/'));
  const stale=client?async other=>{
    // A workflow runs one invocation at a time. An earlier one of its own could not give its place back while the project's folder was gone.
    if(workflow(other)===workflow(owner))return true;
    try{const {status}=await client.workflow.getHandle(workflow(other)).describe();return status.name!=='RUNNING';}catch{return false;}
  }:undefined;
  const acquire=async()=>{
    const request={repo:invocation.cwd,owner,ticket:dispatchTicket(workflowId),parallelism,stale,client:client?.workflow,state:stateRoot};
    const remote=invocation.agent?.role==='developer'&&invocation.remoteWriter;
    const state=process.env.HERDR_TEMPORAL_FACTORY_STATE;
    if(remote&&state&&!existsSync(join(invocation.directory,remoteWriterFallbackFile)))try{
      if((await admitDispatch({...request,kind:'remote',maxRemote:remote.maxConcurrent})).admitted)return {admitted:true};
    }catch{/* An unavailable remote admission still needs ordinary local admission. */}
    try{
      return await admitDispatch({...request,kind:invocation.checkName!==undefined||invocation.checkTier?'local':'agent',sample:sample?.()});
    }catch(error){
      if(repository){
        if(/database is (?:locked|busy)/i.test(error.message))return {admitted:false,reason:'queued: repository reservation busy'};
        throw error;
      }
      // Some direct invocations have no repository slot store.
      return {admitted:true};
    }
  };
  if(!wait)return acquire();
  const {waitForActivityAdmission}=await import('./goal-admission.ts');
  await waitForActivityAdmission(async()=> (await acquire()).admitted);
  return {admitted:true};
}

const releaseBusyAttempts=3;

export async function releaseDispatchSlot(invocation,owner){
  const {releaseDispatch}=await import('./dispatch-slots.mjs');
  // A busy reservation store is retried here: decision turns run this activity only once.
  for(let attempt=1;;attempt++)try{await releaseDispatch({repo:invocation.cwd,owner});return;}
  catch(error){
    if(attempt<releaseBusyAttempts&&/database is (?:locked|busy)/i.test(String(error?.message))){
      await new Promise(done=>setTimeout(done,500*attempt));
      continue;
    }
    // The fallback reuses this owner. Temporal must retry the release before the next admission.
    if(invocation.remoteWriter&&existsSync(join(invocation.directory,remoteWriterFallbackFile)))throw error;
    // A repository slot store must release before the next admission.
    if(await dispatchRepository(invocation))throw error;
    return;
  }
}
