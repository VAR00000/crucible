import { Connection } from '@temporalio/client';

// The SDK's NativeConnection does not expose its address.
const addresses = new WeakMap();

export async function connectTemporalWorker(address) {
  const { NativeConnection } = await import('@temporalio/worker');
  const connection = await NativeConnection.connect({ address });
  addresses.set(connection, address);
  return connection;
}

export function temporalWorkerAddress(connection) {
  return connection instanceof Connection ? connection.options.address : addresses.get(connection);
}
