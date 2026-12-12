import {createHash} from 'node:crypto';
import {lstatSync,mkdirSync,readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {publishInvocationArtifact} from './invocation-input.ts';
import {remoteWriterPatch,remoteWriterPatchFile,remoteWriterPatchLimit} from './remote-writer.ts';

/** Keep a Codex cloud result for the Runner: the raw diff, or the one diff block of the task's final message. */
export function storeRemoteWriterPatch(state:string,request:string,file:string){
  const target=remoteWriterPatchFile(state,request);
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile())throw Error('The --patch file does not exist or is not a regular file.');
  if(stat.size>remoteWriterPatchLimit)throw Error('The Codex cloud result is larger than 16 MiB.');
  const patch=Buffer.from(remoteWriterPatch(readFileSync(file,'utf8')));
  mkdirSync(dirname(target),{recursive:true});
  // A repeated report keeps the first stored patch; a different one fails the hash check at report time.
  if(!publishInvocationArtifact(target,patch)&&!readFileSync(target).equals(patch))
    throw Error('A different Codex cloud result was already reported for this request.');
  return {sha256:createHash('sha256').update(patch).digest('hex')};
}
