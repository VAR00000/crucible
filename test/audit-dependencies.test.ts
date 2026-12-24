import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {parse} from 'yaml';
import {auditWithRetry, evaluateAudit, main, parseAuditAllowlist, runNpmAudit} from '../scripts/audit-dependencies.mjs';

const today = '2026-12-11';
const advisory = (id: string, severity: string, name = 'left-pad') =>
  ({source: 1, name, dependency: name, title: 'Problem in ' + name, url: 'https://github.com/advisories/' + id, severity});
const report = (...vias: ReturnType<typeof advisory>[]) => ({
  auditReportVersion: 2,
  vulnerabilities: Object.fromEntries(vias.map(via => [via.name, {name: via.name, severity: via.severity, via: [via, 'transitive-name']}])),
  metadata: {},
});
const high = advisory('GHSA-2345-6789-cfgh', 'high');
const devCritical = advisory('GHSA-jmpq-rvwx-2345', 'critical', 'dev-tool');
const moderate = advisory('GHSA-cfgh-jmpq-rvwx', 'moderate', 'minor');
const allow = (...entries: object[]) => JSON.stringify(entries);

test('high and critical production advisories fail; dev-only and lower ones only warn', () => {
  const result = evaluateAudit({production: report(high, moderate), all: report(high, moderate, devCritical), today});
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!, /GHSA-2345-6789-cfgh \(high\) in left-pad/);
  assert.ok(result.warnings.some(line => /below high: GHSA-cfgh-jmpq-rvwx/.test(line)));
  assert.ok(result.warnings.some(line => /Development dependency advisory: GHSA-jmpq-rvwx-2345 \(critical\)/.test(line)));
  assert.deepEqual(evaluateAudit({production: report(), all: report(devCritical), today}).errors, []);
});

test('an allowlisted advisory passes with its reason until it expires', () => {
  const entry = {id: high.url.split('/').at(-1), reason: 'Only reached from the test fixture loader.', expires: '2027-01-31'};
  const accepted = evaluateAudit({production: report(high), all: report(high), allowlist: allow(entry), today});
  assert.deepEqual(accepted.errors, []);
  assert.match(accepted.accepted[0]!, /Accepted until 2027-01-31: GHSA-2345-6789-cfgh.*Reason: Only reached/);
  const expired = evaluateAudit({production: report(high), all: report(high), allowlist: allow({...entry, expires: '2026-12-10'}), today});
  assert.ok(expired.errors.some(line => /expired on 2026-12-10/.test(line)));
  assert.ok(expired.errors.some(line => /Production dependency advisory: GHSA-2345-6789-cfgh/.test(line)));
  const stale = evaluateAudit({production: report(), all: report(), allowlist: allow(entry), today});
  assert.deepEqual(stale.errors, []);
  assert.match(stale.warnings[0]!, /no longer reports\. Remove the entry/);
});

test('allowlist entries need a GHSA id, a reason and an expiry within a year', () => {
  const problems = (content: string) => parseAuditAllowlist(content, today).problems;
  assert.deepEqual(problems('[]'), []);
  assert.match(problems('{')[0]!, /not valid JSON/);
  assert.match(problems('{}')[0]!, /must be a JSON array/);
  assert.match(problems(allow({id: 'CVE-2026-1', reason: 'x', expires: '2027-01-01'}))[0]!, /GitHub advisory ID/);
  assert.match(problems(allow({id: 'GHSA-2345-6789-cfgh', reason: ' ', expires: '2027-01-01'}))[0]!, /needs a reason/);
  assert.match(problems(allow({id: 'GHSA-2345-6789-cfgh', reason: 'x', expires: '2027-02-30'}))[0]!, /YYYY-MM-DD/);
  assert.match(problems(allow({id: 'GHSA-2345-6789-cfgh', reason: 'x', expires: '2028-01-01'}))[0]!, /more than a year/);
  const twice = {id: 'GHSA-2345-6789-cfgh', reason: 'x', expires: '2027-01-01'};
  assert.match(problems(allow(twice, twice))[0]!, /listed twice/);
  assert.deepEqual(problems(readFileSync(new URL('../audit-allowlist.json', import.meta.url), 'utf8')), []);
});

test('npm audit output is classified as a report, a registry outage or a failure, and only outages retry', () => {
  const npmCli = join(mkdtempSync(join(tmpdir(), 'audit-npm-')), 'npm-cli.js');
  writeFileSync(npmCli, '');
  const answers: object[] = [];
  const calls: string[][] = [];
  const spawn = (_command: string, args: string[]) => {
    calls.push(args.slice(1));
    const answer = answers.shift()!;
    return {stdout: JSON.stringify(answer), stderr: '', status: 1};
  };
  const options = {env: {...process.env, npm_execpath: npmCli}, spawn, retryDelayMs: 0};
  answers.push(report(high));
  assert.ok('report' in runNpmAudit(['--omit=dev'], options));
  assert.deepEqual(calls.at(-1), ['audit', '--json', '--omit=dev']);
  answers.push({error: {code: 'ENOLOCK', summary: 'This command requires an existing lockfile.'}});
  assert.deepEqual(runNpmAudit([], options), {failure: 'ENOLOCK: This command requires an existing lockfile.'});
  answers.push({message: '503 Service Unavailable - POST https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', statusCode: 503, error: {summary: ''}});
  assert.match((runNpmAudit([], options) as {outage: string}).outage, /503 Service Unavailable/);
  answers.push({message: '404 Not Found', statusCode: 404, error: {summary: ''}});
  assert.ok('failure' in runNpmAudit([], options));

  calls.length = 0;
  // npm's own shape for a network error: the code is only in the message.
  const offline = (reason: string) => ({message: 'request to https://registry.npmjs.org/-/npm/v1/security/advisories/bulk failed, reason: ' + reason, error: {summary: '', detail: ''}});
  for (const reason of ['getaddrinfo ENOTFOUND registry.npmjs.org', 'connect ECONNREFUSED 127.0.0.1:9', 'read ECONNRESET'])
    assert.match((answers.push(offline(reason)), runNpmAudit([], options) as {outage: string}).outage, /^E[A-Z]+: request to/);
  calls.length = 0;
  answers.push(offline('getaddrinfo ENOTFOUND registry.npmjs.org'), report());
  assert.ok('report' in auditWithRetry([], options));
  assert.equal(calls.length, 2);
  calls.length = 0;
  answers.push({error: {code: 'ENOLOCK', summary: 'no lockfile'}});
  assert.ok('failure' in auditWithRetry([], options));
  assert.equal(calls.length, 1);
  const seen: object[] = [];
  answers.push(report());
  runNpmAudit([], {...options, env: {...options.env, npm_config_omit: 'dev', npm_config_production: 'true'},
    spawn: (command: string, args: string[], spawnOptions: {env: object}) => (seen.push(spawnOptions.env), spawn(command, args))});
  assert.ok(!('npm_config_omit' in seen[0]!) && !('npm_config_production' in seen[0]!), 'user omit settings are dropped');
  calls.length = 0;
  answers.push({error: {code: 'ENOLOCK', summary: 'no lockfile'}});
  assert.ok('failure' in auditWithRetry([], options));
  assert.equal(calls.length, 1);
});

test('the command fails on findings, and fails or warns on an outage as asked', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'audit-deps-'));
  const quiet = <T>(run: () => T) => {
    const {log, error} = console;
    console.log = console.error = () => {};
    try { return run(); } finally { Object.assign(console, {log, error}); }
  };
  const passes = (production: object, all = production) => (args: string[]) => ({report: args.includes('--omit=dev') ? production : all});
  assert.equal(quiet(() => main([], {cwd, today, run: passes(report(high))})), 1);
  assert.equal(quiet(() => main([], {cwd, today, run: passes(report(), report(devCritical))})), 0);
  const outage = () => ({outage: 'ETIMEDOUT: request timed out'});
  assert.equal(quiet(() => main([], {cwd, today, run: outage})), 1);
  assert.equal(quiet(() => main(['--on-outage=warn'], {cwd, today, run: outage})), 0);
  assert.equal(quiet(() => main(['--on-outage=warn'], {cwd, today, run: () => ({failure: 'ENOLOCK: no lockfile'})})), 1);
  writeFileSync(join(cwd, 'audit-allowlist.json'), allow({id: 'GHSA-2345-6789-cfgh', reason: 'x', expires: '2026-01-01'}));
  assert.equal(quiet(() => main(['--on-outage=warn'], {cwd, today, run: outage})), 1, 'an expired entry fails without the registry');
  assert.equal(quiet(() => main(['--strict'], {cwd, today, run: outage})), 2);
});

// The CI export runs with public main's .github/, which lacks these workflows until they are published.
const unpublished = !existsSync(new URL('../.github/workflows/security.yml', import.meta.url)) &&
  'the CI export uses public main\'s workflows, which predate the security workflow' ||
  parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')).jobs.audit &&
  'the CI export uses the base commit\'s ci.yml, which still audits in its own job';

test('public CI gates on the production audit, and the weekly security workflow scans with CodeQL', {skip: unpublished}, () => {
  type Job = {if?: string; needs?: string[]; 'runs-on': string; permissions?: Record<string, string>;
    steps: {run?: string; uses?: string; with?: Record<string, unknown>}[]};
  const read = (name: string) => parse(readFileSync(new URL('../.github/workflows/' + name, import.meta.url), 'utf8'));
  const ci = read('ci.yml') as {permissions: Record<string, string>; jobs: Record<string, Job>};
  assert.ok(ci.jobs.ci!.needs!.includes('check'));
  assert.ok(ci.jobs.check!.steps.some(step => step.run === 'node scripts/audit-dependencies.mjs --on-outage=warn'));
  assert.ok(!JSON.stringify(ci).includes('security-events'), 'CI never asks for security-events');

  const security = read('security.yml') as {on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, Job>};
  assert.ok(security.on.pull_request !== undefined && security.on.schedule, 'CodeQL runs on pull requests and weekly');
  assert.deepEqual(security.permissions, {contents: 'read'});
  for (const [name, job] of Object.entries(security.jobs)) {
    assert.match(job.if ?? '', /github\.repository == 'VAR00000\/crucible'/, name);
    assert.equal(job.permissions?.['security-events'], name === 'codeql' ? 'write' : undefined, name);
  }
  const codeql = security.jobs.codeql!;
  const init = codeql.steps.find(step => step.uses?.startsWith('github/codeql-action/init@'));
  assert.equal(init?.with?.languages, 'javascript-typescript');
  assert.equal(init?.with?.queries, 'security-extended');
  assert.ok(codeql.steps.some(step => step.uses?.startsWith('github/codeql-action/analyze@')));
  if (existsSync(new URL('../.github/workflows/security.yml', import.meta.url)) && JSON.stringify(codeql).includes('sarif-output'))
    assert.equal(codeql.steps.at(-1)!.run, 'node scripts/code-scan-findings.mjs "$RESULTS"', 'a finding fails the scan');
  assert.match(security.jobs.audit!.if!, /schedule/);
  assert.ok(security.jobs.audit!.steps.some(step => step.run === 'node scripts/audit-dependencies.mjs'), 'the weekly audit fails on an outage');
});
