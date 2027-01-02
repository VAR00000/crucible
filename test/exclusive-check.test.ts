import './require-harness.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { loadProject, projectCheckInvocations } from '../src/project/project.ts';
import {exclusiveCheckKey} from '../src/contracts/exclusive-check-key.ts';
import { serializedCheck } from '../src/checks/serialized-check.ts';

test('an exclusive check carries one lock identity for Runner checks and Developer runs', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-exclusive-'));
  writeFileSync(join(root, 'herdr-factory.json'), JSON.stringify({ id: 'ex', repo: '.', target: 'main', checks: [
    { name: 'full', executable: 'npm', args: ['test'], tier: 'full', exclusive: true },
    { name: 'unit', executable: 'npm', args: ['run', 'unit'] }] }));
  const project = loadProject(join(root, 'herdr-factory.json'));
  assert.equal(project.checks[0]!.exclusive, true);
  const key = exclusiveCheckKey(project.repo, 'full');
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(exclusiveCheckKey(project.repo.toUpperCase(), 'full') === key, process.platform === 'win32');
  assert.notEqual(exclusiveCheckKey(project.repo, 'unit'), key);
  const [full, unit] = projectCheckInvocations({ id: 'a', directory: join(root, 'a'), cwd: root }, project.checks, 1000, true, undefined, undefined, project.repo);
  assert.equal(full!.exclusiveCheck, key);
  assert.equal(unit!.exclusiveCheck, undefined);
  assert.ok(serializedCheck(root, project.checks[0]!, project.repo).args.includes('--exclusive=' + key));
  assert.ok(!serializedCheck(root, project.checks[1]!, project.repo).args.some(arg => arg.startsWith('--exclusive')));
  writeFileSync(join(root, 'herdr-factory.json'), JSON.stringify({ id: 'ex', repo: '.', target: 'main', checks: [
    { name: 'full', executable: 'npm', args: ['test'], exclusive: 'yes' }] }));
  assert.throws(() => loadProject(join(root, 'herdr-factory.json')), /Invalid project check command/);
});

test('exclusive check holders never overlap and the lock is released when its owner exits', {
  skip: process.platform !== 'win32' && 'needs the native Windows job helper',
  timeout: 60_000,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-exclusive-run-'));
  const log = join(root, 'log.txt');
  // A private key: never the key of a real project check.
  const key = createHash('sha256').update(randomUUID()).digest('hex');
  const module = new URL('../src/platform/windows-job.ts', import.meta.url).href;
  const holder = (name: string) => spawn(process.execPath, ['--input-type=module', '-e',
    `const {acquireExclusiveCheck}=await import(${JSON.stringify(module)});const fs=await import('node:fs');
     await acquireExclusiveCheck(${JSON.stringify(key)},'test-holder-${name}');
     fs.appendFileSync(${JSON.stringify(log)},'start ${name}\\n');
     await new Promise(done=>setTimeout(done,1500));
     fs.appendFileSync(${JSON.stringify(log)},'end ${name}\\n');`], { stdio: 'inherit', windowsHide: true });
  const first = holder('a'), second = holder('b');
  const [[firstCode], [secondCode]] = await Promise.all([once(first, 'exit'), once(second, 'exit')]);
  assert.equal(firstCode, 0); assert.equal(secondCode, 0);
  const lines = readFileSync(log, 'utf8').trim().split(/\r?\n/);
  assert.equal(lines.length, 4);
  assert.match(lines[0]!, /^start (a|b)$/);
  assert.equal(lines[1], lines[0]!.replace('start', 'end'), 'the second holder starts only after the first ends');
});

const windows = { skip: process.platform !== 'win32' && 'needs the native Windows job helper', timeout: 90_000 };
const jobModule = new URL('../src/platform/windows-job.ts', import.meta.url).href;
/** A child process that takes the exclusive check (optionally within a budget), logs, holds it, and exits. */
const holderScript = (key: string, log: string, name: string, budget = 0, holdMs = 0, goneFile = '') => [
  `const {acquireExclusiveCheck}=await import(${JSON.stringify(jobModule)});const fs=await import('node:fs');`,
  `const note=text=>fs.appendFileSync(${JSON.stringify(log)},text+String.fromCharCode(10));`,
  `try{await acquireExclusiveCheck(${JSON.stringify(key)},'test-holder-${name}',${budget});}catch(error){note('refused ${name}: '+error.message);process.exit(0);}`,
  (goneFile?`{const pid=Number(fs.readFileSync(${JSON.stringify(goneFile)},'utf8'));try{process.kill(pid,0);note('overlap: check '+pid+' still running');}catch{}}`:'')+`note('start ${name}');await new Promise(done=>setTimeout(done,${holdMs}));note('end ${name}');`].join('');
const lines = (log: string) => readFileSync(log, 'utf8').trim().split(/\r?\n/);

test('waiting for an exclusive check is bounded by the check budget', windows, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-exclusive-budget-')), log = join(root, 'log.txt');
  const key = createHash('sha256').update(randomUUID()).digest('hex');
  const first = spawn(process.execPath, ['--input-type=module', '-e', holderScript(key, log, 'a', 0, 8000)], { stdio: 'inherit', windowsHide: true });
  while (!existsSync(log)) await new Promise(done => setTimeout(done, 100));
  const started = Date.now();
  const second = spawn(process.execPath, ['--input-type=module', '-e', holderScript(key, log, 'b', 1500)], { stdio: 'inherit', windowsHide: true });
  await once(second, 'exit');
  assert.ok(Date.now() - started < 6000, 'the queued check gave up within its budget');
  assert.match(lines(log)[1]!, /^refused b: Exclusive check was not admitted within its check budget \(1500 ms\)/);
  await once(first, 'exit');
});

test('a Developer run keeps the exclusive check until its contained check stops, even when its wrapper is killed', windows, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-exclusive-wrapper-')), log = join(root, 'log.txt'), workspace = join(root, 'ws');
  mkdirSync(workspace);
  const key = createHash('sha256').update(randomUUID()).digest('hex');
  const cli = fileURLToPath(new URL('../src/serialized-check-cli.ts', import.meta.url));
  const inner = `const fs=require('node:fs'),note=text=>fs.appendFileSync(${JSON.stringify(log)},text+String.fromCharCode(10));fs.writeFileSync(${JSON.stringify(log+'.pid')},String(process.pid));note('start check');setTimeout(()=>note('end check'),4000);`;
  const wrapper = spawn(process.execPath, [cli, '--exclusive=' + key, workspace, process.execPath, '-e', inner], { stdio: 'ignore', windowsHide: true });
  while (!existsSync(log)) await new Promise(done => setTimeout(done, 100));
  wrapper.kill();
  await once(wrapper, 'exit');
  const next = spawn(process.execPath, ['--input-type=module', '-e', holderScript(key, log, 'runner', 0, 0, log+'.pid')], { stdio: 'inherit', windowsHide: true });
  await once(next, 'exit');
  // Killing the wrapper also ends its contained check; the next holder starts only once that check process is gone.
  const seen = lines(log).filter(line => line !== 'end check');
  assert.deepEqual(seen, ['start check', 'start runner', 'end runner'], 'the Runner never overlapped the contained check');
});

test('a queued Developer check whose requesting wrapper is gone never launches', windows, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-exclusive-queued-')), log = join(root, 'log.txt'), workspace = join(root, 'ws');
  mkdirSync(workspace);
  const key = createHash('sha256').update(randomUUID()).digest('hex');
  const owner = spawn(process.execPath, ['--input-type=module', '-e', holderScript(key, log, 'owner', 0, 6000)], { stdio: 'inherit', windowsHide: true });
  while (!existsSync(log)) await new Promise(done => setTimeout(done, 100));
  // The native check outlives its requester, as it can when only the wrapper is stopped.
  const requester = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore', windowsHide: true });
  await new Promise(done => setTimeout(done, 300));
  const { readProcessIdentity, windowsJobExecutable } = await import('../src/platform/windows-job.ts');
  const { checkWorkspaceKey } = await import('../src/checks/serialized-check.ts');
  const inner = `require('node:fs').appendFileSync(${JSON.stringify(log)},'launched'+String.fromCharCode(10));`;
  const helper = spawn(windowsJobExecutable(), ['check', checkWorkspaceKey(workspace), workspace, process.execPath, '-e', inner],
    { cwd: workspace, stdio: 'ignore', windowsHide: true, env: { ...process.env, HERDR_FACTORY_EXCLUSIVE_CHECK: key,
      HERDR_FACTORY_EXCLUSIVE_OWNER: `${requester.pid}|${readProcessIdentity(requester.pid!)}` } });
  const helperExit = once(helper, 'exit');
  await new Promise(done => setTimeout(done, 1000));
  requester.kill();
  await once(requester, 'exit');
  await once(owner, 'exit');
  const [code] = await helperExit;
  assert.notEqual(code, 0, 'the abandoned request ends without running');
  assert.deepEqual(lines(log), ['start owner', 'end owner'], 'the abandoned request did not run its command');
});
