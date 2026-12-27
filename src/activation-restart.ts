import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hasCompleteNativeLaunchEnvironment, nativeChildEnvironment} from './platform/native-launch-environment.ts';
import type {InstallationProcess} from './install/installation-processes.ts';
import {FactoryStore} from './store.ts';
import {activationInProgress,assertWorkerState,ownsWorker} from './worker-ownership.ts';

async function restartInstallationWorker(root:string,{state,workerArgs,environment:capture}:InstallationProcess):Promise<void>{
  if(!hasCompleteNativeLaunchEnvironment(capture))throw Error('The previous worker has an incomplete launch environment record');
  const [,,address,namespace,mode]=workerArgs??[];
  if(!address||!namespace)throw Error('The previous worker launch binding is incomplete');
  if(activationInProgress(root))throw Error('Crucible activation is in progress');
  const environment=nativeChildEnvironment(process.env,capture);
  environment.HERDR_TEMPORAL_ADDRESS=address;
  environment.HERDR_TEMPORAL_NAMESPACE=namespace;
  const options={environment,diagnose:mode==='--diagnostic-start',skipDashboardStart:true};
  // Rollback uses the restored release's file layout.
  const current=join(root,'src','temporal','worker-startup.mjs');
  const entry=existsSync(current)?current:join(root,'experiments','temporal','worker-startup.mjs');
  const runtime=await import(pathToFileURL(entry).href);
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try{
    assertWorkerState(store,state);
    if(runtime.ensureStateWorker){
      await runtime.ensureStateWorker(store,state,{...options,binding:{address,namespace}});
    }else if(store.runnerIsAlive()){
      const owner=store.runnerOwner();
      if(!ownsWorker(state,owner,root)||owner.temporal.address!==address||owner.temporal.namespace!==namespace)
        throw Error('The state is owned by a different worker runtime');
    }else if(existsSync(join(root,'src','worker-ownership.ts'))){
      await runtime.ensureTemporalWorker(store,state,'',{...options,startOnly:true});
    }else{
      throw Error('The restored release does not support state worker startup');
    }
  }catch(error){
    // A pause began while this worker ran: it stays off until crucible resume.
    if((error as Error).name!=='FactoryPausedError')throw error;
    console.log((error as Error).message);
  }finally{store.close();}
}

if (process.argv[2] === '--restart-worker') {
  try {
    const {root, worker}: {root: string; worker: InstallationProcess} = JSON.parse(readFileSync(0, 'utf8'));
    await restartInstallationWorker(root, worker);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
