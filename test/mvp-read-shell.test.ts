import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {ReadScope,ReadScopeError} from '../src/guard/mvp-read-scope.ts';
import {checkShellRead} from '../src/guard/mvp-read-shell.ts';

test('shell file readers use the installed layout and exact predecessor entry points',()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-read-shell-'));
 const scope=new ReadScope(cwd,cwd);
 const installed=(resource:string)=>fileURLToPath(new URL('../'+resource,import.meta.url));
 for(const resource of ['src/temporal/publication-worker.mjs','prompts/roles/developer.md',
  'skills/worker/implement/SKILL.md','skills/superagent/crucible-superagent/SKILL.md',
  'skills/third-party/stop-that-shit/SKILL.md','experiments/temporal/publication-worker.mjs']){
  assert.equal(checkShellRead(scope,cwd,`Get-Content -LiteralPath '${installed(resource)}'`,true,false),'read');
 }
 for(const resource of ['experiments/temporal','scripts/activate.mjs']){
  assert.throws(()=>checkShellRead(scope,cwd,`Get-Item -LiteralPath '${installed(resource)}'`,true,false),ReadScopeError);
 }
});
