import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {isAbsolute,relative,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {auditFailure,auditUnfinished,fixtureConsistencyExemptions,fixtureStores} from './suite-consistency.ts';

const scratch=fs.realpathSync.native(tmpdir()), audit=fileURLToPath(new URL('./suite-consistency.ts',import.meta.url));
const failures:string[]=[],unfinished:string[]=[];
const fixtureRoots=new Set([scratch]);
const owned=(path:string)=>{
  for(const root of fixtureRoots){
    const part=relative(root,path);
    if(part!=='..'&&!part.startsWith('..'+sep)&&!isAbsolute(part))return true;
  }
  return false;
};
const auditStores=(paths:string[])=>{
  // Isolate Git, Temporal and SQLite handles from the test process and bound the readback.
  const result=spawnSync(process.execPath,[audit],{encoding:'utf8',windowsHide:true,timeout:Number(process.env.CRUCIBLE_TEST_AUDIT_MS)||30_000,
    input:JSON.stringify({paths,exemptions:fixtureConsistencyExemptions()}),
    env:{...process.env,NODE_TEST_CONTEXT:undefined}});
  if(result.error){
    const found=result.stderr?.includes(auditFailure),late=(result.error as NodeJS.ErrnoException).code==='ETIMEDOUT';
    if(found)failures.push(result.stderr);
    (late&&!found?unfinished:failures).push(`Could not finish auditing ${paths.join(', ')}: ${result.error.message}`);
  }
  else if(result.status!==0)failures.push(result.stderr||`Audit exited with ${result.signal??result.status}`);
};
const auditBeforeRemoval=(input:fs.PathLike)=>{
  const path=resolve(typeof input==='object'&&'protocol' in input?fileURLToPath(input):String(input));
  if(!owned(path))return;
  const real=fs.realpathSync.native;
  if(!fs.existsSync(path)||!owned(real(path))||fixtureStores(path).next().done)return;
  // Audit stores removed by fixture cleanup while their original paths still exist.
  auditStores([path]);
};
const mkdtemp=fs.mkdtempSync;
fs.mkdtempSync=((...args:Parameters<typeof mkdtemp>)=>{
  const path=mkdtemp(...args);
  const resolved=fs.realpathSync.native(path);
  if(!owned(resolved))fixtureRoots.add(resolved);
  return path;
}) as typeof mkdtemp;
const remove=fs.rmSync,unlink=fs.unlinkSync,removeAsync=fs.promises.rm,unlinkAsync=fs.promises.unlink;
fs.rmSync=(path,options)=>{auditBeforeRemoval(path);remove(path,options);};
fs.unlinkSync=path=>{auditBeforeRemoval(path);unlink(path);};
fs.promises.rm=async(path,options)=>{auditBeforeRemoval(path);await removeAsync(path,options);};
fs.promises.unlink=async path=>{auditBeforeRemoval(path);await unlinkAsync(path);};
syncBuiltinESMExports();

if(process.env.NODE_TEST_CONTEXT==='child-v8')process.once('exit',()=>{
  // Node has awaited the file's hooks before its isolated test process exits.
  try{
    const paths=[...fixtureRoots].filter(root=>!fixtureStores(root).next().done);
    if(paths.length)auditStores(paths);
  }catch(error){failures.push(String(error));}
  if(failures.length||unfinished.length){
    process.exitCode ||= 1;
    fs.writeSync(2,[failures.length?auditFailure:auditUnfinished,...failures,...unfinished].join('\n')+'\n');
  }
});
