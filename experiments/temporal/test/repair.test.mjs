import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,readdirSync,rmSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {setTimeout} from 'node:timers/promises';
import {Client} from '@temporalio/client';
import {defaultPayloadConverter} from '@temporalio/common';
import {NativeConnection,Worker} from '@temporalio/worker';
import {GitDelivery} from '../../../src/git.ts';
import {HerdrAdapter} from '../../../src/herdr.ts';
import {captureInstructions} from '../../../src/engineering-skills.ts';
import * as activities from '../activities.mjs';
import {service,factoryWorkflows} from './service.mjs';

import {repairCase} from './repair-case.mjs';

// Scenarios 1 to 10 of 30; the others run from the sibling files that import repair-case.mjs.
for(const mode of ["repair","source-rereview","still-broken-rereview","unrelated-rereview","bounded-repair-artifact","policy-repair","deadline-check-repair","deadline-environment-repair","deadline-delayed-recovery","changed-check-environment"])repairCase(mode);


for(const mode of ['missing','configured','conflict'])test('source reconciliation identity: '+mode,async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-reconcile-identity-')),repo=join(root,'repo'),cwd=join(root,'candidate');
  const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(root,'empty-config')};
  for(const key of Object.keys(env))if(/^GIT_(AUTHOR|COMMITTER)_|^EMAIL$|^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/.test(key))delete env[key];
  const git=(dir,...args)=>execFileSync('git',args,{cwd:dir,env,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
  try{
    mkdirSync(repo);git(repo,'init','-b','main');
    git(repo,'config','user.useConfigOnly','true');git(repo,'config','user.name','Fixture Author');git(repo,'config','user.email','fixture@example.invalid');
    writeFileSync(join(repo,'common'),'initial');git(repo,'add','.');git(repo,'commit','-m','baseline');
    git(repo,'worktree','add','-b','candidate',cwd);
    writeFileSync(join(repo,mode==='conflict'?'common':'target'),'target');git(repo,'add','.');git(repo,'commit','-m','target');
    const target=git(repo,'rev-parse','HEAD');
    writeFileSync(join(cwd,mode==='conflict'?'common':'candidate'),'candidate');git(cwd,'add','.');git(cwd,'commit','-m','candidate');
    const candidate=git(cwd,'rev-parse','HEAD');
    if(mode!=='configured'){git(repo,'config','--unset','user.name');git(repo,'config','--unset','user.email');}
    const config=git(repo,'config','--local','--list');
    if(mode==='missing'){
      const before=spawnSync('git',['merge','--no-edit','--',target],{cwd,env,encoding:'utf8',windowsHide:true});
      assert.notEqual(before.status,0);assert.match(before.stderr,/identity unknown|no email was given/i);
      assert.equal(git(cwd,'rev-parse','HEAD'),candidate);
    }
    const invocation=await activities.prepareSourceReconciliation({cwd,directory:join(root,'owner')},{repo},target,randomUUID());
    const run=()=>spawnSync(invocation.executable,invocation.args,{cwd:invocation.cwd,env,encoding:'utf8',windowsHide:true});
    const result=run();
    if(mode==='conflict'){
      assert.notEqual(result.status,0);assert.match(result.stdout,/CONFLICT/);assert.equal(git(cwd,'rev-parse','HEAD'),candidate);
    }else{
      assert.equal(result.status,0,result.stderr);
      // The outcome's commit is replayed onto the moved target: linear history with the candidate's change on top.
      assert.equal(git(cwd,'show','-s','--format=%P','HEAD'),target);
      assert.equal(git(cwd,'show','HEAD:candidate'),'candidate');
      assert.equal(git(cwd,'show','-s','--format=%cn <%ce>','HEAD'),mode==='missing'?'Herdr Factory <herdr-factory@localhost.invalid>':'Fixture Author <fixture@example.invalid>');
      const delivered=git(cwd,'rev-parse','HEAD');
      assert.equal(run().status,0);assert.equal(git(cwd,'rev-parse','HEAD'),delivered);
    }
    assert.equal(git(repo,'config','--local','--list'),config);
    assert.equal(git(repo,'rev-parse','HEAD'),target);
  }finally{rmSync(root,{recursive:true,force:true});}
});
