import {execFile,execFileSync} from 'node:child_process';
import {lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';

export const hookSecurityWarning='Watcher hooks are disabled. The state directory and queue require owner-only write access and ownership.';

const script=`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$state = $env:CRUCIBLE_WATCH_ACL_STATE
$dir = Join-Path $state 'watcher'
$db = Join-Path $dir 'queue.sqlite'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$trustedInstaller = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
$privileged = @($sid, 'S-1-5-18', 'S-1-5-32-544', $trustedInstaller)
$inheritance = [int][Security.AccessControl.AceFlags]'Inherited, InheritOnly'
# Specific write, append, metadata, delete, WRITE_DAC and WRITE_OWNER rights, plus GENERIC_ALL and GENERIC_WRITE.
$writeMask = 0x500D0156
# DELETE_CHILD, WRITE_DAC, WRITE_OWNER and GENERIC_ALL can give an ancestor control of a child path.
$replaceMask = 0x100C0040
function Test-Private($path, $directory, $optional, $userOwner) {
  try { $item = Get-Item -LiteralPath $path -Force }
  catch [System.Management.Automation.ItemNotFoundException] { if ($optional) { return }; throw }
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -ne $directory) { exit 1 }
  $acl = Get-Acl -LiteralPath $path
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($raw.Owner.Value -ne $sid -and ($userOwner -or $privileged -notcontains $raw.Owner.Value)) { exit 1 }
  if ($null -eq $raw.DiscretionaryAcl) { exit 1 }
  foreach ($ace in $raw.DiscretionaryAcl) {
    # Inheritance templates grant no access to this object. Descendants are checked separately.
    if ([int]$ace.AceFlags -band [int][Security.AccessControl.AceFlags]::InheritOnly) { continue }
    if ($ace -isnot [Security.AccessControl.QualifiedAce]) { exit 1 }
    $principal = $ace.SecurityIdentifier.Value
    if ($ace.AceQualifier -eq 'AccessAllowed' -and $privileged -notcontains $principal -and
        -not ($principal -eq 'S-1-3-0' -and ([int]$ace.AceFlags -band $inheritance)) -and ($ace.AccessMask -band $writeMask)) { exit 1 }
  }
}
Test-Private $state $true $false $true
Test-Private $dir $true $false $false
Test-Private $db $false $false $true
foreach ($suffix in @('-wal','-shm','-journal')) { Test-Private ($db + $suffix) $false $true $false }
# A parent can otherwise delete or replace its child regardless of the child's ACL.
$child = Get-Item -LiteralPath $state -Force
while ($null -ne $child.Parent) {
  $parent = $child.Parent
  if ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
  $acl = Get-Acl -LiteralPath $parent.FullName
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
  if ($privileged -notcontains $raw.Owner.Value -or $null -eq $raw.DiscretionaryAcl) { exit 1 }
  foreach ($ace in $raw.DiscretionaryAcl) {
    if ($ace -isnot [Security.AccessControl.QualifiedAce]) { exit 1 }
    if ($ace.AceQualifier -eq 'AccessAllowed' -and $privileged -notcontains $ace.SecurityIdentifier.Value -and
        -not ($ace.SecurityIdentifier.Value -eq 'S-1-3-0' -and ([int]$ace.AceFlags -band $inheritance)) -and
        -not ([int]$ace.AceFlags -band [int][Security.AccessControl.AceFlags]::InheritOnly) -and ($ace.AccessMask -band $replaceMask)) { exit 1 }
  }
  $child = $parent
}
`;
const argumentsForCheck=['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')];
const powershell=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const options=(state:string)=>({env:windowsPowerShellEnvironment({...process.env,CRUCIBLE_WATCH_ACL_STATE:realpathSync.native(state)}),
  windowsHide:true,timeout:5000});

function privateUnix(state:string) {
  const directory=join(state,'watcher'),db=join(directory,'queue.sqlite');
  const safe=(path:string,isDirectory:boolean,optional=false)=>{
    const stat=lstatSync(path,{throwIfNoEntry:false});
    return stat ? (isDirectory?stat.isDirectory():stat.isFile())&&stat.uid===process.getuid?.()&&(stat.mode&0o022)===0 : optional;
  };
  return safe(state,true)&&safe(directory,true)&&safe(db,false)&&['-wal','-shm','-journal'].every(suffix=>safe(db+suffix,false,true));
}

export function checkHookSecurity(state:string):boolean {
  try {
    if(process.platform!=='win32')return privateUnix(state);
    execFileSync(powershell,argumentsForCheck,{...options(state),stdio:'ignore'});
    return true;
  } catch {return false;}
}

export async function inspectHookSecurity(state:string):Promise<boolean> {
  if(process.platform!=='win32')return checkHookSecurity(state);
  let settings:ReturnType<typeof options>;
  try {settings=options(state);}catch {return false;}
  return new Promise(resolve=>execFile(powershell,argumentsForCheck,settings,error=>resolve(!error)));
}
