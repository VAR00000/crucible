import '../require-harness.ts';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { service } from './service.mjs';

test('ordinary fixture handles share a shard server and own their connections', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-shared-service-'));
  const first = await service(root);
  t.after(() => first.close());
  const second = await service(root);
  t.after(() => second.close());

  assert.equal(first.address, second.address);
  assert.equal(first.namespace, second.namespace);
  assert.notEqual(first.namespace, 'default');
  assert.notEqual(first.connection, second.connection);

  await first.close();
  const { namespaceInfo } = await second.connection.workflowService.describeNamespace({ namespace: second.namespace });
  assert.equal(namespaceInfo.name, second.namespace);
});
