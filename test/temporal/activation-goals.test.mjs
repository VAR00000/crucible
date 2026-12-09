import '../require-harness.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Client } from '@temporalio/client';
import { FactoryStore } from '../../src/store.ts';
import { runningGoals } from '../../scripts/activate.mjs';
import { service } from './service.mjs';

test('activation sees retained running workflows without a worker and ignores unrelated workflows', { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-activation-goals-'));
  let server;
  try {
    server = await service(root, { persistent: false });
    const client = new Client({ connection: server.connection, namespace: server.namespace }).workflow;
    const taskQueue = randomUUID();
    const ownId = 'factory-intake-' + randomUUID();
    const foreignId = 'factory-intake-' + randomUUID();
    // A workflow without a worker still runs durably and blocks a normal activation.
    const own = await client.start('goalWorkflow', { workflowId: ownId, taskQueue });
    const foreign = await client.start('goalWorkflow', { workflowId: foreignId, taskQueue });
    const state = join(root, 'selected-state');
    mkdirSync(state);
    const file = join(state, 'factory.sqlite');
    new FactoryStore(file).close();
    const database = new DatabaseSync(file);
    try {
      // The start was issued, but the worker died before acknowledging the run ID.
      const temporalAdmission = { workflowId: ownId, address: server.address, namespace: server.namespace, taskQueue, startIssued: true,
        workflowType: 'goalWorkflow' };
      database.prepare('INSERT INTO intakes VALUES (?, ?)').run('goal', JSON.stringify({ id: 'goal', temporalAdmission }));
      database.prepare('INSERT INTO intakes VALUES (?, ?)').run('uncertain', JSON.stringify({id:'uncertain',
        temporalAdmission:{...temporalAdmission,workflowId:'issued-but-unconfirmed'}}));
    } finally { database.close(); }
    assert.deepEqual(await runningGoals([state]), [{ state, workflowId: ownId, runId: own.firstExecutionRunId, workflowType:'goalWorkflow' }]);
    await own.terminate('fixture complete');
    assert.equal((await foreign.describe()).status.name, 'RUNNING');
    assert.deepEqual(await runningGoals([state]), []);
    assert.deepEqual(await runningGoals([state],undefined,{uncertainStarts:true}),
      [{state,workflowId:'issued-but-unconfirmed',workflowType:'goalWorkflow'}]);
  } finally {
    try { await server?.close(); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
});
