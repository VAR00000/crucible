import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {windowsJobExecutable} from '../src/platform/windows-job.ts';

/** windows-job.ts imports the Linux helper modules on every platform, and on Linux they are the helper itself. */
const linuxHelperModules=['linux-job.ts','linux-process-identity.ts','program-file.ts','installation-profile.ts'];

/** Put the modules windows-job.ts imports beside a copy of it in directory. */
export function copyWindowsJobImports(directory:string) {
  mkdirSync(directory,{recursive:true});
  for(const name of linuxHelperModules)copyFileSync(fileURLToPath(new URL('../src/platform/'+name,import.meta.url)),join(directory,name));
  // The helper itself is an entry point at the root of src/, above the folder linux-job.ts sits in, and it
  // imports the check record location from a sibling folder.
  copyFileSync(fileURLToPath(new URL('../src/linux-job-cli.ts',import.meta.url)),join(directory,'..','linux-job-cli.ts'));
  mkdirSync(join(directory,'..','checks'),{recursive:true});
  copyFileSync(fileURLToPath(new URL('../src/checks/check-records.ts',import.meta.url)),join(directory,'..','checks','check-records.ts'));
}

export function copyBuiltWindowsJob(root:string) {
  if(process.platform!=='linux'&&process.platform!=='win32')return;
  copyWindowsJobImports(join(root,'src','platform'));
  if(process.platform!=='win32')return;
  const source=windowsJobExecutable(),directory=join(root,'dist','src');
  mkdirSync(directory,{recursive:true});
  for(const suffix of ['','.sha256'])copyFileSync(source+suffix,join(directory,'windows-job.exe'+suffix));
}

export function buildFixtureWindowsJob(root:string) {
  if(process.platform!=='win32')return;
  const script=fileURLToPath(new URL('../scripts/build-windows-job.mjs',import.meta.url));
  execFileSync(process.execPath,[script],{cwd:root,windowsHide:true});
}
