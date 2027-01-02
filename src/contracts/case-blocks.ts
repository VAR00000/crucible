export interface ClosedCase {id:string;text:string}
export function formatCaseBlock(cases:readonly ClosedCase[]):string {
  return ['```crucible-cases',JSON.stringify({cases}),'```'].join('\n');
}
/** Undefined means absent. Null means a malformed or repeated block. */
export function closedCaseBlock(markdown:string):ClosedCase[]|null|undefined {
  return scanCaseBlocks(markdown).cases;
}
export interface CaseSpan {start:number;end:number}
export function scanCaseBlocks(markdown:string) {
  let fence:{marker:string;length:number;lines?:string[];caseStart?:number}|undefined;
  let cases:ClosedCase[]|null|undefined;
  const spans:CaseSpan[]=[],comments:{offset:number;length:number}[]=[];
  // Comments are invisible, except in a list that reads as it stands: there a comment is part of a case's text.
  const opening='```crucible-cases',closing=/\n``` *\r?(?=\n|$)/g,rest=/ *\r?\n/y;
  // Each search goes on from the last hit, so a long text is read once.
  const next=(text:string,from:number,last:number)=>last<0||last>=from?last:markdown.indexOf(text,from);
  let visible='',shown=0,lineStart=true,comment=markdown.indexOf('<!--'),block=markdown.indexOf(opening),close:RegExpExecArray|null|undefined;
  for(let at=0;comment>=0;comment=next('<!--',at,comment),block=next(opening,at,block)){
    if(block>=0&&block<comment){
      at=rest.lastIndex=block+opening.length;
      if(block>shown?markdown[block-1]!=='\n':!lineStart)continue;
      if(!rest.test(markdown))continue;
      const body=rest.lastIndex;
      if(close===undefined||close&&close.index<body-1){closing.lastIndex=body-1;close=closing.exec(markdown);}
      if(close&&readCases(markdown.slice(body,close.index)))at=close.index+close[0].length;
    }else{
      const end=markdown.indexOf('-->',comment+4);
      if(comment>shown)lineStart=markdown[comment-1]==='\n';
      visible+=markdown.slice(shown,comment);
      at=shown=end<0?markdown.length:end+3;
      comments.push({offset:visible.length,length:shown-comment});
    }
  }
  visible+=markdown.slice(shown);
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
export function readCases(json:string):ClosedCase[]|null {
  try{return validatedClosedCases(JSON.parse(json)?.cases)??null;}catch{return null;}
}
export function validatedClosedCases(value:unknown):ClosedCase[]|undefined {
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
