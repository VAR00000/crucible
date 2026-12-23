import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,realpathSync} from 'node:fs';
import {join,dirname,isAbsolute,resolve,win32} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {QUALIFIED_BACKEND_VERSIONS} from '../../src/agents/backend-preflight.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {publicPolicyDigest} from './public-provider-policy.ts';
import {assertCopilotSettingsPreserved,type CopilotSettingsSnapshot} from './copilot-settings.ts';
import type {Invocation} from '../../src/agents/herdr.ts';
import {isNativeSessionUuid} from '../../src/agents/native-model.ts';
import {assertTestLaunch,assertTestModelTree} from './model-policy.ts';

export interface CopilotTestPolicy {
 executable:string;sha256:string;home:string;app:string;policyRoot:string;
 files:{path:string;sha256:string}[];userSettings:CopilotSettingsSnapshot;
}
const json=(file:string)=>JSON.parse(readFileSync(file,'utf8'));

/** Native configuration/readback only: no prompt or delegate is submitted. */
export async function prepareCopilotTestPolicy(executable:string,env?:NodeJS.ProcessEnv,proofParent?:string):Promise<CopilotTestPolicy>{
 assert.ok(isAbsolute(executable),'Supply the absolute pinned qualified Copilot executable');
 const result=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('./native-delegate-policy.mjs',import.meta.url)),
  '--installed','--explicit-policy','--isolated-appdata','--factory-permissions','--copilot-executable',executable,
  ...(proofParent?['--proof-parent',proofParent]:[])],{env,windowsHide:true,maxBuffer:1024*1024});
 const proofFile=result.stdout.split(/\r?\n/).find(line=>line.startsWith('PROOF '))?.slice(6);
 assert.ok(proofFile,'Native Copilot policy did not publish a completed proof');
 return readCopilotTestPolicy(executable,proofFile);
}

/** Read a completed metadata proof. Only use a fresh preparation for tests that submit prompts. */
export function readCopilotTestPolicy(executable:string,proofFile:string):CopilotTestPolicy{
 assert.ok(isAbsolute(executable)&&isAbsolute(proofFile),'Supply the absolute executable and native Copilot proof paths');
 const proof=json(proofFile),policyRoot=dirname(proofFile),home=join(policyRoot,'home'),app=proof.isolatedAppData;
 assert.equal(app,join(policyRoot,'appdata'));assert.equal(proof.executable,executable);
 assert.equal(proof.version,QUALIFIED_BACKEND_VERSIONS.copilot);assert.equal(proof.permissionProfile,'accepted-factory');
 assert.equal(proof.installed,true);assert.equal(proof.explicitPolicy,true);assert.equal(proof.terminalRemoved,true);assert.equal(proof.kernelJobAbsent,true);assert.deepEqual(proof.tasks,[]);
 assert.ok(proof.rootSelections?.length);for(const tuple of proof.rootSelections)assert.deepEqual(tuple,{model:testModel.modelId,reasoning:testModel.reasoningEffort});
 const agents=Object.values(proof.settings.subagents.agents) as Record<string,unknown>[];assert.ok(agents.length);
 for(const agent of agents)assert.ok(agent.model===testModel.modelId&&agent.modelPolicy==='required'&&agent.effortLevel===testModel.reasoningEffort);
 assert.ok(proof.eventTypes.every((type:string)=>!['assistant.message','assistant.turn_start','subagent.started'].includes(type)));
 const owner=json(join(policyRoot,'owner.json'));assert.notEqual(processIdentity(owner.pid),owner.identity);assert.equal(inspectWorkerJob(owner.job),-1);
 const installed=join(home,'installed-plugins/_direct/test-model-policy'),plugin=join(policyRoot,'test-model-policy');
 const files=[proofFile,join(plugin,'plugin.json'),join(plugin,'com.github.copilot/extensions/test-model-policy/extension.mjs'),
  join(installed,'plugin.json'),join(installed,'com.github.copilot/extensions/test-model-policy/extension.mjs'),
  fileURLToPath(new URL('../../src/install/test-model.ts',import.meta.url)),fileURLToPath(new URL('./model-policy.ts',import.meta.url)),fileURLToPath(new URL('./copilot-settings.ts',import.meta.url)),fileURLToPath(import.meta.url)]
  .map(path=>({path,sha256:publicPolicyDigest(path)}));
 const policy={executable,sha256:proof.executableHash,home,app,policyRoot,files,userSettings:json(join(policyRoot,'baseline.json')).userSettings};
 assertCopilotTestPolicy(policy);return policy;
}

export function assertCopilotTestPolicy(policy:CopilotTestPolicy){
 assert.equal(publicPolicyDigest(policy.executable),policy.sha256,'Pinned Copilot executable changed');
 for(const file of policy.files)assert.equal(publicPolicyDigest(file.path),file.sha256,'Copilot test policy changed');
 assertCopilotSettingsPreserved(policy.userSettings);
 const settings=json(join(policy.home,'settings.json'));
 for(const [name,enabled] of Object.entries(settings.enabledPlugins??{}))if(name.includes('test-model-policy'))assert.notEqual(enabled,false,'Copilot test policy is disabled');
}

/** Assert the policy binding of a prepared Copilot role. */
export function assertCopilotRoleLaunchPolicy(invocation:Invocation,policy:CopilotTestPolicy,environment=process.env):void{
 const canonical=(path:string)=>win32.toNamespacedPath(realpathSync.native(path)).toLowerCase();
 const prefix=['--no-auto-update','--plugin-dir',join(policy.policyRoot,'test-model-policy')];
 assertCopilotTestPolicy(policy);
 assert.equal(invocation.nativeCopilot,true);
 assert.deepEqual(invocation.backend,{cli:'copilot',model:testModel.modelId,reasoning:testModel.reasoningEffort});
 assert.equal(canonical(invocation.executable),canonical(policy.executable));
 assert.ok(invocation.backendCommand);
 assert.equal(canonical(invocation.backendCommand.executable),canonical(policy.executable));
 assert.deepEqual(invocation.backendCommand.args,prefix);
 assert.deepEqual(invocation.args.slice(0,prefix.length),prefix);
 assert.ok(!invocation.args.slice(prefix.length).some(arg=>/^(--plugin-dir|--session-id|--resume)(=|$)|^(--model|--reasoning-effort)=/.test(arg)),
  'Additional native provider policy or session arguments are unsupported');
 assertTestLaunch(invocation.args);
 assert.ok(isNativeSessionUuid(invocation.id),'Native Copilot invocation requires a UUID');
 assert.equal(canonical(environment.COPILOT_HOME??''),canonical(policy.home),'Native Copilot policy home changed');
 assert.equal(canonical(environment.LOCALAPPDATA??''),canonical(policy.app),'Native Copilot policy appdata changed');
 if(invocation.nativeResume){
  const {provider,session,path}=invocation.nativeResume;
  assert.equal(provider,'copilot');assert.ok(isNativeSessionUuid(session));
  assert.equal(canonical(path),canonical(join(policy.home,'session-state',session,'events.jsonl')),'Native Copilot resume escaped its policy home');
 }
}

/** Audit available native checkpoints during execution, before another role can start. */
export function assertCopilotInvocationPolicy(directory:string,policy:CopilotTestPolicy):void{
 const file=join(directory,'native-checkpoint.json');if(!existsSync(file))return;
 const checkpoint=json(file),invocation=json(join(directory,'invocation.json'));
 assert.equal(checkpoint.session,invocation.nativeResume?.session??invocation.id,'Native test session identity changed');
 const expectedPath=resolve(policy.home,'session-state',checkpoint.session,'events.jsonl');
 assert.equal(existsSync(expectedPath),true,'Actual worker bypassed the isolated Copilot policy home');
 const actual=win32.toNamespacedPath(realpathSync.native(checkpoint.path)).toLowerCase();
 const expected=win32.toNamespacedPath(realpathSync.native(expectedPath)).toLowerCase();
 assert.equal(actual===expected,true,'Actual worker bypassed the isolated Copilot policy home');
 assertTestModelTree(directory,true);
}
