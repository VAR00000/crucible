import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';

const {selectTests}=await import(new URL('../scripts/test-changed.mjs',import.meta.url).href);

test('selectTests follows transitive references to changed and deleted inputs',()=>{
  const contents=new Map([
    ['src/feature.ts',"export {helper} from './helper.js';"],
    ['src/helper.ts',"const data=new URL('../fixtures/deleted.json',import.meta.url);"],
    ['test/feature.test.ts',"import {helper} from '../src/feature.js';"],
    ['test/unrelated.test.ts',"import type {Helper} from '../src/helper.js';"],
  ]);
  const {selected,unmapped}=selectTests([...contents.keys()],(path:string)=>contents.get(path),
    ['fixtures/deleted.json','src/helper.ts','test/feature.test.ts','docs/guide.md','src/helper.ts']);
  assert.deepEqual(selected,new Map([
    ['test/feature.test.ts',new Set(['depends on fixtures/deleted.json','depends on src/helper.ts','changed test'])],
  ]));
  assert.deepEqual(unmapped,[]);
});

test('selectTests keeps dashboard, harness and workflow coverage and lists uncertain paths once',()=>{
  const paths=['test/dashboard.test.ts','test/dashboard-2.test.ts','test/dashboard-browser-history.test.ts','test/harness-guard.test.ts',
    'test/test-scratch.test.ts','test/temporal/goal-history-replay.test.mjs','test/temporal/invocation.test.mjs'];
  const {selected,unmapped}=selectTests(paths,()=>'',['tools/dashboard/index.html','test/run-tests.ts',
    'src/temporal/workflows.mjs','src/unknown.ts','package.json','src/unknown.ts']);
  assert.deepEqual([...selected.keys()].sort(),paths.sort());
  assert.deepEqual(unmapped,['package.json','src/unknown.ts']);
});

test('a changed document selects the test of its links and subject',()=>{
  const {selected,unmapped}=selectTests(['test/docs.test.ts'],()=>'',['docs/guide.md','docs/changes/entry.md','test/fixtures/shop/README.md']);
  assert.deepEqual(selected,new Map([['test/docs.test.ts',new Set(['links and subject of docs/guide.md'])]]));
  assert.deepEqual(unmapped,[]);
});

test('test:changed dry run records the revision pair and why each path triggers the complete suite',t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-test-changed-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Factory Test','-c','user.email=factory@example.invalid',
    ...args],{cwd:repo,encoding:'utf8'}).trim();
  git('init','-b','main');
  mkdirSync(join(repo,'scripts'));
  copyFileSync(resolve('scripts/test-changed.mjs'),join(repo,'scripts/test-changed.mjs'));
  mkdirSync(join(repo,'test'));
  writeFileSync(join(repo,'test/example.test.ts'),'');
  git('add','-A');
  git('commit','-m','Baseline');
  const base=git('rev-parse','HEAD');
  git('checkout','-b','change');
  writeFileSync(join(repo,'package.json'),'{}');
  git('add','package.json');
  git('commit','-m','Change shared input');
  const candidate=git('rev-parse','HEAD');
  writeFileSync(join(repo,'unmapped.txt'),'local');
  const dryRun=(...args:string[])=>execFileSync(process.execPath,['scripts/test-changed.mjs','--dry-run',...args],
    {cwd:repo,encoding:'utf8'});
  const output=dryRun();
  assert.ok(output.includes(`${base}..${candidate} (includes local changes)`),output);
  assert.match(output,/Complete suite selected/);
  assert.match(output,/package\.json.*shared input/);
  assert.match(output,/unmapped\.txt.*no mapped tests/);
  const explicit=dryRun('--','test\\example.test.ts');
  assert.ok(explicit.includes(`${candidate}..${candidate} (explicit paths, current worktree)`),explicit);
  assert.match(explicit,/1 affected test files/);
  assert.match(explicit,/test\/example\.test\.ts.*changed test/);
});
