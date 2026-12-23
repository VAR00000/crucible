import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {releaseRepository} from '../src/work/repository-release.ts';

test('a repository bound to another state names it and the release command, and release frees an idle binding only',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-release-')),repo=join(root,'repo'),first=join(root,'state-a'),second=join(root,'state-b');
  mkdirSync(repo);mkdirSync(first);mkdirSync(second);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const project={id:'p',repo,target:'main',checks:[]};
  const a=new FactoryStore(join(first,'factory.sqlite')),b=new FactoryStore(join(second,'factory.sqlite'));
  try{
    ensureTemporalRoute(a,project);
    assert.ok(a.temporalRouteForRepository(repo));
    assert.throws(()=>ensureTemporalRoute(b,project),(error:Error)=>{
      assert.ok(error.message.toLowerCase().includes(first.toLowerCase()),error.message);
      assert.match(error.message,/crucible release <project\.json> --state /);
      return true;
    });
    const foreign=await releaseRepository(b,project);
    assert.equal(foreign.released,false);assert.ok(foreign.reason.toLowerCase().includes(first.toLowerCase()),'Only the owning state can release');

    const intake=a.createIntake('p','Unfinished planning turn');
    const busy=await releaseRepository(a,project);
    assert.equal(busy.released,false);assert.match(busy.reason,/still has unfinished work/);
    a.updateIntake(intake.id,intake.revision,{pending:false});

    const released=await releaseRepository(a,project);
    assert.equal(released.released,true);assert.equal(released.reason.toLowerCase(),`Released ${repo} from ${first}.`.toLowerCase());
    assert.equal(a.temporalRouteForRepository(repo),undefined);
    ensureTemporalRoute(b,project);
    assert.ok(b.temporalRouteForRepository(repo),'Another state can route the released repository');
    const again=await releaseRepository(a,project);assert.equal(again.released,false);assert.ok(again.reason.toLowerCase().includes(second.toLowerCase()));
  }finally{a.close();b.close();}
});
