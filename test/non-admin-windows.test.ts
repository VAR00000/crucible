import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test as nodeTest,type TestContext} from 'node:test';
import {parseWhoami} from '../src/install/windows-admin.ts';

// Runs setup, doctor and a machine lease as a real temporary standard user (#984). Hosted Windows runners are elevated, so this needs one.
// On GitHub Actions it never skips: an unreadable or missing elevation fails with a message. Locally it skips off Windows or when not elevated.
const system32=join(process.env.SystemRoot??String.raw`C:\Windows`,'System32');
const whoami=process.platform==='win32'?spawnSync(join(system32,'whoami.exe'),['/groups','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true,timeout:10_000}):undefined;
const token=parseWhoami(whoami?.status===0?whoami.stdout:'');
const ci=!!process.env.GITHUB_ACTIONS;
const reason=process.platform!=='win32'?'Windows only: it creates a local standard user'
 :!ci&&!token.elevated?'needs an elevated terminal to create a local user':false;
const test=(reason?((name:string,_run:(t:TestContext)=>unknown)=>nodeTest(name,{skip:reason},()=>{})):nodeTest) as typeof nodeTest;
const checkout=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const shell=join(system32,'WindowsPowerShell','v1.0','powershell.exe');

function powershell(script:string,timeout=60_000){
 return spawnSync(shell,['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true,timeout});
}

test('setup --dry-run, doctor --offline --json and a machine lease run as a standard Windows user',async(t:TestContext)=>{
 assert.ok(token.known,'Could not read the token with whoami /groups, so the runner cannot be checked for elevation.');
 assert.ok(token.elevated,'This test needs an elevated runner to create a local standard user.');
 const name='crucible'+randomBytes(4).toString('hex'),password='Aa1!'+randomBytes(12).toString('hex');
 const work=mkdtempSync(join(tmpdir(),'crucible-nonadmin-'));
 t.after(()=>{
  spawnSync('net.exe',['user',name,'/delete'],{windowsHide:true,timeout:60_000});
  powershell(`Get-CimInstance Win32_UserProfile | Where-Object LocalPath -like '*\\${name}' | Remove-CimInstance`);
  rmSync(work,{recursive:true,force:true});
 });
 // /y answers the prompt for a password over 14 characters.
 const created=spawnSync('net.exe',['user',name,password,'/add','/y'],{encoding:'utf8',windowsHide:true,timeout:60_000});
 assert.equal(created.status,0,`net user /add failed: ${created.stdout}${created.stderr}`);
 // The new user reads the checkout (inheritance covers its children) and writes its own output under work.
 const grant=(path:string,right:string)=>{
  const result=spawnSync('icacls.exe',[path,'/grant',`${name}:(OI)(CI)${right}`],{encoding:'utf8',windowsHide:true,timeout:60_000});
  assert.equal(result.status,0,`icacls ${path} failed: ${result.stdout}${result.stderr}`);
 };
 grant(checkout,'RX');
 grant(work,'M');
 const out=join(work,'out');
 mkdirSync(out);
 const quote=(value:string)=>value.replaceAll("'","''"),node=quote(process.execPath),root=quote(checkout);
 const script=join(work,'run.ps1');
 // Same environment as the "Preview setup" step in ci.yml, with a fresh LOCALAPPDATA for the temporary account.
 // Each command writes its stdout as UTF-8 text so the test can read it; exit codes go to files.
 writeFileSync(script,`
$ErrorActionPreference = 'Continue'
$env:PSModulePath = "$PSHOME\\Modules"
# Start-Process -Credential passes the runner account's environment: point the per-user folders at this account's profile.
$env:USERPROFILE = [Environment]::GetFolderPath('UserProfile')
$env:APPDATA = [Environment]::GetFolderPath('ApplicationData')
$env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
$env:TEMP = (New-Item -ItemType Directory -Force -Path (Join-Path $env:LOCALAPPDATA 'Temp')).FullName
$env:TMP = $env:TEMP
# A new account has no global Git config; setup requires core.longpaths, which a user sets without an administrator.
git config --global core.longpaths true
$fixture = New-Item -ItemType Directory -Force -Path (Join-Path $env:LOCALAPPDATA 'Temp\\crucible-install')
$env:LOCALAPPDATA = $fixture.FullName
$env:CRUCIBLE_INSTALL_STATE = Join-Path $fixture.FullName 'state'
$env:CRUCIBLE_INSTALL_PREFIX = Join-Path $fixture.FullName 'commands'
$env:CRUCIBLE_INSTALL_CONFIG = Join-Path $env:CRUCIBLE_INSTALL_STATE 'config.json'
$out = '${quote(out)}'
function Save($name, $text, $code) {
  [IO.File]::WriteAllText((Join-Path $out "$name.txt"), $text)
  Set-Content -Path (Join-Path $out "$name-exit.txt") -Value $code
}
$text = & '${node}' scripts/crucible.mjs setup --dry-run --yes --use-existing --install '${root}' 2>&1 | Out-String
Save 'setup' $text $LASTEXITCODE
New-Item -ItemType Directory -Path $env:CRUCIBLE_INSTALL_STATE | Out-Null
& '${node}' --input-type=module -e "import { writeFileSync } from 'node:fs'; import { config } from './test/fixtures/ci-install-config.ts'; writeFileSync(process.env.CRUCIBLE_INSTALL_CONFIG, JSON.stringify(config));"
$text = & '${node}' scripts/crucible.mjs doctor --offline --json --install '${root}' 2>$null | Out-String
Save 'doctor' $text $LASTEXITCODE
$env:CRUCIBLE_MACHINE_LEASES = '1'
$text = & '${node}' scripts/crucible.mjs lease run --kind build --max-wait 30 -- '${node}' -e 0 2>&1 | Out-String
Save 'lease' $text $LASTEXITCODE
`);
 const ran=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\\Modules"
$secret = New-Object Security.SecureString
foreach ($c in '${password}'.ToCharArray()) { $secret.AppendChar($c) }
$cred = New-Object System.Management.Automation.PSCredential('.\\${name}', $secret)
Start-Process -FilePath '${shell}' -ArgumentList '-NoProfile','-NonInteractive','-File','${script}' -WorkingDirectory '${root}' -Credential $cred -LoadUserProfile -Wait -RedirectStandardOutput '${join(out,'ps-out.txt')}' -RedirectStandardError '${join(out,'ps-err.txt')}'`],
  {encoding:'utf8',windowsHide:true,timeout:600_000});
 const read=(file:string)=>{try{return readFileSync(join(out,file),'utf8');}catch{return `(no ${file})`;}};
 const detail=`${ran.stdout}${ran.stderr}\n${read('ps-err.txt')}\n${read('setup.txt')}`;
 assert.equal(read('setup-exit.txt').trim(),'0',`setup --dry-run as ${name} failed:\n${detail}`);
 assert.match(read('setup.txt'),/INFO \| Windows account \|.*not elevated/,`no standard-user INFO row:\n${detail}`);
 assert.doesNotMatch(read('setup.txt'),/is elevated/,detail);
 const report=JSON.parse(read('doctor.txt').replace(/^\uFEFF/,'')) as {rows:{name:string;note:string}[]};
 const account=report.rows.find(item=>item.name==='Windows account');
 assert.match(account?.note??'',/standard user/,`doctor --json as ${name} has no standard-user row:\n${read('doctor.txt')}`);
 assert.equal(read('lease-exit.txt').trim(),'0',`lease run as ${name} failed:\n${read('lease.txt')}\n${detail}`);
});
