import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,renameSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {captureInstructions,engineeringMethods} from '../src/contracts/engineering-skills.ts';
import {prepareCodexThread} from '../src/agents/codex-session.ts';

for(const fault of ['none','resumed','no-record','legacy','missing','disabled','duplicate','foreign-cwd','lost-ack','tampered','extra-file','escaping-link','late-extra','catalog-error'])test(`captured native skill catalog: ${fault}`,async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-skills-')),instructions=captureInstructions(join(cwd,'state'));
 if(fault==='legacy'){
  const digest=(text:string)=>createHash('sha256').update(text).digest('hex'),file=join(instructions.directory,'instructions.json');
  const manifest=JSON.parse(readFileSync(file,'utf8'));
  manifest.files=manifest.files.filter((entry:{path:string})=>!entry.path.startsWith('skills/')&&!entry.path.startsWith('roles/skills/'));
  const profiles=JSON.parse(readFileSync(join(instructions.directory,'profiles.json'),'utf8'));profiles.verifier.embedded=[];
  const content=JSON.stringify(profiles);writeFileSync(join(instructions.directory,'profiles.json'),content);
  manifest.files.find((entry:{path:string})=>entry.path==='profiles.json').sha256=digest(content);
  writeFileSync(file,JSON.stringify(manifest));instructions.revision=digest(JSON.stringify(manifest.files));
  assert.doesNotMatch(engineeringMethods('verifier',instructions).prompt,/### code-review|parallel sub-agents/);
 }
 const root=join(instructions.directory,fault==='legacy'?'vendor/matt-pocock/.github/skills':'skills');
 const bundle=JSON.parse(readFileSync(join(instructions.directory,'vendor/matt-pocock/bundle.json'),'utf8'));
 const skills=[...Object.keys(bundle.skills),...(fault==='legacy'?[]:['architecture','codebase-memory','lean-proof','mutation-testing','property-testing'])].map(name=>({name,path:join(root,name,'SKILL.md'),enabled:true}));
 const expected=skills.length,calls:{method:string;params:Record<string,any>}[]=[],records:{name:string;value:any}[]=[];
 if(fault==='missing')skills.splice(0,1);
 if(fault==='disabled')skills[0]!.enabled=false;
 if(fault==='duplicate')skills.push({...skills[0]!});
 if(fault==='tampered')writeFileSync(skills[0]!.path,'Changed captured method');
 if(fault==='extra-file'){
  const extra=join(root,'extra');mkdirSync(extra);writeFileSync(join(extra,'SKILL.md'),'---\nname: extra\ndescription: Noncaptured method\n---\nUse other instructions.');
 }
 if(fault==='escaping-link'){
  const source=dirname(skills[0]!.path),outside=join(cwd,'outside');renameSync(source,outside);symlinkSync(outside,source,'junction');
 }
 const connection={async request<T>(method:string,params:Record<string,any>):Promise<T>{
  calls.push({method,params});
  if(method==='skills/extraRoots/set'){
   if(fault==='lost-ack')throw Error('Native skill root acknowledgment lost');return {} as T;
  }
  if(method==='skills/list'){
   if(fault==='late-extra'){const extra=join(root,'extra');mkdirSync(extra);writeFileSync(join(extra,'SKILL.md'),'Unmanifested late method');}
   return {data:[{cwd:fault==='foreign-cwd'?join(cwd,'foreign'):cwd,errors:fault==='catalog-error'?[{path:skills[0]!.path,message:'Parse failure'}]:[],skills:[
    {name:'code-review',path:join(cwd,'personal-code-review/SKILL.md'),enabled:true},...skills]}]} as T;
  }
  assert.equal(method,fault==='resumed'?'thread/resume':'thread/start');return {thread:{id:'native-thread',cliVersion:'0.166.0'},model:testModel.modelId,reasoningEffort:'low'} as T;
 }};
 const options={binding:{cli:'codex',model:testModel.modelId,reasoning:'low'} as const,cwd,prompt:'Use the captured applicable engineering methods.',instructions,
  ...(fault==='resumed'?{session:'native-thread'}:{}),...(fault==='no-record'?{}:{record:(name:string,value:unknown)=>records.push({name,value})})};
 if(['none','resumed','no-record','legacy'].includes(fault)){
  await prepareCodexThread(connection,options);
  assert.deepEqual(calls.map(c=>c.method),['skills/extraRoots/set','skills/list',fault==='resumed'?'thread/resume':'thread/start']);
  assert.deepEqual(calls[0]!.params,{extraRoots:[root]});assert.deepEqual(calls[1]!.params,{cwds:[cwd],forceReload:true});
  if(fault!=='legacy')for(const name of ['implement','code-review'])assert.equal(readFileSync(join(root,name,'SKILL.md'),'utf8'),
   readFileSync(join(instructions.directory,'roles/skills',name,'SKILL.md'),'utf8'));
  if(fault!=='no-record'){
   const evidence=records.find(r=>r.name==='native-skills')!.value;
   assert.equal(evidence.revision,instructions.revision);assert.equal(evidence.skills.length,expected);
   assert.ok(evidence.skills.every((skill:{path:string})=>skill.path.startsWith(root)));
  }
 }else{
  await assert.rejects(prepareCodexThread(connection,options),/skill|instruction|revision/i);
  assert.ok(!calls.some(c=>c.method==='thread/start'),'Unproven skill discovery cannot start the native thread');
  if(fault==='lost-ack')assert.equal(calls.length,1,'An uncertain root-setting write cannot be retried');
  if(['tampered','extra-file','escaping-link'].includes(fault))assert.equal(calls.length,0);
 }
});

for(const fault of ['none','reused','rebuilt','tampered','extra-file','late-extra','duplicate','disabled'])test(`captured native skill copy for the Developer: ${fault}`,async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-dev-skills-')),instructions=captureInstructions(join(cwd,'state')),directory=join(cwd,'invocation');
 mkdirSync(directory,{recursive:true});
 const calls:string[]=[];let root='';
 const listed=()=>readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory()).map(entry=>entry.name).sort();
 const skills=()=>listed().map(name=>({name,path:join(root,name,'SKILL.md'),enabled:true}));
 const connection={async request<T>(method:string,params:Record<string,any>):Promise<T>{
  calls.push(method);
  if(method==='skills/extraRoots/set'){root=params.extraRoots[0];return {} as T;}
  if(method==='skills/list'){
   const found=skills();
   if(fault==='tampered')writeFileSync(found[0]!.path,'Changed copied method');
   if(fault==='extra-file')writeFileSync(join(root,found[0]!.name,'extra.md'),'Unmanifested file');
   if(fault==='late-extra'){mkdirSync(join(root,'extra'));writeFileSync(join(root,'extra','SKILL.md'),'Unmanifested late method');}
   if(fault==='duplicate')found.push({...found[0]!});
   if(fault==='disabled')found[0]!.enabled=false;
   return {data:[{cwd,errors:[],skills:found}]} as T;
  }
  return {thread:{id:'native-thread',cliVersion:'0.166.0'},model:testModel.modelId,reasoningEffort:'low'} as T;
 }};
 const options={binding:{cli:'codex',model:testModel.modelId,reasoning:'low'} as const,cwd,directory,role:'developer',prompt:'Assignment',instructions};
 if(['none','reused','rebuilt'].includes(fault)){
  await prepareCodexThread(connection,options);
  const first=root,file=join(first,listed()[0]!,'SKILL.md'),before=statSync(file);
  assert.ok(first.endsWith(join('codex-skills',instructions.revision)));
  if(fault==='rebuilt')writeFileSync(file,'Changed before the next launch');
  await prepareCodexThread(connection,options);
  assert.equal(root,first);
  assert.equal(readFileSync(file,'utf8'),readFileSync(join(instructions.directory,'skills',listed()[0]!,'SKILL.md'),'utf8'));
  if(fault==='reused')assert.equal(statSync(file).ino,before.ino,'a matching copy is reused, not deleted and rewritten');
  if(fault==='reused')assert.equal(statSync(file).mtimeMs,before.mtimeMs);
 }else{
  await assert.rejects(prepareCodexThread(connection,options),/skill|instruction|revision/i);
  assert.ok(!calls.includes('thread/start'),'Unproven skill discovery cannot start the native thread');
 }
});
