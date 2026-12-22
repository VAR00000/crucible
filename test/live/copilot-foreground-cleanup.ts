import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';

type Owner={pid:number;identity:string;job:string};
type Attempt={label:string;job:string;owner:string};
type Core=(...args:string[])=>Promise<any>;
/** Test lifetime only. A failing native handover must not abandon the independently owned outer job. */
export async function cleanupCopilotForeground(attempt:Attempt,hc:Core,retire:(owner:Owner)=>Promise<void>){
 const errors:unknown[]=[];let owner:Owner|undefined;
 const label='factory-retained-status='+attempt.label;
 const terminals=async()=>(await hc('ls','--all','--json','--label',label)).terminals as {address:string}[];
 const deadline=Date.now()+15000;
 let candidates:{address:string}[]=[];
 try{candidates=await terminals();}catch(error){errors.push(error);}
 while(!existsSync(attempt.owner)&&Date.now()<deadline){
  try{const states=await Promise.all(candidates.map(candidate=>hc('get','--json',candidate.address)));
   if(states.length&&states.every(state=>state.state==='finished'))break;
  }catch(error){errors.push(error);candidates=[];}
  await delay(50);
 }
 try{
  assert.ok(existsSync(attempt.owner),'Owned foreground launch identity remains unavailable');
  let observed:Owner|undefined,parseError:unknown;
  do{
   try{observed=JSON.parse(readFileSync(attempt.owner,'utf8')) as Owner;break;}
   catch(error){parseError=error;await delay(50);}
  }while(Date.now()<deadline);
  if(!observed)throw parseError??Error('Owned foreground launch identity remains unavailable');
  assert.equal(observed.job,attempt.job);assert.ok(Number.isSafeInteger(observed.pid)&&observed.pid>0&&/^\d+$/.test(observed.identity));
  owner=observed;
 }catch(error){errors.push(error);}
 for(const candidate of candidates)try{const detail=await hc('get','--json',candidate.address);
  assert.equal(detail.labels['factory-retained-status'],attempt.label);if(owner)assert.equal(detail.pid,owner.pid);
 }catch(error){errors.push(error);}
 if(owner){
  try{await retire(owner);}catch(error){errors.push(error);}
  try{if(inspectWorkerJob(owner.job)>=0)inspectWorkerJob(owner.job,true);}catch(error){errors.push(error);}
 }
 try{
  candidates=await terminals();
  for(const candidate of candidates){
   let detail=await hc('get','--json',candidate.address);assert.equal(detail.labels['factory-retained-status'],attempt.label);
   const end=Date.now()+15000;while(detail.state==='live'&&Date.now()<end){await delay(50);detail=await hc('get','--json',candidate.address);}
   assert.equal(detail.state,'finished','Owned foreground shutdown remains unresolved');
   await hc('rm','--json',candidate.address);
  }
 }catch(error){errors.push(error);}
 try{
  assert.ok(owner,'No stopped-process claim is possible without the owned launch identity');
  assert.notEqual(processIdentity(owner.pid),owner.identity);assert.equal(inspectWorkerJob(owner.job),-1);
  assert.equal((await terminals()).length,0);
 }catch(error){errors.push(error);}
 if(errors.length)throw new AggregateError(errors,'Foreground cleanup or handover remains unresolved');
 return {processesStopped:true,kernelAbsent:true};
}
