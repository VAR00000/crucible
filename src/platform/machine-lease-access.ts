import {execFileSync} from 'node:child_process';
import {lstatSync,mkdirSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {nativeAclOptions,nativeAclPath,readWindowsAccess,windowsAclRules} from './windows-acl.ts';
import {windowsPathAccess,withWindowsJobExecutable} from './windows-job.ts';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';

export function machineLeasePath(env:NodeJS.ProcessEnv=process.env):string {
  const directory=env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY??(env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'Crucible-Leases'));
  if(!directory||!isAbsolute(directory))throw Error('Machine lease directory must be absolute. Set LOCALAPPDATA to the account’s local application data.');
  return join(directory,'machine-leases.sqlite');
}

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

const leaseSuffixes=['','-wal','-shm','-journal'];
const refusal=(path:string,detail:string)=>Error(`Machine leases are unavailable at '${path}'. ${detail}`);
const referenceTimeout=45_000;

function nativeLeaseReport(path:string):string|undefined {
  if(!nativeAclPath(path))return;
  try {
    return withWindowsJobExecutable(helper=>execFileSync(helper,['lease-acl',path],{...nativeAclOptions,stdio:'pipe'}));
  }catch(error) {
    if((error as NodeJS.ErrnoException).code==='ETIMEDOUT')
      throw refusal(path,`The native ACL reader timed out after ${nativeAclOptions.timeout/1000} seconds.`);
    // Older builds and unsupported paths can still use the PowerShell reference.
  }
}

/** Check the private directory and SQLite sidecars before opening the table. */
export function checkMachineLeaseAccess(path:string,create=false):boolean {
  const directory=dirname(path);
  if(!create&&!lstatSync(directory,{throwIfNoEntry:false}))return false;
  if(process.platform==='win32'){
    const output=nativeLeaseReport(path);
    let unsafe=false;
    if(output!==undefined){
      const {User,Elevated,Watcher:folder,Files}=readWindowsAccess(directory,output,(file,detail)=>{throw refusal(file,detail);});
      if(typeof Elevated!=='boolean')throw refusal(directory,'The native ACL report has a missing or invalid Elevated flag.');
      const {pathIsSafe,aclIsSafe}=windowsAclRules(User,true,Elevated);
      if(folder===null&&Files.length===0){
        if(!create)return false;
      }else{
        if(pathIsSafe(folder,true)&&folder.Path===directory&&folder.Protected&&aclIsSafe(folder,-1,true)&&
           Files.length===leaseSuffixes.length&&Files.every((file,index)=>file===null||
            file.Path===path+leaseSuffixes[index]&&pathIsSafe(file,false)&&file.Links===1&&aclIsSafe(file,-1)))return true;
        unsafe=true;
      }
    }
    try{
      const result=execFileSync(join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoProfile','-NonInteractive','-EncodedCommand',accessScript],{
          env:windowsPowerShellEnvironment({...process.env,CRUCIBLE_LEASE_ACCESS_PATH:path,CRUCIBLE_LEASE_ACCESS_CREATE:create?'1':'0'}),
          encoding:'utf8',stdio:'pipe',windowsHide:true,timeout:referenceTimeout,
        }).trim();
      if(result==='ready'){
        if(unsafe)throw refusal(path,'The native ACL reader could not verify access.');
        return true;
      }
      if(result==='missing'&&!create)return false;
      throw Error('Windows permission check returned no access receipt');
    }catch(error){
      const {stdout,stderr,code}=error as {stdout?:string;stderr?:string;code?:string};
      if(code==='ETIMEDOUT')throw refusal(path,`Windows PowerShell timed out after ${referenceTimeout/1000} seconds.`);
      const detail=stdout?.trim()||stderr?.trim().split(/\r?\n/,1)[0];
      if(detail)throw Error(detail,{cause:error});
      if(unsafe)throw error;
      throw Error(`Could not verify machine lease permissions at '${path}'${code?` (${code})`:''}.`,{cause:error});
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
