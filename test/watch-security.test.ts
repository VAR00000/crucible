import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{execFileSync,type ExecException,type ExecFileOptionsWithStringEncoding,
  type ExecFileSyncOptionsWithStringEncoding,type SpawnSyncOptionsWithStringEncoding} from 'node:child_process';
import {copyFileSync,mkdirSync,readFileSync,realpathSync,renameSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {dirname,join,toNamespacedPath} from 'node:path';
import {test,type TestContext} from 'node:test';
import {pathToFileURL} from 'node:url';
import {checkDashboardCredentials,ownerKey} from '../src/platform/dashboard-auth.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {checkHookSecurity,checkWatchQueueLocation,inspectHookSecurity,nativeReportParses} from '../src/superagent/watch-security.ts';
import {windowsJobExecutable} from '../src/platform/windows-job.ts';
import {administrators,database,hold,readWatchAcls,snapshot,watchAcl,watchHookState,watchState} from './watch-fixtures.ts';
import {copyBuiltWindowsJob} from './windows-job-fixture.ts';

const windows={skip:process.platform!=='win32'&&'Requires Windows ACLs'};
const networkService='S-1-5-20';
const trustedInstaller='S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464';

function simulateUnelevated(args:string[],entry:string,owner?:string){
  const script=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
  assert.ok(script.includes(entry));
  const rewritten=script.replace(entry,()=>String.raw`
function Test-ElevatedAdministrator { return $false }
${owner?String.raw`function Get-Acl([string]$LiteralPath) {
  $acl = Microsoft.PowerShell.Security\Get-Acl -LiteralPath $LiteralPath
  if ($LiteralPath -like '*\watcher*' -or $LiteralPath -eq $env:HF_DASHBOARD_CREDENTIAL_PATH) {
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('${owner}'))
  }
  return $acl
}`:''}
${entry}`);
  return [...args.slice(0,-1),Buffer.from(rewritten,'utf16le').toString('base64')];
}

async function helperInstallation(t:TestContext) {
  const root=watchState(t),module=join(root,'src','platform','windows-job.ts');
  const helper=join(root,'dist','src','windows-job.exe');
  mkdirSync(dirname(module),{recursive:true});
  copyFileSync(new URL('../src/platform/windows-job.ts',import.meta.url),module);
  mkdirSync(join(root,'scripts'));
  copyFileSync(new URL('../scripts/windows-job.cs',import.meta.url),join(root,'scripts','windows-job.cs'));
  copyBuiltWindowsJob(root);
  const runtime:typeof import('../src/platform/windows-job.ts')=await import(pathToFileURL(module).href);
  return {helper,...runtime};
}

test('the Windows job helper refuses a replaced executable after a successful lookup',windows,async t=>{
  const {helper,withWindowsJobExecutable}=await helperInstallation(t);
  const verified=withWindowsJobExecutable(path=>path);
  const replacement=join(dirname(helper),'replacement.exe');
  writeFileSync(replacement,'Damaged test executable');
  renameSync(replacement,helper);
  assert.throws(()=>withWindowsJobExecutable(()=>assert.fail('The replaced helper was accepted')),/SHA-256.*npm run build/i);
  assert.equal(readFileSync(helper,'utf8'),'Damaged test executable');
  assert.equal(verified,helper);
});

for(const suffix of ['','.sha256'])test(`the Windows job helper refuses a missing ${suffix?'hash':'executable'}`,windows,async t=>{
  const {helper,withWindowsJobExecutable}=await helperInstallation(t);
  unlinkSync(helper+suffix);
  assert.throws(()=>withWindowsJobExecutable(()=>assert.fail('The incomplete build was accepted')),/missing.*npm run build/i);
  assert.throws(()=>readFileSync(helper+suffix),{code:'ENOENT'});
});

test('the Windows job helper refuses a junction to a valid helper outside the installation',windows,async t=>{
  const {helper,withWindowsJobExecutable}=await helperInstallation(t);
  const directory=dirname(helper),outside=watchState(t),moved=join(outside,'src');
  renameSync(directory,moved);
  symlinkSync(moved,directory,'junction');
  assert.throws(()=>withWindowsJobExecutable(()=>assert.fail('The redirected helper was accepted')),/plain directory.*npm run build/i);
});

for(const suffix of [' ','.'])test(`the watcher ACL readers refuse names ending in ${suffix===' '?'a space':'a dot'}`,windows,t=>{
  const root=watchHookState(t);
  assert.ok(root);
  const ancestor=join(root,'ancestor'),state=join(ancestor,'state');
  new WatchQueue(state).close();
  assert.equal(checkHookSecurity(state),undefined);
  const exactAncestor=realpathSync.native(ancestor)+suffix;
  const special=toNamespacedPath(exactAncestor),specialState=join(exactAncestor,'state');
  renameSync(ancestor,special);
  try {
    assert.equal(realpathSync.native(specialState),specialState);
    const refusal=checkHookSecurity(specialState);
    assert.match(refusal??'',/dot or space/i);
    assert.ok(refusal?.includes(specialState));
    for(const mode of ['full','queue'])
      assert.throws(()=>execFileSync(windowsJobExecutable(),['watch-acl',specialState,mode],{encoding:'utf8',windowsHide:true,stdio:'pipe'}),/dot or space/i);
    assert.throws(()=>checkWatchQueueLocation(specialState),/dot or space/i);
  } finally {renameSync(special,ancestor);}
});

const accessRule={Type:0,Qualifier:0,Mask:0,Flags:0,Sid:networkService};
for(const [name,ace,reason] of [
  ['unknown type',{...accessRule,Type:99,Qualifier:-1},/ACE type.*99/i],
  ['inherit-only unsupported type',{...accessRule,Type:99,Qualifier:-1,Flags:8},/ACE type.*99/i],
  ...(['Type','Qualifier','Mask','Flags'] as const).map(field=>[
    `missing ${field}`,Object.fromEntries(Object.entries(accessRule).filter(([name])=>name!==field)),new RegExp(`ACE.*${field}`,'i'),
  ] as const),
] as const)test(`the native watcher reader refuses an ACE with ${name}`,windows,t=>{
  const state=watchHookState(t);
  assert.ok(state);
  new WatchQueue(state).close();
  const run=childProcess.execFileSync;
  const seam=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    const stdout=run(command,args,options);
    if(args[0]!=='watch-acl')return stdout;
    const report=JSON.parse(stdout);
    report.Ancestors[0].Aces.push(ace);
    return JSON.stringify(report);
  });
  syncBuiltinESMExports();
  try {assert.match(checkHookSecurity(state)??'',reason);}
  finally {seam.mock.restore();syncBuiltinESMExports();}
});

test('hook delivery refuses an incomplete native ACL report',windows,async t=>{
  const state=watchHookState(t);
  assert.ok(state);
  new WatchQueue(state).close();
  const run=childProcess.execFile;
  const seam=t.mock.method(childProcess,'execFile',(command:string,args:string[],options:ExecFileOptionsWithStringEncoding,
    callback:(error:ExecException|null,stdout:string,stderr:string)=>void)=>run(command,args,options,(error,stdout,stderr)=>{
    if(!error&&args[0]==='watch-acl') {
      const report=JSON.parse(stdout);
      delete report.Ancestors[0].Aces[0].Mask;
      stdout=JSON.stringify(report);
    }
    callback(error,stdout,stderr);
  }));
  syncBuiltinESMExports();
  try {assert.match(await inspectHookSecurity(state)??'',/ACE Mask/i);}
  finally {seam.mock.restore();syncBuiltinESMExports();}
});

for(const reference of [false,true])test(`the ${reference?'PowerShell':'native'} watcher accepts 1.4.0 owners without elevation`,windows,async t=>{
  const state=watchHookState(t);
  assert.ok(state);
  const initial=new WatchQueue(state);
  try {initial.register({name:'reader',events:['needs-owner']});}
  finally {initial.close();}
  const paths=[state,join(state,'watcher'),database(state)];
  for(const path of paths)watchAcl(path,{owner:administrators});
  assert.deepEqual(readWatchAcls(paths).map(acl=>acl.owner),paths.map(()=>administrators));
  const run=childProcess.execFileSync;
  let owner:string|undefined,referenceCalls=0;
  const seam=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    if(args[0]==='watch-acl') {
      if(reference)throw Error('Use the PowerShell reference');
      const report=JSON.parse(run(command,args,options));
      report.Elevated=false;
      if(owner)for(const path of [report.Watcher,...report.Files])if(path)path.Owner=owner;
      return JSON.stringify(report);
    }
    if(!options.env?.CRUCIBLE_WATCH_ACL_OPERATION)return run(command,args,options);
    referenceCalls++;
    return run(command,simulateUnelevated(args,'\n$operation = $env:CRUCIBLE_WATCH_ACL_OPERATION',owner),options);
  });
  syncBuiltinESMExports();
  try {
    const queue=new WatchQueue(state);
    try {
      queue.observe(snapshot([hold('upgrade')]));
      assert.equal((await queue.wait('reader',{timeoutMs:0}))?.kind,'needs-owner');
      assert.equal(checkHookSecurity(state),undefined);
    } finally {queue.close();}
    owner=trustedInstaller;
    assert.equal(checkWatchQueueLocation(state),realpathSync.native(state));
    assert.equal(checkHookSecurity(state),undefined);
    assert.equal(referenceCalls>0,reference);
  } finally {seam.mock.restore();syncBuiltinESMExports();}
});

test('the unelevated dashboard can reuse credentials owned by Administrators in 1.4.0',windows,t=>{
  const directory=join(watchState(t),'private'),file=join(directory,'owner-key');
  const key=ownerKey(directory),paths=[directory,file];
  for(const path of paths)watchAcl(path,{owner:administrators});
  assert.deepEqual(readWatchAcls(paths).map(acl=>acl.owner),paths.map(()=>administrators));
  const spawn=childProcess.spawnSync;
  let owner:string|undefined;
  const credentials=t.mock.method(childProcess,'spawnSync',(command:string,args:string[],options:SpawnSyncOptionsWithStringEncoding)=>{
    if(options.env?.HF_DASHBOARD_CREDENTIAL_PATH)
      args=simulateUnelevated(args,'\ntry {\n  $path = $env:HF_DASHBOARD_CREDENTIAL_PATH',owner);
    return spawn(command,args,options);
  });
  syncBuiltinESMExports();
  try {
    checkDashboardCredentials(directory);
    assert.equal(ownerKey(directory),key);
    owner=trustedInstaller;
    assert.throws(()=>checkDashboardCredentials(directory),/accessible only to your Windows account/i);
  } finally {credentials.mock.restore();syncBuiltinESMExports();}
});

test('a cut-short native ACL report falls back to the PowerShell check in hook delivery and registration',windows,async t=>{
  const state=watchHookState(t);
  assert.ok(state);
  new WatchQueue(state).close();
  const run=childProcess.execFile,runSync=childProcess.execFileSync;
  const cut=(stdout:string)=>stdout.slice(0,Math.floor(stdout.length/2));
  const seam=t.mock.method(childProcess,'execFile',(command:string,args:string[],options:ExecFileOptionsWithStringEncoding,
    callback:(error:ExecException|null,stdout:string,stderr:string)=>void)=>run(command,args,options,(error,stdout,stderr)=>
    callback(error,!error&&args[0]==='watch-acl'?cut(stdout):stdout,stderr)));
  const seamSync=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    const stdout=runSync(command,args,options);
    return args[0]==='watch-acl'?cut(stdout):stdout;
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await inspectHookSecurity(state),undefined);
    assert.equal(checkHookSecurity(state),undefined);
  } finally {seam.mock.restore();seamSync.mock.restore();syncBuiltinESMExports();}
});

test('an unreadable native ACL report is treated as an unavailable helper, not as an ownership problem',()=>{
  assert.equal(nativeReportParses(''),false);
  assert.equal(nativeReportParses('{"User":"S-1-5-21-1'),false);
  assert.equal(nativeReportParses('{"User":"S-1-5-21-1-2","Ancestors":[],"Files":[]}'),true);
});
