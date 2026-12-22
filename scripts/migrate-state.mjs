// Moves %LOCALAPPDATA%\herdr-factory to %LOCALAPPDATA%\crucible after the rename. Run from the installation checkout
// after activation: it stops this install's dashboard for the old directory, migrates (refusing while goals run or other
// Factory processes use it) and then makes sure a verified dashboard serves the resulting state.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, ensureDashboard } from '../src/dashboard-launch.ts';
import { LEGACY_STATE_DIRECTORY } from '../src/platform/state-home.ts';
import { migrateStateHome, stateMigrationChecks } from '../src/install/state-migration.ts';
import { stopOwnedProcess } from '../src/platform/windows-job.ts';
import { inspectInstallation } from './activate.mjs';

const installation = fileURLToPath(new URL('../', import.meta.url));
const key = path => resolve(path).toLowerCase();

export async function runStateMigration({
  localAppData = process.env.LOCALAPPDATA, root = installation,
  inspect = inspectInstallation, stop = ({ pid, identity }) => stopOwnedProcess(pid, identity),
  checks = stateMigrationChecks(), migrate = () => migrateStateHome(localAppData, checks),
  ensure = ensureDashboard, print = console.log,
} = {}) {
  const legacy = join(localAppData, LEGACY_STATE_DIRECTORY);
  const dashboards = inspect(root, legacy).filter(item => item.kind === 'dashboard' && key(item.state) === key(legacy));
  let stopped = 0;
  for (const dashboard of dashboards) if (stop(dashboard) !== 'absent') stopped++;
  // A dashboard launched through Herdr Core leaves its hc.exe wrapper for a moment after the dashboard stops.
  for (const deadline = Date.now() + 10_000; stopped && Date.now() < deadline && (await checks.processes(legacy)).length;)
    await new Promise(done => setTimeout(done, 500));
  const result = await migrate();
  if (result.status === 'migrated') print(`Moved ${legacy} to ${result.state}; the old path is a junction to it.`);
  else if (result.status === 'legacy') print(`Not moved; ${legacy} stays in use: ${result.reason}`);
  else print(`Nothing to move: ${result.state} ${result.status === 'current' ? 'is the home' : 'is created on first start'}.`);
  for (const warning of result.warnings) print('Warning: ' + warning);
  // Always end with a verified dashboard for the store in use: a retry may follow a run that stopped it and was interrupted.
  let dashboard;
  if (existsSync(join(result.state, 'factory.sqlite'))) {
    let cause;
    try { dashboard = (await ensure(result.state, { force: true, expectedPort: DEFAULT_PORT }))?.url; }
    catch (error) { cause = error; }
    if (!dashboard) throw Error(`The dashboard for ${result.state} could not be started and verified on port ${DEFAULT_PORT}` +
      `${cause ? ` (${cause.message})` : ''}; free the port, then run npm run migrate-state again or crucible dashboard.`, { cause });
    print('Dashboard ' + dashboard);
  }
  return { ...result, dashboard };
}

if (process.argv[1] && key(process.argv[1]) === key(fileURLToPath(import.meta.url))) {
  try {
    if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) throw Error('Run the state migration on Windows.');
    const result = await runStateMigration();
    if (result.status === 'legacy') process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
