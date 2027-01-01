import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {launchFixtureSync} from './fixture-process.ts';

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));

test('a worker of this state cannot act as the owner on the command line; reading and another state stay open',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-worker-owner-')),state=join(root,'state'),other=join(root,'other'),worker=join(state,'invocations','w1');
  for(const path of [worker,other])mkdirSync(path,{recursive:true});
  const run=(directory:string,...args:string[])=>launchFixtureSync(process.execPath,[cli,...args,'--state',directory],{env:{...process.env,CRUCIBLE_WORKER_INVOCATION:worker}});
  const refused=/A Crucible worker cannot run this command/;
  for(const args of [['superagent','install','boss','--tool','claude','--keep-skill'],['superagent','permissions','boss','--grant','owner'],['discard','g1'],['pause']]){
    const result=run(state,...args);
    assert.equal(result.status,1,args.join(' '));
    assert.match(result.stderr,refused,args.join(' '));
  }
  // The environment names another state, and the repository leads to the worker's own.
  const repo=join(root,'repo');mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[]});store.close();
  writeFileSync(join(repo,'.git','herdr-factory-state.json'),JSON.stringify({state}));
  for(const args of [['discard','g1'],['setup','budget','--day','9']]){
    const elsewhere=launchFixtureSync(process.execPath,[cli,...args],{cwd:repo,env:{...process.env,CRUCIBLE_DEFAULT_STATE:other,CRUCIBLE_WORKER_INVOCATION:worker}});
    assert.match(elsewhere.stderr,refused,args.join(' '));
  }
  assert.doesNotMatch(run(state,'superagent','list').stderr,refused);
  assert.doesNotMatch(run(other,'discard','g1').stderr,refused);
});
