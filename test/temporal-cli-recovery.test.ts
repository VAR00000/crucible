import './require-harness.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GitDelivery } from '../src/project/git.ts';
import { FactoryStore } from '../src/store.ts';

test('CLI reads a retained Temporal start and fences legacy worker startup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-cli-recovery-'));
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  const cli = (...args: string[]) => promisify(execFile)(process.execPath,
    ['src/cli.ts', ...args, '--state', root], { env: { ...process.env, LOCALAPPDATA: root }, timeout: 10_000 });
  const failure = (pattern: RegExp) => (error: unknown) => {
    assert.match(String((error as { stderr?: string }).stderr), pattern);
    return true;
  };
  try {
    await new GitDelivery().command(root, 'init', '-b', 'main');
    const project = { id: 'fixture', repo: root, target: 'main', checks: [] };
    const selection = store.requestSelection(project);
    store.completeSelection(selection.revision, project.id);
    assert.deepEqual(store.fenceDrainedRepository(root, 'fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(root, 'fixture'), []);
    const created = store.createIntake(project.id, 'Retain a pending start');
    await assert.rejects(cli('run', '--intake', created.id), failure(/Worker recovery needs a retained intake admission/));
    const ready = store.updateIntake(created.id, created.revision, {
      pending: false, ready: true, brief: { outcome: 'Retain a start', acceptance: ['Start is retained'], dependencies: [] },
    });
    const admission = store.recordTemporalAdmission(ready.id, {
      revision: ready.revision, namespace: 'default', taskQueue: 'fixture', fingerprint: 'fixture',
    });
    const before = store.intake(ready.id);
    const { stdout } = await cli('conversation', ready.id);
    assert.deepEqual(JSON.parse(stdout).status, {
      engine: 'temporal', workflowId: admission.workflowId, status: 'START_UNACKNOWLEDGED',
    });
    await assert.rejects(cli('run', '--internal-runner', '--once'), failure(/Usage: crucible\b/));
    await assert.rejects(cli('run', '--once'), failure(/Usage: crucible\b/));
    assert.equal(store.runnerOwner(), undefined);
    assert.deepEqual(store.intake(ready.id), before);
    const git = new GitDelivery();
    await git.command(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--allow-empty', '-m', 'Create submission target');
    const config = join(root, 'project.json');
    const brief = join(root, 'brief.json');
    writeFileSync(config, JSON.stringify({ ...project, checks: [{ name: 'fixture', kind: 'test', executable: 'unused', args: [] }] }));
    writeFileSync(brief, JSON.stringify({ outcome: caseOutcome('Read the fixture','Record the finding'), acceptance: ['Record the finding'], effect: 'result' }));
    const originalAppData = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = root;
    const release = store.claimRunner();
    try {
      await assert.rejects(cli('submit', config, brief), failure(/Submission retained as intake .*legacy Runner still owns/s));
      const submitted = store.intakes(project.id).find(item => item.id !== ready.id);
      assert.ok(submitted?.instructions);
      assert.equal(submitted.ready, true);
      assert.equal(submitted.pending, false);
      // A submission captures no backend: admission resolves it from the project's current configuration.
      assert.equal(submitted.temporalBackend, undefined);
      assert.equal(submitted.brief?.effect, 'result');
      assert.equal(submitted.temporalAdmission, undefined);
      const prompt = join(root, 'prompt.txt');
      writeFileSync(prompt, 'Review the fixture');
      const workerBlocked = failure(/Planning turn retained as intake .*legacy Runner still owns/s);
      await assert.rejects(cli('intake', config, prompt), workerBlocked);
      const planning = store.intakes(project.id).find(item => item.pending);
      assert.ok(planning);
      assert.equal(planning.temporalBackend, null);
      await assert.rejects(cli('intake', config, prompt, planning.id), workerBlocked);
      assert.deepEqual(store.intake(planning.id), planning);
      writeFileSync(prompt, 'A different follow-up');
      await assert.rejects(cli('intake', config, prompt, planning.id), failure(/Wait for the current intake turn/));
      assert.deepEqual(store.intake(planning.id), planning);
      assert.deepEqual(store.list(), []);
    } finally {
      release();
      if (originalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = originalAppData;
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
