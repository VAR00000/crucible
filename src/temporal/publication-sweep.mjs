import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {join, relative, sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {GitDelivery} from '../git.ts';
import {canonicalPath, samePath, stateLocation} from '../path-identity.ts';
import {FactoryStore} from '../store.ts';
import {recordPublicationOutcome} from './publication-ownership.mjs';
import {temporalWorkerAddress} from './worker-connection.mjs';

// Release 7 reservations recorded the author's directory but no workflow identity.
export function publicationGoal({state,route},ticket){
  if(!route||!state)return;
  const root=stateLocation(route.state);
  const [native,intake,artifacts,revision,assignment]=relative(canonicalPath(root),canonicalPath(state)).split(sep);
  if(native!=='native'||artifacts!=='artifacts'||!assignment||!/^temporal-\d+$/.test(revision))return;
  try{
    const store=new FactoryStore(route.state,{readOnly:true});
    try{
      const admission=store.intake(intake).temporalAdmission;
      if(!admission?.runId||admission.routeAttempt!==route.attempt||revision!=='temporal-'+admission.revision)return;
      const {workflowId,runId,namespace,address}=admission;
      if(!ticket){
        const keyPath=join(root,native,intake,artifacts,revision,assignment,'outcome-key.txt');
        if(existsSync(keyPath))ticket=readFileSync(keyPath,'utf8').trim();
      }
      const label=ticket&&store.tickets(intake).find(binding=>binding.outcome===ticket)?.ticket?.id;
      return {intake,workflowId,runId,namespace,address,ticket:label??ticket};
    }finally{store.close();}
  }catch{return undefined;}
}

const closedStatuses=new Set(['COMPLETED','FAILED','CANCELLED','TERMINATED','CONTINUED_AS_NEW','TIMED_OUT']);

async function closedPublicationStatus(client,goal){
  if(!goal?.workflowId||!goal.runId||client.options.namespace!==goal.namespace||
    (goal.address&&goal.address!==temporalWorkerAddress(client.connection)))return;
  try{
    const execution=await client.withDeadline(Date.now()+5000,()=>client
      .getHandle(goal.workflowId,goal.runId,{followRuns:false}).describe());
    if(execution.workflowId===goal.workflowId&&execution.runId===goal.runId&&closedStatuses.has(execution.status.name))
      return execution.status.name;
  }catch{/* An unavailable readback cannot establish that the holder ended. */}
}

async function retryPublicationLock(database,operation,signal){
  const {timeout}=database.prepare('PRAGMA busy_timeout').get();
  const deadline=Date.now()+5000;
  for(let backoff=25;;backoff=Math.min(backoff*2,500)){
    signal?.throwIfAborted();
    try{
      // Yield between attempts even on connections with a synchronous busy timeout.
      if(timeout)database.exec('PRAGMA busy_timeout=0');
      try{return operation();}
      finally{if(timeout)database.exec(`PRAGMA busy_timeout=${timeout}`);}
    }catch(error){
      const code=error?.errcode&255,remaining=deadline-Date.now();
      if((code!==5&&code!==6)||remaining<=0)throw error;
      await delay(Math.min(backoff,remaining),undefined,{signal});
    }
  }
}

export async function sweepClosedPublication(database,client,stateFile,signal){
  if(!client)return;
  const read=()=>JSON.parse(database.prepare('SELECT document FROM ownership WHERE id=1').get()?.document??'null');
  const reservation=await retryPublicationLock(database,read,signal);
  if(reservation?.effect?.kind!=='temporal-delivery'||
    (stateFile&&(!reservation.route?.state||!samePath(stateFile,reservation.route.state))))return;
  const goal=reservation.goal??publicationGoal(reservation);
  const status=await closedPublicationStatus(client,goal);
  if(!status)return;
  // The native Git writer takes this same lock. Wait for its effect and verify ownership again before release.
  await retryPublicationLock(database,()=>{
    database.exec('BEGIN IMMEDIATE');
    try{
      if(isDeepStrictEqual(read(),reservation))recordPublicationOutcome(database,goal,{status},reservation);
      database.exec('COMMIT');
    }finally{if(database.isTransaction)database.exec('ROLLBACK');}
  },signal);
}

export async function sweepWorkerPublications(store,client,signal){
  const git=new GitDelivery();
  for(const {repo} of store.projects()){
    if(signal.aborted)return;
    try{
      const common=realpathSync.native(await git.command(repo,'rev-parse','--path-format=absolute','--git-common-dir'));
      const path=join(common,'herdr-factory-owner.sqlite');
      if(!existsSync(path))continue;
      using database=new DatabaseSync(path,{timeout:1000});
      await sweepClosedPublication(database,client,store.filename,signal);
    }catch(error){
      if(signal.aborted)return;
      console.warn('Could not sweep Temporal publication reservations for '+repo,error);
    }
  }
}
