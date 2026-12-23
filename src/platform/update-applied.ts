import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

/** One update that `crucible update` finished: what the superagent resume digest reports as "update applied" (public #55 item D). */
export interface AppliedUpdate {from:string;to:string;channel?:string;at:string}

const file=(state:string)=>join(state,'update-applied.json');
const keep=20;

export function readAppliedUpdates(state:string):AppliedUpdate[] {
  try{
    const value=JSON.parse(readFileSync(file(state),'utf8')) as unknown;
    return Array.isArray(value)?value.filter((item):item is AppliedUpdate=>typeof item?.from==='string'&&typeof item.to==='string'&&
      typeof item.at==='string'&&Number.isFinite(Date.parse(item.at))):[];
  }catch{return [];}
}

/** Written where `crucible update` finishes. A failed write never fails the update. */
export function recordAppliedUpdate(state:string,update:AppliedUpdate):void {
  try{
    mkdirSync(state,{recursive:true});
    const staging=file(state)+'.'+randomUUID()+'.tmp';
    writeFileSync(staging,JSON.stringify([...readAppliedUpdates(state),update].slice(-keep),null,2)+'\n',{flag:'wx'});
    renameSync(staging,file(state));
  }catch{/* The update already finished. */}
}

/** Updates applied at or after `since` (epoch ms), oldest first. */
export const appliedSince=(state:string,since:number)=>readAppliedUpdates(state).filter(item=>Date.parse(item.at)>=since);
