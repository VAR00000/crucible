import {appendFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {legReport} from './ci-windows-legs.mjs';

/*
 * Final step of the upgrade job's informational legs (#909, #910): they are continue-on-error, so a failure leaves `ci` green. This step
 * (always run) names every failed leg in a ::warning:: and in the step summary, and sets the `failed` step output so the next step uploads
 * the `windows-legs-failed` artifact, which scripts/publish-public.mjs refuses to promote past unless the owner passes --override-legs.
 *
 *   node ci-legs-report.mjs <leg directory>      env: IN_FLIGHT_OUTCOME, SHIMS_OUTCOME (steps.<id>.outcome)
 */
const directory = process.argv[2];
if (!directory) throw Error('Usage: ci-legs-report.mjs <leg directory>');
const shims = process.env.SHIMS_OUTCOME;
const report = legReport(directory, {'update-in-flight': process.env.IN_FLIGHT_OUTCOME, 'shim-pwsh': shims, 'shim-powershell': shims});
for (const line of report.warnings) console.log(line);
for (const line of report.summary) console.log(line);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Informational Windows legs\n\n'+report.summary.join('\n')+'\n');
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'failed='+(report.failed.length ? 'true' : 'false')+'\n');
if (report.failed.length) writeFileSync(join(directory, 'crucible-legs-failed.txt'), report.failed.map(row => row.label).join('\n')+'\n');
