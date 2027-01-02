import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Invocation} from './herdr.ts';
import {sameBackendBinding,sameBackendCommand,triageBindings,type BackendSelection,type DecisionRole,type FactoryRole} from '../contracts/backend-selection.ts';
import type {BackendBinding,CliBackend} from '../contracts/record-types.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import {claudeRoleArgs} from './claude-role-args.ts';

/**
 * Durable work (for example a Temporal goal) captures its role invocations when it is planned. When a later
 * startup selects another backend, the captured invocation keeps its identity and brief, and only its native
 * execution is rebound. The rebinding lives beside the unchanged manifest, so every retained identity fence still
 * compares the scheduled spec, while the launched process and native recovery use the selected provider.
 */
export const BACKEND_REBIND_FILE='backend-rebind.json';
export interface BackendRebind {version:1;id:string;role:FactoryRole|DecisionRole;from:BackendBinding|{cli:'copilot'};backend:BackendBinding;backendCommand:CliCommand;executable:string;args:string[]}

type Spec=Pick<Invocation,'id'|'directory'|'executable'|'args'|'agent'|'decisionRole'|'backend'|'backendCommand'|'backendAdmitted'|'nativeCopilot'|'nativeResume'>;

/** Pure: the native execution the current selection requires, or undefined when the capture already matches or cannot move. */
export function backendRebind(spec:Spec,selection:BackendSelection|undefined):BackendRebind|undefined{
 if(spec.backendAdmitted||!selection?.configuration||(!spec.backend&&!spec.nativeCopilot))return;
 const agentRole=spec.agent?.role??'orchestrator';
 const selected=spec.decisionRole??agentRole;
 const desired=spec.decisionRole?triageBindings(selection.configuration)[spec.decisionRole]:selection.configuration.roles[agentRole];
 const selectedCommand=desired&&selection.commands[desired.cli];
 if(!desired||!selectedCommand)return;
 // Moving to another provider or executable never changes the permissions the work was admitted with.
 const command=spec.backendCommand?withAdmittedPermissions(selectedCommand,spec.backendCommand):selectedCommand;
 if(sameBackendBinding(spec.backend,desired)&&sameBackendCommand(spec.backendCommand,command))return;
 // Copilot launches need the full Copilot role argument set, which only its planner produces. Claude and Codex take the captured brief as is.
 if(desired.cli==='copilot')return;
 const args=desired.cli==='claude'?claudeRoleArgs(command,desired,spec.args):[...command.args];
 return {version:1,id:spec.id,role:selected,from:spec.backend??{cli:'copilot'},backend:desired,backendCommand:command,executable:command.executable,args};
}

/** The selected launch with the admitted yolo flag, network hosts and approval wait of the captured command. */
export function withAdmittedPermissions(command:CliCommand,admitted:CliCommand):CliCommand{
 const {network:_network,approvalWaitMinutes:_wait,...rest}=command;
 return {...rest,args:[...command.args.filter(arg=>arg!=='--yolo'),...(admitted.args.includes('--yolo')?['--yolo']:[])],
  ...(admitted.network?.length?{network:[...admitted.network]}:{}),
  ...(admitted.approvalWaitMinutes!==undefined?{approvalWaitMinutes:admitted.approvalWaitMinutes}:{})};
}

/** Recorded before launch; a launched invocation keeps the binding it actually started with. */
export function recordBackendRebind(spec:Spec,selection:BackendSelection|undefined):BackendRebind|undefined{
 const file=join(spec.directory,BACKEND_REBIND_FILE);
 if(existsSync(join(spec.directory,'started.json')))return readBackendRebind(spec);
 const rebind=backendRebind(spec,selection);
 if(!rebind){if(existsSync(file))throw Error('A retained backend rebinding no longer matches the current selection; restart through the supported cutover');return;}
 mkdirSync(spec.directory,{recursive:true});
 writeFileSync(file+'.tmp',JSON.stringify(rebind),{flush:true});renameSync(file+'.tmp',file);
 return rebind;
}

export function readBackendRebind(spec:Pick<Spec,'id'|'directory'>):BackendRebind|undefined{
 const file=join(spec.directory,BACKEND_REBIND_FILE);
 if(!existsSync(file))return;
 const value=JSON.parse(readFileSync(file,'utf8')) as BackendRebind;
 if(value.version!==1||value.id!==spec.id||!value.backend?.cli||!value.executable||!Array.isArray(value.args))
  throw Error('Retained backend rebinding does not belong to this invocation');
 return value;
}

/** The execution the worker actually launches. Native resume crosses only within one provider. */
export function applyBackendRebind<T extends Spec>(spec:T):T{
 const rebind=readBackendRebind(spec);
 if(!rebind)return spec;
 const {nativeCopilot:_copilot,nativeResume,...rest}=spec;
 return {...rest,backend:rebind.backend,backendCommand:rebind.backendCommand,executable:rebind.executable,args:rebind.args,
  ...(nativeResume&&nativeResume.provider===rebind.backend.cli?{nativeResume}:{})} as T;
}

/** The provider whose native session evidence a stopped invocation left behind. */
export function effectiveProvider(spec:Spec):CliBackend|undefined{
 const rebind=readBackendRebind(spec);
 if(rebind)return rebind.backend.cli;
 return spec.nativeCopilot?'copilot':spec.backend?.cli;
}
