import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {applyBackendRebind,backendRebind,effectiveProvider,readBackendRebind,recordBackendRebind} from '../src/agents/backend-rebind.ts';
import type {BackendSelection} from '../src/agents/backend-config.ts';
import type {Invocation} from '../src/agents/herdr.ts';

const claude:BackendSelection={configuration:{version:1,roles:{
 orchestrator:{cli:'claude',model:'claude-opus-5-5',reasoning:'medium'},
 developer:{cli:'claude',model:'claude-opus-5-5',reasoning:'high'},
 verifier:{cli:'claude',model:'claude-sonnet-5-5',reasoning:'high'}}},
 commands:{claude:{executable:'C:/claude.exe',args:[]}}};

function codexRole(role:'developer'|'verifier',extra:Partial<Invocation>={}):Invocation{
 return {id:randomUUID(),directory:mkdtempSync(join(tmpdir(),'hf-rebind-')),cwd:'C:/work',executable:'C:/codex.exe',args:['--yolo'],stdin:'BRIEF',
  backend:{cli:'codex',model:testModel.modelId,reasoning:'medium'},backendCommand:{executable:'C:/codex.exe',args:['--yolo']},
  agent:{role,name:role},...extra} as Invocation;
}

test('a goal worker keeps its admitted binding even before its first process launch',t=>{
 const spec=codexRole('developer',{backendAdmitted:true});
 t.after(()=>rmSync(spec.directory,{recursive:true,force:true}));
 assert.equal(recordBackendRebind(spec,claude),undefined);
 assert.deepEqual(applyBackendRebind(spec).backend,spec.backend);
});

test('captured Codex work is rebound to the selected Claude role without changing its brief or retained manifest',()=>{
 for(const role of ['developer','verifier'] as const){
  const spec=codexRole(role,{nativeResume:{provider:'codex',session:'s',path:'p',invocation:'i',directory:'d',required:true}});
  const manifest=JSON.stringify(spec);
  const rebind=recordBackendRebind(spec,claude)!;
  assert.deepEqual(rebind.backend,claude.configuration!.roles[role]);
  assert.deepEqual(rebind.from,{cli:'codex',model:testModel.modelId,reasoning:'medium'});
  const launched=applyBackendRebind(spec);
  assert.equal(launched.executable,'C:/claude.exe');assert.equal(launched.stdin,'BRIEF');assert.equal(launched.id,spec.id);
  assert.deepEqual(launched.args,['--model',rebind.backend.model,'--effort','high','--permission-mode','bypassPermissions']);
  assert.equal(launched.nativeResume,undefined,'a Codex rollout cannot resume as a Claude session');
  assert.equal(JSON.stringify(spec),manifest,'identity fences keep comparing the scheduled spec');
  assert.equal(effectiveProvider(spec),'claude');
 }
});

test('intake turns rebind as the Orchestrator; plain commands and matching captures are untouched',()=>{
 const turn=codexRole('developer');delete turn.agent;
 assert.equal(backendRebind(turn,claude)?.role,'orchestrator');
 const check={id:randomUUID(),directory:mkdtempSync(join(tmpdir(),'hf-rebind-')),cwd:'C:/work',executable:'node.exe',args:['test']} as Invocation;
 assert.equal(recordBackendRebind(check,claude),undefined);assert.equal(effectiveProvider(check),undefined);
 const current={...codexRole('developer'),backend:claude.configuration!.roles.developer,backendCommand:claude.commands.claude!,executable:'C:/claude.exe'};
 assert.equal(backendRebind(current,claude),undefined);
 assert.equal(backendRebind(codexRole('developer'),undefined),undefined,'no selection means no rebinding');
});

test('a launched invocation keeps the binding it started with and Claude resume survives within Claude',()=>{
 const spec=codexRole('developer');
 recordBackendRebind(spec,claude);
 writeFileSync(join(spec.directory,'started.json'),'{}');
 const other:BackendSelection={...claude,configuration:{version:1,roles:{...claude.configuration!.roles,developer:{cli:'claude',model:'haiku',reasoning:'low'}}}};
 assert.equal(recordBackendRebind(spec,other)?.backend.model,'claude-opus-5-5');
 const resume={provider:'claude' as const,session:randomUUID(),path:'p',invocation:'i',directory:'d'};
 assert.deepEqual(applyBackendRebind({...spec,nativeResume:resume}).nativeResume,resume);
 assert.equal(applyBackendRebind({...spec,nativeResume:{...resume,provider:'codex' as const}}).nativeResume,undefined,'a session of another CLI is not resumed');
 const foreign={...codexRole('developer'),directory:spec.directory};
 assert.throws(()=>readBackendRebind(foreign),/does not belong/);
 assert.ok(existsSync(join(spec.directory,'backend-rebind.json')));
});

test('the active launch rebinds only invocations of its own repository',async()=>{
 const {execFileSync}=await import('node:child_process');
 const {FactoryStore}=await import('../src/store.ts');
 const activities:string='../src/temporal/activities.mjs';
 const {currentBackendSelection}=await import(activities) as {currentBackendSelection:(invocation:{cwd:string})=>Promise<BackendSelection|undefined>};
 const root=mkdtempSync(join(tmpdir(),'hf-rebind-scope-')),repos=['active','other'].map(name=>join(root,name));
 for(const repo of repos){execFileSync('git',['init','-q','-b','main',repo],{windowsHide:true});}
 const store=new FactoryStore(join(root,'factory.sqlite'));
 try{
  const request=store.requestSelection({id:'active',repo:repos[0]!,target:'main',checks:[]},claude);store.completeSelection(request.revision,'active');
  store.registerProject({id:'other',repo:repos[1]!,target:'main',checks:[]});
 }finally{store.close();}
 const saved=process.env.HERDR_TEMPORAL_FACTORY_STATE;process.env.HERDR_TEMPORAL_FACTORY_STATE=root;
 try{
  assert.deepEqual(await currentBackendSelection({cwd:repos[0]!}),claude);
  assert.equal(await currentBackendSelection({cwd:repos[1]!}),undefined,'a Codex goal of another project keeps its own backend');
 }finally{if(saved===undefined)delete process.env.HERDR_TEMPORAL_FACTORY_STATE;else process.env.HERDR_TEMPORAL_FACTORY_STATE=saved;}
});

test('rebinding keeps the permissions the work was admitted with, in both directions, and the dashboard shows what launched',async()=>{
 const codex=(args:string[]):BackendSelection=>({configuration:{version:1,roles:{
  orchestrator:{cli:'codex',model:testModel.modelId,reasoning:'medium'},developer:{cli:'codex',model:testModel.modelId,reasoning:'medium'},verifier:{cli:'codex',model:testModel.modelId,reasoning:'medium'}}},
  commands:{codex:{executable:'C:/new/codex.exe',args}}});
 const {launchedMode}=await import('../src/dashboard/dashboard-data.ts');
 // submit --no-yolo while the active selection is elevated: the new executable, never --yolo.
 const sandboxed=codexRole('developer',{args:[],backendCommand:{executable:'C:/codex.exe',args:[],network:['pypi.org'],approvalWaitMinutes:10}});
 const lowered=recordBackendRebind(sandboxed,codex(['--yolo']))!;
 assert.deepEqual([lowered.executable,lowered.args],['C:/new/codex.exe',[]]);
 assert.deepEqual([lowered.backendCommand.network,lowered.backendCommand.approvalWaitMinutes],[['pypi.org'],10]);
 writeFileSync(join(sandboxed.directory,'invocation.json'),JSON.stringify(sandboxed));
 assert.equal(launchedMode(sandboxed.directory),'sandboxed');
 // An elevated capture stays elevated under a sandboxed selection.
 const elevated=codexRole('developer');
 assert.deepEqual(recordBackendRebind(elevated,codex([]))!.args,['--yolo']);
 writeFileSync(join(elevated.directory,'invocation.json'),JSON.stringify(elevated));
 assert.equal(launchedMode(elevated.directory),'yolo');
 // Only the permission flag differing is no rebinding at all.
 assert.equal(backendRebind({...elevated,executable:'C:/new/codex.exe',backendCommand:{executable:'C:/new/codex.exe',args:['--yolo']}},codex([])),undefined);
});
