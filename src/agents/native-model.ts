import type {ModelChoice} from '../contracts/record-types.ts';
export type {ModelChoice} from '../contracts/record-types.ts';
export function isNativeSessionUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
}
export interface GoalRoleInvocationIds { developer: string; verifier: string }
export function isGoalRoleInvocationIds(value: unknown): value is GoalRoleInvocationIds {
  return typeof value === 'object' && value !== null && 'developer' in value && 'verifier' in value &&
    isNativeSessionUuid(value.developer) && isNativeSessionUuid(value.verifier) &&
    value.developer.toLowerCase() !== value.verifier.toLowerCase();
}
export interface AvailableModel { id:string; name?:string; policy?:{state:string}; capabilities?:{supports?:{reasoning_effort?:string[]}} }
export interface SessionModels {
  getCurrent():Promise<ModelChoice>;
  list(args:Record<string,never>):Promise<{list:AvailableModel[]}>;
  switchTo(choice:ModelChoice):Promise<unknown>;
}

export function nativeModelArgs(args:string[],choice:ModelChoice):string[]{
  const retained:string[]=[];
  for(let index=0;index<args.length;index++){
    const arg=args[index]!;
    if(arg==='--model'||arg==='--reasoning-effort'){index++;continue;}
    if(arg.startsWith('--model=')||arg.startsWith('--reasoning-effort='))continue;
    retained.push(arg);
  }
  return [...retained,'--model',choice.modelId,...(choice.reasoningEffort?['--reasoning-effort',choice.reasoningEffort]:[])];
}

export function chooseModel(models:AvailableModel[],current:ModelChoice,args:{model?:unknown;reasoning?:unknown}):ModelChoice{
  const requested=args.model??current.modelId;
  if(typeof requested!=='string'||!requested.trim())throw Error('A model identifier is required');
  const model=models.find(item=>item.id.toLowerCase()===requested.toLowerCase());
  if(!model||model.policy?.state==='disabled')throw Error('Model is unavailable; list available models before choosing');
  const supported=model.capabilities?.supports?.reasoning_effort;
  const reasoning=args.reasoning??(model.id===current.modelId?current.reasoningEffort:undefined)
    ??(supported?.includes('medium')?'medium':supported?.[0]);
  if(reasoning!==undefined&&(typeof reasoning!=='string'||!supported?.includes(reasoning)))
    throw Error(`${model.id} supports reasoning: ${supported?.join(', ')??'no configurable levels'}`);
  return {modelId:model.id,...(reasoning===undefined?{}:{reasoningEffort:reasoning})};
}
