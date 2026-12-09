import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateTemporalService } from './service.mjs';

// Keep ownership of the server even when the suite controller exits unexpectedly.
const disconnected = new Promise(resolve => process.once('disconnect', resolve));
using scratch = mkdtempDisposableSync(join(tmpdir(), 'hf-temporal-shard-'));
const server = await privateTemporalService(scratch.path, {
  persistent: false, namespaces: process.argv.slice(2), readinessTimeoutMs: 120_000,
});
try {
  if (process.connected) {
    process.send({ address: server.address });
    await disconnected;
  }
} finally {
  await server.close();
}
