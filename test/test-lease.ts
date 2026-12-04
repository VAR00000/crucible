import {MachineLeases,leaseWaitMessage,type LeaseKind,type MachineLease} from '../src/machine-leases.ts';
import {machineLeasesEnabled} from '../src/machine-lease-settings.ts';
import {leaseContentionReason} from '../src/parallelism.ts';
import {attachWorkerJob} from '../src/windows-job.ts';

type TestLeaseKind = Extract<LeaseKind,'suite'|'browser'|'scenario'>;

export function testLeaseKind(full:boolean,files:string[]):TestLeaseKind|undefined {
  if(full)return 'suite';
  const paths=files.map(file=>file.replaceAll('\\','/').toLowerCase());
  const kind=paths.some(file=>/(^|\/)test\/temporal\//.test(file))?'scenario':
    paths.some(file=>/(^|\/)test\/dashboard-browser(?:-[^/]+)?\.test\.ts$/.test(file))?'browser':undefined;
  return kind&&files.length>1?'suite':kind;
}

/** Contained suite children share the top-level harness lease. */
export async function withTestLease<T>(kind:TestLeaseKind|undefined,run:(suiteLease?:string)=>Promise<T>):Promise<T> {
  if(!kind||!machineLeasesEnabled())return run();
  const table=new MachineLeases(),exclusive=kind==='suite',parentId=process.env.HERDR_FACTORY_TEST_SUITE_LEASE;
  const controller=new AbortController();
  const interrupt=()=>controller.abort();
  process.on('SIGINT',interrupt);process.on('SIGTERM',interrupt);
  let lease:MachineLease|undefined,stopHeartbeat:(()=>void)|undefined;
  try{
    const inheritedId=parentId||process.env.CRUCIBLE_LEASE_ID;
    if(inheritedId){
      const requestedAt=new Date().toISOString();
      const inherited=await table.inherited(inheritedId,exclusive,controller.signal,
        ()=>console.error(leaseWaitMessage(kind,{requestedAt,reason:leaseContentionReason})));
      if(inherited)return await run(inherited.id);
      if(parentId)throw Error('The parent harness lease is unavailable.');
    }
    lease=await table.acquire({kind,exclusive,waitMs:Infinity,signal:controller.signal,
      onWait:wait=>console.error(leaseWaitMessage(kind,wait))});
    attachWorkerJob(lease.id,lease.pid,lease.identity);
    stopHeartbeat=table.heartbeat(lease,console.error);
    return await run(lease.id);
  }finally{
    process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);
    stopHeartbeat?.();
    try{if(lease)table.release(lease.id,lease);}
    catch(error){console.error(`Could not release machine lease ${lease?.id}. ${String(error)}`);}
  }
}
