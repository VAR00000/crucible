import {readFileSync} from 'node:fs';

export const runtime = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const installerCommands = ['setup', 'doctor', 'update', 'uninstall'];

export function installerEnvironment(platform = process.platform, version = process.versions.node) {
  if (platform !== 'win32' && platform !== 'linux') return 'Crucible’s installer runs on native Windows and on Linux. Run this command on one of them.';
  const minimum = runtime.engines.node.replace(/^>=\s*/, '').split('.').map(Number);
  const current = version.split('.').map(Number);
  for (const [index, part] of minimum.entries()) {
    if (current[index] > part) return;
    if (current[index] < part || !Number.isInteger(current[index]))
      return `Install Node.js ${runtime.engines.node}, reopen the terminal, then run Crucible again.`;
  }
}
