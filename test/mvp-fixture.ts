import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import type {AgentCommand} from '../src/agents/role-command.ts';
import type {Job} from '../src/store.ts';

const preload=fileURLToPath(new URL('./mvp-fixture-preload.cjs',import.meta.url));
type Command=ReturnType<AgentCommand>;

/** Explicit opt-in for legacy scripted Node verifiers, never native/model work. */
export function fixtureMvpCommand(role:'developer'|'verifier',job:Job,command:Command):Command{
  if(role!=='verifier')return command;
  if(command.nativeCopilot||command.backend||command.backendCommand
    ||realpathSync.native(command.executable).toLowerCase()!==realpathSync.native(process.execPath).toLowerCase())
    throw Error('Fixture MVP adapter requires an explicitly selected model-free Node verifier');
  const binding={candidate:job.candidate,base:job.workspace?.base,briefRevision:job.briefRevision??1,
    policyHash:job.verificationPolicy??''};
  if(!binding.candidate||!binding.base||(!binding.policyHash&&job.effect!=='result'))throw Error('Fixture verifier has no captured review binding');
  return {...command,args:['--require',preload,...command.args,JSON.stringify({fixtureMvpBinding:binding})]};
}
