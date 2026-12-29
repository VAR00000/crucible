import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {exemptFixtureConsistency,fixtureStores} from './suite-consistency.ts';

for(const corrupt of [true,false])test(corrupt?'a corrupt watcher queue fails its owning test file':'the audit reads legacy watcher queues',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-audit-corrupt-'));
  if(corrupt)exemptFixtureConsistency(root,'The child audit verifies the deliberately corrupt queue.');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const fixture=join(root,'fixture.mjs');
  const guard=new URL('./require-harness.ts',import.meta.url).href;
  const preload=new URL('./suite-consistency-hook.ts',import.meta.url).href;
  writeFileSync(fixture,`
    import ${JSON.stringify(guard)};
    import {mkdirSync,writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    import {DatabaseSync} from 'node:sqlite';
    const watcher=join(process.env.TEMP,'watcher');
    mkdirSync(watcher);
    const path=join(watcher,'queue.sqlite');
    if(${corrupt})writeFileSync(path,'not a database');
    else {
      using db=new DatabaseSync(path);
      db.exec('CREATE TABLE watch_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    }
  `);
  const run=()=>execFileSync(process.execPath,['--import',preload,'--test',fixture],{
    env:{...process.env,TEMP:root,TMP:root,TMPDIR:root,NODE_TEST_CONTEXT:undefined},encoding:'utf8',stdio:'pipe',
  });
  if(!corrupt){run();return;}
  assert.throws(run,error=>{
    assert.equal((error as {status?:number}).status,1);
    const output=(error as {stdout:string}).stdout;
    assert.match(output,/audit failed: .*queue\.sqlite unreadable: file is not a database/);
    assert.match(output,/fixture\.mjs/);
    return true;
  });
});

test('the suite audits delivery drift in alternate Factory stores before file deletion',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-audit-stores-'));
  exemptFixtureConsistency(root,'The child audit verifies these deliberately unpublished deliveries.');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const fixture=join(root,'fixture.mjs');
  const preload=new URL('./suite-consistency-hook.ts',import.meta.url).href;
  const audit=new URL('./suite-consistency.ts',import.meta.url).href;
  const store=new URL('../src/store.ts',import.meta.url).href;
  writeFileSync(fixture,`
    import {mkdirSync,rmSync} from 'node:fs';
    import {execFileSync} from 'node:child_process';
    import {join} from 'node:path';
    import {FactoryStore} from ${JSON.stringify(store)};
    import {exemptFixtureConsistency} from ${JSON.stringify(audit)};
    const root=process.env.TEMP,repo=join(root,'repo');
    mkdirSync(repo);
    execFileSync('git',['init','-b','main'],{cwd:repo});
    execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
      'commit','--allow-empty','-m','Initial'],{cwd:repo});
    const makeStore=(state,name)=>{
      const path=join(state,name),store=new FactoryStore(path);
      store.registerProject({id:'fixture',repo,target:'main',checks:[]});
      const intake=store.createIntake('fixture','Deliver a change.');
      store.claimTicket({intake:intake.id,outcome:name,title:'Fixture delivery',
        settlement:{outcome:'Delivered',closed:true,commit:'a'.repeat(40),at:'2026-01-15T12:00:00Z'}});
      store.close();
      return path;
    };
    const mixed=join(root,'mixed'),exempt=join(mixed,'exempt');
    mkdirSync(exempt,{recursive:true});
    exemptFixtureConsistency(exempt,'This fixture deliberately records a delivery without publishing it.');
    rmSync(makeStore(exempt,'exempt-file.sqlite'));
    makeStore(exempt,'exempt-directory.sqlite');
    makeStore(mixed,'mixed.sqlite');
    rmSync(mixed,{recursive:true});
    makeStore(root,'retained.sqlite');
    for(const name of ['state.sqlite','reports.sqlite','alternate.db']){
      rmSync(makeStore(root,name));
    }
  `);
  assert.throws(()=>execFileSync(process.execPath,['--import',preload,'--test',fixture],{
    env:{...process.env,TEMP:root,TMP:root,TMPDIR:root,NODE_TEST_CONTEXT:undefined},encoding:'utf8',stdio:'pipe',
  }),error=>typeof error==='object'&&error!==null&&'stdout' in error&&
    ['state.sqlite','reports.sqlite','alternate.db','mixed.sqlite','retained.sqlite']
      .every(name=>String(error.stdout).includes('Delivery '+name+' for goal'))&&
    !String(error.stdout).includes('Delivery exempt-'));
});

for(const unlockDuringCleanup of [true,false]){
  test(`the suite audits retained stores ${unlockDuringCleanup?'after cleanup':'with a bounded lock failure'}`,t=>{
    const root=mkdtempSync(join(tmpdir(),'hf-audit-lock-'));
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    const fixture=join(root,'fixture.mjs');
    const guard=new URL('./require-harness.ts',import.meta.url).href;
    const preload=new URL('./suite-consistency-hook.ts',import.meta.url).href;
    const store=new URL('../src/store.ts',import.meta.url).href;
    writeFileSync(fixture,`
      import ${JSON.stringify(guard)};
      import {after,test} from 'node:test';
      import {join} from 'node:path';
      import {DatabaseSync} from 'node:sqlite';
      import {setImmediate} from 'node:timers/promises';
      import {FactoryStore} from ${JSON.stringify(store)};
      const path=join(process.env.TEMP,'locked.sqlite');
      new FactoryStore(path).close();
      const database=new DatabaseSync(path);
      database.exec('PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE');
      const started=Promise.withResolvers(),release=Promise.withResolvers();
      test('fixture',async()=>{started.resolve();await release.promise;});
      await started.promise;
      after(async()=>{
        await setImmediate();
        if(${unlockDuringCleanup})database.close();
        console.log('fixture cleanup ran');
      });
      release.resolve();
    `);
    const run=()=>execFileSync(process.execPath,['--import',preload,'--test',fixture],{
      env:{...process.env,TEMP:root,TMP:root,TMPDIR:root,NODE_TEST_CONTEXT:undefined},encoding:'utf8',stdio:'pipe',timeout:10_000,
    });
    if(unlockDuringCleanup){
      assert.match(run(),/fixture cleanup ran/);
      using database=new DatabaseSync(join(root,'locked.sqlite'),{readOnly:true});
      assert.equal(database.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
      return;
    }
    assert.throws(run,error=>{
      assert.equal((error as {status?:number}).status,1);
      const output=(error as {stdout?:string}).stdout??'';
      assert.match(output,/fixture cleanup ran/);
      assert.match(output,/audit skipped: .*locked\.sqlite locked/);
      return true;
    });
  });
}

test('the audit passes over a scratch folder that another test file removes meanwhile (#1165)',t=>{
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-audit-gone-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const folders=['first','second'].map(name=>join(root,name));
  for(const folder of folders){
    mkdirSync(folder);
    writeFileSync(join(folder,'store.db'),'');
  }
  const found:string[]=[];
  for(const {path} of fixtureStores(root)){
    found.push(path);
    // The listing of the root still names the other folder.
    for(const folder of folders)if(folder!==dirname(path))rmSync(folder,{recursive:true});
  }
  assert.equal(found.length,1);
});

test('the audit leaves out the profile of a browser that another test file runs',t=>{
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-audit-browser-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const profile=join(root,'playwright_chromiumdev_profile-abc123','Default');
  mkdirSync(profile,{recursive:true});
  for(const folder of [profile,root])writeFileSync(join(folder,'observer.db'),'');
  assert.deepEqual([...fixtureStores(root)].map(store=>store.path),[join(root,'observer.db')]);
});

test('a finding still counts when the audit then runs out of time (#1329)',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-audit-slow-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const fixture=join(root,'fixture.mjs');
  const guard=new URL('./require-harness.ts',import.meta.url).href;
  const preload=new URL('./suite-consistency-hook.ts',import.meta.url).href;
  // Each locked store is a finding, and takes the audit a quarter of a second.
  writeFileSync(fixture,`
    import ${JSON.stringify(guard)};
    import {join} from 'node:path';
    import {DatabaseSync} from 'node:sqlite';
    globalThis.held=Array.from({length:60},(_,n)=>{
      const database=new DatabaseSync(join(process.env.TEMP,'locked-'+n+'.sqlite'));
      database.exec('CREATE TABLE a(b); BEGIN EXCLUSIVE');
      return database;
    });
  `);
  assert.throws(()=>execFileSync(process.execPath,['--import',preload,'--test',fixture],{
    env:{...process.env,TEMP:root,TMP:root,TMPDIR:root,NODE_TEST_CONTEXT:undefined,CRUCIBLE_TEST_AUDIT_MS:'6000'},
    encoding:'utf8',stdio:'pipe',
  }),error=>{
    const output=(error as {stdout?:string}).stdout??'';
    assert.match(output,/ERR_FIXTURE_CONSISTENCY/);
    assert.match(output,/audit skipped: .*locked-\d+\.sqlite locked/);
    assert.match(output,/ETIMEDOUT/);
    assert.doesNotMatch(output,/ERR_FIXTURE_AUDIT_UNFINISHED/);
    return true;
  });
});
