import {realpathSync} from 'node:fs';
import {basename,dirname,join,resolve,sep} from 'node:path';

/**
 * The identity of a filesystem path: its real location (junctions such as %LOCALAPPDATA%\herdr-factory -> crucible
 * and 8.3 short names resolved), case-folded on Windows. A path that does not exist yet resolves through its nearest
 * existing ancestor, so a planned worktree under the junction and the same one under the real home are equal.
 */
export function canonicalPath(path:string):string{
 let full=resolve(path);
 try{full=realpathSync.native(full);}
 catch{
  const rest:string[]=[];
  for(let directory=full;;){
   const parent=dirname(directory);
   if(parent===directory)break;
   rest.unshift(basename(directory));directory=parent;
   try{full=join(realpathSync.native(directory),...rest);break;}catch{/* Keep climbing to an existing ancestor. */}
  }
 }
 return process.platform==='win32'?full.toLowerCase():full;
}

/** The identity of an existing path; throws for one that is missing. */
export function realIdentity(path:string):string{
 const real=realpathSync.native(path);
 return process.platform==='win32'?real.toLowerCase():real;
}

/** Whether two paths name the same location. Compare workspaces, thread and artifact directories with this, never as strings. */
export const samePath=(a:string,b:string):boolean=>canonicalPath(a)===canonicalPath(b);

/** Whether `path` lies strictly inside `root`, by real location and bounded by a separator. */
export function insidePath(root:string,path:string):boolean{
 const parent=canonicalPath(root),child=canonicalPath(path);
 return child.startsWith(parent.endsWith(sep)?parent:parent+sep);
}

/**
 * Where a state lives, given its store file as a repository route records it. Routes keep a migrated state's old
 * identity (…\herdr-factory\factory.sqlite); new worktrees and files must go to the real home, not through the junction.
 */
export function stateLocation(stateFile:string):string{
 const directory=dirname(resolve(stateFile));
 try{return realpathSync.native(directory);}catch{return directory;}
}
