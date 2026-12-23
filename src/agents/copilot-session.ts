import type {ModelChoice} from './native-model.ts';
import type {CopilotRole} from '../contracts/record-types.ts';
export type {CopilotRole} from '../contracts/record-types.ts';
import type {ModelPreferences} from '../contracts/project-types.ts';
export type {ModelPreferences} from '../contracts/project-types.ts';

export const workerModelDefaults={
  developer:{model:'gpt-6.2-sol',reasoning:'medium'},
  verifier:{model:'gpt-6.2-astra',reasoning:'medium'},
} as const;
const presets={
  orchestrator:{model:'gpt-6.1-sol',reasoning:'medium'},
  ...workerModelDefaults,
} satisfies Record<CopilotRole,{model:string;reasoning:string}>;

export function modelSelection(role:CopilotRole,preferences?:ModelPreferences):ModelChoice{
  return preferences?.[role]??{modelId:process.env.HERDR_FACTORY_MODEL||presets[role].model,
    reasoningEffort:process.env.HERDR_FACTORY_REASONING_EFFORT||presets[role].reasoning};
}

// Responsibility comes from the assignment. Every role inherits the native
// tool/integration surface and actual platform permissions.
export function copilotSessionArgs(repo:string,role:CopilotRole,options:{resume?:boolean;foreground?:boolean;preferences?:ModelPreferences}={}):string[]{
  const selection=modelSelection(role,options.preferences);
  return options.resume?[]:[
    '--model',selection.modelId,...(selection.reasoningEffort?['--reasoning-effort',selection.reasoningEffort]:[])];
}
