import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {captureInstructions,instructionRoot,nativeAgentPrompt} from '../contracts/engineering-skills.ts';
import type {FactoryStore} from '../store.ts';
import type {NativeBinding} from './native-tools.ts';
import type {SessionModels} from '../agents/native-model.ts';

export interface SessionAgents {
  getCurrent():Promise<{agent?:{id:string}|null}>;
  reload():Promise<unknown>;
}
export interface SessionTasks {list():Promise<{tasks:{id:string;status:string}[]}>}

export async function refreshNativeInstructions(store:FactoryStore,filename:string,binding:NativeBinding,
  rpc:{agent?:SessionAgents;tasks?:SessionTasks;model:Pick<SessionModels,'getCurrent'>}|undefined,eligible:()=>boolean):Promise<false|'supplied'|'activity'>{
  const current=()=>{
    const latest=JSON.parse(readFileSync(filename,'utf8')) as NativeBinding,intake=store.intake(latest.intake);
    if(latest.token!==binding.token||latest.session!==binding.session||intake.native?.owner?.token!==binding.token
      ||intake.native.session!==binding.session)throw Error('Foreground ownership changed during guidance refresh');
    return intake;
  };
  const childrenActive=(intake:ReturnType<typeof current>)=>intake.native!.delegations?.some(child=>child.owner===binding.token
    &&(['requested','running'].includes(child.status)||child.operations?.some(operation=>operation.status==='running')));
  const intake=current();if(!intake.native?.suppliedInstructions||!eligible())return false;
  if(childrenActive(intake))return false;
  instructionRoot(intake.native.suppliedInstructions);
  const next=captureInstructions(binding.state);
  if(next.revision===intake.native.suppliedInstructions.revision)return false;
  if(!rpc?.agent)throw Error('Native agent reload is unavailable; reopen the foreground to use updated guidance');
  if(!rpc.tasks)throw Error('Native task state is unavailable; guidance refresh awaits a verified idle session');
  const tasksIdle=async()=>!(await rpc.tasks!.list()).tasks.some(task=>!['idle','completed','failed','cancelled'].includes(task.status));
  if(!await tasksIdle())return false;
  const agent=await rpc.agent.getCurrent(),model=await rpc.model.getCurrent();
  if(agent.agent?.id!=='herdr-factory-ui:orchestrator')throw Error('Updated factory guidance awaits selection of the Orchestrator agent');
  if(!await tasksIdle())return false;
  const before=current();if(!eligible()||childrenActive(before))return false;
  const path=join(dirname(filename),'plugin/agents/orchestrator.agent.md'),previous=readFileSync(path,'utf8');
  const publish=(content:string)=>{writeFileSync(path+'.refresh',content);renameSync(path+'.refresh',path);};
  publish('---\nname: orchestrator\ndescription: Crucible orchestrator\n---\n\n'+nativeAgentPrompt(next));
  const invalidate=()=>{const latest=current(),loaded=latest.native!.loadedInstructions;
    if(loaded?.revision)store.updateIntake(latest.id,latest.revision,{native:{...latest.native!,loadedInstructions:{...loaded,revision:undefined}}});};
  try{
    invalidate();
    await rpc.agent.reload();
    const after=await rpc.agent.getCurrent(),afterModel=await rpc.model.getCurrent();
    if(after.agent?.id!==agent.agent?.id||afterModel.modelId!==model.modelId||afterModel.reasoningEffort!==model.reasoningEffort)
      throw Error('Native reload did not preserve the selected agent and model');
    const latest=current();
    store.updateIntake(latest.id,latest.revision,{native:{...latest.native!,suppliedInstructions:next}});
    return eligible()?'supplied':'activity';
  }catch(error){
    current();publish(previous);invalidate();
    try{await rpc.agent.reload();}catch(rollback){throw new AggregateError([error,rollback],'Guidance reload and runtime rollback are unverified; retained definition restored, loaded revision unknown');}
    throw error;
  }
}
