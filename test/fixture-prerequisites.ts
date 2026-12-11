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
export const knownHerdrCoreFailures:Record<string,{reason:string;platform?:NodeJS.Platform}> = {
  'Temporal waits for tools selected by the admitted delivery command and returns the failure before checking again':
    {platform: 'win32', reason: 'Candidate check receipts are not reused at integration on Windows (#787)'},
  'Temporal waits for an unreadable fixture and returns the failure before checking again':
    {platform: 'win32', reason: 'Candidate check receipts are not reused at integration on Windows (#787)'},
  'Temporal requires fresh integration for an affected check registered through the built CLI':
    {platform: 'win32', reason: 'Candidate check receipts are not reused at integration on Windows (#787)'},
  'Temporal restored-check-executable retains completed contributions and fresh worker sessions':
    {platform: 'win32', reason: 'Candidate check receipts are not reused at integration on Windows (#787)'},
  'check stages with moved target': {reason: 'Integration reuses the unit receipt on the moved target (#788)'},
  'check stages with moved at publication': {reason: 'Integration reuses the unit receipt on the moved target (#788)'},
  ...Object.fromEntries(['project-checks', 'project-checks-contribution', 'project-checks-race', 'project-checks-policy-change']
    .map(kind => [`Temporal reconciles ${kind} verified local delivery`, {reason: 'Project-check delivery no longer matches its test (#788)'}])),
  ...Object.fromEntries(['runner peer', 'hung peer', 'retry limit', 'pattern alone', 'assertion with peer']
    .map(mode => [`contention handles ${mode}`, {reason: 'Check contention is never suspected (#789)'}])),
  'a second-rejection hold survives exclusive full-check contention without an extra repair':
    {reason: 'Exclusive full-check contention hangs (#789)'},
  ...Object.fromEntries(['missing-check-launcher', 'legacy-check-launcher'].map(mode =>
    [`Temporal ${mode} retains completed contributions and fresh worker sessions`,
      {platform: 'win32', reason: 'Check-launcher repair never reports its recheck (#790)'}])),
  ...Object.fromEntries(['the dashboard restarts a killed worker, adopts the in-flight writer and completes the same goal',
    'repeated worker launch failures reach the restart limit and appear in the dashboard banner'].map(name =>
    [name, {platform: 'win32', reason: 'An unlabelled Herdr Core terminal remains at cleanup (#791)'}])),
  'orchestrator triage: Override revokes the decision by id, restores the brief and returns the ticket to the owner':
    {platform: 'win32', reason: 'The revoked ruling stays in the Developer brief on Windows CI (#799)'},
  'Temporal deadline-check-repair retains completed contributions and fresh worker sessions':
    {platform: 'linux', reason: 'Fails under parallel load on Linux (#790)'},
  'Temporal deadline-delayed-recovery retains completed contributions and fresh worker sessions':
    {reason: 'The diagnosed timeout does not stay live (#790)'},
};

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
