// How a stopped outcome reads to a person: pure text rules shared by the dashboard, `status` and ticket comments.

/** Markdown markers removed from text shown as plain text. */
export function plainText(text:string):string{
  return text.replace(/\*\*|__/g,'').replace(/`([^`\n]*)`/g,'$1').replace(/^#{1,6}\s+/gm,'');
}

/** A recorded architecture rule a finding refers to: its number, short title and full text. */
export interface Rule {index:number;title:string;text:string}
const INVARIANT=/Architecture invariant (\d+) \("([\s\S]*?)"\) is (violated|changed[^.]*)\.\s*(?:Evidence:\s*)?/;

/** A recorded rule by number: its short title is the bold lead ("**Title.** ..."), else its first sentence cut to about 60 characters. */
export function ruleOf(index:number,rule:string):Rule{
  const text=plainText(rule).replace(/\s+/g,' ').trim();
  const bold=/^\*\*([^*]+?)\.?\*\*/.exec(rule.trim())?.[1]?.trim();
  const title=bold??clip(text.split(/(?<=[.!?])\s/)[0]!.replace(/\.$/,''),60);
  return {index,title:title.replace(/\.$/,'').trim(),text};
}

/** A finding split into the rule it cites (by number and title) and what differs: its evidence. */
export function readFinding(finding:string):{rule?:Rule;status?:string;evidence:string}{
  const match=INVARIANT.exec(finding);
  if(!match)return {evidence:plainText(finding).trim()};
  const evidence=plainText(finding.slice(0,match.index)+finding.slice(match.index+match[0].length)).trim();
  return {rule:ruleOf(Number(match[1]),match[2]!),status:match[3],evidence};
}

/** How the dashboard names a recorded rule everywhere: by number and short title, or by number alone when its text is unknown. */
export const ruleName=(rule:Pick<Rule,'index'>&{title?:string})=>`Invariant ${rule.index}`+(rule.title?`: ${rule.title}`:'');

/** A finding in one readable line: the rule by number and title instead of its full text, then the evidence. */
export function readableFinding(finding:string):string{
  const read=readFinding(finding);
  return read.rule?`Invariant ${read.rule.index} (${read.rule.title}) ${read.status}${read.evidence?': '+read.evidence:''}`:read.evidence;
}

/** Every invariant citation in a longer text rewritten by number and title, markdown removed. */
export function readableText(text:string):string{
  return plainText(text.replace(new RegExp(INVARIANT.source,'g'),(_all,index:string,body:string,status:string)=>
    `Invariant ${index} (${ruleOf(Number(index),body).title}) ${status}: `));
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
