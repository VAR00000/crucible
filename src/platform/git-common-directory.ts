import {existsSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';

/**
 * The repository a worktree belongs to, by its real location. Git's documented layout names it in two files, so no Git starts.
 * Undefined for a folder inside a worktree, a bare repository, a submodule or no repository: only Git itself can tell those.
 */
export function commonDirectoryOnDisk(cwd:string):string|undefined{
  const entry=join(cwd,'.git'),kind=statSync(entry,{throwIfNoEntry:false});
  if(kind?.isDirectory()&&existsSync(join(entry,'HEAD')))return realpathSync.native(entry);
  if(!kind?.isFile())return;
  const admin=/^gitdir: (.+)$/m.exec(readFileSync(entry,'utf8'))?.[1]?.trim();
  const shared=admin&&join(resolve(cwd,admin),'commondir');
  if(shared&&existsSync(shared))return realpathSync.native(resolve(dirname(shared),readFileSync(shared,'utf8').trim()));
}
