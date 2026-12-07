import {Context} from '@temporalio/activity';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {githubActionsCi} from '../github-actions-ci.ts';
import {remoteCi} from '../remote-ci.ts';
import {publishInvocationArtifact,readScopedInvocationArtifact} from '../invocation-input.ts';
import {FactoryStore} from '../store.ts';
import {recordTicketCi} from '../tickets.ts';

const ci=remoteCi(githubActionsCi());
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
export const runRemoteCiExport=(request,deadline)=>observe(signal=>ci.runExport(request,deadline,signal));
export const inspectRemoteCi=(request,destination,run)=>observe(signal=>ci.inspect(request,destination,run,signal));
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
  retain(verifierDirectory,`ci-${receipt.identity}.json`,receipt);
  if(ticket)void postCiEvidence(receipt,ticket).catch(()=>{});
});
