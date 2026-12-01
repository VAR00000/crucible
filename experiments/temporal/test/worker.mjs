import {fileURLToPath} from 'node:url';
import {NativeConnection,Runtime,DefaultLogger} from '@temporalio/worker';
import {createFactoryWorker} from '../create-worker.mjs';
import * as activities from '../activities.mjs';
import {GitDelivery} from '../../../src/git.ts';
import {setTimeout} from 'node:timers/promises';
import {writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {Context} from '@temporalio/activity';

Runtime.install({logger:new DefaultLogger('WARN')});
const connection=await NativeConnection.connect({address:process.argv[2]});
try{
  let delayed=false;
  const configured=process.argv[5]==='slow-cleanup'?{...activities,stopPublication:async(...args)=>{
    const original=GitDelivery.prototype.command;
    GitDelivery.prototype.command=async function(...input){if(!delayed){delayed=true;await setTimeout(6500);}return original.call(this,...input);};
    try{return await activities.stopPublication(...args);}finally{GitDelivery.prototype.command=original;}
  }}:process.argv[5]==='delay-publication-ack'?{...activities,deliverCandidate:async(...args)=>{
    const result=await activities.deliverCandidate(...args);
    if(!delayed&&result.status==='delivered'){
      delayed=true;writeFileSync(join(args[0].directory,'publication-returned'),'effect reconciled');
      const context=Context.current();
      for(;;){context.heartbeat({delayedPublication:args[0].id});await setTimeout(100,undefined,{signal:context.cancellationSignal});}
    }
    return result;
  }}:process.argv[5]==='retry-amend-reconciliation'?{...activities,reconcileAmendedPublication:async(...args)=>{
    const result=await activities.reconcileAmendedPublication(...args);
    if(!result.finding&&Context.current().info.attempt===1)throw Error('Simulated lost reconciliation acknowledgment');
    return result;
  }}:process.argv[5]==='pause-after-reconciliation'?{...activities,prepareResume:async(...args)=>{
    const invocation=args[0];
    if(!delayed&&existsSync(join(invocation.directory,'publication-amendment-reconciliation.json'))){
      delayed=true;writeFileSync(join(invocation.directory,'resume-blocked'),'reconciliation has returned');
      const context=Context.current();
      for(;;){context.heartbeat({delayedResume:invocation.id});await setTimeout(100,undefined,{signal:context.cancellationSignal});}
    }
    return activities.prepareResume(...args);
  }}:activities;
  const worker=await createFactoryWorker({connection,taskQueue:process.argv[3],
    workflowsPath:process.argv[4]??fileURLToPath(new URL('../workflows.ts',import.meta.url)),
    ...(process.argv[5]==='workflow-only'?{}:{activities:configured})});
  process.on('message',message=>{if(message==='shutdown')worker.shutdown();});
  await worker.run();
}finally{await connection.close();if(process.connected)process.disconnect();}
