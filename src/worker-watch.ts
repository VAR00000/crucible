import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import type {FactoryStore} from './store.ts';
import {factoryPaneTitle,reportFactoryPane,tint} from './terminal-appearance.ts';

export async function watchWorker(store:FactoryStore,id:string,once=false):Promise<void>{
  let revision=-1,directory='',phase='',model='';
  const offsets=new Map<string,number>();
  console.log(tint('Watch only · send instructions through the main Orchestrator conversation · Ctrl+C closes this view.','muted'));
  do{
    const job=store.get(id);
    if(job.revision!==revision){
      const phaseTone=['Delivered','Completed','Contributed'].includes(job.phase)?'success':job.phase==='Waiting'||job.phase==='Paused'?'warning':job.phase==='Cancelled'?'muted':'tool';
      console.log(`\n${tint(job.outcome,'title')}\n${tint(job.phase,phaseTone)} · job ${job.id} · owner ${job.generation}`);
      const status=['Delivered','Completed','Contributed','Cancelled'].includes(job.phase)?'done':['Waiting','Paused'].includes(job.phase)?'idle':'working';
      for(const finding of job.feedback??[])console.log(tint(finding,'warning'));
      if(job.waiting)console.log(`${tint(job.waiting.reason,'warning')}\nResume condition: ${job.waiting.resumeCondition}`);
      if(job.deliveredCommit)console.log(tint(`Delivered: ${job.deliveredCommit}`,'success'));
      const previous=store.history(id).toReversed().find(item=>item.details?.directory);
      directory=job.invocation?.spec.directory??String(previous?.details?.directory??directory);
      const role=job.invocation?.kind??previous?.details?.role;
      const label=role==='verifier'?'Verifier':'Developer',name=factoryPaneTitle(label,job.outcome);
      console.log(tint('Agent: '+name,'accent'));
      reportFactoryPane(label,status,name,job.outcome);
      if(job.phase==='Waiting')console.log(tint('The orchestrator retains this problem. Send questions or corrections in the main conversation.','warning'));
      if(role)console.log(tint(`Activity: ${role}${directory?' · '+directory:''}`,'muted'));
      revision=job.revision;phase=job.phase;
    }
    for(const name of ['stdout.log','stderr.log']){
      const file=join(directory,name);if(!directory||!existsSync(file))continue;
      const content=readFileSync(file,'utf8'),offset=offsets.get(file)??0,complete=content.lastIndexOf('\n')+1;
      for(const line of content.slice(offset,complete).split(/\r?\n/).filter(Boolean)){
        let event;try{event=JSON.parse(line);}catch{console.log(name==='stderr.log'?tint(line,'error'):line);continue;}
        const data=event.data??{};
        if(typeof data.model==='string'&&data.model!==model){model=data.model;console.log(tint('Model: '+model,'accent'));}
        if(event.type==='session.start'&&data.model)continue;
        else if(event.type==='session.model_change')console.log(tint('Model: '+(data.newModel??data.model??'changed'),'accent'));
        else if(event.type==='assistant.message')console.log(tint('Agent','accent')+': '+String(data.content??''));
        else if(event.type==='tool.execution_start')console.log(`\n${tint('Tool','tool')}: ${data.toolName??'tool'} ${JSON.stringify(data.arguments??{})}`);
        else if(event.type==='tool.execution_complete'){
          const label=data.success===true?'Tool OK':data.success===false?'Tool failed':'Tool result';
          const tone=data.success===true?'success':data.success===false?'error':'muted';
          console.log(tint(label,tone)+': '+String(data.result?.content??(data.success===true?'Tool completed':data.success===false?'Tool reported a problem':'Tool finished')).slice(0,4000));
        }
        else if(event.status&&Array.isArray(event.findings))console.log(tint(`Quality: ${event.status}`,event.status==='passed'||event.status==='pass'?'success':'warning')+'\n'+event.findings.join('\n'));
        else if(event.candidate)console.log(tint('Submitted candidate: '+event.candidate,'success'));
      }
      offsets.set(file,complete);
    }
    if(once)break;
    await setTimeout(500);
  }while(true);
}
