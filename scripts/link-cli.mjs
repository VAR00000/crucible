// One-time step after the rename: replaces the global `herdr-factory` npm link of this installation with the `crucible`
// link (which provides both `crucible` and the `herdr-factory` alias) and verifies that both commands run this checkout.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const installation = fileURLToPath(new URL('../', import.meta.url));
const key = path => resolve(path).toLowerCase().replace(/[\\/]+$/, '');
const real = path => { try { return realpathSync.native(path); } catch { return undefined; } };

function run(args, cwd) {
  const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const result = spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`npm ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout.trim();
}

function whereCommand(name) {
  const result = spawnSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'where.exe'), [name], { encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? result.stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : [];
}

/** Problems that keep `crucible` or `herdr-factory` from running this installation; empty when both do. */
export function verifyLinkedCommands(prefix, root, where = whereCommand) {
  const problems = [], link = join(prefix, 'node_modules', 'crucible');
  if (!existsSync(link) || key(real(link) ?? link) !== key(real(root) ?? root)) problems.push(`crucible is not linked to ${root} in ${prefix}`);
  for (const [name, entry] of [['crucible', 'cli.js'], ['herdr-factory', 'herdr-factory-alias.js']]) {
    const shim = join(prefix, name + '.cmd');
    let text = '';
    try { text = readFileSync(shim, 'utf8'); } catch { problems.push(`${shim} is missing`); continue; }
    const target = text.replaceAll('/', '\\').toLowerCase();
    if (!target.includes(`node_modules\\crucible\\scripts\\${name}.mjs`) &&
        !target.includes(`node_modules\\crucible\\dist\\src\\${entry}`.toLowerCase()))
      problems.push(`${name} does not run node_modules\\crucible\\dist\\src\\${entry}`);
    const first = where(name).find(path => /\.(cmd|exe|bat)$/i.test(path));
    if (first && key(first) !== key(shim)) problems.push(`${name} resolves first to ${first}, not ${shim}`);
  }
  return problems;
}

export async function linkCli({ root = installation, prefix, npm = async (args, cwd) => run(args, cwd), where = whereCommand } = {}) {
  prefix ??= await npm(['prefix', '--global'], root);
  const old = join(prefix, 'node_modules', 'herdr-factory');
  const oldLink = (() => { try { return lstatSync(old); } catch { return undefined; } })();
  if (oldLink) {
    if (!oldLink.isSymbolicLink() || key(real(old) ?? old) !== key(real(root) ?? root))
      throw Error(`herdr-factory is linked to ${real(old) ?? old}, not to ${root}; remove it with npm rm --global herdr-factory if it is no longer used.`);
    await npm(['rm', '--global', 'herdr-factory'], root);
  }
  await npm(['link'], root);
  const problems = verifyLinkedCommands(prefix, root, where);
  if (problems.length) throw Error('The commands are not linked to this installation: ' + problems.join('; '));
  return [`crucible and herdr-factory run ${root} (linked in ${prefix}).`];
}

if (process.argv[1] && key(process.argv[1]) === key(fileURLToPath(import.meta.url))) {
  try {
    if (key(process.cwd()) !== key(installation)) throw Error('Run npm run link-cli from the installation checkout.');
    for (const line of await linkCli()) console.log(line);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
