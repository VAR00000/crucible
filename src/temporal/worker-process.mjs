import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { errorStack } from '../platform/dashboard-log.ts';
import { captureWorkerStderr, liveWorkerIdentity, recordSupervisedWorkerExit, watchWorkerExit } from '../runtime/worker-log.ts';

const launcher = process.argv[2];
const state = dirname(launcher);
const terminal = process.env.HC_TERMINAL_ID;
const identityOf = pid => { try { return liveWorkerIdentity(pid); } catch { return undefined; } };
const supervisorIdentity = identityOf(process.pid);
const started = performance.now();
const child = spawn(process.execPath, [launcher], {
  env: { ...process.env, CRUCIBLE_WORKER_SUPERVISOR: supervisorIdentity ?? '' },
  stdio: ['inherit', 'inherit', 'pipe', 'ipc'],
  windowsHide: true,
});
let spawnError;
child.on('error', error => { spawnError ??= error; });
const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
let uptimeMs;
child.once('exit', () => {
  uptimeMs = Math.round(performance.now() - started);
  if (process.stderr.writableNeedDrain) child.stderr.unpipe(process.stderr).resume();
  // A descendant can inherit the pipe. Give the worker's queued output time to drain.
  const drain = setTimeout(() => child.stderr.destroy(), 250);
  child.once('close', () => clearTimeout(drain));
});
const identity = child.pid && identityOf(child.pid);
const stderr = captureWorkerStderr(state, child.pid, identity);
child.stderr.on('data', chunk => stderr.append(chunk));
process.stderr.on('error', () => child.stderr.resume());
child.stderr.pipe(process.stderr, { end: false });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
  if (child.connected) child.send(signal, () => {});
});
const observation = child.pid && identity && watchWorkerExit(state, child.pid, identity);
const { code, signal } = await closed;
await observation;
const status = code === null || spawnError ? undefined : code >>> 0;
await recordSupervisedWorkerExit(state, terminal, child.pid, identity, status, signal ?? undefined,
  spawnError ? 'not available' : stderr.read(), uptimeMs, spawnError && errorStack(spawnError));
process.exitCode = status === undefined ? 1 : status | 0;
