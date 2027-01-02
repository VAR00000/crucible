import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import os,{tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {mergeTimings} from '../scripts/refresh-ci-test-durations.mjs';
import * as suite from './full-suite.ts';

/** Replacing process.env changes TEMP for Windows' tmpdir(); POSIX tmpdir() reads the real environment, so point it there too. */
function useTemporary(t:import('node:test').TestContext,directory:string){
  if(process.platform==='win32')return;
  const original=os.tmpdir;
  os.tmpdir=()=>directory;syncBuiltinESMExports();
  t.after(()=>{os.tmpdir=original;syncBuiltinESMExports();});
}

const root = fileURLToPath(new URL('../', import.meta.url));

test('the CI shards cover the full inventory exactly once, including every fast file', () => {
  const files = suite.suiteFiles(root);
  const filesIn = (directory: string, suffix: string) => readdirSync(new URL('../' + directory, import.meta.url))
    .filter(name => name.endsWith(suffix)).map(name => directory + '/' + name);
  assert.deepEqual(files.toSorted(), [
    ...filesIn('test', '.test.ts'),
    ...filesIn('test/temporal', '.test.mjs'),
    ...filesIn('test/temporal/deploy', '.test.mjs'),
    'test/test_preserved_tests.py',
  ].sort());

  const pools=suite.suitePools(files.filter(file=>!file.endsWith('.py')));
  assert.ok(pools.unit.includes('test/full-suite.test.ts'));
  assert.ok(pools.temporal.includes('test/temporal/goal-history-replay.test.mjs'));
  assert.ok(pools.temporal.includes('test/temporal/store-recovery.test.mjs'));
  assert.ok(pools.serial.includes('test/temporal/deploy/persistence.test.mjs'));
  assert.ok(pools.serial.includes('test/superagent-waking.test.ts'));
  assert.ok(pools.serial.includes('test/worker-supervision.test.ts'));
  assert.ok(pools.serial.includes('test/temporal/activation-goals.test.mjs'));
  for (const file of ['amendment-service-restart','codex-reopen-native','paused-source','publication-recovery',
    'recovery-pause','recovery-pause-nested-self-cancel','recovery-persistence','service']) {
    assert.ok(pools.serial.includes(`test/temporal/${file}.test.mjs`), `${file} owns its server lifecycle`);
  }

  const timings = Object.fromEntries(files.filter((_, index) => index % 4 === 0)
    .map((file, index) => [file, index * 3 + 1]));
  const committed = suite.readShardTimings(root);
  const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  const countMatch = /^\s+shard: .*?\[(\d[^\]]+)\]/m.exec(workflow);
  assert.ok(countMatch);
  const ciShards = countMatch[1]!.split(',').map(Number);
  assert.deepEqual(ciShards, Array.from({length: ciShards.length}, (_, index) => index + 1));
  assert.ok(ciShards.length > 6);
  // A run of only some shards still splits the files by the full count.
  assert.ok(workflow.includes('matrix.shard }}/' + ciShards.length + '\n') || workflow.includes('matrix.shard }}/${{ strategy.job-total }}'));
  for (const previous of [{}, timings, committed]) {
    for (const count of [1, 6, ciShards.length]) {
      const actual = Array.from({length: count}, (_, index) =>
        suite.shardFiles(files, {index: index + 1, count}, previous));
      assert.deepEqual(actual.flat().sort(), files.toSorted(), `partition with ${count} shards`);
      assert.ok(suite.suiteFiles(root, true).every(file => actual.flat().includes(file)));
    }
  }
  // The slowest shard decides how long a run takes, so no shard may carry much more than its share.
  for (const platform of ['win32', 'linux'] as const) {
    const measured = suite.readShardTimings(root, platform);
    assert.ok(Object.keys(measured).length > files.length * 0.9, `${platform} timings cover the suite`);
    const ends = Array.from({length: 5}, (_, index) => suite.shardSeconds(
      suite.shardFiles(files, {index: index + 1, count: 5}, measured), file => measured[file] ?? 10));
    assert.ok(Math.max(...ends) < Math.min(...ends) * 1.1, `${platform} shards are even: ${ends.map(Math.round).join(', ')}`);
  }
});

test('shards balance recorded durations and resolve ties by file name', () => {
  const files = ['f', 'd', 'a', 'e', 'b', 'c'];
  const previous = {a: 9, b: 8, c: 7, d: 6, e: 5, f: 4};
  const first = {index: 1, count: 2};
  const second = {index: 2, count: 2};
  // The others share four slots and end within a's 9 seconds, so nothing joins a.
  assert.deepEqual(suite.shardFiles(files, first, previous), ['a']);
  assert.deepEqual(suite.shardFiles(files.toReversed(), second, previous), ['b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(suite.shardFiles(files, first, {}), ['a', 'c', 'e']);
  assert.deepEqual(suite.shardFiles(files, second, {}), ['b', 'd', 'f']);
});

test('a shard is timed by its longest file, its four slots and the files that run alone', () => {
  const seconds = (file: string) => ({'test/long.test.ts': 100, 'test/herdr.test.ts': 30}[file] ?? 12);
  assert.equal(suite.shardSeconds(['test/long.test.ts', 'test/x.test.ts'], seconds), 100);
  assert.equal(suite.shardSeconds(Array.from({length: 40}, (_, n) => `test/${n}.test.ts`), seconds), 120);
  assert.equal(suite.shardSeconds(Array.from({length: 30}, (_, n) => `test/temporal/${n}.test.mjs`), seconds), 120);
  assert.equal(suite.shardSeconds(['test/long.test.ts', 'test/herdr.test.ts'], seconds), 130);
});

test('browser files and watch.test.ts count one after another, so a shard gets few of them (#1329)', () => {
  const seconds = () => 30, browser = Array.from({length: 4}, (_, n) => `test/dashboard-browser-${n}.test.ts`);
  assert.equal(suite.shardSeconds([...browser, 'test/watch.test.ts'], seconds), 150);
  // Counted as slots, one heavy file would join the first two, because the ordinary files make the other shard longer.
  const files = [...browser, ...Array.from({length: 8}, (_, n) => `test/${n}.test.ts`)];
  const shards = [1, 2].map(index => suite.shardFiles(files, {index, count: 2}, Object.fromEntries(files.map(file => [file, 30]))));
  assert.deepEqual(shards.map(shard => shard.filter(file => suite.runsApart(file)).length), [2, 2], JSON.stringify(shards));
});

test('shard indexes are one-based and bounded by the shard count', () => {
  assert.deepEqual(suite.parseSuiteShard('2/6'), {index: 2, count: 6});
  for (const invalid of ['0/6', '1/0', '7/6', '1.5/6', '1', '1/9007199254740992']) {
    assert.throws(() => suite.parseSuiteShard(invalid), /--shard/);
  }
});

for(const {code,retried} of [{code:'ERR_FIXTURE_CONSISTENCY',retried:false},{code:'ERR_FIXTURE_AUDIT_UNFINISHED',retried:true}])
// The titles leave the codes out: TAP prints them, and this file must keep its own retry.
test(retried?'an audit that ran out of time leaves the file its retry (#1329)':'a consistency finding fails the CI shard without retrying against a new state',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-audit-suite-')),previous=process.env;
  t.after(()=>{process.env=previous;rmSync(directory,{recursive:true,force:true});});
  mkdirSync(join(directory,'test','temporal','deploy'),{recursive:true});
  writeFileSync(join(directory,'test','ci-test-durations.json'),'{}');
  writeFileSync(join(directory,'test','audit.test.ts'),'');
  writeFileSync(join(directory,'test','run-tests.ts'),`
    import {existsSync,writeFileSync} from 'node:fs';
    if(existsSync('attempt'))console.log('ok 1 - fresh fixture');
    else {
      writeFileSync('attempt','original fixture');
      console.log("not ok 1 - consistency audit\\n  error: '${code}'");
      process.exitCode=1;
    }
  `);
  process.env={...previous,TEMP:directory,TMP:directory,TMPDIR:directory,GITHUB_ACTIONS:'true'};
  useTemporary(t,directory);
  delete process.env.HERDR_FACTORY_TEST_FILES;
  delete process.env.CRUCIBLE_TEST_FLAKE_REPORT;
  t.mock.method(console,'log',()=>{});
  assert.equal(await suite.runFullSuite(directory,{focusedFiles:['test/audit.test.ts']}),retried?0:1);
  const logs=join(directory,'herdr-factory-tests','reports','focused-suite-latest');
  assert.deepEqual(readdirSync(logs).sort(),['flakes.json','test_audit.test.ts.log',...retried?['test_audit.test.ts.retry.log']:[]]);
});

test('a run starts one browser or watch file at a time, beside ordinary files (#1329)',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-apart-suite-')),previous=process.env;
  t.after(()=>{process.env=previous;rmSync(directory,{recursive:true,force:true});});
  mkdirSync(join(directory,'test','temporal','deploy'),{recursive:true});
  const apart=['test/dashboard-browser-a.test.ts','test/dashboard-browser-b.test.ts','test/watch.test.ts'];
  const files=[...apart,'test/x.test.ts','test/y.test.ts'];
  for(const file of files)writeFileSync(join(directory,file),'');
  writeFileSync(join(directory,'test','run-tests.ts'),`
    import {appendFileSync} from 'node:fs';
    const file=process.argv.at(-1),note=what=>appendFileSync('order',what+' '+file+'\\n');
    note('start');
    setTimeout(()=>{note('end');console.log('ok 1 - passes');},300);
  `);
  process.env={...previous,TEMP:directory,TMP:directory,TMPDIR:directory,HERDR_FACTORY_TEST_JOBS:'4'};
  useTemporary(t,directory);
  delete process.env.HERDR_FACTORY_TEST_FILES;
  t.mock.method(console,'log',()=>{});
  assert.equal(await suite.runFullSuite(directory,{focusedFiles:files}),0);
  const order=readFileSync(join(directory,'order'),'utf8').trim().split('\n').map(line=>line.split(' '));
  assert.deepEqual(order.filter(([what])=>what==='end').map(([,file])=>file).sort(),files.toSorted(),'every file ran');
  const heavy=order.filter(([,file])=>apart.includes(file!));
  assert.deepEqual(heavy.map(([what])=>what),['start','end','start','end','start','end'],JSON.stringify(order));
});

test('the suite audits scratch state before teardown without a fixture audit call',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-suite-audit-hook-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const preload=new URL('./suite-consistency-hook.ts',import.meta.url).href;
  const store=new URL('../src/store.ts',import.meta.url).href;
  const queue=new URL('../src/superagent/watch-queue.ts',import.meta.url).href;
  const fixture=join(directory,'drift.test.mjs');
  writeFileSync(fixture,`
    import {mkdirSync,rmSync} from 'node:fs';
    import {join} from 'node:path';
    import {DatabaseSync} from 'node:sqlite';
    import {test} from 'node:test';
    import {FactoryStore} from ${JSON.stringify(store)};
    import {WatchQueue} from ${JSON.stringify(queue)};
    test('fixture teardown',()=>{
      const state=join(process.env.TEMP,'state');
      mkdirSync(state);
      new FactoryStore(join(state,'factory.sqlite')).close();
      new WatchQueue(state,{autoOwnerWake:false}).close();
      using db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
      db.exec(\`INSERT INTO watch_events(seq,id,kind,body,replay_only,acknowledged)
        VALUES(1,'fixture-warning','escalation','{}',0,1)\`);
    });
    test('fixture removes its own state',()=>{
      rmSync(join(process.env.TEMP,'state'),{recursive:true});
    });
  `);
  assert.throws(()=>execFileSync(process.execPath,['--import',preload,'--test',fixture],{
    env:{...process.env,TEMP:directory,TMP:directory,TMPDIR:directory,NODE_TEST_CONTEXT:undefined},
    encoding:'utf8',stdio:'pipe',
  }),error=>typeof error==='object'&&error!==null&&'stdout' in error&&
    /ERR_FIXTURE_CONSISTENCY[\s\S]*fixture-warning|fixture-warning[\s\S]*ERR_FIXTURE_CONSISTENCY/.test(String(error.stdout)));
  // An audit that ran out of time found nothing, so it must not count as a finding (#1329).
  assert.throws(()=>execFileSync(process.execPath,['--import',preload,'--test',fixture],{
    env:{...process.env,TEMP:directory,TMP:directory,TMPDIR:directory,NODE_TEST_CONTEXT:undefined,CRUCIBLE_TEST_AUDIT_MS:'1'},
    encoding:'utf8',stdio:'pipe',
  }),error=>typeof error==='object'&&error!==null&&'stdout' in error&&
    /ERR_FIXTURE_AUDIT_UNFINISHED[\s\S]*ETIMEDOUT/.test(String(error.stdout))&&!/ERR_FIXTURE_CONSISTENCY/.test(String(error.stdout)));
});

for(const {fast,shard,stem,timings} of [
  {fast:true,shard:undefined,stem:'fast-suite-latest',timings:['file-seconds.json']},
  {fast:false,shard:{index:1,count:2},stem:'full-suite-shard-1-of-2-latest',timings:['full-suite-shard-1-of-2-latest-file-seconds.json']},
])test(`switch-off reports use the CI paths for ${stem}`,async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-report-'));
  const previous=process.env;
  t.after(()=>{process.env=previous;rmSync(directory,{recursive:true,force:true});});
  mkdirSync(join(directory,'test','temporal','deploy'),{recursive:true});
  writeFileSync(join(directory,'test','ci-test-durations.json'),'{}');
  writeFileSync(join(directory,'test','report.test.ts'),'');
  writeFileSync(join(directory,'test','run-tests.ts'),"console.log('not ok 1 - report fixture'); process.exitCode = 1;");
  const flakes=join(directory,'flakes.json');
  process.env={...previous,TEMP:directory,TMP:directory,TMPDIR:directory,GITHUB_ACTIONS:'true',
    CRUCIBLE_TEST_FLAKE_REPORT:flakes};
  useTemporary(t,directory);
  delete process.env.GITHUB_STEP_SUMMARY;
  delete process.env.HERDR_FACTORY_TEST_FILES;
  const output=t.mock.method(console,'log',()=>{});
  assert.equal(await suite.runFullSuite(directory,{fast,shard}),1);
  const reports=join(directory,'herdr-factory-tests','reports'),failure=join(reports,stem+'.log');
  assert.deepEqual(readdirSync(reports).sort(),[stem,stem+'.log',...timings].sort());
  assert.deepEqual(readdirSync(join(reports,stem)).sort(),['test_report.test.ts.log','test_report.test.ts.retry.log']);
  const failures=readFileSync(failure,'utf8');
  assert.match(failures,/===== test\/report\.test\.ts \(FAIL, exit 1\)\r?\nnot ok 1 - report fixture/);
  assert.match(failures,/===== test\/report\.test\.ts retry \(FAIL, exit 1\)\r?\nnot ok 1 - report fixture/);
  assert.deepEqual(JSON.parse(readFileSync(flakes,'utf8')),{flakes:[]});
  assert.ok(output.mock.calls.some(call=>call.arguments[0]==='Failing file output: '+failure));
});

test('a shard repeats only the files the lookup names, and refuses one that it does not hold',async t=>{
  const list=JSON.stringify({suite:{3:['test/a.test.ts']},linux:{1:['test/b.test.ts']}}),at=(index:number)=>({index,count:6});
  assert.deepEqual(suite.repeatedShardFiles(list,at(3),'win32'),['test/a.test.ts']);
  assert.deepEqual(suite.repeatedShardFiles(list,at(1),'linux'),['test/b.test.ts']);
  for(const none of [suite.repeatedShardFiles(list,at(2),'linux'),suite.repeatedShardFiles('',at(3)),suite.repeatedShardFiles(undefined,at(3))])assert.equal(none,undefined);
  const directory=mkdtempSync(join(tmpdir(),'hf-repeat-'));
  t.after(()=>{rmSync(directory,{recursive:true,force:true});});
  mkdirSync(join(directory,'test','temporal','deploy'),{recursive:true});
  for(const name of ['a','b'])writeFileSync(join(directory,'test',name+'.test.ts'),'');
  writeFileSync(join(directory,'test','run-tests.ts'),"console.log('ok 1 - fixture');");
  useTemporary(t,directory);
  const output=t.mock.method(console,'log',()=>{}),shard={index:1,count:1};
  assert.equal(await suite.runFullSuite(directory,{shard,repeatedFiles:['test/b.test.ts'],retryFailed:false}),0);
  const lines=output.mock.calls.map(call=>String(call.arguments[0]));
  assert.ok(lines.some(line=>/^ok +test\/b\.test\.ts /.test(line))&&!lines.some(line=>line.includes('test/a.test.ts')),lines.join('\n'));
  for(const repeatedFiles of [['test/gone.test.ts'],[]])await assert.rejects(suite.runFullSuite(directory,{shard,repeatedFiles}),/not in this shard/);
});

test('the timing refresh reads the passed attempts from job logs and takes the median run', () => {
  const log = (a: string, b: string) => [
    `2026-12-25T00:08:06.2617949Z ok      test/a.test.ts  1/1 pass, 0 fail, 0 skip, ${a} s`,
    `2026-12-25T00:08:07.2617949Z FAIL    test/b.test.ts  0/1 pass, 1 fail, 0 skip, 999.0 s`,
    `2026-12-25T00:08:08.2617949Z Retry ok      test/b.test.ts  1/1 pass, 0 fail, 0 skip, ${b} s`,
    '2026-12-25T00:08:09.2617949Z ok      test/gone.test.ts  1/1 pass, 0 fail, 0 skip, 5.0 s',
    '2026-12-25T00:08:09.2617949Z ok              1     1     0     0      7.6  test/a.test.ts'].join('\r\n');
  assert.deepEqual(mergeTimings(['test/b.test.ts', 'test/a.test.ts', 'test/private.test.ts'],
    [log('10.4', '30.0'), log('90.0', '20.0'), log('12.0', '40.0')]), {'test/a.test.ts': 12, 'test/b.test.ts': 30});
});

test('hosted CI logs each failing test diagnostics, capped, because failure artifacts may be unreachable',()=>{
 const output=['TAP version 13','# Subtest: passes','ok 1 - passes','  ---','  duration_ms: 1','  ...',
  '# Subtest: breaks','not ok 2 - breaks','  ---','  error: \'Expected values to be strictly equal\'','  expected: 2','  actual: 1','  ...',
  'ok 3 - after','1..3'].join('\n');
 const shown=suite.failureDiagnostics('test/a.test.ts',output).split('\n'),token=shown[1]!.replace('::stop-commands::','');
 assert.match(token,/^[\da-f-]{36}$/,'test output cannot issue workflow commands');
 assert.deepEqual(shown,['::group::Failure diagnostics: test/a.test.ts',`::stop-commands::${token}`,'not ok 2 - breaks','  ---',
  '  error: \'Expected values to be strictly equal\'','  expected: 2','  actual: 1','  ...',`::${token}::`,'::endgroup::']);
 const many=Array.from({length:10},(_,n)=>[`not ok ${n+1} - case ${n}`,...Array(50).fill('  stack line')]).flat().join('\n');
 const lines=suite.failureDiagnostics('test/b.test.ts',many,40,100).split('\n');
 assert.equal(lines.length,104);
 assert.equal(lines.filter(line=>line.startsWith('not ok')).length,3);
 // #968: the consistency audit fails a file whose tests all passed, and says why only on stderr.
 const audited=['ok 1 - passes','ERR_FIXTURE_CONSISTENCY','audit skipped: C:\\scratch\\temporal.sqlite locked','not ok 1 - test\\a.test.ts','  exitCode: 1','1..1'].join('\n');
 const report=suite.failureDiagnostics('test/a.test.ts',audited).split('\n');
 assert.deepEqual(report.slice(2,7),['ERR_FIXTURE_CONSISTENCY','audit skipped: C:\\scratch\\temporal.sqlite locked','not ok 1 - test\\a.test.ts','  exitCode: 1','1..1']);
});
