import {appendFileSync,mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {defaultStateDirectory} from './state-home.ts';

export type SmokeDelivery = {
  commit:string; at:string; agents:Record<string,string>; durationMs:number;
  status:'delivered'|'failed'; failure?:string; crucibleFaults:number;
};

const ledger = (state:string) => join(state,'release-smoke.jsonl');

export function recordReleaseSmoke(state:string, entry:SmokeDelivery|{commit:string;at:string;override:string;channel:string}):void {
  mkdirSync(state,{recursive:true});
  appendFileSync(ledger(state),JSON.stringify(entry)+'\n',{mode:0o600});
}

export function releaseSmoke(state:string, commit:string):SmokeDelivery[] {
  let contents:string;
  try { contents=readFileSync(ledger(state),'utf8'); }
  catch(error) {
    if((error as NodeJS.ErrnoException).code==='ENOENT') return [];
    throw error;
  }
  return contents.split('\n').flatMap(line=>{
    try {
      const entry=JSON.parse(line) as SmokeDelivery;
      return entry.commit===commit && ['delivered','failed'].includes(entry.status) &&
        Number.isFinite(Date.parse(entry.at)) && Number.isFinite(entry.durationMs) && entry.durationMs>=0 &&
        Number.isSafeInteger(entry.crucibleFaults) && entry.crucibleFaults>=0 &&
        entry.agents && (entry.status==='failed'||Object.values(entry.agents).some(agent=>typeof agent==='string' && agent)) ? [entry] : [];
    } catch { return []; }
  });
}

export function hasSmokeDelivery(commit:string, state=defaultStateDirectory()):boolean {
  return releaseSmoke(state,commit).some(entry=>entry.status==='delivered'&&entry.crucibleFaults===0);
}
