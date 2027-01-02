import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {boundTicketIdentity} from '../contracts/ticket-binding.ts';
import {factoryWorkspaceBranch,type GitDelivery} from '../project/git.ts';
import type {FactoryStore} from '../store.ts';

/** The branches on which an ended request worked on one of its outcomes. */
function outcomeBranches(state:string,intake:string,outcome:string):string[]{
  const artifacts=join(state,'native',intake,'artifacts');
  const folders=(path:string)=>existsSync(path)?readdirSync(path,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>entry.name):[];
  return folders(artifacts).flatMap(run=>folders(join(artifacts,run)).filter(identity=>{
    const key=join(artifacts,run,identity,'outcome-key.txt');
    return existsSync(key)&&readFileSync(key,'utf8')===outcome;
  })).map(factoryWorkspaceBranch);
}

/**
 * The undelivered commits that earlier requests made for the same ticket, or for the ticket that this one runs again (#1465).
 * A later request often says "continue from that commit", so its worker may read and merge them. They come from Crucible's own
 * records and never from the words of a request.
 */
export async function earlierWork(store:Pick<FactoryStore,'intake'|'intakes'|'tickets'>,state:string,git:Pick<GitDelivery,'featureHead'>,repo:string,
  id:string,outcome:string):Promise<string[]>{
  const intake=store.intake(id);
  const tracked=store.tickets(id).find(item=>item.outcome===outcome)?.ticket,identity=tracked&&boundTicketIdentity(tracked);
  const commits=new Set<string>();
  for(const other of store.intakes(intake.project)){
    if(other.id===id)continue;
    for(const binding of store.tickets(other.id)){
      const again=intake.retryFrom?.intake===other.id&&intake.retryFrom.outcome===binding.outcome;
      if(binding.settlement?.outcome==='Delivered'||!again&&(!identity||!binding.ticket||boundTicketIdentity(binding.ticket)!==identity))continue;
      for(const branch of outcomeBranches(state,other.id,binding.outcome)){
        // A branch that was deleted since, or that somebody turned into an alias, has nothing to continue from.
        const commit=await git.featureHead(repo,branch).catch(()=>undefined);
        if(commit)commits.add(commit);
      }
    }
  }
  return [...commits];
}
