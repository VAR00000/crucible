import './require-harness.ts';
import assert from 'node:assert/strict';
import fs,{closeSync,copyFileSync,existsSync,fstatSync,lstatSync,mkdirSync,openSync,readdirSync,readFileSync,writeFileSync,writeSync,type PathLike} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {copyLegacyWatchQueue,WatchQueue} from '../src/superagent/watch-queue.ts';
import {prepareHookRegistration} from '../src/superagent/watch-security.ts';
import {assertProtectedWatcher,database,hold,now,readWatchAcl,readWatchAcls,sandboxGroup,snapshot,watchAcl,watchCli,watchHookState,watchState as state} from './watch-fixtures.ts';

test('legacy conversion ignores views and reads only tables with the expected columns',t=>{
  const directory=state(t),source=join(directory,'legacy.sqlite'),target=database(directory);
  mkdirSync(join(directory,'watcher'));
  const legacy=new DatabaseSync(source);
  try {
    legacy.exec(`
      CREATE VIEW pragma_table_list AS
        SELECT 'watch_registrations' AS name, 'legacy' AS schema, 'table' AS type;
      CREATE VIEW watch_registrations(name,token,document,created,cursor,progress_cursor,head,attempts,retry_at,lease,lease_until) AS
        SELECT 'from-view','fixture','{"name":"from-view","events":["banner"],"wake":{"method":"wait"}}',
          '2026-01-01T00:00:00.000Z',0,0,0,0,0,NULL,0;
      CREATE TABLE watch_events (seq INTEGER PRIMARY KEY, id TEXT, kind TEXT, project TEXT, goal TEXT, hold TEXT, body TEXT);
      INSERT INTO watch_events VALUES (1,'from-table','needs-owner',NULL,NULL,NULL,
        '{"id":"from-table","kind":"needs-owner","time":"2026-01-01T00:00:00.000Z","project":null,"goal":null,"ticket":null,"reason":"Fixture."}');
      CREATE TABLE watch_seen (key TEXT PRIMARY KEY);
      INSERT INTO watch_seen VALUES ('from-table');
      CREATE TABLE watch_open_holds (key TEXT, seq INTEGER, extra TEXT);
      INSERT INTO watch_open_holds VALUES ('unexpected-columns',1,'fixture');
    `);
  } finally {legacy.close();}

  copyLegacyWatchQueue(source,target);
  const db=new DatabaseSync(target,{readOnly:true});
  try {
    assert.deepEqual(db.prepare('SELECT name FROM watch_registrations').all(),[]);
    assert.equal(db.prepare('SELECT replay_only FROM watch_events').get()?.replay_only,0);
    assert.equal(db.prepare('SELECT key FROM watch_seen').get()?.key,'from-table');
    assert.deepEqual(db.prepare('SELECT key FROM watch_open_holds').all(),[]);
  } finally {db.close();}
});

test('legacy conversion skips invalid values and copies only validated watcher data',t=>{
  const directory=state(t),source=database(directory),target=join(directory,'converted','queue.sqlite');
  mkdirSync(join(directory,'converted'));
  const queue=new WatchQueue(directory);
  try {
    queue.register({name:'reader',events:['needs-owner']});
    queue.observe(snapshot([hold('H1')]));
  } finally {queue.close();}
  const legacy=new DatabaseSync(source);
  try {
    const insert=legacy.prepare('INSERT INTO watch_registrations(name,token,document,created,cursor,progress_cursor) VALUES (?,?,?,?,?,0)');
    const wait={events:['needs-owner'],wake:{method:'wait',command:{line:'fixture only'}}};
    legacy.prepare('UPDATE watch_registrations SET document=? WHERE name=?').run(JSON.stringify({name:'reader',...wait}),'reader');
    insert.run('bad-token',Buffer.from('fixture'),JSON.stringify({name:'bad-token',...wait}),now(),0);
    insert.run('bad-cursor','fixture',JSON.stringify({name:'bad-cursor',...wait}),now(),9223372036854775807n);
    insert.run('bad-events','fixture',JSON.stringify({name:'bad-events',...wait,events:['made-up']}),now(),0);
    insert.run('long-filter','fixture',JSON.stringify({name:'long-filter',...wait,goal:'x'.repeat(5000)}),now(),0);
    legacy.exec(`
      INSERT INTO watch_events(seq,id,kind,body)
        SELECT 2,'bad-kind','made-up',json_set(body,'$.id','bad-kind','$.kind','made-up') FROM watch_events WHERE seq=1;
      INSERT INTO watch_seen VALUES ('rejected-event',2);
      UPDATE watch_checkpoint SET document=json_set(document,'$.edges',json('[[]]'));
    `);
    legacy.prepare("UPDATE watch_meta SET value=? WHERE key='tail'").run(5);
  } finally {legacy.close();}

  const report=copyLegacyWatchQueue(source,target);
  assert.equal(report.skipped,7);
  const db=new DatabaseSync(target,{readOnly:true});
  try {
    const rows=db.prepare('SELECT document FROM watch_registrations').all();
    assert.deepEqual(rows.map(row=>JSON.parse(String(row.document))),[{name:'reader',events:['needs-owner','escalation'],wake:{method:'wait'}}]);
    assert.deepEqual(db.prepare('SELECT seq FROM watch_events').all().map(row=>row.seq),[1]);
    assert.equal(db.prepare("SELECT value FROM watch_meta WHERE key='tail'").get()?.value,'5');
    assert.equal(db.prepare("SELECT key FROM watch_seen WHERE key='rejected-event'").get(),undefined);
    assert.equal(db.prepare('SELECT document FROM watch_checkpoint').get(),undefined);
  } finally {db.close();}
});

test('Windows conversion warns before consent and keeps waits, unread events and acknowledgements',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const root=watchHookState(t);
  if(!root)return;
  const directory=join(root,'state'),watcher=join(directory,'watcher');
  watchAcl(root,{reset:'windows',grant:'Modify',inherit:'children'});
  mkdirSync(watcher,{recursive:true});
  const queue=new WatchQueue(directory);
  try {
    queue.register({name:'reader'});
    queue.register({name:'acknowledged'});
    queue.observe(snapshot([hold('H1')]));
    assert.equal(queue.acknowledge('acknowledged','H1'),true);
  } finally {queue.close();}

  const db=new DatabaseSync(database(directory));
  try {
    const insert=db.prepare('INSERT INTO watch_registrations(name,token,document,created,cursor,progress_cursor) VALUES (?,?,?,?,0,0)');
    for (const [name,wake] of [
      ['planted-command',{method:'command',command:{line:'echo fixture-command-text'},cwd:directory}],
      ['old-webhook',{method:'webhook',url:'http://127.0.0.1:1/fixture-webhook-url',secretFile:'fixture-secret-path'}],
    ] as const) insert.run(name,name,JSON.stringify({name,events:['needs-owner'],wake}),now());
    db.exec("INSERT INTO watch_seen VALUES (X'00',NULL)");
  } finally {db.close();}

  const [beforeState,before,beforeFile]=readWatchAcls([directory,watcher,database(directory)]);
  assert.ok(before&&beforeFile);
  assert.equal(before.protected,false);
  assert.ok(before.rules.some(rule=>rule.sid===sandboxGroup&&rule.inherited));
  assert.ok(beforeFile.rules.some(rule=>rule.sid===sandboxGroup&&rule.inherited));
  const args=['--name','new-webhook','--webhook','http://127.0.0.1:1','--secret-file','secret'];
  const consent=(output:string)=>{
    assert.ok(output.includes(watcher),output);
    assert.match(output,/inheritance.*SYSTEM.*Administrators/i);
    assert.match(output,/remove.*command and webhook registrations/i);
    assert.match(output,/keep.*wait registrations.*unread events.*acknowledgements/i);
  };
  await assert.rejects(watchCli(directory,...args),error=>{
    const {stderr}=error as {stderr:string};
    consent(stderr);
    return stderr.includes('--yes');
  });
  assert.deepEqual(readWatchAcls([watcher,database(directory)]),[before,beforeFile]);
  const unchanged=new WatchQueue(directory);
  try {assert.deepEqual(unchanged.list().map(item=>item.name),['acknowledged','old-webhook','planted-command','reader']);}
  finally {unchanged.close();}

  const {stderr}=await watchCli(directory,...args,'--yes');
  consent(stderr);
  assert.match(stderr,/register.*again.*old-webhook.*planted-command/i);
  assert.match(stderr,/skipped 1 invalid legacy watcher row/i);
  assert.doesNotMatch(stderr,/fixture-command-text|fixture-webhook-url|fixture-secret-path/);
  const retired=readdirSync(directory).filter(name=>name.startsWith('watcher-old-'));
  assert.equal(retired.length,1);
  assert.ok(stderr.includes(join(directory,retired[0]!)));
  assertProtectedWatcher(directory);
  assert.deepEqual(readWatchAcl(directory),beforeState);
  const converted=new WatchQueue(directory);
  try {
    assert.deepEqual(converted.list().map(item=>item.name),['acknowledged','new-webhook','reader']);
    assert.equal((await converted.wait('reader',{timeoutMs:0}))?.kind,'needs-owner');
    assert.equal(await converted.wait('acknowledged',{timeoutMs:0}),undefined);
  } finally {converted.close();}
});

test('Windows conversion moves legacy backups to the state and preserves the retired watcher files',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const directory=watchHookState(t);
  if(!directory)return;
  const watcher=join(directory,'watcher');
  watchAcl(directory,{reset:'windows',grant:'Modify',inherit:'children'});
  mkdirSync(watcher);
  const queue=new WatchQueue(directory);
  try {queue.register({name:'reader'});} finally {queue.close();}
  const name='queue-before-2026-01-02T03-04-05.000Z-12345678.sqlite';
  copyFileSync(database(directory),join(watcher,name));
  writeFileSync(join(watcher,'owner-note.txt'),'keep this file');

  const converted=await prepareHookRegistration(directory,async()=>true,copyLegacyWatchQueue);
  const saved=join(directory,'backups',name);
  assert.ok(existsSync(saved),'the upgrade backup must survive in the state backups folder');
  assert.ok(converted.retired);
  const retired=join(converted.retired,'watcher');
  assert.equal(readFileSync(join(retired,'owner-note.txt'),'utf8'),'keep this file');
  assert.equal(existsSync(join(retired,name)),false);
  assert.deepEqual(readFileSync(saved),readFileSync(join(retired,'queue.sqlite')));
  const repeated=await prepareHookRegistration(directory,async()=>assert.fail('Queue already converted'),copyLegacyWatchQueue);
  assert.equal(repeated.retired,undefined);
  assert.deepEqual(readdirSync(join(directory,'backups')),[name]);
});

async function convertAtInstall(t:TestContext,directory:string,beforeInstall:()=>void) {
  const watcher=join(directory,'watcher');
  const rename=fs.renameSync;
  const seam=t.mock.method(fs,'renameSync',(from:PathLike,to:PathLike)=>{
    if(typeof from==='string'&&from.startsWith(join(directory,'watcher-new-'))&&to===watcher)beforeInstall();
    rename(from,to);
  });
  syncBuiltinESMExports();
  try {return await prepareHookRegistration(directory,async()=>true,copyLegacyWatchQueue);}
  finally {seam.mock.restore();syncBuiltinESMExports();}
}

function inheritedWatcher(t:TestContext) {
  const directory=watchHookState(t);
  if(!directory)return;
  watchAcl(directory,{reset:'windows',grant:'Modify',inherit:'children'});
  mkdirSync(join(directory,'watcher'));
  const queue=new WatchQueue(directory);
  try {queue.register({name:'reader'});} finally {queue.close();}
  return directory;
}

test('Windows conversion moves a late unprotected occupant aside and installs the protected queue',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const directory=inheritedWatcher(t);
  if(!directory)return;
  const watcher=join(directory,'watcher');
  let attempts=0;
  const {movedAside}=await convertAtInstall(t,directory,()=>{
    if(attempts++!==0)return;
    mkdirSync(watcher);
    writeFileSync(database(directory),'unprotected occupant');
  });
  assert.equal(attempts,2);
  assert.equal(movedAside?.length,1);
  assert.equal(readFileSync(join(movedAside![0]!,'queue.sqlite'),'utf8'),'unprotected occupant');
  assertProtectedWatcher(directory);
  const queue=new WatchQueue(directory);
  try {assert.deepEqual(queue.list().map(item=>item.name),['reader']);} finally {queue.close();}
});

test('Windows conversion leaves a late protected occupant alone and reports both preserved queues',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const directory=inheritedWatcher(t);
  if(!directory)return;
  const watcher=join(directory,'watcher');
  const oldQueue=lstatSync(database(directory),{bigint:true});
  await assert.rejects(convertAtInstall(t,directory,()=>{
    mkdirSync(watcher);
    watchAcl(watcher);
    writeFileSync(database(directory),'protected occupant');
  }),error=>{
    const names=readdirSync(directory);
    const staging=names.find(name=>name.startsWith('watcher-new-'));
    const retired=names.find(name=>name.startsWith('watcher-old-'));
    assert.ok(staging&&retired,String(error));
    const stagedQueue=join(directory,staging,'queue.sqlite'),retiredQueue=join(directory,retired,'watcher','queue.sqlite');
    assert.match(String(error),/watcher hooks are disabled/i);
    assert.ok(String(error).includes(stagedQueue),String(error));
    assert.ok(String(error).includes(join(directory,retired,'watcher')),String(error));
    assert.equal(lstatSync(retiredQueue,{bigint:true}).ino,oldQueue.ino);
    const db=new DatabaseSync(stagedQueue,{readOnly:true});
    try {assert.equal(db.prepare('SELECT name FROM watch_registrations').get()?.name,'reader');}
    finally {db.close();}
    return true;
  });
  assert.equal(readFileSync(database(directory),'utf8'),'protected occupant');
  // The cleanup audit reads recognized stores before removing the fixture directory.
  fs.renameSync(database(directory),join(watcher,'protected-occupant.txt'));
});

test('Windows conversion restores the original watcher when installation fails with the path free',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const directory=inheritedWatcher(t);
  if(!directory)return;
  const watcher=join(directory,'watcher');
  const oldQueue=lstatSync(database(directory),{bigint:true});
  let attempts=0;
  await assert.rejects(convertAtInstall(t,directory,()=>{
    if(attempts++!==0)throw Error('Fixture installation failure');
    mkdirSync(watcher);
    writeFileSync(database(directory),'unprotected occupant');
  }),error=>{
    assert.match(String(error),/old watcher folder was restored/i);
    assert.ok(String(error).includes(watcher),String(error));
    const retired=readdirSync(directory).find(name=>name.startsWith('watcher-old-'));
    assert.ok(retired,String(error));
    const entries=readdirSync(join(directory,retired));
    assert.equal(entries.length,1);
    const aside=join(directory,retired,entries[0]!);
    assert.ok(String(error).includes(aside),String(error));
    assert.equal(readFileSync(join(aside,'queue.sqlite'),'utf8'),'unprotected occupant');
    return true;
  });
  assert.equal(attempts,2);
  assert.equal(lstatSync(database(directory),{bigint:true}).ino,oldQueue.ino);
  assert.equal(readWatchAcl(watcher).protected,false);
});

test('a write handle on the inherited Windows queue cannot change the replacement',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const root=watchHookState(t);
  if(!root)return;
  const directory=join(root,'state');
  watchAcl(root,{reset:'windows',grant:'Modify',inherit:'children'});
  mkdirSync(join(directory,'watcher'),{recursive:true});
  new WatchQueue(directory).close();
  const file=database(directory),old=openSync(file,'r+');
  try {
    const identity=fstatSync(old,{bigint:true});
    await watchCli(directory,'--name','new-hook','--command','echo fixture','--yes');
    const replacement=lstatSync(file,{bigint:true});
    assert.notDeepEqual([replacement.dev,replacement.ino],[identity.dev,identity.ino]);
    writeSync(old,'old queue only',0,'utf8');
    const queue=new WatchQueue(directory);
    try {assert.deepEqual(queue.list().map(item=>item.name),['new-hook']);}
    finally {queue.close();}
  } finally {closeSync(old);}
});

test('a foreign Windows watcher folder is refused before SQLite creates a queue',t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const directory=watchHookState(t);
  if(!directory)return;
  const watcher=join(directory,'watcher');
  mkdirSync(watcher);
  watchAcl(watcher,{reset:'private',owner:sandboxGroup});
  assert.equal(readWatchAcl(watcher).owner,sandboxGroup);
  assert.throws(()=>new WatchQueue(directory).close(),error=>
    String(error).includes(watcher)&&String(error).includes(sandboxGroup)&&String(error).includes('outside the trusted accounts'));
  assert.equal(existsSync(database(directory)),false);
});

test('Windows conversion preserves a late subdirectory and reports the retired folder',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const directory=watchHookState(t);
  if(!directory)return;
  const watcher=join(directory,'watcher');
  watchAcl(directory,{reset:'windows',grant:'Modify',inherit:'children'});
  mkdirSync(watcher);
  new WatchQueue(directory).close();
  const {retired}=await prepareHookRegistration(directory,async()=>true,(source,target)=>{
    const report=copyLegacyWatchQueue(source,target);
    mkdirSync(join(watcher,'obsolete'));
    writeFileSync(join(watcher,'obsolete','keep'),'legacy file');
    return report;
  });
  assert.ok(retired);
  assert.ok(retired.startsWith(join(directory,'watcher-old-')));
  assert.equal(readFileSync(join(retired,'watcher','obsolete','keep'),'utf8'),'legacy file');
  assertProtectedWatcher(directory);
});
