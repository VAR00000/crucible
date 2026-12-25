import {closeSync,fstatSync,openSync,readSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {describeCodexItem} from '../agents/codex-activity.ts';
import {describeCommand,rawCommand,shortPath} from '../platform/command-description.ts';
import {plainApostrophes} from '../checks/role-result.ts';

/** What a native role last did, read from its retained stdout.log. */
export interface RoleLog {now?:string; final?:string; at?:string; /** The raw shell command behind `now`, when `now` describes one. */ command?:string}

const cache=new Map<string,{key:string;value:RoleLog}>();
const limit=512*1024;
const clean=(value:string,max:number)=>{
  const text=value.replace(/\s+/g,' ').trim();
  return text.length>max?text.slice(0,max-1).trimEnd()+'…':text;
};
const substantive=(text:string)=>text.trim().replace(
  /^(?:I(?:['’]ll| will| am going to)|I['’]m going to) (?:use|read|load|follow)\b[^.!?]*\bskills?\b[^.!?]*(?:[.!?](?=\s|$)|$)\s*/i,'');

function tail(path:string,size:number):string{
  const length=Math.min(size,limit),buffer=Buffer.alloc(length),fd=openSync(path,'r');
  try{readSync(fd,buffer,0,length,size-length);}finally{closeSync(fd);}
  const text=buffer.toString('utf8');
  return size>length?text.slice(text.indexOf('\n')+1):text;
}

/** Copilot names its tools in lower case and passes a file as `path`; each reads like the same tool of the other CLIs (#1216). */
const copilotTools:Record<string,string>={bash:'Bash',powershell:'PowerShell',view:'Read',edit:'Edit',create:'Write',str_replace_editor:'Edit',
  grep:'Grep',glob:'Glob',task:'Task',web_fetch:'WebFetch',web_search:'WebSearch',update_todo:'TodoWrite'};
function toolRequest(request:{name?:unknown;arguments?:unknown}){
  const input=(request.arguments&&typeof request.arguments==='object'?request.arguments:{}) as Record<string,unknown>;
  const given=typeof request.name==='string'?request.name:'a tool';
  const name=given==='str_replace_editor'&&input.command==='view'?'Read':Object.hasOwn(copilotTools,given)?copilotTools[given]!:given;
  return {name,input};
}

/** The raw shell command of a tool request, kept behind its description. */
export function toolCommand(request:{name?:unknown;arguments?:unknown}):string|undefined{
  const {name,input}=toolRequest(request);
  return ['Bash','PowerShell','shell'].includes(name)&&typeof input.command==='string'&&input.command.trim()?
    clean(rawCommand(input.command),2000):undefined;
}

/** A plain description of one tool request. */
export function describeTool(request:{name?:unknown;arguments?:unknown}):string{
  const {name,input}=toolRequest(request);
  const text=(value:unknown)=>typeof value==='string'?clean(value.split(/\r?\n/)[0]!,140):'';
  switch(name){
    case 'Bash':case 'PowerShell':case 'shell':
      return text(input.description)||(typeof input.command==='string'&&input.command.trim()?describeCommand(input.command):'Running a command');
    case 'Edit':case 'MultiEdit':case 'Write':case 'NotebookEdit':return 'Editing '+shortPath(input.file_path??input.notebook_path??input.path);
    case 'Read':return 'Reading '+shortPath(input.file_path??input.path);
    case 'Grep':return 'Searching for '+(text(input.pattern)||'text');
    case 'Glob':return 'Finding files matching '+(text(input.pattern)||'a pattern');
    case 'Agent':case 'Task':return 'Delegating: '+(text(input.description)||'a subtask');
    case 'TodoWrite':return 'Updating its task list';
    case 'WebFetch':case 'WebSearch':return 'Looking up '+(text(input.url)||text(input.query)||'a reference');
  }
  return 'Using '+(name.startsWith('mcp__')?name.split('__').at(-1):name);
}

/** The prose of a reply, without a trailing JSON result; a bare result is summarized. */
export function replyProse(content:string):string|undefined{
  let text=content.trim();
  const fenced=/```(?:json)?[ \t]*\r?\n[\s\S]*?\r?\n\s*```$/.exec(text);
  if(fenced&&/^\s*```(?:json)?\s*[{[]/.test(fenced[0]))text=text.slice(0,fenced.index).trim();
  for(let index=text.startsWith('{')?0:text.indexOf('\n{');index>=0;index=text.indexOf('\n{',index+1)){
    try{
      const value=JSON.parse(plainApostrophes(text.slice(index)));
      if(value&&typeof value==='object'){
        text=text.slice(0,index).trim();
        if(!text){
          if(typeof value.pass==='boolean')
            return value.pass?'Returned a passing verdict':'Returned a rejecting verdict'+
              (Array.isArray(value.findings)&&value.findings.length?' with '+value.findings.length+' findings':'');
          if(typeof value.candidate==='string')return 'Submitted candidate '+value.candidate.slice(0,7);
          return;
        }
        break;
      }
    }catch{/* Not the trailing result yet. */}
  }
  return text?clean(text,700):undefined;
}

export function roleLog(directory:string):RoleLog|undefined{
  const path=join(directory,'stdout.log');
  let size:number,mtime:Date;
  try{({size,mtime}=statSync(path));}catch{return;}
  const key=size+':'+mtime.getTime(),hit=cache.get(path);
  if(hit?.key===key)return hit.value;
  let now:string|undefined,final:string|undefined,command:string|undefined;
  try{
    for(const line of tail(path,size).split(/\r?\n/)){
      let event;
      try{event=JSON.parse(line);}catch{continue;}
      if(event?.type!=='assistant.message'||event.agentId)continue;
      const requests=Array.isArray(event.data?.toolRequests)?event.data.toolRequests:[];
      const content=typeof event.data?.content==='string'?event.data.content:'';
      if(requests.length){now=describeTool(requests.at(-1));command=toolCommand(requests.at(-1));}
      else if(content.trim()){
        const prose=substantive(replyProse(content)??'');
        if(prose){final=prose;now='Said: '+clean(prose,700);command=undefined;}
      }
    }
  }catch{return;}
  const value={now,final,at:mtime.toISOString(),...(command?{command}:{})};
  cache.set(path,{key,value});
  if(cache.size>400)cache.delete(cache.keys().next().value!);
  return value;
}

interface Journal extends RoleLog {
  identity:string;
  offset:number;
  head:Buffer;
  anchor:Buffer;
  partial:Buffer[];
  /** A record grew past the limit: its bytes are dropped up to the next newline. */
  skipping?:boolean;
}
const journals=new Map<string,Journal>();
/** The most of one unterminated record kept between refreshes; a longer record is dropped, the next one still reads. */
export const JOURNAL_PARTIAL_LIMIT=1024*1024;
/** Bytes of an unfinished record kept for a worker directory's journal (for tests). */
export const journalPartialBytes=(directory:string)=>(journals.get(join(directory,'codex-events.jsonl'))?.partial??[]).reduce((sum,part)=>sum+part.length,0);
const chunksPerRefresh=4;

/**
 * What a Codex worker last did, from its retained codex-events.jsonl (its stdout.log is written only when a turn ends).
 * The journal is read incrementally; a long command whose output pushes its item/started far back keeps showing.
 */
export function codexLog(directory:string):RoleLog|undefined{
  const path=join(directory,'codex-events.jsonl');
  let seen=journals.get(path);
  try{
    const fd=openSync(path,'r');
    try{
      const stat=fstatSync(fd,{bigint:true}),size=Number(stat.size);
      const identity=`${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
      // A truncate followed by new writes can reach the old offset before we poll.
      const matches=(sample:Buffer,position:number)=>{
        if(!sample.length)return true;
        const bytes=Buffer.allocUnsafe(sample.length);
        return readSync(fd,bytes,0,bytes.length,position)===bytes.length&&bytes.equals(sample);
      };
      if(!seen||seen.identity!==identity||size<seen.offset||
        !matches(seen.head,0)||!matches(seen.anchor,seen.offset-seen.anchor.length)){
        seen={identity,offset:0,head:Buffer.alloc(0),anchor:Buffer.alloc(0),partial:[]};
        journals.set(path,seen);
        if(journals.size>400)journals.delete(journals.keys().next().value!);
      }
      for(let chunk=0;chunk<chunksPerRefresh&&seen.offset<size;chunk++){
        const buffer=Buffer.allocUnsafe(Math.min(limit,size-seen.offset));
        const count=readSync(fd,buffer,0,buffer.length,seen.offset);
        if(!count)break;
        const bytes=buffer.subarray(0,count);
        let start=0;
        for(let end=bytes.indexOf(10);end>=0;end=bytes.indexOf(10,start)){
          const last=bytes.subarray(start,end);
          const line=seen.partial.length?Buffer.concat([...seen.partial,last]):last;
          seen.partial=[];
          start=end+1;
          if(seen.skipping){seen.skipping=false;continue;}
          try{
            const event=JSON.parse(line.toString('utf8'));
            if(event?.method!=='item/started'&&event?.method!=='item/completed')continue;
            const item=event.params?.item, completed=event.method==='item/completed';
            let described=describeCodexItem(item,completed);
            const command=item?.type==='commandExecution'&&typeof item.command==='string'&&item.command.trim()?clean(rawCommand(item.command),2000):undefined;
            if(item?.type==='agentMessage'&&completed&&typeof item.text==='string'){
              const prose=substantive(item.text);
              described=prose?'Said: '+clean(prose,700):undefined;
            }else if(described&&command&&completed&&Number.isInteger(item.exitCode)){
              described=(described.startsWith('Running ')?'Ran '+described.slice('Running '.length):described)+' · exit '+item.exitCode;
            }
            if(described){seen.now=described;seen.command=command;seen.at=stat.mtime.toISOString();}
          }catch{/* A malformed record does not hide later activity. */}
        }
        if(start<count&&!seen.skipping){
          seen.partial.push(Buffer.from(bytes.subarray(start)));
          if(seen.partial.reduce((sum,part)=>sum+part.length,0)>JOURNAL_PARTIAL_LIMIT){seen.partial=[];seen.skipping=true;}
        }
        if(seen.offset<256)seen.head=Buffer.concat([seen.head,bytes.subarray(0,256-seen.offset)]);
        seen.offset+=count;
        const suffix=bytes.subarray(Math.max(0,count-64));
        seen.anchor=count>=64?Buffer.from(suffix):
          Buffer.concat([seen.anchor.subarray(Math.max(0,seen.anchor.length+count-64)),suffix]);
      }
    }finally{closeSync(fd);}
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT'){
      journals.delete(path);
      return;
    }
  }
  return seen?.now?{now:seen.now,at:seen.at,...(seen.command?{command:seen.command}:{})}:undefined;
}
