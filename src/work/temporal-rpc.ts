import { isGrpcDeadlineError, isGrpcServiceError } from '@temporalio/client';
export {runStartedAt} from '../contracts/temporal-run.ts';

export const temporalConnectTimeout = 15_000;
export const temporalWorkflowTimeout = 25_000;

export class TemporalRpcError extends Error {
  constructor(operation: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const details = cause instanceof Error && isGrpcServiceError(cause.cause) ? cause.cause.message : undefined;
    super(operation + ': ' + (details && details !== message ? `${message} (${details})` : message), { cause });
  }
}

export class TemporalConnectionError extends TemporalRpcError {
  readonly address:string;
  constructor(address:string,cause:unknown) {
    super('Temporal connection unavailable at '+address,cause);
    this.address=address;
  }
}

export async function temporalRpc<T>(operation: string, use: () => Promise<T>): Promise<T> {
  try { return await use(); }
  catch (error) { throw new TemporalRpcError(operation, error); }
}

export function readbackUnavailable(error: unknown): boolean {
  if (isGrpcDeadlineError(error)) return true;
  for (let current = error; current instanceof Error; current = current.cause) {
    if (!isGrpcServiceError(current)) continue;
    // UNAVAILABLE, or CANCELLED: Temporal 1.32 answers a readback whose persistence call outlived the deadline this way.
    if (current.code === 14 || current.code === 1) return true;
    // UNKNOWN with this text: Temporal 1.33 answers so while its database is away, and hides the cause behind a hash.
    if (current.code === 2 && current.details.startsWith('something went wrong, please retry')) return true;
  }
  return false;
}

export async function temporalReadbackRpc<T>(operation: string, use: () => Promise<T>): Promise<T> {
  try { return await use(); }
  catch (error) {
    if (!readbackUnavailable(error)) throw error;
    throw new TemporalRpcError(operation, error);
  }
}

/**
 * `Promise.all` for calls on one Temporal connection: it fails only once every call has ended. A failure closes the connection, and a call
 * that still waits for its retry then throws from the client's timer, where nothing can catch it and the process ends (#1346).
 */
export async function settleAll<T extends readonly unknown[]|[]>(calls:T):Promise<{-readonly [K in keyof T]:Awaited<T[K]>}>{
  await Promise.allSettled(calls);
  return Promise.all(calls);
}
