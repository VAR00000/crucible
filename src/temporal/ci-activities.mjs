import {Context} from '@temporalio/activity';
import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {hostedCi} from '../checks/hosted-ci.ts';
import {remoteCi} from '../checks/remote-ci.ts';
import {publishInvocationArtifact,readScopedInvocationArtifact} from '../contracts/invocation-input.ts';
import {FactoryStore} from '../store.ts';
import {recordTicketCi} from '../work/tickets.ts';

const ci=remoteCi(hostedCi());
export const recoverRemoteCiExports=ci.recoverExports;

async function observe(operation){
  const context=Context.current();
  const beat=()=>context.heartbeat();
  beat();
  const heartbeat=setInterval(beat,1000);
  try{return await operation(context.cancellationSignal);}
  finally{clearInterval(heartbeat);}
}

export const resolveRemoteCi=request=>observe(()=>ci.resolve(request));
export const pushRemoteCi=(request,destination)=>observe(signal=>ci.push(request,destination,signal));
function retainedProgress(path){
  try{return JSON.parse(readFileSync(path,'utf8'));}catch{return;}
}
function progressWriter(request){
  const {identity,candidate,base,check,directory}=request;
  const path=join(directory,'ci-progress.json');
  let published;
  return (run,ended,lockWait)=>{
    const key=JSON.stringify([run,ended,lockWait]);
    if(key===published)return;
    if(!run&&!lockWait){
      if(published)rmSync(path,{force:true});
      published=key;
      return;
    }
    const temporary=path+'.'+randomUUID()+'.tmp';
    try{
      mkdirSync(directory,{recursive:true});
      // A build that still waits keeps the time it began to wait, whatever else is learnt about it.
      const before=run?.github?.status==='queued'?retainedProgress(path):undefined;
      const since=before?.identity===identity&&before.url===run.url&&before.github?.status==='queued'?before.at:undefined;
      /** @type {import('../checks/ci-check.ts').CiRunProgress} */
      const progress={identity,candidate,base,name:check.name,url:run?.url,github:run?.github,...(ended?{ended:true}:{}),lockWait,at:since??new Date().toISOString()};
      writeFileSync(temporary,JSON.stringify(progress),{flag:'wx',flush:true});
      renameSync(temporary,path);
      published=key;
    }finally{rmSync(temporary,{force:true});}
  };
}
export const runRemoteCiExport=(request,deadline,ticket)=>observe(signal=>{
  let label;
  if(ticket){
    try{
      const store=new FactoryStore(ticket.state,{readOnly:true});
      try{
        const bound=store.tickets(ticket.intake).find(binding=>binding.outcome===ticket.key)?.ticket;
        if(bound)label=(bound.tracker==='github'?'#':'AB#')+bound.id;
      }finally{store.close();}
    }catch{/* The ticket label is presentation evidence. */}
  }
  const write=progressWriter(request);
  return ci.runExport({...request,ticket:label},deadline,signal,write,reason=>{
    try{write(undefined,false,reason);}catch{/* Presentation evidence cannot affect the check. */}
  });
});
export const inspectRemoteCi=(request,destination,run)=>observe(async signal=>{
  const observation=await ci.inspect(request,destination,run,signal);
  if(observation.run?.github&&!isDeepStrictEqual(observation.run,run)&&(observation.status!=='unavailable'||observation.completed)){
    try{progressWriter(request)(observation.run);}catch{/* Presentation evidence cannot affect the check. */}
  }
  return observation;
});
export const removeRemoteCi=(request,destination)=>observe(signal=>ci.cleanup(request,destination,signal));

function retain(directory,name,receipt){
  const file=join(directory,name);
  if(!publishInvocationArtifact(file,JSON.stringify(receipt,null,2))&&!matchesRemoteCiReceipt(directory,name,receipt))
    throw Error('Retained CI receipt changed');
}

export function matchesRemoteCiReceipt(directory,name,receipt){
  try{return isDeepStrictEqual(JSON.parse(readScopedInvocationArtifact(directory,join(directory,name),name,'CI receipt')),receipt);}
  catch{return false;}
}

async function postCiEvidence(receipt,ticket){
  const store=new FactoryStore(ticket.state);
  try{
    for(const wait of [0,1000,5000]){
      if(wait)await delay(wait,undefined,{ref:false});
      if(await recordTicketCi(store,ticket.intake,ticket.key,receipt))return;
    }
  }finally{store.close();}
}

export const recordRemoteCi=(receipt,verifierDirectory,ticket)=>observe(()=>{
  mkdirSync(receipt.directory,{recursive:true});
  retain(receipt.directory,'ci-evidence.json',receipt);
  mkdirSync(verifierDirectory,{recursive:true});
  retain(verifierDirectory,`ci-${receipt.identity}.json`,receipt);
  if(ticket)void postCiEvidence(receipt,ticket).catch(()=>{});
});
