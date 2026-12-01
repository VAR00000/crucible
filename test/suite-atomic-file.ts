import {randomUUID} from 'node:crypto';
import {existsSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';

export function writeSuiteAtomicFile(path:string,contents:string):void{
 const staging=join(dirname(path),`${randomUUID()}.tmp`);
 try{
  writeFileSync(staging,contents,{flag:'wx'});
  renameSync(staging,path);
 }catch(error){
  if(existsSync(staging))unlinkSync(staging);
  throw error;
 }
}
