import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import type {BackendSelection} from '../../src/agents/backend-config.ts';
import type {CopilotTestPolicy} from './copilot-test-policy.ts';

export function assertCompletedCopilotSelection(selection:BackendSelection|undefined,policy:Pick<CopilotTestPolicy,'executable'|'policyRoot'>){
 assert.equal(selection?.configuration?.version,1);
 assert.deepEqual(Object.keys(selection.configuration.roles).sort(),['developer','orchestrator','verifier']);
 for(const binding of Object.values(selection.configuration.roles))assert.deepEqual(binding,{cli:'copilot',model:testModel.modelId,reasoning:'low'});
 assert.deepEqual(selection?.commands.copilot?.args,['--no-auto-update','--plugin-dir',join(policy.policyRoot,'test-model-policy')]);
 const canonical=(path:string)=>{const actual=realpathSync.native(path);return process.platform==='win32'?actual.toLowerCase():actual;};
 assert.equal(canonical(selection.commands.copilot!.executable),canonical(policy.executable));
}
