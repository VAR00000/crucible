import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {readBackendConfiguration} from '../src/backend-config.ts';
import {resolveAdmissionBackend} from '../src/backend-startup.ts';
import {formatCaseBlock} from '../src/closed-cases.ts';
import {captureInstructions} from '../src/engineering-skills.ts';
import {loadProject} from '../src/project.ts';
import {shellSegments} from '../src/mvp-hook.ts';
import {recordReleaseSmoke} from '../src/release-smoke.ts';
import {redactCredentials} from '../src/report-output.ts';
import {defaultStateDirectory} from '../src/state-home.ts';
import {testModel} from '../src/test-model.ts';
import {FactoryStore} from '../src/store.ts';
import {inspectTemporalGoalReceipts, requestTemporalControl} from '../src/temporal-assignment-status.ts';
import {delegateSelectedTemporalIntake} from '../src/temporal-delegation.ts';
import {CRUCIBLE_GUARD_DENIED} from '../src/temporal-evidence-signatures.ts';
import {ensureTemporalRoute} from '../src/temporal-route.ts';
import {assertWorkerOwner} from '../src/worker-ownership.ts';
import {stopOwnedProcess} from '../src/windows-job.ts';

const root = fileURLToPath(new URL('../',import.meta.url));
const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',timeout:10_000,windowsHide:true}).trim();
const address = process.env.HERDR_TEMPORAL_ADDRESS;
if (process.platform!=='win32' || process.argv.length!==2 || !address || !process.env.CRUCIBLE_CONFIG ||
    process.env.HERDR_FACTORY_TEST_HARNESS || process.env.NODE_TEST_CONTEXT)
  throw Error('Run node scripts/release-smoke.mjs on Windows with a guarded CRUCIBLE_CONFIG and an isolated HERDR_TEMPORAL_ADDRESS.');
if (git(root,'status','--porcelain')) throw Error('Run the smoke from a clean candidate checkout.');
const commit = git(root,'rev-parse','HEAD');
const ledger = defaultStateDirectory();
const started = Date.now(), deadline = started+5*60_000;
const scratch = mkdtempSync(join(tmpdir(),'crucible-release-smoke-'));
const repo = join(scratch,'repo'), state = join(scratch,'state');
const entry = {commit,at:new Date(started).toISOString(),agents:{},durationMs:0,status:'failed',crucibleFaults:0};
let store, id, settled = false;
try {
  const backend = readBackendConfiguration(process.env.LOCALAPPDATA);
  if (!backend) throw Error('Configure each smoke role explicitly.');
  for (const [role,{cli,model,reasoning}] of Object.entries(backend.roles)) {
    if (model!==(cli==='claude'?'claude-haiku-5-5':testModel.modelId) || reasoning!==testModel.reasoningEffort)
      throw Error(`The isolated smoke profile for ${role} must use the approved low-effort model.`);
    entry.agents[role] = `${cli}/${model}/${reasoning}`;
  }
  Object.assign(process.env,{HC_SESSION:`crucible-release-smoke-${randomUUID()}`,XDG_STATE_HOME:join(scratch,'core-state'),
    XDG_CONFIG_HOME:join(scratch,'core-config'),HERDR_FACTORY_DASHBOARD:'off'});
  for (const name of ['HC_SOCKET','HC_TERMINAL_ID']) delete process.env[name];
  mkdirSync(repo);
  git(repo,'init','-b','main');
  for (const [key,value] of Object.entries({'user.name':'Crucible Smoke','user.email':'smoke@example.invalid',
    'commit.gpgsign':'false','core.hooksPath':join(scratch,'no-hooks')})) git(repo,'config','--local',key,value);
  writeFileSync(join(repo,'README.md'),'Release smoke fixture.\n');
  git(repo,'add','README.md');
  git(repo,'commit','-m','Smoke baseline');
  const base = git(repo,'rev-parse','HEAD');
  const projectFile = join(scratch,'crucible.json');
  writeFileSync(projectFile,JSON.stringify({id:'release-smoke',repo,target:'main',concurrency:1,codebaseMemory:false,
    timeouts:{developer:90_000,verifier:60_000,check:10_000},checks:[{name:'Exact greeting',executable:process.execPath,
      args:['-e','require("node:assert/strict").equal(require("node:fs").readFileSync("greeting.txt","utf8").trim(),"Hello, Crucible!")']}]}));
  mkdirSync(state);
  store = new FactoryStore(join(state,'factory.sqlite'));
  const project = loadProject(projectFile);
  ensureTemporalRoute(store,project);
  const instructions = captureInstructions(state);
  const qualified = await resolveAdmissionBackend(store,project,{},projectFile,instructions);
  if (!isDeepStrictEqual(qualified.configuration,backend)) throw Error('The smoke backend changed during qualification.');
  const outcome = 'Add greeting.txt containing Hello, Crucible! and commit it.';
  const cases = formatCaseBlock([{
    id:'greeting',text:'greeting.txt exists at the repository root with exactly "Hello, Crucible!" and is committed.'
  }]);
  const task = {outcome,acceptance:[`${outcome}\n\n${cases}`],dependencies:[],effect:'change'};
  const intake = store.createIntake(project.id,outcome,{brief:task,project,projectConfigFile:projectFile,instructions,
    backend:{...qualified,frozenPermissions:true}});
  id = intake.id;
  const approved = store.updateIntake(id,intake.revision,{plan:[{...task,key:'greeting',covers:[0]}]});
  await delegateSelectedTemporalIntake(store,state,id,approved.revision);
  while (Date.now()<deadline) {
    const report = await inspectTemporalGoalReceipts(store,id,address);
    settled = report.status!=='RUNNING';
    entry.crucibleFaults = report.receipts.filter(row=>row.failureCode===CRUCIBLE_GUARD_DENIED).length;
    if (settled || entry.crucibleFaults) {
      const [receipt,...others] = report.receipts;
      if (report.status!=='COMPLETED' || others.length || receipt?.status!=='Delivered')
        throw Error(receipt?.reason??`Smoke stopped with ${report.status} / ${receipt?.status??'no receipt'}.`);
      const head = git(repo,'rev-parse','main');
      if (head===base || (receipt.deliveredCommit && receipt.deliveredCommit!==head) ||
          git(repo,'diff','--name-only',base,head)!=='greeting.txt' ||
          git(repo,'show','main:greeting.txt')!=='Hello, Crucible!' || !hasGuardedCommit(join(state,'native')))
        throw Error('Smoke delivery lacks the exact target change, delivery commit or native hook evidence.');
      entry.status = 'delivered';
      break;
    }
    await delay(1000);
  }
  if (entry.status!=='delivered') throw Error('Smoke exceeded five minutes.');
} catch (error) {
  entry.failure = redactCredentials(String(error));
} finally {
  try {
    if (store && id && !settled && store.intake(id).temporalAdmission) {
      await requestTemporalControl(store,id,address,{kind:'cancel'});
      const cleanupDeadline = Date.now()+15_000;
      do {
        settled = (await inspectTemporalGoalReceipts(store,id,address)).status!=='RUNNING';
        if (settled) break;
        await delay(500);
      } while (Date.now()<cleanupDeadline);
      if (!settled) throw Error('Cancellation has not reached a terminal goal. Inspect the retained smoke state.');
    }
  } catch (error) {
    entry.failure = `${entry.failure??'Smoke failed'}. Could not cancel: ${redactCredentials(String(error))}`;
  }
  try {
    const owner = store?.runnerOwner();
    if (owner && store.runnerIsAlive()) {
      assertWorkerOwner(state,owner);
      if (stopOwnedProcess(owner.pid,owner.identity)==='foreign') throw Error('Worker ownership changed.');
    }
  } catch (error) {
    entry.status = 'failed';
    entry.failure = `${entry.failure??'Delivery completed'}. Could not stop its smoke worker: ${redactCredentials(String(error))}`;
  } finally { store?.close(); }
  entry.durationMs = Date.now()-started;
  recordReleaseSmoke(ledger,entry);
  console.log(`Release smoke ${entry.status} for ${commit}. Artifacts: ${scratch}`);
  if (entry.failure) console.error(entry.failure);
  process.exitCode = entry.status==='delivered'?0:1;
}

function hasGuardedCommit(directory) {
  if (!existsSync(directory)) return false;
  for (const entry of readdirSync(directory,{withFileTypes:true})) {
    if (entry.isDirectory() && hasGuardedCommit(join(directory,entry.name))) return true;
    if (entry.isFile() && entry.name==='admitted-commands.jsonl' &&
      readFileSync(join(directory,entry.name),'utf8').split('\n').filter(Boolean).some(line=>{
        const row=JSON.parse(line);
        return row.mode==='change' && shellSegments(row.command)?.some(command=>/^git\s+(?:--no-pager\s+)?commit\s/.test(command));
      })) return true;
  }
  return false;
}
