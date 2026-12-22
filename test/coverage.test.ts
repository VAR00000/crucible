import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parse} from 'yaml';
import {compact,ratchetFailures,report} from '../scripts/coverage.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const script=(url:string,count:number)=>({scriptId:'1',url,functions:[{functionName:'',isBlockCoverage:true,ranges:[{startOffset:0,endOffset:10,count}]}]});

test('the coverage ratchet fails only a drop of more than half a point below the baseline',()=>{
  const total=(lines:number,branches:number)=>({lines:{pct:lines},branches:{pct:branches}});
  const baseline={lines:70,branches:60};
  assert.deepEqual(ratchetFailures(total(69.6,59.5),baseline),[]);
  assert.deepEqual(ratchetFailures(total(80,70),baseline),[]);
  assert.deepEqual(ratchetFailures(total(69.4,60),baseline),['lines coverage 69.4% is more than 0.5 points below the baseline 70%']);
  assert.deepEqual(ratchetFailures(total(70,59.4),baseline),['branches coverage 59.4% is more than 0.5 points below the baseline 60%']);
  assert.deepEqual(ratchetFailures(total(70,60),{lines:70}),['branches: no baseline']);
});

test('compacting raw V8 coverage keeps and merges src/ scripts only and skips truncated files',t=>{
  const scratch=mkdtempSync(join(tmpdir(),'hf-coverage-'));
  t.after(()=>rmSync(scratch,{recursive:true,force:true}));
  const raw=join(scratch,'raw');mkdirSync(raw);
  const source=pathToFileURL(join(root,'src','store.ts')).href,dependency=pathToFileURL(join(root,'node_modules','yaml','index.js')).href;
  writeFileSync(join(raw,'coverage-1.json'),JSON.stringify({result:[script(source,1),script(dependency,1),script('node:internal/main',1)]}));
  writeFileSync(join(raw,'coverage-2.json'),JSON.stringify({result:[script(source,2)]}));
  writeFileSync(join(raw,'coverage-3.json'),'{"result":[');
  writeFileSync(join(raw,'notes.txt'),'not coverage');
  const out=join(scratch,'merged','shard.json');
  compact(raw,out);
  const merged=JSON.parse(readFileSync(out,'utf8')) as {result:ReturnType<typeof script>[]};
  assert.deepEqual(merged.result.map(entry=>entry.url),[source]);
  assert.equal(merged.result[0]!.functions[0]!.ranges[0]!.count,3);
});

test('coverage of a child process reaches the src/ report and the ratchet compares it with the baseline',t=>{
  const scratch=mkdtempSync(join(tmpdir(),'hf-coverage-report-'));
  const github={actions:process.env.GITHUB_ACTIONS,summary:process.env.GITHUB_STEP_SUMMARY};
  delete process.env.GITHUB_ACTIONS;delete process.env.GITHUB_STEP_SUMMARY;
  t.after(()=>{
    rmSync(scratch,{recursive:true,force:true});
    if(github.actions!==undefined)process.env.GITHUB_ACTIONS=github.actions;
    if(github.summary!==undefined)process.env.GITHUB_STEP_SUMMARY=github.summary;
  });
  const raw=join(scratch,'raw'),merged=join(scratch,'merged'),reports=join(scratch,'reports');
  const module=pathToFileURL(join(root,'src','platform','path-identity.ts')).href;
  const child=spawnSync(process.execPath,['--input-type=module','-e',`await import(${JSON.stringify(module)});`],
    {env:{...process.env,NODE_V8_COVERAGE:raw},encoding:'utf8',windowsHide:true});
  assert.equal(child.status,0,child.stderr);
  compact(raw,join(merged,'shard-1.json'));
  const baseline=(lines:number,branches:number)=>{
    const file=join(scratch,`baseline-${lines}.json`);writeFileSync(file,JSON.stringify({lines,branches}));return file;
  };
  assert.equal(report(merged,{ratchet:true,reportsDirectory:reports,baselineFile:join(scratch,'missing.json')}),0);
  const lcov=readFileSync(join(reports,'lcov.info'),'utf8');
  assert.match(lcov,/^SF:src[\\/]platform[\\/]path-identity\.ts$/m);
  assert.doesNotMatch(lcov,/^SF:(?:test|dist|node_modules)[\\/]/m);
  const total=JSON.parse(readFileSync(join(reports,'coverage-summary.json'),'utf8')).total;
  assert.ok(total.lines.pct>0&&total.lines.pct<100,JSON.stringify(total.lines));
  assert.equal(report(merged,{ratchet:true,reportsDirectory:reports,baselineFile:baseline(0,0)}),0);
  assert.equal(report(merged,{ratchet:true,reportsDirectory:reports,baselineFile:baseline(100,100)}),1);
});

test('check runs the linter, so the check job and the Factory short checks lint',()=>{
  const manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
  assert.match(manifest.scripts.check,/\bbiome lint\b/);
  assert.ok(manifest.herdrFactoryShortChecks.includes('check'));
});

// The CI export takes .github/ from the private base commit, so a candidate that changes ci.yml runs main's copy.
const workflow=parse(readFileSync(join(root,'.github','workflows','ci.yml'),'utf8'));
test('CI measures coverage in every suite shard, and the ci gate merges it and enforces the ratchet',
  {skip:workflow.jobs.coverage&&'this is the base commit\'s workflow, which still merges coverage in its own job'},()=>{
  const run=workflow.jobs.suite.steps.find((step:{id?:string})=>step.id==='tests');
  assert.match(run.run,/^node scripts\/coverage\.mjs --out "[^"]+shard-\$\{\{ matrix\.shard \}\}\.json" --shard \$env:SUITE_SHARD$/);
  assert.ok(workflow.jobs.ci.needs.includes('suite'));
  const steps=workflow.jobs.ci.steps as {run?:string;env?:Record<string,string>}[];
  const report=steps.findIndex(step=>step.run?.includes('scripts/coverage.mjs report')&&step.run.includes('--ratchet'));
  assert.ok(report>0,'ci merges the shard coverage');
  assert.ok(steps.findIndex(step=>step.env?.CI_NEEDS)<report,'the merge runs only after every job succeeded');
});
