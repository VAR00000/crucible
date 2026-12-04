import type {FactoryStore,Intake,TicketSpec} from './store.ts';
import {bootstrapAcceptance,type Project} from './project.ts';
import {blockedRoots,shortReason} from './outcome-text.ts';
import {expiredOwnerResponse} from './owner-hold.ts';
import type {DecisionRecord} from './orchestrator-triage.ts';
import {acceptanceSection,backfillProjectClosed,checklist,openTracker,projectTracker,ticketIdentity,validatedTicketRef,
  type AcceptanceItem,type TicketRef,type Tracker} from './tracker.ts';
import {archivedProjects} from './dashboard-archive.ts';
import {stateLocation} from './path-identity.ts';
import {decisionsAt,retainedTicketReports,retainedTicketVerdict} from './ticket-verdict.ts';

/** One goal outcome's tracker ticket. Without `ticket` the brief stayed local for `reason`. */
export interface TicketBinding {
  intake:string; outcome:string; title:string;
  ticket?:TicketRef; created?:boolean; acceptanceHash?:string; acceptanceOffset?:number; reason?:string; pending?:true;
  answerableNotice?:string;
  settlement?:{outcome:'Delivered'|'Blocked'|'Cancelled';commit?:string;evidenceDirectory?:string;closed:boolean;at:string;reason?:string;error?:string;pending?:true};
}
type DeliveredTicket={outcome:'Delivered';commit?:string;evidenceDirectory?:string;met?:boolean[];notes?:string[];acceptance?:string[];decisions?:DecisionRecord[]};
/** `met` is the Verifier's per-criterion result in acceptance order. */
export type TicketResult=DeliveredTicket|{outcome:'Blocked'|'Cancelled';reason:string;met?:boolean[];
  /** A ticket that never started because these tickets (labels) were stopped: nothing is wrong with it. */
  waitsFor?:string[];ownerHoldExpired?:true};
interface Options {env?:NodeJS.ProcessEnv}

const noTracker='No tracker is configured or inferable from the origin remote; the brief stays local.';
const project=(store:FactoryStore,intake:Intake):Project=>intake.temporalProject??store.project(intake.project);
function trackerFor(store:FactoryStore,intake:Intake,options:Options):Tracker|undefined{
  const selected=project(store,intake);
  return openTracker(projectTracker(selected),selected.repo,options.env??process.env);
}
const acceptsChecklist=(tracker:Tracker,binding:TicketBinding)=>tracker.config.type==='github'||!!(binding.created&&binding.acceptanceHash);
const writtenAcceptance=(binding:TicketBinding)=>binding.created?{writtenHash:binding.acceptanceHash,writtenOffset:binding.acceptanceOffset}:{};

interface Outcome {key:string;outcome:string;acceptance:string[];dependencies:string[];ticket?:TicketSpec;changesDecision?:number[]}
/** Plan outcomes in dependency order (or the single `outcome` key the goal workflow uses), so prerequisites get tickets first. */
function outcomes(intake:Intake):Outcome[]{
  const brief=intake.brief!;
  if(!intake.plan){
    // Run again names the ticket it reruns: bind it even when the planner wrote a new ticket instead of its ref.
    const rerun=brief.ticket?.ref||intake.continuationOf?undefined:[...intake.messages].reverse().find(item=>item.role==='user')?.content.match(/\(ticket ref (\S+?)\)/)?.[1];
    return [{key:'outcome',outcome:brief.outcome,acceptance:brief.acceptance,dependencies:[],ticket:rerun?{ref:rerun}:brief.ticket,changesDecision:brief.changesDecision}];
  }
  const ordered:Outcome[]=[],seen=new Set<string>();
  const visit=(item:Outcome)=>{
    if(seen.has(item.key))return;seen.add(item.key);
    for(const key of item.dependencies){const dependency=intake.plan!.find(other=>other.key===key);if(dependency)visit(dependency);}
    ordered.push(item);
  };
  for(const item of intake.plan)visit(item);
  return ordered;
}

const firstSentence=(text:string)=>{
  const line=text.trim().split(/\r?\n/)[0]!.replace(/\s+/g,' ');
  return line.length<=100?line:line.slice(0,97).replace(/\s+\S*$/,'')+'...';
};

function ticketBody(intake:Intake,item:Outcome,dependencies:string[]):{body:string;acceptanceOffset:number}{
  const description=item.ticket?.body?.trim()||[item.outcome,intake.plan||!intake.notes.trim()?'':`## Decisions\n${intake.notes.trim()}`].filter(Boolean).join('\n\n');
  const prefix=description+'\n\n';
  return {acceptanceOffset:prefix.length,body:prefix+[acceptanceSection(item.acceptance),'## Delivery',
    ...(item.changesDecision?.length?[`Changes recorded architecture decision: invariant ${item.changesDecision.join(', ')}. The delivery updates ARCHITECTURE.md or its decision record.`]:[]),
    ...(dependencies.length?[dependencies.map(url=>`Depends on: ${url}`).join('\n')]:[]),
    `_Crucible intake ${intake.id}, outcome \`${item.key}\`. The factory comments the delivering commit and closes this ticket when the outcome is delivered._`].join('\n\n')};
}

/**
 * Binds each outcome of a settled goal to a ticket before dispatch: an existing ticket the human named, a read issue source,
 * or a new one. Never throws; an unavailable tracker is recorded and reported once in `notice`.
 */
export async function openTickets(store:FactoryStore,id:string,options:Options={}):Promise<{tickets:TicketBinding[];notice?:string}>{
  const failures:string[]=[];
  try{
    const intake=store.intake(id);
    if(!intake.brief)return {tickets:store.tickets(id)};
    store.assertContinuationScope(intake);
    let tracker:Tracker|undefined|null=null;
    for(const item of outcomes(intake)){
      const title=item.ticket?.title?.trim()||firstSentence(item.outcome);
      if(!store.claimTicket({intake:id,outcome:item.key,title,pending:true}))continue;
      tracker??=trackerFor(store,intake,options);
      const binding:TicketBinding={intake:id,outcome:item.key,title};
      const source=!intake.plan?intake.sources?.find(entry=>entry.message>=(intake.continuationMessageIndex??0)&&
        (!intake.continuationOf||intake.continuationMessageIndex!==undefined)&&entry.status==='read'&&tracker?.parseRef(entry.url)):undefined;
      const existing=item.ticket?.ref??source?.url;
      if(!tracker)binding.reason=noTracker;
      else if(existing){
        const ref=tracker.parseRef(existing);
        if(ref){
          // An existing ticket keeps its own title; the outcome text is only the fallback when it cannot be read.
          const read=await tracker.read(ref).catch(()=>undefined);
          Object.assign(binding,{ticket:ref,created:false,...(read?.ok&&read.value.title.trim()?{title:read.value.title.trim()}:{})});
        }
        else binding.reason=`The named ticket ${JSON.stringify(existing)} is not a ${tracker.config.type} issue or work item.`;
      }else{
        const linked=item.dependencies.map(key=>store.tickets(id).find(other=>other.outcome===key)?.ticket?.url).filter((url):url is string=>!!url);
        const created=await tracker.create({title,...ticketBody(intake,item,linked),acceptance:item.acceptance});
        if(created.ok){
          const {acceptanceHash,acceptanceOffset,...ticket}=created.value;
          Object.assign(binding,{ticket,created:true,acceptanceHash,acceptanceOffset});
        }
        else{binding.reason=created.reason;failures.push(created.reason);}
      }
      store.saveTicket(binding);
    }
  }catch(error){failures.push(String(error));}
  const reasons=[...new Set(failures)];
  return {tickets:store.tickets(id),...(reasons.length?{notice:`No ticket was created: ${reasons.join(' ')} The brief stays local and delivery continues.`}:{})};
}

/** What the human and the Orchestrator see of a binding. */
export const ticketView=(item:TicketBinding)=>({outcome:item.outcome,title:item.title,...(item.ticket?{url:item.ticket.url,created:item.created}:{local:item.reason}),
  ...(item.settlement?{settled:item.settlement.outcome,closed:item.settlement.closed,...(item.settlement.error?{error:item.settlement.error}:{})}:{})});

const repeatedNote=(items:string[])=>`Crucible skipped repeated acceptance items (${items.join(', ')}).`;

function acceptanceText(items:AcceptanceItem[],listed:boolean,changed:string[],notice?:string,repeated?:string[]):string{
  return (notice?'\n\n'+notice:'')+(repeated?.length?'\n\n'+repeatedNote(repeated):'')+
    (listed&&items.length?`\n\nAcceptance, as the independent review confirmed it:\n${checklist(items)}`:'')+
    (changed.length?`\n\nAcceptance affected by scope changes:\n${changed.map(note=>`- ${note}`).join('\n')}`:'');
}

function settlementText(result:TicketResult,target:string,items:AcceptanceItem[],listed:boolean,changed:string[],notice?:string,repeated?:string[]):string{
  if(result.outcome==='Delivered')return `Delivered by Crucible${result.commit?` in commit ${result.commit}`:''} on \`${target}\`.`+
    acceptanceText(items,listed,changed,notice,repeated)+
    (result.notes?.length?`\n\nWarnings (not blocking):\n${result.notes.map(note=>`- ${note}`).join('\n')}`:'');
  const unmet=result.met?items.filter(item=>!item.met).map(item=>item.text):[];
  const missing=unmet.length?`\n\nNot met in the last review:\n${unmet.map(text=>`- ${text}`).join('\n')}`:'';
  if(result.outcome==='Blocked'&&result.waitsFor?.length)
    return `Not started: this ticket waits for ${result.waitsFor.join(' and ')}, which Crucible stopped (${result.reason}). Nothing is wrong with this ticket; it stays open.`;
  return result.outcome==='Blocked'
    ?`Crucible stopped this outcome (Blocked): ${result.reason}. The ticket stays open.${missing}`+
      (result.ownerHoldExpired?'\n\nThis attempt expired waiting for the owner. Once the blocker is resolved, choose **Run again** on this ticket in the Crucible dashboard.':'')
    :`Crucible cancelled this outcome: ${result.reason}. The ticket stays open.`;
}
/** Map the verdict back to the original ticket acceptance, keeping changed criteria unchecked. */
function acceptanceItems(intake:Intake,key:string,result:TicketResult,selected:Project){
  const planned=intake.plan?.find(item=>item.key===key);
  const acceptance=planned?.acceptance??(key==='outcome'?intake.brief?.acceptance:undefined)??[];
  const changed=new Map<string,string>();
  const delivered=result.outcome==='Delivered'?result:undefined;
  const decisions=delivered?.decisions??[];
  let effective=acceptance;
  for(const decision of decisions){
    if(decision.status!=='active')continue;
    const reason=(decision.by==='owner'?'owner decision':'Orchestrator ruling')+' “'+decision.title+'”';
    if(decision.kind==='rule'){
      const touched=decision.impact?.acceptanceLinesTouched;
      const mapped=touched?.every(line=>effective.includes(line));
      for(const line of mapped?touched!:effective)changed.set(line,reason);
    }else{
      // Retained split decisions already record the exact lines the original ticket keeps.
      const kept=decision.text.split(/\r?\nThis ticket's acceptance is now:\r?\n/)[1]?.split(/\r?\nThe remainder is a separate ticket/)[0];
      const lines=kept?.split(/\r?\n/).filter(line=>line.startsWith('- ')).map(line=>line.slice(2));
      for(const line of effective.filter(line=>!lines?.includes(line)))changed.set(line,reason);
      effective=lines??[];
    }
  }
  const supplied=delivered?.acceptance;
  if(supplied){
    const recorded=new Set([...bootstrapAcceptance(selected,acceptance),...effective,...decisions.map(decision=>decision.text)]);
    const unscoped=supplied.some(line=>!recorded.has(line));
    if(unscoped)for(const line of acceptance)if(!changed.has(line))changed.set(line,'an owner amendment without a per-criterion mapping');
  }
  const positions=supplied&&delivered?.met?.length===supplied.length?supplied
    :(!supplied||supplied.every((line,index)=>index<acceptance.length?line===acceptance[index]:decisions.some(decision=>decision.text===line)))&&
      delivered?.met?.length===effective.length?effective:undefined;
  const aligned=positions?.length===acceptance.length&&positions.every((line,index)=>line===acceptance[index]);
  const reviewed=acceptance.map((text,index)=>{
    const position=aligned?index:positions?.indexOf(text)??-1;
    return {text,met:!changed.has(text)&&(delivered
      ?position>=0&&(aligned||position===positions!.lastIndexOf(text))&&result.met?.[position]===true:result.met?.[index]===true)};
  });
  const tagged=new Set(planned?.factoryObligations??[]);
  const items=reviewed.map((item,index)=>{
    if(!delivered||changed.has(item.text))return item;
    if(tagged.has(index))return {text:item.text+' (done by Crucible at delivery)',met:true};
    return item;
  });
  return {reviewed,items,verified:!!delivered?.met?.length&&!!positions,
    changed:acceptance.flatMap(text=>changed.has(text)?[`${text} — changed or dropped by ${changed.get(text)}.`]:[])};
}

/** Comments and closes (Delivered) or comments and leaves open (Blocked, Cancelled) once per outcome. Never throws. */
export async function settleTicket(store:FactoryStore,id:string,key:string,result:TicketResult,options:Options={}):Promise<TicketBinding|undefined>{
  try{
    const binding=store.tickets(id).find(item=>item.outcome===key);
    if(!binding||binding.settlement)return binding;
    const at=new Date().toISOString();
    const reason=result.outcome==='Delivered'?undefined:result.reason;
    const {commit,evidenceDirectory}=result.outcome==='Delivered'?result:{};
    const claimed:TicketBinding={...binding,settlement:{outcome:result.outcome,closed:false,at,pending:true,
      ...(commit?{commit}:{}),...(evidenceDirectory?{evidenceDirectory}:{}),...(reason?{reason}:{})}};
    if(!store.saveTicket(claimed,{unsettled:true}))return store.tickets(id).find(item=>item.outcome===key);
    const {pending:_pending,...settlement}=claimed.settlement!;
    if(!binding.ticket){store.saveTicket({...binding,settlement});return {...binding,settlement};}
    const intake=store.intake(id),selected=project(store,intake),tracker=trackerFor(store,intake,options);
    const ref=tracker&&validatedTicketRef(tracker,binding.ticket);
    const {reviewed,items,verified,changed}=acceptanceItems(intake,key,result,selected);
    const marked=tracker&&ref&&acceptsChecklist(tracker,binding)&&verified&&reviewed.some(item=>item.met)
      ?await tracker.markAcceptance(ref,reviewed,writtenAcceptance(binding)).catch(()=>undefined):undefined;
    const update=marked?.ok?marked.value:undefined;
    const notice=result.outcome==='Delivered'&&!verified?(result.met?.length
      ?"The final passing review's criteria could not be matched to the planned acceptance."
      :'The final passing review had no per-criterion results available.'):update?.conflict;
    const text=settlementText(result,selected.target,items,verified&&!update?.complete,changed,notice,update?.repeated);
    const done=!tracker?{ok:false as const,reason:noTracker}
      :!ref?{ok:false as const,reason:'The ticket binding no longer matches its tracker identity.'}
      :result.outcome==='Delivered'?await tracker.close(ref,text):await tracker.comment(ref,text);
    const final:TicketBinding={...binding,settlement:{...settlement,closed:done.ok&&result.outcome==='Delivered',...(done.ok?{}:{error:done.reason})}};
    store.saveTicket(final);
    return final;
  }catch{return store.tickets(id).find(item=>item.outcome===key);}
}

/** A goal status the factory observed (CLI status, Orchestrator context); settles what the delivery activity did not. */
export interface ObservedGoal {status:string;outcomeReceipts?:{key:string;status:string;evidenceDirectory?:string;waiting?:{reason:string;resumeCondition?:string};reason?:string;blockedBy?:string[]}[];aggregate?:{pass?:boolean;finding?:string;status?:string;reason?:string}}
export async function settleObservedTickets(store:FactoryStore,id:string,goal:ObservedGoal|undefined,options:Options={}):Promise<TicketBinding[]>{
  try{
    const open=store.tickets(id).filter(item=>!item.settlement);
    if(!goal||!open.length||!['COMPLETED','CANCELLED','FAILED','TERMINATED'].includes(goal.status))return store.tickets(id);
    const receipts=goal.outcomeReceipts??[];
    const goalReason=goal.aggregate?.finding??goal.aggregate?.reason;
    const intake=store.intake(id),state=stateLocation(store.filename);
    for(const item of open){
      const receipt=receipts.find(entry=>entry.key===item.outcome);
      const roots=receipt?.status==='Blocked'?blockedRoots(receipts,item.outcome):[];
      const label=(key:string)=>{const url=store.tickets(id).find(entry=>entry.outcome===key)?.ticket?.url;return /\/(\d+)$/.exec(url??'')?.[1]?'#'+/\/(\d+)$/.exec(url!)![1]:key;};
      if(receipt?.status==='Delivered'){
        const decisions=decisionsAt(state,item.ticket?.url??id+'/'+item.outcome,new Date().toISOString());
        const verdict=retainedTicketVerdict(store.filename,intake,item.outcome,decisions,{directory:receipt.evidenceDirectory});
        await settleTicket(store,id,item.outcome,{outcome:'Delivered',...verdict,evidenceDirectory:receipt.evidenceDirectory,decisions},options);
        continue;
      }
      const result:TicketResult=roots.length?{outcome:'Blocked',waitsFor:roots.map(label),reason:shortReason(roots.map(key=>{const root=receipts.find(entry=>entry.key===key)!;return root.waiting?.reason??root.reason??'';}).join('; '))}
        :receipt?.status==='Blocked'?{outcome:'Blocked',reason:receipt.waiting?.reason??receipt.reason??goalReason??`it did not pass verification or delivery; details: crucible status --intake ${id} ${item.outcome}`,
          ...(receipt.waiting?.resumeCondition===expiredOwnerResponse?{ownerHoldExpired:true}:{})}
        :goal.status==='COMPLETED'?{outcome:'Blocked',reason:goalReason??`the goal ended without delivering it; details: crucible status --intake ${id}`}
        :{outcome:'Cancelled',reason:goal.status==='CANCELLED'?'the goal was cancelled':`the goal workflow ended ${goal.status}`};
      await settleTicket(store,id,item.outcome,result,options);
    }
  }catch{/* Ticket settlement never affects status reporting. */}
  return store.tickets(id);
}

interface BackfillResult {url:string;ticked?:string[];skipped?:string}

/** Revisit closed tracker tickets with retained delivery evidence, without settling the outcome again. */
export async function backfillTicketAcceptance(store:FactoryStore,{apply=false,env}:Options & {apply?:boolean}={}):Promise<BackfillResult[]>{
  const state=stateLocation(store.filename),archived=new Set(archivedProjects(state)),reports=retainedTicketReports(state);
  const open=new Set(store.projects().map(item=>item.id).filter(id=>!archived.has(id)));
  const latest=new Map<string,{intake:Intake;binding:TicketBinding;tracker:Tracker;ref:TicketRef}>();
  for(const intake of store.intakes()){
    if(!open.has(intake.project))continue;
    const bindings=store.tickets(intake.id).filter(binding=>binding.ticket);
    if(!bindings.length)continue;
    const tracker=trackerFor(store,intake,{env});
    if(!tracker)continue;
    for(const binding of bindings){
      const ref=validatedTicketRef(tracker,binding.ticket!);
      const identity=ref&&ticketIdentity(tracker,ref);
      if(ref&&identity)latest.set(identity,{intake,binding,tracker,ref});
    }
  }
  const results:BackfillResult[]=[];
  for(const [identity,{intake,binding,tracker,ref}] of latest){
    const {settlement}=binding,{url}=ref;
    if(settlement?.outcome!=='Delivered'||settlement.pending||!settlement.closed||!acceptsChecklist(tracker,binding))continue;
    const decisions=decisionsAt(state,binding.ticket!.url,settlement.at);
    const run=intake.temporalAdmission?.runId,report=run?reports[run]?.value:undefined;
    const receipt=report&&report.runId===run&&report.status!=='RUNNING'&&Array.isArray(report.receipts)
      ?report.receipts.find(item=>item?.key===binding.outcome&&item.status==='Delivered'):undefined;
    const verdict=retainedTicketVerdict(store.filename,intake,binding.outcome,decisions,
      {directory:settlement.evidenceDirectory??receipt?.evidenceDirectory,commit:settlement.commit});
    if(!verdict?.met){results.push({url,skipped:'No retained per-criterion delivery evidence.'});continue;}
    const {reviewed,changed,verified}=acceptanceItems(intake,binding.outcome,{outcome:'Delivered',...verdict,decisions},project(store,intake));
    if(!verified||!reviewed.some(item=>item.met)){results.push({url,skipped:'No unchanged criterion was verified.'});continue;}
    const canWrite=()=>!archivedProjects(state).includes(intake.project)&&store.projects().some(item=>item.id===intake.project);
    try{
      const update=await tracker.markAcceptance(ref,reviewed,{...writtenAcceptance(binding),apply,closed:true,canWrite});
      if(!update.ok){results.push({url,skipped:update.reason});continue;}
      const {ticked,complete,conflict,repeated}=update.value;
      if(conflict){
        const detail=[conflict,repeated?.length?repeatedNote(repeated):''].filter(Boolean).join(' ');
        if(!apply){results.push({url,skipped:detail});continue;}
        const commented=await tracker.comment(ref,'Crucible acceptance backfill for commit '+verdict.commit+'.'+
          acceptanceText(reviewed,true,changed,conflict,repeated),()=>{
            const claim=store.claimBackfillComment(identity,canWrite);
            if(claim==='closed')return backfillProjectClosed;
            if(claim==='recorded')return 'A backfill comment has already been attempted.';
          });
        const skipped=commented.ok?detail+' Review results were posted as a comment.'
          :commented.reason===backfillProjectClosed?commented.reason:detail+' '+commented.reason;
        results.push({url,skipped});
      }else if(repeated?.length)results.push({url,ticked,skipped:repeatedNote(repeated)});
      else if(ticked.length)results.push({url,ticked});
      else if(!complete)results.push({url,skipped:'No uniquely matching unchecked acceptance item.'});
    }catch(error){results.push({url,skipped:String(error)});}
  }
  return results;
}

/** A resumed Activity may see its claim again after the tracker accepted the comment. */
export async function announceBlockedTicket(store:FactoryStore,id:string,key:string,notice:string,reason:string):Promise<void>{
  try{
    const binding=store.tickets(id).find(item=>item.outcome===key);
    if(!binding?.ticket)return;
    const tracker=trackerFor(store,store.intake(id),{});
    const ref=tracker&&validatedTicketRef(tracker,binding.ticket);
    if(!tracker||!ref)return;
    const first=shortReason(reason).split(/(?<=[.!?])\s+/u,1)[0]?.replace(/[.!?]+$/,'');
    if(!store.claimTicketNotice(id,key,notice))return;
    const posted=await tracker.comment(ref,`Crucible is blocked on this outcome${first?` (${first})`:''}. Re-check or a decision is needed.`).catch(()=>undefined);
    if(!posted?.ok)store.releaseTicketNotice(id,key,notice);
  }catch{/* Tracker notification does not control the outcome's hold. */}
}

/** Comments a decision applied to a stopped ticket on that ticket. Never throws. */
export async function commentTicketDecision(store:FactoryStore,id:string,key:string,text:string,options:Options={}):Promise<{commented:boolean;reason?:string}>{
  try{
    const intake=store.intake(id),binding=store.tickets(id).find(item=>item.outcome===key),tracker=trackerFor(store,intake,options);
    if(!tracker)return {commented:false,reason:noTracker};
    if(!binding?.ticket)return {commented:false,reason:'The outcome has no ticket'};
    const done=await tracker.comment(binding.ticket,text);
    return {commented:done.ok,...(done.ok?{}:{reason:done.reason})};
  }catch(error){return {commented:false,reason:String(error)};}
}

/** Recovers an existing remainder by its decision footer or files it if lookup finds none. Never throws. */
export async function createRemainderTicket(store:FactoryStore,id:string,key:string,decision:string,remainder:{outcome:string;acceptance:string[]},
  recordedAt:string,options:Options={}):Promise<{url:string}|{local:true;reason:string}|{failed:string}>{
  try{
    const intake=store.intake(id),binding=store.tickets(id).find(item=>item.outcome===key),tracker=trackerFor(store,intake,options);
    if(!tracker)return {local:true,reason:noTracker};
    const marker=`_Split by decision ${decision} from ${binding?.ticket?.url??`outcome \`${key}\``} (Crucible intake ${id})._`;
    const found=await tracker.findByBodyMarker(marker,recordedAt);
    if(!found.ok)return {failed:found.reason};
    if(found.value)return {url:found.value.url};
    const created=await tracker.create({title:firstSentence(remainder.outcome),acceptance:remainder.acceptance,body:[remainder.outcome,
      acceptanceSection(remainder.acceptance),'## Delivery',marker].join('\n\n')});
    return created.ok?{url:created.value.url}:{failed:created.reason};
  }catch(error){return {failed:String(error)};}
}
