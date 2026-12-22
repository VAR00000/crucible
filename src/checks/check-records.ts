import {mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {linuxJobDirectory} from '../platform/linux-job.ts';

/**
 * Where exclusive and serialized check owners and the shared-check overlap database live.
 * Windows keeps the per-user temporary directory that the native helper (scripts/windows-job.cs) uses.
 * Linux uses the private, owner-checked job directory, because /tmp is shared and TMPDIR differs between
 * shells, Herdr Core terminals and test runs.
 */
export function checkRecordDirectory():string{
  const directory=process.platform==='win32'?join(tmpdir(),'herdr-factory-checks'):join(linuxJobDirectory(),'checks');
  mkdirSync(directory,{recursive:true,mode:0o700});
  return directory;
}

/** The same directory without creating it, for readers. */
export function checkRecordPath(name:string):string{
  return process.platform==='win32'?join(tmpdir(),'herdr-factory-checks',name):join(linuxJobDirectory(),'checks',name);
}
