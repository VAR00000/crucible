import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

/*
 * Helpers of the two Windows CI legs that run in the upgrade job: an update with a goal in flight (#909, ci-update-in-flight.mjs)
 * and the owner CLI smoke through the npm shims under pwsh 7 and Windows PowerShell 5.1 (#910, ci-shim-shells.mjs).
 * This file uses only Node built-ins, so test/ci-windows-legs.test.ts runs every function here on Linux.
 */

/** The newer of two release tags (`compare(a, b)` sorts like compareReleaseVersions); the previous release of a candidate is the newest published one. */
export function newerRelease(stable, canary, compare) {
  if (!canary) return stable;
  if (!stable) return canary;
  return compare(canary, stable) > 0 ? canary : stable;
}

/** One PowerShell single-quoted literal: the only escape inside it is a doubled quote, in 5.1 and in 7. */
export function powershellLiteral(value) {
  return "'"+String(value).replaceAll("'", "''")+"'";
}

/**
 * The shells of leg #910. Each runs a shim as an owner types it: `& '<shim>' <arguments>` through `-Command`, so Node's argument
 * quoting, PowerShell's own parsing (which differs between 5.1 and 7 for quotes, commas and a trailing backslash) and the shim
 * (`.cmd` through cmd.exe, `.ps1` through the script host) all take part. `.ps1` runs under an execution policy the step sets.
 */
export const shells = {
  pwsh: {program: 'pwsh.exe', label: 'pwsh 7', major: 7},
  powershell: {program: 'powershell.exe', label: 'Windows PowerShell 5.1', major: 5},
};

/** `env` with `directory` first on the path. Windows spells the key `Path`, so find it case-insensitively and replace that key: two spellings would leave one of them unread. */
export function prependPath(env, directory, separator) {
  const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH') ?? 'PATH';
  const rest = Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== 'PATH'));
  return {...rest, [key]: directory+separator+(env[key] ?? '')};
}

/** An argument typed bare, as an owner types it: `{raw: 'needs-owner,stalled'}` reaches PowerShell unquoted (a comma makes it an array). */
export const raw = text => ({raw: text});

export function shellInvocation(shell, shim, args) {
  const spec = shells[shell];
  if (!spec) throw Error('Unknown shell '+shell);
  const word = arg => typeof arg === 'object' && arg && 'raw' in arg ? String(arg.raw) : powershellLiteral(arg);
  const script = '& '+[powershellLiteral(shim), ...args.map(word)].join(' ')+'; exit $LASTEXITCODE';
  return {program: spec.program, args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]};
}

/** A command that prints `$PSVersionTable.PSVersion.Major`, so a leg proves which shell ran. */
export function versionProbe(shell) {
  if (!shells[shell]) throw Error('Unknown shell '+shell);
  return {program: shells[shell].program, args: ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major']};
}

/**
 * A note that is hard to quote but that a correct CLI must carry whole through every shell and both shims: spaces, a single quote,
 * `$`, `;`, commas and parentheses. Left out on purpose, because Windows PowerShell 5.1 and pwsh Legacy argument passing and the
 * `.cmd` shim's `%*` mangle them before Node starts, which no CLI can undo: a double quote, `&`, `%`, a trailing backslash and
 * non-ASCII text (5.1 encodes arguments in the OEM code page). Do not add them here without asserting the mangled form.
 */
export const hostileText = "Owner's note $env:HOME; a, b (c)";

/**
 * Polls until `check()` returns no problems or `graceMs` passes, and returns the last problems. A state the worker or the dashboard
 * leaves within seconds is not stuck; the stuck-state oracle's findings count only when they are still there after the grace.
 */
export async function settled(check, {graceMs = 30_000, intervalMs = 1_000, now = Date.now, sleep = delay} = {}) {
  const deadline = now() + graceMs;
  for (;;) {
    const problems = await check();
    if (!problems.length || now() >= deadline) return problems;
    await sleep(intervalMs);
  }
}

/** A step list that fails once, naming every finding with its step, so a run reports all stuck states instead of the first. */
export function findingsLedger() {
  const findings = [];
  return {
    add(step, problems) { for (const problem of problems) findings.push(step+': '+problem); },
    get findings() { return [...findings]; },
    assertClean() { if (findings.length) throw Error('The stuck-state oracle found '+findings.length+' problem(s):\n'+findings.join('\n')); },
  };
}

/** Reads the worker host's role log (JSON lines) into `{label, role, goal, phase, at}` rows, skipping a line cut off by a stopped worker. */
export function roleLog(text) {
  return text.split(/\r?\n/).filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
}

/** The role log of a control directory; empty until the first worker writes its first row. */
export function readRoles(control) {
  try { return roleLog(readFileSync(join(control, 'roles.jsonl'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

/** The releases that ran each role of a goal, in order; the update leg requires the delivery to finish on the candidate worker. */
export function workersByRole(rows, goal) {
  return rows.filter(row => row.goal === goal).map(row => row.role+'@'+row.label);
}

/**
 * Whether the candidate changes TEMPORAL_WORKER_PROTOCOL: the updater then refuses to carry running goals over, by design, so the
 * in-flight leg has nothing to test and says why it skips. Returns the reason, or undefined when goals can move. An unreadable candidate
 * protocol throws (the leg would otherwise skip silently forever); an unreadable installed one may skip.
 */
export function protocolChange(installed, target) {
  if (target === undefined) throw Error('The candidate worker protocol could not be read, so the in-flight leg cannot tell whether goals can move.');
  if (installed === target) return undefined;
  return `The candidate changes the worker protocol (${installed ?? 'unknown'} -> ${target ?? 'unknown'}), so crucible update refuses to move running goals by design.`;
}

/** Records how one informational leg ended, for the final report step: `status` is passed, failed or skipped. */
export function writeLegResult(directory, leg, status, detail = '') {
  writeFileSync(join(directory, 'crucible-leg-'+leg+'.json'), JSON.stringify({leg, status, detail}));
}

const legNames = {
  'update-in-flight': 'update with a goal in flight (#909)',
  'shim-pwsh': 'npm shims under pwsh 7 (#910)',
  'shim-powershell': 'npm shims under Windows PowerShell 5.1 (#910)',
};

/**
 * The final report of the informational legs. A leg that wrote `passed` or `skipped` is fine; one that wrote `failed`, or whose step
 * failed without writing a result (the driver died), is failed. `outcomes` maps a leg to its workflow step outcome.
 */
export function legReport(directory, outcomes) {
  const rows = Object.entries(legNames).map(([leg, label]) => {
    const file = join(directory, 'crucible-leg-'+leg+'.json');
    let written;
    try { written = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined; } catch { /* a cut-off file counts as no result */ }
    const outcome = outcomes[leg];
    const stepFailed = outcome === 'failure' || outcome === 'cancelled';
    const status = written?.status === 'passed' && stepFailed ? 'failed' : written?.status ?? (stepFailed ? 'failed' : outcome === 'skipped' ? 'skipped' : 'passed');
    const detail = written?.status === 'passed' && stepFailed ? 'step failed after recording passed' : written?.detail ?? (written ? '' : outcome === 'failure' ? 'the step failed before it recorded a result' : '');
    return {leg, label, status, detail};
  });
  const failed = rows.filter(row => row.status === 'failed');
  return {
    rows, failed,
    warnings: failed.map(row => `::warning title=Informational Windows leg failed::${row.label} failed${row.detail ? ': '+row.detail : ''}. It does not gate ci yet.`),
    summary: rows.map(row => `- ${row.status === 'failed' ? 'FAILED' : row.status === 'skipped' ? 'skipped' : 'passed'}: ${row.label}${row.detail ? ' — '+row.detail : ''}`),
  };
}

/**
 * Runs `work` while the install's global configuration names no agent CLI, then puts the file back, also when `work` throws.
 * Setup records a Codex binding from its readiness fixtures, and with it `crucible intake` and `delegate` look for that CLI, which
 * a hosted runner lacks ("orchestrator: codex CLI is unavailable", #1008). Without backend settings they take the built-in
 * default and probe nothing; the legs' scripted worker runs the roles either way.
 */
export function withoutAgentBinding(configPath, work) {
  const saved = readFileSync(configPath, 'utf8');
  const {default: _, roles: __, ...rest} = JSON.parse(saved);
  writeFileSync(configPath, JSON.stringify(rest, null, 2)+'\n');
  const restore = () => writeFileSync(configPath, saved);
  let result;
  try { result = work(); } catch (error) { restore(); throw error; }
  if (typeof result?.then === 'function') return result.finally(restore);
  restore();
  return result;
}

/** The fixture project of both legs: one `node -v` check and no required case lists, so a scripted plan of one line settles. */
export function legProject(node) {
  return {id: 'sample', repo: '.', target: 'main', planning: {requireCaseBlock: false}, parallelism: {maxParallelTickets: 3},
    checks: [{name: 'check', executable: node, args: ['-v']}]};
}

/** Whether the only required doctor row that fails is Superagent listeners (goals wait and no superagent listens). */
export function doctorOnlyWantsListener(doctor) {
  const failing = (doctor?.rows ?? []).filter(row => !row.ok && row.required);
  return failing.length > 0 && failing.every(row => row.check === 'superagent-listeners');
}
