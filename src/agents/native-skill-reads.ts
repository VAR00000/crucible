import {readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {basename,isAbsolute,relative,sep} from 'node:path';
import type {FactoryStore,Intake,NativeSkillRead} from '../store.ts';
import type {NativeDelegationEvent} from './native-helpers.ts';
import {instructionRoot,readInstructionResource,instructionResourceContents} from '../contracts/engineering-skills.ts';
import {nextEvent} from './native-event-order.ts';

const normalized=(text:string)=>text.replaceAll('\r\n','\n');
const digest=(text:string)=>createHash('sha256').update(normalized(text)).digest('hex');
const within=(root:string,path:string)=>{const part=relative(root,path);return !isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep);};

// A file path or a read request is not loaded guidance. Correlate the successful
// native result with the complete source observed at start, retaining provenance.
export function observeSkillRead(store:FactoryStore,intake:Intake,event:NativeDelegationEvent):void{
  const native=intake.native!,owner=native.owner!.token,data=event.data??{},id=data.toolCallId;
  if(!id)return;
  const pending=native.pendingSkillReads??[],skills=native.skills??[];
  const same=(read:{owner:string;agent?:string;toolCallId:string})=>read.owner===owner&&read.agent===event.agentId&&read.toolCallId===id;
  if(event.type==='tool.execution_start'&&['view','factory-read_instructions'].includes(data.toolName??'')&&typeof data.arguments?.path==='string'){
    if(pending.some(same)||skills.some(skill=>skill.owner===owner&&skill.agent===event.agentId&&skill.read?.toolCallId===id))return;
    let path=data.arguments.path;
    if(data.toolName==='factory-read_instructions'){
      try{if(!native.suppliedInstructions)return;path=readInstructionResource(native.suppliedInstructions,path).path;}catch{return;}
    }
    if(!isAbsolute(path)||basename(path).toLowerCase()!=='skill.md')return;
    let content:string,instructionRevision:string|undefined;
    try{
      const actual=realpathSync(path),snapshot=native.suppliedInstructions;
      if(snapshot&&within(realpathSync(instructionRoot(snapshot)),actual)){
        const manifest=JSON.parse(readFileSync(snapshot.directory+'/instructions.json','utf8'));
        const resource=relative(snapshot.directory,actual).split(sep).join('/');
        if(!manifest.files.some((file:{path:string})=>file.path===resource))return;
        instructionRevision=snapshot.revision;
      }else if(!within(realpathSync(store.project(intake.project).repo),actual))return;
      content=normalized(readFileSync(actual,'utf8'));
    }catch{return;} // An unreadable source cannot establish complete guidance.
    const front=/^---\n([\s\S]*?)\n---(?:\n|$)/.exec(content)?.[1];
    const name=front&&/^name:\s*["']?([^\n"']+)["']?\s*$/m.exec(front)?.[1]?.trim();
    if(!name)return;
    const description=/^description:\s*["']?([^\n]+?)["']?\s*$/m.exec(front!)?.[1];
    const read:NativeSkillRead={name,path,description,owner,agent:event.agentId,toolCallId:id,sha256:digest(content),instructionRevision,
      started:{id:event.id,timestamp:event.timestamp},...(data.toolName==='factory-read_instructions'?{transport:'factoryResource' as const}:{})};
    store.updateIntake(intake.id,intake.revision,{native:{...native,pendingSkillReads:[...pending,read]}});
  }else if(event.type==='tool.execution_complete'){
    const read=pending.find(same);if(!read)return;
    if(read.started.timestamp&&event.timestamp&&Date.parse(event.timestamp)<Date.parse(read.started.timestamp))return;
    let returned=data.result?.content;
    if(read.transport==='factoryResource'){
      returned=instructionResourceContents({path:read.path,revision:read.instructionRevision,sha256:read.sha256},returned??'');
    }
    const previous=skills.find(skill=>skill.owner===owner&&skill.agent===event.agentId&&skill.path===read.path);
    const observed=nextEvent(previous?.observed,{id:event.id,timestamp:event.timestamp});
    const loaded=observed&&data.success===true&&typeof returned==='string'&&digest(returned)===read.sha256;
    const next=loaded?[...skills.filter(skill=>!(skill.owner===owner&&skill.agent===event.agentId&&skill.path===read.path)),
      {name:read.name,path:read.path,description:read.description,owner,agent:event.agentId,instructionRevision:read.instructionRevision,
        read:{toolCallId:id,sha256:read.sha256,started:read.started},observed}]:skills;
    store.updateIntake(intake.id,intake.revision,{native:{...native,pendingSkillReads:pending.filter(item=>!same(item)),skills:next}});
  }
}
