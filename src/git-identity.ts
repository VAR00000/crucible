import {spawnSync} from 'node:child_process';
import {projectGitEnvironment} from './project-git-environment.ts';

const missing=/identity unknown|unable to auto-detect email address|no (?:name|email) was given and auto-detection is disabled/i;

/**
 * Role workers must commit their candidate. When git has no author or committer identity configured, supply a
 * command-scoped Factory identity through the worker environment. A configured user identity always wins, and
 * nothing is written to git configuration.
 */
export function fallbackGitIdentity(cwd:string,environment:NodeJS.ProcessEnv=process.env):Record<string,string>{
 const supplied:Record<string,string>={};
 for(const role of ['AUTHOR','COMMITTER'] as const){
  const probe=spawnSync('git',['var',`GIT_${role}_IDENT`],{cwd,encoding:'utf8',windowsHide:true,env:projectGitEnvironment(environment,supplied)});
  if(probe.error)throw probe.error;
  if(probe.status===0)continue;
  if(!missing.test(probe.stderr??''))throw Error('Git identity lookup failed: '+(probe.stderr??'').trim());
  supplied[`GIT_${role}_NAME`]='Herdr Factory Developer';
  supplied[`GIT_${role}_EMAIL`]='developer@herdr-factory.invalid';
 }
 return supplied;
}
