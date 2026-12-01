import {readProcessIdentity} from './windows-job.ts';

/** Read actual Windows process creation time; a reused PID is a different owner. */
export function processIdentity(pid: number, remainingMs?:()=>number): string | undefined {
  return readProcessIdentity(pid,remainingMs);
}
