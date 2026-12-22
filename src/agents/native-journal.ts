import {existsSync,readFileSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {FactoryStore,NativeInput} from '../store.ts';
import {readCodexGoalInput,type CodexGoalCursor} from './codex-goal-input.ts';
const codexGoalProgress=new WeakMap<FactoryStore,Map<string,CodexGoalCursor>>();

export const nativeBootstrap='Load factory-context. Answer and retain any unfinished captured human turn; otherwise report the current goal and job status, then await the human.';
export const nativeStopContinuation='Retain the captured human turn using factory-context and factory-answer before ending. Refresh stale context; do not ask the human to repeat an already recorded steering message.';
export const nativePlanningFeedback='Factory planning feedback\n';
const isStopContinuation=(text:string)=>text===nativeStopContinuation||text.startsWith(nativePlanningFeedback);

const newGoalQuotes = new Map([['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’']]);

export function explicitNativeNewGoal(text: string): boolean {
  const closing = newGoalQuotes.get(text[0] ?? '');
  const request = closing && text.endsWith(closing) ? text.slice(1, -1).trim() : text;
  return /^\/?new(?:\s+goal)?(?:\s|:|$)/i.test(request)
    || /^(?:please\s+)?(?:start|create|begin)\s+(?:a\s+)?(?:new|separate|another)\s+(?:goal|task|project|assignment)\b/i.test(request);
}

export function captureNativeInput(store:FactoryStore,id:string,prompt:string,event?:string,bootstrap=nativeBootstrap,
 origin?:{human:true;clarification?:NativeInput['clarification'];intentRevisions?:Record<string,number>;codexGoal?:{cursor:CodexGoalCursor;paused?:boolean}}):void{
  const intake=store.intake(id),text=prompt.trim(),initial=!origin?.human&&text===bootstrap,delegate=/^\/?implement[.!]?$/i.test(text);
  if(origin?.codexGoal&&intake.native?.codexGoalJournal?.identity===origin.codexGoal.cursor.identity
   &&intake.native.codexGoalJournal.offset>=origin.codexGoal.cursor.offset)return;
  let ordinaryCursor:CodexGoalCursor|undefined;
  if(origin?.human&&!origin.codexGoal&&intake.native?.backend?.cli==='codex'&&intake.native.codexSession){
    const source=intake.native.codexSession,prefix=`codex:${source.id}:`,message=event?.startsWith(prefix)?event.slice(prefix.length):undefined;
    const observed=readCodexGoalInput(source,undefined,message);
    const saved=intake.native.codexGoalJournal;
    if(saved&&observed.cursor&&(saved.identity!==observed.cursor.identity||saved.offset>observed.cursor.offset))
      throw Error('Native Codex goal journal identity changed');
    if(observed.messageOffset!==undefined&&observed.cursor){
      if((intake.native.codexGoalJournal?.offset??-1)>observed.messageOffset)return;
      ordinaryCursor={...observed.cursor,offset:observed.messageOffset};
    }else ordinaryCursor=intake.native.codexGoalJournal;
  }
  if(!origin?.human&&isStopContinuation(text))return;
  const machinePending=!!intake.native?.input&&!intake.native.input.human&&isStopContinuation(intake.native.input.prompt);
  if(initial&&intake.native?.input&&!intake.native.input.completed&&!machinePending){
    if(event)store.updateIntake(id,intake.revision,{native:{...intake.native,journalCursor:event}});
    return;
  }
  if(initial&&intake.pending&&!intake.coordination&&(!intake.native?.input||intake.native.input.kind==='bootstrap'||machinePending)){
    const retained=intake.messages.findLast(message=>message.role==='user'&&!isStopContinuation(message.content));
    if(retained){
      store.updateIntake(id,intake.revision,{native:{...intake.native!,...(event?{journalCursor:event}:{}),
        input:{id:randomUUID(),prompt:retained.content,kind:'message',completed:false,source:'retained',recorded:true,
          intentRevisions:intake.intentRevisions??Object.fromEntries(store.conversationAssignments(intake).map(job=>[job.id,intake.intentRevision??job.controlRevision??0]))}}});
      return;
    }
  }
  // Freeze older retained invocations before this human turn updates the shared intake.
  if((intake.invocation&&!intake.invocation.intentRevisions)||(intake.coordination&&!intake.coordination.intentRevisions)){
    const revisions=intake.intentRevisions??Object.fromEntries(store.conversationAssignments(intake).map(job=>[job.id,job.controlRevision??0]));
    store.updateIntake(intake.id,intake.revision,{
      ...(intake.invocation&&!intake.invocation.intentRevisions?{invocation:{...intake.invocation,intentRevisions:revisions,notes:intake.notes,input:intake.native?.input?.id}}:{}),
      ...(intake.coordination&&!intake.coordination.intentRevisions?{coordination:{...intake.coordination,intentRevisions:revisions}}:{}),
    });
  }
  const control=explicitNativeControl(text);
  const scoped=intake.temporalAdmission?.workflowType==='goalWorkflow'&&explicitNativeOutcomeControl(text);
  if(origin?.codexGoal?.paused&&intake.job)store.requestConversationControl(intake.id,{kind:'pause'});
  else if(control&&intake.job)store.requestConversationControl(intake.id,{kind:control});
  const current=store.intake(id);
  if(origin?.codexGoal&&current.native?.codexGoalJournal?.identity===origin.codexGoal.cursor.identity
   &&current.native.codexGoalJournal.offset>=origin.codexGoal.cursor.offset)return;
  const input:NativeInput={id:randomUUID(),prompt:text,kind:initial?'bootstrap':delegate?'delegate':(control||scoped)?'control':'message',completed:initial,
    ...(origin?.human?{human:true as const}:{}),
    ...(origin?.clarification?{clarification:origin.clarification}:{}),
    source:event?'journal':'hook',recorded:!!event,event,newGoal:explicitNativeNewGoal(text),
    intentRevisions:origin?.intentRevisions??Object.fromEntries(store.conversationAssignments(current).map(job=>[job.id,job.controlRevision??0]))};
  store.updateIntake(current.id,current.revision,{native:{...current.native!,input,active:origin?.codexGoal?.paused!==true,response:undefined,receipt:undefined,
    ...(origin?.human&&control==='resume'?{codexGoalPaused:false}:{}),
    ...(ordinaryCursor?{codexGoalJournal:ordinaryCursor}:{}),
    ...(origin?.codexGoal?{codexGoalJournal:origin.codexGoal.cursor,...(origin.codexGoal.paused===undefined?{}:{codexGoalPaused:origin.codexGoal.paused})}:event?{journalCursor:event}:{})},
    ...(initial?{}:{...(event?{messages:[...current.messages,{role:'user' as const,content:text}]}:{}),
      intentRevisions:input.intentRevisions,pending:delegate?!current.ready:true,ready:delegate?current.ready:false,lastError:undefined})});
}

export function explicitNativeOutcomeControl(text: string): ({ kind: 'pause'|'resume'|'cancel'; outcome: string } |
  { kind: 'amend'; outcome: string; instruction: string })|undefined {
  const amendment=/^\/?amend\s+(?:outcome|--outcome)\s+([^\r\n]+)\r?\n([\s\S]+)$/i.exec(text.trim());
  if(amendment?.[2]?.trim())return {kind:'amend',outcome:amendment[1]!.trim(),instruction:amendment[2].trim()};
  const match=/^\/?(pause|resume|cancel)\s+(?:outcome|--outcome)\s+([^\r\n]+)$/i.exec(text.trim());
  if (!match) return;
  return {kind:match[1]!.toLowerCase() as 'pause'|'resume'|'cancel',outcome:match[2]!.trim()};
}

export function explicitNativeControl(text: string): 'pause'|'resume'|'cancel'|undefined {
  const match=/^(?:please\s+)?\/?(pause|stop|resume|cancel)(?:\s+(?:work|all work|the jobs|everything|all(?:\s+(?:the\s+)?(?:workers|jobs|agents))?))?(?:\s+(?:now|please))?[.!]?$/i.exec(text);
  const verb=match?.[1]?.toLowerCase();
  if(verb==='stop')return 'pause';
  if(verb==='pause'||verb==='resume'||verb==='cancel')return verb;
}

export function syncNativeInput(store:FactoryStore,id:string,bootstrap=nativeBootstrap):void{
  // Codex's owned controller supplies its native events. A matching opaque ID
  // must never make a foreign Copilot journal a source of human authority.
  if(store.intake(id).native?.backend?.cli==='codex'){
    const native=store.intake(id).native!,source=native.codexSession;
    if(!source)return;
    if(source.id!==native.session)throw Error('Native Codex goal source session changed');
    let progress=codexGoalProgress.get(store);if(!progress){progress=new Map();codexGoalProgress.set(store,progress);}
    const cached=progress.get(id),saved=native.codexGoalJournal;
    const cursor=cached?.session===source.id&&cached.path===source.path&&(!saved||cached.offset>=saved.offset)?cached:saved;
    const prefix=`codex:${source.id}:`,message=native.input?.event?.startsWith(prefix)?native.input.event.slice(prefix.length):undefined;
    let observed:ReturnType<typeof readCodexGoalInput>;
    try{observed=readCodexGoalInput(source,cursor,cursor?undefined:message);}
    catch(error){
      // Machine-only progress is speculative. Revalidate the durable human boundary
      // instead of resetting authority when a native tail is shortened or rewritten.
      if(cursor!==cached||!cached||!saved||cached.offset<=saved.offset)throw error;
      observed=readCodexGoalInput(source,saved);
    }
    // An upgrade without a source cursor cannot order old goal envelopes against
    // an already captured chat turn. Preserve the current human instead of replaying it away.
    const legacyHuman=!cursor&&native.input?.human&&native.input.kind!=='bootstrap';
    for(const event of observed.events){
      if(legacyHuman&&(observed.messageOffset===undefined?event.paused!==true:event.cursor.offset<=observed.messageOffset))continue;
      const current=store.intake(id);
      if(current.native?.session!==source.id||current.native.codexSession?.path!==source.path)throw Error('Native Codex goal ownership changed');
      if((current.native?.codexGoalJournal?.offset??-1)>=event.cursor.offset)continue;
      captureNativeInput(store,id,event.text,event.id,bootstrap,{human:true,codexGoal:{cursor:event.cursor,paused:event.paused}});
    }
    if(legacyHuman&&observed.cursor){const current=store.intake(id);store.updateIntake(id,current.revision,{native:{...current.native!,codexGoalJournal:observed.cursor}});}
    if(observed.cursor)progress.set(id,observed.cursor);
    return;
  }
  const initial=store.intake(id),events=nativeUserEvents(initial.native!.session),cursor=initial.native?.journalCursor;
  let index=cursor?events.findIndex(event=>event.id===cursor):-1;
  if(index<0)index=cursor?Math.max(-1,events.length-2):Math.max(-1,events.findLastIndex(event=>event.prompt===bootstrap)-1);
  for(const event of events.slice(index+1)){
    const intake=store.intake(id),input=intake.native?.input;
    if(event.clarification){
      const parent=input?.event===event.clarification.replyTo||input?.clarification?.replyTo===event.clarification.replyTo;
      const stale=!parent||store.conversationAssignments(intake)
        .some(job=>(input?.intentRevisions[job.id]??0)!==(job.controlRevision??0));
      if(stale){
        store.updateIntake(id,intake.revision,{native:{...intake.native!,journalCursor:event.id},
          messages:[...intake.messages,{role:'user',content:`Earlier clarification response (${event.clarification.replyTo}): ${event.prompt}`}]});
        continue;
      }
      captureNativeInput(store,id,event.prompt,event.id,bootstrap,{human:true,clarification:event.clarification,intentRevisions:input?.intentRevisions});
      continue;
    }
    if(input?.source==='hook'&&input.prompt===event.prompt&&event.delivery!=='steering'){
      store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,journalCursor:event.id,input:{...input,source:'journal',event:event.id,recorded:true}},
        ...(!input.recorded&&input.kind!=='bootstrap'?{messages:[...intake.messages,{role:'user' as const,content:input.prompt}]}:{})});
    }else captureNativeInput(store,id,event.prompt,event.id,bootstrap);
  }
}

type NativeUserEvent={id:string;prompt:string;delivery?:string;clarification?:NativeInput['clarification']};
export function nativeUserEvents(session:string):NativeUserEvent[]{
  return scanNativeUserJournal(session)?.events??[];
}

export function pendingNativeQuestion(session:string){
  if(!/^[a-zA-Z0-9-]{1,100}$/.test(session))return;
  try{return scanNativeUserJournal(session,4*1024*1024)?.question;}
  catch{return;}
}

function scanNativeUserJournal(session:string,maxBytes?:number){
  if(!/^[a-f0-9-]{36}$/i.test(session))throw Error('Invalid native session identity');
  const file=join(process.env.COPILOT_HOME??join(homedir(),'.copilot'),'session-state',session,'events.jsonl');
  if(!existsSync(file)||(maxBytes!==undefined&&statSync(file).size>maxBytes))return;
  const result:NativeUserEvent[]=[],questions=new Map<string,{question:string;replyTo:string}>(),seen=new Set<string>(),responses=new Set<string>();
  let lastHuman:string|undefined;
  for(const line of readFileSync(file,'utf8').split(/\r?\n/)){
    let event;try{event=JSON.parse(line);}catch{continue;}
    if(event.agentId||typeof event.id!=='string'||seen.has(event.id))continue;
    seen.add(event.id);const data=event.data;
    if(event.type==='user.message'&&(!data?.source||data.source==='user')&&typeof data?.content==='string'&&!isStopContinuation(data.content)){
      result.push({id:event.id,prompt:data.content,delivery:data.delivery});lastHuman=event.id;
    }else if(event.type==='tool.execution_start'&&data?.toolName==='ask_user'&&typeof data.toolCallId==='string'
      &&typeof data.arguments?.message==='string'&&lastHuman){
      questions.set(data.toolCallId,{question:data.arguments.message,replyTo:lastHuman});
    }else if(event.type==='tool.execution_complete')questions.delete(data?.toolCallId);
    else if(event.type==='human_response.recorded'&&data?.actor==='human_response'&&data.response?.responseKind==='ask_user'
      &&typeof data.requestId==='string'&&data.requestId.trim()&&!responses.has(data.requestId)){
      const question=questions.get(data.toolCallId),content=data.response.content;
      if(!question||data.response.message!==question.question||content===undefined)continue;
      const prompt=typeof content==='string'?content:JSON.stringify(content);
      if(!prompt?.trim())continue;
      result.push({id:event.id,prompt,clarification:{request:data.requestId,toolCall:data.toolCallId,...question}});
      responses.add(data.requestId);questions.delete(data.toolCallId);
    }
  }
  return {events:result,question:[...questions.values()].reverse().find(entry=>entry.replyTo===lastHuman)?.question};
}
