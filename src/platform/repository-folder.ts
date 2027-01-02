import {readFileSync,statSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {commonDirectoryOnDisk} from './git-common-directory.ts';
import {canonicalPath} from './path-identity.ts';

/**
 * The one folder that stands for a Git repository and all its worktrees: its main folder, or its Git directory where that is kept elsewhere
 * (a submodule, a bare repository). Undefined when nobody can tell which repository a folder is: it is gone, it cannot be read, or it has
 * no Git directory. Reads two small files at most and starts no Git.
 */
export function repositoryFolder(folder:string):string|undefined{
 try{
  const directory=commonDirectoryOnDisk(folder)??ownDirectory(folder);
  if(!directory||!statSync(join(directory,'HEAD')).isFile()||!statSync(join(directory,'objects')).isDirectory())return;
  const common=canonicalPath(directory);
  return basename(common)==='.git'?dirname(common):common;
 }catch{return;}
}
/** A submodule and a main folder whose Git directory is elsewhere name it in a file; a bare repository is one itself. */
function ownDirectory(folder:string):string|undefined{
 const link=join(folder,'.git');
 if(!statSync(link,{throwIfNoEntry:false}))return folder;
 const named=/^gitdir: (.+?)\r?$/m.exec(readFileSync(link,'utf8'))?.[1];
 return named&&resolve(canonicalPath(folder),named);
}
/** The same for comparing: a folder that cannot be read stands for itself. */
export const repositoryKey=(folder:string):string=>repositoryFolder(folder)??canonicalPath(folder);
