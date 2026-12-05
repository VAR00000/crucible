import {setTimeout as delay} from 'node:timers/promises';

export const workflowTimeoutMs=120_000;
// Allow extra time for fixture startup, shutdown and history replay.
export const finalReviewTestOptions={timeout:workflowTimeoutMs+60_000};

export async function withWorkflowProgress(connection,run){
  const controller=new AbortController();
  const {signal}=controller;
  let lastStage='no workflow progress observed',timer;
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>{
      reject(new Error(`Workflow timed out after ${workflowTimeoutMs/1_000} s. Last observed stage: ${lastStage}`));
      controller.abort();
    },workflowTimeoutMs);
  });
  const observe=stage=>{lastStage=stage;};
  const until=async read=>{
    for(;;){
      signal.throwIfAborted();
      const observed=await read();
      if(observed)return observed;
      await delay(50,undefined,{signal});
    }
  };
  try{
    return await Promise.race([timeout,connection.withAbortSignal(signal,()=>run({observe,until,signal}))]);
  }finally{
    clearTimeout(timer);
  }
}
