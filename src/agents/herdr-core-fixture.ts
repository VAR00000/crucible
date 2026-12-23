import {execFileSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {windowsTar} from '../memory/codebase-memory.ts';
import {downloadFile,sha256File} from '../project/github-release.ts';
import {readUpstreamPins} from '../platform/upstream-pins.ts';

/**
 * The Herdr Core build the Factory's own tests run against on CI, with its archive checksums, read from upstream.json.
 * A changed release fails the install. HERDR_CORE_VERSION picks another release, checked against that release's own manifest instead.
 */
export const pinnedHerdrCore=readUpstreamPins().herdrCore;
const releases='https://releases.herdr.dev/core';

function herdrCoreTarget(){
 const arch=process.arch==='x64'?'x86_64':process.arch==='arm64'?'aarch64':undefined;
 const os=process.platform==='win32'?'windows':process.platform==='linux'?'linux':undefined;
 if(!arch||!os)throw Error(`Herdr Core has no ${process.platform}-${process.arch} build`);
 return `${os}-${arch}`;
}

/**
 * Where `npm run update -- herdr-core` puts the test fixture. It keeps the image name hc(.exe), which
 * test-leftovers and the Linux job helper use to recognize Herdr Core processes.
 */
export const herdrCoreFixturePath=(root:string)=>
 join(root,'.factory','herdr-core','cli',process.platform==='win32'?'hc.exe':'hc');

const installedVersion=(directory:string):string|undefined=>{
 try{return JSON.parse(readFileSync(join(directory,'installed.json'),'utf8')).version;}catch{return;}
};

/** Installs the pinned Herdr Core into the checkout's .factory; returns what changed. */
export const installHerdrCoreFixture=(root:string,env:NodeJS.ProcessEnv=process.env):Promise<string>=>
 installHerdrCoreInto(join(root,'.factory','herdr-core','cli'),env);

/**
 * Downloads, verifies and installs the pinned Herdr Core as hc(.exe) with its ConPTY folder into one directory,
 * which is replaced as a whole. Setup uses it for the per-user install at defaultHerdrCorePath; returns what changed.
 */
export async function installHerdrCoreInto(directory:string,env:NodeJS.ProcessEnv=process.env):Promise<string>{
 const chosen=env.HERDR_CORE_VERSION;
 if(chosen!==undefined&&!/^\d+\.\d+\.\d+$/.test(chosen))throw Error('HERDR_CORE_VERSION must be a major.minor.patch version');
 const version=chosen??pinnedHerdrCore.version,target=herdrCoreTarget();
 const installedBinary=join(directory,process.platform==='win32'?'hc.exe':'hc');
 const current=installedVersion(directory);
 if(current===version&&existsSync(installedBinary))return `already at ${version}`;
 const scratch=mkdtempSync(join(tmpdir(),'herdr-core-fixture-')),unpacked=join(scratch,'unpacked');
 let failed=false;
 try{
  mkdirSync(unpacked);
  let want=version===pinnedHerdrCore.version?pinnedHerdrCore.sha256[target]:undefined;
  const windows=process.platform==='win32',asset=`herdr-core-${target}.${windows?'zip':'tar.gz'}`;
  if(!want){
   const manifestFile=join(scratch,'manifest.json');
   await downloadFile(`${releases}/${version}/manifest.json`,manifestFile,30000);
   want=JSON.parse(readFileSync(manifestFile,'utf8')).targets?.[target]?.sha256;
   if(typeof want!=='string')throw Error(`Herdr Core ${version} has no ${target} build`);
  }
  const archive=join(scratch,asset);
  await downloadFile(`${releases}/${version}/${asset}`,archive,180000);
  const got=await sha256File(archive);
  if(got!==want)throw Error(`Herdr Core ${version} ${asset} checksum mismatch (${got})`);
  execFileSync(windows?windowsTar():'tar',[windows?'-xf':'-xzf',archive,'-C',unpacked],{windowsHide:true,timeout:120000});
  const binary=join(unpacked,windows?'herdr-core.exe':'herdr-core');
  if(windows&&!existsSync(join(unpacked,'conpty','conpty.dll')))throw Error('The Herdr Core archive has no ConPTY');
  const reported=execFileSync(binary,['--version'],{encoding:'utf8',windowsHide:true,timeout:15000});
  if(!new RegExp(`(^|[^\\d.])${version.replaceAll('.','\\.')}(?![\\d.])`).test(reported))throw Error(`herdr-core does not report ${version}`);
  // Replace the whole directory, so ConPTY and the executable always come from one release. Staging has a
  // unique name, and the live directory is renamed aside in one step: on Windows that fails as a whole
  // while its hc.exe or ConPTY is in use, instead of deleting part of it.
  mkdirSync(join(directory,'..'),{recursive:true});
  const staged=mkdtempSync(directory+'.staged-');
  cpSync(binary,join(staged,windows?'hc.exe':'hc'));
  if(windows)cpSync(join(unpacked,'conpty'),join(staged,'conpty'),{recursive:true});
  writeFileSync(join(staged,'installed.json'),JSON.stringify({version,archiveSha256:got}));
  const retired=`${directory}.old-${process.pid}`;
  try{
   if(existsSync(directory)){
    try{renameSync(directory,retired);}
    catch(error){throw Error(`Herdr Core at ${directory} is in use: ${(error as Error).message}`);}
   }
   try{renameSync(staged,directory);}
   catch(error){
    // Another installer may have just put the same version in place.
    if(installedVersion(directory)===version&&existsSync(installedBinary))return `already at ${version}`;
    throw error;
   }
  }finally{
   rmSync(staged,{recursive:true,force:true});
   rmSync(retired,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
  return `updated ${current??'(none)'} -> ${version}`;
 }catch(error){
  failed=true;
  throw error;
 }finally{
  await rm(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:100}).catch(error=>{
   if(!failed)throw error;
   console.error(`Herdr Core fixture cleanup failed: ${error?.message??error}`);
  });
 }
}

/**
 * Hosted CI must run the Herdr Core tests, so the suite installs the pinned fixture there and fails
 * when it cannot. Elsewhere an installed fixture is used when HERDR_CORE_PATH names none.
 * Returns the HERDR_CORE_PATH to give the tests, or undefined to keep the default.
 */
export async function prepareHerdrCore(root:string,env:NodeJS.ProcessEnv=process.env):Promise<string|undefined>{
 if(env.HERDR_CORE_PATH)return env.HERDR_CORE_PATH;
 const fixture=herdrCoreFixturePath(root);
 const required=env.GITHUB_ACTIONS==='true'||env.CRUCIBLE_REQUIRE_HERDR_CORE==='1';
 if(required){
  try{console.log(`Herdr Core test fixture: ${await installHerdrCoreFixture(root,env)}`);}
  catch(error){
   throw Error(`Herdr Core is required for this test run but could not be installed: ${(error as Error)?.message??error}`);
  }
 }
 if(!existsSync(fixture))return;
 // A fixture left from an older pin would silently replace the developer's own Herdr Core.
 const wanted=env.HERDR_CORE_VERSION??pinnedHerdrCore.version,installed=installedVersion(join(fixture,'..'));
 if(installed===wanted)return fixture;
 console.warn(`Ignoring the Herdr Core test fixture ${installed??'(unknown version)'}; run npm run update -- herdr-core for ${wanted}.`);
}
