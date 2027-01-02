import {realpathSync,watch,type FSWatcher} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';

/** While the worker records something, and where its folder cannot be watched, each look follows the last by this much. */
const busyMs=100;
/** The longest time between two looks at a worker that records nothing: one that was killed writes no record. */
const quietMs=1000;

/**
 * Tells when to look at a running invocation again. A look starts several programs, and a role runs for minutes to hours.
 * What a look can find is written as a .json record in the invocation's folder first, so a new record brings the next look.
 */
export class InvocationChanges implements Disposable {
  private readonly watcher?:FSWatcher;
  private changedAt=performance.now();
  private wake=()=>{};
  private watching=false;

  constructor(directory:string){
    try{
      // Windows can end the process when a watched folder is named in its short form, as in RUNNER~1, and a file in it in the long one.
      this.watcher=watch(realpathSync.native(directory),{persistent:false},(_event,file)=>{
        // Logs grow all the time and say nothing about the state.
        if(file!==null&&!file.endsWith('.json'))return;
        this.changedAt=performance.now();
        this.wake();
      });
      this.watching=true;
      this.watcher.on('error',()=>{this.watching=false;this.wake();});
    }catch{/* The looks keep their short interval. */}
  }

  /** Waits for the next look. `soon` keeps the short interval while the caller follows something with its own clock. */
  async next(signal:AbortSignal,soon=false):Promise<void>{
    if(!soon&&this.watching&&performance.now()-this.changedAt>=quietMs){
      const changed=new AbortController();
      this.wake=()=>changed.abort();
      try{await delay(quietMs,undefined,{signal:AbortSignal.any([signal,changed.signal])});}
      catch{signal.throwIfAborted();}
      finally{this.wake=()=>{};}
      return;
    }
    await delay(busyMs,undefined,{signal});
  }

  [Symbol.dispose]():void{this.watcher?.close();}
}
