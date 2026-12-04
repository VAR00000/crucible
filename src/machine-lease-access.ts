import {execFileSync} from 'node:child_process';
import {lstatSync,mkdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {windowsPathAccess} from './watch-security.ts';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';

const accessScript=Buffer.from(`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
${windowsPathAccess}
$db = $env:CRUCIBLE_LEASE_ACCESS_PATH
$dir = [IO.Path]::GetDirectoryName($db)
try {
  $raw = Read-PathAcl $dir $true $true
  if ($null -eq $raw) {
    if ($env:CRUCIBLE_LEASE_ACCESS_CREATE -ne '1') { [Console]::WriteLine('missing'); return }
    [void][IO.Directory]::CreateDirectory($dir, (New-ProtectedDirectoryAcl -OwnerOnly))
    $raw = Read-PathAcl $dir $true $false
  }
  if (!($raw.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected)) {
    throw 'The machine lease directory inherits its access rules.'
  }
  Assert-Acl $raw -1 -ChildTemplates -OwnerOnly
  foreach ($path in @($db, "$db-journal", "$db-wal", "$db-shm")) {
    try { $file = Read-PathAcl $path $false $true $true }
    catch {
      # SQLite can remove a sidecar between Get-Item and Get-Acl.
      if ($path -ne $db -and !(Test-Path -LiteralPath $path)) { continue }
      throw
    }
    if ($null -ne $file) { Assert-Acl $file -1 -OwnerOnly }
  }
  [Console]::WriteLine('ready')
} catch {
  [Console]::WriteLine("Machine leases are unavailable at '$script:aclPath'. $($_.Exception.Message)")
  exit 1
}
`,'utf16le').toString('base64');

/** Check the private directory and SQLite sidecars before opening the table. */
export function checkMachineLeaseAccess(path:string,create=false):boolean {
  const directory=dirname(path);
  if(!create&&!lstatSync(directory,{throwIfNoEntry:false}))return false;
  if(process.platform==='win32'){
    try{
      const result=execFileSync(join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoProfile','-NonInteractive','-EncodedCommand',accessScript],{
          env:windowsPowerShellEnvironment({...process.env,CRUCIBLE_LEASE_ACCESS_PATH:path,CRUCIBLE_LEASE_ACCESS_CREATE:create?'1':'0'}),
          encoding:'utf8',stdio:'pipe',windowsHide:true,timeout:5_000,
        }).trim();
      if(result==='ready')return true;
      if(result==='missing'&&!create)return false;
      throw Error('Windows permission check returned no access receipt');
    }catch(error){
      const {stdout,stderr,code}=error as {stdout?:string;stderr?:string;code?:string};
      const detail=stdout?.trim()||stderr?.trim().split(/\r?\n/,1)[0];
      throw Error(detail||`Could not verify machine lease permissions at '${path}'${code?` (${code})`:''}.`);
    }
  }
  if(create)mkdirSync(directory,{recursive:true,mode:0o700});
  for(const file of [directory,path,path+'-journal',path+'-wal',path+'-shm']){
    const stat=lstatSync(file,{throwIfNoEntry:false});
    if(stat&&(stat.uid!==process.getuid?.()||(file===directory?!stat.isDirectory()||!!(stat.mode&0o077):
      !stat.isFile()||stat.nlink!==1||!!(stat.mode&0o022))))
      throw Error(`Machine lease path '${file}' has an unsafe owner, file type or permissions.`);
  }
  return true;
}
