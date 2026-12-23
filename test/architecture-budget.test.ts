import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {architectureWords} from '../src/checks/architecture-budget.ts';
import {loadProject} from '../src/project/project.ts';

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));

test('the word budget counts prose, not fenced diagrams, comments or link targets',()=>{
  assert.equal(architectureWords('# Export\n\nThe CLI writes CSV.'),5);
  assert.equal(architectureWords('One `two` [three](https://example.com/a/very/long/path) four.\n<!-- hidden words here -->\n'),4);
  assert.equal(architectureWords('Before\n\n```mermaid\nflowchart LR\n  a --> b\n```\n\nafter\n~~~\nskipped\n~~~\n'),2);
  assert.equal(architectureWords('Use node:fs and src/export.ts, don’t guess.'),7);
  assert.equal(architectureWords('Open\n```\nnever closed'),1);
});

test('architecture check is a fast project check that fails over the word budget',t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-architecture-words-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const run=(...args:string[])=>spawnSync(process.execPath,[cli,'architecture','check',...args],{cwd:repo,encoding:'utf8',windowsHide:true});
  const missing=run();
  assert.equal(missing.status,1);
  assert.match(missing.stderr,/No ARCHITECTURE\.md/);
  writeFileSync(join(repo,'ARCHITECTURE.md'),'# Map\n\n'+'word '.repeat(498));
  const within=run();
  assert.equal(within.status,0,within.stderr);
  assert.equal(within.stdout,'ARCHITECTURE.md has 499 of 500 words.\n');
  writeFileSync(join(repo,'ARCHITECTURE.md'),'# Map\n\n'+'word '.repeat(520));
  const over=run(repo);
  assert.equal(over.status,1);
  assert.match(over.stderr,/has 521 words, over its 500-word budget by 21/);
  assert.equal(run('--words','600').status,0);
  assert.match(run('--words','zero').stderr,/positive whole number/);
  const config={id:'p',repo:'.',target:'main',checks:[{name:'t',executable:'npm',args:['test']}],architecture:{words:530}};
  writeFileSync(join(repo,'crucible.json'),JSON.stringify(config));
  assert.equal(run().status,0);
  assert.deepEqual(loadProject(join(repo,'crucible.json')).architecture,{words:530});
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({...config,architecture:{words:0}}));
  assert.match(run().stderr,/architecture must be/);
  assert.throws(()=>loadProject(join(repo,'crucible.json')),/architecture must be/);
});

test('comment stripping scans for markers: nested openers, unclosed comments and long runs stay linear',()=>{
  assert.equal(architectureWords('a <!-- <!-- b --> c'),2);
  assert.equal(architectureWords('a <!-- never closed b'),4);
  assert.equal(architectureWords('a <!--> b'),2);
  const started=Date.now();
  assert.equal(architectureWords('<!--'.repeat(50000)),0);
  assert.ok(Date.now()-started<2000);
});
