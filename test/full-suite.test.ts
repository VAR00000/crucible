import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import os,{tmpdir} from 'node:os';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import * as suite from './full-suite.ts';

/** Replacing process.env changes TEMP for Windows' tmpdir(); POSIX tmpdir() reads the real environment, so point it there too. */
function useTemporary(t:import('node:test').TestContext,directory:string){
  if(process.platform==='win32')return;
  const original=os.tmpdir;
  os.tmpdir=()=>directory;syncBuiltinESMExports();
  t.after(()=>{os.tmpdir=original;syncBuiltinESMExports();});
}
import {testLeaseKind} from './test-lease.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

test('full and fast suites lease exclusively, while focused tests choose by resource use', () => {
  assert.equal(testLeaseKind(true,[]),'suite');
  assert.equal(testLeaseKind(false,['test/parallelism.test.ts']),undefined);
  assert.equal(testLeaseKind(false,['test\\temporal\\parallel-source.test.mjs']),'scenario');
  assert.equal(testLeaseKind(false,['test/dashboard-browser-desktop.test.ts']),'browser');
  assert.equal(testLeaseKind(false,['test/dashboard.test.ts']),undefined);
  assert.equal(testLeaseKind(false,['test/dashboard-browser.test.ts','test/dispatch-slots.test.ts']),'suite');
});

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
  assert.ok(pools.serial.includes('test/machine-leases.test.ts'),'lease tests launch nested Windows harnesses');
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
  const countMatch = /^\s+shard: \[([^\]]+)\]/m.exec(workflow);
  assert.ok(countMatch);
  const ciShards = countMatch[1]!.split(',').map(Number);
  assert.deepEqual(ciShards, Array.from({length: ciShards.length}, (_, index) => index + 1));
  assert.ok(ciShards.length > 6);
  for (const previous of [{}, timings, committed]) {
    for (const count of [1, 6, ciShards.length]) {
      const actual = Array.from({length: count}, (_, index) =>
        suite.shardFiles(files, {index: index + 1, count}, previous));
      assert.deepEqual(actual.flat().sort(), files.toSorted(), `partition with ${count} shards`);
      assert.ok(suite.suiteFiles(root, true).every(file => actual.flat().includes(file)));
    }
  }
  const assigned = ciShards.map(index => suite.shardFiles(files, {index, count: ciShards.length}, committed));
  for (const file of files.filter(file => (committed[file] ?? 0) >= 180)) {
    assert.deepEqual(assigned.find(shard => shard.includes(file)), [file]);
  }
  const formerlyOverloaded = ['test/publish-public.test.ts', 'test/publish-public-promotion.test.ts',
    'test/temporal/goal-history-replay.test.mjs', 'test/temporal/goal-history-stages.test.mjs'];
  assert.equal(assigned.filter(shard => shard.some(file => formerlyOverloaded.includes(file))).length, formerlyOverloaded.length);
});

test('shards balance recorded durations and resolve ties by file name', () => {
  const files = ['f', 'd', 'a', 'e', 'b', 'c'];
  const previous = {a: 9, b: 8, c: 7, d: 6, e: 5, f: 4};
  const first = {index: 1, count: 2};
  const second = {index: 2, count: 2};
  assert.deepEqual(suite.shardFiles(files, first, previous), ['a', 'd', 'e']);
  assert.deepEqual(suite.shardFiles(files.toReversed(), second, previous), ['b', 'c', 'f']);
  assert.deepEqual(suite.shardFiles(files, first, {}), ['a', 'c', 'e']);
  assert.deepEqual(suite.shardFiles(files, second, {}), ['b', 'd', 'f']);
});

test('shard indexes are one-based and bounded by the shard count', () => {
  assert.deepEqual(suite.parseSuiteShard('2/6'), {index: 2, count: 6});
  for (const invalid of ['0/6', '1/0', '7/6', '1.5/6', '1', '1/9007199254740992']) {
    assert.throws(() => suite.parseSuiteShard(invalid), /--shard/);
  }
});

test('a consistency finding fails the CI shard without retrying against a new state',async t=>{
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
      console.log("not ok 1 - consistency audit\\n  error: 'ERR_FIXTURE_CONSISTENCY'");
      process.exitCode=1;
    }
  `);
  process.env={...previous,TEMP:directory,TMP:directory,TMPDIR:directory,GITHUB_ACTIONS:'true',CRUCIBLE_MACHINE_LEASES:'off'};
  useTemporary(t,directory);
  delete process.env.HERDR_FACTORY_TEST_FILES;
  delete process.env.CRUCIBLE_TEST_FLAKE_REPORT;
  t.mock.method(console,'log',()=>{});
  assert.equal(await suite.runFullSuite(directory,{focusedFiles:['test/audit.test.ts']}),1);
  const logs=join(directory,'herdr-factory-tests','reports','focused-suite-latest');
  assert.deepEqual(readdirSync(logs).sort(),['flakes.json','test_audit.test.ts.log']);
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
    CRUCIBLE_MACHINE_LEASES:'off',CRUCIBLE_TEST_FLAKE_REPORT:flakes};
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

test('refresh merges complete shard reports into an ordered table and rejects incomplete or overlapping reports', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ci-timings-'));
  const output = join(folder, 'durations.json');
  const files = suite.suiteFiles(root);
  const reports = [1, 2].map(index => {
    const artifact = join(folder, `suite-timings-${index}`);
    mkdirSync(artifact);
    return join(artifact, `full-suite-shard-${index}-of-2-latest-file-seconds.json`);
  });
  const data = Object.fromEntries(files.map((file, index) => [file, index + 1]));
  const writeReport = (index: number, selected: string[]) =>
    writeFileSync(reports[index]!, JSON.stringify(Object.fromEntries(selected.map(file => [file, data[file]]))));
  writeReport(0, files.slice(0, 5));
  writeReport(1, files.slice(5));
  const refresh = () => execFileSync(process.execPath, ['scripts/refresh-ci-test-durations.mjs', folder, output], {cwd: root, stdio: 'pipe'});
  refresh();
  const expected = JSON.stringify(Object.fromEntries(files.toSorted().map(file => [file, data[file]])), null, 2) + '\n';
  assert.equal(readFileSync(output, 'utf8'), expected);
  writeReport(1, files.slice(6));
  assert.throws(refresh, /Missing timing for/);
  writeReport(1, files.slice(4));
  assert.throws(refresh, /Duplicate timing for/);
  assert.equal(readFileSync(output, 'utf8'), expected);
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
