import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fallbackGitIdentity} from '../src/platform/git-identity.ts';

function repository(){
 const root=mkdtempSync(join(tmpdir(),'hf-git-identity-'));writeFileSync(join(root,'.gitconfig'),'[user]\n\tuseConfigOnly = true\n');
 execFileSync('git',['init','-q',join(root,'repo')],{windowsHide:true});
 // Isolate from the machine's real git configuration in both directions.
 const env:NodeJS.ProcessEnv={...process.env,HOME:root,XDG_CONFIG_HOME:root};
 for(const key of Object.keys(env))if(/^GIT_|^EMAIL$/i.test(key))delete env[key];
 return {cwd:join(root,'repo'),env};
}

test('a worker without any git identity receives a command-scoped Factory identity that can commit',()=>{
 const {cwd,env}=repository();
 const identity=fallbackGitIdentity(cwd,env);
 assert.deepEqual(identity,{GIT_AUTHOR_NAME:'Herdr Factory Developer',GIT_AUTHOR_EMAIL:'developer@herdr-factory.invalid',
  GIT_COMMITTER_NAME:'Herdr Factory Developer',GIT_COMMITTER_EMAIL:'developer@herdr-factory.invalid'});
 execFileSync('git',['commit','-q','--allow-empty','-m','candidate'],{cwd,env:{...env,...identity},windowsHide:true});
});

test('a configured identity is never overridden',()=>{
 const {cwd,env}=repository();
 execFileSync('git',['config','user.name','Real Person'],{cwd,env,windowsHide:true});
 execFileSync('git',['config','user.email','real@example.invalid'],{cwd,env,windowsHide:true});
 assert.deepEqual(fallbackGitIdentity(cwd,env),{});
});
