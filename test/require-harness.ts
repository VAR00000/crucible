import { writeSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.HERDR_FACTORY_TEST_HARNESS !== '1') {
  const file = process.argv[1] ?? '<file>';
  const root = fileURLToPath(new URL('../', import.meta.url));
  const local = relative(root, file).replaceAll('\\', '/');
  const path = local === '..' || local.startsWith('../') || isAbsolute(local) ? file.replaceAll('\\', '/') : local;
  // These explicit live modes have their own isolated launch and model guards.
  const liveOptions: Record<string, string[]> = {
    'test/temporal/copilot-paused-source.mjs': ['--live'],
    'test/temporal/routed-copilot-policy.mjs': ['--guarded-turn', '--guarded-review', '--guarded-planner', '--guarded-change'],
    'test/temporal/routed-copilot-resume.mjs': ['--continue'],
  };
  const live = !process.env.NODE_TEST_CONTEXT && liveOptions[local]?.some(flag=>process.argv.slice(2).includes(flag));
  if (!live) {
    const argument = /\s/.test(path) ? JSON.stringify(path) : path;
    writeSync(2, `Run this test through the harness with node test/run-tests.ts ${argument}\n`);
    process.exit(1);
  }
}
