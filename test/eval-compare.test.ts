import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempDisposableSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';

const compare=fileURLToPath(new URL('../scripts/eval/compare.mjs',import.meta.url));
test('compares by ticket ID, highlights changes and carries missing usage into totals',()=>{
 using scratch=mkdtempDisposableSync(join(tmpdir(),'crucible-compare-'));
 const a=join(scratch.path,'a.json'),b=join(scratch.path,'b.json'),markdown=join(scratch.path,'results.md');
 const row={seed:'seed-commit',status:'delivered',delivered:true,reviewRounds:1,gateRejections:0,verifierRejections:0,
  tokens:200,costUsd:0.02,wallMs:1000,guardRefusals:0,ownerQuestions:0};
 const report={version:1,inputs:'same-catalog',complete:true,checkoutCommit:'revision-a'};
 writeFileSync(a,JSON.stringify({...report,tickets:[{...row,id:'first'},{...row,id:'second'}]}));
 writeFileSync(b,JSON.stringify({...report,checkoutCommit:'revision-b',tickets:[{...row,id:'second',tokens:'unknown'},
  {...row,id:'first',status:'needs owner',delivered:false,ownerQuestions:1,costUsd:'unknown'}]}));
 const run=(...args:string[])=>spawnSync(process.execPath,[compare,...args],{encoding:'utf8'});
 const result=run(a,b,'--markdown',markdown);
 assert.equal(result.status,0,result.stderr);
 assert.match(result.stdout,/first.*delivered.*needs owner/);
 assert.match(result.stdout,/Total.*2.*1/);
 const md=readFileSync(markdown,'utf8');
 assert.match(md,/revision-a.*revision-b/s);
 assert.match(md,/\*\*delivered → needs owner\*\*/);
 assert.match(md,/\*\*400 → 200 \+ unknown\*\*/);
 assert.match(md,/\*\*0\.04 → 0\.02 \+ unknown\*\*/);
 assert.match(md,/\| Total \|/);
 writeFileSync(b,JSON.stringify({...report,inputs:'different',tickets:[]}));
 assert.match(run(a,b,'--markdown',join(scratch.path,'incompatible.md')).stderr,/matching eval inputs/);
 for(const args of [['--help'],[a,b,'--unknown'],[a,b,'--markdown']]){
  const attempt=run(...args);
  assert.equal(attempt.status,args[0]==='--help'?0:1);
  assert.match(attempt.stdout+attempt.stderr,/Usage: node scripts\/eval\/compare.mjs/);
 }
});
