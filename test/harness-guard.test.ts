import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempDisposableSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

test('the harness guard exits before an uncontained fixture starts',()=>{
 assert.equal(process.env.HERDR_FACTORY_TEST_HARNESS,'1');
 using scratch=mkdtempDisposableSync(join(tmpdir(),'hf-harness-guard-'));
 const fixture=join(scratch.path,'guard-probe.test.mjs'),started=join(scratch.path,'started');
 const guard=new URL('./require-harness.ts',import.meta.url);
 writeFileSync(fixture,`import ${JSON.stringify(guard.href)};
 import {writeFileSync} from 'node:fs';
 writeFileSync(${JSON.stringify(started)},'started');`);
 const env={...process.env};
 delete env.HERDR_FACTORY_TEST_HARNESS;
 const result=spawnSync(process.execPath,[fixture],{env,encoding:'utf8',windowsHide:true,timeout:4_000});
 assert.ifError(result.error);
 assert.equal(result.status,1);
 assert.equal(result.stdout,'');
 assert.match(result.stderr,/^Run this test through the harness: npm test -- [^\r\n]*guard-probe\.test\.mjs\r?\n$/);
 assert.equal(existsSync(started),false);
});
