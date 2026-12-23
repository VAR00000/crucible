import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cpSync,existsSync,mkdtempSync,mkdirSync,readdirSync,readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {captureNativeInput} from '../src/agents/native-journal.ts';
import {codexInstructionObserver,codexInstructionBoundary} from '../src/agents/codex-instructions.ts';

for(const mode of ['idle','loaded','unchanged','root-active','child-active','human-during-read','human-during-append','lost-ack','effective-lost-ack','owner-change','tampered','catalog-lost-ack','human-during-catalog'])
test(`Codex idle guidance supply preserves execution and uncertainty: ${mode}`,async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-refresh-')),install=join(root,'install'),state=join(root,'state');
 mkdirSync(install);mkdirSync(state);execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 for(const folder of ['src','prompts','skills'])cpSync(resolve(folder),join(install,folder),{recursive:true});
 const {captureInstructions}=await import(pathToFileURL(join(install,'src/contracts/engineering-skills.ts')).href);
 const {codexInstructionRefresh}=await import(pathToFileURL(join(install,'src/frontend/codex-instruction-refresh.ts')).href);
 const old=captureInstructions(state),store=new FactoryStore(join(state,'factory.sqlite'));let factory:ReturnType<typeof openNativeFactory>|undefined;
 try{
  store.registerProject({id:'p',repo:root,target:'main',checks:[]});
  const session=randomUUID(),owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},backend={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
  const intake=store.createNativeIntake('p',{session,owner,backend,suppliedInstructions:old,loadedInstructions:{revision:old.revision,session,owner:owner.token,event:'old',observed:{id:'old',timestamp:'2026-11-06T00:00:00Z'}}});
  const job=store.accept({project:'p',outcome:'Retain paused implementation',acceptance:['Preserve source'],dependencies:[]});
  const paused=store.update(job.id,job.revision,'pause',{phase:'Paused',instructions:old});
  const binding=join(root,'binding.json');writeFileSync(binding,JSON.stringify({state,project:'p',intake:intake.id,session,...owner,backend,bootstrap:'Read retained factory context.'}));
  factory=openNativeFactory(binding);
  let observer:ReturnType<typeof codexInstructionObserver>|undefined,journal:string|undefined;
  if(mode==='effective-lost-ack'||mode==='loaded'){
   journal=join(root,'rollout.jsonl');const prompt=(await import(pathToFileURL(join(install,'src/contracts/engineering-skills.ts')).href)).nativeAgentPrompt(old);
   const rows=[{type:'session_meta',payload:{id:session,cli_version:'0.166.0'}},
    {type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:prompt}],internal_chat_message_metadata_passthrough:{turn_id:'auto-compact-0',create_time:1793999456,
     content_item_kinds:['generic.developer_instructions'],content_item_metadata:[{provenance:{type:'developer_instructions',from_additional_requirements:false}}]}}},
    {type:'turn_context',payload:{turn_id:'old-turn'}},
    {type:'response_item',payload:{type:'message',role:'assistant'},metadata:{client_authored:false,retained_source:{complete:true,id:{turn_id:'old-turn',message_id:'old-message',role:'assistant'}}}}];
   writeFileSync(journal,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
   const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,codexSession:{id:session,path:journal}}});
   observer=codexInstructionObserver(factory,{session,path:journal,start:0,identity:codexInstructionBoundary(journal).identity});
   observer.accept({method:'turn/started',params:{threadId:session,turn:{id:'old-turn'}}});
   assert.equal(store.intake(intake.id).native!.loadedInstructions?.revision,old.revision);
  }
  if(mode==='idle'){
   captureNativeInput(store,intake.id,'Explain the status.','human-turn','Read retained factory context.',{human:true});
   const captured=store.intake(intake.id),reply=await factory.tools.find(tool=>tool.name==='factory-answer')!.handler({turn:captured.native!.input!.id,revision:captured.revision,
    result:{message:'The existing work remains paused.',notes:'Informational reply.',ready:false,discussionOnly:true}});
   assert.equal(reply.resultType,'success');
  }
  const humanBefore=store.intake(intake.id);
  const role=join(install,'prompts/roles/native-orchestrator.md');
  if(mode!=='unchanged')writeFileSync(role,readFileSync(role,'utf8')+'\nUpdated isolated guidance.\n');
  if(mode==='tampered')writeFileSync(join(old.directory,'roles/native-orchestrator.md'),'Tampered captured instructions.');
  let eligible=true,appends=0,skillRoot='';const methods:string[]=[];
  const connection={async request<T>(method:string,params:Record<string,any>):Promise<T>{
   methods.push(method);
   if(method==='skills/extraRoots/set'){
    assert.equal(store.intake(intake.id).native!.loadedInstructions,undefined);skillRoot=params.extraRoots[0];
    if(mode==='catalog-lost-ack')throw Error('Skill catalog acknowledgment lost');
    if(mode==='human-during-catalog')eligible=false;
    return {} as T;
   }
   if(method==='skills/list'){
    assert.deepEqual(params.cwds,[root]);const names=readdirSync(skillRoot).filter(name=>existsSync(join(skillRoot,name,'SKILL.md')));
    return {data:[{cwd:root,errors:[],skills:names.map(name=>({name,path:join(skillRoot,name,'SKILL.md'),enabled:true}))}]} as T;
   }
   assert.equal(params.threadId??params.ancestorThreadId,session);
   if(method==='thread/list')return {data:mode==='child-active'?[{id:'child',parentThreadId:session,status:{type:'active'}}]:[],nextCursor:null} as T;
   if(method==='thread/read'){
    if(mode==='human-during-read')eligible=false;
    if(mode==='owner-change'){const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...owner,token:'replacement'}}});}
    return {thread:{id:session,status:{type:mode==='root-active'?'active':'idle'}}} as T;
   }
   assert.equal(method,'thread/inject_items');appends++;
   assert.equal(store.intake(intake.id).native!.loadedInstructions,undefined,'Potential effects invalidate old loading evidence first');
   assert.match(params.items[0].content[0].text,/Updated isolated guidance/);
   if(mode==='human-during-append')eligible=false;
   if(mode==='effective-lost-ack'||mode==='loaded')appendFileSync(journal!,JSON.stringify({type:'response_item',metadata:{client_authored:false},payload:{type:'message',role:'developer',content:[{type:'input_text',text:params.items[0].content[0].text}],
    internal_chat_message_metadata_passthrough:{turn_id:'auto-compact-1',create_time:1793999556,content_item_kinds:['unknown']}}})+'\n');
   if(mode==='loaded'){observer!.refresh();assert.equal(store.intake(intake.id).native!.loadedInstructions,undefined,'A persisted append cannot load before its RPC acknowledgment');}
   if(mode==='lost-ack'||mode==='effective-lost-ack')throw Error('Append may have applied; acknowledgment lost');
   return {} as T;
  }};
  const refresh=codexInstructionRefresh(factory,connection,(checkpoint:any)=>mode==='loaded'?observer!.expectInjection(checkpoint):observer?.invalidate(),
   (id:string)=>{if(mode==='loaded')observer!.acknowledgeInjection(id);}),perform=()=>refresh.refresh(()=>eligible);
  if(['lost-ack','effective-lost-ack','owner-change','tampered','catalog-lost-ack'].includes(mode))await assert.rejects(perform(),/lost|ownership|differs/);
  else assert.equal(await perform(),['idle','loaded'].includes(mode)?'supplied':['human-during-append','human-during-catalog'].includes(mode)?'activity':false);
  if(mode==='lost-ack'||mode==='effective-lost-ack'){assert.equal(await perform(),false);assert.equal(appends,1,'An uncertain append must not be automatically resent');}
  if(mode==='loaded'){
   observer!.refresh();assert.equal(store.intake(intake.id).native!.loadedInstructions,undefined);
   appendFileSync(journal!,JSON.stringify({type:'turn_context',payload:{turn_id:'new-turn'}})+'\n'+JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant'},
    metadata:{client_authored:false,retained_source:{complete:true,id:{turn_id:'new-turn',message_id:'new-message',role:'assistant'}}}})+'\n');
   observer!.accept({method:'turn/started',params:{threadId:session,turn:{id:'new-turn'}}});
  }
  observer?.refresh();observer?.close();
  if(mode==='idle'){assert.equal(await perform(),false);assert.equal(appends,1,'Unchanged supplied guidance must not append again');}
  if(mode==='catalog-lost-ack'){assert.equal(appends,0);assert.equal(await perform(),false);assert.equal(methods.filter(m=>m==='skills/extraRoots/set').length,1);}
  const current=store.intake(intake.id),supplied=['idle','loaded','human-during-append','human-during-catalog'].includes(mode);
  assert.equal(current.native!.suppliedInstructions!.revision!==old.revision,supplied);
  assert.equal(current.native!.loadedInstructions?.revision,mode==='loaded'?current.native!.suppliedInstructions!.revision:['idle','human-during-append','lost-ack','effective-lost-ack','catalog-lost-ack','human-during-catalog'].includes(mode)?undefined:old.revision);
  assert.deepEqual(store.get(job.id),paused);assert.deepEqual(current.messages,humanBefore.messages);
  assert.deepEqual(current.native!.input,humanBefore.native!.input);assert.deepEqual(current.native!.response,humanBefore.native!.response);
  if(supplied)assert.ok(methods.indexOf('skills/extraRoots/set')>=0&&methods.indexOf('skills/list')<methods.indexOf('thread/inject_items'),'The captured catalog must precede refreshed guidance');
  assert.ok(methods.every(method=>['thread/list','thread/read','thread/inject_items','skills/extraRoots/set','skills/list'].includes(method)),'Guidance supply cannot start inference or change model/permissions');
 }finally{factory?.close();store.close();}
});
