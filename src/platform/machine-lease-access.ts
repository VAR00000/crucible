import {execFileSync} from 'node:child_process';
import {chmodSync,existsSync,lstatSync,mkdirSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {nativeAclOptions,nativeAclPath,readWindowsAccess,windowsAclRules} from './windows-acl.ts';
import {windowsPathAccess,withWindowsJobExecutable} from './windows-job.ts';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';

/** The folder of this account's machine-wide databases, or nothing without a per-user data folder. */
export const machineLeaseDirectory=(env:NodeJS.ProcessEnv=process.env):string|undefined=>
  env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY??(env.LOCALAPPDATA?join(env.LOCALAPPDATA,'Crucible-Leases'):undefined);

export function machineLeasePath(env:NodeJS.ProcessEnv=process.env):string {
  const directory=machineLeaseDirectory(env);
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
  $protected = [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected
  if ($env:CRUCIBLE_LEASE_ACCESS_CREATE -eq '1' -and !($raw.ControlFlags -band $protected)) {
    # Releases before 1.5.1 made this folder for the spend ledger with inherited rules (#1187). Close it when only this
    # account and Windows itself could write there.
    Assert-Acl $raw $writeMask -ChildTemplates
    [IO.Directory]::SetAccessControl($dir, (New-ProtectedDirectoryAcl -OwnerOnly))
    $raw = Read-PathAcl $dir $true $false
  }
  if (!($raw.ControlFlags -band $protected)) {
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

/** The native helper's verdict, or undefined when it cannot read these paths. */
function nativeLeaseVerdict(path:string):'missing'|'ready'|'unsafe'|undefined {
  const directory=dirname(path),output=nativeLeaseReport(path);
  if(output===undefined)return;
  const {User,Elevated,Watcher:folder,Files}=readWindowsAccess(directory,output,(file,detail)=>{throw refusal(file,detail);});
  if(typeof Elevated!=='boolean')throw refusal(directory,'The native ACL report has a missing or invalid Elevated flag.');
  const {pathIsSafe,aclIsSafe}=windowsAclRules(User,true,Elevated);
  if(folder===null&&Files.length===0)return 'missing';
  return pathIsSafe(folder,true)&&folder.Path===directory&&folder.Protected&&aclIsSafe(folder,-1,true)&&
    Files.length===leaseSuffixes.length&&Files.every((file,index)=>file===null||
      file.Path===path+leaseSuffixes[index]&&pathIsSafe(file,false)&&file.Links===1&&aclIsSafe(file,-1))?'ready':'unsafe';
}

/** Creates a database's folder when it is missing; the shared machine folder is private to this account from the start. */
export function createDatabaseFolder(path:string):void {
  const directory=dirname(path);
  if(directory!==machineLeaseDirectory())mkdirSync(directory,{recursive:true});
  else if(!existsSync(directory))checkMachineLeaseAccess(path,true);
}

/** Check the private directory and SQLite sidecars before opening the table. `create` also makes or closes the directory. */
export function checkMachineLeaseAccess(path:string,create=false):boolean {
  const directory=dirname(path);
  if(!create&&!lstatSync(directory,{throwIfNoEntry:false}))return false;
  if(process.platform==='win32'){
    const verdict=nativeLeaseVerdict(path),unsafe=verdict==='unsafe';
    if(verdict==='ready')return true;
    if(verdict==='missing'&&!create)return false;
    try{
      const result=execFileSync(join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
        ['-NoProfile','-NonInteractive','-EncodedCommand',accessScript],{
          env:windowsPowerShellEnvironment({...process.env,CRUCIBLE_LEASE_ACCESS_PATH:path,CRUCIBLE_LEASE_ACCESS_CREATE:create?'1':'0'}),
          encoding:'utf8',stdio:'pipe',windowsHide:true,timeout:referenceTimeout,
        }).trim();
      if(result==='ready'){
        // Creating may have closed a folder with inherited rules, so the helper looks again.
        if(unsafe&&(!create||nativeLeaseVerdict(path)==='unsafe'))throw refusal(path,'The native ACL reader could not verify access.');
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
  if(create){
    mkdirSync(directory,{recursive:true,mode:0o700});
    // Releases before 1.5.1 made this folder for the spend ledger with the default mode (#1187).
    const made=lstatSync(directory);
    if(made.isDirectory()&&made.uid===process.getuid?.()&&made.mode&0o077&&!(made.mode&0o002))chmodSync(directory,0o700);
  }
  for(const file of [directory,path,path+'-journal',path+'-wal',path+'-shm']){
    const stat=lstatSync(file,{throwIfNoEntry:false});
    if(stat&&(stat.uid!==process.getuid?.()||(file===directory?!stat.isDirectory()||!!(stat.mode&0o077):
      !stat.isFile()||stat.nlink!==1||!!(stat.mode&0o022))))
      throw Error(`Machine lease path '${file}' has an unsafe owner, file type or permissions.`);
  }
  return true;
}
