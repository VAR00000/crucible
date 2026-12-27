// Admission at the moment an invocation starts: agents per ticket, all agents and local jobs (checks) are bounded by
// the project's parallelism and the machine, counting what really runs. Rows belong to workflow invocations, so a retried
// admission keeps its place; a closed workflow's rows are cleared.
import {DatabaseSync} from 'node:sqlite';
import {realpathSync} from 'node:fs';
import {join} from 'node:path';
import {GitDelivery} from '../project/git.ts';
import {admit,schedulerLimits} from '../runtime/parallelism.ts';
import {recordSlotWait,sampleMachine,schedulerState} from '../runtime/machine-probe.ts';
import {notifySlotChange} from './goal-admission.ts';
import {beginPublication,retryPublicationLock,sweepClosedPublication} from './publication-sweep.mjs';

const lockWaitMs=2000;
const writeSlots=(database,operation)=>retryPublicationLock(database,operation,undefined,lockWaitMs);

async function dispatchDatabase(repo){
  const common=realpathSync.native(await new GitDelivery().command(repo,'rev-parse','--path-format=absolute','--git-common-dir'));
  const database=new DatabaseSync(join(common,'herdr-factory-owner.sqlite'));
  try{
    database.exec(`PRAGMA busy_timeout=${lockWaitMs};
      CREATE TABLE IF NOT EXISTS ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS dispatch_slots (owner TEXT PRIMARY KEY,kind TEXT NOT NULL,ticket TEXT NOT NULL,at INTEGER NOT NULL)`);
    return database;
  }catch(error){database.close();throw error;}
}

/** Admits one invocation of `kind` for `ticket`, or says why it waits. `stale(owner)` clears rows of closed workflows;
 * `state` is the directory where the dashboard reads which tickets wait. */
export async function admitDispatch({repo,owner,kind,ticket,parallelism,sample,stale,maxRemote,client,state}){
  const database=await dispatchDatabase(repo);
  try{
    await sweepClosedPublication(database,client);
    if(stale){
      // Local admission does not wait on hosted workflows to validate its load.
      const rows=database.prepare("SELECT owner FROM dispatch_slots WHERE (kind='remote')=?").all(Number(kind==='remote'));
      for(const row of rows)if(row.owner!==owner&&await stale(row.owner))
        await writeSlots(database,()=>database.prepare('DELETE FROM dispatch_slots WHERE owner=?').run(row.owner));
    }
    await beginPublication(database,undefined,lockWaitMs);
    try{
      if(database.prepare('SELECT owner FROM dispatch_slots WHERE owner=?').get(owner)){database.exec('COMMIT');return {admitted:true};}
      const count=(sql,...args)=>database.prepare(sql).get(...args).count;
      if(kind==='remote'){
        const admitted=count("SELECT COUNT(*) count FROM dispatch_slots WHERE kind='remote'")<maxRemote;
        if(admitted)database.prepare('INSERT INTO dispatch_slots(owner,kind,ticket,at) VALUES (?,?,?,?)').run(owner,kind,ticket,Date.now());
        database.exec('COMMIT');
        if(admitted&&state)recordSlotWait(state,ticket,undefined);
        // The ticket now leaves this machine free, so another one can start.
        if(admitted)notifySlotChange();
        return {admitted};
      }
      sample??=sampleMachine();
      const load={tickets:count("SELECT COUNT(DISTINCT ticket) count FROM dispatch_slots WHERE kind!='remote'"),agents:count("SELECT COUNT(*) count FROM dispatch_slots WHERE kind='agent'"),
        local:count("SELECT COUNT(*) count FROM dispatch_slots WHERE kind='local'")};
      const limits=schedulerLimits(parallelism,sample,load,schedulerState(sample));
      let decision=admit(kind,limits,load);
      if(decision.admitted&&kind==='agent'&&count("SELECT COUNT(*) count FROM dispatch_slots WHERE kind='agent' AND ticket=?",ticket)>=limits.agentsPerTicket)
        decision={admitted:false,reason:`queued: machine limit (${limits.agentsPerTicket} agent${limits.agentsPerTicket===1?'':'s'} per ticket)`};
      if(decision.admitted)database.prepare('INSERT INTO dispatch_slots(owner,kind,ticket,at) VALUES (?,?,?,?)').run(owner,kind,ticket,Date.now());
      const working=count('SELECT COUNT(*) count FROM dispatch_slots WHERE ticket=?',ticket)>0;
      database.exec('COMMIT');
      if(state)recordSlotWait(state,ticket,working?undefined:decision.reason?.replace(/^queued: /,''));
      return decision;
    }catch(error){if(database.isTransaction)database.exec('ROLLBACK');throw error;}
  }finally{database.close();}
}

/** What the tickets with an admitted invocation do: some only wait for a cloud Developer (#1250), the others run something on this machine. */
export async function dispatchedTickets(repo){
  const database=await dispatchDatabase(repo);
  try{
    const rows=database.prepare("SELECT ticket,MIN(kind='remote') cloud FROM dispatch_slots GROUP BY ticket").all();
    const of=cloud=>new Set(rows.filter(row=>row.cloud===cloud).map(row=>row.ticket));
    return {cloud:of(1),here:of(0)};
  }finally{database.close();}
}

export async function dispatchKind(repo,owner){
  const database=await dispatchDatabase(repo);
  try{return database.prepare('SELECT kind FROM dispatch_slots WHERE owner=?').get(owner)?.kind;}
  finally{database.close();}
}

export async function releaseDispatch({repo,owner}){
  const database=await dispatchDatabase(repo);
  try{
    const {changes}=await writeSlots(database,()=>database.prepare('DELETE FROM dispatch_slots WHERE owner=?').run(owner));
    if(changes)notifySlotChange();
  }
  finally{database.close();}
}

/** The ticket a workflow belongs to: its goal outcome, or the root workflow. */
export const dispatchTicket=workflowId=>/^(.*?\/outcome\/[^/]+)/.exec(workflowId)?.[1]??workflowId.split('/')[0];
