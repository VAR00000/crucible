import {spawnSync} from 'node:child_process';
import {win32} from 'node:path';

const fileSystemKey=String.raw`HKLM\SYSTEM\CurrentControlSet\Control\FileSystem`;

function readSetting(command:string,args:string[]):string|undefined{
 const executable=command==='reg.exe'?win32.join(process.env.SystemRoot??String.raw`C:\Windows`,'System32',command):command;
 const result=spawnSync(executable,args,{encoding:'utf8',windowsHide:true,timeout:2_000});
 return result.status===0?result.stdout:undefined;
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
