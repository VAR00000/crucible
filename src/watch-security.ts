import {execFile,execFileSync,type ExecException} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,readdirSync,realpathSync,renameSync,rmdirSync,unlinkSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {moveLegacyReleaseBackups} from './release.ts';
import {replaceMask,windowsAdministrators,windowsCreatorOwner,WindowsJobBuildError,windowsPathAccess,windowsSystem,windowsTrustedInstaller,withWindowsJobExecutable,writeMask} from './windows-job.ts';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';

export {windowsPathAccess};
export const hookSecurityWarning='Watcher hooks are disabled. Check ownership and access on the watcher queue and its parent directories.';
export const watchCommandEntry=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'./watch-command.ts':'./watch-command.js',import.meta.url));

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

type ReadOperation=Extract<Operation,'open'|'inspect'|'check'|'register'>;
type WindowsWatchPath={Path:string;Owner:string|null;Attributes:number;ReparseTag:number;Links:number;Protected:boolean;
  Aces:{Type:number;Flags:number;Qualifier:number;Mask:number;Sid:string}[]|null};
type WindowsWatchAccess={User:string;Watcher:WindowsWatchPath|null;
  Ancestors:(WindowsWatchPath|null)[];Files:(WindowsWatchPath|null)[]};
const uint32=(value:unknown)=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=0xffffffff;
const sid=(value:unknown)=>typeof value==='string'&&/^S-\d+(?:-\d+)+$/.test(value);
const refusal=(path:string,reason:string)=>`Watcher hooks are disabled at '${path}'. ${reason}`;

function readWindowsAccess(state:string,output:string):WindowsWatchAccess {
  const reject=(path:string,reason:string):never=>{throw Error(refusal(path,reason));};
  let report:WindowsWatchAccess;
  try {report=JSON.parse(output);}
  catch {return reject(state,'The native ACL report contains invalid JSON.');}
  if(!report||!sid(report.User))reject(state,'The native ACL report has a missing or invalid User.');
  if(!Array.isArray(report.Ancestors)||!Array.isArray(report.Files))reject(state,'The native ACL report has missing or invalid Ancestors or Files.');
  for(const entry of [report.Watcher,...report.Ancestors,...report.Files]) {
    if(entry===null)continue;
    if(typeof entry?.Path!=='string'||!entry.Path)reject(state,'The native ACL report has a missing or invalid Path.');
    const path=entry.Path;
    if(entry.Owner!==null&&!sid(entry.Owner))reject(path,'The native ACL report has a missing or invalid Owner.');
    for(const field of ['Attributes','ReparseTag','Links'] as const)
      if(!uint32(entry[field]))reject(path,`The native ACL report has a missing or invalid ${field}.`);
    if(typeof entry.Protected!=='boolean')reject(path,'The native ACL report has a missing or invalid Protected flag.');
    if(entry.Aces===null)continue;
    if(!Array.isArray(entry.Aces))reject(path,'The native ACL report has missing or invalid Aces.');
    for(const ace of entry.Aces) {
      if(!uint32(ace?.Type))reject(path,'The native ACL report has a missing or invalid ACE Type.');
      if(ace.Type!==0&&ace.Type!==1)reject(path,`The ACL contains an unsupported ACE type ${ace.Type}.`);
      if(!uint32(ace.Flags)||ace.Flags>0x1f)reject(path,'The native ACL report has a missing or unsupported ACE Flags value.');
      if(ace.Qualifier!==ace.Type)reject(path,'The native ACL report has a missing or invalid ACE Qualifier.');
      if(!Number.isInteger(ace.Mask)||(ace.Mask|0)!==ace.Mask)reject(path,'The native ACL report has a missing or invalid ACE Mask.');
      if(!sid(ace.Sid))reject(path,'The native ACL report has a missing or invalid ACE Sid.');
    }
  }
  return report;
}

// PowerShell remains the reference for permission rules and supplies refusals and ACL changes.
function verifiedWindowsAccess(state:string,output:string,operation:ReadOperation):boolean|'create' {
  const {User,Watcher,Ancestors,Files}=readWindowsAccess(state,output);
  const trusted=new Set([User,windowsSystem,windowsAdministrators,windowsTrustedInstaller]);
  const pathIsSafe=(path:WindowsWatchPath|null,directory:boolean,ancestor=false):path is WindowsWatchPath=>{
    const directoryAttribute=0x10,reparsePoint=0x400,nameSurrogate=0x20000000;
    if(!path?.Owner||!trusted.has(path.Owner)||Boolean(path.Attributes&directoryAttribute)!==directory)return false;
    return !(path.Attributes&reparsePoint)||ancestor&&path.ReparseTag!==0&&!(path.ReparseTag&nameSurrogate);
  };
  const aclIsSafe=(path:WindowsWatchPath,mask:number,childTemplates=false)=>path.Aces?.every(ace=>{
    const inheritOnly=0x08,inherited=0x10,accessAllowed=0;
    if(!childTemplates&&(ace.Flags&inheritOnly))return true;
    if(ace.Qualifier!==accessAllowed||!(ace.Mask&mask))return true;
    return trusted.has(ace.Sid)||ace.Sid===windowsCreatorOwner&&!!(ace.Flags&(inherited|inheritOnly));
  });
  const directory=join(state,'watcher');
  if(Watcher&&Watcher.Path!==directory)return false;
  if(operation==='open'||operation==='inspect'){
    if(Watcher===null)return Files.length===0?(operation==='inspect'?true:'create'):false;
    const suffixes=['','-wal','-shm','-journal'];
    return pathIsSafe(Watcher,true)&&Files.length===suffixes.length&&Files.every((file,index)=>file===null||
      file.Path===join(directory,'queue.sqlite'+suffixes[index])&&pathIsSafe(file,false)&&file.Links===1);
  }
  const parents:string[]=[];
  for(let path=state;;path=dirname(path)) {
    parents.push(path);
    if(dirname(path)===path)break;
  }
  return Ancestors.length===parents.length&&Ancestors.every((path,index)=>pathIsSafe(path,true,true)&&path.Path===parents[index]&&aclIsSafe(path,replaceMask))&&
    pathIsSafe(Watcher,true)&&(operation!=='register'||Watcher.Protected)&&!!aclIsSafe(Watcher,writeMask,true)&&
    Files.some(file=>file&&basename(file.Path).toLowerCase()==='queue.sqlite')&&
    Files.every(file=>file===null||dirname(file.Path)===directory&&pathIsSafe(file,false)&&aclIsSafe(file,writeMask));
}

const nativeAclOptions={encoding:'utf8' as const,windowsHide:true,timeout:15_000};
function nativeWatchArgs(state:string,operation:ReadOperation):string[]|undefined {
  if(!/^[a-z]:\\/i.test(state)||resolve(state)!==state)return;
  const full=operation==='check'||operation==='register';
  return ['watch-acl',state,full?'full':'queue'];
}

function verifyWindowsAccess(state:string,operation:Exclude<ReadOperation,'check'>) {
  let output:string|undefined;
  try {
    const args=nativeWatchArgs(state,operation);
    if(args)output=withWindowsJobExecutable(path=>execFileSync(path,args,{...nativeAclOptions,stdio:'pipe'}));
  } catch(error) {
    if(error instanceof WindowsJobBuildError)throw error;
    // Use the PowerShell check if native metadata is unavailable.
  }
  const verified=output===undefined?undefined:verifiedWindowsAccess(state,output,operation);
  if(verified===true)return;
  runWindowsAcl(state,operation);
  if(verified===false)throw Error(refusal(state,'The native ACL check could not verify the watcher path.'));
}

function statePath(state:string) {
  mkdirSync(state,{recursive:true,mode:0o700});
  return process.platform==='win32'?realpathSync.native(state):resolve(state);
}

export function createWatchDirectory(state:string) {
  const path=statePath(state);
  if(process.platform!=='win32')mkdirSync(join(path,'watcher'),{recursive:true,mode:0o700});
  else verifyWindowsAccess(path,'open');
  return path;
}

export function checkWatchQueueLocation(state:string) {
  if(process.platform!=='win32')return state;
  const path=realpathSync.native(state);
  verifyWindowsAccess(path,'inspect');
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
    verifyWindowsAccess(state,'register');
  } catch(error) {return (error as Error).message;}
}

export async function inspectHookSecurity(state:string):Promise<string|undefined> {
  if(process.platform!=='win32')return checkHookSecurity(state);
  let output:string|undefined;
  try {
    const args=nativeWatchArgs(state,'check');
    if(args)output=await withWindowsJobExecutable(path=>new Promise<string|undefined>(resolve=>execFile(path,args,nativeAclOptions,
      (error,stdout)=>resolve(error?undefined:stdout))));
  } catch(error) {
    if(error instanceof WindowsJobBuildError)return error.message;
    // Use the PowerShell check if native metadata is unavailable.
  }
  let verified:boolean|'create'|undefined;
  try {if(output!==undefined)verified=verifiedWindowsAccess(state,output,'check');}
  catch(error) {return (error as Error).message;}
  if(verified===true)return;
  return new Promise(resolve=>execFile(powershell,argumentsForCheck,options(state,'check'),
    (error,stdout,stderr)=>resolve(error?windowsError(join(state,'watcher'),'check',error,stdout,stderr):
      verified===false?refusal(state,'The native ACL check could not verify the watcher path.'):undefined)));
}
