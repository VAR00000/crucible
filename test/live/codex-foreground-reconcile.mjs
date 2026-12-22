import {testModel} from '../../src/install/test-model.ts';
// Reconcile retained native observations after a fixture observation window.
// Never starts a model turn; it resumes only an already-completed captured turn.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {FactoryStore} from '../../src/store.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {nativeDiscussionEvidence} from './codex-foreground-evidence.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const root=resolve(process.argv[2]),json=file=>JSON.parse(readFileSync(file,'utf8')),state=join(root,'state');
const store=new FactoryStore(join(state,'factory.sqlite')),run=promisify(execFile),core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
const hc=async(...args)=>JSON.parse((await run(core,args,{windowsHide:true,timeout:15000,maxBuffer:3*1024*1024})).stdout);
const initial=store.intakes().at(-1),thread=initial.native?.session,directory=join(state,'native',initial.id),eventsFile=join(directory,'codex-events.jsonl');
const events=()=>readFileSync(eventsFile,'utf8').trim().split('\n').map(JSON.parse);
let terminal;
try{
 assert.equal(initial.native.input.completed,true);assert.equal(initial.native.receipt.input,initial.native.input.id);
 assert.equal(initial.native.discussionOnly,true);assert.equal(initial.native.input.human,true);assert.equal(store.list().length,0);
 const observed=events();nativeDiscussionEvidence(observed,thread,initial.native.input.event);
 const contexts=readFileSync(initial.native.codexSession.path,'utf8').trim().split('\n').map(JSON.parse).filter(item=>item.type==='turn_context');
 for(const context of contexts){assert.equal(context.payload.model,testModel.modelId);assert.equal(context.payload.effort,'low');}
 for(const name of ['failed-start','first-session']){
  const owner=json(join(root,name,'frontend-owner.json'));assert.notEqual(processIdentity(owner.pid),owner.identity);assert.equal(inspectWorkerJob(owner.job),-1);
 }
 const launch={...json(join(root,'first-session.json')),intake:initial.id},request=join(root,'reconciled-resume.json');writeFileSync(request,JSON.stringify(launch));
 const retained=(await hc('ls','--all','--json','--label','factory-codex-reconcile='+initial.id)).terminals;
 assert.ok(retained.length<=1,'Reconciliation must not create duplicate foregrounds');
 if(retained[0])terminal=retained[0].address;
 else{
  assert.deepEqual(store.nativeFrontends(initial.project),[]);
  const selected=store.requestSelection(store.project(initial.project),{configuration:launch.configuration,commands:{codex:launch.command}});
  if(selected.requested)store.completeSelection(selected.revision,initial.project);
  terminal=(await hc('run','--json','--bg','--no-parent','--cwd',store.project(initial.project).repo,'--label','factory-codex-reconcile='+initial.id,
   process.execPath,resolve('src/native-frontend-worker.ts'),request)).address;
 }
 const until=Date.now()+30000;
 let ready=false;
 while(Date.now()<until){
  const file=join(directory,'foreground-ready.json');if(existsSync(file)&&json(file).terminal===terminal){ready=true;break;}
  const detail=await hc('get','--json',terminal);
  if(detail.state!=='live')throw Error(existsSync(request+'.error.json')?json(request+'.error.json').error:'Native resume ended before readiness');
  await delay(100);
 }
 assert.ok(ready,'Native resume readiness was not observed');assert.equal(store.intake(initial.id).native.session,thread);
 assert.deepEqual(store.intake(initial.id).messages,initial.messages);
 const readyTerminal=await hc('get','--json',terminal),readyOwner=json(join(directory,'frontend-owner.json'));
 assert.equal(readyTerminal.labels?.['factory-codex-reconcile'],initial.id);
 assert.equal(readyOwner.pid,readyTerminal.pid);assert.equal(processIdentity(readyOwner.pid),readyOwner.identity);
 try{await hc('send','--json','--force',terminal,'/quit');}catch(error){writeFileSync(join(root,'reconciled-quit-ack-error.json'),JSON.stringify({error:String(error)}));}
 let detail;const closeDeadline=Date.now()+15000;
 do{detail=await hc('get','--json',terminal);if(detail.state!=='live')break;await delay(100);}while(Date.now()<closeDeadline);
 assert.equal(detail.state,'finished');assert.equal(detail.exit_code,0);
 const owner=json(join(directory,'frontend-owner.json'));assert.notEqual(processIdentity(owner.pid),owner.identity);assert.equal(inspectWorkerJob(owner.job),-1);
 assert.deepEqual(store.nativeFrontends(initial.project),[]);
 const after=events();assert.equal(after.filter(event=>event.method==='turn/started'&&event.params.threadId===thread).length,1,'Resume must not start new inference');
 const repo=store.project(initial.project).repo;
 const git=async(...args)=>(await run('git',args,{cwd:repo,windowsHide:true,timeout:5000})).stdout.trim();
 assert.equal(await git('status','--porcelain'),'');
 const baseline=existsSync(join(root,'baseline.json'))?json(join(root,'baseline.json')):undefined;
 if(baseline)assert.equal(await git('rev-parse','HEAD'),baseline.base);
 const usage=observed.filter(event=>event.method==='thread/tokenUsage/updated').at(-1)?.params.tokenUsage;
 const proof={root,session:thread,model:testModel.modelId,reasoning:'low',nativeHumanReply:true,processedReceipt:true,nativeTurnCompleted:true,
  modelTurnsStarted:1,usage,sameProviderResumed:true,resumeModelTurnsStarted:0,ownedProcessesStopped:true,
  sourcePreserved:baseline?true:null,sourceCheckoutClean:true,
  originalFixturePassed:false,originalObservationFailure:json(join(root,'failure.json')).error,
  userConfigBaselineRetained:!!baseline,
  scope:'Reconciled actual TUI input, MCP reply, runner receipt, natural final answer and completed native turn; subsequent same-session resume and normal cleanup without new inference. Original fixture deadline failure remains retained.'};
 writeFileSync(join(root,'reconciled-proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
}finally{
 if(terminal){
  let detail=await hc('get','--json',terminal);
  assert.equal(detail.labels?.['factory-codex-reconcile'],initial.id);
  if(detail.state==='live'){
   const owner=json(join(directory,'frontend-owner.json'));
   assert.equal(owner.pid,detail.pid,'Refuse cleanup after foreground process ownership changed');
   assert.equal(processIdentity(owner.pid),owner.identity,'Refuse cleanup after process identity changed');
   inspectWorkerJob(owner.job,true);
   const deadline=Date.now()+15000;do{await delay(100);detail=await hc('get','--json',terminal);}while(detail.state==='live'&&Date.now()<deadline);
  }
  assert.notEqual(detail.state,'live');assert.equal(detail.labels['factory-codex-reconcile'],initial.id);
  writeFileSync(join(root,'reconciled-terminal.json'),JSON.stringify(detail));await hc('rm','--json',terminal);
 }
 store.close();
}
