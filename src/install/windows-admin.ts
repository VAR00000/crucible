import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync,copyFileSync,existsSync,linkSync,lstatSync,mkdirSync,mkdtempSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir,userInfo} from 'node:os';
import {dirname,join} from 'node:path';
import {defaultHerdrCorePath} from '../agents/herdr-core-path.ts';
import {temporalAddressKey} from '../platform/installation-profile.ts';
import type {Row} from './installer.ts';

/** What setup and doctor need from the installer: tests pass plain objects. */
export interface AdminSystem {platform:NodeJS.Platform;env:NodeJS.ProcessEnv;print(line:string):void;ask(question:string):Promise<string>;
 run(command:string,args:string[]):{ok:boolean;text?:string};
 /** The account name without its domain; the operating system's answer unless a test gives one. */
 accountName?():string}

/**
 * Reads `whoami /groups` (run through the installer system): the token's integrity level, docker-users, and the Administrators
 * group, which a UAC-filtered administrator carries as "Group used for deny only". Output without an integrity label is unknown.
 * Elevated means the High or System mandatory label.
 */
export function parseWhoami(text:string){
 return {known:/"S-1-16-\d+"/.test(text),elevated:/"S-1-16-(?:12288|16384)"/.test(text),dockerUsers:/^"[^"]*\\docker-users"/im.test(text),
  administrator:/"S-1-5-32-544"/.test(text)};
}

/**
 * The account as `DOMAIN\name`. It does not come from USERDOMAIN and USERNAME, because code scanning reads printed environment
 * values as leaked secrets. whoami.exe writes in the console's code page, where a letter such as ü is damaged, so it gives only the
 * domain, and none that arrived damaged.
 */
function windowsAccount(system:AdminSystem){
 let name='',domain='';
 try{name=system.accountName?system.accountName():userInfo().username;}catch{/* The rows still help without a name. */}
 if(!name)return 'this Windows account';
 try{const said=system.run('whoami.exe',[]);if(said.ok)domain=/^\s*([^\\\uFFFD?\r\n]+)\\/.exec(said.text??'')?.[1]??'';}catch{/* A name without its domain is still a name. */}
 return domain?`${domain}\\${name}`:name;
}

/**
 * Windows only. Adds one INFO row saying whether this run is elevated. A standard user also gets what only an
 * administrator can fix, as one request each in the INFO row's details, and the Docker engine fix names docker-users.
 * An administrator's filtered token (not elevated) is told to rerun setup elevated instead.
 */
export function windowsAdmin(system:AdminSystem,rows:Row[]):Row[]{
 if(system.platform!=='win32')return rows;
 let result:{ok:boolean;text?:string};
 try{result=system.run('whoami.exe',['/groups','/fo','csv','/nh']);}catch{return rows;}
 const {known,elevated,dockerUsers,administrator}=parseWhoami(result.ok?result.text??'':'');
 if(!known)return rows;
 const user=windowsAccount(system);
 const info=(note:string,details?:string[]):Row=>({name:'Windows account',ok:true,required:false,info:true,note,details});
 if(elevated)return [...rows,info(`${user} is elevated (administrator).`)];
 if(administrator)return [...rows,info(`${user} is an administrator, not elevated: rerun setup from an elevated terminal to fix the admin items yourself.`)];
 const failed=(name:string)=>rows.find(item=>item.name===name&&!item.ok&&(item.required||item.warning));
 const asks:string[]=[],engine=failed('Docker engine');
 let changed=rows;
 if(failed('Docker')||failed('Docker Compose'))
  asks.push(`Docker (bundled Temporal): ask IT to install Docker Desktop with Compose v2 and add ${user} to docker-users, then sign out and in.`);
 else if(engine&&!dockerUsers&&!system.env.DOCKER_HOST){
  asks.push(`Docker engine: ask IT to add ${user} to docker-users, then sign out and in.`);
  changed=rows.map(item=>item===engine?{...item,note:`Ask an administrator to add ${user} to the docker-users group, then sign out and in. ${item.note}`}:item);
 }
 if(asks.length)asks.push('Without Docker: choose an existing Temporal server in setup and run temporal server start-dev; setup can install the Temporal CLI for this account.');
 if(failed('Git and Windows long paths')?.note.includes('LongPathsEnabled'))
  asks.push(String.raw`Long paths: ask IT to set LongPathsEnabled to 1 (REG_DWORD) under HKLM\SYSTEM\CurrentControlSet\Control\FileSystem.`);
 if(failed('Git'))asks.push('Git: run the Git for Windows installer (git-scm.com/download/win) and choose "Only for me", which needs no administrator, or ask IT to install it.');
 if(failed('GitHub CLI'))asks.push('GitHub CLI: unzip the gh Windows zip from github.com/cli/cli/releases into a folder on your PATH, which needs no administrator, or ask IT to install it.');
 if(failed('Azure CLI'))asks.push('Azure CLI: unpack the azure-cli Windows zip (aka.ms/installazurecliwindowszipx64) into a folder and add its bin folder to your PATH, which needs no administrator, or ask IT to install it.');
 return [...changed,info(`${user} is a standard user (not elevated). ${asks.length?`${asks.length} item(s) need an administrator, listed below.`:'Nothing needs an administrator.'}`,asks)];
}

const yes=(reply:string)=>/^(y|yes)$/i.test(reply.trim());
interface Offer {dry?:boolean;yes?:boolean;/** Whether the caller can ask the owner. */ask?:boolean}

const account=(system:AdminSystem)=>system.platform==='win32'?'this Windows account':'your user';

/**
 * Linux: Herdr Core is one executable beside other programs in ~/.local/bin, so it is downloaded and verified in a
 * scratch folder and only that file is added. Nothing existing is replaced.
 */
export async function installLinuxHerdrCore(directory:string,env:NodeJS.ProcessEnv,
 download:(directory:string,env:NodeJS.ProcessEnv)=>Promise<string>):Promise<string>{
 const scratch=mkdtempSync(join(tmpdir(),'crucible-herdr-core-'));
 try{
  const unpacked=join(scratch,'core'),result=await download(unpacked,env),binary=join(directory,'herdr-core'),alias=join(directory,'hc');
  mkdirSync(directory,{recursive:true});
  // A link appears complete or not at all, and never replaces an existing file.
  const partial=join(directory,`.herdr-core-${randomUUID()}`);
  try{copyFileSync(join(unpacked,'hc'),partial);chmodSync(partial,0o755);linkSync(partial,binary);}
  finally{rmSync(partial,{force:true});}
  // Herdr's own installer also offers the short name.
  if(!lstatSync(alias,{throwIfNoEntry:false}))symlinkSync('herdr-core',alias);
  return result;
 }finally{rmSync(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}

/**
 * Setup and doctor --fix: when Herdr Core is missing at its default path, offer to install the pinned build for this
 * user, always the upstream.json pin (HERDR_CORE_VERSION only picks the test fixture). HERDR_CORE_PATH, --dry-run (which only says what it would do) and answers without --yes never install.
 */
export async function offerHerdrCore(system:AdminSystem,offer:Offer,
 deps:{path?:string;install?:(directory:string,env:NodeJS.ProcessEnv)=>Promise<string>}={}):Promise<void>{
 if(system.platform!=='win32'&&system.platform!=='linux'||system.env.HERDR_CORE_PATH)return;
 const path=deps.path??defaultHerdrCorePath(system.env);
 // A dry run probes no live tools (like setup's skipped probes), so only the default path is checked.
 if(existsSync(path)||!offer.dry&&system.run('hc',['--version']).ok)return;
 const fixture=await import('../agents/herdr-core-fixture.ts'),version=fixture.pinnedHerdrCore.version,directory=dirname(path);
 if(offer.dry)return system.print(`Would offer to install Herdr Core ${version} for ${account(system)} into ${directory}.`);
 if(!offer.yes&&!(offer.ask&&yes(await system.ask(`Install Herdr Core ${version} for ${account(system)} into ${directory}? [no]`).catch(()=>''))))return;
 try{system.print(`Herdr Core ${directory}: ${await (deps.install??(system.platform==='win32'?fixture.installHerdrCoreInto:
  (into:string,env:NodeJS.ProcessEnv)=>installLinuxHerdrCore(into,env,fixture.installHerdrCoreInto)))(directory,{...system.env,HERDR_CORE_VERSION:undefined})}`);}
 catch(error){system.print(`Herdr Core was not installed: ${(error as Error).message}`);}
}

/** %LOCALAPPDATA%\Programs\temporal-cli\temporal.exe; on Linux the same folder under the XDG data home. */
export const temporalCliPath=(env:NodeJS.ProcessEnv,platform:NodeJS.Platform=process.platform)=>
 join(env.LOCALAPPDATA??'','Programs','temporal-cli',platform==='win32'?'temporal.exe':'temporal');

/** Downloads the pinned Temporal CLI (upstream.json) and installs it at `exe`. */
async function installTemporalCli(exe:string):Promise<void>{
 const [{windowsTar},{downloadVerifiedAsset},{readUpstreamPins}]=await Promise.all([import('../memory/codebase-memory.ts'),import('../project/github-release.ts'),import('../platform/upstream-pins.ts')]);
 const windows=process.platform==='win32',binary=windows?'temporal.exe':'temporal';
 const {version,sha256}=readUpstreamPins().temporalCli;
 const asset=`temporal_cli_${version}_${windows?'windows':'linux'}_${process.arch==='arm64'?'arm64':'amd64'}.${windows?'zip':'tar.gz'}`;
 const scratch=mkdtempSync(join(tmpdir(),'crucible-temporal-cli-'));
 try{
  const archive=await downloadVerifiedAsset('https://github.com/temporalio/cli/releases',version,asset,scratch,120000);
  if(archive.sha256!==sha256[asset])throw Error(`${asset} SHA-256 ${archive.sha256} differs from the pinned ${sha256[asset]}`);
  const unpacked=join(scratch,'unpacked');
  mkdirSync(unpacked);
  execFileSync(windows?windowsTar():'tar',[windows?'-xf':'-xzf',archive.path,'-C',unpacked],{windowsHide:true,timeout:120000});
  const reported=execFileSync(join(unpacked,binary),['--version'],{encoding:'utf8',windowsHide:true,timeout:15000});
  if(!reported.includes(version))throw Error(`temporal does not report ${version}`);
  mkdirSync(dirname(exe),{recursive:true});
  copyFileSync(join(unpacked,binary),exe+'.tmp');
  if(!windows)chmodSync(exe+'.tmp',0o755);
  renameSync(exe+'.tmp',exe);
  writeFileSync(join(dirname(exe),'installed.json'),JSON.stringify({version,archiveSha256:archive.sha256}));
 }finally{rmSync(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}

/**
 * The no-Docker route: Q3 is an existing server on this machine and nothing answers. Offers the pinned Temporal CLI for this
 * user and prints the command that starts the dev server on the chosen port with its database under the state.
 * Nothing is registered to start it.
 */
export async function offerTemporalCli(system:AdminSystem,settings:{address:string;namespace:string},state:string,offer:Offer,
 install:(exe:string)=>Promise<void>=installTemporalCli):Promise<void>{
 const port=/^127\.0\.0\.1:(\d+)$/.exec(temporalAddressKey(settings.address))?.[1];
 if(system.platform!=='win32'&&system.platform!=='linux'||!port)return;
 const exe=temporalCliPath(system.env,system.platform),installed=existsSync(exe);
 const start=`"${exe}" server start-dev --port ${port} --namespace ${settings.namespace} --db-filename "${join(state,'temporal-dev.db')}"`;
 if(!installed){
  const version=(await import('../platform/upstream-pins.ts')).readUpstreamPins().temporalCli.version;
  if(offer.dry)return system.print(`Would offer to install Temporal CLI ${version} for ${account(system)} into ${dirname(exe)}.`);
  if(!offer.yes&&!(offer.ask&&yes(await system.ask(`Install Temporal CLI ${version} for ${account(system)} into ${dirname(exe)}? [no]`).catch(()=>''))))return;
  try{await install(exe);}
  catch(error){return system.print(`Temporal CLI was not installed: ${(error as Error).message}`);}
 }
 system.print(`Nothing answers at ${settings.address}. Start the Temporal dev server in its own terminal, keep it open, then rerun this command:\n${start}`);
}
