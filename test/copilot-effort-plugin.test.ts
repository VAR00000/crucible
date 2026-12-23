import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copilotEffortPlugin,type EffortPhase} from './live/copilot-effort-plugin.ts';

test('paused source tool denies a revoked grant and descendants before touching the draft',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-paused-source-grant-')),sdk=join(root,'node_modules/@github/copilot-sdk');
 mkdirSync(sdk,{recursive:true});
 writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
 writeFileSync(join(sdk,'extension.mjs'),`
  export async function joinSession(config){
   globalThis.fixtureConfig=config;
   return {sessionId:'owned',rpc:{model:{getCurrent:async()=>({modelId:'${testModel.modelId}',reasoningEffort:'low'})}},getEvents:async()=>[],on:()=>{}};
  }
 `);
 const grant=join(root,'grant.json'),control=join(root,'control.json'),receipt=join(root,'source'),source=join(root,'README.md');
 const baseline='baseline',draft='draft',sha256='a'.repeat(64),claim=JSON.stringify({session:'owned',sha256});
 writeFileSync(source,baseline);
 writeFileSync(grant+'.claimed',claim);
 writeFileSync(control,JSON.stringify({stage:'draft',sha256}));
 const plugin=copilotEffortPlugin(root,'routed',root,root,{session:'owned',grant,ready:join(root,'ready.json'),sourcePause:{control,receipt,baseline,draft}});
 const driver=join(root,'driver.mjs');
 writeFileSync(driver,`
  import assert from 'node:assert/strict';
  import {existsSync,readFileSync,writeFileSync} from 'node:fs';
  await import(${JSON.stringify(pathToFileURL(join(plugin,'com.github.copilot/extensions/effort-probe/extension.mjs')).href)});
  const {hooks,tools}=globalThis.fixtureConfig,tool=tools.find(item=>item.name==='factory_pause_source');
  const invocation={sessionId:'owned',toolCallId:'root'};
  assert.equal((await hooks.onPreToolUse({toolName:'task'})).permissionDecision,'deny');
  assert.equal((await hooks.onPreToolUse({toolName:tool.name,agentId:'child'})).permissionDecision,'deny');
  await assert.rejects(tool.handler({},invocation),/ENOENT/);
  writeFileSync(${JSON.stringify(grant)},'different grant');
  await assert.rejects(tool.handler({},invocation),/grant is inactive/);
  writeFileSync(${JSON.stringify(grant)},${JSON.stringify(claim)});
  await assert.rejects(tool.handler({},{...invocation,agentId:'child'}),/lacks the exact native prompt grant/);
  assert.equal(readFileSync(${JSON.stringify(source)},'utf8'),${JSON.stringify(baseline)});
  assert.equal(existsSync(${JSON.stringify(receipt+'-draft.claim')}),false);
  writeFileSync(${JSON.stringify(control)},JSON.stringify({stage:'reopen',sha256:${JSON.stringify(sha256)}}));
  assert.match(await tool.handler({},invocation),/baseline/);
  await assert.rejects(tool.handler({},invocation),/EEXIST/);
 `);
 execFileSync(process.execPath,[driver],{windowsHide:true,timeout:5000,stdio:'pipe'});
});

for(const [phase,effort,allowed] of [
 ['metadata','high',false],['metadata','low',false],['bootstrap','high',false],['continuation','medium',false],['bootstrap','low',true],['continuation','low',true],
] as const)test(`effort probe ${phase}/${effort} admits inference: ${allowed}`,()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-effort-prompt-')),sdk=join(root,'node_modules/@github/copilot-sdk');mkdirSync(sdk,{recursive:true});
 writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
 writeFileSync(join(sdk,'extension.mjs'),`
  import assert from 'node:assert/strict';import {writeFileSync} from 'node:fs';
  export async function joinSession(config){
   const session={sessionId:'owned',rpc:{model:{getCurrent:async()=>({modelId:'${testModel.modelId}',reasoningEffort:${JSON.stringify(effort)}})}},getEvents:async()=>[],on:()=>()=>{}};
   setImmediate(async()=>{try{
    const result=await config.hooks.onUserPromptSubmitted({}, {sessionId:'owned'});
    assert.equal(result.decision,${JSON.stringify(allowed?undefined:'block')});
    writeFileSync(${JSON.stringify(join(root,'guard-result.json'))},JSON.stringify({result}));
   }catch(error){console.error(String(error));process.exitCode=1;}});
   return session;
  }
 `);
 const plugin=copilotEffortPlugin(root,phase as EffortPhase,root);
 execFileSync(process.execPath,[join(plugin,'com.github.copilot/extensions/effort-probe/extension.mjs')],{windowsHide:true,timeout:5000,stdio:'pipe'});
 const result=JSON.parse(readFileSync(join(root,'guard-result.json'),'utf8'));
 assert.equal(result.result.decision,allowed?undefined:'block');
 const receipt=JSON.parse(readFileSync(join(root,phase+'-prompt-owned.json'),'utf8'));
 assert.equal(receipt.allowed,allowed);if(phase!=='metadata')assert.equal(receipt.choice.reasoningEffort,effort);
});

for(const failure of ['unconnected','rpc','write'] as const)test(`metadata prompt remains blocked when ${failure} is unavailable`,()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-effort-failure-')),sdk=join(root,'node_modules/@github/copilot-sdk');mkdirSync(sdk,{recursive:true});
 writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
 // For write failure the diagnostics root becomes a file after code generation.
 const diagnostics=join(root,'diagnostics');mkdirSync(diagnostics);
 const plugin=copilotEffortPlugin(diagnostics,'metadata',root);
 writeFileSync(join(sdk,'extension.mjs'),`
  import assert from 'node:assert/strict';import {writeFileSync,renameSync} from 'node:fs';
  export async function joinSession(config){
   ${failure==='write'?`renameSync(${JSON.stringify(diagnostics)},${JSON.stringify(diagnostics+'-retained')});writeFileSync(${JSON.stringify(diagnostics)},'unavailable');`:''}
   const guard=await config.hooks.onUserPromptSubmitted({}, {sessionId:'owned'});
   assert.equal(guard.decision,'block');writeFileSync(${JSON.stringify(join(root,'blocked.json'))},JSON.stringify(guard));
   ${failure==='unconnected'?'return await new Promise(()=>{});':`return {sessionId:'owned',rpc:{model:{getCurrent:async()=>{throw Error('RPC unavailable');}}},on:()=>()=>{},getEvents:async()=>[]};`}
  }
 `);
 // The SDK double invokes the hook before joinSession can resolve: a metadata
 // block must not await readiness, native model readback or diagnostics.
 const entry=join(plugin,'com.github.copilot/extensions/effort-probe/extension.mjs');
 const original=readFileSync(entry,'utf8');
 // Move failure also moves the entry; retain a standalone copy before execution.
 writeFileSync(join(root,'extension.mjs'),original);
 try{execFileSync(process.execPath,[join(root,'extension.mjs')],{windowsHide:true,timeout:2000,stdio:'pipe'});}catch(error){
  if(failure!=='unconnected')throw error;
 }
 assert.equal(JSON.parse(readFileSync(join(root,'blocked.json'),'utf8')).decision,'block');
});

test('a failed native model read cannot admit a Low-phase prompt',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-effort-read-failure-')),sdk=join(root,'node_modules/@github/copilot-sdk');mkdirSync(sdk,{recursive:true});
 writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
 writeFileSync(join(sdk,'extension.mjs'),`
  import assert from 'node:assert/strict';import {writeFileSync} from 'node:fs';
  export async function joinSession(config){
   setImmediate(async()=>{const result=await config.hooks.onUserPromptSubmitted({}, {sessionId:'owned'});
    assert.equal(result.decision,'block');writeFileSync(${JSON.stringify(join(root,'blocked.json'))},JSON.stringify(result));});
   return {sessionId:'owned',rpc:{model:{getCurrent:async()=>{throw Error('Native model unavailable');}}},on:()=>()=>{},getEvents:async()=>[]};
  }
 `);
 const plugin=copilotEffortPlugin(root,'continuation',root);
 execFileSync(process.execPath,[join(plugin,'com.github.copilot/extensions/effort-probe/extension.mjs')],{windowsHide:true,timeout:2000,stdio:'pipe'});
 assert.equal(JSON.parse(readFileSync(join(root,'blocked.json'),'utf8')).decision,'block');
});

test('continuation observation tool returns after its bound draft read',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-effort-continuation-tool-')),sdk=join(root,'node_modules/@github/copilot-sdk');mkdirSync(sdk,{recursive:true});
 writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
 writeFileSync(join(root,'draft.txt'),'Retained fixture draft.\n');
 writeFileSync(join(sdk,'extension.mjs'),`
  export async function joinSession(config){
   const session={sessionId:'owned',rpc:{model:{getCurrent:async()=>({modelId:'${testModel.modelId}',reasoningEffort:'low'})}},getEvents:async()=>[],on:()=>()=>{}};
   globalThis.fixtureConfig=config;return session;
  }
 `);
 const plugin=copilotEffortPlugin(root,'continuation',root),entry=join(plugin,'com.github.copilot/extensions/effort-probe/extension.mjs');
 const driver=join(root,'driver.mjs');writeFileSync(driver,`
  import {readFileSync,writeFileSync} from 'node:fs';
  await import(${JSON.stringify(pathToFileURL(entry).href)});
  writeFileSync(${JSON.stringify(join(root,'extension-pid.txt'))},String(process.pid));
  const tool=globalThis.fixtureConfig.tools.find(item=>item.name==='factory_read_startup_observe');
  const result=await tool.handler({}, {sessionId:'owned',toolCallId:'round-trip'});
  if(!String(result).includes('Retained fixture draft.'))throw Error('Continuation tool did not return its controlled read');
  const response=JSON.parse(String(result).slice(String(result).indexOf('{"waiting"')));
  if(response.waiting?.kind!=='external'||!response.waiting?.evidence?.[0]?.includes('Retained fixture draft.'))
   throw Error('Controlled read must supply the actual outer waiting envelope');
 `);
 execFileSync(process.execPath,[driver],{windowsHide:true,timeout:5000,stdio:'pipe'});
 const observed=JSON.parse(readFileSync(join(root,'continuation-observed-owned.json'),'utf8'));
 assert.equal(observed.draft,'Retained fixture draft.\n');assert.equal(observed.toolCallId,'round-trip');
 const pid=readFileSync(join(root,'extension-pid.txt'),'utf8');
 const loaded=JSON.parse(readFileSync(join(root,'continuation-loaded-'+pid+'.json'),'utf8'));
 const digest=(file:string)=>createHash('sha256').update(readFileSync(file)).digest('hex');
 assert.equal(loaded.moduleSha256,digest(join(plugin,'com.github.copilot/extensions/effort-probe/extension.mjs')));
 assert.equal(loaded.manifestSha256,digest(join(plugin,'plugin.json')));
});

test('metadata polling preserves the initial choice and records fresh native readback',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-effort-readback-')),sdk=join(root,'node_modules/@github/copilot-sdk');mkdirSync(sdk,{recursive:true});
 writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
 writeFileSync(join(sdk,'extension.mjs'),`
  let reads=0;
  export async function joinSession(){return {sessionId:'owned',rpc:{model:{getCurrent:async()=>({modelId:'${testModel.modelId}',reasoningEffort:++reads===1?'low':'high'})}},getEvents:async()=>[],on:()=>()=>{}};}
 `);
 const plugin=copilotEffortPlugin(root,'metadata',root),entry=join(plugin,'com.github.copilot/extensions/effort-probe/extension.mjs');
 const driver=join(root,'observe.mjs');writeFileSync(driver,`await import(${JSON.stringify(pathToFileURL(entry).href)});await new Promise(resolve=>setTimeout(resolve,750));`);
 execFileSync(process.execPath,[driver],{windowsHide:true,timeout:5000,stdio:'pipe'});
 const initial=JSON.parse(readFileSync(join(root,'metadata-joined-owned.json'),'utf8'));
 const actual=JSON.parse(readFileSync(join(root,'metadata-choice-owned.json'),'utf8'));
 const observations=readFileSync(join(root,'metadata-choice-observations-owned.jsonl'),'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
 assert.equal(initial.choice.reasoningEffort,'low');assert.equal(actual.choice.reasoningEffort,'high');
 assert.ok(observations.length>=1);for(const item of observations){assert.equal(item.session,'owned');assert.equal(item.pid,initial.pid);assert.equal(item.identity,initial.identity);assert.equal(item.choice.reasoningEffort,'high');}
});
