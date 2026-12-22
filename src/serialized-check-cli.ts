import {spawn} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {readProcessIdentity,withWindowsJobExecutable} from './platform/windows-job.ts';
import {checkWorkspaceKey} from './checks/serialized-check.ts';
import {commandLaunch,windowsExecutablePath} from './platform/windows-command.ts';
import {observeSharedCheck} from './runtime/shared-check.ts';
import {projectGitEnvironment} from './platform/project-git-environment.ts';

if(process.platform!=='win32'&&process.platform!=='linux')throw Error('Serialized project checks require native Windows or Linux containment');
const supplied=process.argv.slice(2);
const resource=/^--(exclusive|shared|observe)=([a-f0-9]{64})$/.exec(supplied[0]??'');
if(resource)supplied.shift();
const mode=resource?.[1],key=resource?.[2];
const [workspace,executable,...args]=supplied;
if(!workspace||!executable)throw Error('Serialized check needs its assigned workspace and executable');
const cwd=realpathSync.native(workspace);
const env=projectGitEnvironment();
let finish:ReturnType<typeof observeSharedCheck>|undefined;
let child;
if(mode==='observe'){
  // The native launcher sets the owner only after it acquires the locks and contains this process.
  const [job,pid,identity]=(process.env.HERDR_FACTORY_CHECK_OWNER??'').split('|');
  if(!job||!pid||!identity)throw Error('Shared project check needs its contained owner');
  const launch=commandLaunch(windowsExecutablePath(executable,cwd)??executable,args,cwd);
  finish=observeSharedCheck(key!,{pid:Number(pid),identity,job});
  child=spawn(launch.executable,launch.args,{cwd,env,windowsHide:true,stdio:'inherit',windowsVerbatimArguments:launch.windowsVerbatimArguments});
}else{
  // Run the observer inside the native locks. Unnamed focused checks keep their workspace-only command path.
  const command=key?[process.execPath,process.argv[1]!,`--observe=${key}`,cwd,executable,...args]:[windowsExecutablePath(executable,cwd)??executable,...args];
  if(mode==='exclusive')Object.assign(env,{HERDR_FACTORY_EXCLUSIVE_CHECK:key,HERDR_FACTORY_EXCLUSIVE_OWNER:`${process.pid}|${readProcessIdentity(process.pid)}`});
  child=withWindowsJobExecutable(path=>spawn(path,['check',checkWorkspaceKey(cwd),cwd,...command],{cwd,env,windowsHide:true,stdio:'inherit'}));
}
child.once('close',()=>{
  try{finish?.(false);}catch{/* The next run reconciles a stale owner once the job exits. */}
});
child.on('error',error=>{process.stderr.write('Serialized check unavailable: '+error.message+'\n');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code??1;});
