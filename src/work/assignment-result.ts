import type {GoalOutcomeReceipt} from '../contracts/ticket-binding.ts';
export type {GoalOutcomeReceipt};
import type {AssignmentResult,AssignmentWait} from '../state/verified-result.ts';
export type {AssignmentResult,AssignmentWait} from '../state/verified-result.ts';
import {evidenceStrings} from '../state/verified-result.ts';
import type {Invariant} from '../checks/invariant-verdict.ts';
export {evidenceStrings,resultVerdictMatches,verifiedResult} from '../state/verified-result.ts';

export type AssignmentResultReference = Pick<AssignmentResult, 'candidate' | 'briefRevision' | 'fingerprint' | 'invocation' | 'directory'> & {
  artifactSha256: string;
};

const plain=(text:string)=>text.replace(/\s+/g,' ').trim();
/** A rule is written with bold marks that a quotation often leaves out. */
const bare=(text:string)=>plain(text.replaceAll('**',''));
const ruleFile=/(?:docs[\\/]invariants[\\/][\w.-]+\.md|\bARCHITECTURE\.md)(?:(?::|,? (?:at )?lines? )\d+)?/g;
/** Another rule named in a citation: then the words beside it are not credited to this one. */
const namesRule=/\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+\b|\b(?:invariant|rule) \d+/i;
/** A quotation without what names its rule beside it: the rule's ID or number and the file, in any order. Undefined when nothing names it. */
function withoutCitation(text:string,{id,index}:Pick<Invariant,'id'|'index'>):string|undefined{
  const name=(flags:string)=>new RegExp(id?`(?:\\b(?:recorded )?(?:invariant|rule) )?(?<![\\w-])${id}(?![\\w-])`:`\\b(?:recorded )?(?:invariant|rule) ${index}\\b`,flags);
  // Brackets around the citation go as a whole, with words such as "in" or "line 4" in them. Files go first: one can be named after an ID.
  const words=text.replace(/[([][^()[\]]*[)\]]/g,group=>{
    const rest=group.replace(ruleFile,' ');
    return name('i').test(rest)||rest!==group&&!namesRule.test(rest)?' ':group;
  }).replace(ruleFile,' ').replace(name('gi'),' ');
  return words===text?undefined:words.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,'');
}
const sentence=(text:string)=>text.replace(/[^.!?…]$/,'$&.');
/** Whether the passage stands in the text as whole words: a piece of a word is no quotation. Only scripts that put spaces between words can tell. */
function holdsWords(text:string,item:string){
  const joined=/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{M}\p{N}_]{2}/u;
  for(let at=text.indexOf(item);at>=0;at=text.indexOf(item,at+1)){
    if(!joined.test((text[at-1]??' ')+item[0])&&!joined.test(item.at(-1)+(text[at+item.length]??' ')))return true;
  }
  return false;
}

/**
 * `requirements` are the brief's outcome and criteria. The two sides of a contradiction can stand in one criterion, so a conflict is any
 * passage quoted from them, not a whole criterion (#1097). One side can also stand in a recorded invariant (`rules`), quoted or named by its ID,
 * or in a rule of Crucible itself (`fixed`). No answer changes that one, so it is left out of the conflicts the owner chooses between.
 * A refusal repeats the reason: the owner may be the next one to read it.
 */
export function assignmentWait(value:unknown,requirements:readonly string[],rules:readonly Pick<Invariant,'index'|'id'|'rule'>[]=[],fixed:readonly string[]=[]):AssignmentWait {
  const wait=value as Partial<AssignmentWait>|undefined;
  if(!wait||!['requirements','external'].includes(wait.kind??'')||typeof wait.reason!=='string'||!wait.reason.trim()
    ||typeof wait.resumeCondition!=='string'||!wait.resumeCondition.trim()||!evidenceStrings(wait.evidence)){
    throw Error('Waiting needs its prerequisite kind, diagnosis, resume condition and observed evidence'+
      (typeof wait?.reason==='string'&&wait.reason.trim()?`. The report said: ${plain(wait.reason).slice(0,600)}`:''));
  }
  if(wait.kind==='requirements'){
    // A passage is a whole requirement or enough of one to mean something. A part of another passage is not a second side, unless it is a requirement itself.
    const quotedFrom=(texts:string[],item:string)=>texts.includes(item)||(item.length>=10||item.includes(' '))&&texts.some(text=>holdsWords(text,item));
    const brief=requirements.map(plain),inBrief=(item:string)=>quotedFrom(brief,item),inFixed=(item:string)=>!inBrief(item)&&quotedFrom(fixed.map(plain),item.replace(/^`?prototype(?:\.rule)?`?:\s*/i,''));
    const ruleOf=(item:string)=>{
      if(inBrief(item))return;
      const quoted=bare(item),rule=rules.find(rule=>{
        const {id}=rule,text=bare(rule.rule);
        if(quotedFrom([text,...(id?[id,text.replace(id,id+':')]:[])],quoted))return true;
        // Its ID and file often stand beside the quotation; the rest has to be that rule's own words.
        const words=withoutCitation(quoted,rule);
        return words!==undefined&&quotedFrom([text],words);
      });
      return rule&&(rule.id??String(rule.index));
    };
    const passages=Array.isArray(wait.conflicts)?[...new Set(wait.conflicts.map(item=>typeof item==='string'?plain(item):''))]:[];
    if(!Array.isArray(wait.conflicts)||passages.filter(item=>brief.includes(item)||!passages.some(other=>other!==item&&other.includes(item))).length<2||!passages.some(inBrief)||!passages.every(item=>inBrief(item)||inFixed(item)||ruleOf(item))){
      throw Error('Requirements waiting needs at least two different passages in conflicts, each quoted exactly from the outcome, a criterion of the brief or, for one side, a recorded invariant'+(fixed.length?' or prototype.rule':'')+': a whole one, or two or more words of it. '+
        `The reported contradiction: ${sentence(plain(wait.reason).slice(0,600))} It can go on when: ${sentence(plain(wait.resumeCondition).slice(0,300))}`);
    }
    const conflictRules=Object.fromEntries(wait.conflicts.flatMap(item=>{const rule=ruleOf(plain(item));return rule?[[item,rule]]:[];}));
    return {kind:wait.kind,reason:wait.reason,resumeCondition:wait.resumeCondition,conflicts:wait.conflicts.filter(item=>!inFixed(plain(item))),...(Object.keys(conflictRules).length?{conflictRules}:{}),evidence:wait.evidence};
  }
  return {kind:'external',reason:wait.reason,resumeCondition:wait.resumeCondition,conflicts:[],evidence:wait.evidence};
}

/**
 * A finished request in one plain sentence, which `crucible status --intake` says first. What was read before the work started
 * described the old code, so it is left out for delivered work: read later, it looked like a missing result (portal fault 186).
 */
export function deliveredResult<T extends Pick<GoalOutcomeReceipt,'key'|'status'|'deliveredCommit'|'verifiedCandidate'|'satisfaction'|'needChecks'>>(receipts:T[],
  tickets:readonly {outcome?:string;commit?:string}[]=[]):{result:string;outcomeReceipts:Omit<T,'needChecks'>[]}|undefined{
  const work=receipts.filter(receipt=>receipt.status!=='Superseded');
  if(!work.length||work.some(receipt=>receipt.status!=='Delivered'))return;
  const built=work.filter(receipt=>!receipt.satisfaction),commits=[...new Set(built.flatMap(receipt=>
    receipt.deliveredCommit??tickets.find(ticket=>ticket.outcome===receipt.key)?.commit??receipt.verifiedCandidate??[]))];
  const result=[built.length?`Delivered${commits.length?` in ${commits.join(' and ')}`:''}. The checks passed and the Verifier passed.`:'',
    ...work.flatMap(receipt=>receipt.satisfaction?[`${built.length?receipt.key+': nothing':'Nothing'} had to change: ${receipt.satisfaction.commit} already had it.`]:[])].filter(Boolean).join(' ');
  return {result,outcomeReceipts:receipts.map(receipt=>{
    if(receipt.status!=='Delivered'||receipt.satisfaction)return receipt;
    const {needChecks:_,...rest}=receipt;
    return rest;
  })};
}
