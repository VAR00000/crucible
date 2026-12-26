/**
 * Recorded architecture invariants as an enforceable part of the Verifier's verdict.
 * The factory supplies each invariant with its index, the Verifier reports every one as
 * held, violated or changed, and the factory (not the model) decides what that means.
 */
/** `scope`: the repository paths the rule applies to (directories end in `/`); without one it applies to every ticket. */
export interface Invariant {index:number;id?:string;source?:string;rule:string;scope?:string[]}
/** A scoped invariant left out of a ticket because none of its changed paths is in the scope: number, title and scope only. */
export interface OmittedInvariant {index:number;id?:string;source?:string;title?:string;scope:string[]}
export type InvariantStatus='held'|'violated'|'changed';
export interface InvariantReport {index:number;status:InvariantStatus;evidence:string}

export const ROLE_ASSIGNMENT='\n\nAssignment:\n';
export const ROLE_EVIDENCE='\n\nBefore returning the role\'s JSON result';

/** The numbered (or bulleted) items of an ARCHITECTURE.md invariants section; continuation lines stay with their item. */
export function listInvariants(section:string,{numberedOnly=false}={}):Invariant[]{
  const items:Invariant[]=[];
  for(const line of section.replaceAll('\r\n','\n').split('\n')){
    const numbered=/^\s{0,3}(\d+)[.)]\s+(.*)$/.exec(line),bullet=numbered?undefined:/^\s{0,3}[-*+]\s+(.*)$/.exec(line);
    if(numbered)items.push({index:Number(numbered[1]),rule:numbered[2]!.trim()});
    else if(bullet&&!numberedOnly)items.push({index:items.length+1,rule:bullet[1]!.trim()});
    else if(line.trim()&&items.length)items.at(-1)!.rule+=' '+line.trim();
  }
  if(numberedOnly)return items;
  const distinct=new Set(items.map(item=>item.index)).size===items.length;
  if(items.length&&!distinct)items.forEach((item,position)=>{item.index=position+1;});
  return items.length?items:section.trim()?[{index:1,rule:section.trim()}]:[];
}

/** The assignment JSON a role received, read back from its retained input; undefined for inputs without one. */
export function suppliedAssignment(input:string|undefined):Record<string,unknown>|undefined{
  if(!input)return;
  const end=input.lastIndexOf(ROLE_EVIDENCE),start=end<0?-1:input.lastIndexOf(ROLE_ASSIGNMENT,end);
  if(start<0)return;
  try{
    const value:unknown=JSON.parse(input.slice(start+ROLE_ASSIGNMENT.length,end));
    return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
  }catch{return;}
}

export function withAssignmentAcceptance(input:string,acceptance:string[]):string{
  const task=suppliedAssignment(input);
  if(!task)throw Error('The retained role input has no assignment');
  return withAssignment(input,{...task,acceptance});
}

/** The retained role input with its assignment JSON replaced. */
export function withAssignment(input:string,task:Record<string,unknown>):string{
  const end=input.lastIndexOf(ROLE_EVIDENCE),start=end<0?-1:input.lastIndexOf(ROLE_ASSIGNMENT,end);
  if(start<0)throw Error('The retained role input has no assignment');
  return input.slice(0,start+ROLE_ASSIGNMENT.length)+JSON.stringify(task,null,2)+input.slice(end);
}

/** The invariants supplied in an assignment's `architecture`, and the decisions its ticket explicitly changes. */
export function suppliedInvariants(assignment:Record<string,unknown>|undefined):{invariants:Invariant[];changesDecision:number[];reference?:string}{
  const architecture=assignment?.architecture as {invariants?:unknown}|undefined;
  const invariants=Array.isArray(architecture?.invariants)?architecture.invariants.filter((item):item is Invariant=>
    !!item&&Number.isSafeInteger(item.index)&&typeof item.rule==='string'):[];
  const changesDecision=Array.isArray(assignment?.changesDecision)?assignment.changesDecision.filter(Number.isSafeInteger):[];
  const reference=(assignment?.agreedDocuments as {commit?:unknown}|undefined)?.commit;
  return {invariants,changesDecision,...(typeof reference==='string'?{reference}:{})};
}

// This one phrase at the start of a line, with its capital, "rule" being the older word: "do not change the recorded invariant 6" names nothing, also when a line break splits it.
const RULE_CHANGE=/^[ \t-]*(?:(?:Owner|Rule): )?Change the recorded (?:rule|invariant)s? ([A-Za-z0-9-]*\d(?:(?:, and |, | and )[A-Za-z0-9-]*\d)*)\b/gm;
/** The recorded invariants a text changes, by number or ID: those a line names after it starts "Change the recorded invariant" (#1119). */
export const changedRules=(text:string):string[]=>[...new Set([...text.replace(/[*`"#\uFEFF]/g,'').matchAll(RULE_CHANGE)]
  .flatMap(match=>match[1]!.toUpperCase().split(/, AND |, | AND /)))];

/** Whether a role input supplies a scoped invariant: only then does verification narrow the list to the candidate. */
export const suppliesScopedInvariants=(input:string|undefined)=>suppliedInvariants(suppliedAssignment(input)).invariants.some(item=>item.scope);

/** The scoped invariants an assignment's `architecture` left out of the ticket; empty for unscoped or older assignments. */
export function omittedInvariants(assignment:Record<string,unknown>|undefined):OmittedInvariant[]{
  const omitted=(assignment?.architecture as {outOfScope?:{invariants?:unknown}}|undefined)?.outOfScope?.invariants;
  return Array.isArray(omitted)?omitted.filter((item):item is OmittedInvariant=>!!item&&Number.isSafeInteger(item.index)&&
    Array.isArray(item.scope)&&item.scope.every((path:unknown)=>typeof path==='string')):[];
}

/** A verdict's invariant reports without those on invariants the ticket left out of scope: the Factory ignores those. */
export function inScopeReports(reported:unknown,assignment:Record<string,unknown>|undefined):unknown{
  const left=omittedInvariants(assignment),omitted=new Set(left.map(item=>item.index));
  return omitted.size&&Array.isArray(reported)?reported.filter(item=>!item||typeof item!=='object'||!omitted.has(reportedIndex(item,left)!)):reported;
}

const STATUSES=new Set(['held','violated','changed']);
/** A reported invariant's number: the supplied index, or a named rule reported by its ID (as `index` or `id`). */
function reportedIndex(item:{index?:unknown;id?:unknown},known:readonly {index:number;id?:string}[]):number|undefined{
  if(Number.isSafeInteger(item.index))return item.index as number;
  const ids=[item.index,item.id].filter((value):value is string=>typeof value==='string').map(value=>value.trim());
  return known.find(rule=>rule.id&&ids.includes(rule.id))?.index;
}
function reports(value:unknown,known:readonly Invariant[]=[]):Map<number,InvariantReport>{
  const map=new Map<number,InvariantReport>();
  if(!Array.isArray(value))return map;
  for(const item of value){
    const index=item&&typeof item==='object'?reportedIndex(item,known):undefined;
    if(index!==undefined&&STATUSES.has(item.status))map.set(index,{index,status:item.status,evidence:typeof item.evidence==='string'?item.evidence.trim():''});
  }
  return map;
}

/** Supplied invariants the verdict does not account for. */
export function missingInvariants(invariants:readonly Invariant[],reported:unknown):number[]{
  const given=reports(reported,invariants);
  return invariants.filter(item=>!given.has(item.index)).map(item=>item.index);
}

export const INVARIANTS_REMINDER='Your verdict does not report every supplied architecture invariant. Reply again with only the complete JSON verdict, including "invariants" with one {"index","status":"held"|"violated"|"changed","evidence"} entry for each supplied invariant index.';

/** The one follow-up a Verifier's final answer needs, if any: a verdict that skips supplied invariants. */
export function invariantsReminder(verdict:Record<string,unknown>|undefined,input:string|undefined):string|undefined{
  const assignment=suppliedAssignment(input);
  if(!verdict||assignment?.role!=='verifier'||verdict.waiting)return;
  const {invariants}=suppliedInvariants(assignment);
  return invariants.length&&missingInvariants(invariants,verdict.invariants).length?INVARIANTS_REMINDER:undefined;
}

const CANDIDATE_MARKER='\n\nVerification candidate:\n';
/** The candidate section that closes a Verifier's input; undefined for an input without a readable one. */
export function reviewedCandidate(input:string|undefined):Record<string,unknown>|undefined{
  const start=input?.lastIndexOf(CANDIDATE_MARKER)??-1;
  if(input&&start>=0)try{
    const context:unknown=JSON.parse(input.slice(start+CANDIDATE_MARKER.length));
    return context&&typeof context==='object'&&!Array.isArray(context)?context as Record<string,unknown>:undefined;
  }catch{/* Historical or incomplete input has none. */}
}
/** The acceptance a Verifier judges: the narrowed list beside its candidate when one was supplied, else the assignment's. */
export function reviewedAcceptance(input:string|undefined,assignment=suppliedAssignment(input)):unknown{
  return reviewedCandidate(input)?.narrowedAcceptance??assignment?.acceptance;
}

/**
 * The follow-up for a ticket verdict whose `criteria` do not match the current acceptance one to one: its met flags
 * would be read against the wrong lines. Asked once, like a verdict that skips supplied invariants.
 */
export function criteriaReminder(verdict:Record<string,unknown>|undefined,input:string|undefined):string|undefined{
  const assignment=suppliedAssignment(input);
  if(!verdict||assignment?.role!=='verifier'||assignment.goalReview||verdict.waiting||typeof verdict.pass!=='boolean')return;
  const acceptance=reviewedAcceptance(input,assignment);
  if(!Array.isArray(acceptance)||!acceptance.length)return;
  const reported=Array.isArray(verdict.criteria)?verdict.criteria.length:0;
  if(reported===acceptance.length)return;
  return `Your verdict reports ${reported} "criteria" ${reported===1?'entry':'entries'} for ${acceptance.length} current acceptance criteria. Reply again with only the complete JSON verdict, with exactly one {"met","note"} entry per criterion, in the order given.`;
}

/** The invariants the verdict reports as changed although neither the plan nor the owner named them (#1252). */
export function unplannedChanges(invariants:readonly Invariant[],reported:unknown,changesDecision:readonly number[]):number[]{
  const given=reports(reported,invariants);
  return invariants.filter(({index})=>given.get(index)?.status==='changed'&&!changesDecision.includes(index)).map(item=>item.index);
}

/**
 * The factory's reading of the invariants verdict: any violation rejects; a change is accepted only when the ticket
 * names that decision, in its plan or in the owner's words on the running ticket, and the candidate updates
 * ARCHITECTURE.md or a decision record; an incomplete list rejects. Returns the blocking findings, empty when the invariants hold.
 */
export function invariantFindings(invariants:readonly Invariant[],reported:unknown,
  options:{changesDecision:readonly number[];recordChanged:boolean}):string[]{
  if(!invariants.length)return [];
  const given=reports(reported,invariants),unplanned=unplannedChanges(invariants,reported,options.changesDecision),findings:string[]=[];
  const missing=invariants.filter(item=>!given.has(item.index)).map(item=>item.index);
  for(const invariant of invariants){
    const report=given.get(invariant.index);if(!report)continue;
    const quoted=`Architecture invariant ${invariant.index} ("${invariant.rule}")`,evidence=report.evidence?` Evidence: ${report.evidence}`:'';
    if(report.status==='violated')findings.push(`${quoted} is violated.${evidence}`);
    else if(unplanned.includes(invariant.index))
      findings.push(`${quoted} is changed, but this ticket does not change that decision. Keep the invariant, unless the owner answers with a line that starts "Change the recorded invariant ${invariant.id??invariant.index}:".${evidence}`);
    else if(report.status==='changed'&&!options.recordChanged)
      findings.push(`${quoted} is changed by this ticket, but the candidate does not update ARCHITECTURE.md or docs/adr or docs/invariants to record the new decision.${evidence}`);
  }
  if(missing.length)findings.push(`The independent verdict does not report architecture invariant${missing.length>1?'s':''} ${missing.join(', ')} as held, violated or changed.`);
  return findings;
}

/** Whether a changed path is the architecture record. */
export const isArchitectureRecord=(path:string)=>/^architecture\.md$/i.test(path)||/^docs\/(?:adr\/|invariants\/[^/]+\.md$)/i.test(path.replaceAll('\\','/'));
