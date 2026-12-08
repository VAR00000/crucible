import {suppliedAssignment} from './invariant-verdict.ts';

export interface ClosedCase {id:string;text:string}

export function formatCaseBlock(cases:readonly ClosedCase[]):string {
  return ['```crucible-cases',JSON.stringify({cases}),'```'].join('\n');
}

/** Undefined means absent. Null means a malformed or repeated block. */
export function closedCaseBlock(markdown:string):ClosedCase[]|null|undefined {
  let fence:{marker:string;length:number;lines?:string[]}|undefined;
  let cases:ClosedCase[]|null|undefined;
  const visible=markdown.replace(/<!--[\s\S]*?(?:-->|$)/g,'');
  for(const line of visible.split(/\r?\n/)){
    const marker=/^ {0,3}(`{3,}|~{3,})([\s\S]*)$/.exec(line);
    const caseInfo=marker?.[2]?.trim().split(/\s+/,1)[0]==='crucible-cases';
    if(fence){
      if(marker&&marker[1]![0]===fence.marker&&marker[1]!.length>=fence.length&&/^[ \t]*$/.test(marker[2]!)){
        if(fence.lines)cases=cases===undefined&&/^``` *$/.test(line)?readCases(fence.lines.join('\n')):null;
        fence=undefined;
      }else if(fence.lines)fence.lines.push(line);
      else if(caseInfo)cases=null;
    }else if(marker&&!(marker[1]![0]==='`'&&marker[2]!.includes('`'))){
      fence={marker:marker[1]![0]!,length:marker[1]!.length};
      if(/^```crucible-cases *$/.test(line))fence.lines=[];
      else if(caseInfo)cases=null;
    }
  }
  return fence?.lines?null:cases;
}

function readCases(json:string):ClosedCase[]|null {
  try{return validatedClosedCases(JSON.parse(json)?.cases)??null;}catch{return null;}
}

function validatedClosedCases(value:unknown):ClosedCase[]|undefined {
  if(!Array.isArray(value)||!value.length)return;
  const cases:ClosedCase[]=[],seen=new Set<string>();
  for(const entry of value){
    const {id,text}=entry??{};
    if(typeof id!=='string'||!id||/\s/.test(id)||seen.has(id)||
      typeof text!=='string'||!text.trim()||/[\r\n\u2028\u2029]/.test(text))return;
    seen.add(id);
    cases.push({id,text});
  }
  return cases;
}

export function briefCaseList({outcome,acceptance}:{outcome?:unknown;acceptance?:unknown}):ClosedCase[]|null|undefined {
  return closedCaseBlock([outcome,...(Array.isArray(acceptance)?acceptance:[])].filter(item=>typeof item==='string').join('\n'));
}

/** Accepted corrections supersede earlier case blocks, including the original brief's block. */
export function effectiveCaseList(original:ClosedCase[]|null|undefined,amendments:readonly string[]):ClosedCase[]|null|undefined {
  for(const text of amendments.toReversed()){
    const cases=closedCaseBlock(text);
    if(cases!==undefined)return cases;
  }
  return original;
}

export function verificationCaseList(input:string|undefined):ClosedCase[]|undefined {
  const marker='\n\nVerification candidate:\n',start=input?.lastIndexOf(marker)??-1;
  if(input&&start>=0)try{
    const binding=JSON.parse(input.slice(start+marker.length));
    if(Object.hasOwn(binding,'caseList'))return validatedClosedCases(binding.caseList);
  }catch{return;}
  return briefCaseList(suppliedAssignment(input)??{})??undefined;
}
