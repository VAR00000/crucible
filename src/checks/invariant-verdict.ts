/**
 * Recorded architecture invariants as an enforceable part of the Verifier's verdict.
 * The factory supplies each invariant with its index, the Verifier reports every one as
 * held, violated or changed, and the factory (not the model) decides what that means.
 */
/** `scope`: the repository paths the rule applies to (directories end in `/`); without one it applies to every ticket. */
/** `files`: the changed files that bring a scoped invariant into a review. It then stands instead of the `scope`. */
export interface Invariant {index:number;id?:string;source?:string;rule:string;scope?:string[];files?:string[]}
/** A scoped invariant left out of a ticket because none of its changed paths is in the scope. A named one has its `id`; reviews before 1.5.7 also kept its number and scope. */
export interface OmittedInvariant {index?:number;id?:string;source?:string;title?:string;scope?:string[]}
export type InvariantStatus='held'|'violated'|'changed';
export interface InvariantReport {index:number;status:InvariantStatus;evidence:string}

export const ROLE_ASSIGNMENT='\n\nAssignment:\n';
export const ROLE_EVIDENCE='\n\nBefore returning the role\'s JSON result';

/** The list item above a line: its number, where it starts, from where on a line belongs to it, whether it has a bold title, and whether numbered steps stand under it. */
export interface ItemAbove {index:number;indent:number;content:number;titled:boolean;steps?:boolean}
export const indentOf=(line:string)=>/^\s*/.exec(line)![0].replaceAll('\t','    ').length;
/** How far a whole list is indented: the least of its numbered lines. */
export const listIndent=(lines:readonly string[],numbered=/^\s*\d+[.)]\s/)=>lines.reduce((least,line)=>numbered.test(line)?Math.min(least,indentOf(line)):least,Infinity);
/**
 * A line that starts an item of a list indented by `list`. As in Markdown, one that stands under the text of the item `above`
 * belongs to that item, unless it goes on with the numbering and the titles: then it is the next item, only indented more.
 */
export function listItem(line:string,list:number,above?:ItemAbove):(Omit<ItemAbove,'index'|'steps'>&{number?:number;text:string})|undefined{
  const found=/^\s*((\d+)[.)]|[-*+])(\s+)(.*)$/.exec(line),indent=indentOf(line);
  if(!found)return;
  const number=found[2]?Number(found[2]):undefined,text=found[4]!.trim(),titled=/^\*\*[^*]+\*\*/.test(text);
  // Four spaces are never an item of a list that stands further left.
  const deep=indent>3&&list<4;
  if(!above){if(deep||indent>list+3)return;}
  else if(deep||indent>=above.content||above.titled&&!titled&&indent>above.indent+1){
    if(deep||above.steps||number!==above.index+1||indent>above.indent+4||above.titled&&!titled){
      if(number!==undefined)above.steps=true;
      return;
    }
  }
  return {...(number!==undefined?{number}:{}),text,titled,indent,content:indent+Math.min(4,found[1]!.length+(found[3]!.length>4?1:found[3]!.length))};
}

/** The numbered (or bulleted) items of an ARCHITECTURE.md invariants section; continuation lines and nested lists stay with their item. */
export function listInvariants(section:string,{numberedOnly=false}={}):Invariant[]{
  const items:Invariant[]=[];
  const lines=section.replaceAll('\r\n','\n').split('\n'),list=Math.min(listIndent(lines),numberedOnly?Infinity:listIndent(lines,/^\s*[-*+]\s/));
  let above:ItemAbove|undefined;
  for(const line of lines){
    const item=listItem(line,list,above);
    if(item&&(item.number!==undefined||!numberedOnly)){
      const index=item.number??items.length+1;
      items.push({index,rule:item.text});
      above={index,indent:item.indent,content:item.content,titled:item.titled};
    }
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

/** Whether a role input supplies a scoped invariant: only then does verification narrow the list to the candidate. */
export const suppliesScopedInvariants=(input:string|undefined)=>suppliedInvariants(suppliedAssignment(input)).invariants.some(item=>item.scope);

/** The invariants listed by title: a line such as `LEDGER-001 **Append only.**` or `3 **Append only.**` under the file with the text. */
export function titledInvariants(titles:unknown):{index?:number;id?:string;source:string;title:string}[]{
  return Object.entries(titles&&typeof titles==='object'?titles as Record<string,string[]>:{}).flatMap(([source,lines])=>lines.map(line=>{
    const at=line.indexOf(' '),name=line.slice(0,at);
    return {...(/^\d+$/.test(name)?{index:Number(name)}:{id:name}),source,title:line.slice(at+1)};
  }));
}

/** The scoped invariants an assignment's `architecture` left out of the ticket; empty for unscoped or older assignments. */
export function omittedInvariants(assignment:Record<string,unknown>|undefined):OmittedInvariant[]{
  const {titles,invariants}=(assignment?.architecture as {outOfScope?:{titles?:unknown;invariants?:unknown}}|undefined)?.outOfScope??{};
  if(titles)return titledInvariants(titles).map(item=>({...item,title:item.title.replaceAll('**','')}));
  return Array.isArray(invariants)?invariants.filter((item):item is OmittedInvariant=>!!item&&Number.isSafeInteger(item.index)&&
    Array.isArray(item.scope)&&item.scope.every((path:unknown)=>typeof path==='string')):[];
}

/** A verdict's invariant reports without those on invariants the ticket left out of scope: the Factory ignores those. */
export function inScopeReports(reported:unknown,assignment:Record<string,unknown>|undefined):unknown{
  const left=omittedInvariants(assignment).flatMap(item=>[item.index,item.id].filter(name=>name!==undefined));
  return left.length&&Array.isArray(reported)?reported.filter(item=>!item||typeof item!=='object'||
    ![item.index,item.id].some(name=>left.includes(typeof name==='string'?name.trim():name))):reported;
}

/** What a Developer reads when its commit falls under scoped invariants of which it had only the titles (#1209). */
export const handInInstruction=(missing:readonly Invariant[])=>
  'Your commit changes files in the scope of these recorded invariants. Until now you had at most their titles. Compare your whole change with '+
  'each one. Correct and commit what breaks one, unless your assignment changes that invariant; where one and the acceptance cannot both hold, report that as your instructions say. '+
  'Do nothing else to the change. Then return your complete JSON result again, for the commit that is HEAD now.\nInvariants:\n'+JSON.stringify(missing);
/** The same turn in the words of the dashboard. */
export const handInStep=(count:number)=>`Developer compares its change with ${count} more invariant${count===1?'':'s'}`;

/** The worse one counts when a verdict reports an invariant twice. */
const STATUSES:InvariantStatus[]=['held','changed','violated'];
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
    if(index===undefined||!STATUSES.includes(item.status)||STATUSES.indexOf(map.get(index)?.status??'held')>STATUSES.indexOf(item.status))continue;
    map.set(index,{index,status:item.status,evidence:typeof item.evidence==='string'?item.evidence.trim():''});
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

// How reviewers word a doubt that they set aside: "a judgment call, noted in followUps", "a derived copy", "the owner asked for it".
// A negation up to three words before takes the doubt back ("no caller bypasses it"), but not in "its text doesn't forbid a second copy".
const NEGATED=String.raw`(?<!\b(?:no|not|never|without|nor|neither|nothing|nobody|cannot|tr(?:y|ied|ying)|\w+n['’]t) (?:(?!(?:forbid|mention|exclude|prohibit|rule|say|cover|name|address|but|and|yet)\w*\b)\w+ ){0,3})`;
const SET_ASIDE=new RegExp(NEGATED+'(?:'+[
  String.raw`\bfollow-?ups?\b|\bsee finding\b|\bjudge?ment call\b|\buncertain\b|\barguabl[ey]\b|\bstrictly speaking\b|\bnoted (?:as|in|for|under)\b`,
  String.raw`\b(?:owner|request|ticket|acceptance)(?:'s request)? (?:explicitly )?(?:asks?|asked|requested|wants?) (?:for|that|to)\b|\bexplicitly (?:requires?|requested)\b`,
  String.raw`\b(?:derived|second|extra|duplicate|separate|parallel) (?:copy|writer|route|path|source|list|store|way)\b|\bbypass(?:es|ed|ing)?\b|\bsidestep(?:s|ped)?\b`,
  String.raw`\b(?:comparison|check|guard|condition|limit|requirement)\b(?:(?!\b(?:not|never|nor|still)\b|n['’]t\b)[^.;]){0,60} (?:removed|dropped|loosened|relaxed)\b|\bremoves? only\b|\bas the owner (?:asked|requested|wants)\b`,
].join('|')+String.raw`)|\bnot (?:certain|sure)\b|\bunsure\b|\bnot (?:counted|reported|treated) as\b|\bno longer (?:compares?|compared|checks?|checked|requires?|required|binds?|bound)\b`,'i');
const escaped=(text:string)=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const words=(value:unknown):string[]=>typeof value==='string'?[value]:value&&typeof value==='object'?Object.values(value).flatMap(words):[];
/** The part of a long text around the words that matter. */
const around=(text:string,at:number)=>text.length<=400?text:(at>200?'…':'')+text.slice(Math.max(0,at-200),at+200)+(at+200<text.length?'…':'');

/** The invariants a verdict calls held although its own words doubt it: in their evidence, or in a note or finding that names one. */
export function doubtedInvariants(invariants:readonly Invariant[],verdict:Record<string,unknown>):{invariant:Invariant;doubt:string}[]{
  const given=reports(verdict.invariants,invariants),notes=[verdict.followUps,verdict.findings,(verdict.mvpReview as {findings?:unknown}|undefined)?.findings]
    .flatMap(list=>Array.isArray(list)?list.map(item=>words(item).join(' ')):[]);
  return invariants.flatMap(invariant=>{
    const report=given.get(invariant.index);
    if(report?.status!=='held')return [];
    const name=new RegExp(invariant.id?`(?<![\\w-])${escaped(invariant.id)}(?![\\w-])`:`\\binvariant #?${invariant.index}\\b`,'i');
    const [text,at]=[[report.evidence,report.evidence.search(SET_ASIDE)] as const,...notes.map(note=>[note,note.search(name)] as const)].find(([,found])=>found>=0)??[];
    return text===undefined?[]:[{invariant,doubt:around(text,at!)}];
  });
}

/** Asked once: a doubt beside `held` reaches nobody who could act on it, so the Verifier decides it. */
export function doubtReminder(verdict:Record<string,unknown>|undefined,input:string|undefined):string|undefined{
  const assignment=suppliedAssignment(input);
  if(!verdict||assignment?.role!=='verifier'||verdict.waiting)return;
  const doubted=doubtedInvariants(suppliedInvariants(assignment).invariants,verdict);
  if(!doubted.length)return;
  return 'Your verdict reports these invariants as `held` beside words that may doubt it:\n'+
    doubted.map(({invariant,doubt})=>`- ${invariant.id??invariant.index}: ${doubt}`).join('\n')+
    '\nDecide each one. It is `violated` when the change adds another way to do the job that the invariant describes, or takes something away from a check it describes, also when the request asks for that; then set `pass` to false and add the finding. '+
    'It is `changed` instead when `changesDecision` or an owner\'s ruling names this invariant. It stays `held` when the change only uses the described way, does another job, or your words concern something else; then say in its `evidence` what keeps it. '+
    'Reply again with only the complete JSON verdict.';
}

/** What a final review reports as violated, one line each; its `pass` can't stand beside one. */
export const violatedReports=(reported:unknown):string[]=>(Array.isArray(reported)?reported:[]).filter(item=>item?.status==='violated')
  .map(item=>`${item.id??item.index}${typeof item.evidence==='string'?`: ${item.evidence.slice(0,300)}`:''}`);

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
