import {spawnSync} from 'node:child_process';
import {win32} from 'node:path';
import {findHelperExecutable,pathExecutables} from './helper-executable.ts';
import {projectGitEnvironment} from './project-git-environment.ts';

const fileSystemKey=String.raw`HKLM\SYSTEM\CurrentControlSet\Control\FileSystem`;

function readExecutable(executable:string,args:string[],env?:NodeJS.ProcessEnv):string|undefined{
 if(!win32.isAbsolute(executable))return;
 const result=spawnSync(executable,args,{env,encoding:'utf8',windowsHide:true,timeout:2_000});
 return result.status===0?result.stdout:undefined;
}

const registry=()=>win32.join(process.env.SystemRoot??String.raw`C:\Windows`,'System32','reg.exe');

function* windowsGitCandidates() {
 const {ProgramW6432,ProgramFiles,LOCALAPPDATA}=process.env;
 for(const directory of [ProgramW6432,ProgramFiles,process.env['ProgramFiles(x86)'],LOCALAPPDATA&&win32.join(LOCALAPPDATA,'Programs')]){
  if(directory)yield win32.join(directory,'Git','cmd','git.exe');
 }
 for(const hive of ['HKCU','HKLM']){
  const entry=readExecutable(registry(),['query',hive+'\\SOFTWARE\\GitForWindows','/v','InstallPath']);
  const directory=/^\s*InstallPath\s+REG_SZ\s+(.+)$/im.exec(entry??'')?.[1]?.trim();
  if(directory)yield win32.join(directory,'cmd','git.exe');
 }
 yield* pathExecutables('git.exe',process.env.PATH,true);
}

/** Prefer Git for Windows and pass an absolute executable to commands that run in a project. */
export function installedGit(...projects:string[]):string {
 const windows=process.platform==='win32';
 const candidates=windows?windowsGitCandidates():pathExecutables('git',process.env.PATH);
 const file=findHelperExecutable(candidates,{outside:projects,excludeCheckouts:true});
 if(file)return file;
 throw Error(windows?'Could not find Git for Windows in its installation directories, registry or PATH outside the project and working directory.' :
  'Could not find Git on PATH outside the project and working directory.');
}

function readSetting(command:string,args:string[]):string|undefined{
 try{return command==='reg.exe'?readExecutable(registry(),args):readExecutable(installedGit(),args,projectGitEnvironment());}catch{return;}
}

export function windowsLongPathWarning(platform=process.platform,read=readSetting):string|undefined{
 if(platform!=='win32')return;
 const registry=read('reg.exe',['query',fileSystemKey,'/v','LongPathsEnabled']);
 const git=read('git',['config','--show-scope','--type=bool','--get','core.longpaths']);
 const fixes:string[]=[];
 if(!/^\s*LongPathsEnabled\s+REG_DWORD\s+0x0*1\s*$/im.test(registry??'')){
  fixes.push(`Run reg add ${fileSystemKey} /v LongPathsEnabled /t REG_DWORD /d 1 /f in an elevated shell.`);
 }
 const [scope,value]=git?.trim().split(/\s+/)??[];
 if(value!=='true'){
  if(scope==='command')fixes.push('Remove the core.longpaths command override.');
  const level=scope==='local'||scope==='worktree'?scope:'global';
  fixes.push(`Run git config --${level} core.longpaths true${level==='global'?'':' in this repository'}.`);
 }
 if(fixes.length)return `Windows long paths are disabled or could not be verified. ${fixes.join(' ')}`;
}
