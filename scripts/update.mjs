// Update everything that upstream.json pins: the Temporal images and running services, the Codebase Memory
// executable, and the Temporal CLI and Herdr Core used by the Factory's own tests. Nothing resolves a latest release.
// npm dependencies stay as package-lock.json has them: `crucible update` refuses a checkout whose lock file changed (#1136).
// Usage: npm run update [-- temporal codebase-memory temporal-cli herdr-core]   (default: all steps)
// The Matt Pocock skills stay pinned: npm run update:skills
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {updateTemporalDeployment} from '../deploy/temporal/compose-service.mjs';
import {updateCodebaseMemory,windowsTar} from '../src/memory/codebase-memory.ts';
import {downloadVerifiedAsset} from '../src/project/github-release.ts';
import {installHerdrCoreFixture} from '../src/agents/herdr-core-fixture.ts';
import {readInstallation} from '../src/platform/installation-profile.ts';
import {factoryHome} from '../src/platform/state-home.ts';
import {readUpstreamPins} from '../src/platform/upstream-pins.ts';
import {previousCompose} from './previous-compose.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const failures=[];
const selected=process.argv.slice(2);
const steps=['temporal','codebase-memory','temporal-cli','herdr-core'],unknown=selected.find(name=>!steps.includes(name));
if(unknown)throw Error(`npm run update has no step ${unknown}. Its steps: ${steps.join(', ')}.`);
async function step(key,name,action){
 if(selected.length&&!selected.includes(key))return;
 console.log(`\n== ${name}`);
 try{const result=await action();if(result)console.log(result);}
 catch(error){failures.push(name);console.error(`${name} failed: ${error?.message??error}`);}
}

// GitHub answers 504 or stalls for up to a minute now and then, and one such download failed a whole CI part (#1081).
async function downloadTemporalCli(releases,version,asset,scratch){
 const waits=[10_000,30_000];
 for(let attempt=0;;attempt++){
  const directory=join(scratch,`download-${attempt}`);mkdirSync(directory);
  try{return await downloadVerifiedAsset(releases,version,asset,directory,120000);}
  catch(error){
   if(attempt===waits.length)throw error;
   console.error(`${error?.message??error}; trying again in ${waits[attempt]/1000} seconds`);
   await delay(waits[attempt]);
  }
 }
}

const beforeUpdate=images=>previousCompose(root,images);

await step('temporal','Temporal images and services',async()=>{
 const profile=readInstallation(root);
 if(profile?.answers.Q3.mode==='existing')return `not started by Crucible, left alone: ${profile.answers.Q3.address}`;
 // A manual installation: it has no record, or the one that `crucible doctor --fix` made, which names no Compose project.
 if(!profile?.temporalProject)return updateTemporalDeployment({directory:join(factoryHome(process.env.LOCALAPPDATA??''),'temporal'),previousCompose:beforeUpdate});
 const {temporalComposeEnvironment,temporalPasswordFile}=await import('../src/install/installer-system.ts');
 const file=temporalPasswordFile(profile),password=readFileSync(file,'utf8');
 if(!/^[a-f0-9]{64}$/.test(password))throw Error(`${file} does not hold the password that setup wrote. Restore it first.`);
 return updateTemporalDeployment({directory:dirname(file),projectName:profile.temporalProject,previousCompose:beforeUpdate,
  env:{...process.env,...temporalComposeEnvironment(profile,password)}});
});
await step('codebase-memory','Codebase Memory',async()=>{
 const result=await updateCodebaseMemory();
 if(result.status==='newer')return `${result.version} is newer than the pin, kept`;
 return result.status==='current'?`already at ${result.version}`:`updated ${result.previous??'(none)'} -> ${result.version}`;
});
await step('temporal-cli','Temporal CLI test fixture',async()=>{
 const releases='https://github.com/temporalio/cli/releases',{version,sha256:pinnedSha256}=readUpstreamPins().temporalCli;
 const target=join(root,'.factory','temporal-tools','cli'),record=join(target,'installed.json');
 let current;try{current=JSON.parse(readFileSync(record,'utf8')).version;}catch{}
 if(current===version)return `already at ${version}`;
 const arch=process.arch==='arm64'?'arm64':'amd64',scratch=mkdtempSync(join(tmpdir(),'herdr-temporal-cli-')),unpacked=join(scratch,'unpacked');
 let failed=false;
 try{
  mkdirSync(unpacked);
  const windows=process.platform==='win32';
  const asset=windows?`temporal_cli_${version}_windows_${arch}.zip`:`temporal_cli_${version}_linux_${arch}.tar.gz`;
  const archive=await downloadTemporalCli(releases,version,asset,scratch);
  const want=pinnedSha256?.[asset];
  if(want&&archive.sha256!==want)throw Error(`Temporal CLI ${version} archive SHA-256 ${archive.sha256} differs from the pinned ${want}`);
  execFileSync(windows?windowsTar():'tar',['-xf',archive.path,'-C',unpacked],{windowsHide:true});
  const unpackedCli=join(unpacked,windows?'temporal.exe':'temporal');
  const reported=execFileSync(unpackedCli,['--version'],{encoding:'utf8',windowsHide:true});
  if(!reported.includes(version))throw Error(`temporal does not report ${version}`);
  mkdirSync(target,{recursive:true});
  // Linux keeps the fixture's recorded file name, so check inputs and receipts stay the same.
  copyFileSync(unpackedCli,join(target,'temporal.exe.tmp'));renameSync(join(target,'temporal.exe.tmp'),join(target,'temporal.exe'));
  writeFileSync(record,JSON.stringify({version,archiveSha256:archive.sha256}));
  return `updated ${current??'(none)'} -> ${version}`;
 }catch(error){
  failed=true;
  throw error;
 }finally{
  // Recursive removal retries transient Windows locks, including EPERM and EBUSY.
  await rm(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:100}).catch(error=>{
   if(!failed)throw error;
   console.error(`Temporal CLI test fixture cleanup failed: ${error?.message??error}`);
  });
 }
});
// Pinned in upstream.json; the test harness uses it when HERDR_CORE_PATH names none.
await step('herdr-core','Herdr Core test fixture',()=>installHerdrCoreFixture(root));

console.log(failures.length?`\nUpdate finished with failures: ${failures.join(', ')}`:'\nUpdate finished.');
process.exitCode=failures.length?1:0;
