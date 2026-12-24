import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {ModelChoice} from './native-model.ts';
import type {InstructionSnapshot} from '../contracts/engineering-skills.ts';
import {installNativeSkills} from '../contracts/engineering-skills.ts';
import {nativeDelegationSystemMessage} from '../guard/native-delegation-policy.ts';
import {readBackendRebind} from './backend-rebind.ts';
import type {CliBackend,FactoryRole} from './backend-config.ts';
import type {Invocation} from './herdr.ts';

export function nativeModelPlugin(directory:string,session:string,instructions?:InstructionSnapshot,role?:string):string{
  nativeDelegationSystemMessage(instructions); // Reject damaged guidance before launching Copilot; revalidate on extension join.
  const plugin=join(directory,'model-observer'),entry=join(plugin,'com.github.copilot/extensions/model-observer');
  mkdirSync(entry,{recursive:true});
  if(instructions)installNativeSkills(plugin,instructions,role);
  writeFileSync(join(plugin,'plugin.json'),JSON.stringify({$schema:'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',name:'herdr-worker-model',version:'0.1.0'}));
  writeFileSync(join(entry,'extension.mjs'),`
    import {joinSession} from '@github/copilot-sdk/extension';
    import {nativeDelegationSystemMessage} from ${JSON.stringify(new URL('../guard/native-delegation-policy.'+(import.meta.url.endsWith('.ts')?'ts':'js'),import.meta.url).href)};
    import {workerModelRequest} from ${JSON.stringify(new URL('./worker-model-observation.'+(import.meta.url.endsWith('.ts')?'ts':'js'),import.meta.url).href)};
    import {writeFileSync,renameSync,rmSync} from 'node:fs';
    import {setTimeout} from 'node:timers/promises';
    const file=${JSON.stringify(join(directory,'model-selection.json'))},failure=${JSON.stringify(join(directory,'model-selection-error.json'))};
    const record=(path,value)=>{writeFileSync(path+'.tmp',JSON.stringify(value),{flush:true});renameSync(path+'.tmp',path);};
    try{
      const systemMessage=nativeDelegationSystemMessage(${JSON.stringify(instructions)});
      const session=await joinSession({tools:[],systemMessage,hooks:{onSubagentStart:()=>systemMessage?{
        additionalContext:${JSON.stringify('Assigned factory instruction revision: '+(instructions?.revision??'')+'\n')}+systemMessage.sections.tool_instructions.action('')
      }:{}}});
      if(session.sessionId!==${JSON.stringify(session)})throw Error('Model observer joined another session');
      let previous;
      for(;;){
        try{const request=workerModelRequest(${JSON.stringify(directory)},session.sessionId);
          const choice=await session.rpc.model.getCurrent(),current=JSON.stringify({choice,request});
          if(current!==previous){record(file,{session:session.sessionId,...choice,request,observedAt:new Date().toISOString()});previous=current;}
          rmSync(failure,{force:true});}
        catch(error){record(failure,{session:session.sessionId,error:String(error)});}
        await setTimeout(250);
      }
    }catch(error){record(failure,{session:${JSON.stringify(session)},error:String(error)});}
  `);
  return plugin;
}

export function retainedNativeModel(directory:string,session:string,request?:string):ModelChoice|undefined{
  const failure=join(directory,'model-selection-error.json'),file=join(directory,'model-selection.json');
  if(existsSync(failure))throw Error('Native model observation is unavailable: '+readFileSync(failure,'utf8'));
  if(!existsSync(file))return;
  const value=JSON.parse(readFileSync(file,'utf8'));
  if(value.session!==session||typeof value.modelId!=='string'||!value.modelId.trim()
    ||(value.reasoningEffort!==undefined&&(typeof value.reasoningEffort!=='string'||!value.reasoningEffort.trim())))
    throw Error('Retained native model selection has invalid session identity or settings');
  if(request!==undefined&&value.request!==request)throw Error('Native model observation is awaiting the current startup readback');
  return {modelId:value.modelId,...(value.reasoningEffort===undefined?{}:{reasoningEffort:value.reasoningEffort})};
}

export interface LiveWorkerModel {id:string;role:FactoryRole;name?:string;cli:CliBackend;model:string;reasoning?:string}

/** Read the effective binding from the invocation, then prefer the provider's own launch evidence. */
export function liveWorkerModel(directory:string,expectedId?:string):LiveWorkerModel|undefined{
 try{
  if(!existsSync(join(directory,'started.json'))||existsSync(join(directory,'result.json')))return;
  const spec=JSON.parse(readFileSync(join(directory,'invocation.json'),'utf8')) as Invocation;
  if(!spec.id||expectedId&&spec.id!==expectedId)return;
  const rebind=readBackendRebind({id:spec.id,directory});
  const binding=rebind?.backend??spec.backend;
  const cli=binding?.cli??(spec.nativeCopilot?'copilot':undefined);
  if(!cli)return;
  const launch=existsSync(join(directory,'native-session.json'))
   ?JSON.parse(readFileSync(join(directory,'native-session.json'),'utf8')):undefined;
  const session=launch?.provider===cli&&typeof launch.session==='string'?launch.session:undefined;
  const observed=session&&cli!=='codex'?retainedNativeModel(directory,session):undefined;
  const codex=cli==='codex'&&session&&launch.id===spec.id?launch:undefined;
  const args=rebind?.args??spec.args;
  const model=observed?.modelId??codex?.model??binding?.model??(args?.includes('--model')?args[args.indexOf('--model')+1]:undefined);
  const reasoning=observed?.reasoningEffort??codex?.reasoning??binding?.reasoning??
   (args?.includes('--reasoning-effort')?args[args.indexOf('--reasoning-effort')+1]:undefined);
  if(typeof model!=='string'||!model)return;
  return {id:spec.id,role:spec.agent?.role??'orchestrator',...(spec.agent?.name?{name:spec.agent.name}:{}),cli,model,
   ...(typeof reasoning==='string'?{reasoning}:{})};
 }catch{return;}
}
