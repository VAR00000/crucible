import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {windowsPowerShellEnvironment} from '../platform/windows-powershell.ts';
import {GuestFailure} from './council.ts';

// Standard Windows accounts may lack file symlink rights. Only the login is
// copied. Never resurrect a logout or replace a newer owner sign-in.
export function copyCodexLogin(owner:string,guest:string,save=saveWindowsRefresh){
  if(!lstatSync(owner).isFile())throw new GuestFailure('loginLink');
  const original=readFileSync(owner);
  writeFileSync(guest,original,{flag:'wx',mode:0o600});
  return ()=>{
    try{
      if(!lstatSync(guest,{throwIfNoEntry:false})?.isFile())return;
      const updated=readFileSync(guest);
      if(!updated.length||updated.equals(original)||!lstatSync(owner,{throwIfNoEntry:false})?.isFile())return;
      if(readFileSync(owner).equals(original))save(owner,original,updated);
    // Cause left out: what failed handled the owner's sign-in, so a fixed sentence stands for it.
    }catch{throw new GuestFailure('loginSave');}
  };
}

// Recheck under Codex's byte-range lock. File.Replace preserves the destination
// ACL and requires an existing destination. No credentials in argv or diagnostics.
function saveWindowsRefresh(owner:string,original:Buffer,updated:Buffer){
  const script=String.raw`
$ErrorActionPreference = 'Stop'
$path = $env:COUNCIL_LOGIN
$lock = [IO.File]::Open($env:COUNCIL_LOCK,'OpenOrCreate','ReadWrite','ReadWrite')
try {
  for ($i=0; ; $i++) {
    try { $lock.Lock(0,1); break }
    catch [IO.IOException] { if ($i -ge 80) { throw }; Start-Sleep -Milliseconds 50 }
  }
  if (![IO.File]::Exists($path)) { exit 0 }
  if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) { exit 0 }
  $hash = [Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($path))
  if ([Convert]::ToBase64String($hash) -cne $env:COUNCIL_EXPECTED) { exit 0 }
  $tmp = $path + '.' + [Guid]::NewGuid().ToString('N')
  $file = [IO.File]::Open($tmp,'CreateNew','Write','None')
  try {
    try { [Console]::OpenStandardInput().CopyTo($file); $file.Flush($true) }
    finally { $file.Dispose() }
    if ([IO.FileInfo]::new($tmp).Length -ne [long]$env:COUNCIL_SIZE) { throw 'Incomplete login' }
    [IO.File]::Replace($tmp,$path,[System.Management.Automation.Language.NullString]::Value)
  } finally { [IO.File]::Delete($tmp) }
} finally { $lock.Dispose() }
`;
  const result=spawnSync(join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:10000,input:updated,stdio:['pipe','ignore','ignore'],
      env:windowsPowerShellEnvironment({SystemRoot:process.env.SystemRoot,COUNCIL_LOGIN:owner,
        COUNCIL_LOCK:join(dirname(owner),'auth.lock'),COUNCIL_SIZE:String(updated.length),
        COUNCIL_EXPECTED:createHash('sha256').update(original).digest('base64')})});
  // Cause left out: what failed handled the owner's sign-in, so a fixed sentence stands for it.
  if(result.status!==0)throw new GuestFailure('loginSave');
}
