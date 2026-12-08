import {suppliedAssignment} from './invariant-verdict.ts';

export interface ClosedCase {id:string;text:string}

export function formatCaseBlock(cases:readonly ClosedCase[]):string {
  return ['```crucible-cases',JSON.stringify({cases}),'```'].join('\n');
}

interface CaseSpan {start:number;end:number}

/** Undefined means absent. Null means a malformed or repeated block. */
export function closedCaseBlock(markdown:string):ClosedCase[]|null|undefined {
  return scanCaseBlocks(markdown).cases;
}

function scanCaseBlocks(markdown:string) {
  let fence:{marker:string;length:number;lines?:string[];caseStart?:number}|undefined;
  let cases:ClosedCase[]|null|undefined;
  const spans:CaseSpan[]=[],comments:{offset:number;length:number}[]=[];
  let removed=0;
  const visible=markdown.replace(/<!--[\s\S]*?(?:-->|$)/g,(comment:string,index:number)=>{
    comments.push({offset:index-removed,length:comment.length});
    removed+=comment.length;
    return '';
  });
  // Fence recognition runs on visible Markdown. Translate its spans back to the original text for publication.
  let commentIndex=0,hidden=0;
  const originalOffset=(position:number)=>{
    while(comments[commentIndex]&&comments[commentIndex]!.offset<position)hidden+=comments[commentIndex++]!.length;
    return position+hidden;
  };
  for(const entry of visible.matchAll(/[^\n]+(?:\n|$)|\n/g)){
    const line=entry[0].replace(/\r?\n$/,'');
    const marker=/^ {0,3}(`{3,}|~{3,})([\s\S]*)$/.exec(line);
    const caseInfo=marker?.[2]?.trim().split(/\s+/,1)[0]==='crucible-cases';
    if(fence){
      if(marker&&marker[1]![0]===fence.marker&&marker[1]!.length>=fence.length&&/^[ \t]*$/.test(marker[2]!)){
        if(fence.lines)cases=cases===undefined&&/^``` *$/.test(line)?readCases(fence.lines.join('\n')):null;
        if(fence.caseStart!==undefined)spans.push({start:fence.caseStart,end:originalOffset(entry.index+entry[0].length)});
        fence=undefined;
      }else if(fence.lines)fence.lines.push(line);
      else if(caseInfo){
        cases=null;
        fence.caseStart??=originalOffset(entry.index);
      }
    }else if(marker&&!(marker[1]![0]==='`'&&marker[2]!.includes('`'))){
      fence={marker:marker[1]![0]!,length:marker[1]!.length};
      if(caseInfo)fence.caseStart=originalOffset(entry.index);
      if(/^```crucible-cases *$/.test(line))fence.lines=[];
      else if(caseInfo)cases=null;
    }
  }
  if(fence?.caseStart!==undefined)spans.push({start:fence.caseStart,end:markdown.length});
  return {cases:fence?.lines?null:cases,spans};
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

export function omitCaseBlocks(parts:readonly string[]):string[] {
  const {spans}=scanCaseBlocks(parts.join('\n'));
  // A fence can span multiple acceptance entries. Remove its intersection with each entry.
  let start=0,index=0;
  return parts.map(part=>{
    const end=start+part.length;
    let kept='',cursor=start;
    while(spans[index]&&spans[index]!.start<end){
      const span=spans[index]!;
      kept+=part.slice(cursor-start,Math.max(cursor,span.start)-start);
      cursor=Math.max(cursor,span.end);
      if(span.end>end)break;
      index++;
    }
    const result=cursor===start?part:(kept+part.slice(cursor-start)).trimEnd();
    start=end+1;
    return result;
  });
}

/** Case blocks belong to the local brief and are omitted from text published to the tracker. */
export function withoutCaseBlocks(markdown:string):string {
  return omitCaseBlocks([markdown])[0]!;
}
