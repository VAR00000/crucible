import type {BackendBinding,CliBackend,FactoryRole,DecisionRole} from './record-types.ts';
export type {FactoryRole,DecisionRole} from './record-types.ts';
export const CLI_BACKENDS=['copilot','codex','claude'] as const satisfies readonly CliBackend[];
export const ROLES=['orchestrator','developer','verifier'] as const satisfies readonly FactoryRole[];
export const DECISION_FALLBACKS={triage:'orchestrator',rulingReview:'verifier'} as const satisfies Record<DecisionRole,FactoryRole>;
export const DECISION_ROLES=Object.keys(DECISION_FALLBACKS) as DecisionRole[];
export const BACKEND_ROLES=[...ROLES,...DECISION_ROLES] as const;
/** `triage` and `rulingReview` are present only when configured; they fall back to the orchestrator and the verifier. */
export interface BackendConfiguration {version:1;roles:Record<FactoryRole,BackendBinding>&Partial<Record<DecisionRole,BackendBinding>>}
export interface BackendSelection {
 configuration?:BackendConfiguration;
 commands:Partial<Record<CliBackend,import('../platform/cli-runtime.ts').CliCommand>>;
 admitted?:true;
 /** A superagent start grant binds the policy before the turn or goal is retained. */
 frozenPermissions?:true;
}
/** Worker permissions carried on a command, with the defaults an older capture leaves implicit. */
export function workerPermissionKey(command:import('../platform/cli-runtime.ts').CliCommand|undefined){
 return command?[[...command.network??[]].sort(),command.approvalWaitMinutes??30]:null;
}
export function sameBackendCommand(a:import('../platform/cli-runtime.ts').CliCommand|undefined,b:import('../platform/cli-runtime.ts').CliCommand|undefined):boolean{
 return a?.executable===b?.executable&&a?.codexPermissions?.cwd===b?.codexPermissions?.cwd&&
  a?.codexPermissions?.fingerprint===b?.codexPermissions?.fingerprint&&JSON.stringify(a?.args)===JSON.stringify(b?.args)&&
  JSON.stringify(workerPermissionKey(a))===JSON.stringify(workerPermissionKey(b));
}
export function sameBackendSelection(a:BackendSelection|undefined,b:BackendSelection|undefined):boolean{
 const key=(value:BackendSelection|undefined)=>value===undefined?null:[
  ...BACKEND_ROLES.map(role=>{
   const binding=value.configuration?.roles[role];return binding?[binding.cli,binding.model,binding.reasoning]:null;
  }),...CLI_BACKENDS.map(cli=>{
   const command=value.commands[cli];return command?[command.executable,command.args,command.codexPermissions?.cwd,command.codexPermissions?.fingerprint,workerPermissionKey(command)]:null;
  })];
 return JSON.stringify(key(a))===JSON.stringify(key(b));
}
