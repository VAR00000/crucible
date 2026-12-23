import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {coreJobDirectory,herdrCoreSkip} from './fixture-prerequisites.ts';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join,} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

test('foreground startup failure stops its real owned process without waiting for an unstarted Runner',{skip: herdrCoreSkip},async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-front-no-runner-')),state=join(root,'state'),home=join(root,'home');
 mkdirSync(state);mkdirSync(home);writeFileSync(join(home,'settings.json'),'{}');
 const store=new FactoryStore(join(state,'factory.sqlite')),project={id:'p',repo:root,target:'main',checks:[]};store.registerProject(project);
 const binding={cli:'copilot' as const,model:testModel.modelId,reasoning:'low'};
 const backend={configuration:{version:1 as const,roles:{orchestrator:binding,developer:binding,verifier:binding}},
  commands:{copilot:{executable:process.execPath,args:['--no-auto-update','--plugin-dir',join(root,'test-model-policy')]}}};
 store.requestSelection(project,backend);store.completeSelection(store.selection().revision,project.id);
 const intake=store.createIntake(project.id,'Model-free startup cleanup check');
 const policy={executable:process.execPath,sha256:createHash('sha256').update(readFileSync(process.execPath)).digest('hex'),home,app:root,
  policyRoot:root,files:[],userSettings:{files:[]}};
 const execute=promisify(execFile),core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
 let owner:{pid:number;identity:string;job:string}|undefined,waits=0;
 const hc=async(...args:string[])=>{
  if(args[0]==='run'){
   // Execute a contained deterministic stand-in, never the generated model entry.
   const source=readFileSync(join(root,'initial-entry.mjs'),'utf8'),job=JSON.parse(/attachWorkerJob\(("[^"]+")/.exec(source)![1]!);
   const stub=join(root,'stand-in.mjs');writeFileSync(stub,`${coreJobDirectory()}import {attachWorkerJob} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
    import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};import {writeFileSync} from 'node:fs';
    const identity=processIdentity(process.pid);attachWorkerJob(${JSON.stringify(job)},process.pid,identity);
    writeFileSync(${JSON.stringify(join(root,'initial-owner.json'))},JSON.stringify({pid:process.pid,identity,job:${JSON.stringify(job)}}));setInterval(()=>{},1000);`);
   args[args.length-1]=stub;
  }
  return JSON.parse((await execute(core,args,{windowsHide:true,timeout:15000})).stdout);
 };
 const modulePath='./live/copilot-live-frontend.mjs', {copilotLiveFrontend}=await import(modulePath);
 const frontend=copilotLiveFrontend({store,control:{root,state,repo:root,project:project.id,intake:intake.id,copilotPolicy:policy},directory:root,hc,
  until:async()=>{waits++;throw Error(waits===1?'Simulated startup failure':'Cleanup must not wait for an unstarted Runner');}});
 try{
  await assert.rejects(frontend.launch('initial'),/Simulated startup failure/);
  store.requestSelection(project,backend,true);const pending=store.selection();
  await frontend.stop({waitForSelection:false});
  owner=JSON.parse(readFileSync(join(root,'initial-owner.json'),'utf8'));
  assert.notEqual(processIdentity(owner!.pid),owner!.identity);assert.equal(inspectWorkerJob(owner!.job),-1);
  assert.equal(waits,1);assert.deepEqual(store.selection(),pending);assert.equal(store.runnerOwner(),undefined);
 }finally{
  try{await frontend.stop({waitForSelection:false});}finally{store.close();}
 }
});
