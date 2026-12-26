import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {runFullSuite} from './full-suite.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

test('a hosted shard retries failures once, after its other files, and reports only recovered files', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'retry-shard-'));
  mkdirSync(join(fixture, 'test'));
  writeFileSync(join(fixture, 'test', 'ci-test-durations.json'), '{}');
  writeFileSync(join(fixture, 'test', 'run-tests.ts'), `import ${JSON.stringify(new URL('./run-tests.ts', import.meta.url).href)};`);
  const trace = join(fixture, 'trace');
  for (const [file, body] of [
    ['flake', `if (prior.filter(name => name === 'flake').length === 0) throw Error('first attempt failed');`],
    ['broken', `throw Error('still broken');`],
    ['healthy', ''],
  ] as const) {
    writeFileSync(join(fixture, 'test', file + '.test.ts'), `
      import {appendFileSync, readFileSync} from 'node:fs';
      import {test} from 'node:test';
      test(${JSON.stringify(file + ' test')}, () => {
        const trace = ${JSON.stringify(trace)};
        const prior = readFileSync(trace, 'utf8').trim().split('\\n');
        appendFileSync(trace, ${JSON.stringify(file + '\n')});
        ${body}
      });
    `);
  }
  const report = join(fixture, 'report.json'), summary = join(fixture, 'summary');
  const previous = {...process.env};
  Object.assign(process.env, {GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary, CRUCIBLE_TEST_FLAKE_REPORT: report});
  const shard = {fast: true, shard: {index: 1, count: 1}};
  try {
    writeFileSync(trace, '');
    process.env.HERDR_FACTORY_TEST_FILES = 'flake|healthy';
    assert.equal(await runFullSuite(fixture, shard), 0);
    const attempts = readFileSync(trace, 'utf8').trim().split('\n');
    assert.deepEqual(attempts.slice(0, 2).sort(), ['flake', 'healthy']);
    assert.equal(attempts[2], 'flake');
    const data = JSON.parse(readFileSync(report, 'utf8'));
    assert.equal(data.flakes.length, 1);
    assert.equal(data.flakes[0].file, 'test/flake.test.ts');
    assert.equal(data.flakes[0].firstError, 'first attempt failed');
    assert.deepEqual(data.flakes[0].failures, [{test: 'flake test', error: 'first attempt failed'}]);
    assert.ok(data.flakes[0].firstDurationMs > 0 && data.flakes[0].retryDurationMs > 0);
    assert.match(readFileSync(summary, 'utf8'), /flake\.test\.ts/);

    writeFileSync(trace, '');
    process.env.HERDR_FACTORY_TEST_FILES = 'broken';
    assert.equal(await runFullSuite(fixture, shard), 1);
    assert.equal(readFileSync(trace, 'utf8'), 'broken\nbroken\n');
    assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')).flakes, []);

    process.env.GITHUB_ACTIONS = 'false';
    writeFileSync(trace, '');
    const harness = join(root, 'test', 'run-tests.ts'), target = join(fixture, 'test', 'flake.test.ts');
    const run = (...args: string[]) => spawnSync(process.execPath, [harness, ...args, target], {
      cwd: root, encoding: 'utf8', env: process.env, windowsHide: true,
    });
    assert.equal(run().status, 1);
    assert.equal(readFileSync(trace, 'utf8'), 'flake\n');
    writeFileSync(trace, '');
    const explicit = run('--retry-failed');
    assert.equal(explicit.status, 0, explicit.stdout + explicit.stderr);
    assert.equal(readFileSync(trace, 'utf8'), 'flake\nflake\n');
  } finally {
    process.env = previous;
  }
});

test('the aggregate CI step enforces three distinct runs in seven days, with exact test and source exceptions', () => {
  const workflow = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'));
  const step = workflow.jobs.ci.steps.find((step: {run?: string}) => step.run?.startsWith('node scripts/check-ci-flakes.mjs'));
  assert.ok(step, 'Expected ci to check the committed flake ledger');
  const fixture = mkdtempSync(join(tmpdir(), 'flake-ledger-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=CI fixture', '-c', 'user.email=ci@example.invalid', ...args], {cwd: fixture});
  git('init', '-q');
  mkdirSync(join(fixture, 'test'));
  mkdirSync(join(fixture, 'src'));
  writeFileSync(join(fixture, 'test', 'brittle.test.ts'), '');
  writeFileSync(join(fixture, 'src', 'implementation.ts'), '');
  const ledger = join(fixture, 'test', 'ci-flakes.json');
  const recent = new Date().toISOString();
  const occurrences = [1, 2, 3].map(run => ({run, at: recent, file: 'test/brittle.test.ts'}));
  writeFileSync(ledger, JSON.stringify({
    sources: {'test/brittle.test.ts': ['src/implementation.ts']},
    occurrences: [...occurrences, {...occurrences[0], run: 4, at: new Date(Date.now() - 8 * 86400_000).toISOString()},
      occurrences[0]],
  }));
  git('add', '.');
  git('commit', '-qm', 'Fixture base');
  const event = join(fixture, 'event.json');
  writeFileSync(event, JSON.stringify({before: git('rev-parse', 'HEAD').toString().trim()}));
  const run = () => spawnSync(process.execPath, [join(root, 'scripts', 'check-ci-flakes.mjs')], {
    cwd: fixture, encoding: 'utf8', env: {...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event},
  });
  writeFileSync(join(fixture, 'unrelated'), 'changed');
  git('add', 'unrelated');
  git('commit', '-qm', 'Unrelated change');
  const blocked = run();
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stderr, /test\/brittle\.test\.ts.*3 runs/);
  writeFileSync(join(fixture, 'src', 'implementation.ts'), 'fixed');
  git('add', 'src');
  git('commit', '-qm', 'Fix source');
  const allowed = run();
  assert.equal(allowed.status, 0, allowed.stderr);
  // Without a listed source, the file of the same name counts, in src/ or in a module folder.
  writeFileSync(ledger, JSON.stringify({sources: {}, occurrences}));
  mkdirSync(join(fixture, 'src', 'agents'));
  writeFileSync(join(fixture, 'src', 'agents', 'brittle.ts'), 'fixed');
  git('add', 'src/agents');
  git('commit', '-qm', 'Fix the module source');
  writeFileSync(event, JSON.stringify({before: git('rev-parse', 'HEAD~1').toString().trim()}));
  const moduleSource = run();
  assert.equal(moduleSource.status, 0, moduleSource.stderr);
  // A continuation file of a split test covers the same sources.
  writeFileSync(ledger, JSON.stringify({sources: {}, occurrences: occurrences.map(row => ({...row, file: 'test/brittle-2.test.ts'}))}));
  const continuation = run();
  assert.equal(continuation.status, 0, continuation.stderr);
});

test('maintainer refresh ranks recent tests and deduplicates reports across matrix jobs and reruns', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'flake-refresh-'));
  mkdirSync(join(fixture, 'test'));
  const file = 'test/fixture.test.ts', path = join(fixture, 'test', 'ci-flakes.json');
  const sources = {[file]: ['src/implementation.ts']};
  writeFileSync(path, JSON.stringify({sources,
    occurrences: [{run: 1, at: '2026-11-25T00:00:00Z', file, failures: [{test: 'older', error: 'expired'}]}]}));
  const script = new URL('../scripts/refresh-ci-flakes.mjs', import.meta.url).href;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {mkdirSync, writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    import {refreshFlakes} from ${JSON.stringify(script)};
    const now = Date.parse('2026-12-04T00:00:00Z');
    function gh(...args) {
      if (args[0] === 'api') {
        assert.ok(args.includes('--paginate'));
        const resource = args.find(arg => arg.startsWith('repos/'));
        if (resource.endsWith('ci.yml/runs')) {
          assert.ok(args.includes('created=>=2026-11-27T00:00:00.000Z'));
          return JSON.stringify([5, 6].map(id => ({workflow_runs: [{id, created_at: '2026-12-0' + (id - 3) + 'T00:00:00Z'}]})));
        }
        return JSON.stringify([{artifacts: [
          {name: 'test-flakes-suite-1-attempt-1', created_at: '2026-12-02'},
          {name: 'test-flakes-fast-2-attempt-2', created_at: '2026-12-03'},
          {name: 'suite-failures-1'}, {name: 'test-flakes-suite-1-attempt-3', expired: true},
        ]}]);
      }
      assert.deepEqual(args.slice(0, 2), ['run', 'download']);
      const directory = args[args.indexOf('--dir') + 1], run = args[2];
      const names = args.filter((arg, index) => args[index - 1] === '--name');
      assert.equal(names.length, 2);
      for (const [index, name] of names.entries()) {
        const destination = join(directory, name);
        mkdirSync(destination, {recursive: true});
        writeFileSync(join(destination, 'flakes.json'), JSON.stringify({flakes: [{
          file: ${JSON.stringify(file)}, failures: [{test: 'brittle case', error: 'error ' + run + '/' + index}],
        }]}));
      }
      return '';
    }
    console.log(JSON.stringify(refreshFlakes(gh, now)));
  `], {cwd: fixture, encoding: 'utf8'});
  assert.deepEqual(JSON.parse(output), [{file, test: 'brittle case', count: 2, lastError: 'error 6/1'}]);
  const refreshed = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(refreshed.sources, sources);
  assert.deepEqual(refreshed.occurrences.map((entry: {run: number}) => entry.run), [5, 6]);
});
