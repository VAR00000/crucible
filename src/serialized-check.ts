import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {exclusiveCheckKey,type CheckCommand} from './project.ts';

const cli=fileURLToPath(new URL('./serialized-check-cli.'+(import.meta.url.endsWith('.ts')?'ts':'js'),import.meta.url));
/** With `repo`, an exclusive check also waits for every other run of that check in the project, including the Runner's. */
export function serializedCheck(workspace:string,check:Pick<CheckCommand,'executable'|'args'>&{name?:string;exclusive?:boolean},repo?:string){
  const exclusive=check.exclusive&&repo&&check.name?['--exclusive='+exclusiveCheckKey(repo,check.name)]:[];
  return {executable:process.execPath,args:[cli,...exclusive,workspace,check.executable,...check.args]};
}
export function serializedCheckShell(workspace:string,check:Pick<CheckCommand,'executable'|'args'>&{name?:string;exclusive?:boolean},repo?:string){const command=serializedCheck(workspace,check,repo);return '& '+[command.executable,...command.args].map(value=>"'"+value.replaceAll("'","''")+"'").join(' ');}
export function checkWorkspaceKey(workspace:string){const path=realpathSync.native(workspace);return createHash('sha256').update(process.platform==='win32'?path.toLowerCase():path).digest('hex');}
