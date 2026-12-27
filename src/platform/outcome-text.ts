// How a stopped outcome reads to a person: pure text rules shared by the dashboard, `status` and ticket comments.

/**
 * Code without its backticks. A sign alone, such as the argument `.`, reads as a slip of the pen without any quotes.
 * What stands between two pieces of code is no code, also after a lone backtick. `plainText` in tools/dashboard/view.js reads it the same way.
 */
const plainCode=(text:string)=>text.replace(
  /(?<![\p{L}\p{N})\]}])`(?!\s)([^`\p{L}\p{N}\n]+)(?<!\s)`(?![\p{L}\p{N}([{])|`(?!\s)(?=[^`\n]*[\p{L}\p{N}])([^`\n]+)(?<!\s)`/gu,
  (_all,sign?:string,code?:string)=>code??`“${sign}”`);
/** Markdown markers removed from text shown as plain text. */
export function plainText(text:string):string{
  return plainCode(text.replace(/\*\*|__/g,'')).replace(/^#{1,6}\s+/gm,'');
}

/** Findings that Crucible writes for the agent that has to act on them, in words for a person. */
const forPeople:[RegExp,string][]=[
  [/^Independent verifier did not complete successfully\.?/,'The Verifier stopped before it gave a verdict, so the work is neither approved nor rejected.'],
  [/^Assignment admission is unresolved: /,"Crucible could not use the Developer's report. "],
  [/Requirements waiting needs at least two different passages in conflicts, [\s\S]*? words of it\. /,'It says that the request contradicts itself, but does not quote both sides. '],
  [/Waiting needs its prerequisite kind, diagnosis, resume condition and observed evidence\.? ?/,'It says that it waits, but not for what, why and until when. '],
  [/The ticket probe reached its (?:token budget|time limit)\./g,'This short look ran into its own limit.'],
  [/Once the target worktree is clean, choose Re-check to retry publication\./g,'Choose Re-check once that folder has no uncommitted changes. Crucible then delivers there.'],
  // A whole commit number fills two lines on a phone. One inside an address or a path stays whole.
  [/(?<![\w/@.-])([0-9a-f]{8})[0-9a-f]{32}(?![\w/-])/g,'$1'],
  // The commit the Developer worked on tells an owner nothing.
  [/\s*\(base [0-9a-f]{7,}[^)]*\)/,''],
];
const personal=(text:string)=>forPeople.reduce((said,[inner,plain])=>said.replace(inner,plain),text).trim();
/** A longer text on one line in words for a person, without bold and code signs. */
export const plainLine=(text:string)=>personal(plainCode(text.replace(/\*\*/g,'')).replace(/`/g,'').replace(/\s+/g,' ').trim());

/** A recorded architecture rule a finding refers to: its number, short title and full text. */
export interface Rule {index:number;/** The name the project gave it, such as PRICE-001: its number then says nothing. */id?:string;title:string;text:string}
const INVARIANT=/Architecture invariant (\d+) \("([\s\S]*?)"\) is (violated|changed[^.]*)\.\s*(?:Evidence:\s*)?/;

/** A recorded rule by number: its short title is the bold lead ("**Title.** ..."), else its first sentence cut to about 60 characters. */
export function ruleOf(index:number,rule:string):Rule{
  const text=plainText(rule).replace(/\s+/g,' ').trim(),id=/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+\b/.exec(text)?.[0];
  const bold=/^\*\*([^*]+?)\.?\*\*/.exec(rule.trim())?.[1]?.trim();
  const named=bold??clip(text.split(/(?<=[.!?])\s/)[0]!.replace(/\.$/,''),60);
  const title=id&&named.startsWith(id)?named.slice(id.length).replace(/^[\s:.,-]+/,''):named;
  return {index,...(id?{id}:{}),title:title.replace(/\.$/,'').trim(),text};
}

/** A finding split into the rule it cites (by number and title) and what differs: its evidence. */
export function readFinding(finding:string):{rule?:Rule;status?:string;evidence:string}{
  const match=INVARIANT.exec(finding);
  if(!match)return {evidence:plainText(finding).trim()};
  const evidence=plainText(finding.slice(0,match.index)+finding.slice(match.index+match[0].length)).trim();
  return {rule:ruleOf(Number(match[1]),match[2]!),status:match[3],evidence};
}

/** How the dashboard names a recorded rule everywhere: by its ID or number and short title, or by number alone when its text is unknown. */
export const ruleName=(rule:Pick<Rule,'index'|'id'>&{title?:string})=>(rule.id?`Rule ${rule.id}`:`Invariant ${rule.index}`)+(rule.title?`: ${rule.title}`:'');
/** A citation in a sentence: the rule by name, and what happened to it. An owner knows the ID, not the rule's text. */
const cited=({id,index,title}:Rule,status:string)=>id?`Your rule ${id} is ${status==='violated'?'broken':status}`:`Invariant ${index} (${title}) ${status}`;

/** A finding in one readable line: the rule by number and title instead of its full text, then the evidence. */
export function readableFinding(finding:string):string{
  const read=readFinding(finding);
  return personal(read.rule?cited(read.rule,read.status!)+(read.evidence?': '+read.evidence:''):read.evidence);
}

/** Every invariant citation in a longer text rewritten by number and title, markdown removed. */
export function readableText(text:string):string{
  return personal(plainText(text.replace(new RegExp(INVARIANT.source,'g'),(_all,index:string,body:string,status:string)=>
    cited(ruleOf(Number(index),body),status)+': ')));
}

export function clip(text:string,limit:number):string{
  const flat=text.replace(/\s+/g,' ').trim();
  if(flat.length<=limit)return flat;
  const cut=flat.slice(0,limit-1),space=cut.lastIndexOf(' ');
  return (space>limit*0.6?cut.slice(0,space):cut).replace(/[\s,;:.—-]+$/,'')+'…';
}

/** A stopped ticket's reason in one sentence, without the "Waits for x, which is blocked:" chain. */
export function shortReason(reason:string,limit=200):string{
  return clip(readableText(reason.replace(/^(Waits for [^,]+, which is blocked: )+/,'')),limit);
}

/** The tickets that themselves stopped and kept this one from starting, through prerequisites that never started either. */
export function blockedRoots(receipts:{key:string;blockedBy?:string[]}[],key:string,seen=new Set<string>()):string[]{
  const receipt=receipts.find(entry=>entry.key===key);
  if(!receipt?.blockedBy?.length||seen.has(key))return [];
  seen.add(key);
  const roots=receipt.blockedBy.flatMap(dependency=>{
    const deeper=blockedRoots(receipts,dependency,seen);
    return deeper.length?deeper:[dependency];
  });
  seen.delete(key);
  return [...new Set(roots)];
}
