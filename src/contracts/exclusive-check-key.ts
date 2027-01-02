import {createHash} from 'node:crypto';
import {resolve} from 'node:path';

/** The lock identity of an exclusive check: the project repository and the check's name. */
export function exclusiveCheckKey(repo:string,name:string):string{
  const path=resolve(repo);
  return createHash('sha256').update((process.platform==='win32'?path.toLowerCase():path)+'\0'+name).digest('hex');
}
