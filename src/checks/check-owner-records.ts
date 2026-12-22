import {readdirSync,readFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {checkRecordDirectory} from './check-records.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {inspectWorkerJob} from '../platform/windows-job.ts';

const recordName=/^(?:exclusive-)?[a-f0-9]{64}\.owner$/;

/**
 * Removes the owner records of serialized and exclusive project checks whose owner is gone. The native helper writes a record when a
 * check starts and rewrites it for the next one, so a power-off or a killed Runner leaves the dead one behind. A record is dead when
 * its owner PID no longer has the recorded creation identity (a PID another process took after a reboot is not the owner) and its
 * contained job has no live member. A record with no content was torn by the power-off and names no process. A record with other
 * content is kept for reconciliation, as are staging files and anything else. Returns the pruned file names.
 */
export function pruneDeadCheckOwners(directory=checkRecordDirectory()):string[]{
  const pruned:string[]=[];
  for(const name of readdirSync(directory)){
    if(!recordName.test(name))continue;
    const path=join(directory,name);
    try{
      const lines=readFileSync(path,'utf8').split(/\r?\n/).filter(Boolean);
      if(lines.length){
        const [job,pid,identity]=lines;
        if(lines.length!==3||!/^[a-zA-Z0-9-]+$/.test(job!)||!/^[1-9]\d*$/.test(pid!)||!/^\d+$/.test(identity!)||!Number.isSafeInteger(Number(pid)))continue;
        if(processIdentity(Number(pid))===identity||inspectWorkerJob(job!)>0)continue;
      }
      unlinkSync(path);
      pruned.push(name);
    }catch{/* A record another run is replacing, or one that cannot be read, is left alone. */}
  }
  return pruned;
}
