import {Worker} from 'node:worker_threads';

/** "1m 05s" for a count of seconds, "42s" under a minute. */
export function elapsedText(seconds:number):string {
  return seconds<60?`${seconds}s`:`${Math.floor(seconds/60)}m ${String(seconds%60).padStart(2,'0')}s`;
}

/**
 * Prints "Still <label> (<elapsed> elapsed)." every `intervalMs` until the returned function is called (public #51).
 * Update's long steps (npm ci, history replay, activation) run synchronous child processes that block this thread's
 * timers, so a worker thread writes the lines straight to the file descriptor (1 for stdout, 2 for stderr).
 */
export function startHeartbeat(label:string,fd:1|2,intervalMs=15_000):()=>void {
  let worker:Worker|undefined;
  try {
    worker=new Worker(`
      const {workerData:{label,fd,intervalMs}}=require('node:worker_threads');
      const {writeSync}=require('node:fs');
      const start=Date.now();
      const text=seconds=>seconds<60?seconds+'s':Math.floor(seconds/60)+'m '+String(seconds%60).padStart(2,'0')+'s';
      setInterval(()=>{try{writeSync(fd,'Still '+label+' ('+text(Math.round((Date.now()-start)/1000))+' elapsed).\\n');}catch{}},intervalMs);
    `,{eval:true,workerData:{label,fd,intervalMs}});
    worker.on('error',()=>{});
    worker.unref();
  } catch { /* Progress is a courtesy: the step runs without it. */ }
  return ()=>{void worker?.terminate();worker=undefined;};
}
