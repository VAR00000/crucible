import './require-harness.ts';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {delimiter,join} from 'node:path';
import {defaultHerdrCorePath} from '../src/herdr-core-path.ts';

const hosted = process.env.GITHUB_ACTIONS === 'true';
const core = process.env.HERDR_CORE_PATH ?? defaultHerdrCorePath();
export const herdrCoreSkip = !existsSync(core) && (hosted ? 'Herdr Core not available on the CI runner' : `Herdr Core CLI is missing at ${core}`);
const onPath = (name:string) => (process.env.PATH ?? '').split(delimiter).some(directory => directory && existsSync(join(directory, name)));
export const dockerCiSkip = hosted ? 'Docker with a Linux engine is not available on the CI runner' :
  process.platform !== 'win32' && (!onPath('docker') ? 'Docker CLI is not on PATH' :
    spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {stdio: 'ignore', timeout: 15_000}).status !== 0 &&
    'Docker engine is not reachable (docker info failed)');
export const signedInAgentCiSkip = hosted && 'Signed-in agent CLIs and model access are not available on the CI runner';
