import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,writeFileSync,cpSync,rmSync,symlinkSync} from 'node:fs';
import {join,dirname,relative,sep,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {FactoryStore} from '../src/store.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {codexDelegationObserver} from '../src/frontend/codex-delegation.ts';
import {relayWorkerReports} from '../src/frontend/native-notifications.ts';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';

function fixture(){
 const state=mkdtempSync(join(tmpdir(),'hf-instruction-resource-'));
 execFileSync('git',['init','-b','main'],{cwd:state,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(state,'factory.sqlite'));store.registerProject({id:'p',repo:state,target:'main',checks:[]});
 const snapshot=captureInstructions(state),owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const intake=store.createNativeIntake('p',{session,owner,suppliedInstructions:snapshot,backend:{cli:'codex',model:testModel.modelId,reasoning:'low'}});
 const binding=join(state,'binding.json');writeFileSync(binding,JSON.stringify({state,project:'p',intake:intake.id,session,...owner,backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},bootstrap:'Read retained context.'}));
 const factory=openNativeFactory(binding),path=join(snapshot.directory,'skills/code-review/SKILL.md');
 return {state,store,factory,intake,snapshot,path,close(){factory.close();store.close();assert.equal(dirname(resolve(state)),resolve(tmpdir()));rmSync(state,{recursive:true,force:true});}};
}

test('native instruction reads return exact captured content and identity without claiming loading or human intent',async()=>{
 const f=fixture();try{
  const tool=f.factory.tools.find(tool=>tool.name==='factory-read_instructions');assert.ok(tool,'Native models need observable access to captured references');
  assert.equal(tool.readOnly,true);
  const before=f.store.intake(f.intake.id),reply=await tool.handler({path:f.path});assert.equal(reply.resultType,'success');
  const resource=JSON.parse(reply.textResultForLlm),content=readFileSync(f.path,'utf8').replaceAll('\r\n','\n');
  assert.equal(resource.path,f.path);assert.equal(resource.content,content);assert.equal(resource.revision,f.snapshot.revision);
  assert.equal(resource.sha256,createHash('sha256').update(content).digest('hex'));
  assert.deepEqual(f.store.intake(f.intake.id),before);assert.deepEqual(f.store.list(),[]);
 }finally{f.close();}
});

test('instruction resources include supporting files but exclude private paths and modified captures',async()=>{
 const f=fixture();try{
  const tool=f.factory.tools.find(tool=>tool.name==='factory-read_instructions')!,before=f.store.intake(f.intake.id);
  const support=await tool.handler({path:'roles/verifier.md'});assert.equal(support.resultType,'success');
  assert.match(JSON.parse(support.textResultForLlm).content,/# Independent verifier/);
  const privateFile=join(f.state,'private.txt');writeFileSync(privateFile,'not-captured-secret');
  for(const path of [privateFile,'../private.txt','instructions.json']){
   const reply=await tool.handler({path});assert.equal(reply.resultType,'failure');assert.doesNotMatch(reply.textResultForLlm,/not-captured-secret/);
  }
  writeFileSync(f.path,readFileSync(f.path,'utf8')+'\nchanged capture');
  const changed=await tool.handler({path:f.path});assert.equal(changed.resultType,'failure');assert.match(changed.textResultForLlm,/differs from its assigned revision/);
  assert.deepEqual(f.store.intake(f.intake.id),before);
 }finally{f.close();}
});

test('even a matching source hash cannot redirect resource reads outside the captured directory',async()=>{
 const f=fixture();try{
  const directory=dirname(f.path),external=join(f.state,'outside-capture');cpSync(directory,external,{recursive:true});
  const part=relative(f.snapshot.directory,directory);assert.ok(part&&!part.startsWith('..'+sep)&&!part.includes(':'));
  rmSync(directory,{recursive:true});symlinkSync(external,directory,'junction');
  const reply=await f.factory.tools.find(tool=>tool.name==='factory-read_instructions')!.handler({path:f.path});
  assert.equal(reply.resultType,'failure');assert.match(reply.textResultForLlm,/escapes its directory/);
 }finally{f.close();}
});

test('a manifest replacement between validation and selection cannot add an unassigned resource',async t=>{
 const f=fixture();
 const manifestFile=join(f.snapshot.directory,'instructions.json'),original=fs.readFileSync;let reads=0;
 const manifest=JSON.parse(readFileSync(manifestFile,'utf8')),content='unassigned-private-resource';
 const hook=t.mock.method(fs,'readFileSync',function(...args:any[]){
  if(args[0]===manifestFile&&++reads===2){
   writeFileSync(join(f.snapshot.directory,'unassigned.txt'),content);
   writeFileSync(manifestFile,JSON.stringify({files:[...manifest.files,{path:'unassigned.txt',sha256:createHash('sha256').update(content).digest('hex')}]}));
  }
  return Reflect.apply(original,fs,args);
 });
 try{
  syncBuiltinESMExports();
  const reply=await f.factory.tools.find(tool=>tool.name==='factory-read_instructions')!.handler({path:'unassigned.txt'});
  assert.equal(reply.resultType,'failure');assert.doesNotMatch(reply.textResultForLlm,/unassigned-private-resource/);assert.equal(reads,2);
 }finally{hook.mock.restore();syncBuiltinESMExports();f.close();}
});

for(const actor of ['root','child'])test(`actual correlated ${actor} resource returns retain selected skill loading, separate from method execution`,async()=>{
 const f=fixture(),session=f.intake.native!.session,observer=codexDelegationObserver(f.factory,session,{async request<T>():Promise<T>{return {data:[],nextCursor:null} as T;}});
 try{
  await observer.ready;const before=f.store.intake(f.intake.id);
  observer.accept({method:'turn/started',params:{threadId:session,turn:{id:'root-turn'}}});
  const thread=actor==='root'?session:'child',turn=actor==='root'?'root-turn':'child-turn';
  if(actor==='child'){
   observer.accept({method:'item/completed',params:{threadId:session,turnId:'root-turn',item:{id:'spawn',type:'subAgentActivity',kind:'started',agentThreadId:thread}}});
   observer.accept({method:'turn/started',params:{threadId:thread,turn:{id:turn}}});
  }
  const item={id:'resource',type:'mcpToolCall',server:'herdr_factory',tool:'factory-read_instructions',status:'inProgress',arguments:{path:f.path}};
  observer.accept({method:'item/started',params:{threadId:thread,turnId:turn,item}});
  assert.deepEqual(f.store.intake(f.intake.id).native?.skills??[],[]);
  const reply=await f.factory.tools.find(tool=>tool.name==='factory-read_instructions')!.handler({path:f.path});
  observer.accept({method:'item/completed',params:{threadId:thread,turnId:turn,item:{...item,status:'completed',result:{content:[{type:'text',text:reply.textResultForLlm}]}}}});
  const loaded=f.store.intake(f.intake.id).native!.skills?.find(skill=>skill.path===f.path);
  assert.ok(loaded,'A provider-returned complete captured skill must establish observed loading');
  assert.equal(loaded.name,'code-review');assert.equal(loaded.instructionRevision,f.snapshot.revision);
  assert.equal(loaded.agent,actor==='root'?undefined:'child');assert.match(loaded.read!.sha256,/^[a-f0-9]{64}$/);
  if(actor==='child'){
   const task=f.store.intake(f.intake.id).native!.delegations!.find(task=>task.agent==='child')!;
   assert.equal(task.operations?.length,1,'One native read produces one operation');assert.equal(task.operations![0]!.id,loaded.read!.toolCallId);
  }
  const reports:string[]=[];
  await relayWorkerReports(f.store,f.intake.id,new Map(),async message=>{reports.push(message);});
  assert.match(reports.join('\n'),/Guidance loaded: code-review/);assert.doesNotMatch(reports.join('\n'),/review passed/i);
  assert.deepEqual(f.store.intake(f.intake.id).native?.input,before.native?.input);assert.deepEqual(f.store.list(),[]);
 }finally{observer.close();f.close();}
});

test('uncorrelated, partial, stale and failed native resource replies never claim loaded skills',async()=>{
 const f=fixture(),session=f.intake.native!.session,observer=codexDelegationObserver(f.factory,session,{async request<T>():Promise<T>{return {data:[],nextCursor:null} as T;}});
 try{
  await observer.ready;observer.accept({method:'turn/started',params:{threadId:session,turn:{id:'first'}}});
  const reply=await f.factory.tools.find(tool=>tool.name==='factory-read_instructions')!.handler({path:f.path});
  const resource=JSON.parse(reply.textResultForLlm);
  const emit=(method:string,id:string,options:{thread?:string;turn?:string;status?:string;result?:unknown}={})=>observer.accept({method,params:{threadId:options.thread??session,turnId:options.turn??'first',
   item:{id,type:'mcpToolCall',server:'herdr_factory',tool:'factory-read_instructions',arguments:{path:f.path},status:options.status??(method==='item/started'?'inProgress':'completed'),
    result:{content:[{type:'text',text:JSON.stringify(options.result??resource)}]}}}});
  emit('item/completed','unmatched');
  for(const [id,result,status] of [
   ['partial',{...resource,content:resource.content.slice(0,50)},'completed'],
   ['revision',{...resource,revision:'foreign'},'completed'],
   ['hash',{...resource,sha256:'0'.repeat(64)},'completed'],
   ['path',{...resource,path:join(f.state,'other','SKILL.md')},'completed'],
   ['failed',resource,'failed'],['unknown-status',resource,'inProgress'],
  ] as const){emit('item/started',id);emit('item/completed',id,{result,status});}
  emit('item/started','foreign',{thread:'foreign'});emit('item/completed','foreign',{thread:'foreign'});
  emit('item/started','wrong-turn');emit('item/completed','wrong-turn',{turn:'unknown'});
  emit('item/started','superseded');observer.accept({method:'turn/started',params:{threadId:session,turn:{id:'second'}}});
  emit('item/completed','superseded');
  assert.deepEqual(f.store.intake(f.intake.id).native?.skills??[],[]);
  emit('item/started','fresh',{turn:'second'});emit('item/completed','fresh',{turn:'second'});
  assert.equal(f.store.intake(f.intake.id).native?.skills?.length,1,'Rejected historical replies do not disable a valid current read');
 }finally{observer.close();f.close();}
});
