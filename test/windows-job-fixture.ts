import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {windowsJobExecutable} from '../src/windows-job.ts';

/** The Linux stand-in for the native helper is source that windows-job.ts imports beside it. */
const linuxHelperModules=['linux-job.ts','linux-job-cli.ts','linux-process-identity.ts'];

export function copyBuiltWindowsJob(root:string) {
  if(process.platform==='linux'){
    mkdirSync(join(root,'src'),{recursive:true});
    for(const name of linuxHelperModules)copyFileSync(fileURLToPath(new URL('../src/'+name,import.meta.url)),join(root,'src',name));
    return;
  }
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
