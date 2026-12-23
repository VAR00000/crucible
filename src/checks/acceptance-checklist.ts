import {createHash} from 'node:crypto';

export interface AcceptanceItem {text:string;met:boolean}
export interface AcceptanceUpdate {ticked:string[];complete:boolean;conflict?:string;repeated?:string[]}

const heading='<!-- crucible:acceptance -->\n## Acceptance\n',end='<!-- /crucible:acceptance -->';
const checkboxPrefix='- [';
const checkboxLine=(text:string,state=' ')=>`${checkboxPrefix}${state}] ${text}\n`;
export const acceptanceSection=(items:string[])=>heading+items.map(item=>checkboxLine(item)).join('')+end;
export const acceptanceHash=(text:string)=>createHash('sha256').update(text).digest('hex');
export const acceptanceBodyHash=(body:string,offset:number)=>acceptanceHash(`GitHub issue body at ${offset}\0${body}`);

export const repeatedAcceptance=(labels:string[]):string[]=>[...new Set(labels)].filter(label=>labels.indexOf(label)!==labels.lastIndexOf(label));

/** Use the position and exact body recorded at creation. Only the registered state characters may differ. */
export function planAcceptanceUpdate(body:string,items:AcceptanceItem[],writtenHash?:string,offset?:number):AcceptanceUpdate & {body:string}{
  const labels=items.map(item=>item.text);
  const duplicates=new Set(repeatedAcceptance(labels.map(label=>label.trim())));
  const repeated=[...new Set(items.filter(item=>item.met).map(item=>item.text.trim()).filter(label=>duplicates.has(label)))];
  const conflict={body,ticked:[],complete:false,repeated,conflict:'Crucible could not verify the issue body against the one it wrote at planning.'};
  if(!writtenHash||offset===undefined||!Number.isSafeInteger(offset)||offset<0||!body.startsWith(heading,offset))return conflict;

  const ticked:string[]=[],desired:string[]=[];
  let cursor=offset+heading.length;
  for(const {text,met} of items){
    const state=body[cursor+checkboxPrefix.length];
    if(state!==' '&&state!=='x'&&state!=='X')return conflict;
    const line=checkboxLine(text,state);
    if(!body.startsWith(line,cursor))return conflict;
    cursor+=line.length;
    const tick=state===' '&&met&&!duplicates.has(text.trim());
    if(tick)ticked.push(text);
    desired.push(tick?checkboxLine(text,'x'):line);
  }
  if(!body.startsWith(end,cursor))return conflict;
  const prefix=body.slice(0,offset),suffix=body.slice(cursor+end.length);
  if(acceptanceBodyHash(prefix+acceptanceSection(labels)+suffix,offset)!==writtenHash)return conflict;
  return {body:prefix+heading+desired.join('')+end+suffix,ticked,complete:!repeated.length,repeated};
}
