import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {programFiles} from '../platform/program-file.ts';
import {exclusiveCheckKey} from '../contracts/exclusive-check-key.ts';
import type {CheckCommand} from '../contracts/project-types.ts';

// The command goes into a launch record, which a retry after an update compares word for word, so it always names the same file.
const cli=programFiles('serialized-check-cli')[import.meta.url.endsWith('.ts')?0:1];
/** Named project checks share overlap evidence and, when exclusive, the project queue. */
type AgentCheck=Pick<CheckCommand,'executable'|'args'>&Partial<Pick<CheckCommand,'name'|'exclusive'|'tier'>>;
export function serializedCheck(workspace:string,check:AgentCheck,repo?:string){
  const key=repo&&check.name?exclusiveCheckKey(repo,check.name):undefined;
  const resource=key?[`${check.exclusive||check.tier==='full'?'--exclusive':'--shared'}=${key}`]:[];
  return {executable:process.execPath,args:[cli,...resource,workspace,check.executable,...check.args]};
}
// Windows agents run the command in PowerShell, which needs its call operator; elsewhere they run it in a POSIX shell.
const windows=process.platform==='win32',call=windows?'& ':'',escapedQuote=windows?"''":"'\\''";
const shellQuote=(value:string)=>"'"+value.replaceAll("'",escapedQuote)+"'";
const quoted=windows?/'((?:[^']|'')*)'/g:/'([^']*(?:'\\''[^']*)*)'/g;
export function serializedCheckShell(workspace:string,check:AgentCheck,repo?:string){const command=serializedCheck(workspace,check,repo);return call+[command.executable,...command.args].map(shellQuote).join(' ');}
export function isSerializedCheckCommand(checks:string[]|undefined,command:string){
 return checks?.includes(command)===true&&
  programFiles('serialized-check-cli').some(cli=>command.startsWith(call+shellQuote(process.execPath)+' '+shellQuote(cli)+' '));
}
export function configuredCheckCommand(command:string){
 if(!isSerializedCheckCommand([command],command))return;
 const parts=[...command.matchAll(quoted)].map(match=>match[1]!.replaceAll(escapedQuote,"'"));
 const [executable,...args]=parts.slice(parts[2]?.startsWith('--')?4:3);
 if(executable)return {executable,args};
}
export function checkWorkspaceKey(workspace:string){const path=realpathSync.native(workspace);return createHash('sha256').update(process.platform==='win32'?path.toLowerCase():path).digest('hex');}
