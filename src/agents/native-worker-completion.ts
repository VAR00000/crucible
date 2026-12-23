import {createHash} from 'node:crypto';
import {existsSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import type {Invocation} from './herdr.ts';
import type {ObservedNativeJournal} from './native-worker.ts';

type FileStamp={path:string;bytes:number;sha256:string};

function stamp(path:string):FileStamp;
function stamp(path:string,observed:ObservedNativeJournal):FileStamp|undefined;
function stamp(path:string,observed?:ObservedNativeJournal):FileStamp|undefined{
 const before=statSync(path);
 if(observed&&before.size<observed.bytes)throw Error('Native completion journal shrank before staging');
 const content=readFileSync(path),after=statSync(path);
 if(observed){
  const digest=createHash('sha256').update(content.subarray(0,observed.bytes)).digest('hex');
  if(content.length<observed.bytes||digest!==observed.sha256)throw Error('Native completion journal rewrote observed bytes before staging');
  if(before.ino===after.ino&&after.size>=before.size&&after.size>observed.bytes)return;
 }
 if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ino!==after.ino||content.length!==after.size)
  throw Error('Native completion source changed during observation');
 return {path:realpathSync.native(path),bytes:content.length,sha256:createHash('sha256').update(content).digest('hex')};
}

/** Producer checkpoint in the existing invocation directory, before process cleanup. */
export function nativeCompletion(invocation:Invocation,session:string,source:ObservedNativeJournal,owner:{pid:number;identity:string}){
 // The provider can append lifecycle records after the final answer. Re-read
 // them through NativeWorkerJournal before staging any completion.
 const journal=stamp(source.path,source);
 if(!journal)return;
 return {version:1,id:invocation.id,session,owner,journal,output:stamp(join(invocation.directory,'stdout.log'))};
}

/** A staged result cannot authorize effects across newer native activity or changed output. */
export function currentNativeCompletion(invocation:Invocation,environment:NodeJS.ProcessEnv):boolean{
 const file=join(invocation.directory,'native-completion.json');
 if(!invocation.nativeCopilot||!existsSync(file))return false;
 const staged=JSON.parse(readFileSync(file,'utf8')),started=JSON.parse(readFileSync(join(invocation.directory,'started.json'),'utf8'));
 const session=invocation.nativeResume&&existsSync(invocation.nativeResume.path)?invocation.nativeResume.session:invocation.id;
 if(staged.version!==1||staged.id!==invocation.id||started.id!==invocation.id||staged.session!==session
  ||staged.owner?.pid!==started.wrapperPid||staged.owner?.identity!==started.wrapperIdentity)
  throw Error('Native completion does not belong to this invocation');
 const journal=join(environment.COPILOT_HOME??join(homedir(),'.copilot'),'session-state',session,'events.jsonl');
 for(const [path,expected] of [[journal,staged.journal],[join(invocation.directory,'stdout.log'),staged.output]] as const){
  const current=stamp(path);
  const fold=(path?:string)=>process.platform==='win32'?path?.toLowerCase():path;
  if(fold(current.path)!==fold(expected?.path)||current.bytes!==expected.bytes||current.sha256!==expected.sha256)return false;
 }
 return true;
}
