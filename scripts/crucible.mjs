#!/usr/bin/env node
import {existsSync} from 'node:fs';
import {installerCommands, installerEnvironment} from './install-environment.mjs';

const isInstaller = installerCommands.includes(process.argv[2]);
const problem = isInstaller && installerEnvironment();
if (problem) {
  console.log(problem);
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
    console.error('Crucible needs its build. Run the Git-source setup command in the Quick start, or build an authorized release checkout.');
    process.exitCode = 1;
  }
}
