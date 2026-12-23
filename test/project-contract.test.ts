import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import type {CiCheck, CiReceipt} from '../src/checks/ci-check.ts';
import {computeContractCoverage, loadProjectContract, parseProjectContract} from '../src/project/project-contract.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';

const yaml = `api:
  - name: add
    kind: function
    signature: "add(a: number, b: number): number"
    stage: design
    ticket: T-1
invariants:
  - {id: INV-1, text: Keep imports within the module, kind: checkable, method: import-contract, stage: design, ticket: T-1}
  - {id: INV-2, text: Add both operands, kind: testable, test_tag: add, stage: build, ticket: T-2}
  - {id: INV-3, text: Run the lint, kind: checkable, method: lint-rule, stage: build, ticket: T-2}
  - {id: INV-4, text: Store the receipt, kind: checkable, method: file-structure, stage: build, ticket: T-2}
  - {id: INV-5, text: Accept zero, kind: testable, test_tag: zero, stage: build, ticket: T-2}
  - {id: INV-6, text: Handle negatives, kind: testable, test_tag: negative, stage: build, ticket: T-2}
  - {id: INV-7, text: Handle overflow, kind: testable, test_tag: overflow, stage: build, ticket: T-2}
  - {id: INV-8, text: Fail lint, kind: checkable, method: grep, stage: build, ticket: T-2}
ambiguities:
  - question: How should large numbers be handled?
    decision: Use normal number semantics
    confidence: medium
    alternatives: [Use big integers]
    stage: design
    ticket: 1
`;

test('loads an existing contract without rewriting it', t => {
  const repo = mkdtempSync(join(tmpdir(), 'crucible-contract-'));
  t.after(() => rmSync(repo, {recursive: true, force: true}));
  const path = join(repo, '.factory', 'contract.yaml');
  mkdirSync(join(repo, '.factory'));
  writeFileSync(path, '# retained comment\n' + yaml);
  const contract = loadProjectContract(repo);
  assert.deepEqual(contract.api[0], {
    name: 'add', kind: 'function', signature: 'add(a: number, b: number): number', stage: 'design', ticket: 'T-1',
  });
  assert.equal(contract.invariants.length, 8);
  assert.deepEqual(contract.ambiguities[0]?.alternatives, ['Use big integers']);
  assert.equal(contract.ambiguities[0]?.ticket, 1);
  assert.equal(readFileSync(path, 'utf8'), '# retained comment\n' + yaml);
});

for (const [label, input, field, reason] of [
  ['syntax', 'api: [\n', 'YAML', 'sequence'],
  ['YAML duplicate', yaml + 'api: []\n', 'YAML', 'unique'],
  ['root shape', '[]', 'contract', 'mapping'],
  ['unknown field', yaml + 'extra: true\n', 'extra', 'unknown field'],
  ['required section', yaml.replace('api:', 'other:'), 'api', 'required'],
  ['section shape', yaml.replace(/^api:[\s\S]*?invariants:/, 'api: {}\ninvariants:'), 'api', 'list'],
  ['item shape', yaml.replace(/^api:[\s\S]*?invariants:/, 'api: [add]\ninvariants:'), 'api[0]', 'mapping'],
  ['API name', yaml.replace('name: add', 'name: 0'), 'api[0].name', 'non-empty string'],
  ['API kind', yaml.replace('kind: function', 'kind: ""'), 'api[0].kind', 'non-empty string'],
  ['API signature', yaml.replace(/signature: .+/, 'signature: "first\\nsecond"'), 'api[0].signature', 'one line'],
  ['invariant ID', yaml.replace('INV-1', 'A-1'), 'invariants[0].id', 'INV-1'],
  ['invariant duplicate', yaml.replace('INV-2', 'INV-1'), 'invariants[1].id', 'duplicate'],
  ['invariant text', yaml.replace('Keep imports within the module', 'true'), 'invariants[0].text', 'non-empty string'],
  ['invariant kind', yaml.replace('kind: checkable', 'kind: unknown'), 'invariants[0].kind', 'checkable or testable'],
  ['invariant method', yaml.replace('method: import-contract', 'method: shell'), 'invariants[0].method', 'code-inspection'],
  ['missing method', yaml.replace('method: import-contract, ', ''), 'invariants[0].method', 'required'],
  ['missing tag', yaml.replace('test_tag: add, ', ''), 'invariants[1].test_tag', 'required'],
  ['invalid tag', yaml.replace('test_tag: add', 'test_tag: false'), 'invariants[1].test_tag', 'non-empty string'],
  ['test tag on checkable', yaml.replace('method: import-contract', 'method: import-contract, test_tag: imports'), 'invariants[0].test_tag', 'unknown field'],
  ['method on testable', yaml.replace('test_tag: add', 'test_tag: add, method: grep'), 'invariants[1].method', 'unknown field'],
  ['ambiguity question', yaml.replace('question: How should large numbers be handled?', 'question: ""'), 'ambiguities[0].question', 'non-empty string'],
  ['ambiguity decision', yaml.replace('decision: Use normal number semantics', 'decision: ""'), 'ambiguities[0].decision', 'non-empty string'],
  ['ambiguity confidence', yaml.replace('confidence: medium', 'confidence: certain'), 'ambiguities[0].confidence', 'low, medium or high'],
  ['ambiguity alternatives', yaml.replace('[Use big integers]', '[true]'), 'ambiguities[0].alternatives[0]', 'non-empty string'],
  ['provenance stage', yaml.replace('    stage: design\n',''), 'api[0].stage', 'required'],
  ['provenance ticket', yaml.replace('ticket: T-1','ticket: -1'), 'api[0].ticket', 'positive integer'],
] as const) {
  test('reports the line and field for ' + label, () => {
    assert.throws(() => parseProjectContract(input), (error: unknown) =>
      error instanceof Error && /^\.factory\/contract\.yaml line [1-9]\d*, /.test(error.message) &&
      error.message.includes(', ' + field + ': ') && error.message.includes(reason));
  });
}

const checks = ['INV-1', 'INV-3', 'INV-8'].map(name => ({name}));
const tests = [
  {tags: ['add', 'shared'], status: 'passed'},
  {tags: ['add', 'negative'], status: 'failed'},
  {tags: ['zero'], status: 'not-run'},
] as const;

test('computes proof only from a passing configured check or an observed passing tagged test', () => {
  const coverage = computeContractCoverage(parseProjectContract(yaml), checks, [
    {name: 'INV-1', exitCode: 0}, {name: 'INV-4', exitCode: 0}, {name: 'INV-8', exitCode: 1},
  ], tests);
  assert.deepEqual(coverage, {
    proven: ['INV-1', 'INV-2'],
    pending: ['INV-3', 'INV-5', 'INV-6', 'INV-8'],
    missing: ['INV-4', 'INV-7'],
  });
});

test('contract check reports the latest goal evidence in text and JSON', t => {
  const root = mkdtempSync(join(tmpdir(), 'crucible-contract-cli-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const repo = join(root, 'project');
  const state = join(root, 'state');
  mkdirSync(join(repo, '.factory'), {recursive: true});
  mkdirSync(state);
  const env = {...process.env, LOCALAPPDATA: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'gitconfig')};
  const git = spawnSync('git', ['init', '-b', 'main'], {cwd: repo, env, encoding: 'utf8'});
  assert.equal(git.status, 0, git.stderr);
  const config = join(repo, 'crucible.json');
  const ciCheck: CiCheck = {kind: 'ci', name: 'INV-1', provider: 'github-actions', remote: 'origin',
    branchPrefix: 'fixture-ci', workflow: 'checks.yml'};
  writeFileSync(config, JSON.stringify({
    id: 'sample', repo: '.', target: 'main', checks: [ciCheck,
      ...checks.slice(1).map(({name}) => ({name, executable: 'fixture-check', args: []}))],
  }));
  const path = join(repo, '.factory', 'contract.yaml');
  writeFileSync(path, yaml);
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  store.registerProject(loadProject(config));
  const older = store.createIntake('sample', 'Earlier goal');
  const current = store.createIntake('sample', 'Current goal');
  store.close();

  const artifacts = (goal: string) => join(state, 'native', goal, 'artifacts');
  const padding = ' '.repeat(1024 * 1024);
  const receipt = (goal: string, index: number, name: string, resultId: string, stdin?: string) => {
    const directory = join(artifacts(goal), 'outcome', 'check-' + index);
    mkdirSync(directory, {recursive: true});
    writeFileSync(join(directory, 'invocation.json'), JSON.stringify({id: 'receipt-' + index, checkName: name, stdin}));
    writeFileSync(join(directory, 'result.json'), JSON.stringify({id: resultId, exitCode: 0}));
    return directory;
  };
  receipt(older.id, 0, 'INV-3', 'receipt-0');
  receipt(current.id, 1, 'INV-8', 'different-receipt');
  const resultsPath = join(artifacts(current.id), 'test-results.json');
  writeFileSync(resultsPath, JSON.stringify(tests));

  const cli = fileURLToPath(new URL('../scripts/crucible.mjs', import.meta.url));
  const commandIn = (directory: string, ...args: string[]) =>
    spawnSync(process.execPath, [cli, 'contract', 'check', '--state', directory, ...args],
    {cwd: repo, env, encoding: 'utf8'});
  const command = (...args: string[]) => commandIn(state, ...args);
  const readCoverage = () => {
    const result = command('sample', '--json');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).coverage;
  };
  assert.deepEqual(readCoverage().pending, ['INV-1', 'INV-3', 'INV-5', 'INV-6', 'INV-8']);
  const localDirectory = receipt(current.id, 2, 'INV-3', 'receipt-2', padding);
  assert.deepEqual(readCoverage().proven, ['INV-2', 'INV-3']);
  const identity = '00000000-0000-4000-8000-000000000001';
  const ciDirectory = join(artifacts(current.id), 'outcome', 'check-ci-' + identity);
  mkdirSync(ciDirectory, {recursive: true});
  const ciReceipt: CiReceipt = {
    check: ciCheck, candidate: 'a'.repeat(40), base: 'b'.repeat(40), policyHash: 'c'.repeat(64),
    directory: ciDirectory, identity, branch: ciCheck.branchPrefix + '/' + identity,
    status: 'failed', conclusion: 'failure', startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T00:01:00Z',
  };
  const ciEvidence = join(ciDirectory, 'ci-evidence.json');
  writeFileSync(ciEvidence, JSON.stringify(ciReceipt));
  assert.ok(readCoverage().pending.includes('INV-1'));
  const passedCi = JSON.stringify({...ciReceipt, status: 'passed', conclusion: 'success'}) + padding;
  writeFileSync(ciEvidence, passedCi);
  const plain = command();
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /Contract is valid/);
  assert.match(plain.stdout, /3 of 8 invariants proven; pending: INV-5, INV-6, INV-8; missing: INV-4, INV-7/);
  const setupStatus = (...args: string[]) => spawnSync(process.execPath,
    [cli, 'setup', 'status', '--state', state, 'sample', ...args], {cwd: repo, env, encoding: 'utf8'});
  const status = setupStatus();
  assert.equal(status.status, 0, status.stderr);
  const summary = plain.stdout.split('\n')[1];
  assert.ok(status.stdout.split('\n').includes('Contract coverage · ' + summary));
  const statusJson = setupStatus('--json');
  assert.equal(statusJson.status, 0, statusJson.stderr);
  assert.equal(JSON.parse(statusJson.stdout).contractCoverage.summary, summary);

  const json = command('sample', '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), {
    valid: true, goal: current.id, coverage: {
      total: 8, proven: ['INV-1', 'INV-2', 'INV-3'], pending: ['INV-5', 'INV-6', 'INV-8'], missing: ['INV-4', 'INV-7'],
    },
  });
  assert.equal(readFileSync(path, 'utf8'), yaml);

  const ciCopy = join(artifacts(current.id), 'outcome', `ci-${identity}.json`);
  writeFileSync(ciCopy, passedCi);
  rmSync(ciEvidence);
  assert.deepEqual(readCoverage().proven, ['INV-1', 'INV-2', 'INV-3']);

  const localResult = join(localDirectory, 'result.json');
  const completed = readFileSync(localResult, 'utf8');
  writeFileSync(localResult, completed + padding);
  writeFileSync(resultsPath, JSON.stringify(tests) + padding);
  writeFileSync(path, '#' + padding + '\n' + yaml);
  assert.deepEqual(readCoverage().proven, ['INV-1', 'INV-2', 'INV-3']);

  for (const file of [localResult, ciCopy, resultsPath]) writeFileSync(file, '{');
  const unreadable = readCoverage();
  assert.deepEqual(unreadable.proven, []);
  assert.deepEqual(unreadable.pending, ['INV-1', 'INV-2', 'INV-3', 'INV-5', 'INV-6', 'INV-7', 'INV-8']);
  assert.deepEqual(unreadable.missing, ['INV-4']);
  for (const [id, file] of [['INV-1', ciCopy], ['INV-2', resultsPath], ['INV-3', localResult]]) {
    assert.ok(unreadable.pendingReasons[id!][0].startsWith(file + ' could not be read: '));
  }
  assert.equal(unreadable.pendingReasons['INV-8'], undefined);
  const unreadableText = command();
  assert.equal(unreadableText.status, 0, unreadableText.stderr);
  assert.ok(unreadableText.stdout.includes(unreadable.pendingReasons['INV-3'][0]));

  const manifest = join(localDirectory, 'invocation.json');
  rmSync(manifest);
  mkdirSync(manifest);
  assert.ok(readCoverage().pendingReasons['INV-3'][0].startsWith(manifest + ' could not be read: '));

  const stateWithoutDatabase = join(root, 'unused');
  const withoutState = commandIn(stateWithoutDatabase, config, '--json');
  assert.equal(withoutState.status, 0, withoutState.stderr);
  assert.deepEqual(JSON.parse(withoutState.stdout), {valid: true, goal: null, coverage: {
    total: 8, proven: [], pending: ['INV-1', 'INV-3', 'INV-8'], missing: ['INV-2', 'INV-4', 'INV-5', 'INV-6', 'INV-7'],
  }});
  assert.equal(existsSync(stateWithoutDatabase), false);

  writeFileSync(path, yaml.replace('confidence: medium', 'confidence: 1'));
  const invalid = command(config, '--json');
  assert.equal(invalid.status, 1);
  assert.match(JSON.parse(invalid.stdout).error, /line 19, ambiguities\[0\]\.confidence/);
  const invalidText = command(repo);
  assert.equal(invalidText.status, 1);
  assert.match(invalidText.stderr, /line 19, ambiguities\[0\]\.confidence/);
  rmSync(path);
  const absent = setupStatus();
  assert.equal(absent.status, 0, absent.stderr);
  assert.match(absent.stdout, /^Contract coverage · no contract\n  \.factory\/contract\.yaml records project invariants/m);
  mkdirSync(path);
  const unreadableContract = command(config, '--json');
  assert.equal(unreadableContract.status, 1);
  assert.deepEqual(JSON.parse(unreadableContract.stdout), {valid: false, error: path + ' could not be read: expected a regular file'});
});

test('an open ambiguity names what it leaves undecided and carries no confidence', () => {
  const open = yaml.replace('    decision: Use normal number semantics\n    confidence: medium\n', '    about: input-format\n');
  const contract = parseProjectContract(open);
  assert.deepEqual(contract.ambiguities[0], {question: 'How should large numbers be handled?', about: 'input-format',
    alternatives: ['Use big integers'], stage: 'design', ticket: 1});
  assert.throws(() => parseProjectContract(open.replace('    about: input-format\n', '')), /ambiguities\[0\]\.about: required field/);
  assert.throws(() => parseProjectContract(open.replace('about: input-format', 'about: output')), /input-format or state-model/);
  assert.throws(() => parseProjectContract(open.replace('    about: input-format\n', '    about: input-format\n    confidence: low\n')),
    /ambiguities\[0\]\.confidence: an open ambiguity/);
});
