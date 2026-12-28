import './require-harness.ts';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {createServer} from 'node:net';
import {delimiter,join} from 'node:path';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

const hosted = process.env.GITHUB_ACTIONS === 'true';
const core = process.env.HERDR_CORE_PATH ?? defaultHerdrCorePath();
const required=hosted||process.env.CRUCIBLE_REQUIRE_HERDR_CORE==='1';
if(!existsSync(core)&&required)throw Error(`Herdr Core is required for this test run but is missing at ${core}`);

// A present CLI cannot launch Core if this sandbox forbids binding its Unix socket.
// Probe only the harness's private runtime directory. A broken CLI or a server failure still fails the test.
async function socketUnavailable():Promise<string|false>{
  if(process.platform!=='linux'||!process.env.XDG_RUNTIME_DIR)return false;
  const server=createServer();
  try{
    server.listen(join(process.env.XDG_RUNTIME_DIR,randomUUID()+'.sock'));
    await once(server,'listening');
    return false;
  }catch(error){
    const code=(error as NodeJS.ErrnoException).code;
    if(code!=='EPERM'&&code!=='EAFNOSUPPORT')throw error;
    if(required)throw Error('Herdr Core is required for this test run but cannot bind a Unix socket ('+code+')',{cause:error});
    return `Herdr Core needs a Unix socket but the runtime rejected listen (${code})`;
  }finally{
    if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
}
export const herdrCoreSkip=!existsSync(core)?`Herdr Core CLI is missing at ${core}`:await socketUnavailable();

/** For a script launched straight into Core: its Linux terminal does not get the harness's job directory. */
export const coreJobDirectory=()=>process.platform==='linux'
  ?`process.env.CRUCIBLE_LINUX_JOB_DIRECTORY=${JSON.stringify(process.env.CRUCIBLE_LINUX_JOB_DIRECTORY)};\n`:'';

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
/** For tests that must also run in CI: GitHub's Linux runners have Docker, its Windows runners have no Linux engine. */
export const linuxDockerSkip = hosted && process.platform === 'linux' ? false : dockerCiSkip;
export const signedInAgentCiSkip = hosted && 'Signed-in agent CLIs and model access are not available on the CI runner';
