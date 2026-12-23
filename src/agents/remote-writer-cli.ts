import {createHash} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {remoteWriterPatch,remoteWriterPatchFile,remoteWriterPatchLimit} from './remote-writer.ts';

/** Keep a Codex cloud result for the Runner: the raw diff, or the one diff block of the task's final message. */
export function storeRemoteWriterPatch(state:string,request:string,file:string,finished=false){
  const target=remoteWriterPatchFile(state,request);
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile())throw Error('The --patch file does not exist or is not a regular file.');
  if(stat.size>remoteWriterPatchLimit)throw Error('The Codex cloud result is larger than 16 MiB.');
  const patch=remoteWriterPatch(readFileSync(file));
  mkdirSync(dirname(target),{recursive:true});
  // Until the request is finished a new patch replaces an earlier one whose report failed; afterwards only the same patch repeats.
  if(!finished)writeFileSync(target,patch);
  else if(!existsSync(target)||!readFileSync(target).equals(patch))
    throw Error('A different Codex cloud result was already reported for this request.');
  return {sha256:createHash('sha256').update(patch).digest('hex')};
}
