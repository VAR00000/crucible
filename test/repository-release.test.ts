import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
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

test('the first two requests of a project can start at the same moment, and a start that never ends is named with the way out (#1122)',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-first-requests-')),repo=join(root,'repo'),state=join(root,'state');
  mkdirSync(repo);mkdirSync(state);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  const project={id:'p',repo,target:'main',checks:[]},file=join(state,'factory.sqlite');
  const first=new FactoryStore(file),second=new FactoryStore(file);
  // The first request acts between the second one's look at the route and its own fence.
  const meanwhile=(work:()=>void)=>{
    second.fenceDrainedRepository=(...args)=>{Reflect.deleteProperty(second,'fenceDrainedRepository');work();return second.fenceDrainedRepository(...args);};
  };
  try{
    meanwhile(()=>ensureTemporalRoute(first,project));
    ensureTemporalRoute(second,project);
    assert.deepEqual(second.temporalRouteForRepository(repo),first.temporalRouteForRepository(repo));
    assert.equal((await releaseRepository(first,project)).released,true);

    // The first request is between its two steps: the second one waits until the route is there.
    assert.deepEqual(first.fenceDrainedRepository(repo,'first'),[]);
    const select=spawn(process.execPath,['--input-type=module','-e',`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
      const store=new FactoryStore(${JSON.stringify(file)});
      process.stdout.write('ready');
      setTimeout(()=>{store.selectTemporalRoute(${JSON.stringify(repo)},'first');store.close();},500);`],{stdio:['ignore','pipe','inherit'],windowsHide:true});
    const ended=once(select,'exit');
    await once(select.stdout,'data');
    ensureTemporalRoute(second,project);
    assert.equal(second.temporalRouteForRepository(repo)?.attempt,'first');
    await ended;
    assert.equal((await releaseRepository(first,project)).released,true);

    // The first request was killed between its two steps.
    assert.deepEqual(first.fenceDrainedRepository(repo,'killed'),[]);
    assert.throws(()=>ensureTemporalRoute(second,project),/another request is starting this project\. Try again in a moment\. If no request is starting, free the repository with: crucible release <project\.json> --state /);
    assert.equal((await releaseRepository(first,project)).released,true);
    ensureTemporalRoute(second,project);
    assert.ok(second.temporalRouteForRepository(repo));
  }finally{first.close();second.close();}
});
