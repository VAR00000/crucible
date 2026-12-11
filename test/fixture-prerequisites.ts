import './require-harness.ts';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {delimiter,join} from 'node:path';
import {defaultHerdrCorePath} from '../src/herdr-core-path.ts';

const hosted = process.env.GITHUB_ACTIONS === 'true';
const core = process.env.HERDR_CORE_PATH ?? defaultHerdrCorePath();
// The harness installs Herdr Core on hosted CI (src/herdr-core-fixture.ts), so a missing one there is an error, not a skip.
if (!existsSync(core) && (hosted || process.env.CRUCIBLE_REQUIRE_HERDR_CORE === '1'))
  throw Error(`Herdr Core is required for this test run but is missing at ${core}`);
export const herdrCoreSkip = !existsSync(core) && `Herdr Core CLI is missing at ${core}`;

// Herdr Core tests that failed once CI started running them (#755). Each names its follow-up issue; remove the entry with the fix.
export const knownHerdrCoreFailures:Record<string,{reason:string;platform?:NodeJS.Platform}> = {};

/** The skip for a Herdr Core test: Herdr Core is missing, or the test is a known failure with a follow-up issue. */
export function herdrCoreTestSkip(name:string):string|false {
  if (herdrCoreSkip) return herdrCoreSkip;
  const known = knownHerdrCoreFailures[name];
  return !!known && (!known.platform || known.platform === process.platform) && known.reason;
}
const onPath = (name:string) => (process.env.PATH ?? '').split(delimiter).some(directory => directory && existsSync(join(directory, name)));
export const dockerCiSkip = hosted ? 'Docker with a Linux engine is not available on the CI runner' :
  process.platform !== 'win32' && (!onPath('docker') ? 'Docker CLI is not on PATH' :
    spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {stdio: 'ignore', timeout: 15_000}).status !== 0 &&
    'Docker engine is not reachable (docker info failed)');
export const signedInAgentCiSkip = hosted && 'Signed-in agent CLIs and model access are not available on the CI runner';
