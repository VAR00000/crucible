// The findings ledger of one ticket: every Verifier finding across rounds, reruns and amendments,
// with a stable id, a class and a status. Pure and deterministic; the Factory state keeps one per ticket URL.

import type {DecisionRecord,NarrowingEvidence} from './orchestrator-triage.ts';
import {verificationCaseList} from './closed-cases.ts';
import {reviewedAcceptance,type Invariant} from './invariant-verdict.ts';
import {changedRules} from '../contracts/changed-rules.ts';
import {LESSONS_FILE} from './change-impact.ts';
import {clip as clipped} from '../platform/outcome-text.ts';

/** `revoked`: a ruling the owner withdrew; it settles nothing and its class counts again. */
export type LedgerStatus='open'|'fixed'|'repeat-of'|'settled-by-owner'|'settled-by-orchestrator'|'historical-unavailable'|'revoked';
export interface LedgerEntry {
  id:string;
  /** Kind and mechanism ("boundary: Feed pubDate parsing"), as the Verifier named it; for a ruling, the class it settles or `owner ruling`. */
  class:string;
  summary:string;
  acceptance?:string;
  status:LedgerStatus;
  repeatOf?:string;
  /** The outcome run (workflow) and its repair round: one rejection, however often it is recorded. */
  run:string;
  round:number;
  briefRevision:number;
  candidate?:string;
  whyNotEarlier?:string;
  readingPoint?:string;
  term?:string;
  undefinedTerm?:{term:string;inputClass:string};
  /** The decision record a ruling entry belongs to. */
  decision?:string;
}
/** `decisions`: the ticket's decision records with their full text, kept across reruns of the same ticket. */
export interface FindingsLedger {version:1;entries:LedgerEntry[];decisions?:DecisionRecord[]}
/** What the Verifier says about one of its findings (1-based index into `findings`). */
export interface LedgerNote {finding:number;summary?:string;class?:string;repeatOf?:string;historicalUnavailable?:true;whyNotEarlier?:string;
  acceptance?:string;
  readingPoint?:string;kind?:'undefined-term';term?:string;inputClass?:string;
  /** The finding re-raises a settled point because the decision contradicts this cited acceptance line or invariant. */
  contradicts?:{decision:string;cites:string}}
export interface LedgerRejection {run:string;round:number;briefRevision:number;findings:string[];notes:LedgerNote[];candidate?:string;acceptance?:string[]}
/** What a workflow receives back: a bounded view and the decisions, never the whole ledger. */
export interface LedgerView {
  text:string;
  /** The class of this rejection seen in the most rejections of the ticket, across reruns, and how often. */
  recurring?:{class:string;count:number};
  /** Every finding of this rejection is evidence that no candidate change can produce. */
  historicalOnly:boolean;
  /** With `historicalOnly`: the finding that asks for evidence which no change of the code can give. */
  unprovable?:string;
  decision?:string;
  rulings:boolean;
  /** A finding of this rejection says an active decision contradicts a cited acceptance line or invariant. */
  contradicted?:{decision:string;cites:string;finding:string};
  triage?:{kind:'undefined-term'|'recurring'|'after-ruling';class:string;reason:string;undefinedTerm?:{term:string;inputClass:string}};
  narrowing?:NarrowingEvidence;
}

export const emptyLedger=():FindingsLedger=>({version:1,entries:[]});

/** Use null before a new run has an ID, and undefined for an unscoped ledger. */
export function ledgerForRun(ledger:FindingsLedger,run:string|null|undefined):FindingsLedger{
  if(run===undefined||!ledger.decisions)return ledger;
  const outside=new Set(ledger.decisions.filter(item=>item.kind==='narrow'&&item.approvedFor?.run!==run).map(item=>item.id));
  if(!outside.size)return ledger;
  return {...ledger,decisions:ledger.decisions.filter(item=>!outside.has(item.id)),
    entries:ledger.entries.filter(item=>!item.decision||!outside.has(item.decision))};
}
const clip=(text:string,length:number)=>text.replace(/\s+/g,' ').trim().slice(0,length);
/** What the ledger keeps of a finding's text when its note has no summary. */
export const ledgerFinding=(finding:string)=>clip(finding,300);
const classKey=(value:string)=>clip(value,200).toLowerCase();
/** A ruling, by the owner or the Orchestrator: decided, never raised again. */
export const isRuling=(entry:Pick<LedgerEntry,'status'>)=>entry.status==='settled-by-owner'||entry.status==='settled-by-orchestrator';
/** A bare kind names no mechanism: every input edge of a ticket would land in it, so it is not counted as one class. */
const namedMechanism=(value:string)=>/^[^:|]+[:|]\s*[^:|\s]/.test(value);
const RULING_CLASS='owner ruling';

type Point=Pick<LedgerEntry,'readingPoint'|'term'|'undefinedTerm'>|LedgerNote;
const pointTerm=(point:Point)=>point.term??('undefinedTerm' in point?point.undefinedTerm?.term:undefined);
const leavesUndefined=(point:Point)=>'undefinedTerm' in point?!!point.undefinedTerm:'kind' in point&&point.kind==='undefined-term';
/**
 * The same point of one class: the same named term when both name one, else the same reading point. A finding about an
 * undefined term is the same point only as an entry that names that term, so a reused class label alone is no repeat.
 */
function samePoint(left:Point,right:Point):boolean{
  const first=pointTerm(left),second=pointTerm(right);
  if(first&&second){
    if(first===second)return true;
    // A long term is stored cut off at 120 characters, before 1.8.5 without an ellipsis.
    const cutFrom=(short:string,whole:string)=>(short.endsWith('…')||short.length>=119)&&whole.startsWith(short.replace(/…$/,''));
    return cutFrom(first,second)||cutFrom(second,first);
  }
  if((first||second)&&(leavesUndefined(left)||leavesUndefined(right)))return false;
  return !!left.readingPoint&&left.readingPoint===right.readingPoint;
}

const findingLead=['summary','finding','text','description','message','title','problem','issue','input','evidence','detail','details','reason'];
function scopeFiles(item:unknown):string[]|undefined{
  const files=(item as {scopeFiles?:unknown}|null)?.scopeFiles;
  return Array.isArray(files)&&files.length&&files.every(file=>typeof file==='string'&&file.trim())?[...new Set<string>(files)]:undefined;
}

const scopeFinding=(files:string[])=>'Files outside the brief scope: '+files.join(', ');

export function hasFileScopeFinding(result:Record<string,unknown>):boolean{
  const structured=(result.mvpReview as {findings?:unknown}|null)?.findings;
  return [result.findings,structured].some(items=>Array.isArray(items)&&items.some(scopeFiles));
}

/** Rebuild a fresh scope finding from its paths and preserve ledger indices for the findings that remain. */
export function applyFileScope(result:Record<string,unknown>,lessonScopeExempt:boolean):Record<string,unknown>{
  const changed=new Map<number,{index:number;summary?:string}>();
  const review=result.mvpReview as {findings?:unknown}|undefined;
  let original=0,removed=false,rewritten=false;
  const filter=(item:unknown):unknown[]=>{
    const files=scopeFiles(item);
    if(!files)return [item];
    const relevant=lessonScopeExempt?files.filter(file=>file!==LESSONS_FILE):files;
    if(!relevant.length){removed=true;return [];}
    rewritten=true;
    return [{...item as object,scopeFiles:relevant,summary:scopeFinding(relevant)}];
  };
  const findings=(Array.isArray(result.findings)?result.findings:[]).flatMap(item=>{
    if(!findingText(item))return [item];
    const kept=filter(item);
    original++;
    if(kept.length)changed.set(original,{index:changed.size+1,...(scopeFiles(item)?{summary:findingText(kept[0])}:{})});
    return kept;
  });
  const structured=Array.isArray(review?.findings)?review.findings.flatMap(item=>item?.classification==='BLOCKER'?filter(item):[item]):undefined;
  if(!removed&&!rewritten)return result;
  const ledger=verdictLedger(result.ledger,result.findings).flatMap(item=>{
    const note=item as {finding:number}|null;
    const entry=note&&changed.get(note.finding);
    return entry?[{...note,finding:entry.index,...(entry.summary?{summary:entry.summary}:{})}]:[];
  });
  const blockers=structured?.filter(item=>(item as {classification?:unknown}|null)?.classification==='BLOCKER')??[];
  const remaining=verdictFindings(findings);
  // A finding that cannot be read as text is still one, so it keeps the rejection.
  const settled=(result.findings===undefined||Array.isArray(result.findings))&&findings.every(item=>typeof item==='string'&&!item.trim());
  const pass=removed&&settled&&!blockers.length&&
    !(Array.isArray(result.criteria)&&result.criteria.some(item=>item?.met===false));
  return {...result,findings,ledger,...(structured?{mvpReview:{...review,findings:structured}}:{}),
    ...(pass?{pass:true,summary:'Passed independent verification.'}:
      {summary:remaining[0]??(blockers[0] as {summary?:string}|undefined)?.summary??result.summary})};
}

/** One blocking finding as text. A Verifier that returns an object instead of a sentence still reported a finding. */
function findingText(item:unknown,excludeCase=false):string|undefined{
  if(typeof item==='string')return item.trim()||undefined;
  if(!item||typeof item!=='object'||Array.isArray(item))return;
  const files=scopeFiles(item);
  if(files)return scopeFinding(files);
  const fields=item as Record<string,unknown>,said=(key:string)=>typeof fields[key]==='string'&&(fields[key] as string).trim()?(fields[key] as string).trim():undefined;
  const lead=findingLead.map(said).find(Boolean),term=said('term'),inputClass=said('inputClass'),acceptance=said('acceptance');
  const parts=[lead,term?`Undefined term: "${term}"${inputClass?` for ${inputClass}`:''}.`:undefined,acceptance?`Acceptance: ${acceptance}`:undefined].filter(Boolean);
  if(parts.length)return parts.join(' ');
  const rest=Object.entries(fields).flatMap(([key,value])=>(!excludeCase||key!=='case')&&typeof value==='string'&&value.trim()?[`${key}: ${value.trim()}`]:[]);
  return rest.length?rest.join('; '):undefined;
}
/** Every blocking finding of a verdict as text, in order: sentences as given, objects by their own fields. */
export function verdictFindings(value:unknown):string[]{
  return Array.isArray(value)?value.flatMap(item=>findingText(item)??[]):[];
}

/** A Verifier's non-blocking notes are kept to this many, highest impact first (the prompt ranks them). */
export const FOLLOW_UP_CAP=5;
/** The first {@link FOLLOW_UP_CAP} distinct notes, and how many more were dropped. */
export function capFollowUps(notes:readonly string[]):{followUps:string[];dropped:number}{
  const distinct=[...new Set(notes.map(note=>note.trim()).filter(Boolean))];
  return {followUps:distinct.slice(0,FOLLOW_UP_CAP),dropped:Math.max(0,distinct.length-FOLLOW_UP_CAP)};
}

/** A Verifier's notes as it gave them, with their kind. Older verdicts list plain sentences. */
export function reviewNotes(value:unknown):{kind?:unknown;note:string}[]{
  return Array.isArray(value)?value.flatMap(item=>{
    const {kind,note,summary}=typeof item==='string'?{note:item,kind:undefined,summary:undefined}:(item??{}) as Record<string,unknown>;
    const text=note??summary;
    return typeof text==='string'&&text.trim()?[{kind,note:text.trim()}]:[];
  }):[];
}
/** Ends a note that the last review of a ticket did not repeat. */
export const earlierReview=' (From an earlier review; the last one did not repeat it.)';
/**
 * The notes that name a wrong result. Only these leave the verdict (#1146): test gaps and ideas stay on its dashboard page. A note
 * with another kind or none counts as one. `mvpReview` often repeats the plain list without kinds, so there only the kind counts.
 */
export function wrongResults(verdict:Record<string,unknown>):string[]{
  const plain=reviewNotes(verdict.followUps),bound=(verdict.mvpReview as {findings?:unknown}|null|undefined)?.findings;
  const listed=plain.filter(({kind})=>kind!=='test-gap'&&kind!=='idea');
  const found=listed.length||!Array.isArray(bound)?listed
    :reviewNotes(bound.filter(item=>item?.classification==='FOLLOW-UP')).filter(({kind})=>kind==='wrong-result');
  return capFollowUps(found.map(({note})=>note.replace(earlierReview,'').slice(0,900))).followUps;
}

/** Convert findings together only when a structured verdict establishes all acceptance criteria. */
export function classifyCaseFindings(result:Record<string,unknown>,input:string|undefined):
  {verdict:Record<string,unknown>;notes:string[]} {
  const unchanged={verdict:result,notes:[]};
  const {criteria,findings}=result;
  if(typeof result.pass!=='boolean'||!Array.isArray(criteria)||!criteria.length||
    !Array.isArray(findings)||!findings.length)return unchanged;
  const cases=verificationCaseList(input),acceptance=reviewedAcceptance(input);
  if(!cases?.length||cases.some(item=>item.id==='none')||!Array.isArray(acceptance)||
    criteria.length!==acceptance.length||!criteria.every(item=>item?.met===true))return unchanged;

  const isNote=(item:unknown)=>!!item&&typeof item==='object'&&Object.hasOwn(item,'case')&&(item as {case?:unknown}).case==='none';
  if(!findings.every(isNote))return unchanged;
  const notes:string[]=[];
  for(const finding of findings){
    const summary=findingText(finding,true);
    if(!summary)return unchanged;
    notes.push(summary);
  }
  if(verdictLedger(result.ledger,findings).some(item=>{
    const acceptance=(item as {acceptance?:unknown}|null)?.acceptance;
    return typeof acceptance==='string'&&acceptance.trim();
  }))return unchanged;

  // An MVP blocker can only share the conversion of its matching finding, and an acceptance blocker still cites a criterion.
  const review=result.mvpReview as {findings?:unknown}|undefined;
  const reviewFindings=Array.isArray(review?.findings)?review.findings:undefined;
  if(reviewFindings?.some(item=>item?.classification==='BLOCKER'&&
    (item.basis==='acceptance'||!isNote(item)||!notes.includes(item.summary))))return unchanged;

  return {notes,verdict:{...result,pass:true,...(result.pass===false?{summary:undefined}:{}),findings:[],ledger:[],
    ...(reviewFindings?{mvpReview:{...review,findings:reviewFindings.filter(item=>item?.classification!=='BLOCKER')}}:{})}};
}
/**
 * The verdict's ledger notes completed from findings given as objects: what such a finding says about itself (its
 * criterion, an undefined term, a class) belongs to its note, and a finding without a note gets one.
 */
export function verdictLedger(ledger:unknown,findings:unknown):unknown[]{
  const notes=(Array.isArray(ledger)?ledger:[]).map(note=>note&&typeof note==='object'?{...note as Record<string,unknown>}:note) as unknown[];
  let index=0;
  for(const item of Array.isArray(findings)?findings:[]){
    if(findingText(item)===undefined)continue;
    index++;
    if(typeof item!=='object')continue;
    const said=item as Record<string,unknown>;
    let note=notes.find(entry=>!!entry&&typeof entry==='object'&&(entry as Record<string,unknown>).finding===index) as Record<string,unknown>|undefined;
    if(!note)notes.push(note={finding:index});
    for(const key of ['class','readingPoint','repeatOf','acceptance','whyNotEarlier','term','inputClass'])
      if(note[key]===undefined&&typeof said[key]==='string')note[key]=said[key];
    if(said.kind==='undefined-term'&&note.kind!=='undefined-term'){
      note.kind='undefined-term';
      for(const key of ['term','inputClass'])if(typeof said[key]==='string')note[key]=said[key];
    }
  }
  return notes;
}

/** The Verifier's notes as given, keeping only well-formed ones. */
export function ledgerNotes(value:unknown,findings:number):LedgerNote[]{
  if(!Array.isArray(value))return [];
  const text=(item:unknown,length=300)=>typeof item==='string'&&item.trim()?clip(item,length):undefined;
  return value.slice(0,40).flatMap(item=>{
    const note=item as Record<string,unknown>;
    if(!note||typeof note!=='object'||!Number.isSafeInteger(note.finding)||(note.finding as number)<1||(note.finding as number)>findings)return [];
    const summary=text(note.summary),cls=text(note.class,200),repeatOf=text(note.repeatOf,20),whyNotEarlier=text(note.whyNotEarlier);
    const acceptance=typeof note.acceptance==='string'&&note.acceptance.trim().length<=2000?note.acceptance.trim():undefined;
    const readingPoint=text(note.readingPoint,200),[term,inputClass]=([[note.term,120],[note.inputClass,500]] as const).map(([item,length])=>typeof item==='string'&&item.trim()?clipped(item,length):undefined);
    const said=note.contradicts as Record<string,unknown>|undefined,decision=text(said?.decision,40),cites=text(said?.cites,500);
    return [{finding:note.finding as number,...(summary?{summary}:{}),...(cls?{class:cls}:{}),...(repeatOf?{repeatOf}:{}),
      ...(note.historicalUnavailable===true?{historicalUnavailable:true as const}:{}),...(whyNotEarlier?{whyNotEarlier}:{}),...(acceptance?{acceptance}:{}),
      ...(readingPoint?{readingPoint}:{}),...(term?{term}:{}),
      // An undefined term without its input family is still an undefined term; the finding itself says what it affects.
      ...(note.kind==='undefined-term'&&term?{kind:'undefined-term' as const,inputClass:inputClass??'the inputs its finding names'}:{}),
      ...(decision&&cites?{contradicts:{decision,cites}}:{})}];
  });
}

/**
 * Adds amendments as settled entries the Verifier may not raise again; a repeated call adds nothing. A ruling restarts the
 * recurrence count of the class it settles, or of every class when it names none.
 */
export function recordRulings(ledger:FindingsLedger,instructions:string[],briefRevision:number,run:string,
  ruling:{settles?:string;by?:'owner'|'orchestrator';decision?:string}={}):FindingsLedger{
  const entries=[...ledger.entries];
  const status=ruling.by==='orchestrator'?'settled-by-orchestrator' as const:'settled-by-owner' as const;
  for(const summary of instructions){
    if(entries.some(entry=>isRuling(entry)&&entry.run===run&&entry.briefRevision===briefRevision&&entry.summary===summary))continue;
    entries.push({id:`F${entries.length+1}`,class:ruling.settles||RULING_CLASS,summary,status,run,round:0,briefRevision,
      ...(ruling.decision?{decision:ruling.decision}:{})});
  }
  return {...ledger,version:1,entries};
}

/** Withdraws a decision: its ruling entries settle nothing any more, so its class and findings count again. */
export function revokeRuling(ledger:FindingsLedger,decision:string,at:string):FindingsLedger{
  return {...ledger,entries:ledger.entries.map(entry=>entry.decision===decision&&isRuling(entry)?{...entry,status:'revoked' as const}:entry),
    decisions:(ledger.decisions??[]).map(record=>record.id===decision&&record.status==='active'?{...record,status:'revoked' as const,revokedAt:at}:record)};
}

/** Adds or replaces one decision record by id: a retried record is the same record. */
export function upsertDecision(ledger:FindingsLedger,record:DecisionRecord):FindingsLedger{
  const decisions=ledger.decisions??[];
  const known=decisions.find(item=>item.id===record.id);
  return {...ledger,decisions:known?decisions.map(item=>item.id===record.id?{...known,...record,...(known.commented?{commented:true as const}:{})}:item):[...decisions,record]};
}

/** Entries after the latest ruling that settles this class (or names none): the count a ruling restarts. */
function sinceRuling(entries:LedgerEntry[],key:string):LedgerEntry[]{
  let start=0;
  for(const [index,entry] of entries.entries())
    if(isRuling(entry)&&(entry.class===RULING_CLASS||classKey(entry.class)===key))start=index+1;
  return entries.slice(start);
}

/** Count consecutive rounds of newly reported, acceptance-bound findings under the current brief. */
function narrowingEvidence(entries:LedgerEntry[],rejection:LedgerRejection):NarrowingEvidence|undefined{
  if(!rejection.acceptance?.length)return;
  const acceptance=new Set(rejection.acceptance);
  const findings=entries.filter(entry=>!isRuling(entry)&&entry.status!=='revoked');
  const current=(entry:LedgerEntry)=>entry.run===rejection.run&&entry.briefRevision===rejection.briefRevision;
  const seenClasses=new Set<string>(),seenFindings=new Set<string>();
  const inScope=(entry:LedgerEntry)=>entry.status!=='historical-unavailable'&&entry.acceptance!==undefined&&acceptance.has(entry.acceptance);
  let rounds=0;
  for(const round of Map.groupBy(findings,entry=>`${entry.run}/${entry.briefRevision}/${entry.round}`).values()){
    if(current(round[0]!))rounds=round.every(entry=>inScope(entry)&&!entry.repeatOf&&!entry.class.startsWith('unclassified: ')&&
      !seenClasses.has(classKey(entry.class))&&!seenFindings.has(classKey(entry.summary)))?rounds+1:0;
    for(const entry of round){
      seenClasses.add(classKey(entry.class));
      seenFindings.add(classKey(entry.summary));
    }
  }
  const open=findings.filter(entry=>current(entry)&&(entry.status==='open'||entry.status==='repeat-of'));
  if(rounds&&open.length&&open.every(inScope))return {rounds,findings:open.map(({id,summary,acceptance})=>({id,summary,acceptance:acceptance!}))};
}

/**
 * Records one Verifier rejection: new entries for its findings, earlier open ones fixed when the candidate changed.
 * Idempotent per run, brief revision and round, so a retried activity or replay never counts a rejection twice.
 */
export function recordRejection(ledger:FindingsLedger,rejection:LedgerRejection,decisionRun?:string):{ledger:FindingsLedger;view:LedgerView}{
  // One rejection is its run, brief revision and round: after an owner decision amends the brief, the same round number is a new rejection.
  const same=(entry:LedgerEntry)=>entry.run===rejection.run&&entry.briefRevision===rejection.briefRevision&&entry.round===rejection.round&&!isRuling(entry);
  const recorded=ledger.entries.some(same);
  let all=ledger.entries;
  if(!recorded){
    const known=new Map(ledger.entries.map(entry=>[entry.id,entry]));
    const repeatOrigin=(note?:LedgerNote)=>{
      const origin=note?.repeatOf?known.get(note.repeatOf):undefined;
      if(origin&&note?.class&&classKey(note.class)===classKey(origin.class)&&samePoint(origin,note))return origin;
    };
    const repeated=new Set(rejection.notes.flatMap(note=>repeatOrigin(note)?.id??[]));
    const entries=ledger.entries.map(entry=>(entry.status==='open'||entry.status==='repeat-of')&&!repeated.has(entry.id)&&
      entry.candidate!==rejection.candidate?{...entry,status:'fixed' as const}:entry);
    for(const [index,finding] of rejection.findings.entries()){
      const note=rejection.notes.find(item=>item.finding===index+1);
      const origin=repeatOrigin(note);
      const summary=note?.summary??ledgerFinding(finding);
      const undefinedTerm=note?.kind==='undefined-term'&&note.term&&note.inputClass?{term:note.term,inputClass:note.inputClass}:undefined;
      // An undefined term under a label that already belongs to another finding is its own class, named by its term.
      const owners=undefinedTerm&&note?.class?ledger.entries.filter(entry=>!isRuling(entry)&&entry.status!=='revoked'&&classKey(entry.class)===classKey(note.class!)):[];
      const reused=undefinedTerm&&owners.length>0&&!owners.some(entry=>(entry.term??entry.undefinedTerm?.term)===undefinedTerm.term);
      const named=origin?.class??(reused?`undefined term: ${undefinedTerm.term}`:
        undefinedTerm&&(!note?.class||!namedMechanism(note.class))?`format: ${undefinedTerm.term}`:note?.class);
      const specific=named&&namedMechanism(named);
      entries.push({id:`F${entries.length+1}`,class:specific?named:`unclassified: ${named?named+': ':''}${clip(summary,80)}`,summary,
        status:note?.historicalUnavailable?'historical-unavailable':origin?'repeat-of':'open',
        ...(note?.acceptance&&rejection.acceptance?.includes(note.acceptance)?{acceptance:note.acceptance}:{}),
        ...(origin?{repeatOf:origin.id}:{}),...(undefinedTerm?{undefinedTerm}:{}),
        ...(note?.readingPoint?{readingPoint:note.readingPoint}:{}),
        ...(note?.term&&!undefinedTerm?{term:note.term}:{}),run:rejection.run,round:rejection.round,briefRevision:rejection.briefRevision,
        ...(rejection.candidate?{candidate:rejection.candidate}:{}),...(note?.whyNotEarlier?{whyNotEarlier:note.whyNotEarlier}:{})});
    }
    all=entries;
  }
  const added=all.filter(same);
  const result={...ledger,version:1 as const,entries:all};
  const current=ledgerForRun(result,decisionRun);
  const applicable=current.entries;
  let recurring:LedgerView['recurring'];
  let firstUndefined:LedgerView['triage'],afterRuling:LedgerView['triage'];
  for(const entry of added){
    if(entry.status==='historical-unavailable'||entry.class.startsWith('unclassified: '))continue;
    if(!namedMechanism(entry.class))continue;
    // One rejection counts once per class and reading point or term, including across ticket reruns.
    const key=classKey(entry.class);
    const count=new Set(sinceRuling(applicable,key).filter(other=>!isRuling(other)&&classKey(other.class)===key&&
      !['historical-unavailable','revoked'].includes(other.status)&&(other===entry||samePoint(other,entry)))
      .map(other=>other.run+'#'+other.briefRevision+'#'+other.round)).size;
    if(!recurring||count>recurring.count)recurring={class:entry.class,count};
    const ruled=applicable.slice(0,applicable.indexOf(entry)).findLastIndex(other=>isRuling(other)&&classKey(other.class)===key);
    if(ruled>=0&&applicable.slice(0,ruled).some(other=>!isRuling(other)&&classKey(other.class)===key&&samePoint(other,entry)))
      afterRuling??={kind:'after-ruling',class:entry.class,reason:`The same problem returned after a rule was applied: ${entry.summary}`};
    if(entry.undefinedTerm)
      firstUndefined??={kind:'undefined-term',class:entry.class,undefinedTerm:entry.undefinedTerm,reason:`The ticket does not define "${entry.undefinedTerm.term}" for ${entry.undefinedTerm.inputClass}.`};
  }
  const historicalOnly=added.length>0&&added.every(entry=>entry.status==='historical-unavailable');
  // A settled point re-raised with a cited contradiction goes to the owner, never to another automatic ruling.
  const active=new Set((current.decisions??[]).filter(record=>record.status==='active').map(record=>record.id));
  const said=rejection.notes.find(note=>note.contradicts&&active.has(note.contradicts.decision));
  const contradicted=said?{...said.contradicts!,finding:rejection.findings[said.finding-1]??''}:undefined;
  const triage=afterRuling??firstUndefined??(recurring&&recurring.count>=2?
    {kind:'recurring' as const,class:recurring.class,reason:replanReason(recurring)}:undefined);
  const narrowing=triage||contradicted?undefined:narrowingEvidence(applicable,rejection);
  return {ledger:result,view:{text:ledgerText(current),...(recurring?{recurring}:{}),historicalOnly,...(contradicted?{contradicted}:{}),...(triage?{triage}:{}),
    ...(historicalOnly?{decision:decisionReason(current),unprovable:unprovable(current)}:{}),...(narrowing?{narrowing}:{}),rulings:applicable.some(isRuling)}};
}

// Keep serialized ruling text within the prompt budget even when the ledger spans many runs.
const rulingCharacterBudget=32_000;
const promptEntry=({run:_run,...entry}:LedgerEntry)=>entry;

/** Applicable rulings and recent findings for the ticket prompt. */
export function ledgerText(ledger:FindingsLedger,focus?:string):string{
  const rulings=ledger.entries.filter(isRuling);
  let first=rulings.length,characters=0;
  while(first>0){
    characters+=JSON.stringify(promptEntry(rulings[first-1]!)).length+(first<rulings.length?1:0);
    if(characters>rulingCharacterBudget)break;
    first--;
  }
  const findings=ledger.entries.filter(entry=>!isRuling(entry)&&entry.status!=='revoked');
  const recent=findings.slice(-(40-Math.min(20,rulings.length)));
  const focused=focus?findings.filter(entry=>classKey(entry.class)===classKey(focus)):[];
  const shown=[...new Set([...rulings.slice(first),...recent,...focused])].sort((a,b)=>Number(a.id.slice(1))-Number(b.id.slice(1)));
  return JSON.stringify({omitted:rulings.length+findings.length-shown.length,entries:shown.map(promptEntry),
    ...(first?{rulingOmissions:`${first} older rulings omitted: ${rulings.slice(0,first).map(entry=>entry.id).join(', ')}`}:{})});
}

/** What heads the ledger's one line of JSON in a role input. */
export const LEDGER_HEADER='\n\nFindings ledger of this ticket (rulings and the latest findings; settled entries are decided):\n';

/** The owner's own decisions in the ledger of a role input, in their words. */
export function ownerRulings(input:string|undefined):string[]{
  // The first one: the project's own review guide follows the ledger.
  const start=input?.indexOf(LEDGER_HEADER)??-1;
  if(!input||start<0)return [];
  const {entries}=JSON.parse(input.slice(start+LEDGER_HEADER.length).split('\n',1)[0]!) as {entries:Pick<LedgerEntry,'status'|'summary'>[]};
  return entries.filter(entry=>entry.status==='settled-by-owner').map(({summary})=>summary);
}

/**
 * The supplied invariants the owner let this running ticket change: those an amendment or an approved ruling names (#1119).
 * A ruling that applied itself and a revoked one have another status. A rerun keeps the ledger, but a rule may have another
 * number by then: a number counts only while the owner's words stand among this run's amendments, before the ledger.
 */
export function ownerChangedRules(input:string|undefined,invariants:readonly Invariant[]):number[]{
  const assigned=input?.split(LEDGER_HEADER,1)[0]??'';
  const named=ownerRulings(input).flatMap(summary=>changedRules(summary).filter(name=>!Number(name)||assigned.includes(summary)));
  return invariants.filter(item=>named.includes(item.id??String(item.index))).map(item=>item.index);
}

/** The bounded view after rulings were recorded. */
export function rulingsView(ledger:FindingsLedger):LedgerView{
  return {text:ledgerText(ledger),historicalOnly:false,rulings:ledger.entries.some(isRuling)};
}

/** The repair rule once a class recurs. */
export function classRepairInstruction(recurring:{class:string;count:number}):string{
  return `This is the ${recurring.count===2?'second':'repeated'} round with a finding of the class "${recurring.class}". Repair the class, not the instance: find the shared parser, boundary or state transition, fix it once, and add generated cases through the real entry point (source bytes, routing fields, collection shape and output serialization) that would have caught every instance. If the class needs a decision the ticket does not settle, return a rulingRequest that names the undefined term. `;
}

export function replanReason(recurring:{class:string;count:number}):string{
  return `Needs re-planning: the Verifier has rejected ${recurring.count} rounds for one class of finding (${recurring.class}). Source repair stops here. The Orchestrator should add a design step, narrow or split the ticket by amending it, keep every invariant, and ask the owner one question if the acceptance itself must change.`;
}

/** The finding that asks for evidence which no change of the code can give. */
function unprovable(ledger:FindingsLedger):string|undefined{
  const open=ledger.entries.filter(entry=>entry.status==='historical-unavailable').at(-1);
  return open&&`${open.id}: ${clip(open.summary,200)}`;
}

export function decisionReason(ledger:FindingsLedger):string{
  const open=unprovable(ledger);
  return `Owner decision needed: the only remaining finding is evidence that no candidate change can produce${open?` (${open})`:''}. Accept an alternative proof by amending the acceptance, or cancel the ticket.`;
}

/** The repair-brief rule for a project lesson: only a repeated class, a regression pattern or a generalising owner ruling earns one. */
export const lessonInstruction='If the ledger of this ticket shows a repeated class, a regression pattern or an owner ruling that generalises, add at most two one-line lessons to .factory/lessons.md in the candidate: a rule a future Developer can act on, ending with the source ticket. Keep the file within 40 lines by merging or dropping older entries. ';
