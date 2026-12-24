// Fails on high and critical advisories in production dependencies unless audit-allowlist.json accepts them.
// Development-only and lower-severity advisories are reported as warnings.
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const auditAllowlistFile = 'audit-allowlist.json';
const blocking = new Set(['high', 'critical']);
const advisoryId = /^GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const longestAcceptanceDays = 366;
// Registry and network failures count as an outage. Anything else (no lockfile, an unexpected answer) is a real failure.
const outageCode = /^(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ESOCKETTIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|E408|E429|E5\d\d)$/;
const outageStatus = status => status === 408 || status === 429 || status >= 500;

/** Reads the allowlist entries and returns them with any rule violations. */
export function parseAuditAllowlist(content, today) {
  const problems = [];
  let entries;
  try {
    entries = content === undefined ? [] : JSON.parse(content);
  } catch {
    return {entries: [], problems: [auditAllowlistFile + ' is not valid JSON.']};
  }
  if (!Array.isArray(entries)) return {entries: [], problems: [auditAllowlistFile + ' must be a JSON array.']};
  const seen = new Set();
  const accepted = [];
  entries.forEach((entry, index) => {
    const label = `${auditAllowlistFile} entry ${index + 1}`;
    const {id, reason, expires} = entry ?? {};
    if (typeof id !== 'string' || !advisoryId.test(id)) return problems.push(`${label}: id must be a GitHub advisory ID (GHSA-xxxx-xxxx-xxxx).`);
    if (seen.has(id)) return problems.push(`${label}: ${id} is listed twice.`);
    seen.add(id);
    if (typeof reason !== 'string' || !reason.trim()) return problems.push(`${label}: ${id} needs a reason.`);
    const expiry = typeof expires === 'string' && isoDate.test(expires) ? new Date(expires + 'T00:00:00Z') : undefined;
    if (!expiry || Number.isNaN(expiry.valueOf()) || expiry.toISOString().slice(0, 10) !== expires)
      return problems.push(`${label}: ${id} needs an expires date as YYYY-MM-DD.`);
    if (expires < today) return problems.push(`${label}: ${id} expired on ${expires}. Recheck the advisory and renew or remove the entry.`);
    if ((expiry.valueOf() - Date.parse(today + 'T00:00:00Z')) / 86400_000 > longestAcceptanceDays)
      return problems.push(`${label}: ${id} expires more than a year ahead. Accept an advisory for at most a year at a time.`);
    accepted.push({id, reason: reason.trim(), expires});
  });
  return {entries: accepted, problems};
}

/** Lists the distinct advisories in an `npm audit --json` report (version 2). */
export function auditAdvisories(report) {
  const found = new Map();
  for (const [name, vulnerability] of Object.entries(report?.vulnerabilities ?? {})) {
    for (const via of vulnerability?.via ?? []) {
      if (typeof via !== 'object' || !via) continue;
      const id = /\/advisories\/(GHSA-[\w-]+)$/.exec(via.url ?? '')?.[1] ?? (via.source === undefined ? undefined : 'npm-' + via.source);
      if (!id) continue;
      const known = found.get(id);
      if (known) known.packages.add(via.name ?? name);
      else found.set(id, {id, severity: via.severity ?? vulnerability.severity, title: via.title ?? '', url: via.url ?? '', packages: new Set([via.name ?? name])});
    }
  }
  return [...found.values()].map(advisory => ({...advisory, packages: [...advisory.packages].sort()}))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Decides the audit result from the production and full reports and the allowlist. */
export function evaluateAudit({production, all, allowlist, today}) {
  const {entries, problems} = parseAuditAllowlist(allowlist, today);
  const errors = [...problems], warnings = [], accepted = [];
  const acceptedIds = new Map(entries.map(entry => [entry.id, entry]));
  const used = new Set();
  const describe = advisory => `${advisory.id} (${advisory.severity}) in ${advisory.packages.join(', ')}: ${advisory.title}${advisory.url ? ' ' + advisory.url : ''}`;
  const productionIds = new Set();
  for (const advisory of auditAdvisories(production)) {
    productionIds.add(advisory.id);
    if (!blocking.has(advisory.severity)) {
      warnings.push('Production dependency advisory below high: ' + describe(advisory));
      continue;
    }
    const entry = acceptedIds.get(advisory.id);
    if (entry) {
      used.add(advisory.id);
      accepted.push(`Accepted until ${entry.expires}: ${describe(advisory)}. Reason: ${entry.reason}`);
    } else errors.push('Production dependency advisory: ' + describe(advisory));
  }
  for (const advisory of auditAdvisories(all)) {
    if (productionIds.has(advisory.id)) continue;
    if (acceptedIds.has(advisory.id)) used.add(advisory.id);
    warnings.push('Development dependency advisory: ' + describe(advisory));
  }
  for (const {id} of entries)
    if (!used.has(id)) warnings.push(`${auditAllowlistFile} accepts ${id}, which npm audit no longer reports. Remove the entry.`);
  return {errors, warnings, accepted};
}

function npmCommand(env) {
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const posixBundled = join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const cli = [env.npm_execpath, bundled, posixBundled].find(path => path?.endsWith('npm-cli.js') && existsSync(path));
  return cli && [process.execPath, cli];
}

/** Runs one `npm audit --json` and classifies the result as a report, an outage or a failure. */
export function runNpmAudit(args, {cwd, env = process.env, spawn = spawnSync} = {}) {
  const npm = npmCommand(env);
  if (!npm) return {failure: 'could not find npm-cli.js. Run this through `npm run audit:deps`.'};
  // A user-level omit or production setting must not hide development advisories from the full run.
  const {npm_config_omit, npm_config_production, NPM_CONFIG_OMIT, NPM_CONFIG_PRODUCTION, ...clean} = env;
  const result = spawn(npm[0], [npm[1], 'audit', '--json', ...args], {cwd, env: clean, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024});
  let report;
  try {
    report = JSON.parse(result.stdout || 'null');
  } catch {}
  if (report && typeof report === 'object' && report.auditReportVersion === 2 && report.vulnerabilities) return {report};
  if (result.error) return {failure: 'could not start npm: ' + result.error.message};
  // A network error carries its code only inside the message: "request to ... failed, reason: getaddrinfo ENOTFOUND host".
  const code = String(report?.error?.code || report?.code || /\breason: (?:.*\s)?(E[A-Z0-9_]+)\b/.exec(report?.message ?? '')?.[1] || '');
  const status = Number(report?.statusCode);
  const summary = report?.error?.summary || report?.message || result.stderr?.trim().split(/\r?\n/).at(-1) || `npm audit exited with ${result.status}`;
  return {[outageCode.test(code) || outageStatus(status) ? 'outage' : 'failure']: (code ? code + ': ' : '') + summary};
}

/** Runs an audit, retrying once after an outage. */
export function auditWithRetry(args, {retryDelayMs = 10_000, ...options} = {}) {
  const first = runNpmAudit(args, options);
  if (!first.outage) return first;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelayMs);
  return runNpmAudit(args, options);
}

function annotate(kind, message) {
  if (process.env.GITHUB_ACTIONS === 'true') console.log(`::${kind}::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  else (kind === 'error' ? console.error : console.log)(`${kind === 'error' ? 'Error' : 'Warning'}: ${message}`);
}

export function main(argv = process.argv.slice(2), {cwd = process.cwd(), run = auditWithRetry, today = new Date().toISOString().slice(0, 10)} = {}) {
  const onOutage = argv.find(arg => arg.startsWith('--on-outage='))?.slice('--on-outage='.length) ?? 'fail';
  const unknown = argv.filter(arg => !/^--on-outage=(?:warn|fail)$/.test(arg));
  if (unknown.length) {
    console.error('Usage: node scripts/audit-dependencies.mjs [--on-outage=warn|fail]');
    return 2;
  }
  const allowlistPath = join(cwd, auditAllowlistFile);
  const allowlist = existsSync(allowlistPath) ? readFileSync(allowlistPath, 'utf8') : undefined;
  const production = run(['--omit=dev'], {cwd});
  const all = production.report ? run([], {cwd}) : production;
  const unavailable = [production, all].find(result => !result.report);
  if (unavailable) {
    // Still enforce the allowlist rules, which need no registry.
    const {problems} = parseAuditAllowlist(allowlist, today);
    for (const problem of problems) annotate('error', problem);
    if (unavailable.outage) {
      const message = 'npm audit could not reach the registry after one retry: ' + unavailable.outage;
      annotate(onOutage === 'warn' ? 'warning' : 'error', onOutage === 'warn' ? message + '. The weekly security run fails on an outage.' : message);
      return onOutage === 'warn' && !problems.length ? 0 : 1;
    }
    annotate('error', 'npm audit failed: ' + unavailable.failure);
    return 1;
  }
  const {errors, warnings, accepted} = evaluateAudit({production: production.report, all: all.report, allowlist, today});
  for (const line of accepted) console.log(line);
  for (const line of warnings) annotate('warning', line);
  for (const line of errors) annotate('error', line);
  if (errors.length)
    console.error(`\n${errors.length} problem(s). Update the dependency, or accept an advisory that does not affect Crucible in ${auditAllowlistFile} (see "Dependency audit and code scanning" in the development docs).`);
  else console.log('No unaccepted high or critical advisories in production dependencies.');
  return errors.length ? 1 : 0;
}

// Compare case-insensitively: Windows drive letters can differ in case between argv and the module URL.
const key = path => resolve(path).toLowerCase();
if (process.argv[1] && key(fileURLToPath(import.meta.url)) === key(process.argv[1])) process.exitCode = main();
