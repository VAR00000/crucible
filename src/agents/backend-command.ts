import {copilotCommand,copilotIntakeCommand,intakeCommandFor} from './copilot.ts';
import type {BackendConfiguration,CliBackend} from './backend-config.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import type {AgentCommand,IntakeCommand} from './role-command.ts';
import {nativeModelArgs} from './native-model.ts';
import {environmentMcpHeadlessArgs} from '../checks/environment-mcp.ts';

function frozenCopilotLaunch(command:CliCommand,roleArgs:string[]){
 // Legacy Copilot role arguments already include its required unattended mode.
 return {executable:command.executable,args:[...command.args.filter(arg=>arg!=='--yolo'),...roleArgs]};
}

export function backendIntakeCommand(configuration:BackendConfiguration|undefined,commands:Partial<Record<CliBackend,CliCommand>>,
 frozenPermissions?:true):IntakeCommand{
 const launch=frozenPermissions?{backendAdmitted:true as const}:{};
 if(!configuration){
  const command=commands.copilot;
  if(!frozenPermissions||!command)return copilotIntakeCommand;
  return (...args)=>{
   const supplied=copilotIntakeCommand(...args);
   return {...supplied,...frozenCopilotLaunch(command,supplied.args),...launch,backendCommand:command};
  };
 }
 return (intake,project,job,jobs,store)=>{
  const backend=configuration.roles.orchestrator,command=commands[backend.cli];
  if(!command?.executable)throw Error(`No qualified ${backend.cli} executable is available`);
  const supplied={...intakeCommandFor(backend.cli,intake,project,job,jobs,store),...launch};
  // Background intake and coordination turns use the print-mode Claude worker; its final answer is the intake JSON.
  if(backend.cli==='claude')return {...supplied,executable:command.executable,args:claudeRoleArgs(command,backend,supplied.args),backend,backendCommand:command};
  // Native workers collect their root final answer through the provider journal,
  // rather than the legacy print-mode JSON envelope.
  const args=supplied.args.filter((arg,index,all)=>arg!=='--output-format'&&all[index-1]!=='--output-format');
  return backend.cli==='copilot'?{...supplied,backend,backendCommand:command,nativeCopilot:true,executable:command.executable,
   args:[...command.args,...nativeModelArgs(args,{modelId:backend.model,reasoningEffort:backend.reasoning})]}
   :{...supplied,executable:command.executable,args:[...command.args,...environmentMcpHeadlessArgs(project.environments,'codex',project.repo)],backend,backendCommand:command};
 };
}

export function backendAgentCommand(configuration:BackendConfiguration|undefined,commands:Partial<Record<CliBackend,CliCommand>>,
 admitted?:true,frozenPermissions?:true):AgentCommand{
 const launch=admitted?{backendAdmitted:true as const}:{};
 if(!configuration){
  const command=commands.copilot;
  if(!admitted||!command)return copilotCommand;
  return (role,job,project,related)=>{
   const supplied=copilotCommand(role,job,project,related);
   // Copilot workers always run with --yolo (they cannot ask in print mode); the admitted command is recorded.
   return {...supplied,...launch,backendCommand:command,...(frozenPermissions?frozenCopilotLaunch(command,supplied.args):{})};
  };
 }
 return (role,job,project,related)=>{
  const backend=configuration.roles[role],command=commands[backend.cli];
  if(!command?.executable)throw Error(`No qualified ${backend.cli} executable is available`);
  const supplied=copilotCommand(role,job,project,related);
  const readScope=supplied.mvpReadSources?{mvpReadSources:supplied.mvpReadSources}:{};
  if(backend.cli==='claude')return {...launch,executable:command.executable,args:claudeRoleArgs(command,backend,supplied.args),stdin:supplied.stdin,backend,
   backendCommand:command,instructions:job.instructions,mvpEvidenceReader:supplied.mvpEvidenceReader,...readScope};
  return backend.cli==='copilot'?{...supplied,...launch,backend,backendCommand:command,executable:command.executable,
   args:[...command.args,...nativeModelArgs(supplied.args,{modelId:backend.model,reasoningEffort:backend.reasoning})]}
   :{...launch,executable:command.executable,args:[...command.args],stdin:supplied.stdin,backend,backendCommand:command,instructions:job.instructions,mvpEvidenceReader:supplied.mvpEvidenceReader,...readScope};
 };
}

/** Claude workers keep the Copilot role's directory scope and run with bypassed prompts under the factory PreToolUse guard. */
export function claudeRoleArgs(command:CliCommand,backend:{model:string;reasoning:string},supplied:readonly string[]):string[]{
 const directories:string[]=[];
 for(let index=0;index<supplied.length;index++)if(supplied[index]==='--add-dir'&&supplied[index+1])directories.push('--add-dir',supplied[++index]!);
 return [...command.args.filter(arg=>arg!=='--yolo'),'--model',backend.model,'--effort',backend.reasoning,'--permission-mode','bypassPermissions',...directories];
}
