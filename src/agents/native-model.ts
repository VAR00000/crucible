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
