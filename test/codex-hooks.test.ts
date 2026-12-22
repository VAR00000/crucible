import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {readCodexHooks,admitCodexMvpHook} from '../src/agents/codex-hooks.ts';

import type {PreparedMvpHooks} from '../src/guard/mvp-native-hooks.ts';

const postMatcher='Bash|PowerShell';
const sessionMatcher='startup|resume|clear|compact';
const definitions:PreparedMvpHooks['codexHooks']={PreToolUse:[{matcher:'.*',hooks:[]}],
 PostToolUse:[{matcher:postMatcher,hooks:[]}],SessionStart:[{matcher:sessionMatcher,hooks:[]}]};
test('Factory admits its complete exact pre/post hook set with partial trust and verifies both hashes',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-owned-hooks-'));
 const pre={key:'session:pre_tool_use:0:0',currentHash:'sha256:'+'a'.repeat(64),sourcePath:'C:/<session-flags>/config.toml',source:'sessionFlags',
  eventName:'preToolUse',handlerType:'command',command:'node owned-policy.js',matcher:'.*',timeoutSec:15,async:false,enabled:true,trustStatus:'untrusted'};
 const post={...pre,key:'session:post_tool_use:0:0',currentHash:'sha256:'+'b'.repeat(64),eventName:'postToolUse',
  matcher:postMatcher};
 const start={...post,key:'session:session_start:0:0',currentHash:'sha256:'+'c'.repeat(64),eventName:'sessionStart',matcher:sessionMatcher};
 for(const [trustedPre,trustedPost] of [[false,false],[true,false],[false,true],[true,true]]){
  const other={...pre,key:'provider-trusted',source:'user',trustStatus:'trusted'};
  let hooks=[{...pre,trustStatus:trustedPre?'trusted':'untrusted'},{...post,trustStatus:trustedPost?'trusted':'untrusted'},{...start,trustStatus:trustedPre?'trusted':'untrusted'},other],approved=0;
  const connection={request:async<T>():Promise<T>=>({data:[{cwd,hooks,errors:[],warnings:[]}]} as T)};
  const inventory=await admitCodexMvpHook(connection,cwd,'owned-thread',pre.command,async state=>{
   approved++;assert.deepEqual(state,{[pre.key]:{trusted_hash:pre.currentHash},[post.key]:{trusted_hash:post.currentHash},[start.key]:{trusted_hash:start.currentHash}});
   hooks=hooks.map(hook=>({...hook,trustStatus:'trusted'}));
  },definitions);
  assert.equal(approved,trustedPre&&trustedPost?0:1);assert.equal(inventory.needsReview.length,0);
  assert.deepEqual(inventory.hooks.map(hook=>hook.trustStatus),['trusted','trusted','trusted','trusted']);
  assert.equal(inventory.hooks[3]!.source,'user');assert.equal(inventory.hooks[3]!.currentHash,other.currentHash);
 }
});

test('Factory post-hook admission never trusts missing, duplicated, changed or unrelated definitions',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-post-rejections-'));
 const pre={key:'pre',currentHash:'sha256:'+'a'.repeat(64),sourcePath:'session',source:'sessionFlags',eventName:'preToolUse',handlerType:'command',
  command:'node owned-policy.js',matcher:'.*',timeoutSec:15,async:false,enabled:true,trustStatus:'untrusted'};
 const post={...pre,key:'post',currentHash:'sha256:'+'b'.repeat(64),eventName:'postToolUse',matcher:postMatcher};
 for(const mutation of [undefined,{command:'foreign'},{source:'user'},{eventName:'preToolUse'},{matcher:'.*'},{timeoutSec:150},
  {async:true},{enabled:false},{currentHash:'unbound'},{trustStatus:'modified'},{key:pre.key}]){
  const hooks=mutation?[pre,{...post,...mutation}]:[pre];let approved=0;
  const connection={request:async<T>():Promise<T>=>({data:[{cwd,hooks,errors:[],warnings:[]}]} as T)};
  await assert.rejects(admitCodexMvpHook(connection,cwd,'thread',pre.command,async()=>{approved++;}, {...definitions,SessionStart:undefined}),
   error=>(error as any).code==='CODEX_HOOK_PREREQUISITE');assert.equal(approved,0);
 }
 for(const hooks of [[pre,post,{...post,key:'duplicate'}],[pre,post,{...post,key:'foreign',source:'user',enabled:false}]]){
  let approved=0;const connection={request:async<T>():Promise<T>=>({data:[{cwd,hooks,errors:[],warnings:[]}]} as T)};
  await assert.rejects(admitCodexMvpHook(connection,cwd,'thread',pre.command,async()=>{approved++;}, {...definitions,SessionStart:undefined}));assert.equal(approved,0);
 }
 for(const changed of ['pre','post']){
  let hooks=[pre,post];const connection={request:async<T>():Promise<T>=>({data:[{cwd,hooks,errors:[],warnings:[]}]} as T)};
  await assert.rejects(admitCodexMvpHook(connection,cwd,'thread',pre.command,async()=>{
   hooks=hooks.map(hook=>({...hook,trustStatus:'trusted',...(hook.key===changed?{currentHash:'sha256:'+'c'.repeat(64)}:{})}));
  }, {...definitions,SessionStart:undefined}),error=>(error as any).code==='CODEX_HOOK_PREREQUISITE');
 }
});

test('startup checks plugin contents by cwd and includes disabled hooks needing native review',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-hooks-'));
 const changed={key:'plugin:session_start:0:0',currentHash:'declaration-hash/content-hash',sourcePath:join(cwd,'hooks.json'),trustStatus:'modified',enabled:false};
 const calls:unknown[]=[];
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  calls.push({method,params});
  // The installed CLI may call the same declaration trusted at runtime while
  // startup's complete plugin-content comparison requires renewed native review.
  return {data:[{cwd,hooks:[{...changed,...(params.threadId?{trustStatus:'trusted'}:{})}],errors:[],warnings:[]}]} as T;
 }};
 const inventory=await readCodexHooks(connection,cwd);
 assert.deepEqual(inventory.needsReview,[changed]);
 assert.deepEqual(calls,[{method:'hooks/list',params:{cwds:[cwd]}}]);
});

test('generated session approval is exact, read back and never applies to other hooks',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-admit-hook-'));
 const baseline={key:'session:pre_tool_use:0:0',currentHash:'sha256:'+'a'.repeat(64),sourcePath:'C:/<session-flags>/config.toml',source:'sessionFlags',
  eventName:'preToolUse',handlerType:'command',command:'node owned-policy.js',matcher:'.*',timeoutSec:15,async:false,enabled:true,trustStatus:'untrusted'};
 for(const mutation of [{},{command:'node foreign-policy.js'},{source:'user'},{eventName:'postToolUse'},{matcher:'shell'},
  {timeoutSec:150},{async:true},{enabled:false},{currentHash:'unbound'},{trustStatus:'modified'}]){
  let approved=0,hook={...baseline,...mutation};
  const connection={request:async<T>():Promise<T>=>({data:[{cwd,hooks:[hook],errors:[],warnings:[]}]} as T)};
  const action=admitCodexMvpHook(connection,cwd,'owned-thread',baseline.command,async state=>{
   approved++;assert.deepEqual(state,{[baseline.key]:{trusted_hash:baseline.currentHash}});hook={...hook,trustStatus:'trusted'};
  });
  if(Object.keys(mutation).length){await assert.rejects(action,error=>(error as any).code==='CODEX_HOOK_PREREQUISITE');assert.equal(approved,0);}
  else{assert.equal((await action).hooks[0]?.trustStatus,'trusted');assert.equal(approved,1);}
 }
 for(const changed of [false,true]){
  let approved=0,hook={...baseline};const other={...baseline,key:'user-hook',source:'user',enabled:false};
  const connection={request:async<T>():Promise<T>=>({data:[{cwd,hooks:changed?[hook]:[hook,other],errors:[],warnings:[]}]} as T)};
  await assert.rejects(admitCodexMvpHook(connection,cwd,'owned-thread',baseline.command,async()=>{approved++;hook={...hook,currentHash:'sha256:'+'b'.repeat(64),trustStatus:'trusted'};}));
  assert.equal(approved,changed?1:0,'Unrelated disabled/untrusted hooks never receive automatic approval');
 }
});

test('missing, unrelated or malformed hook inventory cannot masquerade as a current startup check',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-hooks-')),other=mkdtempSync(join(tmpdir(),'hf-other-hooks-'));
 const baseline={cwd,hooks:[],errors:[],warnings:[]};
 for(const response of [{data:[{...baseline,cwd:other}]},{data:[]},{data:[baseline,baseline]},
  {data:[{...baseline,hooks:[{key:'hook',currentHash:'h',sourcePath:'source',enabled:true,trustStatus:'unknown'}]}]},
  {data:[{...baseline,errors:null}]}]){
  const connection={request:async<T>():Promise<T>=>response as T};
  await assert.rejects(readCodexHooks(connection,cwd),/invalid codex hook inventory/i);
 }
});

test('thread hook proof uses its exact native thread and reads the flat native command without inventing trust',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-thread-hooks-')),calls:unknown[]=[];
 const native={key:'session:pre_tool_use:0:0',currentHash:'sha256:definition',sourcePath:'C:/<session-flags>/config.toml',
  eventName:'preToolUse',handlerType:'command',command:'node task-bound-guard.js',enabled:true,trustStatus:'untrusted'};
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  calls.push({method,params});return {data:[{cwd,hooks:params.threadId?[native]:[],errors:[],warnings:[]}]} as T;
 }};
 const inventory=await readCodexHooks(connection,cwd,'owned-worker-thread');
 assert.equal(inventory.hooks[0]?.handler?.command,native.command,'cwd discovery cannot prove a thread-only guard');
 assert.equal(inventory.needsReview.length,1,'A supplied command never grants native trust');
 assert.deepEqual(calls,[{method:'hooks/list',params:{threadId:'owned-worker-thread'}}]);
});

test('native hook RPC, malformed inventory and loading errors stay pre-inference prerequisites',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-hook-errors-'));
 for(const request of [async()=>{throw Error('Native hook RPC unavailable');},async()=>({data:[]})]){
  await assert.rejects(readCodexHooks({request:request as any},cwd),error=>(error as any).code==='CODEX_HOOK_PREREQUISITE');
 }
 for(const failAfterApproval of [false,true]){
  let approved=0;
  const connection={request:async<T>():Promise<T>=>({data:[{cwd,hooks:[{key:'owned',currentHash:'sha256:'+'a'.repeat(64),sourcePath:'session',source:'sessionFlags',
   eventName:'preToolUse',handlerType:'command',command:'owned',matcher:'.*',timeoutSec:15,async:false,enabled:true,trustStatus:approved?'trusted':'untrusted'}],
   errors:!failAfterApproval||approved?['Native hook failed loading']:[],warnings:[]}]} as T)};
  await assert.rejects(admitCodexMvpHook(connection,cwd,'thread','owned',async()=>{approved++;}),error=>(error as any).code==='CODEX_HOOK_PREREQUISITE');
  assert.equal(approved,failAfterApproval?1:0);
 }
});
