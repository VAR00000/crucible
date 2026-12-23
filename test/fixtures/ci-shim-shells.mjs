import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {delimiter, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {command, installRelease, npm, prepareWorkspace, releasePlan, requireActionsRunner, timing} from './ci-release-upgrade.mjs';
import {doctorOnlyWantsListener, hostileText, legProject, prependPath, raw, shellInvocation, shells, versionProbe, withoutAgentBinding, writeLegResult} from './ci-windows-legs.mjs';

/*
 * CI leg of #910: the owner CLI smoke through the npm global shim, under pwsh 7 and under Windows PowerShell 5.1. Public #6, #7, #8,
 * #27 and #44 were host and shell problems that `node scripts/crucible.mjs` never reached: how each PowerShell quotes an argument,
 * and what the `.cmd` and `.ps1` shims npm writes do with it on the way to Node.
 *
 *   node test/fixtures/ci-shim-shells.mjs pwsh powershell        (one step of the upgrade job; name one shell to run only it)
 *
 * The candidate is installed once, with its own setup, then `npm install --global` writes the shims for that checkout. Every command
 * of the smoke runs as `& '<shim>' <arguments>` in each named shell (the driver starts that shell itself, so the step's own shell does
 * not matter), once through `crucible.cmd` and once through `crucible.ps1`. The worker is the scripted one of the update leg (no
 * model runs), so intake settles a plan. A few arguments go through `raw(...)`, unquoted as an owner types them.
 *
 * The smoke asserts only what the CLI does in a fresh install with none of the agent CLIs present: `superagent install --tool claude`
 * writes the skill into the profile (this leg points the profile at a scratch directory) and needs no `claude` binary, the default
 * permissions already hold `recheck` and `answer`, and `notify test` with no subscribed device prints zero counts and exits 0.
 */

const minute = 60_000;
const dashboardPort = 18242;
const smokeProject = 'sample';
const lister = 'lookout';

/** npm's shims in a Windows command folder, as `forms` of the smoke. */
const windowsShims = prefix => ['cmd', 'ps1'].map(form => ({id: form, file: 'crucible.'+form, path: join(prefix, 'crucible.'+form)}));

/**
 * The commands of one shell, through both shims. Returns the number of shim commands that passed. The linux-install job (#1059) runs
 * the same commands through the npm command links: it names those as `forms`, its shell in `label` and its quoting in `invocation`.
 */
export function smoke({shell, scratch, prefix, env, plan, repo, requestFile, name, configPath, requestOpened,
  forms = windowsShims(prefix), invocation = shellInvocation, label: shellLabel = shells[shell]?.label}) {
  let ran = 0;
  for (const {id: form, file, path: shim} of forms) {
    const run = (label, args, {json = true} = {}) => {
      const {program, args: argv} = invocation(shell, shim, args);
      const result = spawnSync(program, argv, {cwd: scratch, env, encoding: 'utf8', windowsHide: true, timeout: 5 * minute, maxBuffer: 16 * 1024 * 1024});
      const where = `${shellLabel} via ${file}: crucible ${label}`;
      assert.equal(result.status, 0, `${where}\n${result.stdout}\n${result.stderr}`);
      console.log('PASS | '+where);
      ran++;
      if (!json) return result.stdout;
      const text = result.stdout;
      try { return JSON.parse(text.slice(text.search(/^[{[]/m))); }
      catch (error) { throw Error(`${where} printed no JSON: ${text}\n${error.message}`); }
    };
    const identity = name+form;
    // 1. The install itself: the shim reaches this checkout's commit, and the install's doctor passes.
    assert.equal(run('version --json', ['version', '--json']).commit, plan.commit);
    // Once an earlier command opened the request, its plan waits for the owner and a superagent setup installed has no listener: that
    // one required row then fails by design, so only it is allowed.
    const doctor = run('doctor --offline --json', ['doctor', '--offline', '--json']);
    assert.ok(doctor.ok || (requestOpened.value && doctorOnlyWantsListener(doctor)), 'doctor: '+JSON.stringify(doctor.rows?.filter(row => !row.ok)));
    run('setup status --json', ['setup', 'status', '--json']);
    // 2. Intake: a path with spaces, on the scripted worker. The request opens once per shell, through the first shim.
    // The runner has no agent CLI: the request runs without the Codex binding setup recorded (#1008).
    if (form === forms[0].id) {
      assert.ok(JSON.stringify(withoutAgentBinding(configPath,
        () => run('intake --json', ['intake', join(repo, 'crucible.json'), requestFile, '--json']))).length > 2, 'intake printed nothing');
      requestOpened.value = true;
    }
    // 3. Superagent install and permissions with comma lists typed bare: Windows PowerShell 5.1 hands each to Node as one space-joined argument.
    const installed = run('superagent install', ['superagent', 'install', identity, '--tool', 'claude', '--project', smokeProject, '--events', raw('needs-owner,stalled'), '--json']);
    assert.equal(installed.name, identity);
    assert.equal(installed.tool, 'claude');
    const permissions = run('superagent permissions', ['superagent', 'permissions', identity, '--grant', raw('recheck,answer'), '--project', smokeProject, '--json']);
    assert.ok(permissions.includes('recheck') && permissions.includes('answer'), 'The grants are held: '+JSON.stringify(permissions));
    assert.ok(JSON.stringify(run('superagent list --json', ['superagent', 'list', '--json'])).includes(identity), 'The installed superagent is listed');
    // 4. The owner's dashboard actions from a terminal: a schedule added, paused, resumed and removed, with a note that is all quoting hazards.
    run('schedule add', ['schedule', 'add', 'nightly-'+identity, '--name', identity, '--cron', '0 9 * * *', '--note', hostileText, '--json']);
    const schedules = run('schedule list --json', ['schedule', 'list', '--json']);
    assert.ok(JSON.stringify(schedules).includes(JSON.stringify(hostileText).slice(1, -1)), 'The note arrived whole: '+JSON.stringify(schedules));
    run('schedule pause', ['schedule', 'pause', 'nightly-'+identity, '--json']);
    run('schedule resume', ['schedule', 'resume', 'nightly-'+identity, '--json']);
    run('schedule remove', ['schedule', 'remove', 'nightly-'+identity, '--json']);
    run('dashboard --ensure', ['dashboard', '--ensure', '--no-open', '--json']);
    // No device has subscribed in a fresh install: the test notification reaches nobody, counts zero and still exits 0.
    const notified = run('notify test', ['notify', 'test', '--json']);
    assert.deepEqual([notified.subscribed, notified.sent, notified.failed], [0, 0, 0], 'No device is subscribed: '+JSON.stringify(notified));
    run('superagent remove', ['superagent', 'remove', identity, '--json']);
  }
  return ran;
}

export async function main() {
  const named = process.argv.slice(2);
  const chosen = named.length ? named : Object.keys(shells);
  for (const shell of chosen) assert.ok(shells[shell], 'Name the shell: '+Object.keys(shells).join(' or '));
  requireActionsRunner();
  const started = performance.now();
  const plan = await releasePlan();
  prepareWorkspace();
  const {service} = await import('../temporal/service.mjs');

  // Each shell is the one the leg claims to test.
  for (const shell of chosen) {
    const {program, args} = versionProbe(shell);
    const probe = spawnSync(program, args, {encoding: 'utf8', windowsHide: true});
    assert.equal(probe.stdout.trim(), String(shells[shell].major), `${shell} must run ${shells[shell].label}: ${probe.stdout}${probe.stderr}`);
  }

  const scratch = mkdtempSync(join(process.env.LOCALAPPDATA, 'Temp', 'crucible-shims-'));
  const temporal = await service(scratch);
  // One candidate install serves every shell: its Temporal address is the recorded Q3, so the CLI and the scripted worker agree.
  const at = await installRelease(scratch, plan.candidate.tag, plan.candidate, plan.commit, {temporal, port: dashboardPort});
  const {checkout} = at;
  // npm links the checkout and writes crucible.cmd, crucible.ps1 and crucible into the prefix, as a global install does.
  const prefix = join(scratch, 'npm global');
  mkdirSync(prefix, {recursive: true});
  command(process.execPath, [npm, 'install', '--global', '--prefix', prefix, checkout], {env: at.env, label: 'npm install --global', timeout: 900_000});
  // The skills a superagent install writes go to this profile, not the runner's.
  const home = join(scratch, 'profile');
  mkdirSync(home);
  // Git reads its global settings from this profile, so the job's `git config --global core.longpaths true` is repeated here:
  // doctor requires it (#1008).
  writeFileSync(join(home, '.gitconfig'), '[core]\n\tlongpaths = true\n');
  const env = {...prependPath(at.env, prefix, delimiter), HOME: home, USERPROFILE: home, HERDR_TEMPORAL_ADDRESS: temporal.address, HERDR_TEMPORAL_NAMESPACE: temporal.namespace};

  const control = join(scratch, 'control');
  mkdirSync(join(control, 'replies'), {recursive: true});
  // One scripted planning reply per shell: each shell opens its own request.
  chosen.forEach((shell, index) => writeFileSync(join(control, 'replies', String(index + 1).padStart(3, '0')+'.json'), JSON.stringify({
    message: 'Plan settled; waiting for your go.', notes: hostileText,
    brief: {outcome: 'Add the marker', acceptance: ['The marker exists'], dependencies: []}, ready: true, start: false, ownerPending: true})));
  const worker = spawn(process.execPath, [fileURLToPath(new URL('./ci-scripted-worker.mjs', import.meta.url)), checkout, at.state,
    temporal.address, temporal.namespace, control, 'shim'], {cwd: checkout, env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true});
  const exited = new Promise(resolve => worker.once('exit', resolve));
  const failures = [];
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('The scripted worker was not ready in 3 minutes')), 3 * minute);
      worker.stdout.on('data', chunk => chunk.includes('"ready":true') && (clearTimeout(timer), resolve()));
      worker.once('exit', code => (clearTimeout(timer), reject(Error('The scripted worker exited ('+code+')'))));
    });
    // A directory with a space, as a profile name with one: the shells must pass the path through whole.
    const spaced = join(scratch, 'owner files');
    mkdirSync(spaced);
    const repo = join(spaced, 'project');
    mkdirSync(repo);
    const gitAt = (...args) => command('git', ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.invalid', ...args], {cwd: repo});
    gitAt('init', '--quiet', '--initial-branch=main');
    writeFileSync(join(repo, 'crucible.json'), JSON.stringify(legProject(process.execPath)));
    gitAt('add', 'crucible.json');
    gitAt('commit', '--quiet', '-m', 'Configure Crucible');
    const requestOpened = {value: false};
    for (const shell of chosen) {
      const requestFile = join(spaced, 'request '+shell+' '+hostileText.replace(/[\\/:*?"<>|]/g, '_')+'.txt');
      writeFileSync(requestFile, 'Add a marker file for '+shell+'.');
      try {
        const ran = smoke({shell, scratch, prefix, env, plan, repo, requestFile, name: lister+shell, configPath: at.configPath, requestOpened});
        console.log(`${ran} shim commands passed under ${shells[shell].label}`);
        if (process.env.RUNNER_TEMP) writeLegResult(process.env.RUNNER_TEMP, 'shim-'+shell, 'passed');
      } catch (error) {
        // The other shell still runs, so one run shows which shells fail; the step fails at the end.
        console.error(`FAIL | ${shells[shell].label}: ${error.message}`);
        failures.push(shell);
        if (process.env.RUNNER_TEMP) writeLegResult(process.env.RUNNER_TEMP, 'shim-'+shell, 'failed', String(error.message).split(/\r?\n/)[0]);
      }
    }
  } finally {
    worker.stdin.end();
    if (await Promise.race([exited.then(() => 'exited'), delay(60_000).then(() => 'timeout')]) === 'timeout') worker.kill();
    try { at.shutdown(); } finally { await temporal.close(); }
  }
  timing('shim smoke '+chosen.join(' + '), started);
  assert.deepEqual(failures, [], 'Failed under: '+failures.join(', '));
  return 0;
}

if (import.meta.main) process.exitCode = await main();
