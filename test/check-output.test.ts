import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {failedCheckOutput} from '../src/check-output.ts';

test('a failed check hands the end of its own output to the repair',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-check-output-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  assert.equal(failedCheckOutput(directory),undefined,'No logs, nothing to hand over');
  writeFileSync(join(directory,'stdout.log'),'line\n'.repeat(500)+'style check failed: tests/a.py:3: 67 characters\n');
  writeFileSync(join(directory,'stderr.log'),'Traceback: AssertionError\n');
  const output=failedCheckOutput(directory,200)!;
  assert.ok(output.length<=200+40);
  assert.match(output,/style check failed: tests\/a\.py:3/);
  assert.match(output,/AssertionError/);
  assert.match(output,/^…/,'A shortened output says so');
});
