import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {assertCompletedCopilotSelection} from './live/copilot-foreground-policy.ts';
import type {BackendSelection} from '../src/agents/backend-config.ts';

test('completed-report foreground rejects an unqualified tuple or executable before native startup',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-foreground-policy-')),executable=join(root,'qualified.exe'),foreign=join(root,'foreign.exe');
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 writeFileSync(executable,'qualified');writeFileSync(foreign,'foreign');
 const policy={executable,policyRoot:root},binding={cli:'copilot',model:testModel.modelId,reasoning:'low'} as const;
 const selection:BackendSelection={configuration:{version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},
  commands:{copilot:{executable,args:['--no-auto-update','--plugin-dir',join(root,'test-model-policy')]}}};
 assertCompletedCopilotSelection(selection,policy);
 const changed=structuredClone(selection);changed.configuration!.roles.orchestrator={cli:'copilot',model:'gpt-6.1-sol',reasoning:'high'};
 assert.throws(()=>assertCompletedCopilotSelection(changed,policy));
 const replaced=structuredClone(selection);replaced.commands.copilot!.executable=foreign;
 assert.throws(()=>assertCompletedCopilotSelection(replaced,policy));
 const missing=structuredClone(selection);delete missing.configuration;
 assert.throws(()=>assertCompletedCopilotSelection(missing,policy));
});
