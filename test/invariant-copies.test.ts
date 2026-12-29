import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const orders='# Orders\n\n## ORDER-001\n**An order total is never negative.** Discounts, refunds and gift cards stop at zero for every kind of order.\nscope: src/orders/\ncheck: ORDER-001 totals (fast)\n\n'+
  '## ORDER-002\n**A refund names the order that it belongs to.** One without an order is refused before any money moves.\nscope: src/orders/\n';

test('architecture copies names each repeated invariant with both places, and accepts a reference',t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-invariant-copies-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const write=(path:string,text:string)=>{mkdirSync(dirname(join(repo,path)),{recursive:true});writeFileSync(join(repo,path),text);execFileSync('git',['add','-A'],{cwd:repo,windowsHide:true});};
  const run=(cwd=repo,...args:string[])=>spawnSync(process.execPath,[cli,'architecture','copies',...args],{cwd,encoding:'utf8',windowsHide:true});
  execFileSync('git',['init','-q'],{cwd:repo,windowsHide:true});
  write('README.md','# Shop\n\nDiscounts, refunds and gift cards stop at zero for every kind of order.\n');
  assert.equal(run().status,1);assert.match(run().stderr,/No recorded invariants/);
  write('ARCHITECTURE.md','# Shop\n\n## Invariants\n\n1. **Every price is stored in whole cents.** A fraction of a cent is rounded once, when the price is made.\n');
  write('docs/invariants/orders.md',orders);
  // A reference by ID may give the title and adds what is new; a guide for people, like the README, may explain an invariant again.
  write('AGENTS.md','# Rules\n\n- ORDER-002 (a refund names the order that it belongs to): run `npm run refunds` too.\n- Whole cents: invariant 1. Run `npm test`.\n');
  const clean=run();
  assert.equal(clean.status,0,clean.stderr);assert.equal(clean.stdout,'Each of the 3 invariants stands in one place.\n');
  // A copy, also with a word changed, over two lines, in a nested file, and beside the ID.
  write('AGENTS.md','# Rules\n\n- ORDER-001: discounts, refunds and gift cards all stop at zero\n  for every kind of order.\n');
  write('api/CLAUDE.md','Every price is stored in whole cents.\n');
  write('docs/invariants/refunds.md','## REFUND-001\n**A refund names the order that it belongs to.** One without an order is refused before money moves.\n');
  const found=run(dirname(repo),repo);
  assert.equal(found.status,1);
  assert.deepEqual(found.stderr.trim().split('\n').map(line=>line.split(': "')[0]),[
    'ORDER-001 (docs/invariants/orders.md) is repeated at AGENTS.md:3',
    'Invariant 1 (ARCHITECTURE.md) is repeated at api/CLAUDE.md:1',
    'ORDER-002 (docs/invariants/orders.md) is repeated at docs/invariants/refunds.md REFUND-001',
    'Keep the text in one place. Elsewhere name the invariant and add only what is new there.']);
  assert.match(readFileSync(join(repo,'api/CLAUDE.md'),'utf8'),/^Every price/,'it changes nothing');
  // A file deleted from the worktree is left out.
  rmSync(join(repo,'api/CLAUDE.md'));
  assert.doesNotMatch(run().stderr,/ENOENT|api\/CLAUDE/);assert.match(run().stderr,/AGENTS\.md:3/);
  write('docs/invariants/refunds.md','### REFUND-001\nBroken.\n');
  assert.equal(run().status,1);assert.match(run().stderr,/is not an invariant heading/);
});
