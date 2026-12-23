import {execFile,execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {closeSync,existsSync,fstatSync,lstatSync,openSync,readFileSync,unlinkSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {linuxProcessIdentity} from './linux-process-identity.ts';
import {inspectJob,jobMembership,linuxJobExecutable} from './linux-job.ts';

export const windowsSystem='S-1-5-18',windowsAdministrators='S-1-5-32-544',windowsCreatorOwner='S-1-3-0';
export const windowsTrustedInstaller='S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464';
export const writeMask=0x500D0156,replaceMask=0x100C0040;

export const windowsPathAccess=String.raw`
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
$administrators = '${windowsAdministrators}'
$private = @($sid, '${windowsSystem}', $administrators)
$privileged = $private + '${windowsTrustedInstaller}'
$inherited = [int][Security.AccessControl.AceFlags]::Inherited
$inheritOnly = [int][Security.AccessControl.AceFlags]::InheritOnly
# Write data/append/EA/attributes, DELETE, DELETE_CHILD, WRITE_DAC, WRITE_OWNER, GENERIC_ALL and GENERIC_WRITE.
$writeMask = 0x${writeMask.toString(16)}
# DELETE_CHILD, WRITE_DAC, WRITE_OWNER and GENERIC_ALL allow control over the child or its parent's ACL.
$replaceMask = 0x${replaceMask.toString(16)}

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
    if ($path -match '[. ](?:[\\/]|$)') { throw 'Windows PowerShell cannot verify this exact path because a name ends in a dot or space.' }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      if (!$AllowPlaceholders) { throw 'The path is a reparse point.' }
      # IsReparseTagNameSurrogate is set on points that redirect the path.
      if ((Get-ReparseTag $path) -band 0x20000000) { throw 'The path is a path-redirecting reparse point.' }
    }
    if ($item.PSIsContainer -ne $directory) { throw 'The path has the wrong file type.' }
    if ($rejectHardLinks -and $item.LinkType -eq 'HardLink') { throw 'The file has multiple hard links.' }
    $acl = Get-Acl -LiteralPath $path
    $raw = [Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(), 0)
    foreach ($ace in $raw.DiscretionaryAcl) {
      $type = [int]$ace.AceType
      if ($ace -isnot [Security.AccessControl.QualifiedAce] -or $type -notin @(0,1)) { throw "The ACL contains an unsupported ACE type $type." }
      if ([int]$ace.AceFlags -band (-bnot 0x1f)) { throw "The ACL contains unsupported ACE flags $($ace.AceFlags)." }
      if ([int]$ace.AceQualifier -ne $type -or $null -eq $ace.SecurityIdentifier) { throw 'The ACL contains an invalid ACE qualifier or SID.' }
    }
    return $raw
  } catch [System.Management.Automation.ItemNotFoundException] { if ($optional) { return }; throw }
}

function Test-ElevatedAdministrator {
  $principal = [Security.Principal.WindowsPrincipal]::new($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-Owner($raw, [switch]$OwnerOnly) {
  if ($null -eq $raw.Owner) { throw 'The path has no owner.' }
  $owner = $raw.Owner.Value
  if ($privileged -notcontains $owner) {
    $requirement = if ($OwnerOnly) { ' The path must be owned by the current account.' } else { '' }
    throw "The owner is $(Describe-Principal $raw.Owner), which is outside the trusted accounts.$requirement"
  }
  # Windows can assign Administrators as the default owner for an elevated caller.
  if ($OwnerOnly -and $owner -ne $sid -and ($owner -ne $administrators -or !(Test-ElevatedAdministrator))) {
    throw "The path must be owned by the current account. The owner is $(Describe-Principal $raw.Owner)."
  }
}

function Assert-Acl($raw, $mask, [switch]$ReplacingInheritance, [switch]$ChildTemplates, [switch]$OwnerOnly) {
  Assert-Owner $raw -OwnerOnly:$OwnerOnly
  if ($null -eq $raw.DiscretionaryAcl) { throw 'The path has no discretionary ACL.' }
  foreach ($ace in $raw.DiscretionaryAcl) {
    $flags = [int]$ace.AceFlags
    if (!$ChildTemplates -and ($flags -band $inheritOnly)) { continue }
    if ($ReplacingInheritance -and ($flags -band $inherited)) { continue }
    if ($ace.AceQualifier -ne 'AccessAllowed' -or ($ace.AccessMask -band $mask) -eq 0) { continue }
    $principal = $ace.SecurityIdentifier
    if ($OwnerOnly) {
      if ($principal.Value -ne $sid) { throw "A grant to $(Describe-Principal $principal) allows access outside the current account." }
      continue
    }
    if ($privileged -contains $principal.Value) { continue }
    if ($principal.Value -eq '${windowsCreatorOwner}' -and ($flags -band ($inherited -bor $inheritOnly))) { continue }
    $access = if ($mask -eq $replaceMask) { 'replacement access through control over a child path or the directory permissions' } else { 'write access' }
    throw ("A grant to {0} allows {1} (access mask 0x{2:X8})." -f (Describe-Principal $principal), $access, $ace.AccessMask)
  }
}

function New-ProtectedDirectoryAcl([switch]$OwnerOnly) {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner($identity.User)
  $principals = if ($OwnerOnly) { $sid } else { $private }
  foreach ($value in $principals) {
    $account = [Security.Principal.SecurityIdentifier]::new($value)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($account, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
  }
  return $acl
}
`;

const installationRoot=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../../':'../../../',import.meta.url));

export class WindowsJobBuildError extends Error {}

function verifiedWindowsJob(root:string) {
  const dist=join(root,'dist'),directory=join(dist,'src');
  const target=join(directory,'windows-job.exe'),hashFile=target+'.sha256';
  let image:number|undefined;
  try {
    for(const path of [dist,directory]) {
      if(!lstatSync(path).isDirectory())throw Error(`Expected '${path}' to be a plain directory.`);
    }
    for(const path of [target,hashFile]) {
      const stat=lstatSync(path);
      if(!stat.isFile()||stat.nlink!==1)throw Error(`Expected '${path}' to be a regular file with one link.`);
    }
    const expected=readFileSync(hashFile,'utf8').trim();
    image=openSync(target,'r');
    const pinned=fstatSync(image,{bigint:true});
    const actual=createHash('sha256').update(readFileSync(image)).digest('hex');
    if(actual!==expected)throw Error(`The SHA-256 of '${target}' does not match '${hashFile}'.`);
    const current=lstatSync(target,{bigint:true});
    if(current.dev!==pinned.dev||current.ino!==pinned.ino||current.ctimeNs!==pinned.ctimeNs||current.nlink!==1n)
      throw Error(`The Windows job helper '${target}' changed during verification.`);
    return {target,image};
  } catch(error) {
    if(image!==undefined)closeSync(image);
    const failure=error as NodeJS.ErrnoException;
    const detail=failure.code==='ENOENT'?`The Windows job helper build file '${failure.path??target}' is missing.`:failure.message;
    throw new WindowsJobBuildError(`${detail} Run npm run build in '${root}'.`,{cause:error});
  }
}

/** Hold the verified image open through process creation. */
export function withWindowsJobExecutable<T>(launch:(path:string)=>T):T {
  if(process.platform==='linux')return launch(linuxJobExecutable());
  const {target,image}=verifiedWindowsJob(installationRoot);
  try {return launch(target);}
  finally {closeSync(image);}
}

/** Verify the build without executing it. */
export function windowsJobExecutable(root=installationRoot):string {
  if(process.platform==='linux')return linuxJobExecutable();
  const {target,image}=verifiedWindowsJob(root);
  closeSync(image);
  return target;
}

export function checkWindowsJobHelper():string {
  return withWindowsJobExecutable(path=>{
    const identity=execFileSync(path,['live-identity',String(process.pid)],
      {encoding:'utf8',stdio:'pipe',windowsHide:true,timeout:5000}).trim();
    if(!/^\d+$/.test(identity))throw Error('The Windows helper could not verify the current process identity.');
    return path;
  });
}

/** Keep the exact process handle alive until Windows has reported its exit. */
export async function observeWorkerExit(pid:number,identity:string,receipt:string):Promise<void> {
  const child=withWindowsJobExecutable(path=>spawn(path,['observe-worker-exit',String(pid),identity,receipt],
    {detached:true,windowsHide:true,stdio:['ignore','pipe','ignore']}));
  try {
    await new Promise<void>((ready,fail)=>{
      const timer=setTimeout(()=>{child.kill();fail(Error('Worker exit observer did not become ready'));},5_000);
      const finish=(error?:Error)=>{clearTimeout(timer);if(error)fail(error);else ready();};
      child.once('error',finish);
      child.stdout.once('end',()=>finish(Error('Worker exit observer closed before it was ready')));
      child.stdout.once('data',()=>finish());
    });
  } finally {
    child.stdout.destroy();
    child.unref();
  }
}

const jobName=(id:string)=>{
  if(!/^[a-zA-Z0-9-]+$/.test(id))throw new Error('Invalid invocation job identity');
  return `Local\\herdr-factory-${id}`;
};
function invoke(args:string[],{timeout=15000,remainingMs,env}:
  {timeout?:number;remainingMs?:()=>number;env?:NodeJS.ProcessEnv}={}):string{
  return withWindowsJobExecutable(path=>execFileSync(path,args,{windowsHide:true,encoding:'utf8',timeout:remainingMs?.()??timeout,env})).trim();
}

async function invokeAsync(args:string[],timeout=15000):Promise<string>{
  const {stdout}=await withWindowsJobExecutable(path=>promisify(execFile)(path,args,{windowsHide:true,encoding:'utf8',timeout}));
  return stdout.trim();
}

/** The lock owner handles deletion synchronously before it can observe pipe EOF. */
export async function withWindowsCleanupGuard<T>(args:string[],action:(remove:(command:string[])=>Promise<number>)=>Promise<T>):Promise<T|'busy'>{
 const helper=withWindowsJobExecutable(path=>spawn(path,args,{windowsHide:true}));
 const closed=once(helper,'close');
 // Observe launch errors immediately even while waiting for the acknowledgement pipe.
 void closed.catch(()=>{});
 const lines=createInterface({input:helper.stdout})[Symbol.asyncIterator]();
 let detail='';
 helper.stderr.setEncoding('utf8').on('data',chunk=>{detail=(detail+chunk).slice(-2048);});
 helper.stdin.on('error',()=>{});
 const timer=setTimeout(()=>helper.kill(),15_000);
 try{
  const {value}=await lines.next();
  clearTimeout(timer);
  if(value==='busy')return 'busy';
  if(value!=='ready'){
   await closed;
   throw Error(detail.trim()||'Windows cleanup guard is unavailable');
  }
  return await action(async command=>{
   helper.stdin.write(command.map(field=>Buffer.from(field).toString('base64')).join(' ')+'\n');
   const {value}=await lines.next();
   if(value?.startsWith('ok '))return removedBytes(value.slice(3));
   if(value?.startsWith('error '))throw Error(Buffer.from(value.slice(6),'base64').toString('utf8'));
   throw Error(detail.trim()||'Windows cleanup helper ended without a removal receipt');
  });
 }finally{
  clearTimeout(timer);
  helper.stdin.end();
  await closed;
 }
}

function removedBytes(result:string):number{
 const count=Number(result.trim());
 if(!/^\d+$/.test(result.trim())||!Number.isSafeInteger(count))throw Error('Invalid Windows directory removal receipt');
 return count;
}
export async function removeWindowsDirectory(args:string[]):Promise<number>{
 return removedBytes(await windowsCleanupCommand(args));
}
export function removeWindowsDirectorySync(args:string[]):number{
 return removedBytes(invoke(args));
}
export async function windowsCleanupCommand(args:string[]):Promise<string>{
 const {stdout}=await withWindowsJobExecutable(path=>promisify(execFile)(path,args,{windowsHide:true}));
 return stdout;
}

let cachedJobScope: string | undefined;
export function readWorkerJobScope(): string | undefined {
  if (process.platform !== 'win32' && process.platform !== 'linux') return;
  if (cachedJobScope) return cachedJobScope;
  try {
    const scope = invoke(['scope'], {timeout: 2_000});
    if (/^[a-f0-9]{64}$/.test(scope)) cachedJobScope = scope;
    return cachedJobScope;
  } catch { return; }
}
export function attachWorkerJob(id:string,pid:number,identity:string):void{
  if(!Number.isSafeInteger(pid)||pid<=0||!/^\d+$/.test(identity))throw new Error('Invalid worker process identity');
  invoke(['attach',String(pid),identity,jobName(id)]);
}

/**
 * Concurrent long verification commands on the local host: one per eight
 * logical processors, at most 16, unless HERDR_FACTORY_VERIFICATION_SLOTS sets 1-16.
 */
export function longVerificationSlots(env:NodeJS.ProcessEnv=process.env,processors=availableParallelism()):number{
  const configured=env.HERDR_FACTORY_VERIFICATION_SLOTS;
  if(configured===undefined)return Math.min(16,Math.max(1,Math.floor(processors/8)));
  if(!/^(?:[1-9]|1[0-6])$/.test(configured))throw Error('HERDR_FACTORY_VERIFICATION_SLOTS must be an integer from 1 to 16');
  return Number(configured);
}

/**
 * Waits until this process is the only holder of an exclusive project check, held until this exact process exits and
 * its contained job `job` is empty. `budgetMs` (0 for none) bounds the wait, so a stuck holder cannot outlast a check deadline.
 */
export async function acquireExclusiveCheck(key: string, job: string, budgetMs = 0): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid exclusive check key');
  if (!/^[a-zA-Z0-9-]+$/.test(job)) throw Error('Invalid exclusive check job');
  const identity = readProcessIdentity(process.pid);
  if (!identity) throw Error('Exclusive check owner process identity is unavailable');
  const helper = withWindowsJobExecutable(path=>spawn(path, ['exclusive-check', String(process.pid), identity, key, job],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
  await new Promise<void>((resolve, reject) => {
    let output = '', errors = '';
    const expiry = budgetMs > 0 ? setTimeout(() => {
      helper.kill();
      reject(Error(`Exclusive check was not admitted within its check budget (${budgetMs} ms); another run of it still holds the lock`));
    }, budgetMs) : undefined;
    helper.once('exit', () => clearTimeout(expiry));
    helper.stderr.setEncoding('utf8').on('data', data => { errors = (errors + data).slice(-2048); });
    helper.stdout.setEncoding('utf8').on('data', data => {
      output += data;
      if (!output.includes('\n')) return;
      clearTimeout(expiry);
      if (output.trim() !== 'acquired') { reject(Error('Invalid exclusive check acknowledgement')); return; }
      helper.stdout.destroy();
      helper.stderr.destroy();
      helper.unref();
      resolve();
    });
    helper.once('error', reject);
    helper.once('close', code => reject(Error(`Exclusive check unavailable (exit ${code})${errors.trim() ? ': ' + errors.trim() : ''}`)));
  });
}

/** The native waiter holds a machine slot until this exact process exits. */
export async function acquireVerificationSlot(owner?: string, verificationClass?: 'short'): Promise<'acquired' | 'inherited'> {
  const identity = readProcessIdentity(process.pid);
  if (!identity) throw Error('Verification owner process identity is unavailable');
  const helper = withWindowsJobExecutable(path=>spawn(path,
    [verificationClass === 'short' ? 'verification-slot-short' : 'verification-slot',
      String(process.pid), identity, ...(owner?.split('|') ?? [])],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HERDR_FACTORY_VERIFICATION_SLOTS: String(longVerificationSlots()) } }));
  return new Promise((resolve, reject) => {
    let output = '', errors = '';
    helper.stderr.setEncoding('utf8').on('data', data => { errors = (errors + data).slice(-2048); });
    helper.stdout.setEncoding('utf8').on('data', data => {
      output += data;
      if (!output.includes('\n')) return;
      const mode = output.trim();
      if (mode !== 'acquired' && mode !== 'inherited') {
        reject(Error('Invalid verification slot acknowledgement'));
        return;
      }
      helper.stdout.destroy();
      helper.stderr.destroy();
      helper.unref();
      resolve(mode);
    });
    helper.once('error', reject);
    helper.once('close', code => reject(Error(`Verification slot unavailable (exit ${code})${errors.trim() ? ': ' + errors.trim() : ''}`)));
  });
}
/** Create the product process suspended, establish its kill-on-close Job Object, then resume it. */
export function launchContainedProcess(id:string,executable:string,args:string[],cwd:string,logPath:string,receiptPath:string,
  env?:NodeJS.ProcessEnv):{pid:number;identity:string}{
  if(process.platform!=='win32'&&process.platform!=='linux')throw Error('Contained product launch requires native Windows or Linux');
  if(existsSync(receiptPath))throw Error('A prior contained product launch receipt needs reconciliation before relaunch');
  try{
    const output=invoke(['launch-contained',id,cwd,executable,logPath,receiptPath,'--',...args],{env}),match=output.match(/^(\d+)\|(\d+)$/);
    if(!match)throw Error('Contained product launch returned invalid process identity');
    const receipt=JSON.parse(readFileSync(receiptPath,'utf8')) as {version:number;id:string;pid:number;identity:string;job:string};
    if(receipt.version!==1||receipt.id!==id||receipt.pid!==Number(match[1])||receipt.identity!==match[2]||receipt.job!==id)
      throw Error('Contained product launch receipt does not match its exact identity');
    return {pid:receipt.pid,identity:receipt.identity};
  }catch(error){
    if(existsSync(receiptPath)){
      const receipt=JSON.parse(readFileSync(receiptPath,'utf8')) as {version:number;id:string;pid:number;identity:string;job:string};
      if(receipt.version!==1||receipt.id!==id||receipt.job!==id||!Number.isSafeInteger(receipt.pid)||receipt.pid<=0||!/^\d+$/.test(receipt.identity))
        throw Error(`${String(error)}; contained launch receipt is untrusted and must be preserved (${receiptPath})`);
      const member=workerJobMembership(id,receipt.pid,receipt.identity);
      if(member==='owned')inspectWorkerJob(id,true);
      else if(member==='unowned')stopOwnedProcess(receipt.pid,receipt.identity);
      const deadline=Date.now()+5000;
      while(Date.now()<deadline&&(readProcessIdentity(receipt.pid)===receipt.identity||inspectWorkerJob(id)>0))
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
      if(readProcessIdentity(receipt.pid)===receipt.identity||inspectWorkerJob(id)>0)
        throw Error(`${String(error)}; contained launch shutdown is unconfirmed (${receipt.pid}, ${receipt.identity}, ${id}); preserve ${receiptPath}`);
      unlinkSync(receiptPath);
    }
    throw error;
  }
}
/** Optional check ownership crosses Core's service boundary as non-secret metadata. */
export async function watchCheckOwner(id:string,pid:number,identity:string,owner=process.env.HERDR_FACTORY_CHECK_OWNER):Promise<{owner:string;pid:number;identity:string}|undefined>{
  if(owner===undefined)return;
  const parts=owner.split('|');
  if(parts.length!==3||!/^[a-f\d-]{36}$/i.test(parts[0]!)||!/^\d+$/.test(parts[1]!)||!/^\d+$/.test(parts[2]!)
    ||!Number.isSafeInteger(Number(parts[1]))||Number(parts[1])<=0||!Number.isSafeInteger(pid)||pid<=0||!/^\d+$/.test(identity))
    throw Error('Invalid check owner binding');
  const child=withWindowsJobExecutable(path=>spawn(path,['watch-check',...parts,jobName(id),String(pid),identity],
    {windowsHide:true,stdio:['ignore','pipe','pipe']}));
  const helperIdentity=child.pid?readProcessIdentity(child.pid):undefined;
  await new Promise<void>((resolve,reject)=>{
    let ready=false,settled=false,output='',errors='';
    const release=()=>{clearTimeout(timer);child.stdout.destroy();child.stderr.destroy();child.unref();};
    const fail=(error:Error)=>{
      if(ready){if(readProcessIdentity(pid)===identity)inspectWorkerJob(id,true);return;}
      if(settled)return;settled=true;release();
      if(child.pid&&helperIdentity)stopOwnedProcess(child.pid,helperIdentity);
      reject(error);
    };
    const timer=setTimeout(()=>fail(Error('Check owner watcher readiness was not observed')),5000);
    child.once('error',fail);
    child.once('exit',()=>fail(Error('Check owner watcher exited: '+errors.trim())));
    child.stderr.on('data',(data:Buffer)=>{errors=(errors+data.toString('utf8')).slice(-2048);});
    child.stdout.on('data',(data:Buffer)=>{
      output+=data.toString('utf8');if(!output.includes('\n'))return;
      if(output.trim()!=='ready'||!child.pid||!helperIdentity){fail(Error('Invalid check owner watcher readiness'));return;}
      ready=true;settled=true;release();resolve();
    });
  });
  return {owner,pid:child.pid!,identity:helperIdentity!};
}
/**
 * How many live processes a job holds, or -1 without a job. The worker asks this and `workerJobMembership` more than once a second for every
 * agent, so on Linux it reads the registry itself: starting a program for each answer blocked the worker most of the time (#1096).
 */
export function inspectWorkerJob(id:string,terminate=false):number{
  if(process.platform==='linux'&&!terminate)return inspectJob(jobName(id),false);
  const result=invoke(['inspect',jobName(id),String(terminate)]);
  if(!/^-?\d+$/.test(result)||Number(result)<-1)throw new Error('Invalid worker job observation');
  return Number(result);
}

export function readVerificationSlotHolders(pid:number,identity:string,verificationClass?:'short',owner?:string):number[] {
  const ownerParts=owner?.split('|')??[];
  if(owner!==undefined&&(ownerParts.length!==3||!/^[a-f\d-]{36}$/i.test(ownerParts[0]!)||
    !/^[1-9]\d*$/.test(ownerParts[1]!)||!/^\d+$/.test(ownerParts[2]!)))throw Error('Invalid check owner binding');
  const result=invoke(['verification-slot-holders',String(pid),identity,String(verificationClass==='short'),...ownerParts],{
    timeout:2500,env:{...process.env,HERDR_FACTORY_VERIFICATION_SLOTS:String(longVerificationSlots())},
  });
  if(!result)return [];
  const rows=result.split(/\r?\n/);
  if(rows.some(row=>!/^[1-9]\d*$/.test(row)||!Number.isSafeInteger(Number(row))))throw Error('Invalid verification slot observation');
  return rows.map(Number);
}

export interface WorkerProcessIdentity {
  pid:number;
  identity:string;
}

export interface HarnessProcess extends WorkerProcessIdentity {
  name:string;
  session?:string;
  args?:string[];
}

/** Observes only service processes with this exact scratch directory and worker gate. */
export function readHarnessProcesses(temporary:string,gate:string,since:string):HarnessProcess[]{
  return JSON.parse(invoke(['test-services',temporary,gate,since]));
}

/** The recorded member anchors the observation to the exact named job. */
export function readWorkerJobProcesses(id:string,member:WorkerProcessIdentity):HarnessProcess[]{
  return JSON.parse(invoke(['test-job',id,String(member.pid),member.identity]));
}

/** Recheck the owner, identities and complete job roster before using the exact process handles. */
export function stopVerifiedTestJob(id:string,owner:WorkerProcessIdentity,member:WorkerProcessIdentity,members:WorkerProcessIdentity[]):void {
  const result=invoke(['stop-test-job',id,String(member.pid),member.identity,String(owner.pid),owner.identity,
    ...members.flatMap(process=>[String(process.pid),process.identity])]);
  if(result!=='ok')throw Error('Invalid verified test job shutdown receipt');
}

/** Reads exact process identity, liveness and Job Object membership under one process handle. */
export function workerJobMembership(id:string,pid:number,identity:string):'owned'|'exited'|'absent'|'foreign'|'unowned'{
 if(!Number.isSafeInteger(pid)||pid<=0||!/^[0-9]+$/.test(identity))throw new Error('Invalid worker job membership identity');
 if(process.platform==='linux')return jobMembership(pid,identity,jobName(id));
 const result=invoke(['member',id,String(pid),identity,jobName(id)]);
 if(result==='owned'||result==='exited'||result==='absent'||result==='foreign'||result==='unowned')return result;
 throw new Error('Invalid worker job membership observation');
}
export function readProcessIdentity(pid:number,remainingMs?:()=>number):string|undefined{
  if(!Number.isSafeInteger(pid)||pid<=0)throw new Error('Invalid process identity');
  if(process.platform==='linux')return linuxProcessIdentity(pid);
  const result=invoke(['identity',String(pid)],{remainingMs});
  if(result==='absent')return;
  if(!/^\d+$/.test(result))throw new Error('Could not establish process identity');
  return result;
}

export function readLiveProcessIdentity(pid:number):string|undefined {
  if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Invalid process identity');
  if(process.platform==='linux')return linuxProcessIdentity(pid);
  const result=invoke(['live-identity',String(pid)]);
  if(result==='absent')return;
  if(!/^\d+$/.test(result))throw Error('Could not establish live process identity');
  return result;
}

export function readLeaseCaller(pid?:number):WorkerProcessIdentity|undefined {
  if(pid!==undefined&&(!Number.isInteger(pid)||pid<=0||pid>0x7fffffff))return;
  const result=invoke(['lease-caller',String(process.pid),String(process.ppid),String(pid??0)],{timeout:5_000});
  if(result==='unrelated')return;
  const receipt=/^([1-9]\d*) ([1-9]\d*)$/.exec(result);
  if(!receipt)throw Error('Invalid machine lease owner receipt');
  return {pid:Number(receipt[1]),identity:receipt[2]!};
}

export function leaseAncestry(requester:WorkerProcessIdentity,owner:WorkerProcessIdentity):'inside'|'unrelated'|'unverified' {
  try{
    const result=invoke(['lease-ancestry',String(requester.pid),requester.identity,String(owner.pid),owner.identity],{timeout:5_000});
    if(result==='inside'||result==='unrelated')return result;
  }catch{/* An unavailable ancestry probe cannot establish that the requester is outside the lease. */}
  return 'unverified';
}

/**
 * Whether the process on the client end of a loopback connection (its port, and the listener's port) runs as this process's
 * user, from the kernel's TCP table. A peer whose token cannot be read is 'unknown'.
 */
export type TcpPeer={user:'same'|'other'|'denied'|'unknown';pid?:number};
export async function tcpPeerUser(peerPort:number,serverPort:number):Promise<TcpPeer>{
  if(!Number.isInteger(peerPort)||!Number.isInteger(serverPort)||peerPort<=0||serverPort<=0||peerPort>65535||serverPort>65535)return {user:'unknown'};
  const result=await invokeAsync(['tcp-peer-user',String(peerPort),String(serverPort)],5_000);
  const match=/^(same|other|denied) ([1-9]\d*)$/.exec(result);
  if(match)return {user:match[1] as 'same'|'other'|'denied',pid:Number(match[2])};
  if(result==='unknown')return {user:'unknown'};
  throw Error('Invalid TCP peer observation');
}

export function bindSuperagentWake(id:string,pid:number,identity:string){
  invoke(['bind-superagent-wake',id,String(pid),identity]);
}

export function inSuperagentWake(pid:number){
  if(process.platform!=='win32'&&process.platform!=='linux')return false;
  return wakeMembership(invoke(['in-superagent-wake',String(pid)]));
}
/** The same check without blocking the event loop, for a server's request path. */
export async function inSuperagentWakeAsync(pid:number){
  if(process.platform!=='win32'&&process.platform!=='linux')return false;
  return wakeMembership(await invokeAsync(['in-superagent-wake',String(pid)]));
}
function wakeMembership(result:string){
  if(result!=='yes'&&result!=='no'&&result!=='marked')throw Error('Could not establish superagent wake membership.');
  return result!=='no';
}

/**
 * Live chat CLI processes (Claude Code, Codex, Copilot CLI) above pid, nearest first. The walk follows live parents that
 * are older than their child, so a process detached from its parent has none.
 */
export function chatCliAncestors(pid:number):{pid:number;identity:string}[]{
  if(process.platform!=='win32'&&process.platform!=='linux')return [];
  return parseAncestors(invoke(['chat-cli-ancestors',String(pid)]));
}
/** The same walk without blocking the event loop, for a server's request path. */
export async function chatCliAncestorsAsync(pid:number):Promise<{pid:number;identity:string}[]>{
  if(process.platform!=='win32'&&process.platform!=='linux')return [];
  return parseAncestors(await invokeAsync(['chat-cli-ancestors',String(pid)]));
}
function parseAncestors(result:string):{pid:number;identity:string}[]{
  if(result==='none')return [];
  const ancestors=result.split(',').map(item=>/^([1-9]\d*) ([1-9]\d*)$/.exec(item));
  if(!ancestors.length||ancestors.some(match=>!match))throw Error('Could not establish chat CLI ancestry.');
  return ancestors.map(match=>({pid:Number(match![1]),identity:match![2]!}));
}

/** The words that a live chat CLI process was started with, its program first. */
export function chatCommandLine(pid:number,identity:string):string[]{
  return JSON.parse(invoke(['chat-command-line',String(pid),identity])) as string[];
}
/** Stops only the creation-identity-matched process; never follows parent-PID trees. */
export function stopOwnedProcess(pid:number,identity:string):'absent'|'foreign'|'stopped'{
  if(!Number.isSafeInteger(pid)||pid<=0||!/^\d+$/.test(identity))throw new Error('Invalid owned process identity');
  const result=invoke(['stop-owned',String(pid),identity]);
  if(result!=='absent'&&result!=='foreign'&&result!=='stopped')throw new Error('Invalid owned process stop observation');
  return result;
}
