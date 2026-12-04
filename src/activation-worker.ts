import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {nativeChildEnvironment, nativeLaunchEnvironment} from './native-launch-environment.ts';
import type {InstallationProcess} from './installation-processes.ts';
import {FactoryStore, type TemporalWorkerBinding} from './store.ts';
import {activationInProgress,assertWorkerState,ownsWorker,workerInstallation} from './worker-ownership.ts';
import {assertIntakeTarget} from './temporal-delegation.ts';

export function captureWorkerRuntime(processRecord: InstallationProcess): InstallationProcess {
  if (processRecord.kind !== 'worker') return processRecord;
  const {state, pid, identity, workerArgs} = processRecord;
  const [, intake, address, namespace, ...flags] = workerArgs ?? [];
  if (intake === undefined) throw Error(`Worker in ${state} has no verified launch record. Close it before activating.`);
  if (address && namespace) return processRecord;
  const store = new FactoryStore(join(state, 'factory.sqlite'), {readOnly: true});
  try {
    const owner = store.runnerOwner();
    if (owner?.pid !== pid || owner.identity !== identity || !owner.temporal)
      throw Error(`Worker in ${state} has no verified runtime binding. Close it before activating.`);
    return {...processRecord, workerArgs: [state, intake, address || owner.temporal.address, namespace || owner.temporal.namespace, ...flags]};
  } finally { store.close(); }
}

type RuntimeBinding = Pick<TemporalWorkerBinding,'address'|'namespace'>;
interface WorkerRestart {
  root?:string;
  binding?:RuntimeBinding;
  environment?:Record<string,string|null>;
  intake?:string;
  legacyIntake?:string;
  startupLocked?:boolean;
  diagnose?:boolean;
}

export function installationWorkerEntry(root:string,entry:'run-worker.mjs'|'worker-startup.mjs'):string{
  const current=join(root,'src','temporal',entry);
  return existsSync(current)?current:join(root,'experiments','temporal',entry);
}

/** Reuse the state queue while keeping the observed runtime and any retained run's admission checks. */
export async function restartStateWorker(store:FactoryStore,state:string,{
  root=workerInstallation,binding,environment:capture,intake,legacyIntake,startupLocked,diagnose,
}:WorkerRestart={}):Promise<void>{
  assertWorkerState(store,state);
  if(activationInProgress(root))throw Error('Factory activation is in progress');
  if(intake){
    const current=store.intake(intake);
    const turn=current.temporalTurn;
    if((!current.temporalAdmission&&!(current.pending&&(turn?.runId||turn?.startIssued)))||!store.temporalRouteForIntake(intake))
      throw Error('The retained intake no longer has a recovery route');
    assertIntakeTarget(store,intake);
  }
  const environment=nativeChildEnvironment(process.env,capture);
  if(binding){
    environment.HERDR_TEMPORAL_ADDRESS=binding.address;
    environment.HERDR_TEMPORAL_NAMESPACE=binding.namespace;
  }
  // Rollback runs this activator against the restored release's file layout.
  const runtime=await import(pathToFileURL(installationWorkerEntry(root,'worker-startup.mjs')).href);
  if(runtime.ensureStateWorker){
    await runtime.ensureStateWorker(store,state,{intake,binding,environment,startupLocked,diagnose});
    return;
  }
  if(store.runnerIsAlive()){
    const owner=store.runnerOwner();
    if(!ownsWorker(state,owner,root)||binding&&(owner.temporal.address!==binding.address||owner.temporal.namespace!==binding.namespace))
      throw Error('The state is owned by a different worker runtime');
    return;
  }
  // Release B starts a state worker. Older restored runtimes require their original intake and process environment.
  if(existsSync(join(root,'src','worker-ownership.ts'))){
    await runtime.ensureTemporalWorker(store,state,'',{environment,startOnly:true,startupLocked,diagnose});
    return;
  }
  const selected=intake??legacyIntake;
  if(!selected)throw Error('The restored release needs a retained intake to start its worker');
  assertIntakeTarget(store,selected);
  const keys=new Set([...Object.keys(nativeLaunchEnvironment()),...Object.keys(nativeLaunchEnvironment(environment)),
    'HERDR_TEMPORAL_ADDRESS','HERDR_TEMPORAL_NAMESPACE']);
  const apply=(values:NodeJS.ProcessEnv)=>{
    for(const key of keys){
      if(values[key]===undefined)delete process.env[key];
      else process.env[key]=values[key];
    }
  };
  const previous=Object.fromEntries([...keys].map(key=>[key,process.env[key]]));
  try{
    apply(environment);
    await runtime.ensureTemporalWorker(store,state,selected,{startOnly:true,diagnose});
  }finally{apply(previous);}
}

export async function restartInstallationWorker(root:string,processRecord:InstallationProcess):Promise<void>{
  const {state,workerArgs,environment}=captureWorkerRuntime(processRecord);
  const [,legacyIntake,address,namespace,mode]=workerArgs??[];
  if(!address||!namespace)throw Error('The previous worker launch binding is incomplete');
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try{
    await restartStateWorker(store,state,{root,binding:{address,namespace},environment,legacyIntake,
      diagnose:mode==='--diagnostic-start'});
  }finally{store.close();}
}
