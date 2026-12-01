import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export interface SetupProbe {
  name: string;
  executable: string;
  args?: string[];
  cwd?: string;
}

export async function checkVerificationSetup(cwd: string, probes: SetupProbe[]): Promise<void> {
  const results = await Promise.allSettled(probes.map(async probe => {
    if (!probe.args) {
      if (!(await stat(probe.executable)).isFile()) throw Error('Expected an installed executable');
      return;
    }
    await execute(probe.executable, probe.args, { cwd: probe.cwd ?? cwd, windowsHide: true,
      timeout: 10_000, maxBuffer: 64 * 1024 });
  }));
  const failures = results.flatMap((result, index) => {
    if (result.status === 'fulfilled') return [];
    const probe = probes[index]!;
    const error = result.reason;
    const detail = String(error?.stderr?.trim() || error?.stdout?.trim() || error?.message || error)
      .replace(/\s+/g, ' ').slice(0, 500);
    return [`${probe.name} (${probe.executable}). ${error?.killed ? 'Probe exceeded 10 seconds. ' : ''}${detail}`];
  });
  if (failures.length) throw Error('Verification setup failed:\n' + failures.join('\n'));
}

/** Receipt tests fingerprint the executables npm launches; a linked node_modules makes them resolve into another checkout. */
export async function checkLocalDependencies(root: string): Promise<void> {
  let actual: string;
  try { actual = await realpath(join(root, 'node_modules')); }
  catch { throw Error(`Verification setup failed: node_modules is missing in ${root}. Run npm ci in this checkout.`); }
  const inside = relative(await realpath(root), actual);
  if (inside.startsWith('..') || isAbsolute(inside))
    throw Error(`Verification setup failed: node_modules resolves outside this checkout (${actual}). Remove the link and run npm ci in ${root}.`);
}
