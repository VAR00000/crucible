import {execFile,execFileSync,type ExecException} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,readdirSync,realpathSync,renameSync,rmdirSync,unlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {moveLegacyReleaseBackups} from './release.ts';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';

export const hookSecurityWarning='Watcher hooks are disabled. Check ownership and access on the watcher queue and its parent directories.';
export const watchCommandEntry=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'./watch-command.ts':'./watch-command.js',import.meta.url));

export const windowsPathAccess=String.raw`
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
$administrators = 'S-1-5-32-544'
$private = @($sid, 'S-1-5-18', $administrators)
$privileged = $private + 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
$inherited = [int][Security.AccessControl.AceFlags]::Inherited
$inheritOnly = [int][Security.AccessControl.AceFlags]::InheritOnly
# Write data/append/EA/attributes, DELETE, DELETE_CHILD, WRITE_DAC, WRITE_OWNER, GENERIC_ALL and GENERIC_WRITE.
$writeMask = 0x500D0156
# DELETE_CHILD, WRITE_DAC, WRITE_OWNER and GENERIC_ALL allow control over the child or its parent's ACL.
$replaceMask = 0x100C0040

function Get-ReparseTag([string]$path) {
  if (-not ('Crucible.PathMetadata' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace Crucible {
  public static class PathMetadata {
    // WIN32_FIND_DATAW stores the reparse tag in dwReserved0.
    [StructLayout(LayoutKind.Explicit, Size = 592)]
    private struct FindData {
      [FieldOffset(0)] public uint Attributes;
      [FieldOffset(36)] public uint ReparseTag;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern IntPtr FindFirstFileW(string path, out FindData data);

    [DllImport("kernel32.dll")]
    private static extern bool FindClose(IntPtr handle);

    public static uint ReparseTag(string path) {
      path = path.Replace('/', '\\');
      if (!path.StartsWith(@"\\?\")) {
        path = path.StartsWith(@"\\") ? @"\\?\UNC\" + path.Substring(2) : @"\\?\" + path;
      }
      FindData data;
      IntPtr handle = FindFirstFileW(path, out data);
      if (handle == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
      FindClose(handle);
      return (data.Attributes & 0x400) != 0 ? data.ReparseTag : 0;
    }
  }
}
'@
  }
  return [Crucible.PathMetadata]::ReparseTag($path)
}

function Describe-Principal($principal) {
  try { return ("{0} ({1})" -f $principal.Translate([Security.Principal.NTAccount]).Value, $principal.Value) }
  catch { return $principal.Value }
}

function Read-PathAcl($path, $directory, $optional, $rejectHardLinks = $false, [switch]$AllowPlaceholders) {
  $script:aclPath = $path
  try {
    $item = Get-Item -LiteralPath $path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      if (!$AllowPlaceholders) { throw 'The path is a reparse point.' }
      # IsReparseTagNameSurrogate is set on points that redirect the path.
      if ((Get-ReparseTag $path) -band 0x20000000) { throw 'The path is a path-redirecting reparse point.' }
    }
    if ($item.PSIsContainer -ne $directory) { throw 'The path has the wrong file type.' }
    if ($rejectHardLinks -and $item.LinkType -eq 'HardLink') { throw 'The file has multiple hard links.' }
    $acl = Get-Acl -LiteralPath $path
    return [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  } catch [System.Management.Automation.ItemNotFoundException] { if ($optional) { return }; throw }
}

function Test-ElevatedAdministrator {
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-Owner($raw, [switch]$OwnerOnly) {
  if ($null -eq $raw.Owner) { throw 'The path has no owner.' }
  $owner = $raw.Owner.Value
  # Windows can assign Administrators as the default owner for an elevated caller.
  if ($OwnerOnly -and $owner -ne $sid -and ($owner -ne $administrators -or !(Test-ElevatedAdministrator))) {
    throw 'The path must be owned by the current account.'
  }
  if ($privileged -notcontains $owner) { throw "The owner is $(Describe-Principal $raw.Owner), which is outside the trusted accounts." }
}

function Assert-Acl($raw, $mask, [switch]$ReplacingInheritance, [switch]$ChildTemplates, [switch]$OwnerOnly) {
  Assert-Owner $raw -OwnerOnly:$OwnerOnly
  if ($null -eq $raw.DiscretionaryAcl) { throw 'The path has no discretionary ACL.' }
  foreach ($ace in $raw.DiscretionaryAcl) {
    $flags = [int]$ace.AceFlags
    if (!$ChildTemplates -and ($flags -band $inheritOnly)) { continue }
    if ($ReplacingInheritance -and ($flags -band $inherited)) { continue }
    if ($ace -isnot [Security.AccessControl.QualifiedAce]) { throw 'The ACL contains an unsupported access rule.' }
    if ($ace.AceQualifier -ne 'AccessAllowed' -or ($ace.AccessMask -band $mask) -eq 0) { continue }
    $principal = $ace.SecurityIdentifier
    if ($OwnerOnly) {
      if ($principal.Value -ne $sid) { throw "A grant to $(Describe-Principal $principal) allows access outside the current account." }
      continue
    }
    if ($privileged -contains $principal.Value) { continue }
    if ($principal.Value -eq 'S-1-3-0' -and ($flags -band ($inherited -bor $inheritOnly))) { continue }
    $access = if ($mask -eq $replaceMask) { 'replacement access through control over a child path or the directory permissions' } else { 'write access' }
    throw ("A grant to {0} allows {1} (access mask 0x{2:X8})." -f (Describe-Principal $principal), $access, $ace.AccessMask)
  }
}

function New-ProtectedDirectoryAcl([switch]$OwnerOnly) {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  if ($OwnerOnly) { $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid)) }
  $principals = if ($OwnerOnly) { $sid } else { $private }
  foreach ($value in $principals) {
    $account = [Security.Principal.SecurityIdentifier]::new($value)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($account, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
  }
  return $acl
}
`;

const script=`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
${windowsPathAccess}
$operation = $env:CRUCIBLE_WATCH_ACL_OPERATION
$state = $env:CRUCIBLE_WATCH_ACL_STATE
$dir = Join-Path $state $env:CRUCIBLE_WATCH_ACL_DIRECTORY
$db = Join-Path $dir 'queue.sqlite'

function Test-Protected($raw) {
  return [bool]($raw.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected)
}

function Assert-WatcherFiles($optionalDb, $legacy) {
  $script:aclPath = $dir
  $files = @(Get-ChildItem -LiteralPath $dir -Force)
  if (!$optionalDb -and $files.Name -notcontains 'queue.sqlite') {
    $script:aclPath = $db
    throw 'The queue is missing.'
  }
  foreach ($file in $files) {
    $raw = Read-PathAcl $file.FullName $false ($optionalDb -or $file.FullName -ne $db) $legacy
    if ($null -ne $raw) {
      Assert-Acl $raw $writeMask -ReplacingInheritance:($legacy -and !(Test-Protected $raw))
    }
  }
}

try {
  $script:aclPath = $dir
  if ($operation -eq 'create') {
    [void][IO.Directory]::CreateDirectory($dir, (New-ProtectedDirectoryAcl))
    $raw = Read-PathAcl $dir $true $false
    if (!(Test-Protected $raw)) { throw 'The directory still inherits its ACL.' }
    Assert-Acl $raw $writeMask -ChildTemplates
    return
  }

  # Wait queues may inherit write grants. Check the objects SQLite can open, including its sidecars.
  if ($operation -in @('open', 'inspect')) {
    $raw = Read-PathAcl $dir $true $true
    if ($null -eq $raw) {
      if ($operation -eq 'inspect') { return }
      [void][IO.Directory]::CreateDirectory($dir, (New-ProtectedDirectoryAcl))
      $raw = Read-PathAcl $dir $true $false
    }
    Assert-Owner $raw
    foreach ($path in @($db, "$db-wal", "$db-shm", "$db-journal")) {
      $raw = Read-PathAcl $path $false $true $true
      if ($null -ne $raw) { Assert-Owner $raw }
    }
    return
  }

  # Apply the child-replacement check to the state directory and every ancestor.
  for ($path = $state; $path; $path = Split-Path -LiteralPath $path) {
    try { Assert-Acl (Read-PathAcl $path $true $false -AllowPlaceholders) $replaceMask }
    catch {
      throw "$($_.Exception.Message) Choose a state directory with trusted owners and permissions on its parent directories, or ask your administrator to secure this directory."
    }
  }

  $raw = Read-PathAcl $dir $true ($operation -eq 'prepare')
  if ($null -eq $raw) { return }
  $protected = Test-Protected $raw
  $legacy = !$protected -and $operation -eq 'prepare'
  Assert-Acl $raw $writeMask -ReplacingInheritance:$legacy -ChildTemplates
  if (!$protected -and $operation -eq 'register') { throw 'The directory inherits its ACL. Approve protection with watch register.' }
  Assert-WatcherFiles ($operation -eq 'prepare') $legacy
  if ($legacy) { [Console]::WriteLine('inherited') }
} catch {
  [Console]::WriteLine("Watcher hooks are disabled at '$script:aclPath'. $($_.Exception.Message)")
  exit 1
}
`;
const argumentsForCheck=['-NoProfile','-NonInteractive','-OutputFormat','Text','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')];
const powershell=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
// Cold Windows PowerShell startup can take several seconds before the ACL check runs.
const aclTimeoutMs=60_000;
type Operation='create'|'open'|'inspect'|'prepare'|'register'|'check';
const options=(state:string,operation:Operation,directory='watcher')=>({
  env:windowsPowerShellEnvironment({...process.env,CRUCIBLE_WATCH_ACL_STATE:state,CRUCIBLE_WATCH_ACL_OPERATION:operation,
    CRUCIBLE_WATCH_ACL_DIRECTORY:directory}),
  windowsHide:true,timeout:aclTimeoutMs,encoding:'utf8' as const,
});

function windowsError(path:string,operation:Operation,error:ExecException&{status?:number|null},
  stdout=error.stdout?.toString(),stderr=error.stderr?.toString()) {
  const refusal=stdout?.trim();
  if(refusal?.startsWith('Watcher hooks are disabled at '))return refusal;
  const action=operation==='create'?'create a protected directory':'check watcher permissions';
  const detail=error.code==='ETIMEDOUT'||error.killed&&error.code==null
    ?`Windows PowerShell timed out after ${aclTimeoutMs/1000} seconds.`
    :stderr?.trim()||refusal||(typeof error.code==='string'?error.message:
      `Windows PowerShell exited (${error.status??error.code??error.signal??'unknown status'}).`);
  return `Could not ${action} at '${path}'. ${detail}`;
}

function runWindowsAcl(state:string,operation:Operation,directory='watcher') {
  try {return execFileSync(powershell,argumentsForCheck,{...options(state,operation,directory),stdio:'pipe'}).trim();}
  catch(error) {throw Error(windowsError(join(state,directory),operation,error as ExecException),{cause:error});}
}

function statePath(state:string) {
  mkdirSync(state,{recursive:true,mode:0o700});
  return process.platform==='win32'?realpathSync.native(state):resolve(state);
}

export function createWatchDirectory(state:string) {
  const path=statePath(state);
  if(process.platform!=='win32')mkdirSync(join(path,'watcher'),{recursive:true,mode:0o700});
  else runWindowsAcl(path,'open');
  return path;
}

export function checkWatchQueueLocation(state:string) {
  if(process.platform!=='win32')return state;
  const path=realpathSync.native(state);
  runWindowsAcl(path,'inspect');
  return path;
}

function removeStagingQueue(directory:string) {
  for(const name of readdirSync(directory))
    if(/^queue\.sqlite(?:-wal|-shm|-journal)?$/.test(name))unlinkSync(join(directory,name));
  rmdirSync(directory);
}

function queueVersion(directory:string) {
  return ['queue.sqlite','queue.sqlite-wal','queue.sqlite-journal'].flatMap(name=>{
    const file=lstatSync(join(directory,name),{bigint:true,throwIfNoEntry:false});
    // SQLite can create an empty WAL even for a read-only snapshot.
    if(!file||(name==='queue.sqlite-wal'&&file.size===0n))return [];
    return [`${name}:${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}`];
  }).join('|');
}

function installWatcher(state:string,staging:string,directory:string,retired:string,movedAside:string[]) {
  const retries=3;
  for(let attempt=0;;attempt++) {
    try {renameSync(staging,directory);return;}
    catch(error) {
      if(attempt===retries)throw error;
      const occupant=lstatSync(directory,{bigint:true,throwIfNoEntry:false});
      if(!occupant)throw error;
      const refusal=checkHookSecurity(state);
      const current=lstatSync(directory,{bigint:true,throwIfNoEntry:false});
      if(!current||current.dev!==occupant.dev||current.ino!==occupant.ino)continue;
      if(!refusal)throw error;

      // Move the path itself under the protected retirement directory, without opening its queue.
      const aside=join(retired,'occupant-'+(attempt+1));
      try {renameSync(directory,aside);}
      catch(move) {
        if((move as NodeJS.ErrnoException).code==='ENOENT')continue;
        throw move;
      }
      movedAside.push(aside);
    }
  }
}

type CopyQueue=(source:string,target:string)=>{removed:string[];skipped:number};

function replaceInheritedWatcher(state:string,directory:string,copyQueue:CopyQueue) {
  const original=lstatSync(directory,{bigint:true});
  const version=queueVersion(directory);
  if(runWindowsAcl(state,'prepare')!=='inherited')return {};
  moveLegacyReleaseBackups(state);
  const assertOriginal=(path:string)=>{
    const item=lstatSync(path,{bigint:true,throwIfNoEntry:false});
    if(!item?.isDirectory()||item.dev!==original.dev||item.ino!==original.ino)
      throw Error(`The watcher directory '${directory}' changed during conversion.`);
  };
  const queueChanged=()=>Error(`The watcher queue at '${directory}' changed during conversion. Retry the registration.`);
  const id=randomUUID(),stagingName='watcher-new-'+id,retiredName='watcher-old-'+id;
  const staging=join(state,stagingName),retired=join(state,retiredName);
  const previous=join(retired,'watcher'),files=join(retired,'files');
  const moved:string[]=[],movedAside:string[]=[];
  const asideNotice=()=>movedAside.map(path=>` A conflicting watcher path was moved to '${path}'.`).join('');
  let displaced=false,retiredCreated=false,filesCreated=false,switching=false,installed=false,keepStaging=false;
  runWindowsAcl(state,'create',stagingName);
  try {
    runWindowsAcl(state,'create',retiredName);
    retiredCreated=true;
    assertOriginal(directory);
    if(queueVersion(directory)!==version)throw queueChanged();
    const report=copyQueue(join(directory,'queue.sqlite'),join(staging,'queue.sqlite'));
    assertOriginal(directory);
    try {renameSync(directory,previous);}
    catch(error) {
      if(!['EPERM','EBUSY'].includes((error as NodeJS.ErrnoException).code??''))throw error;
      // NTFS can rename files opened with delete sharing, but those handles still block a parent rename.
      assertOriginal(directory);
      mkdirSync(files);
      filesCreated=true;
      for(const name of readdirSync(directory)) {
        renameSync(join(directory,name),join(files,name));
        moved.push(name);
      }
      renameSync(directory,previous);
    }
    displaced=true;
    assertOriginal(previous);
    if(queueVersion(filesCreated?files:previous)!==version||(filesCreated&&queueVersion(previous)))throw queueChanged();
    switching=true;
    installWatcher(state,staging,directory,retired,movedAside);
    installed=true;
    return {...report,retired,movedAside};
  } catch(error) {
    let oldPath=displaced?previous:directory;
    if(retiredCreated) {
      try {
        if(displaced) {
          if(lstatSync(directory,{throwIfNoEntry:false}))throw Error(`The watcher path '${directory}' is occupied.`);
          renameSync(previous,directory);
          oldPath=directory;
        }
        if(filesCreated) {
          assertOriginal(directory);
          for(const name of moved) {
            const target=join(directory,name);
            if(lstatSync(target,{throwIfNoEntry:false}))throw Error(`'${target}' was recreated during conversion.`);
            renameSync(join(files,name),target);
          }
          rmdirSync(files);
        }
        if(!movedAside.length)rmdirSync(retired);
      } catch(restore) {
        if(switching) {
          keepStaging=true;
          const extra=filesCreated?` Check '${files}' for old files still awaiting restoration.`:'';
          throw Error(`Watcher hooks are disabled. The new protected queue is at '${join(staging,'queue.sqlite')}'. The old watcher folder is at '${oldPath}'.${extra}${asideNotice()} ${(restore as Error).message}`,{cause:error});
        }
        throw Error(`Could not restore the watcher directory '${directory}'. Check the retired directory '${retired}'. ${(restore as Error).message}`,{cause:error});
      }
    }
    if(switching)
      throw Error(`Could not install the new protected watcher queue. The old watcher folder was restored to '${directory}'.${asideNotice()}`,{cause:error});
    if((error as NodeJS.ErrnoException).code==='EBUSY')
      throw Error(`Could not replace the watcher directory '${directory}'. Close processes using the old queue and retry.`,{cause:error});
    throw error;
  } finally {
    if(!installed&&!keepStaging)try {removeStagingQueue(staging);}catch {/* Preserve staging if Windows still has it open. */}
  }
}

/** Check the canonical path before opening the queue, with consent for a legacy directory. */
export async function prepareHookRegistration(state:string,approve:(notice:string)=>Promise<boolean>,
  copyQueue:CopyQueue):Promise<{state:string;removed?:string[];skipped?:number;retired?:string;movedAside?:string[]}> {
  if(process.platform!=='win32')return {state};
  const path=statePath(state);
  if(runWindowsAcl(path,'prepare')==='inherited') {
    const directory=join(path,'watcher');
    const notice=`Crucible will replace '${directory}' and its queue with a new directory with inheritance disabled and Full Control for the current Windows user, SYSTEM, and Administrators. Crucible will remove all command and webhook registrations and report their names for you to register again. It will keep wait registrations, unread events, and acknowledgements.`;
    if(!await approve(notice))throw Error(`The watcher directory '${directory}' needs your consent. Confirm interactively or pass --yes to change its permissions.`);
    return {state:path,...replaceInheritedWatcher(path,directory,copyQueue)};
  }
  return {state:path};
}

function privateUnix(state:string) {
  const directory=join(state,'watcher'),db=join(directory,'queue.sqlite');
  const unsafe=(path:string,isDirectory:boolean,optional=false)=>{
    const stat=lstatSync(path,{throwIfNoEntry:false});
    const failure=(reason:string)=>`Watcher hooks are disabled at '${path}'. ${reason}`;
    if(!stat)return optional?undefined:failure('The path is missing.');
    if(isDirectory?!stat.isDirectory():!stat.isFile())return failure('The path has the wrong file type.');
    if(stat.uid!==process.getuid?.())return failure(`The owner is UID ${stat.uid}.`);
    if(stat.mode&0o022)return failure('Group or other accounts have write access.');
  };
  return unsafe(state,true)??unsafe(directory,true)??unsafe(db,false)??
    ['-wal','-shm','-journal'].map(suffix=>unsafe(db+suffix,false,true)).find(Boolean);
}

export function checkHookSecurity(state:string):string|undefined {
  try {
    if(process.platform!=='win32')return privateUnix(state);
    runWindowsAcl(state,'register');
  } catch(error) {return (error as Error).message;}
}

export async function inspectHookSecurity(state:string):Promise<string|undefined> {
  if(process.platform!=='win32')return checkHookSecurity(state);
  return new Promise(resolve=>execFile(powershell,argumentsForCheck,options(state,'check'),
    (error,stdout,stderr)=>resolve(error?windowsError(join(state,'watcher'),'check',error,stdout,stderr):undefined)));
}
