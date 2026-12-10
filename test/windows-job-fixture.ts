import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {windowsJobExecutable} from '../src/windows-job.ts';

/** windows-job.ts imports these modules on every platform. */
const windowsJobImports=['linux-process-identity.ts'];

/** Put the modules windows-job.ts imports beside a copy of it in directory. */
export function copyWindowsJobImports(directory:string) {
  mkdirSync(directory,{recursive:true});
  for(const name of windowsJobImports)copyFileSync(fileURLToPath(new URL('../src/'+name,import.meta.url)),join(directory,name));
}

export function copyBuiltWindowsJob(root:string) {
  if(process.platform!=='win32')return;
  copyWindowsJobImports(join(root,'src'));
  const source=windowsJobExecutable(),directory=join(root,'dist','src');
  mkdirSync(directory,{recursive:true});
  for(const suffix of ['','.sha256'])copyFileSync(source+suffix,join(directory,'windows-job.exe'+suffix));
}

export function buildFixtureWindowsJob(root:string) {
  const script=fileURLToPath(new URL('../scripts/build-windows-job.mjs',import.meta.url));
  execFileSync(process.execPath,[script],{cwd:root,windowsHide:true});
}
