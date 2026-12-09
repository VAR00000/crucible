import { EventEmitter } from 'node:events';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { isWaitingTaskQueue } from './waiting-queue.ts';

const slotChanges = new EventEmitter().setMaxListeners(0);
const firstDelay = 5_000;

export function notifySlotChange(): void {
  slotChanges.emit('change');
}

export async function waitForActivityAdmission(acquire: () => Promise<boolean>): Promise<true> {
  const ctx = Context.current();
  const isolated = isWaitingTaskQueue(ctx.info.taskQueue);
  const turn = AbortSignal.timeout(isolated ? 60_000 : 5_000);
  const signal = AbortSignal.any([ctx.cancellationSignal, turn]);
  const probe = async () => {
    signal.throwIfAborted();
    const admitted = await ctx.client.withAbortSignal(signal, acquire);
    signal.throwIfAborted();
    return admitted;
  };
  const retry = () => ApplicationFailure.create({message: 'Waiting for admission', category: 'BENIGN',
    ...(isolated ? {} : {nextRetryDelay: '5 seconds'})});
  ctx.heartbeat();
  const pulse = setInterval(() => ctx.heartbeat(), 5_000);
  try {
    // Old histories can have a waiter scheduled on the execution queue. Give it one probe per attempt.
    if (!isolated) {
      if (!await probe()) throw retry();
    } else {
      await waitForSlotChange(next => waitForGoalAdmission(probe, next), signal);
    }
    return true;
  } catch (error) {
    ctx.cancellationSignal.throwIfAborted();
    if (turn.aborted) throw retry();
    throw error;
  } finally {
    clearInterval(pulse);
  }
}

/** Watch before querying admission so a release concurrent with the probe is observed. */
export async function waitForSlotChange<T>(
  run: (wait: (milliseconds: number) => Promise<boolean>) => Promise<T>, signal: AbortSignal,
): Promise<T> {
  let changed = false;
  let wake: (() => void) | undefined;
  const notify = () => { changed = true; wake?.(); };
  slotChanges.on('change', notify);
  try {
    return await run(async milliseconds => {
      signal.throwIfAborted();
      if (!changed) await new Promise<void>((done, reject) => {
        const abort = () => { clean(); reject(signal.reason); };
        const clean = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); wake = undefined; };
        const timer = setTimeout(() => { clean(); done(); }, milliseconds);
        wake = () => { clean(); done(); };
        signal.addEventListener('abort', abort, { once: true });
      });
      const notified = changed;
      changed = false;
      return notified;
    });
  } finally {
    slotChanges.off('change', notify);
  }
}

export async function waitForGoalAdmission(
  acquire: () => Promise<boolean>, wait: (milliseconds: number) => Promise<boolean | void>,
): Promise<void> {
  let delay = firstDelay;
  while (!await acquire()) {
    delay = await wait(delay) ? firstDelay : Math.min(delay * 2, 20_000);
  }
}
