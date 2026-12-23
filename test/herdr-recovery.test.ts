import './require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { HerdrAdapter } from '../src/agents/herdr.ts';
import { processIdentity } from '../src/platform/process-identity.ts';
import { readWorkerJobScope } from '../src/platform/windows-job.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

const execute = promisify(execFile);
test('a replacement observer reattaches the same live writer after an isolated Core crash', {skip: herdrCoreSkip}, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-core-crash-'));
  const environment = { ...process.env, HC_SESSION: `factory-test-${crypto.randomUUID()}`,
    XDG_STATE_HOME: join(directory, 'state'), XDG_CONFIG_HOME: join(directory, 'config'), HC_SETTLE_MS: '0' };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) delete (environment as NodeJS.ProcessEnv)[key];
  const core = process.env.HERDR_CORE_PATH ?? defaultHerdrCorePath();
  const hc = async (...args: string[]) => JSON.parse((await execute(core, args, { env: environment, windowsHide: true, timeout: 15000 })).stdout);
  const adapter = new HerdrAdapter(core, environment);
  const invocation = { id: crypto.randomUUID(), directory, cwd: directory, executable: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync('writer.pid',String(process.pid));setInterval(()=>{},1000)`] };
  const handle = await adapter.launch(invocation);
  t.after(async () => { try { await adapter.stop(handle); } finally { await hc('server', 'stop'); } });
  assert.equal((await hc('get', '--json', handle.address)).labels['factory-invocation'], invocation.id);
  const deadline = Date.now() + 5000;
  while (!existsSync(join(directory, 'writer.pid')) && Date.now() < deadline) await setTimeout(50);
  const writer = Number(readFileSync(join(directory, 'writer.pid'), 'utf8'));
  const identity = processIdentity(writer);
  assert.ok(identity);
  const server = await hc('server', 'status');
  assert.ok(Number.isSafeInteger(server.pid) && server.pid > 0);
  if (process.platform === 'win32') await execute('taskkill.exe', ['/PID', String(server.pid), '/F'], { windowsHide: true });
  else process.kill(server.pid, 'SIGKILL');
  const replacement = new HerdrAdapter(core, environment);
  let observed;
  const recoveryDeadline = Date.now() + 15000;
  while (Date.now() < recoveryDeadline) {
    try { observed = await replacement.observe(handle); break; }
    catch { await setTimeout(100); }
  }
  assert.equal(observed?.state, 'running');
  assert.equal(processIdentity(writer), identity, 'Same writer survives Core replacement');
  assert.deepEqual(await replacement.launch(invocation), handle, 'No duplicate invocation is launched');
  const containment = JSON.parse(readFileSync(join(directory, 'containment.json'), 'utf8'));
  assert.match(containment.jobScope, /^[a-f0-9]{64}$/);
  assert.equal(containment.jobScope, readWorkerJobScope());
  assert.equal(replacement.inspectInvocationProcesses(invocation), 'LIVE');
  assert.equal(processIdentity(writer), identity, 'Read-only inspection leaves the exact live writer in place');
  await replacement.stop(handle);
  assert.equal(replacement.inspectInvocationProcesses(invocation), 'NO_LIVE_PROCESSES');
});
