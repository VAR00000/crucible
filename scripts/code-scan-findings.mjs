// Fails the Security workflow when CodeQL found something: node scripts/code-scan-findings.mjs <folder with the SARIF files>
//
// CodeQL itself only uploads its findings, and GitHub fails a check for new ones on pull requests to public main alone. A finding
// of an ordinary change was therefore first seen on the release pull request of a stable version (#1147).
import {readFileSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

/** The findings of one SARIF file, as one line each. */
export function codeScanFindings(sarif) {
  return sarif.runs.flatMap(run => run.results ?? []).map(result => {
    const place = result.locations?.[0]?.physicalLocation;
    const file = place?.artifactLocation?.uri ?? '', line = place?.region?.startLine ?? 1;
    // CodeQL writes links to the steps of a flow as [text](number).
    const text = String(result.message?.text ?? '').replace(/\[([^\]]*)\]\(\d+\)/g, '$1').split(/\r?\n/)[0];
    return {rule: result.ruleId, file, line, text};
  });
}

/** Whether the newest Security run on the commit of a CI run failed. Anything else that is not a clean scan is only a note, so a passed CI keeps its result. */
export function codeScanOfRun(api, ciRun) {
  try {
    const {head_sha: commit} = api('GET', `actions/runs/${ciRun}`);
    const runs = api('GET', `actions/workflows/security.yml/runs?head_sha=${commit}&per_page=20`).workflow_runs ?? [];
    const latest = runs.sort((a, b) => b.id - a.id)[0];
    if (!latest) return {failed: false, note: 'No code scan of this commit was found.'};
    if (latest.conclusion === 'success') return {failed: false};
    if (latest.conclusion === 'failure') return {failed: true, note: `The code scan failed: ${latest.html_url}`};
    return {failed: false, note: `The code scan has no result (${latest.conclusion ?? latest.status}): ${latest.html_url}`};
  } catch (error) {
    return {failed: false, note: `The code scan could not be read: ${String(error?.message ?? error).split(/\r?\n/)[0]}`};
  }
}

export function main(argv = process.argv.slice(2)) {
  if (argv.length !== 1 || !argv[0]) {
    console.error('Usage: node scripts/code-scan-findings.mjs <folder with the SARIF files>');
    return 2;
  }
  const files = readdirSync(argv[0]).filter(name => name.endsWith('.sarif'));
  if (!files.length) {
    console.error(`No SARIF file in ${argv[0]}, so nothing says whether CodeQL found something.`);
    return 1;
  }
  const findings = files.flatMap(name => codeScanFindings(JSON.parse(readFileSync(join(argv[0], name), 'utf8'))));
  const escape = text => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  for (const {rule, file, line, text} of findings)
    console.log(process.env.GITHUB_ACTIONS === 'true' ? `::error file=${file},line=${line},title=${rule}::${escape(text)}` : `${file}:${line} ${rule}: ${text}`);
  console.log(findings.length ? `${findings.length} finding(s). Fix the code, or exclude a query that never fits Crucible in .github/codeql/codeql-config.yml with the reason.` :
    'CodeQL found nothing.');
  return findings.length ? 1 : 0;
}

// Compare case-insensitively: Windows drive letters can differ in case between argv and the module URL.
const key = path => resolve(path).toLowerCase();
if (process.argv[1] && key(fileURLToPath(import.meta.url)) === key(process.argv[1])) process.exitCode = main();
