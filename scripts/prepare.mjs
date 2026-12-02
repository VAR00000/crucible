import {spawnSync} from 'node:child_process';
import {existsSync, writeFileSync} from 'node:fs';
import {installerEnvironment} from './install-environment.mjs';

// Pacote sets this in the dependency install it runs before packing a Git checkout.
const resolved = process.env._PACOTE_NO_PREPARE_?.split('\n').at(-1);
if (!resolved || !existsSync('src/cli.ts') || installerEnvironment()) process.exit(0);
const npm = process.env.npm_execpath;
if (!npm) throw Error('Run this build through npm.');
const build = spawnSync(process.execPath, [npm, 'run', 'build'], {stdio: 'inherit'});
if (build.error || build.status !== 0) process.exit(1);

const git = spawnSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8', windowsHide: true});
// Hosted Git installs may be built from an archive without .git. Pacote provides the resolved Git SHA to prepare.
const fromArchive = resolved.match(/#([a-f0-9]{40,64})$/)?.[1];
const release = fromArchive ?? (git.status === 0 ? git.stdout.trim() : '');
if (/^[a-f0-9]{40,64}$/.test(release)) writeFileSync('dist/release.json', JSON.stringify({release}) + '\n');
