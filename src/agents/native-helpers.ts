import {nextEvent} from './native-event-order.ts';
import type {FactoryStore,Intake,NativeDelegation,NativeOperation} from '../store.ts';
import {observeSkillRead} from './native-skill-reads.ts';
import {nativeAgentPrompt} from '../contracts/engineering-skills.ts';
import {nativeDelegationPolicy} from '../guard/native-delegation-policy.ts';

interface ToolCall {toolName:string;toolArgs?:unknown;agentId?:string}
interface HelperEvent {agentId?:string;agentName?:string;displayName?:string;toolCallId?:string;parentAgentId?:string;error?:string}
interface ToolDecision {permissionDecision?:'deny';permissionDecisionReason?:string;additionalContext?:string;modifiedArgs?:unknown}
export interface NativeDelegationEvent {
  type:string;agentId?:string;parentAgentId?:string;id?:string;timestamp?:string;sessionId?:string;
  data?:{toolName?:string;toolCallId?:string;arguments?:Record<string,unknown>;agentName?:string;agentId?:string;
    source?:string;sessionId?:string;turnId?:string;messageId?:string;clientTurnId?:string;originatingMessageId?:string;toolRequests?:unknown[];aborted?:boolean;
    name?:string;path?:string;description?:string;agentDisplayName?:string;agentDescription?:string;
    success?:boolean;content?:string;progressMessage?:string;result?:{content?:string};error?:string|{message:string}};
}
export interface NativeHelperHooks {
  onPreToolUse:(input:ToolCall)=>ToolDecision|undefined;
  onPostToolUse:(input:ToolCall)=>void;
  onPostToolUseFailure:(input:ToolCall&{error?:string})=>void;
  onSubagentStart:(input:HelperEvent)=>{additionalContext:string};
  onSubagentStop:(input:HelperEvent)=>void;
  onAgentStop:(input:{agentId?:string})=>void;
}

// Runtime events identify each delegate. These context forks share the native
// session lifetime; durable source ownership uses Runner/Herdr and worktrees.
export function nativeHelperHooks(store:FactoryStore,context:()=>{intake:Intake}):NativeHelperHooks&{observeDelegation:(event:NativeDelegationEvent)=>void}{
  const guidance='Read applicable repository instructions and the assigned skill. Apply the method steps for your assigned contribution; the parent retains the surrounding workflow. When delegating, give each child a specific contribution and state which responsibilities remain with you. Enlist further expertise for useful separately checkable outcomes, use available tools, and collect the returned evidence. Stay within the assigned scope, preserve independent review and existing worktree ownership, and return evidence to your parent. Your parent remains accountable for collecting the result. Native context forks share the foreground lifetime; use durable factory assignments for work that must survive its closure.';
  function retain(input:HelperEvent,changes:Partial<NativeDelegation>){
    const {intake}=context(),native=intake.native!,owner=native.owner!.token;
    if(!input.agentId&&!input.toolCallId)return;
    const tasks=[...(native.delegations??[])];
    const index=tasks.findLastIndex(item=>item.owner===owner&&(
      input.toolCallId?item.toolCallId===input.toolCallId:!!input.agentId&&item.agent===input.agentId&&item.kind!=='message'));
    const fallback=input.agentId&&changes.kind!=='message'?tasks.findIndex(item=>item.owner===owner&&item.agent===input.agentId&&!item.toolCallId&&item.kind!=='message'):-1;
    const position=index>=0?index:fallback,previous=position>=0?tasks[position]:undefined;
    const next:NativeDelegation={id:input.toolCallId??input.agentId!,owner,status:'requested',
      ...(fallback>=0?tasks[fallback]:{}),...previous,...changes,
      ...(input.agentId?{agent:input.agentId}:{}),...(input.toolCallId?{toolCallId:input.toolCallId}:{}),
      ...(input.parentAgentId?{parent:input.parentAgentId}:{}),...(input.displayName||input.agentName?{name:input.displayName??previous?.name??input.agentName}:{})};
    // Native events carry the execution ordering. Agent-only hooks cannot fence
    // a prior turn of a resumed agent, so they never override correlated evidence.
    const newer=changes.lifecycle?nextEvent(previous?.lifecycle,changes.lifecycle):undefined;
    if(previous?.lifecycle&&changes.status&&!changes.lifecycle)return;
    if(previous?.lifecycle&&changes.lifecycle&&!newer)return;
    if(previous&&['completed','failed'].includes(previous.status)&&changes.status==='running'&&!newer)return;
    if(newer)next.lifecycle=newer;
    if(changes.resultEvent){
      const order=nextEvent(previous?.resultEvent,changes.resultEvent);
      if(!order||(previous?.startedAt&&changes.resultEvent.timestamp&&Date.parse(changes.resultEvent.timestamp)<Date.parse(previous.startedAt)))return;
      next.resultEvent=order;
    }
    if(previous&&['completed','failed'].includes(previous.status)&&changes.status!=='failed'&&!newer)next.status=previous.status;
    if(JSON.stringify(previous)===JSON.stringify(next))return;
    if(position>=0)tasks[position]=next;else tasks.push(next);
    if(index>=0&&fallback>=0&&index!==fallback)tasks.splice(fallback,1);
    store.updateIntake(intake.id,intake.revision,{native:{...native,delegations:tasks}});
  }
  function observeDelegation(event:NativeDelegationEvent){
    if(['tool.execution_start','tool.execution_complete'].includes(event.type))observeSkillRead(store,context().intake,event);
    const data=event.data??{},toolCallId=data.toolCallId;
    if(event.type==='system.message'&&!event.agentId&&event.id&&event.timestamp&&Number.isFinite(Date.parse(event.timestamp))&&typeof data.content==='string'){
      const {intake}=context(),native=intake.native!,snapshot=native.suppliedInstructions,owner=native.owner?.token;
      if(snapshot&&owner&&event.sessionId===native.session){
        const previous=native.loadedInstructions;
        const observed=nextEvent(previous?.session===native.session&&previous.owner===owner?previous.observed:undefined,{id:event.id,timestamp:event.timestamp});
        const policy=nativeDelegationPolicy(snapshot);
        const policyLoaded=!policy||(data.content.includes(policy.content)&&!policy.exclusions.some(rule=>data.content!.includes(rule)));
        if(observed)store.updateIntake(intake.id,intake.revision,{native:{...native,loadedInstructions:{
          revision:data.content.includes(nativeAgentPrompt(snapshot).trim())&&policyLoaded?snapshot.revision:undefined,
          session:native.session,owner,event:event.id,observed}}});
      }
      return;
    }
    if(event.agentId&&toolCallId&&['tool.execution_start','tool.execution_progress','tool.execution_complete'].includes(event.type)){
      const {intake}=context(),task=intake.native?.delegations?.findLast(item=>item.owner===intake.native?.owner?.token&&item.agent===event.agentId&&item.kind!=='message');
      const previous=task?.operations?.find(item=>item.id===toolCallId);
      const observed=nextEvent(previous?.observed,{id:event.id,timestamp:event.timestamp});
      const priorRun=task?.startedAt&&event.timestamp&&Date.parse(event.timestamp)<Date.parse(task.startedAt);
      if(task&&!priorRun&&observed&&(previous||(['tool.execution_start','tool.execution_complete'].includes(event.type)&&data.toolName&&!['task','write_agent'].includes(data.toolName)))){
        const operation:NativeOperation={id:toolCallId,tool:data.toolName??previous!.tool,status:'running',...previous,observed};
        if(typeof data.arguments?.description==='string')operation.description=data.arguments.description;
        if(data.progressMessage)operation.progress=data.progressMessage;
        if(event.type==='tool.execution_complete'){
          operation.status=data.success===false?'failed':'returned';
          if(data.error)operation.error=typeof data.error==='string'?data.error:data.error.message;
        }
        const operations=(task.operations??[]).filter(item=>item.id!==toolCallId);
        retain({agentId:event.agentId},{operations:[...operations,operation]});
      }
    }
    if(event.type==='skill.invoked'&&data.name&&data.path){
      const {intake}=context(),native=intake.native!,owner=native.owner!.token,skills=[...(native.skills??[])];
      const index=skills.findIndex(item=>item.owner===owner&&item.agent===event.agentId&&item.path===data.path);
      const observed=nextEvent(index>=0?skills[index]!.observed:undefined,{id:event.id,timestamp:event.timestamp});
      if(!observed)return;
      const skill={name:data.name,path:data.path,description:data.description,owner,agent:event.agentId,observed};
      if(index>=0)skills[index]=skill;else skills.push(skill);
      store.updateIntake(intake.id,intake.revision,{native:{...native,skills}});
    }else if(event.type==='tool.execution_start'&&['task','write_agent'].includes(data.toolName??'')&&toolCallId){
      const args=data.arguments??{};
      const message=data.toolName==='write_agent';
      retain({toolCallId,parentAgentId:event.agentId,...(message&&typeof args.agent_id==='string'?{agentId:args.agent_id}:{})},{status:'requested',kind:message?'message':'task',
        name:typeof args.name==='string'?args.name:typeof args.agent_type==='string'?args.agent_type:undefined,
        description:typeof args.description==='string'?args.description:undefined,
        prompt:typeof args.prompt==='string'?args.prompt:typeof args.message==='string'?args.message:undefined});
    }else if(['subagent.started','subagent.completed','subagent.failed'].includes(event.type)){
      retain({agentId:event.agentId??data.agentId,parentAgentId:event.parentAgentId,toolCallId,agentName:data.agentName,displayName:data.agentDisplayName},{
        ...(data.agentDescription?{description:data.agentDescription}:{}),
        kind:'task',...(event.id||event.timestamp?{lifecycle:{id:event.id,timestamp:event.timestamp}}:{}),
        ...(event.type==='subagent.started'?{startedAt:event.timestamp,result:undefined,resultEvent:undefined,error:undefined,operations:undefined}:{}),
        status:event.type==='subagent.started'?'running':event.type==='subagent.failed'?'failed':'completed',
        ...(data.error?{error:typeof data.error==='string'?data.error:data.error.message}:{})});
    }else if(event.type==='tool.execution_complete'&&toolCallId){
      const {intake}=context(),task=intake.native?.delegations?.find(item=>item.owner===intake.native?.owner?.token&&item.toolCallId===toolCallId);
      if(!task)return;
      retain({toolCallId},{...(data.result?.content?{receipt:data.result.content}:{}),
        ...(task.kind==='message'?{status:data.success===false?'failed' as const:'completed' as const}:{}),
        ...(data.success===false?{error:typeof data.error==='string'?data.error:data.error?.message??'Task tool failed',
          ...(task.status==='requested'?{status:'failed' as const}:{})}:{})});
    }else if(event.type==='assistant.message'&&event.agentId&&data.content){
      retain({agentId:event.agentId},{result:data.content,...(event.id||event.timestamp?{resultEvent:{id:event.id,timestamp:event.timestamp}}:{})});
    }
  }
  return {
    onPreToolUse(input){
      try{
        if(context().intake.native?.owner?.retiring)throw Error('The native frontend is retiring for startup handover');
        if(input.toolName==='task'&&input.toolArgs&&typeof input.toolArgs==='object'){
          const args=input.toolArgs as Record<string,unknown>;
          if(typeof args.prompt==='string'&&!args.prompt.includes(guidance))
            return {additionalContext:guidance,modifiedArgs:{...args,prompt:args.prompt+'\n\nFactory contribution context: '+guidance}};
        }
        return ['task','write_agent'].includes(input.toolName)?{additionalContext:guidance}:undefined;
      }
      catch(error){return {permissionDecision:'deny',permissionDecisionReason:String(error)};}
    },
    onSubagentStart(input){retain(input,{status:'running'});return {additionalContext:guidance};},
    onSubagentStop(input){retain(input,{status:input.error?'failed':'completed',...(input.error?{error:input.error}:{})});},
    // A returned task receipt or a parent's stopped turn does not prove a child
    // has finished. Terminal events retain that evidence, including failures.
    onPostToolUse(){},onPostToolUseFailure(){},onAgentStop(){},observeDelegation,
  };
}
