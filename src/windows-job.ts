import {execFile,execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {availableParallelism,tmpdir} from 'node:os';

const source=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../scripts/windows-job.cs':'../../scripts/windows-job.cs',import.meta.url));
const jobName=(id:string)=>{
  if(!/^[a-zA-Z0-9-]+$/.test(id))throw new Error('Invalid invocation job identity');
  return `Local\\herdr-factory-${id}`;
};
let executable:string|undefined;
export function windowsJobExecutable(timeout=15000):string{
  if(!executable){
    const contents=readFileSync(source),hash=createHash('sha256').update(contents).digest('hex');
    const directory=join(tmpdir(),'herdr-factory-native',hash),target=join(directory,'windows-job.exe');
    mkdirSync(directory,{recursive:true});
    if(!existsSync(target)){
      const temporary=join(directory,randomUUID()+'.exe');
      try{
        writeFileSync(temporary+'.cs',contents,{flag:'wx'});
        execFileSync(join(process.env.WINDIR!,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
          ['/nologo','/target:exe','/out:'+temporary,temporary+'.cs'],{windowsHide:true,timeout});
        try{renameSync(temporary,target);}catch(error){if(!existsSync(target))throw error;}
      }finally{rmSync(temporary,{force:true});rmSync(temporary+'.cs',{force:true});}
    }
    executable=target;
  }
  return executable;
}
function invoke(args:string[],{timeout=15000,path=windowsJobExecutable(),env}:
  {timeout?:number;path?:string;env?:NodeJS.ProcessEnv}={}):string{
  return execFileSync(path,args,{windowsHide:true,encoding:'utf8',timeout,env}).trim();
}

/** The lock owner handles deletion synchronously before it can observe pipe EOF. */
export async function withWindowsCleanupGuard<T>(args:string[],action:(remove:(command:string[])=>Promise<number>)=>Promise<T>):Promise<T|'busy'>{
 const helper=spawn(windowsJobExecutable(),args,{windowsHide:true});
 const closed=once(helper,'close');
 // Observe launch errors immediately even while waiting for the acknowledgement pipe.
 void closed.catch(()=>{});
 const lines=createInterface({input:helper.stdout})[Symbol.asyncIterator]();
 let detail='';
 helper.stderr.setEncoding('utf8').on('data',chunk=>{detail=(detail+chunk).slice(-2048);});
 helper.stdin.on('error',()=>{});
 const timer=setTimeout(()=>helper.kill(),15_000);
 try{
  const {value}=await lines.next();
  clearTimeout(timer);
  if(value==='busy')return 'busy';
  if(value!=='ready'){
   await closed;
   throw Error(detail.trim()||'Windows cleanup guard is unavailable');
  }
  return await action(async command=>{
   helper.stdin.write(command.map(field=>Buffer.from(field).toString('base64')).join(' ')+'\n');
   const {value}=await lines.next();
   if(value?.startsWith('ok '))return removedBytes(value.slice(3));
   if(value?.startsWith('error '))throw Error(Buffer.from(value.slice(6),'base64').toString('utf8'));
   throw Error(detail.trim()||'Windows cleanup helper ended without a removal receipt');
  });
 }finally{
  clearTimeout(timer);
  helper.stdin.end();
  await closed;
 }
}

function removedBytes(result:string):number{
 const count=Number(result.trim());
 if(!/^\d+$/.test(result.trim())||!Number.isSafeInteger(count))throw Error('Invalid Windows directory removal receipt');
 return count;
}
export async function removeWindowsDirectory(args:string[]):Promise<number>{
 return removedBytes(await windowsCleanupCommand(args));
}
export function removeWindowsDirectorySync(args:string[]):number{
 return removedBytes(invoke(args));
}
export async function windowsCleanupCommand(args:string[]):Promise<string>{
 const {stdout}=await promisify(execFile)(windowsJobExecutable(),args,{windowsHide:true});
 return stdout;
}

let cachedJobScope: string | undefined;
export function readWorkerJobScope(): string | undefined {
  if (process.platform !== 'win32') return;
  if (cachedJobScope) return cachedJobScope;
  try {
    const scope = invoke(['scope'], {timeout: 2_000});
    if (/^[a-f0-9]{64}$/.test(scope)) cachedJobScope = scope;
    return cachedJobScope;
  } catch { return; }
}
export function attachWorkerJob(id:string,pid:number,identity:string):void{
  if(!Number.isSafeInteger(pid)||pid<=0||!/^\d+$/.test(identity))throw new Error('Invalid worker process identity');
  invoke(['attach',String(pid),identity,jobName(id)]);
}

/**
 * Concurrent long verification commands on the local host: one per eight
 * logical processors, at most 16, unless HERDR_FACTORY_VERIFICATION_SLOTS sets 1-16.
 */
export function longVerificationSlots(env:NodeJS.ProcessEnv=process.env,processors=availableParallelism()):number{
  const configured=env.HERDR_FACTORY_VERIFICATION_SLOTS;
  if(configured===undefined)return Math.min(16,Math.max(1,Math.floor(processors/8)));
  if(!/^(?:[1-9]|1[0-6])$/.test(configured))throw Error('HERDR_FACTORY_VERIFICATION_SLOTS must be an integer from 1 to 16');
  return Number(configured);
}

/**
 * Waits until this process is the only holder of an exclusive project check, held until this exact process exits and
 * its contained job `job` is empty. `budgetMs` (0 for none) bounds the wait, so a stuck holder cannot outlast a check deadline.
 */
export async function acquireExclusiveCheck(key: string, job: string, budgetMs = 0): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid exclusive check key');
  if (!/^[a-zA-Z0-9-]+$/.test(job)) throw Error('Invalid exclusive check job');
  const identity = readProcessIdentity(process.pid);
  if (!identity) throw Error('Exclusive check owner process identity is unavailable');
  const helper = spawn(windowsJobExecutable(), ['exclusive-check', String(process.pid), identity, key, job],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((resolve, reject) => {
    let output = '', errors = '';
    const expiry = budgetMs > 0 ? setTimeout(() => {
      helper.kill();
      reject(Error(`Exclusive check was not admitted within its check budget (${budgetMs} ms); another run of it still holds the lock`));
    }, budgetMs) : undefined;
    helper.once('exit', () => clearTimeout(expiry));
    helper.stderr.setEncoding('utf8').on('data', data => { errors = (errors + data).slice(-2048); });
    helper.stdout.setEncoding('utf8').on('data', data => {
      output += data;
      if (!output.includes('\n')) return;
      clearTimeout(expiry);
      if (output.trim() !== 'acquired') { reject(Error('Invalid exclusive check acknowledgement')); return; }
      helper.stdout.destroy();
      helper.stderr.destroy();
      helper.unref();
      resolve();
    });
    helper.once('error', reject);
    helper.once('close', code => reject(Error(`Exclusive check unavailable (exit ${code})${errors.trim() ? ': ' + errors.trim() : ''}`)));
  });
}

/** The native waiter holds a machine slot until this exact process exits. */
export async function acquireVerificationSlot(owner?: string, verificationClass?: 'short'): Promise<'acquired' | 'inherited'> {
  const identity = readProcessIdentity(process.pid);
  if (!identity) throw Error('Verification owner process identity is unavailable');
  const helper = spawn(windowsJobExecutable(),
    [verificationClass === 'short' ? 'verification-slot-short' : 'verification-slot',
      String(process.pid), identity, ...(owner?.split('|') ?? [])],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HERDR_FACTORY_VERIFICATION_SLOTS: String(longVerificationSlots()) } });
  return new Promise((resolve, reject) => {
    let output = '', errors = '';
    helper.stderr.setEncoding('utf8').on('data', data => { errors = (errors + data).slice(-2048); });
    helper.stdout.setEncoding('utf8').on('data', data => {
      output += data;
      if (!output.includes('\n')) return;
      const mode = output.trim();
      if (mode !== 'acquired' && mode !== 'inherited') {
        reject(Error('Invalid verification slot acknowledgement'));
        return;
      }
      helper.stdout.destroy();
      helper.stderr.destroy();
      helper.unref();
      resolve(mode);
    });
    helper.once('error', reject);
    helper.once('close', code => reject(Error(`Verification slot unavailable (exit ${code})${errors.trim() ? ': ' + errors.trim() : ''}`)));
  });
}
/** Create the product process suspended, establish its kill-on-close Job Object, then resume it. */
export function launchContainedProcess(id:string,executable:string,args:string[],cwd:string,logPath:string,receiptPath:string,
  env?:NodeJS.ProcessEnv):{pid:number;identity:string}{
  if(process.platform!=='win32')throw Error('Contained product launch requires native Windows');
  if(existsSync(receiptPath))throw Error('A prior contained product launch receipt needs reconciliation before relaunch');
  try{
    const output=invoke(['launch-contained',id,cwd,executable,logPath,receiptPath,'--',...args],{env}),match=output.match(/^(\d+)\|(\d+)$/);
    if(!match)throw Error('Contained product launch returned invalid process identity');
    const receipt=JSON.parse(readFileSync(receiptPath,'utf8')) as {version:number;id:string;pid:number;identity:string;job:string};
    if(receipt.version!==1||receipt.id!==id||receipt.pid!==Number(match[1])||receipt.identity!==match[2]||receipt.job!==id)
      throw Error('Contained product launch receipt does not match its exact identity');
    return {pid:receipt.pid,identity:receipt.identity};
  }catch(error){
    if(existsSync(receiptPath)){
      const receipt=JSON.parse(readFileSync(receiptPath,'utf8')) as {version:number;id:string;pid:number;identity:string;job:string};
      if(receipt.version!==1||receipt.id!==id||receipt.job!==id||!Number.isSafeInteger(receipt.pid)||receipt.pid<=0||!/^\d+$/.test(receipt.identity))
        throw Error(`${String(error)}; contained launch receipt is untrusted and must be preserved (${receiptPath})`);
      const member=workerJobMembership(id,receipt.pid,receipt.identity);
      if(member==='owned')inspectWorkerJob(id,true);
      else if(member==='unowned')stopOwnedProcess(receipt.pid,receipt.identity);
      const deadline=Date.now()+5000;
      while(Date.now()<deadline&&(readProcessIdentity(receipt.pid)===receipt.identity||inspectWorkerJob(id)>0))
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
      if(readProcessIdentity(receipt.pid)===receipt.identity||inspectWorkerJob(id)>0)
        throw Error(`${String(error)}; contained launch shutdown is unconfirmed (${receipt.pid}, ${receipt.identity}, ${id}); preserve ${receiptPath}`);
      unlinkSync(receiptPath);
    }
    throw error;
  }
}
/** Optional check ownership crosses Core's service boundary as non-secret metadata. */
export async function watchCheckOwner(id:string,pid:number,identity:string,owner=process.env.HERDR_FACTORY_CHECK_OWNER):Promise<{owner:string;pid:number;identity:string}|undefined>{
  if(owner===undefined)return;
  const parts=owner.split('|');
  if(parts.length!==3||!/^[a-f\d-]{36}$/i.test(parts[0]!)||!/^\d+$/.test(parts[1]!)||!/^\d+$/.test(parts[2]!)
    ||!Number.isSafeInteger(Number(parts[1]))||Number(parts[1])<=0||!Number.isSafeInteger(pid)||pid<=0||!/^\d+$/.test(identity))
    throw Error('Invalid check owner binding');
  const child=spawn(windowsJobExecutable(),['watch-check',...parts,jobName(id),String(pid),identity],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  const helperIdentity=child.pid?readProcessIdentity(child.pid):undefined;
  await new Promise<void>((resolve,reject)=>{
    let ready=false,settled=false,output='',errors='';
    const release=()=>{clearTimeout(timer);child.stdout.destroy();child.stderr.destroy();child.unref();};
    const fail=(error:Error)=>{
      if(ready){if(readProcessIdentity(pid)===identity)inspectWorkerJob(id,true);return;}
      if(settled)return;settled=true;release();
      if(child.pid&&helperIdentity)stopOwnedProcess(child.pid,helperIdentity);
      reject(error);
    };
    const timer=setTimeout(()=>fail(Error('Check owner watcher readiness was not observed')),5000);
    child.once('error',fail);
    child.once('exit',()=>fail(Error('Check owner watcher exited: '+errors.trim())));
    child.stderr.on('data',(data:Buffer)=>{errors=(errors+data.toString('utf8')).slice(-2048);});
    child.stdout.on('data',(data:Buffer)=>{
      output+=data.toString('utf8');if(!output.includes('\n'))return;
      if(output.trim()!=='ready'||!child.pid||!helperIdentity){fail(Error('Invalid check owner watcher readiness'));return;}
      ready=true;settled=true;release();resolve();
    });
  });
  return {owner,pid:child.pid!,identity:helperIdentity!};
}
export function inspectWorkerJob(id:string,terminate=false):number{
  const result=invoke(['inspect',jobName(id),String(terminate)]);
  if(!/^-?\d+$/.test(result)||Number(result)<-1)throw new Error('Invalid worker job observation');
  return Number(result);
}
/** Reads exact process identity, liveness and Job Object membership under one process handle. */
export function workerJobMembership(id:string,pid:number,identity:string):'owned'|'exited'|'absent'|'foreign'|'unowned'{
 if(!Number.isSafeInteger(pid)||pid<=0||!/^[0-9]+$/.test(identity))throw new Error('Invalid worker job membership identity');
 const result=invoke(['member',id,String(pid),identity,jobName(id)]);
 if(result==='owned'||result==='exited'||result==='absent'||result==='foreign'||result==='unowned')return result;
 throw new Error('Invalid worker job membership observation');
}
export function readProcessIdentity(pid:number,remainingMs?:()=>number):string|undefined{
  if(!Number.isSafeInteger(pid)||pid<=0)throw new Error('Invalid process identity');
  const path=windowsJobExecutable(remainingMs?.());
  const result=invoke(['identity',String(pid)],{timeout:remainingMs?.(),path});
  if(result==='absent')return;
  if(!/^\d+$/.test(result))throw new Error('Could not establish process identity');
  return result;
}

export function readLiveProcessIdentity(pid:number):string|undefined {
  if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Invalid process identity');
  const result=invoke(['live-identity',String(pid)]);
  if(result==='absent')return;
  if(!/^\d+$/.test(result))throw Error('Could not establish live process identity');
  return result;
}

export function readLeaseCallerIdentity(pid:number):string|undefined {
  const result=invoke(['lease-caller',String(process.pid),String(process.ppid),String(pid)],{timeout:5_000});
  return /^\d+$/.test(result)?result:undefined;
}

export function bindSuperagentWake(id:string,pid:number,identity:string){
  invoke(['bind-superagent-wake',id,String(pid),identity]);
}

export function inSuperagentWake(pid:number){
  if(process.platform!=='win32')return false;
  const result=invoke(['in-superagent-wake',String(pid)]);
  if(result!=='yes'&&result!=='no')throw Error('Could not establish superagent wake membership.');
  return result==='yes';
}

/** Stops only the creation-identity-matched process; never follows parent-PID trees. */
export function stopOwnedProcess(pid:number,identity:string):'absent'|'foreign'|'stopped'{
  if(!Number.isSafeInteger(pid)||pid<=0||!/^\d+$/.test(identity))throw new Error('Invalid owned process identity');
  const result=invoke(['stop-owned',String(pid),identity]);
  if(result!=='absent'&&result!=='foreign'&&result!=='stopped')throw new Error('Invalid owned process stop observation');
  return result;
}
