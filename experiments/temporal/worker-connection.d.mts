import type { ConnectionLike } from '@temporalio/client';

export function connectTemporalWorker(address: string): Promise<ConnectionLike>;
export function temporalWorkerAddress(connection: ConnectionLike): string | undefined;
