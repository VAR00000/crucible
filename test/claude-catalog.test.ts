import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {claudeCatalogFrom,CLAUDE_MODELS} from '../src/agents/claude-catalog.ts';
import {collectClaudeCatalog} from '../src/agents/claude-catalog.ts';
import {validateBackendModels,validateBackendStartup,type BackendCatalog} from '../src/agents/backend-preflight.ts';
import type {BackendConfiguration} from '../src/agents/backend-config.ts';

test('the Claude catalog is inference-free metadata: version, login state and the pinned model list',()=>{
 const catalog=claudeCatalogFrom('2.1.332 (Claude Code)\n',JSON.stringify({loggedIn:true,authMethod:'claude.ai'}));
 assert.equal(catalog.cli,'claude');assert.equal(catalog.version,'2.1.332');assert.equal(catalog.authenticated,true);
 const ids=(version:string)=>claudeCatalogFrom(version+' (Claude Code)','{"loggedIn":true}').models.map(model=>model.id);
 const all=CLAUDE_MODELS.map(model=>model.id);
 for(const version of ['2.1.354','2.2.0','3.0.0'])assert.deepEqual(ids(version),all,version);
 // Claude Code before 2.1.354 does not have the 5.6 models, so setup falls back to 5.5 there.
 for(const version of ['2.1.332','2.1.353','2.0.400'])assert.deepEqual(ids(version),all.filter(id=>!id.endsWith('-5-6')),version);
 assert.ok(catalog.models.some(model=>model.id==='claude-haiku-5-5'&&model.reasoning.includes('low')));
 const signedOut=claudeCatalogFrom('2.1.332 (Claude Code)',JSON.stringify({loggedIn:false}));
 assert.equal(signedOut.authenticated,false);assert.deepEqual(signedOut.models,[]);
 for(const [version,auth] of [['Claude Code','{"loggedIn":true}'],['2.1.332 (Claude Code)','{"loggedIn":"yes"}'],['2.1.332 (Claude Code)','not json']])
  assert.throws(()=>claudeCatalogFrom(version!,auth!),/Invalid Claude/);
});

test('catalog collection runs only the version and auth status commands of the selected executable',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-claude-catalog-')),log=join(directory,'calls.log'),script=join(directory,'fake-claude.mjs');
 writeFileSync(script,`import {appendFileSync} from 'node:fs';const args=process.argv.slice(2);appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+String.fromCharCode(10));
  if(args[0]==='--version')console.log('2.1.332 (Claude Code)');else if(args.join(' ')==='auth status --json')console.log(JSON.stringify({loggedIn:true}));else process.exit(9);`);
 const catalog=await collectClaudeCatalog({executable:process.execPath,args:[script]},10_000);
 assert.equal(catalog.authenticated,true);
 const {readFileSync}=await import('node:fs');
 assert.deepEqual(readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line)),[['--version'],['auth','status','--json']]);
});

test('Claude is accepted for every role and invalid Claude selections fail before any cutover',()=>{
 const claude:BackendCatalog={cli:'claude',version:'2.1.332',authenticated:true,models:CLAUDE_MODELS};
 const copilot:BackendCatalog={cli:'copilot',version:'1.0.105',authenticated:true,models:[{id:testModel.modelId,reasoning:['low'],enabled:true}]};
 const workers:BackendConfiguration={version:1,roles:{orchestrator:{cli:'copilot',model:testModel.modelId,reasoning:'low'},
  developer:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'},verifier:{cli:'claude',model:'opus',reasoning:'max'}}};
 validateBackendStartup(workers,[copilot,claude],process.cwd());
 assert.throws(()=>validateBackendModels({...workers,roles:{...workers.roles,developer:{cli:'claude',model:testModel.modelId,reasoning:'low'}}},[copilot,claude]),
  error=>error instanceof Error&&error.message.includes(`claude model ${testModel.modelId} is unavailable`));
 assert.throws(()=>validateBackendModels({...workers,roles:{...workers.roles,developer:{cli:'claude',model:'opus',reasoning:'extreme'}}},[copilot,claude]),/does not support reasoning extreme/);
 assert.throws(()=>validateBackendModels({...workers,roles:{...workers.roles,developer:{cli:'claude',model:'opus',reasoning:'low'}}},[copilot,{...claude,authenticated:false,models:[]}]),/authentication is unavailable/);
 validateBackendModels({...workers,roles:{...workers.roles,orchestrator:{cli:'claude',model:'opus',reasoning:'low'}}},[copilot,claude]);
 validateBackendModels({version:1,roles:{orchestrator:workers.roles.developer,developer:workers.roles.developer,verifier:workers.roles.verifier}},[claude]);
});

test('Claude catalog rejects a failed login probe even if stdout claims success',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-claude-auth-')),script=join(directory,'probe.mjs');
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 writeFileSync(script,`if(process.argv[3]==='--version')console.log('2.1.332 (Claude Code)');
   else {console.log(JSON.stringify({loggedIn:process.argv[2]==='true'}));process.exitCode=1;}`);
 const command=(loggedIn:boolean)=>({executable:process.execPath,args:[script,String(loggedIn)]});
 await assert.rejects(collectClaudeCatalog(command(true),10_000),/Claude authentication status command failed/);
 assert.equal((await collectClaudeCatalog(command(false),10_000)).authenticated,false);
 const silent=join(directory,'silent.mjs');
 writeFileSync(silent,`if(process.argv[2]==='--version')console.log('2.1.332 (Claude Code)');else {console.error('status unavailable');process.exitCode=3;}`);
 await assert.rejects(collectClaudeCatalog({executable:process.execPath,args:[silent]},10_000),
  (error:Error)=>/Claude authentication status command failed/.test(error.message)&&/status unavailable/.test(String((error.cause as {stderr?:string})?.stderr)));
});
