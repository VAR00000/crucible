// The findings ledger store: one JSON file per ticket under the Factory state, updated under an exclusive lock file.
import {createHash} from 'node:crypto';
import {closeSync,mkdirSync,openSync,readFileSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {stateLocation} from '../platform/path-identity.ts';
import {FactoryStore} from '../store.ts';
import {isRuling,ledgerForRun,rulingsView} from '../checks/findings-ledger.ts';

/** Where a ticket's findings ledger lives: keyed by its tracker URL, so reruns of the same ticket share it. */
export function findingsLedgerPath({state,intake,key}){
  let identity=`${intake}/${key}`;
  let store;
  try{store=new FactoryStore(state,{readOnly:true});
    const url=store.tickets(intake).find(item=>item.outcome===key)?.ticket?.url;
    if(url)identity=url;
  }catch{/* A ledger without a tracker binding stays with its outcome. */}
  finally{store?.close();}
  return join(stateLocation(state),'ledgers',createHash('sha256').update(identity).digest('hex').slice(0,32)+'.json');
}

/** One ledger transaction: an exclusive lock file, then read, update and atomically replace. */
export async function updateFindingsLedger(location,update){
  const path=findingsLedgerPath(location),lock=path+'.lock';
  mkdirSync(dirname(path),{recursive:true});
  const deadline=Date.now()+60_000;
  let handle;
  for(;;){
    try{handle=openSync(lock,'wx');break;}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      // A holder that died leaves its lock; an update takes milliseconds.
      try{if(Date.now()-statSync(lock).mtimeMs>30_000)unlinkSync(lock);}catch{/* Released meanwhile. */}
      if(Date.now()>deadline)throw Error('Findings ledger lock is busy');
      await setTimeout(50);
    }
  }
  try{
    let ledger={version:1,entries:[]};
    try{const retained=JSON.parse(readFileSync(path,'utf8'));if(retained?.version===1&&Array.isArray(retained.entries))ledger=retained;}catch{/* First entry. */}
    const {ledger:next,view}=await update(ledger);
    // An update that only reads leaves the file as it is.
    if(next!==ledger||!statExists(path))writeFileSync(path+'.tmp',JSON.stringify({...next,...(next.decisions??ledger.decisions?{decisions:next.decisions??ledger.decisions}:{})},null,2),{flush:true});
    else return view;
    renameSync(path+'.tmp',path);
    return view;
  }finally{closeSync(handle);try{unlinkSync(lock);}catch{/* Already gone. */}}
}


const statExists=path=>{try{statSync(path);return true;}catch{return false;}};

/** The ledger as stored, without taking the lock: for reads only. */
export function readFindingsLedger(location){
  try{const retained=JSON.parse(readFileSync(findingsLedgerPath(location),'utf8'));if(retained?.version===1&&Array.isArray(retained.entries))return retained;}catch{/* None yet. */}
  return {version:1,entries:[]};
}

/** Capture the prompt view for a new ticket run, before it has a workflow ID. */
export function readInitialFindingsRulings(location){
  const ledger=ledgerForRun(readFindingsLedger(location),null);
  return ledger.entries.some(isRuling)?rulingsView(ledger):undefined;
}
