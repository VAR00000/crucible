import {fork} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {MachineLeases,defaultLeaseWaitMs,leaseWaitMessage,type LeaseKind,type LeaseOwner,type MachineLease} from './machine-leases.ts';
import {attachWorkerJob,inspectWorkerJob,readLeaseCaller} from '../platform/windows-job.ts';

export type LeaseCommand = 'acquire'|'release'|'run'|'list';

const describe=(lease:MachineLease)=>`${lease.kind}${lease.exclusive?' (exclusive)':''} · ${lease.work?'Crucible ':''}PID ${lease.pid}`;
const print=(value:string)=>writeFileSync(1,value+'\n');
const report=(value:string)=>{
  try{writeFileSync(2,value+'\n');}catch{/* A closed diagnostics stream cannot change the command's status. */}
};

function leaseCaller(options:Map<string,string>):LeaseOwner {
  const caller=readLeaseCaller(options.has('owner-pid')?Number(options.get('owner-pid')):undefined);
  if(!caller)throw Error('The lease owner PID must be the caller or a live descendant of the caller.');
  return caller;
}

export async function leaseCommand(command:LeaseCommand,options:Map<string,string>,operand?:string,args?:string[]):Promise<number> {
  const table=new MachineLeases();
  const json=options.has('json');
  if(command==='list'){
    const snapshot=table.list();
    if(json)print(JSON.stringify(snapshot));
    else {
      for(const row of snapshot.held)print(`${row.staleSince?'Stale':'Held '}   ${describe(row)} since ${row.staleSince??row.acquiredAt}  ${row.id}`);
      for(const row of snapshot.waiting)print(`Waiting ${describe(row)} since ${row.requestedAt} · ${row.priority} · ${row.waitReason}  ${row.id}`);
      for(const row of snapshot.expired)print(`Expired ${describe(row)} at ${row.expiredAt} · ${row.expiryReason}  ${row.id}`);
      if(!snapshot.held.length&&!snapshot.waiting.length&&!snapshot.expired.length)print('No machine leases held or waiting.');
    }
    return 0;
  }
  if(command==='release'){
    const stale=options.has('stale');
    const released=stale?table.overrideStale(operand!):table.release(operand!,leaseCaller(options),true);
    if(json)print(JSON.stringify({id:operand,released}));
    else print(released?'Released '+operand:stale?'No stale process-bound lease with that ID.':
      'Release requires the process binding from lease acquire.');
    return released?0:1;
  }
  const controller=new AbortController();
  let interrupted=0,job:string|undefined;
  const interrupt=(code:number)=>{
    interrupted=code;
    controller.abort();
    if(job)inspectWorkerJob(job,true);
  };
  const interruptInput=()=>interrupt(130),terminate=()=>interrupt(143);
  process.on('SIGINT',interruptInput);process.on('SIGTERM',terminate);
  try {
    const caller=command==='acquire'?leaseCaller(options):undefined;
    const kind=options.get('kind') as LeaseKind;
    const lease=await table.acquire({kind,priority:options.has('urgent')?'urgent':'normal',exclusive:options.has('exclusive'),processBound:command==='run',
      pid:caller?.pid,ownerIdentity:caller?.identity,
      waitMs:options.has('max-wait')?Number(options.get('max-wait'))*1000:command==='run'?Infinity:defaultLeaseWaitMs,
      onWait:wait=>report(leaseWaitMessage(kind,wait)),
      maxDurationMs:options.has('max-duration')?Math.ceil(Number(options.get('max-duration'))*1000):undefined,signal:controller.signal});
    if(command==='acquire'){
      print(json?JSON.stringify(lease):lease.id);
      return 0;
    }
    let owner:LeaseOwner=lease;
    try {
      const entry=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../lease-worker.ts':'../lease-worker.js',import.meta.url));
      // The contained worker owns the command and must survive an abrupt exit of this observer.
      const child=fork(entry,[],{stdio:['inherit','inherit','inherit','ipc'],detached:true,windowsHide:true,
        env:{...process.env,CRUCIBLE_LEASE_ID:lease.id}});
      const closed=new Promise<number>((resolve,reject)=>{
        child.once('error',reject);child.once('close',code=>resolve(code??1));
      });
      void closed.catch(()=>{});
      try {
        if(!child.pid){await closed;throw Error('Machine lease command worker did not start');}
        const receiver=table.owner(child.pid);
        attachWorkerJob(lease.id,receiver.pid,receiver.identity);
        job=lease.id;
        await table.transferRun(lease.id,lease,receiver,controller.signal);
        owner=receiver;
        await new Promise<void>((resolve,reject)=>child.send({args,lease},error=>error?reject(error):resolve()));
        const code=await closed;
        return interrupted||code;
      }catch(error){
        if(job)inspectWorkerJob(job,true);
        else child.kill();
        await closed.catch(()=>{});
        throw error;
      }
    } finally {
      job=undefined;
      try{if(!table.release(lease.id,owner))report(`Machine lease ${lease.id} was already gone or had changed at release.`);}
      catch(error){report(`Could not release machine lease ${lease.id}. ${String(error)}`);}
    }
  } catch(error) {
    if(interrupted)return interrupted;
    throw error;
  } finally {process.off('SIGINT',interruptInput);process.off('SIGTERM',terminate);}
}
