import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

export async function lockFixtureFile(path:string):Promise<()=>Promise<void>>{
  // Lock the bytes so the fixture fails at read time even when Node opens the file.
  const holder=spawn('powershell.exe',['-NoProfile','-Command',
    '$ErrorActionPreference="Stop"; $file=[IO.File]::Open($env:HERDR_FIXTURE_LOCK,"Open","ReadWrite","None"); try {$file.Lock(0,$file.Length); [Console]::WriteLine("locked"); if ([Console]::OpenStandardInput().ReadByte() -ne 1) {throw "Lock closed before release"}} finally {$file.Dispose()}'],
    {env:{...process.env,HERDR_FIXTURE_LOCK:path},windowsHide:true});
  const closed=once(holder,'close');
  const release=async()=>{
    if(!holder.stdin.writableEnded)holder.stdin.end(Buffer.from([1]));
    assert.deepEqual(await closed,[0,null]);
  };
  try{assert.equal(String((await Promise.race([once(holder.stdout,'data'),closed]))[0]).trim(),'locked');}
  catch(error){await release();throw error;}
  return release;
}
