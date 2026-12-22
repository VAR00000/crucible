import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {processIdentity} from './process-identity.ts';

export const activationMarker = (root:string) => join(root,'.factory','activate.lock');

export function activationHeld(root:string):boolean {
  const path=activationMarker(root);
  const entry=lstatSync(path,{throwIfNoEntry:false});
  if(!entry) return false;
  // The old activator owns a directory marker. Unrecognized markers also belong to someone else.
  if(!entry.isFile()||entry.size>1024) return true;
  let marker:{pid?:number;identity?:string}|null;
  try {marker=JSON.parse(readFileSync(path,'utf8'));}
  catch(error) {
    return (error as NodeJS.ErrnoException).code!=='ENOENT';
  }
  const pid=marker?.pid, identity=marker?.identity;
  if(typeof pid!=='number'||!Number.isSafeInteger(pid)||pid<=0||typeof identity!=='string'||!/^\d+$/.test(identity)) return true;
  return processIdentity(pid)===identity;
}
