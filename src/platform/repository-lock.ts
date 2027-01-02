import {setTimeout as delay} from 'node:timers/promises';

/** SQLite's busy and locked errors: another holder has the lock. */
export const isLocked=(error:unknown)=>[5,6].includes(((error as {errcode?:number}|undefined)?.errcode??0)&255);

/**
 * Retry an operation that found a SQLite lock taken, letting the event loop run between attempts. A delivery holds the
 * repository lock across awaits in the worker process, so a synchronous wait there blocks its holder and always fails
 * (#1010, #1013). The operation itself must not wait for the lock. Not in src/temporal: the update package leaves that out.
 */
export async function retryLocked<T>(operation:()=>T,signal?:AbortSignal,waitMs=5000):Promise<T>{
  const deadline=Date.now()+waitMs;
  for(let backoff=25;;backoff=Math.min(backoff*2,500)){
    signal?.throwIfAborted();
    try{return operation();}
    catch(error){
      const remaining=deadline-Date.now();
      if(!isLocked(error)||remaining<=0)throw error;
      await delay(Math.min(backoff,remaining),undefined,{signal});
    }
  }
}
