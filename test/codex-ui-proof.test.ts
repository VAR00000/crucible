import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {observesCodexStatus} from './live/codex-ui-proof.ts';
import {waitForCodexStatus,waitForCodexUiReadiness,observesCodexFooter,codexStatusLine} from '../src/agents/codex-ui.ts';

test('native warning badges do not hold a ready worker or replace its session and model proof',async()=>{
 const expected={modelId:testModel.modelId,modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'01a1d571-c134-7b22-bd3d-8534dd91ffbc'};
 for(const badge of ['', ' · \u26a0 1 warning · f2 to view', ' · \u26a0 2 warnings · f2 to view']){
  for(const footer of [expected.session+` · ${testModel.modelId.toUpperCase()} · low`,expected.session+' · GPT…',expected.session]){
   const view={text:'>_ OpenAI Codex (v0.171.0)\n› Ask Codex to do anything\n'+footer+'\n← for agents · ? for shortcuts'+badge};
   let bindingReads=0;
   const ready=await waitForCodexUiReadiness(expected,{isLive:()=>true,read:async()=>view,
    readBinding:async()=>{bindingReads++;return {modelId:expected.modelId,reasoningEffort:expected.reasoning};}},125);
   assert.equal(ready,view);assert.equal(bindingReads,1);
   assert.equal(observesCodexFooter(view,expected),footer.includes(' · low'));
  }
 }
});

test('a warning footer cannot hide a wrong session, changed binding or pending native approval',async()=>{
 const expected={modelId:testModel.modelId,modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned'};
 const shortcut='← for agents · ? for shortcuts · \u26a0 1 warning · f2 to view';
 for(const text of ['other · GPT…\n'+shortcut,'owned · GPT…\nHooks need review\n'+shortcut,
  'owned · GPT…\nApprove this command?\n'+shortcut,'owned · GPT…\n'+shortcut+'\n› unsent draft']){
  let bindingReads=0;
  await assert.rejects(waitForCodexUiReadiness(expected,{isLive:()=>true,read:async()=>({text}),
   readBinding:async()=>{bindingReads++;return {modelId:expected.modelId,reasoningEffort:expected.reasoning};}},1),/readiness was not observed/);
  assert.equal(bindingReads,0);
 }
 await assert.rejects(waitForCodexUiReadiness(expected,{isLive:()=>true,read:async()=>({text:'owned\n'+shortcut}),
  readBinding:async()=>({modelId:expected.modelId,reasoningEffort:'high'})},125),/model\/effort/);
});

test('49-column worker footer with native shortcut row admits the exact session using native model readback',async()=>{
 const expected={modelId:'gpt-6.1-sol',modelName:'GPT-6.1-Sol',reasoning:'medium',session:'01a1d571-c134-7b22-bd3d-8534dd91ffbc'};
 const view={text:'>_ OpenAI Codex (v0.169.0)\n› Ask Codex to do anything\n  '+expected.session+' · GPT-6.1…\n  ← for agents · ? for shortcuts'};
 let reads=0;
 const io={isLive:()=>true,read:async()=>view,readBinding:async()=>{reads++;return {modelId:expected.modelId,reasoningEffort:expected.reasoning};}};
 assert.equal(await waitForCodexUiReadiness(expected,io,250),view);
 assert.equal(reads,1,'Native tuple must be observed before releasing the worker');
});

test('narrow footer cannot borrow binding evidence for another session or conceal changed settings',async()=>{
 const expected={modelId:testModel.modelId,modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned'};
 for(const model of [{modelId:'other',reasoningEffort:'low'},{modelId:testModel.modelId,reasoningEffort:'high'}]){
  await assert.rejects(waitForCodexUiReadiness(expected,{isLive:()=>true,read:async()=>({text:'› Ask Codex to do anything\nowned · GPT…\n← for agents · ? for shortcuts'}),
   readBinding:async()=>model},250),/model\/effort/);
 }
 let reads=0;
 await assert.rejects(waitForCodexUiReadiness(expected,{isLive:()=>true,read:async()=>({text:'other · GPT…\n← for agents · ? for shortcuts'}),
  readBinding:async()=>{reads++;return {modelId:expected.modelId,reasoningEffort:expected.reasoning};}},125),/readiness was not observed/);
 assert.equal(reads,0);
});

test('native model readback cannot turn composer text or resuming text into a footer',async()=>{
 const expected={modelId:testModel.modelId,modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned'};
 for(const text of ['› owned','Resuming session owned','owned','› owned · GPT…','Resuming session owned · GPT…','owned · GPT…\n› unsent draft']){
  let reads=0;
  await assert.rejects(waitForCodexUiReadiness(expected,{isLive:()=>true,read:async()=>({text}),
   readBinding:async()=>{reads++;return {modelId:expected.modelId,reasoningEffort:expected.reasoning};}},1),/readiness was not observed/);
  assert.equal(reads,0,text);
 }
});

test('restored history and a human draft are ready from the native footer without composer input',async()=>{
 const expected={modelId:'gpt-6.1-sol',modelName:'GPT-6.1-Sol',reasoning:'medium',session:'owned'};
 const view={text:'• Factory now recognizes the resume input.\n› however park the\n  tab to queue message   owned · gpt-6.1-sol · medium · Context 70% left'};
 let sends=0;
 const io={isLive:()=>true,read:async()=>view,status:async()=>{sends++;}};
 assert.equal(await waitForCodexUiReadiness(expected,io,250),view);assert.equal(sends,0);
});

test('readiness preserves a live composing UI beyond an elapsed probe deadline when no deadline is configured',async()=>{
 const expected={modelId:'gpt-6.1-sol',modelName:'GPT-6.1-Sol',reasoning:'medium',session:'owned'};
 let reads=0;
 await waitForCodexUiReadiness(expected,{isLive:()=>reads<8,read:async()=>{
  reads++;return {text:'› however park the'+(reads<=3?'':'\nowned · GPT-6.1-Sol · medium')};
 }});
 assert.equal(reads,4);
});

test('footer proof rejects transcript lookalikes, truncation and wrong session/model/effort',()=>{
 const expected={modelId:'gpt-6.1-sol',modelName:'GPT-6.1-Sol',reasoning:'medium',session:'owned'};
 for(const text of ['owned · gpt-6.1-sol · medium\n› Current draft','other · gpt-6.1-sol · medium','owned · gpt-6.1-sol · high','owned · other · medium','owned · gpt-6.1…'])
  assert.equal(observesCodexFooter({text},expected),false);
 assert.equal(observesCodexFooter({text:'› Ask Codex to do anything\nowned · gpt-6.1-sol · medium'},expected),true);
 assert.deepEqual(codexStatusLine(['cost','thread-id']),['thread-id','model','reasoning','cost']);
});

test('temporary read failure retains the live UI and does not invent readiness',async()=>{
 const expected={modelId:testModel.modelId,modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned'};
 let reads=0,failures=0;
 const terminal=await waitForCodexUiReadiness(expected,{isLive:()=>true,read:async()=>{
  if(!reads++)throw Error('Temporary screen read failure');return {text:`› Unsent human draft\nowned · ${testModel.modelId} · low`};
 },observationFailed:()=>{failures++;}},1000);
 assert.equal(failures,1);assert.equal(reads,2);assert.ok(observesCodexFooter(terminal,expected));
});

test('footer evidence cannot release startup after its UI process exits',async()=>{
 const expected={modelId:testModel.modelId,modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned'};let live=true;
 await assert.rejects(waitForCodexUiReadiness(expected,{isLive:()=>live,read:async()=>{live=false;return {text:`owned · ${testModel.modelId} · low`};}},1000),/UI or backend exited/);
});

test('a live UI cannot acknowledge stale footer evidence after its owned backend disconnects',async()=>{
 const expected={modelId:testModel.modelId,modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned'};let backendLive=true;
 await assert.rejects(waitForCodexUiReadiness(expected,{isLive:()=>backendLive,read:async()=>{backendLive=false;return {text:`owned · ${testModel.modelId} · low`};}},1000),/UI or backend exited/);
});

test('a bounded qualification probe can reject unproven narrow footer without inventing readiness',async()=>{
 const expected={modelId:testModel.modelId,modelName:testModel.modelId.toUpperCase(),reasoning:testModel.reasoningEffort,session:'owned'};
 const narrow={text:`owned · ${expected.modelId.slice(0,-1)}…`};
 const full={text:`owned · ${expected.modelId} · ${expected.reasoning}`};
 const probe=(view:{text:string})=>waitForCodexUiReadiness(expected,{isLive:()=>true,read:async()=>view},125);
 await assert.rejects(probe(narrow),/readiness was not observed/);
 assert.equal(await probe(full),full);
});

test('startup status must be observed after its command and after partial owned input drains',async()=>{
 const expected={version:'0.166.0',modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned',cwd:'C:\\fixture'};
 const card=`>_ OpenAI Codex (v0.166.0)\nModel: ${testModel.modelId.toUpperCase()} (reasoning low)\nDirectory: C:\\fixture\nSession: owned`;
 const before={text:card+'\n›'},partial={text:card+'\n› us'},after={text:card+'\n› Ask Codex to do anything'};
 let reads=0,sends=0;
 const observed=await waitForCodexStatus(expected,{isLive:()=>true,read:async()=>[before,partial,after][Math.min(reads++,2)]!,
  status:async()=>{sends++;throw Error('Status-send deadline interrupted acknowledgment');}},1000);
 assert.equal(observed,after,'An earlier card and partial /status suffix do not prove an input-ready TUI');
 assert.equal(sends,1,'Uncertain input must never be resent');assert.equal(reads,3);
});

test('unfinished local status input times out without declaring readiness or repeating its send',async()=>{
 const expected={version:'0.166.0',modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned',cwd:'C:\\fixture'};
 const card=`>_ OpenAI Codex (v0.166.0)\nModel: ${testModel.modelId.toUpperCase()} (reasoning low)\nDirectory: C:\\fixture\nSession: owned`;
 let sent=false,sends=0;
 await assert.rejects(waitForCodexStatus(expected,{isLive:()=>true,
  read:async()=>({text:card+(sent?'\n› us':'\n›')}),status:async()=>{sent=true;sends++;}},125),/readiness was not observed/);
 assert.equal(sends,1);
});

test('TUI proof requires rendered status for the exact session, rather than model text in metadata or errors',()=>{
 const expected={version:'0.166.0',modelName:testModel.modelId.toUpperCase().replace(/-([^-]+)$/,' $1'),reasoning:'low',session:'01a1ab52-9133-7db2-a474-4b6d00ad2565',cwd:'C:\\fixture\\repo'};
 const text=[
  '╭──────────────────────────────────────────────────────────────────╮',
  '│ >_ OpenAI Codex (v0.166.0)                                       │',
  `│ Model:      ${expected.modelName} (reasoning low)                            │`,
  '│ Directory:  C:\\fixture\\repo                                    │',
  '│ Session:    01a1ab52-9133-7db2-a474-4b6d00ad2565                   │',
  '╰──────────────────────────────────────────────────────────────────╯'
 ].join('\n');
 assert.equal(observesCodexStatus({text:'',name:text},expected),false);
 assert.equal(observesCodexStatus({text:'Error: requested model is unavailable',name:testModel.modelId},expected),false);
 assert.equal(observesCodexStatus({text:text.replace(expected.session,'another-session')},expected),false);
 assert.equal(observesCodexStatus({text:text.replace('(reasoning low)','(reasoning high)')},expected),false);
 assert.equal(observesCodexStatus({text},expected),true);
});

test('an uncertain status-command acknowledgment is reconciled from native rendering without repeating the command',async()=>{
 const expected={version:'0.166.0',modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned',cwd:'C:\\fixture'};
 const initial={text:'>_ OpenAI Codex (v0.166.0)\n›'},shown={text:initial.text+`\nModel: ${testModel.modelId.toUpperCase()} (reasoning low)\nDirectory: C:\\fixture\nSession: owned`};
 let applied=false,sends=0,errors=0;
 const result=await waitForCodexStatus(expected,{read:async()=>applied?shown:initial,isLive:()=>true,
  status:async()=>{sends++;applied=true;throw Error('Acknowledgment lost');},acknowledgmentFailed:()=>{errors++;}},1000);
 assert.equal(result,shown);assert.equal(sends,1);assert.equal(errors,1);
});

test('rendered status cannot declare a TUI ready after its process exits during observation',async()=>{
 const expected={version:'0.166.0',modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned',cwd:'C:\\fixture'};
 let requested=false,live=true;
 await assert.rejects(waitForCodexStatus(expected,{isLive:()=>live,status:async()=>{requested=true;},read:async()=>{
  if(!requested)return {text:'>_ OpenAI Codex (v0.166.0)\n›'};
  live=false;return {text:`>_ OpenAI Codex (v0.166.0)\nModel: ${testModel.modelId.toUpperCase()} (reasoning low)\nDirectory: C:\\fixture\nSession: owned`};
 }},1000),/TUI exited/);
});

test('resumed history cannot accept status input or prove readiness while the native TUI is still resuming',async()=>{
 const expected={version:'0.166.0',modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned',cwd:'C:\\fixture'};
 const header='>_ OpenAI Codex (v0.166.0)',card=header+`\nModel: ${testModel.modelId.toUpperCase()} (reasoning low)\nDirectory: C:\\fixture\nSession: owned\n›`;
 let reads=0;const sentAt:number[]=[];
 await waitForCodexStatus(expected,{isLive:()=>true,read:async()=>{
  reads++;return {text:reads===1?card+'\n'+header+'\nC:\\fixture\nResuming session…\n›':sentAt.length?card:header+'\n›'};
 },status:async()=>{sentAt.push(reads);}},1000);
 assert.deepEqual(sentAt,[2]);assert.ok(reads>=3);
});

test('retained conversation about resuming does not suppress a ready native status card',async()=>{
 const expected={version:'0.166.0',modelName:testModel.modelId.toUpperCase(),reasoning:'low',session:'owned',cwd:'C:\\fixture'};
 const text=`>_ OpenAI Codex (v0.166.0)\nModel: ${testModel.modelId.toUpperCase()} (reasoning low)\nDirectory: C:\\fixture\nSession: owned\n• Resuming session should preserve edits.\n›`;
 let sends=0;
 await waitForCodexStatus(expected,{isLive:()=>true,read:async()=>({text}),status:async()=>{sends++;}},350);
 assert.equal(sends,1);
});
