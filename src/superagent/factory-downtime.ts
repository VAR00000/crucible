import {readFileSync} from 'node:fs';
import {join} from 'node:path';

/** Deadlines stay paused this long after the Factory boots, because no listener could be connected yet (public #55). */
export const resumeGraceMs=15*60_000;
/** A detector that has not reported for this long means the dashboard, and so the Factory, was not running. */
export const factoryDownAfterMs=3*60_000;
/** A superagent silent for this long has been away: its next contact starts a new catch-up (public #55). */
export const listenerAwayMs=15*60_000;

export interface FactoryPause {since:string;by?:string;reason?:string}

export const factoryPauseFile=(state:string)=>join(state,'factory-pause.json');

/**
 * The installation-wide pause the owner started with `crucible pause` (public #60), or undefined while the Factory runs.
 * The file holds {"since": ISO time, "by": actor, "phase"}. Only phase "paused" counts: a "pausing" record (a pause that failed or is
 * still running while the worker and dashboard keep going) must not freeze deadlines, and stays so `crucible resume` can finish.
 * A missing, unreadable or malformed file means no pause.
 */
export function factoryPaused(state:string):FactoryPause|undefined {
  let text:string;
  try{text=readFileSync(factoryPauseFile(state),'utf8');}catch{return;}
  try{
    const value=JSON.parse(text) as (Partial<FactoryPause>&{phase?:unknown})|null;
    if(!value||typeof value!=='object'||value.phase!=='paused')return;
    return {since:typeof value.since==='string'&&Number.isFinite(Date.parse(value.since))?value.since:new Date().toISOString(),
      ...(typeof value.by==='string'?{by:value.by}:{}),...(typeof value.reason==='string'?{reason:value.reason}:{})};
  }catch{return;}
}

export type Downtime={from:number;to:number;reason:string};
