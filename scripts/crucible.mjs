#!/usr/bin/env node
import {existsSync} from 'node:fs';
import {installerCommands, installerEnvironment} from './install-environment.mjs';

const [command, subcommand] = process.argv.slice(2);
const isInstaller = installerCommands.includes(command) && !(command === 'setup' && ['status', 'checks', 'coverage', 'budget', 'decline', 'tracker', 'intake', 'sync'].includes(subcommand));
const doctor = command === 'doctor';
function doctorFailure(name, detail) {
  console.log(process.argv.includes('--json') ?
    JSON.stringify({ok:false,status:'error',error:detail,checks:[{name,status:'FAIL',detail,required:true}]}) :
    `Crucible doctor\nFAIL | ${name} | ${detail}`);
}
const problem = isInstaller && installerEnvironment();
if (problem) {
  if (doctor && process.argv.includes('--json')) doctorFailure('Runtime environment', problem);
  else console.log(problem);
  process.exitCode = 1;
} else {
  const built = new URL('../dist/src/cli.js', import.meta.url);
  const source = new URL('../src/cli.ts', import.meta.url);
  const entry = existsSync(built) ? built :
    existsSync(source) && existsSync(new URL('../node_modules/yaml/package.json', import.meta.url)) ? source : undefined;
  try {
    if (!entry) throw Error('Crucible needs its build.');
    await import(entry);
  } catch (error) {
    if (!isInstaller && entry) throw error;
    const fix = 'Run the Git-source setup command in the Quick start, or build an authorized release checkout.';
    if (doctor) doctorFailure('Doctor startup', (error instanceof Error ? error.message : String(error)) + ' ' + fix);
    else console.error('Crucible needs its build. ' + fix);
    process.exitCode = 1;
  }
}
