// The Orchestrator's triage of a stopped ticket: building its turn and the independent ruling review, reading
// their answers, and the ticket's decision records (kept with its findings ledger across reruns).
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {architectureRules} from '../../src/architecture.ts';
import {backendIntakeCommand} from '../../src/backend-command.ts';
import {modelFamily,triageBindings} from '../../src/backend-config.ts';
import {ledgerText,revokeRuling,rulingsView,upsertDecision} from '../../src/findings-ledger.ts';
import {judgeRulingReview,parseTriageDecision,rulingReviewPrompt,settleTriage,triagePrompt} from '../../src/orchestrator-triage.ts';
import {roleResult} from '../../src/role-result.ts';
import {FactoryStore} from '../../src/store.ts';
import {commentTicketDecision,createRemainderTicket} from '../../src/tickets.ts';
import {invocationTimeouts} from '../../src/timeouts.ts';
import {readFindingsLedger,updateFindingsLedger} from './ledger-store.mjs';

const read=(path,limit)=>{try{return readFileSync(path,'utf8').slice(0,limit);}catch{return '';}};

/** ARCHITECTURE.md, the ADRs and the house rules of the ticket's worktree, bounded. */
function architectureText(cwd,project){
  const parts=[],adr=join(cwd,'docs','adr');
  if(existsSync(join(cwd,'ARCHITECTURE.md')))parts.push('ARCHITECTURE.md:\n'+read(join(cwd,'ARCHITECTURE.md'),4000));
  try{for(const name of readdirSync(adr).filter(name=>/\.md$/i.test(name)).sort())parts.push(`docs/adr/${name}:\n`+read(join(adr,name),1500));}catch{/* No ADRs. */}
  for(const path of architectureRules(project))parts.push(`House rules ${path}:\n`+read(path,1500));
  return parts.join('\n\n').slice(0,8000)||undefined;
}

/** A read-only turn on the triage or ruling-review backend (falling back to the orchestrator and verifier), built like a planning turn. */
function roleTurn(team,owner,role,prompt,request){
  const configuration=team.backend?.configuration;
  if(!configuration)return {finding:`No configured ${role} backend`};
  const bound={...configuration,roles:{...configuration.roles,orchestrator:triageBindings(configuration)[role]}};
  let command;
  try{command=backendIntakeCommand(bound,team.backend.commands??{})({id:'triage',messages:[],notes:'',sources:[],instructions:owner.instructions},team.project);}
  catch(error){return {finding:String(error?.message??error)};}
  return {invocation:{...command,stdin:prompt,id:request.id,directory:request.directory,cwd:owner.cwd,
    modelObservation:1,timeoutMs:invocationTimeouts(team.project).verifier||30*60_000}};
}

// A remainder claim without its decision text is not a decision.
const orchestratorDecisions=ledger=>(ledger.decisions??[]).filter(record=>record.by==='orchestrator'&&record.text).length;

/** The triage turn with the Orchestrator's configured backend, and the context it decides on (ledger and decision count from the ticket). */
export async function prepareOrchestratorTriage(request){
  const {team,owner,location}=request,project=team.project,ledger=readFindingsLedger(location);
  const context={stop:request.stop,reason:request.reason,brief:{outcome:team.outcome,acceptance:team.acceptance},
    ledger:ledgerText(ledger),verdicts:request.verdicts,
    ...(request.checkTail?{checkTail:request.checkTail}:{}),...(request.recurringClass?{recurringClass:request.recurringClass}:{}),
    architecture:architectureText(owner.cwd,project),autonomy:request.autonomy??project.autonomy??'conservative',rulings:orchestratorDecisions(ledger)};
  const turn=roleTurn(team,owner,'triage',triagePrompt(context),request);
  return {...turn,context};
}

/** The independent review of a proposed ruling on the Verifier's configured backend and model. */
export async function prepareRulingReview(request){
  const configuration=request.team.backend?.configuration;
  // Independent only on another model family (provider and model line) than the triage turn's.
  const bindings=configuration&&triageBindings(configuration);
  const independent=!!bindings&&modelFamily(bindings.triage)!==modelFamily(bindings.rulingReview);
  return {...roleTurn(request.team,request.owner,'rulingReview',rulingReviewPrompt(request.context,request.ruling),request),independent};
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
  const raw=answer(directory,'decision');
  if(!raw)return {kind:'invalid',finding:'The Orchestrator returned no decision'};
  return settleTriage(parseTriageDecision(raw),context);
}

/** The reviewer's answer as the runtime checked it: citations verbatim, every case of the class decided. */
export async function readRulingReview(directory,context,independent=true){
  return judgeRulingReview(directory?answer(directory,'verdict'):undefined,context,{independent});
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

/** Admits one invocation at its start against the project's parallelism and the machine; a failure to read admits it. */
export async function acquireDispatchSlot(invocation,owner,workflowId,wait){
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
      ticket:dispatchTicket(workflowId),parallelism,stale});
    }catch{return {admitted:true};}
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
