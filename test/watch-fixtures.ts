import assert from 'node:assert/strict';
import {dashboardView,goalView,type GoalFacts,type Health} from '../src/dashboard-model.ts';
import {watchObservation} from '../src/watch-events.ts';
import {execFile,execFileSync} from 'node:child_process';
import {chmodSync,existsSync,mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import type {TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {WatchQueue} from '../src/watch-queue.ts';
import {checkHookSecurity} from '../src/watch-security.ts';
import {windowsPowerShellEnvironment} from '../src/windows-powershell.ts';

export const sandboxGroup='S-1-5-32-545'; // BUILTIN\Users serves as a non-privileged group.
export const administrators='S-1-5-32-544';

export function watchState(t:TestContext,root=tmpdir()) {
  const directory=mkdtempSync(join(root,'crucible-watch-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  return directory;
}

export function selectHookFixtureRoot(temporary:string,localAppData:string|undefined,checkout:string,check:(root:string)=>boolean) {
  return [temporary,localAppData,checkout].find(root=>root&&check(root));
}

function checkHookFixtureRoot(root:string) {
  let probe:string;
  try {probe=mkdtempSync(join(root,'.crucible-watch-'));}
  catch(error) {
    if(['EACCES','EPERM','ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return false;
    throw error;
  }
  try {
    new WatchQueue(probe).close();
    return checkHookSecurity(probe)===undefined;
  } finally {rmSync(probe,{recursive:true,force:true});}
}

let hookFixtureRoot:string|null|undefined;
function findHookFixtureRoot() {
  if(process.platform!=='win32')return tmpdir();
  if(hookFixtureRoot===undefined) {
    const checkout=fileURLToPath(new URL('../',import.meta.url));
    hookFixtureRoot=selectHookFixtureRoot(tmpdir(),process.env.LOCALAPPDATA,checkout,checkHookFixtureRoot)??null;
  }
  return hookFixtureRoot;
}

export function requireHookFixtureRoot() {
  const root=findHookFixtureRoot();
  assert.ok(root,'No private ancestor chain for the watcher fixture');
  return root;
}

export function watchHookState(t:TestContext) {
  const root=findHookFixtureRoot();
  if(!root) {
    t.skip('no private ancestor chain on this host');
    return;
  }
  return watchState(t,root);
}

function powershell(path:string,script:string,env:NodeJS.ProcessEnv={}) {
  return execFileSync(join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$path = $env:WATCH_ACL_TEST_PATH
${script}`,'utf16le').toString('base64')],
    {env:windowsPowerShellEnvironment({...process.env,...env,WATCH_ACL_TEST_PATH:path}),encoding:'utf8',windowsHide:true,timeout:10_000}).trim();
}

type AclOptions={reset?:'private'|'windows';owner?:string;grant?:string;principal?:string;inherit?:'children'|'file-template'};

export function watchAcl(path:string,{reset,owner,grant,principal=sandboxGroup,inherit}:AclOptions={reset:'private'}) {
  if(process.platform!=='win32') {
    chmodSync(path,statSync(path).isDirectory()?(grant?0o722:0o700):(grant?0o622:0o600));
    return;
  }
  powershell(path,`$acl = Get-Acl -LiteralPath $path
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
if ($env:WATCH_ACL_TEST_RESET) {
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in $acl.Access) { $acl.RemoveAccessRuleSpecific($rule) }
  $inherit = if ((Get-Item -LiteralPath $path).PSIsContainer) { 'ContainerInherit,ObjectInherit' } else { 'None' }
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inherit, 'None', 'Allow'))
  if ($env:WATCH_ACL_TEST_RESET -eq 'windows') {
    foreach ($value in @('S-1-5-18', '${administrators}', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')) {
      $account = [Security.Principal.SecurityIdentifier]::new($value)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($account, 'FullControl', $inherit, 'None', 'Allow'))
    }
    $creator = [Security.Principal.SecurityIdentifier]::new('S-1-3-0')
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($creator, 'FullControl', $inherit, 'InheritOnly', 'Allow'))
  }
}
if ($env:WATCH_ACL_TEST_OWNER) { $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($env:WATCH_ACL_TEST_OWNER)) }
if ($env:WATCH_ACL_TEST_GRANT) {
  $others = [Security.Principal.SecurityIdentifier]::new($env:WATCH_ACL_TEST_PRINCIPAL)
  $flags = 'None'
  $propagation = 'None'
  if ($env:WATCH_ACL_TEST_INHERIT -eq 'children') { $flags = 'ContainerInherit,ObjectInherit' }
  if ($env:WATCH_ACL_TEST_INHERIT -eq 'file-template') {
    $flags = 'ObjectInherit'
    $propagation = 'InheritOnly,NoPropagateInherit'
  }
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($others, $env:WATCH_ACL_TEST_GRANT, $flags, $propagation, 'Allow'))
}
Set-Acl -LiteralPath $path -AclObject $acl`,{WATCH_ACL_TEST_RESET:reset,WATCH_ACL_TEST_OWNER:owner,WATCH_ACL_TEST_GRANT:grant,
    WATCH_ACL_TEST_PRINCIPAL:principal,WATCH_ACL_TEST_INHERIT:inherit});
}

export function readWatchAcl(path:string) {
  return readWatchAcls([path])[0]!;
}

type WatchAcl={user:string;owner:string;protected:boolean;rules:{sid:string;inherited:boolean;rights:number}[]};

export function readWatchAcls(paths:string[]):WatchAcl[] {
  return JSON.parse(powershell('',`$sid = [Security.Principal.SecurityIdentifier]
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$result = foreach ($path in (ConvertFrom-Json $env:WATCH_ACL_TEST_PATHS)) {
  $acl = Get-Acl -LiteralPath $path
  @{
    user = $user
    owner = $acl.GetOwner($sid).Value
    protected = $acl.AreAccessRulesProtected
    rules = @($acl.GetAccessRules($true, $true, $sid) | ForEach-Object {
      @{ sid = $_.IdentityReference.Value; inherited = $_.IsInherited; rights = [int]$_.FileSystemRights }
    })
  }
}
ConvertTo-Json -InputObject @($result) -Compress -Depth 4`,{WATCH_ACL_TEST_PATHS:JSON.stringify(paths)}));
}

export const up:Health={temporal:'up',worker:'up'};
export const now=()=>new Date().toISOString();
const ticket={label:'#17',url:'https://example.test/issues/17',title:'Private project title'};
export function goal(id:string,project:string,extra:Partial<GoalFacts>={}):GoalFacts {
  return {id,project,projectName:project,title:ticket.title,target:'main',pending:false,noWork:false,tickets:[ticket],turns:[],
    admitted:true,status:'RUNNING',outcomes:[{key:'one',title:ticket.title,ticket,dependencies:[],events:[],repairs:[]}],...extra};
}
export function snapshot(goals:GoalFacts[],health=up) {
  return watchObservation(dashboardView(goals.map(item=>goalView(item)),{at:now(),state:'fixture',build:'test',temporalUi:'http://example.test',health,projects:[]}));
}

export const hold=(id:string)=>goal('g','p',{outcomes:[{...goal('g','p').outcomes[0]!,events:[{stage:'NeedsOwner',directory:'private'}],
  needs:{id,kind:'decision',reason:'private hold text'}}]});

export const database=(directory:string)=>join(directory,'watcher','queue.sqlite');
export const watchCli=(directory:string,...args:string[])=>promisify(execFile)(process.execPath,[
  '--no-warnings',fileURLToPath(new URL('../src/cli.ts',import.meta.url)),
  'watch','register','--state',directory,...args],{cwd:directory,windowsHide:true,timeout:15_000});

export function assertProtectedWatcher(directory:string) {
  const path=database(directory);
  const files=[path,path+'-wal',path+'-shm'].filter(file=>existsSync(file));
  const [acl,...sidecars]=readWatchAcls([join(directory,'watcher'),...files]);
  const principals=[acl!.user,'S-1-5-18',administrators].sort();
  assert.equal(acl!.protected,true);
  assert.ok(acl!.rules.every(rule=>!rule.inherited));
  assert.deepEqual(acl!.rules.map(rule=>rule.sid).sort(),principals);
  for(const [index,path] of files.entries()) {
    const file=sidecars[index]!;
    assert.equal(file.protected,false,path);
    assert.ok(file.rules.every(rule=>rule.inherited),path);
    assert.deepEqual(file.rules.map(rule=>rule.sid).sort(),principals,path);
  }
}
