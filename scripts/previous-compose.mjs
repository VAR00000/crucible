import {execFileSync} from 'node:child_process';
import {installedGit} from '../src/platform/windows-long-paths.ts';

/** The newest Temporal compose file in this checkout's history that names all of these images, for putting the previous version back. */
export function previousCompose(root,images){
 const file='deploy/temporal/compose.yaml',git=args=>execFileSync(installedGit(root),args,{cwd:root,encoding:'utf8',windowsHide:true,timeout:30_000});
 try{
  for(const commit of git(['log','--format=%H','--',file]).split(/\r?\n/).filter(Boolean)){
   const text=git(['show',`${commit}:${file}`]),words=text.split(/\s+/);
   if(images.every(image=>words.includes(image)))return text;
  }
 }catch{ /* Without its history the current file is used, with the previous images. */ }
}
