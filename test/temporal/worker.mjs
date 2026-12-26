import '../require-harness.ts';
import {fileURLToPath} from 'node:url';
import {NativeConnection,Runtime,DefaultLogger} from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import * as activities from '../../src/temporal/activities.mjs';
import {GitDelivery} from '../../src/project/git.ts';
import {setTimeout} from 'node:timers/promises';
import {writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {Context} from '@temporalio/activity';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {checkEnvironment} from '../../src/checks/check-environment.ts';
import {executeFixtureCommand} from './service.mjs';
import {usesRemoteWriter} from '../../src/temporal/remote-writer-activity.ts';

Runtime.install({logger:new DefaultLogger('WARN')});
const [,,address,taskQueue,workflowsPath,mode,bundlePath,commandMode,namespace='default']=process.argv;
const connection=await NativeConnection.connect({address});
try{
  let delayed=false;
  const configured=mode==='slow-cleanup'?{...activities,stopPublication:async(...args)=>{
    const original=GitDelivery.prototype.command;
    GitDelivery.prototype.command=async function(...input){if(!delayed){delayed=true;await setTimeout(6500);}return original.call(this,...input);};
    try{return await activities.stopPublication(...args);}finally{GitDelivery.prototype.command=original;}
  }}:mode==='delay-publication-ack'?{...activities,deliverCandidate:async(...args)=>{
    const result=await activities.deliverCandidate(...args);
    if(!delayed&&result.status==='delivered'){
      delayed=true;writeFileSync(join(args[0].directory,'publication-returned'),'effect reconciled');
      const context=Context.current();
      for(;;){context.heartbeat({delayedPublication:args[0].id});await setTimeout(100,undefined,{signal:context.cancellationSignal});}
    }
    return result;
  }}:mode==='retry-amend-reconciliation'?{...activities,deliverCandidate:async(...args)=>{
    try{return await activities.deliverCandidate(...args);}
    catch(error){
      if(Context.current().cancellationSignal.aborted)await setTimeout(10_000);
      throw error;
    }
  },reconcileAmendedPublication:async(...args)=>{
    const result=await activities.reconcileAmendedPublication(...args);
    if(!result.finding&&Context.current().info.attempt===1)throw Error('Simulated lost reconciliation acknowledgment');
    return result;
  }}:mode==='pause-after-reconciliation'?{...activities,prepareResume:async(...args)=>{
    const invocation=args[0];
    if(!delayed&&existsSync(join(invocation.directory,'publication-amendment-reconciliation.json'))){
      delayed=true;writeFileSync(join(invocation.directory,'resume-blocked'),'reconciliation has returned');
      const context=Context.current();
      for(;;){context.heartbeat({delayedResume:invocation.id});await setTimeout(100,undefined,{signal:context.cancellationSignal});}
    }
    return activities.prepareResume(...args);
  }}:activities;
  // Publication recovery needs the real native Git writer. Its short Node
  // inputs can run locally and retain the same command and input evidence.
  const localCommands=commandMode==='fixture-commands';
  if(localCommands)HerdrAdapter.prototype.checkEnvironment=async()=>checkEnvironment();
  const executeRemoteFixture=async(spec,cost)=>{
    if(!await usesRemoteWriter(spec,process.env.HERDR_TEMPORAL_FACTORY_STATE,Context.current().info.workflowExecution.workflowId))
      throw Error('Expected a hosted Developer in the restart fixture');
    return configured.executeInvocation(spec,cost);
  };
  const worker=await createFactoryWorker({connection,namespace,taskQueue,maxHeartbeatThrottleInterval:'1 second',
    ...(bundlePath?{workflowBundle:{codePath:bundlePath}}:{workflowsPath:workflowsPath??fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url))}),
    ...(mode==='workflow-only'?{}:{activities:localCommands?{...configured,executeInvocation:executeFixtureCommand}:
      commandMode==='remote-writer-fixture'?{...configured,executeInvocation:executeRemoteFixture}:configured})});
  process.on('message',message=>{if(message==='shutdown')worker.shutdown();});
  await worker.run();
}finally{await connection.close();if(process.connected)process.disconnect();}
