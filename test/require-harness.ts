import { writeSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.HERDR_FACTORY_TEST_HARNESS !== '1') {
  const file = process.argv[1] ?? '<file>';
  const root = fileURLToPath(new URL('../', import.meta.url));
  const local = relative(root, file).replaceAll('\\', '/');
  const path = local === '..' || local.startsWith('../') || isAbsolute(local) ? file.replaceAll('\\', '/') : local;
  const argument = /\s/.test(path) ? JSON.stringify(path) : path;
  writeSync(2, `Run this test through the harness: npm test -- ${argument}\n`);
  process.exit(1);
}
