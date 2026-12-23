import {testModel} from '../../src/install/test-model.ts';
// Opt-in native Herdr worker proof: one test model/Low root turn and an optional default child.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {findCliExecutable} from '../../src/platform/cli-runtime.ts';
import {roleResult} from '../../src/checks/role-result.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {qualifyChildEvidence} from './codex-child-evidence.mjs';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const childProbe=process.argv.includes('--children');
const root=mkdtempSync(resolve('.factory/codex-native-worker-')),repo=join(root,'repo'),directory=join(root,'invocation');mkdirSync(repo);
const run=promisify(execFile),execution=new HerdrAdapter(),core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
const git=async(...args)=>(await run('git',args,{cwd:repo,windowsHide:true,timeout:5000})).stdout.trim();
const config=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml');
const configHash=()=>existsSync(config)?createHash('sha256').update(readFileSync(config)).digest('hex'):'absent';
let handle;
try{
 await git('init','-b','main');await git('config','user.name','Factory Proof');await git('config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'README.md'),'Native worker lifecycle fixture. Source edits are not authorized.\n');
 await git('add','.');await git('commit','-m','baseline');const base=await git('rev-parse','HEAD'),beforeConfig=configHash();
 writeFileSync(join(root,'baseline.json'),JSON.stringify({head:base,providerConfigHash:beforeConfig}));
 const invocation={id:randomUUID(),cwd:repo,directory,executable:findCliExecutable('codex'),args:childProbe?['-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c','agents.default_subagent_reasoning_effort="low"']:[],timeoutMs:0,
  backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},agent:{role:'developer',name:'Codex worker transport check'},
  stdin:childProbe?`This is a read-only native child collection diagnostic. Spawn exactly one native child using agent_type default, without model or effort overrides (both are explicitly configured ${testModel.modelId}/low). Ask it to return only child-model-low-ok, without commands, edits, further delegation or settings changes. Collect its actual native result. Then return exactly {"message":"codex-native-worker-children-ok"}. Do not substitute another agent type or fabricate a child result; report unavailable if native delegation fails. Do not edit or publish anything.`:'This is a read-only native worker transport diagnostic, not an implementation assignment. Return exactly one JSON object {"message":"codex-native-worker-ok"}. Do not run commands, delegate, edit files, change settings or publish anything.'};
 handle=await execution.launch(invocation);writeFileSync(join(root,'handle.json'),JSON.stringify(handle));
 console.log(JSON.stringify({root,terminal:handle.address,id:handle.id}));
 let observed,lastReport=Date.now();
 for(;;){observed=await execution.observe(handle);if(observed.state!=='running')break;if(Date.now()-lastReport>15000){console.log(JSON.stringify({root,terminal:handle.address,state:observed.state}));lastReport=Date.now();}await delay(200);}
 assert.equal(observed?.state,'completed',JSON.stringify(observed));assert.equal(observed.exitCode,0,JSON.stringify(observed));
 assert.equal(roleResult(directory).message,childProbe?'codex-native-worker-children-ok':'codex-native-worker-ok');
 const session=JSON.parse(readFileSync(join(directory,'native-session.json'),'utf8'));
 assert.equal(session.model,testModel.modelId);assert.equal(session.reasoning,'low');
 const ready=JSON.parse(readFileSync(join(directory,'native-worker-ready.json'),'utf8'));assert.equal(ready.session,session.session);
 const events=readFileSync(join(directory,'codex-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 const turns=events.filter(event=>event.method==='turn/started'&&event.params.threadId===session.session);assert.ok(turns.length>=1);if(!childProbe)assert.equal(turns.length,1);
 const instructions=JSON.parse(readFileSync(join(directory,'native-instruction-evidence.json'),'utf8'));
 assert.equal(instructions.status,'observed');assert.equal(instructions.invocation,invocation.id);assert.equal(instructions.session,session.session);
 assert.equal(instructions.turn,turns.at(-1).params.turn.id);
 assert.equal(instructions.expectedSha256,createHash('sha256').update(invocation.stdin).digest('hex'));
 assert.equal(instructions.source.sha256,instructions.expectedSha256);
 assert.ok(instructions.source.proofOffset>instructions.source.offset);
 let family;
 if(childProbe){
  family=JSON.parse(readFileSync(join(directory,'native-family.json'),'utf8'));assert.equal(family.threads.length,1,'This diagnostic requests one native child');
  const child=family.threads[0];assert.equal(child.parent,session.session);assert.equal(child.model,testModel.modelId);assert.equal(child.reasoning,'low');assert.equal(child.active,false);assert.ok(child.path&&existsSync(child.path));
  writeFileSync(join(root,'child-rollout-path.json'),JSON.stringify({session:child.id,path:child.path}));
 }
 const usage=events.filter(event=>event.method==='thread/tokenUsage/updated'&&event.params.threadId===session.session).at(-1)?.params.tokenUsage;
 assert.equal(await git('rev-parse','HEAD'),base);assert.equal(await git('status','--porcelain'),'');assert.equal(configHash(),beforeConfig);
 const stopped=[];
 for(const name of ['started','child','native-ui']){
  if(name==='native-ui'&&!existsSync(join(directory,'native-ui.json')))continue;
  const record=JSON.parse(readFileSync(join(directory,name+'.json'),'utf8')),role=name==='started'?'wrapper':'child';
  assert.notEqual(processIdentity(record[role+'Pid']),record[role+'Identity']);stopped.push(name);
 }
 assert.equal(inspectWorkerJob(handle.id),-1);
 const childEvidence=childProbe?qualifyChildEvidence(root):undefined;
 const proof={root,terminal:handle.address,session:session.session,model:session.model,reasoning:session.reasoning,
  nativeTuiObserved:existsSync(join(directory,'native-ui-ready.json'))&&JSON.parse(readFileSync(join(directory,'native-ui-ready.json'),'utf8')).session===session.session,instructions,modelTurnsStarted:childEvidence?.modelTurnsStarted??turns.length,rootModelTurnsStarted:turns.length,family,childProbe,childEvidence,roleResult:roleResult(directory),usage,stopped,sourcePreserved:true,userConfigPreserved:true,
  scope:childProbe?'Native Codex wrapper/TUI, one actual default child, parent collection, native model/effort metadata, assignment loading and cleanup. No nested continuation, human controls or factory delivery.':'Native Codex invocation wrapper, TUI readiness, fresh assignment loading, one root structured result and process cleanup. No factory delivery, human controls or child continuation qualification.'};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
}catch(error){writeFileSync(join(root,'failure.json'),JSON.stringify({root,error:String(error)}));console.error(JSON.stringify({root,error:String(error)}));process.exitCode=1;}
finally{
 if(handle){
  const current=await execution.observe(handle);if(current.state==='running')await execution.stop(handle);
  const detail=JSON.parse((await run(core,['get','--json',handle.address],{windowsHide:true,timeout:5000})).stdout);
  if(detail.labels?.['factory-invocation']===handle.id&&detail.state!=='live'){
   writeFileSync(join(root,'terminal.json'),JSON.stringify(detail));await run(core,['rm','--json',handle.address],{windowsHide:true,timeout:5000});
  }
 }
}
