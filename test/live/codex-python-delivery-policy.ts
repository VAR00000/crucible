import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync} from 'node:fs';
import type {CliCommand} from '../../src/platform/cli-runtime.ts';

export interface CodexBindingReceipt {
 executable:string;version:string;expectedSha256:string;observedSha256:string;
}
export interface CodexExecutionBinding {
 executable:string;sha256:string;version:string;args:string[];
}
export interface FixtureSourceBinding {
 store:string;job:string;project:string;repository:string;workspace:string;branch:string;candidate:string;base:string;policy:string;target:string;targetCommit:string;
}
export function assertFixtureSourceBinding(expected:FixtureSourceBinding,observed:FixtureSourceBinding):true{
 for(const key of ['store','repository','workspace'] as const)
  assert.equal(realpathSync.native(observed[key]),realpathSync.native(expected[key]),`Fresh fixture ${key} changed`);
 for(const key of ['job','project','branch','candidate','base','policy','target','targetCommit'] as const)
  assert.equal(observed[key],expected[key],`Fresh fixture source ${key} changed`);
 return true;
}

export function codexReceiptForProvider<T>(provider:'codex'|'copilot',read:()=>T):T|undefined{
 return provider==='codex'?read():undefined;
}

export function createCodexExecutionBinding(receipt:CodexBindingReceipt,executable:string,args:string[]):CodexExecutionBinding{
 const selected=realpathSync.native(executable),recorded=realpathSync.native(receipt.executable);
 assert.equal(recorded,selected,'Qualified Codex receipt executable does not match the selected executable');
 const sha256=createHash('sha256').update(readFileSync(selected)).digest('hex');
 assert.equal(sha256,receipt.expectedSha256,'Selected Codex executable hash does not match the qualified receipt');
 assert.equal(sha256,receipt.observedSha256,'Selected Codex executable hash does not match the receipt observation');
 assert.equal(receipt.version,'codex-cli 0.166.0','Qualified Codex receipt has an unsupported version');
 return {executable:selected,sha256,version:receipt.version,args:[...args]};
}

export function assertCodexExecutionBinding(binding:CodexExecutionBinding,selected:CliCommand,
 invocation?:{executable:string;args:string[];backend?:{cli:string};nativeCopilot?:boolean;agent?:unknown;backendCommand?:CliCommand},
 authorizeModelFree?:()=>void):true{
 const canonical=(path:string)=>realpathSync.native(path);
 const assertCommand=(command:CliCommand,label:string)=>{
  assert.equal(canonical(command.executable),binding.executable,`${label} Codex executable changed`);
  assert.deepEqual(command.args,binding.args,`${label} Codex arguments changed`);
 };
 const actualHash=createHash('sha256').update(readFileSync(binding.executable)).digest('hex');
 assert.equal(actualHash,binding.sha256,'Bound Codex executable bytes changed');
 assertCommand(selected,'Selected');
 if(invocation){
  if(invocation.backend){
   assert.equal(invocation.backend.cli,'codex','Configured model invocation changed provider');
   assert.equal(canonical(invocation.executable),binding.executable,'Invoked Codex executable changed');
   assert.deepEqual(invocation.args,binding.args,'Invoked Codex arguments changed');
   assert.ok(invocation.backendCommand,'Codex invocation lost its bound native command');
   assertCommand(invocation.backendCommand,'Invocation');
  }else{
   assert.ok(!invocation.nativeCopilot&&!invocation.agent&&!invocation.backendCommand,'Unbound agent invocation cannot use the model-free path');
   assert.ok(authorizeModelFree,'Model-free invocation must match an explicitly configured project command');
   authorizeModelFree();
  }
 }
 return true;
}

export function assertConfiguredModelFreeCommand(invocation:{executable:string;args:string[];backend?:unknown;nativeCopilot?:boolean;agent?:unknown;backendCommand?:unknown},
 expected:CliCommand):true{
 assert.ok(!invocation.backend&&!invocation.nativeCopilot&&!invocation.agent&&!invocation.backendCommand,
  'A model-free project command cannot carry an unbound model or agent');
 assert.equal(realpathSync.native(invocation.executable),realpathSync.native(expected.executable),'Model-free executable is not configured by the project');
 assert.deepEqual(invocation.args,expected.args,'Model-free arguments differ from the configured project command');
 return true;
}
