import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {MachineLeases,defaultLeaseWaitMs,leaseWaitMessage,machineLeasePath,type LeaseKind,type MachineLease} from '../src/runtime/machine-leases.ts';
import {machineLeasesEnabled} from '../src/runtime/machine-lease-settings.ts';
import {leaseContentionReason} from '../src/runtime/parallelism.ts';
import {attachWorkerJob} from '../src/platform/windows-job.ts';

type TestLeaseKind = Extract<LeaseKind,'suite'|'browser'|'scenario'>;
export interface TestLeaseBinding {id:string;directory:string}
export const testLeaseAdmitted='test-lease-admitted';

export function testLeaseKind(full:boolean,files:string[]):TestLeaseKind|undefined {
  if(full)return 'suite';
  const paths=files.map(file=>file.replaceAll('\\','/').toLowerCase());
  const kind=paths.some(file=>/(^|\/)test\/temporal\//.test(file))?'scenario':
    paths.some(file=>/(^|\/)test\/dashboard-browser(?:-[^/]+)?\.test\.ts$/.test(file))?'browser':undefined;
  return kind&&files.length>1?'suite':kind;
}

/** Contained suite children share the top-level harness lease. */
export async function withTestLease<T>(kind:TestLeaseKind|undefined,run:(suiteLease?:TestLeaseBinding)=>Promise<T>):Promise<T> {
  if(!kind||!machineLeasesEnabled())return run();
  const exclusive=kind==='suite',parentId=process.env.HERDR_FACTORY_TEST_SUITE_LEASE;
  const controller=new AbortController();
  const interrupt=()=>controller.abort();
  process.on('SIGINT',interrupt);process.on('SIGTERM',interrupt);
  let lease:MachineLease|undefined,table:MachineLeases|undefined;
  let stopHeartbeat:(()=>void)|undefined;
  try{
    const inheritedId=parentId||process.env.CRUCIBLE_LEASE_ID;
    if(inheritedId){
      const parent=new MachineLeases();
      const requestedAt=new Date().toISOString();
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(defaultLeaseWaitMs)]);
      const inherited=await parent.inherited(inheritedId,exclusive,signal,
        ()=>console.error(leaseWaitMessage(kind,{requestedAt,reason:leaseContentionReason})));
      if(inherited)return await run({id:inherited.id,directory:dirname(parent.path)});
      if(parentId)throw Error('The parent harness lease is unavailable.');
    }
    const local=process.env.LOCALAPPDATA;
    const directory=process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY??join(local?join(local,'Temp'):tmpdir(),'Crucible-Test-Leases');
    table=new MachineLeases(machineLeasePath({CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:directory}));
    lease=await table.acquire({kind,exclusive,processBound:true,signal:controller.signal,
      onWait:wait=>console.error(leaseWaitMessage(kind,wait))});
    attachWorkerJob(lease.id,lease.pid,lease.identity);
    stopHeartbeat=table.heartbeat(lease,console.error);
    return await run({id:lease.id,directory:dirname(table.path)});
  }finally{
    process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);
    stopHeartbeat?.();
    try{if(lease)table!.release(lease.id,lease);}
    catch(error){console.error(`Could not release machine lease ${lease?.id}. ${String(error)}`);}
  }
}
