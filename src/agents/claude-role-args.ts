import type {CliCommand} from '../platform/cli-runtime.ts';

/** Claude workers keep the Copilot role's directory scope and run with bypassed prompts under the factory PreToolUse guard. */
export function claudeRoleArgs(command:CliCommand,backend:{model:string;reasoning:string},supplied:readonly string[]):string[]{
 const directories:string[]=[];
 for(let index=0;index<supplied.length;index++)if(supplied[index]==='--add-dir'&&supplied[index+1])directories.push('--add-dir',supplied[++index]!);
 return [...command.args.filter(arg=>arg!=='--yolo'),'--model',backend.model,'--effort',backend.reasoning,'--permission-mode','bypassPermissions',...directories];
}
