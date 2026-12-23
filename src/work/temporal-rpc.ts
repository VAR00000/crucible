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
    // UNAVAILABLE, or CANCELLED: Temporal 1.32 answers a readback whose persistence call outlived the deadline this way.
    if (isGrpcServiceError(current) && (current.code === 14 || current.code === 1)) return true;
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
