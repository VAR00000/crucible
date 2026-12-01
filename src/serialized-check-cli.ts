import {spawn} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {readProcessIdentity,windowsJobExecutable} from './windows-job.ts';
import {checkWorkspaceKey} from './serialized-check.ts';
import {windowsExecutablePath} from './windows-command.ts';

if(process.platform!=='win32')throw Error('Serialized project checks require native Windows containment');
const supplied=process.argv.slice(2);
const exclusive=supplied[0]?.startsWith('--exclusive=')?supplied.shift()!.slice('--exclusive='.length):undefined;
const [workspace,executable,...args]=supplied;
if(!workspace||!executable)throw Error('Serialized check needs its assigned workspace and executable');
const cwd=realpathSync.native(workspace);
if(exclusive&&!/^[a-f0-9]{64}$/.test(exclusive))throw Error('Invalid exclusive check key');
// The native check holds an exclusive check itself, inside its contained job, so killing this wrapper cannot release it early.
// The contained launcher starts the command with CreateProcess, which finds only .exe for a bare name;
// resolve it the way a shell would, so a configured `npm` runs npm.cmd.
const launched=windowsExecutablePath(executable,cwd)??executable;
const child=spawn(windowsJobExecutable(),['check',checkWorkspaceKey(cwd),cwd,launched,...args],{cwd,windowsHide:true,stdio:'inherit',
  ...(exclusive?{env:{...process.env,HERDR_FACTORY_EXCLUSIVE_CHECK:exclusive,HERDR_FACTORY_EXCLUSIVE_OWNER:`${process.pid}|${readProcessIdentity(process.pid)}`}}:{})});
child.on('error',error=>{process.stderr.write('Serialized check unavailable: '+error.message+'\n');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code??1;});
