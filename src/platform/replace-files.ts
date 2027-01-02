import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,statSync} from 'node:fs';
import {dirname,join} from 'node:path';

const pause=(milliseconds:number)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,milliseconds);

/** The paths of all files below a folder, relative to it. */
const filesBelow=(directory:string)=>readdirSync(directory,{recursive:true,withFileTypes:true}).filter(entry=>!entry.isDirectory())
  .map(entry=>join(entry.parentPath,entry.name).slice(directory.length+1));

/**
 * Moves a file over another that programs may have open. Windows refuses that while one reads the old file, which takes a few
 * milliseconds, and for as long as it is a running program. Such a file can still be renamed, so it makes room in `aside`.
 */
export function replaceFile(from:string,to:string,aside:string):void {
  mkdirSync(dirname(to),{recursive:true});
  const moved=join(aside,randomUUID());
  for(let attempt=1;;attempt++){
    try{renameSync(from,to);return;}
    catch(error){
      if(!['EPERM','EBUSY','EACCES'].includes((error as NodeJS.ErrnoException).code??'')||attempt>=40){
        // It was the new file that could not be moved.
        if(existsSync(moved))renameSync(moved,to);
        throw error;
      }
      if(attempt>=10&&!existsSync(moved)){
        mkdirSync(aside,{recursive:true});
        try{renameSync(to,moved);continue;}catch{/* Held without the right to rename it. Try again. */}
      }
      pause(25);
    }
  }
}

/** Empties the folder of files that made room, except those that still run. */
export function clearReplaced(aside:string):void {
  try{rmSync(aside,{recursive:true,force:true});}catch{/* The next build tries again. */}
}

/** Moves every file below `from` that differs to the same place below `to`, and leaves each file that stays the same untouched. */
export function replaceFiles(from:string,to:string,aside:string,{times=false}={}):void {
  const same=(file:string)=>{
    const [one,other]=[join(from,file),join(to,file)];
    try{return (!times||Math.abs(statSync(one).mtimeMs-statSync(other).mtimeMs)<2)&&readFileSync(one).equals(readFileSync(other));}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error;}
  };
  for(const file of filesBelow(from))if(!same(file))replaceFile(join(from,file),join(to,file),aside);
}

/** Makes `to` what its copy `from` holds, file by file: Windows refuses to move a folder away while a program in it runs. */
export function restoreFiles(from:string,to:string,aside:string):void {
  const kept=new Set(filesBelow(from));
  for(const file of filesBelow(to))if(!kept.has(file)&&!join(to,file).startsWith(aside))rmSync(join(to,file),{recursive:true,force:true,maxRetries:10,retryDelay:50});
  replaceFiles(from,to,aside,{times:true});
}
