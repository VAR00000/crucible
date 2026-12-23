import {testModel} from '../../src/install/test-model.ts';
/** Test-only native model policy; never rewrites normal factory model preferences. */
import type {CodexConnection} from '../../src/agents/codex-connection.ts';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import type {Invocation} from '../../src/agents/herdr.ts';
import type {CliCommand} from '../../src/platform/cli-runtime.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {assertQualifiedBackendVersion} from '../../src/agents/backend-preflight.ts';

export async function probeNativeTestPolicy(cwd:string,command:CliCommand,catalog:string,withoutDelegation=false,env=process.env):Promise<void>{
 assert.deepEqual(command.args,nativeTestPolicyArgs(catalog,withoutDelegation),'Native preflight must inspect the retained guarded command');
 const version=await promisify(execFile)(command.executable,[...command.args,'--version'],{env,windowsHide:true,timeout:15_000});
 assertQualifiedBackendVersion('codex',version.stdout.trim().replace(/^codex-cli /,''));
 await promisify(execFile)(process.execPath,[fileURLToPath(new URL('./codex-transport.mjs',import.meta.url)),
  '--test-policy',catalog,'--policy-cwd',cwd,'--executable',command.executable,...(withoutDelegation?['--require-no-delegation']:[])],
  {cwd:fileURLToPath(new URL('../../',import.meta.url)),env,windowsHide:true,timeout:30_000});
}

export function nativeTestPolicyArgs(catalog:string,withoutDelegation=false):string[]{
 return ['-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c',`agents.default_subagent_reasoning_effort="${testModel.reasoningEffort}"`,
  '-c','model_catalog_json='+JSON.stringify(catalog),...(withoutDelegation?['-c','features.multi_agent=false']:[])];
}

export function writeNativeTestPolicy(directory:string):{catalog:string;sha256:string;args:string[]}{
 const cache=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'models_cache.json');
 const contents=JSON.stringify(restrictTestCatalog(JSON.parse(readFileSync(cache,'utf8'))));
 const sha256=createHash('sha256').update(contents).digest('hex'),catalog=resolve(directory,'test-models-'+sha256+'.json');
 writeFileSync(catalog,contents,{flag:'wx'});
 return {catalog,sha256,args:nativeTestPolicyArgs(catalog)};
}

export async function guardNativeTestLaunch<T>(invocation:Invocation,policy:{catalog:string;sha256:string},
 probe:(cwd:string,command:CliCommand,catalog:string)=>Promise<void>,launch:()=>Promise<T>):Promise<T>{
 const validate=()=>{
  assert.deepEqual(invocation.backend,{cli:'codex',model:testModel.modelId,reasoning:testModel.reasoningEffort},'Test invocation must explicitly select test model/Low');
  assert.ok(invocation.backendCommand,'Test invocation must retain its native command');
  assert.deepEqual(invocation.backendCommand.args,nativeTestPolicyArgs(policy.catalog),'Test invocation must retain the guarded native command');
  assert.equal(createHash('sha256').update(readFileSync(policy.catalog)).digest('hex'),policy.sha256,'Native test catalog changed before launch');
 };
 validate();const before=JSON.stringify(invocation);
 await probe(invocation.cwd,structuredClone(invocation.backendCommand!),policy.catalog);
 validate();assert.equal(JSON.stringify(invocation),before,'Test invocation changed during native preflight');
 return launch();
}

export async function guardNativeTestInvocation<T>(invocation:Invocation,policy:{catalog:string;sha256:string},
 probe:(cwd:string,command:CliCommand,catalog:string)=>Promise<void>,launch:()=>Promise<T>,authorizeModelFree?:()=>void):Promise<T>{
 if(invocation.backend)return guardNativeTestLaunch(invocation,policy,probe,launch);
 assert.ok(!invocation.nativeCopilot&&!invocation.agent&&!invocation.backendCommand,'Model-backed test invocation lacks a configured binding');
 assert.ok(authorizeModelFree,'Unbound invocation is not a configured model-free check or quality command');
 authorizeModelFree();
 return launch();
}
export function restrictTestCatalog(cache:unknown):{models:Record<string,unknown>[]} {
 if(!cache||typeof cache!=='object'||!('models' in cache)||!Array.isArray(cache.models))throw Error('Native test model cache is unavailable');
 const matches=cache.models.filter(model=>model?.slug===testModel.modelId);
 if(matches.length!==1)throw Error(`Native test model cache must contain exactly one ${testModel.modelId} entry`);
 const model=structuredClone(matches[0]) as Record<string,unknown>;
 const efforts=model.supported_reasoning_levels;
 if(!Array.isArray(efforts))throw Error(`Native ${testModel.modelId} reasoning metadata is unavailable`);
 const allowedEfforts=efforts.filter(effort=>effort?.effort===testModel.reasoningEffort);
 if(allowedEfforts.length!==1)throw Error(`Native ${testModel.modelId} must explicitly support low reasoning`);
 model.supported_reasoning_levels=allowedEfforts;model.default_reasoning_level=testModel.reasoningEffort;
 return {models:[model]};
}

export async function verifyNativeTestPolicy(connection:Pick<CodexConnection,'request'>,cwd:string,catalogPath:string,withoutDelegation=false):Promise<void>{
 const {config}=await connection.request<{config:{model_catalog_json?:string;agents?:Record<string,unknown>;features?:Record<string,unknown>}}>('config/read',{cwd,includeLayers:false});
 if(withoutDelegation)assert.equal(config.features?.multi_agent,false,'The native continuation must disable delegation');
 assert.equal(typeof config.model_catalog_json,'string','Native test catalog must be effective');
 const canonical=(path:string)=>resolve(path.replace(/^\\\\\?\\/,''));
 assert.equal(canonical(config.model_catalog_json!),canonical(catalogPath),'Native test catalog selection changed');
 const agents=config.agents??{};
 assert.equal(agents.default_subagent_model,testModel.modelId,'Native test child model default changed');
 assert.equal(agents.default_subagent_reasoning_effort,testModel.reasoningEffort,'Native test child reasoning default changed');
 for(const [name,role] of Object.entries(agents)){
  if(role&&typeof role==='object'&&'config_file' in role&&role.config_file!=null)
   throw Error(`Custom native agent role ${name} requires separate test model-policy qualification; its file was preserved`);
 }
 const catalog=await connection.request<{data:{model:string;supportedReasoningEfforts:{reasoningEffort:string}[]}[];nextCursor?:string|null}>('model/list',{limit:100,includeHidden:true});
 assert.ok(!catalog.nextCursor,'Native test catalog must not contain additional pages');
 assert.equal(catalog.data.length,1,'Native test catalog must contain only the test model');
 assert.equal(catalog.data[0]?.model,testModel.modelId);
 assert.deepEqual(catalog.data[0]?.supportedReasoningEfforts.map(effort=>effort.reasoningEffort),[testModel.reasoningEffort],'Native test reasoning catalog must contain only Low');
}
