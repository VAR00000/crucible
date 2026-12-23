import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {inspectWorkerJob,launchContainedProcess,readProcessIdentity,workerJobMembership} from './windows-job.ts';
import {removeOwnedDirectory} from './remove-owned-directory.ts';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';

/** Display an acknowledged, model-free Windows tray notice in a bounded owned process. */
export async function showWindowsFreshnessNotice(stateDirectory:string,message:string,noticeIdentity:string):Promise<{success:true;nonce:string;pid:number;identity:string;shownAt:string}>{
 if(process.platform!=='win32')throw Error('Native Windows freshness notifications are unavailable on this platform');
 const key=createHash('sha256').update(noticeIdentity).digest('hex').slice(0,32),root=join(stateDirectory,'native-notices',key);mkdirSync(root,{recursive:true});
 const requestPath=join(root,'request.json'),receiptPath=join(root,'display.json'),launchPath=join(root,'launch.json'),logPath=join(root,'process.log');
 const script=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../../scripts/windows-freshness-notice.ps1':'../../../scripts/windows-freshness-notice.ps1',import.meta.url));
 let nonce:string;
 if(existsSync(requestPath)){
  const request=JSON.parse(readFileSync(requestPath,'utf8')) as {version:number;nonce:string;noticeIdentity:string};
  if(request.version!==1||request.noticeIdentity!==noticeIdentity||!/^[a-f\d-]{36}$/i.test(request.nonce))throw Error('Retained native notice request has mismatched identity');
  nonce=request.nonce;
 }else{nonce=randomUUID();writeFileSync(requestPath,JSON.stringify({version:1,nonce,noticeIdentity,title:'Matt Pocock skill freshness',message,receiptPath}),{flag:'wx'});}
 const job='freshness-notice-'+nonce;
 let owner:{pid:number;identity:string}|undefined;
 try{
  if(existsSync(launchPath)){
   const prior=JSON.parse(readFileSync(launchPath,'utf8')) as {version:number;id:string;pid:number;identity:string;job:string};
   if(prior.version!==1||prior.id!==job||prior.job!==job||!Number.isSafeInteger(prior.pid)||!/^[0-9]+$/.test(prior.identity))throw Error('Retained native notice launch identity is invalid');
   const deadline=Date.now()+20_000;while(Date.now()<deadline&&readProcessIdentity(prior.pid)===prior.identity)await delay(50);
   if(readProcessIdentity(prior.pid)===prior.identity||inspectWorkerJob(job)>0)throw Error('Prior native freshness notification remains alive');
   if(existsSync(receiptPath)){
    const priorDisplay=JSON.parse(readFileSync(receiptPath,'utf8')) as {version:number;nonce:string;noticeIdentity:string;pid:number;identity:string;displayedEvent:boolean;shownAt?:string;iconDisposed:boolean;foregroundBefore?:string;foregroundAfter?:string};
    if(priorDisplay.version===1&&priorDisplay.nonce===nonce&&priorDisplay.noticeIdentity===noticeIdentity&&priorDisplay.pid===prior.pid
     &&priorDisplay.identity===prior.identity&&priorDisplay.displayedEvent===true&&priorDisplay.shownAt&&priorDisplay.iconDisposed===true)
     return {success:true,nonce,pid:prior.pid,identity:prior.identity,shownAt:priorDisplay.shownAt};
   }
   await removeOwnedDirectory(stateDirectory,root);mkdirSync(root,{recursive:true});
   writeFileSync(requestPath,JSON.stringify({version:1,nonce,noticeIdentity,title:'Matt Pocock skill freshness',message,receiptPath}),{flag:'wx'});
  }
  owner=launchContainedProcess(job,join(process.env.WINDIR!,'System32/WindowsPowerShell/v1.0/powershell.exe'),
   ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-RequestPath',requestPath],
   process.cwd(),logPath,launchPath,windowsPowerShellEnvironment());
  if(workerJobMembership(job,owner.pid,owner.identity)!=='owned')throw Error('Native freshness notification launch is not contained by its recorded Job Object');
  const deadline=Date.now()+20_000;
  while(Date.now()<deadline&&readProcessIdentity(owner.pid)===owner.identity)await delay(50);
  if(readProcessIdentity(owner.pid)===owner.identity)throw Error('Native freshness notification exceeded its bounded lifetime');
  if(inspectWorkerJob(job)>0)throw Error('Native freshness notification process containment remains alive after exit');
  const display=JSON.parse(readFileSync(receiptPath,'utf8')) as {version:number;nonce:string;noticeIdentity:string;pid:number;identity:string;displayedEvent:boolean;shownAt?:string;iconDisposed:boolean;foregroundBefore?:string;foregroundAfter?:string};
  if(display.version!==1||display.nonce!==nonce||display.noticeIdentity!==noticeIdentity||display.pid!==owner.pid||display.identity!==owner.identity
   ||display.displayedEvent!==true||!display.shownAt||display.iconDisposed!==true)
   throw Error('Native freshness notification display receipt does not match its owned launch');
  return {success:true,nonce,pid:owner.pid,identity:owner.identity,shownAt:display.shownAt};
 }catch(error){
  if(owner){const membership=workerJobMembership(job,owner.pid,owner.identity);
   if(membership==='owned')inspectWorkerJob(job,true);
   const deadline=Date.now()+5000;while(Date.now()<deadline&&(readProcessIdentity(owner.pid)===owner.identity||inspectWorkerJob(job)>0))await delay(50);
   if(readProcessIdentity(owner.pid)===owner.identity||inspectWorkerJob(job)>0)throw Error(`${String(error)}; owned freshness notification shutdown is unconfirmed (${owner.pid}, ${owner.identity}, ${job})`);
  }
  throw error;
 }finally{
  // Keep nonce-bound launch/display evidence so a restart can finish an
  // acknowledged delivery without displaying the same change set twice.
 }
}
