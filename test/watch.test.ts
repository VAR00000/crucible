import './require-harness.ts';
import {plannerAsks} from './planning-asks.ts';
import assert from 'node:assert/strict';
import childProcess,{execFile,type ExecException,type ExecFileOptionsWithStringEncoding,type ExecFileSyncOptionsWithStringEncoding} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs,{existsSync,linkSync,mkdirSync,readFileSync,statSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {processIdentity} from '../src/platform/process-identity.ts';
import {dashboardBanner,watchKinds,watchObservation,type WatchEvent} from '../src/superagent/watch-events.ts';
import {fixtureStates} from './dashboard-fixtures.ts';
import {copyLegacyWatchQueue,selectWatchItem,WatchQueue} from '../src/superagent/watch-queue.ts';
import {checkHookSecurity,checkWatchQueueLocation,inspectHookSecurity,prepareHookRegistration} from '../src/superagent/watch-security.ts';
import {WatchDelivery} from '../src/superagent/watch-delivery.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {useForeignPowerShellModules} from './fixture-foreign-powershell.ts';
import {administrators,assertProtectedWatcher,database,goal,hold,now,readWatchAcl,sandboxGroup,selectHookFixtureRoot,snapshot,up,watchAcl,watchCli,watchHookState,watchState as state} from './watch-fixtures.ts';
import {registerProject} from './superagent-fixture.ts';

/** Temporal went down a minute before, so the next observation tells it. */
const downSince=(queue:WatchQueue)=>queue.observe({...snapshot([],{...up,temporal:'down'}),time:new Date(Date.now()-61_000).toISOString()});

test('hook fixtures use the first private root in temp, LocalAppData, checkout order',()=>{
  const roots=['temp','local','checkout'] as const;
  for(const [chosen,expectedChecks] of [
    ['temp',['temp']],
    ['local',['temp','local']],
    ['checkout',['temp','local','checkout']],
    [undefined,['temp','local','checkout']],
  ] as const) {
    const checked:string[]=[];
    const root=selectHookFixtureRoot(...roots,candidate=>{
      checked.push(candidate);
      return candidate===chosen;
    });
    assert.equal(root,chosen);
    assert.deepEqual(checked,expectedChecks);
  }
  assert.equal(selectHookFixtureRoot('temp',undefined,'checkout',root=>root==='checkout'),'checkout');
});

test('legacy finished goals emit goal-ended without a needs-owner event for their last reply',()=>{
  const observation=snapshot(['COMPLETED','CANCELLED','TERMINATED','TIMED_OUT','blocked','final review','delivered'].map(id=>
    goal(id,'p',{status:['blocked','final review','delivered'].includes(id)?'COMPLETED':id,closedAt:now(),turns:[{end:now()}],
      ...plannerAsks('Which format?',{running:true}),
      ...(id==='blocked'?{outcomes:[{...goal(id,'p').outcomes[0]!,receipt:{status:'Blocked'}}]}:{}),
      ...(id==='delivered'?{outcomes:[{...goal(id,'p').outcomes[0]!,receipt:{status:'Delivered'}}]}:{}),
      ...(id==='final review'?{aggregatePassed:false}:{})})));
  assert.deepEqual(observation.candidates.filter(item=>item.event.kind==='goal-ended')
    .map(item=>[item.event.goal,item.event.state]).sort(),[
    ['COMPLETED','completed'],['CANCELLED','cancelled'],['TERMINATED','terminated'],['TIMED_OUT','timed-out'],
    ['blocked','blocked'],['final review','blocked'],['delivered','delivered'],
  ].sort());
  assert.ok(observation.candidates.every(item=>item.event.kind!=='needs-owner'));
});
const log=(state:string)=>readFileSync(join(state,'watcher.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
test('Windows watcher hook registration and delivery accept private ACLs with a foreign PSModulePath',
  {skip:process.platform!=='win32'&&'Requires Windows ACLs'},async t=>{
  const directory=watchHookState(t);
  if(!directory)return;
  const queue=new WatchQueue(directory);
  try {
    const foreign=useForeignPowerShellModules(t,state(t));
    queue.register({name:'command',wake:{method:'command',cwd:directory,command:{line:'echo private'}}});
    assert.equal(await queue.verifyHooks(),true);
    assert.equal(process.env.PSModulePath,foreign);
  } finally {queue.close();}
});

test('Windows watcher permission failures include the process error',
  {skip:process.platform!=='win32'&&'Requires Windows ACLs'},async t=>{
  const directory=state(t),run=childProcess.execFile;
  const sync=t.mock.method(childProcess,'execFileSync',()=>{
    throw Object.assign(Error('spawnSync powershell.exe ETIMEDOUT'),{code:'ETIMEDOUT',stdout:'',stderr:''});
  });
  const asynchronous=t.mock.method(childProcess,'execFile',(_path:string,_args:string[],options:ExecFileOptionsWithStringEncoding,
    callback:(error:ExecException|null,stdout:string,stderr:string)=>void)=>run(process.execPath,
    ['-e',"process.stderr.write('Fixture PowerShell startup failed.');process.exitCode=1;"],options,callback));
  syncBuiltinESMExports();
  try {
    assert.match(checkHookSecurity(directory)??'',/PowerShell timed out/i);
    assert.match(await inspectHookSecurity(directory)??'',/Fixture PowerShell startup failed/);
  } finally {sync.mock.restore();asynchronous.mock.restore();syncBuiltinESMExports();}
});

test('Windows hooks accept inherited single-owner ACLs through state and ancestor junctions',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs and junctions');
  const root=watchHookState(t);
  if(!root)return;
  // Use the ordinary LocalAppData inheritance shape observed on this machine, with its owner and service principals.
  watchAcl(root,{reset:'windows'});
  const directory=join(root,'state'),alias=join(root,'alias'),ancestor=join(root,'ancestor');
  mkdirSync(directory);
  watchAcl(directory,{grant:'FullControl',inherit:'file-template'});
  symlinkSync(directory,alias,'junction');
  symlinkSync(root,ancestor,'junction');
  const queue=new WatchQueue(directory);
  try {
    queue.register({name:'direct',wake:{method:'command',cwd:directory,command:{line:'echo direct'}}});
    for(const [name,path] of [['alias',alias],['ancestor',join(ancestor,'state')]] as const) {
      const linked=new WatchQueue(path);
      try {
        linked.register({name,wake:{method:'command',cwd:directory,command:{line:'echo hooked'}}});
        assert.equal(await linked.verifyHooks(),true);
      } finally {linked.close();}
    }
    for(const grant of ['DeleteSubdirectoriesAndFiles','ChangePermissions','TakeOwnership']) {
      watchAcl(directory,{reset:'private',grant});
      const linked=new WatchQueue(alias);
      try {
        assert.equal(await linked.verifyHooks(),false,grant);
        assert.throws(()=>linked.register({name:'refused',wake:{method:'command',cwd:directory,command:{line:'echo refused'}}}),
          error=>String(error).includes(directory)&&String(error).includes(sandboxGroup),grant);
      } finally {linked.close();}
    }
  } finally {queue.close();}
});

test('Windows hooks register and deliver with Administrators ownership and inherited state Modify',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const root=watchHookState(t);
  if(!root)return;
  const directory=join(root,'state');
  watchAcl(root,{reset:'windows',grant:'Modify',inherit:'children'});
  mkdirSync(directory);
  watchAcl(directory,{owner:administrators});
  const stateAcl=readWatchAcl(directory);
  assert.equal(stateAcl.owner,administrators);
  assert.ok(stateAcl.rules.some(rule=>rule.sid===sandboxGroup&&rule.inherited));
  new WatchQueue(directory).close();
  watchAcl(database(directory),{owner:administrators});
  assert.equal(readWatchAcl(database(directory)).owner,administrators);
  await watchCli(directory,'--name','command','--command',process.execPath,'--','-e',
    "const fs=require('node:fs');fs.writeFileSync('delivered.json',fs.readFileSync(0,'utf8'));");
  const queue=new WatchQueue(directory),delivery=new WatchDelivery(queue);
  try {
    assertProtectedWatcher(directory);
    queue.observe(snapshot([hold('H1')]));
    await delivery.pump();
    assert.equal(JSON.parse(readFileSync(join(directory,'delivered.json'),'utf8')).kind,'needs-owner');
  } finally {await delivery.stop();queue.close();}
});

test('Windows native watcher checks agree with the PowerShell rules on ownership, grants and hard links',t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const root=watchHookState(t);
  if(!root)return;
  const directory=join(root,'state'),db=database(directory);
  new WatchQueue(directory).close();
  const run=childProcess.execFileSync;
  let useNative=true,powerShellStarts=0;
  const seam=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    if(args[0]==='watch-acl'&&!useNative)throw Error('Use the PowerShell reference');
    if(options.env?.CRUCIBLE_WATCH_ACL_OPERATION)powerShellStarts++;
    return run(command,args,options);
  });
  syncBuiltinESMExports();
  const inspect=()=>{
    try {assert.equal(checkWatchQueueLocation(directory),fs.realpathSync.native(directory));}
    catch(error) {return (error as Error).message;}
  };
  const hooks=()=>checkHookSecurity(directory);
  const compare=(check:()=>string|undefined,refusal?:RegExp)=>{
    useNative=false;
    const expected=check();
    useNative=true;
    powerShellStarts=0;
    assert.equal(check(),expected);
    if(refusal)assert.match(expected??'',refusal);
    else {
      assert.equal(expected,undefined);
      assert.equal(powerShellStarts,0,'A trusted queue should use the native reader');
    }
  };
  try {
    watchAcl(db);
    compare(inspect);
    compare(hooks);
    watchAcl(db,{owner:administrators});
    compare(inspect);
    compare(hooks);

    watchAcl(root,{grant:'ChangePermissions',principal:'S-1-5-20'});
    compare(hooks,/S-1-5-20.*replacement access/i);
    watchAcl(root);
    watchAcl(db,{grant:'Modify'});
    compare(hooks,/S-1-5-32-545.*write access/i);
    watchAcl(db);

    const link=join(directory,'linked.sqlite');
    linkSync(db,link);
    compare(inspect,/multiple hard links/i);
    unlinkSync(link);
    compare(inspect);
  } finally {seam.mock.restore();syncBuiltinESMExports();}
});

test('Windows watcher hooks accept a cloud placeholder ancestor only when its ACL is safe',async t=>{
  if(process.platform!=='win32')return t.skip('Requires Windows ACLs');
  const root=watchHookState(t);
  if(!root)return;
  const directory=join(root,'state');
  watchAcl(root);
  mkdirSync(directory);
  new WatchQueue(directory).close();
  const run=childProcess.execFileSync,canonical=fs.realpathSync.native(directory),canonicalRoot=fs.realpathSync.native(root);
  let tag='9000001A',useNative=true,powerShellStarts=0;
  const seam=t.mock.method(childProcess,'execFileSync',(command:string,args:string[],options:ExecFileSyncOptionsWithStringEncoding)=>{
    if(args[0]==='watch-acl'){
      if(!useNative)throw Error('Use the PowerShell reference');
      const report=JSON.parse(run(command,args,options));
      const ancestor=report.Ancestors.find((item:{Path?:string}|null)=>item?.Path===canonicalRoot);
      assert.ok(ancestor);
      ancestor.Attributes|=0x400;
      ancestor.ReparseTag=parseInt(tag,16);
      return JSON.stringify(report);
    }
    if(!options.env?.CRUCIBLE_WATCH_ACL_OPERATION)return run(command,args,options);
    powerShellStarts++;
    const script=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
    const entry='try {\n  $script:aclPath = $dir';
    assert.ok(script.includes(entry));
    const rewritten=script.replace(entry,()=>String.raw`
function Get-Item([string]$LiteralPath, [switch]$Force) {
  $item = Microsoft.PowerShell.Management\Get-Item -LiteralPath $LiteralPath -Force:$Force
  if ($LiteralPath -eq $env:FIXTURE_PLACEHOLDER) {
    return [pscustomobject]@{Attributes=($item.Attributes -bor [IO.FileAttributes]::ReparsePoint); PSIsContainer=$item.PSIsContainer}
  }
  return $item
}
function Get-ReparseTag([string]$path) {
  if ($path -ne $env:FIXTURE_PLACEHOLDER) { throw "Unexpected reparse point '$path'." }
  return [Convert]::ToUInt32('${tag}', 16)
}
${entry}`);
    return run(command,[...args.slice(0,-1),Buffer.from(rewritten,'utf16le').toString('base64')],
      {...options,env:{...options.env,FIXTURE_PLACEHOLDER:root}});
  });
  syncBuiltinESMExports();
  try {
    const compare=()=>{
      useNative=false;
      const expected=checkHookSecurity(canonical);
      useNative=true;
      powerShellStarts=0;
      assert.equal(checkHookSecurity(canonical),expected);
      if(expected===undefined)assert.equal(powerShellStarts,0,'A trusted placeholder should use the native reader');
      return expected;
    };
    const prepare=()=>prepareHookRegistration(directory,async()=>assert.fail('Queue already has a private ACL'),copyLegacyWatchQueue);
    assert.equal((await prepare()).state,canonical);
    assert.equal(compare(),undefined);
    for(tag of ['A0000003','A000000C']){
      await assert.rejects(prepare(),error=>String(error).includes(root)&&/path-redirecting reparse point/i.test(String(error)));
      assert.match(compare()??'',/path-redirecting reparse point/i);
    }
    tag='9000001A';
    watchAcl(root,{grant:'FullControl'});
    await assert.rejects(prepare(),error=>String(error).includes(root)&&/replacement access/i.test(String(error)));
    assert.match(compare()??'',/replacement access/i);
  } finally {seam.mock.restore();syncBuiltinESMExports();}
});

test('shared watcher and queue permissions refuse hook registration and skip existing hooks once',async t=>{
  const directory=watchHookState(t);
  if(!directory)return;
  const queue=new WatchQueue(directory),delivery=new WatchDelivery(queue);
  const output=join(directory,'ran');
  const wake={method:'command' as const,cwd:directory,command:{executable:process.execPath,args:['-e',
    `require('node:fs').writeFileSync(${JSON.stringify(output)},'ran')`]}};
  try {
    queue.register({name:'command',wake});
    const watcher=join(directory,'watcher'),file=database(directory);
    const paths=[watcher,file];
    if(process.platform==='win32') {
      const extra=join(watcher,'extra');
      writeFileSync(extra,'fixture');
      paths.splice(1,0,extra);
    }
    for(const path of paths) {
      watchAcl(path,{grant:'Modify'});
      assert.throws(()=>queue.register({name:'refused',wake}),
        error=>String(error).includes(path)&&(process.platform!=='win32'||String(error).includes(sandboxGroup)));
      assert.equal(queue.hookWarning,undefined);
      if(path!==file)watchAcl(path);
    }
    queue.register({name:'reader'});
    queue.observe(snapshot([hold('H1')]));
    await delivery.pump();
    await delivery.pump();
    assert.equal(existsSync(output),false);
    assert.match(queue.hookWarning??'',/Watcher hooks are disabled/);
    assert.equal(log(directory).filter(row=>row.event==='hooks-disabled').length,1);
    assert.equal((await queue.wait('reader',{timeoutMs:0}))?.kind,'needs-owner');
  } finally {await delivery.stop();queue.close();}
});

test('a failed hold write leaves the hold unread while a newer open hold takes priority',async t=>{
  const directory=state(t),queue=new WatchQueue(directory),producer=new WatchQueue(directory);
  try {
    queue.register({name:'reader'});
    producer.observe(snapshot([hold('H1')]));
    let id:string|undefined;
    await assert.rejects(queue.wait('reader',{timeoutMs:0,write:event=>{
      id=event.id;
      producer.observe(snapshot([hold('H2')]));
      throw Error('output unavailable');
    }}),/output unavailable/);
    const next=await queue.wait('reader',{timeoutMs:0});
    assert.equal(next?.kind,'needs-owner');
    assert.notEqual(next?.id,id);
    const retry=await queue.wait('reader',{timeoutMs:0});
    assert.equal(retry?.id,id);
    assert.match(retry?.reason??'',/^Hold already resolved\./);
    assert.equal(await queue.wait('reader',{timeoutMs:0}),undefined);
  } finally {queue.close();producer.close();}
});

test('wait delivers an open hold before a backlog, then one latest banner and the goal ending',async t=>{
  const directory=state(t);
  let queue=new WatchQueue(directory);
  const wait=()=>queue.wait('reader',{timeoutMs:0});
  try {
    queue.register({name:'reader',events:[...watchKinds]});
    const observation=snapshot([hold('H1'),goal('other','p')]);
    queue.observe({...observation,candidates:[
      ...Array.from({length:200},(_,i)=>({key:'warning-'+i,event:{
        kind:'banner' as const,project:null,goal:null,ticket:null,reason:'The dashboard raised a warning.'
      }})),
      ...observation.candidates,
      {key:'progress-one',event:{kind:'progress',project:'p',goal:'other',ticket:null,reason:'First progress.'}},
      {key:'other-ended',event:{kind:'goal-ended',project:'p',goal:'other',ticket:null,reason:'Goal delivered.'}},
      {key:'progress-two',event:{kind:'progress',project:'p',goal:'other',ticket:null,reason:'Second progress.'}},
    ]});
    const {events}=queue.wakeEventsAfter(0);
    assert.equal(events.filter(event=>event.kind==='banner').length,200);
    assert.equal((await wait())?.kind,'needs-owner');
    queue.close();
    queue=new WatchQueue(directory);
    let failed:WatchEvent|undefined;
    await assert.rejects(queue.wait('reader',{timeoutMs:0,write:event=>{
      failed=event;
      throw Error('output unavailable');
    }}),/output unavailable/);
    const banner=await wait();
    assert.deepEqual(banner,failed);
    assert.equal(banner?.id,events.filter(event=>event.kind==='banner').at(-1)?.id);
    assert.equal(banner?.collapsed,200);
    assert.equal((await wait())?.kind,'goal-ended');
    assert.equal(await wait(),undefined);
    const progress:string[]=[];
    while(queue.progress('reader',event=>progress.push(event.reason))) {/* Drain progress independently. */}
    assert.deepEqual(progress,['First progress.','Second progress.']);
  } finally {queue.close();}
});

test('wait prioritizes escalations by the age of their open hold and honors per-watcher acknowledgement',async t=>{
  const directory=state(t),queue=new WatchQueue(directory);
  try {
    queue.register({name:'reader'});
    queue.register({name:'acknowledged'});
    downSince(queue);
    queue.observe(snapshot([hold('H1')],{...up,temporal:'down'}));
    const original=queue.wakeEventsAfter(0).events.find(event=>event.kind==='needs-owner')!;
    const observation=snapshot([hold('H1'),{...hold('H2'),id:'second'}]);
    queue.observe({...observation,candidates:[...observation.candidates,{key:'escalation',event:{
      kind:'escalation',project:'p',goal:'g',ticket:null,relatedEvent:original.id,reason:'Owner attention needed.'
    }}]});
    assert.equal(queue.acknowledge('acknowledged',original.id),true);
    const wait=(name:string)=>queue.wait(name,{timeoutMs:0});
    assert.equal((await wait('reader'))?.id,original.id);
    const escalation=await wait('reader');
    assert.equal(escalation?.relatedEvent,original.id);
    assert.equal(queue.superagents.snapshot().events.find(item=>item.event.id===escalation?.id)?.status,'pending');
    assert.equal((await wait('reader'))?.goal,'second');
    assert.equal((await wait('acknowledged'))?.goal,'second');
    assert.equal((await wait('acknowledged'))?.kind,'banner');
    assert.match((await wait('acknowledged'))?.reason??'',/already acknowledged/i);
    assert.equal(queue.superagents.snapshot().events.find(item=>item.event.id===escalation?.id)?.status,'handled');
    assert.equal((await wait('reader'))?.kind,'banner');
    assert.equal(await wait('reader'),undefined);
  } finally {queue.close();}
});

test('wait marks a resolved request and its escalation as already resolved for existing and late watchers',async t=>{
  const directory=state(t),queue=new WatchQueue(directory);
  try {
    queue.register({name:'reader'});
    queue.observe(snapshot([hold('H1')]));
    const original=queue.wakeEventsAfter(0).events[0]!;
    queue.register({name:'late'});
    const observation=snapshot([goal('g','p')]);
    queue.observe({...observation,candidates:[{key:'escalation',event:{
      kind:'escalation',project:'p',goal:'g',ticket:null,relatedEvent:original.id,reason:'Owner attention needed.'
    }}]});
    for(const name of ['reader','late']) {
      const request=await queue.wait(name,{timeoutMs:0});
      assert.equal(request?.id,original.id);
      assert.match(request?.reason??'',/already resolved/i);
      const escalation=await queue.wait(name,{timeoutMs:0});
      assert.equal(escalation?.kind,'escalation');
      assert.match(escalation?.reason??'',/already resolved/i);
    }
  } finally {queue.close();}
});

test('a reopened queue delivers a hold before a failed banner without losing the retry',async t=>{
  const directory=state(t);
  let queue=new WatchQueue(directory);
  try {
    queue.register({name:'reader'});
    downSince(queue);
    queue.observe(snapshot([goal('g','p')],{...up,temporal:'down'}));
    let failed:WatchEvent|undefined;
    await assert.rejects(queue.wait('reader',{timeoutMs:0,write:event=>{
      failed=event;
      throw Error('output unavailable');
    }}),/output unavailable/);
    assert.equal(failed?.kind,'banner');
    queue.close();
    const legacy=new DatabaseSync(database(directory));
    try {legacy.exec('ALTER TABLE watch_reads DROP COLUMN priority; ALTER TABLE watch_reads DROP COLUMN collapsed');}
    finally {legacy.close();}
    queue=new WatchQueue(directory);
    queue.observe(snapshot([hold('H1')]));
    assert.equal((await queue.wait('reader',{timeoutMs:0}))?.kind,'needs-owner');
    assert.deepEqual(await queue.wait('reader',{timeoutMs:0}),failed);
    assert.equal(await queue.wait('reader',{timeoutMs:0}),undefined);
  } finally {queue.close();}
});

test('retention keeps a resolved source for unread escalations and missing sources are resolved',async t=>{
  const directory=state(t),queue=new WatchQueue(directory),db=new DatabaseSync(database(directory));
  try {
    queue.register({name:'reader'});
    queue.register({name:'late'});
    const observation=snapshot([hold('H1')]);
    queue.observe({...observation,time:'2000-01-01T00:00:00.000Z'});
    const source=(await queue.wait('reader',{timeoutMs:0}))!;
    assert.equal((await queue.wait('late',{timeoutMs:0}))?.id,source.id);
    const resolved=snapshot([goal('g','p')]);
    queue.observe({...resolved,candidates:[{key:'escalation',event:{
      kind:'escalation',project:'p',goal:'g',ticket:null,relatedEvent:source.id,reason:'Owner attention needed.'
    }}]});
    assert.ok(db.prepare('SELECT 1 FROM watch_events WHERE id=?').get(source.id));
    const escalation=await queue.wait('reader',{timeoutMs:0});
    assert.match(escalation?.reason??'',/^Hold already resolved\./);
    db.prepare('DELETE FROM watch_events WHERE id=?').run(source.id);
    assert.deepEqual(await queue.wait('late',{timeoutMs:0}),escalation);
  } finally {db.close();queue.close();}
});

test('a live output lease excludes a competing wait and an expired lease permits retry',async t=>{
  const directory=state(t),queue=new WatchQueue(directory),other=new WatchQueue(directory);
  try {
    let clock=Date.now();
    t.mock.method(Date,'now',()=>clock);
    queue.register({name:'reader'});
    queue.observe(snapshot([hold('H1')]));
    let competing:ReturnType<WatchQueue['wait']>|undefined,retry:ReturnType<WatchQueue['wait']>|undefined;
    const first=queue.wait('reader',{timeoutMs:0,write:()=>{
      competing=other.wait('reader',{timeoutMs:0});
      clock+=30_001;
      retry=other.wait('reader',{timeoutMs:0});
    }});
    const claimed=await first;
    assert.equal(claimed?.kind,'needs-owner');
    assert.ok(competing,'the second wait started while the first was writing');
    assert.equal(await competing,undefined);
    assert.deepEqual(await retry,claimed);
    assert.equal(await queue.wait('reader',{timeoutMs:0}),undefined);
  } finally {other.close();queue.close();}
});

test('the SQL selector orders and classifies consumer feed items',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(`CREATE TABLE fixture(seq INTEGER PRIMARY KEY,kind TEXT,reason TEXT,hold INTEGER,status TEXT);
      INSERT INTO fixture VALUES
        (1,'banner','Repeat',NULL,'delivered'),
        (2,'banner','Repeat',NULL,'failed'),
        (3,'banner','Repeat',NULL,'pending'),
        (4,'escalation','Ordinary escalation',NULL,'pending'),
        (5,'idle','Idle',NULL,'pending'),
        (6,'needs-owner','Resolved',0,'pending'),
        (7,'needs-owner','Newer open hold',7,'pending'),
        (8,'escalation','Older open hold',6,'pending')`);
    const feed=`SELECT *,reason AS body,0 AS acknowledged,1 AS weight FROM fixture
      WHERE seq>$after AND status!='delivered'`;
    const open="SELECT seq FROM fixture WHERE hold>0";
    for(const [after,type,first,seq,count] of [
      [0,'open-hold',8,8,1],
      [0,'open-hold',7,7,1],
      [0,'collapsed-run',2,3,2],
      [3,'ordinary-event',4,4,1],
      [4,'ordinary-event',5,5,1],
      [5,'resolved-hold',6,6,1],
    ] as const){
      const selected=selectWatchItem(db,{feed,open,bindings:{$after:after}});
      assert.deepEqual([selected?.type,selected?.first,selected?.seq,selected?.count],[type,first,seq,count]);
      db.prepare("UPDATE fixture SET status='delivered' WHERE seq BETWEEN ? AND ?").run(first,seq);
    }
  }finally{db.close();}
});

test('an escalation whose source is a banner is ordinary in watcher feed order',async t=>{
  const queue=new WatchQueue(state(t));
  try{
    queue.register({name:'reader'});
    const observation=snapshot([]);
    queue.observe({...observation,candidates:[{key:'banner',event:{
      kind:'banner',project:null,goal:null,ticket:null,reason:'Warning',
    }}]});
    const source=queue.wakeEventsAfter(0).events[0]!;
    queue.observe({...observation,candidates:[{key:'escalation',event:{
      kind:'escalation',project:null,goal:null,ticket:null,reason:'Escalated warning',relatedEvent:source.id,
    }}]});
    assert.equal((await queue.wait('reader',{timeoutMs:0}))?.id,source.id);
    assert.equal((await queue.wait('reader',{timeoutMs:0}))?.reason,'Escalated warning');
  }finally{queue.close();}
});

test('listeners skip an older goal ending first observed after they register',async t=>{
  const queue=new WatchQueue(state(t),{autoOwnerWake:false});
  try{
    const start=Date.now();
    queue.installSuperagent({name:'existing',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('existing'),
      ...superagentDefaults,events:['goal-ended']},start-400_000);
    const sample=snapshot([]);
    queue.observe({...sample,time:new Date(start-399_000).toISOString()});
    t.mock.timers.enable({apis:['Date'],now:start});
    queue.register({name:'owner',events:['goal-ended']});
    const actor={name:'listener'};
    queue.installSuperagent({...actor,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
      ...superagentDefaults,events:['goal-ended']},start);
    const ending=(id:string,offset:number)=>({key:id,stable:true as const,history:true as const,
      occurredAt:new Date(start+offset).toISOString(),
      event:{kind:'goal-ended' as const,project:'p',goal:id,ticket:null,reason:'Goal completed.'}});
    queue.observe({...sample,time:new Date(start+2000).toISOString(),candidates:[ending('old',-180_000),ending('new',1000)]});
    assert.equal((await queue.wait('existing',{timeoutMs:0}))?.goal,'old');
    assert.equal((await queue.wait('owner',{timeoutMs:0}))?.goal,'new');
    assert.equal((await queue.wait(actor.name,{timeoutMs:0,actor}))?.goal,'new');
    for(const name of ['owner',actor.name])queue.superagents.pause(name,true,start+2001);
    queue.observe({...sample,time:new Date(start+4000).toISOString(),candidates:[ending('during-pause',3000)]});
    for(const name of ['owner',actor.name])queue.superagents.pause(name,false,start+4001);
    queue.observe({...sample,time:new Date(start+6000).toISOString(),candidates:[ending('after-resume',5000)]});
    for(const listener of [undefined,actor]){
      const event=await queue.wait(listener?.name??'owner',{timeoutMs:0,actor:listener});
      assert.equal(event?.goal,'after-resume');
      assert.equal(event.reason,'Goal completed.');
    }
    for(const name of ['owner',actor.name])queue.superagents.pause(name,true,start+6100);
    for(const name of ['owner',actor.name])queue.superagents.pause(name,false,start+6800);
    queue.observe({...sample,time:new Date(start+6900).toISOString(),candidates:[ending('observed-after-resume',6500)]});
    for(const listener of [undefined,actor]){
      const name=listener?.name??'owner';
      const event=await queue.wait(name,{timeoutMs:0,actor:listener});
      assert.equal(event?.goal,'observed-after-resume');
      assert.match(event?.reason??'',/^Goal already ended\./);
      assert.equal(await queue.wait(name,{timeoutMs:0,actor:listener}),undefined);
    }
    queue.observe({...sample,time:new Date(start+6950).toISOString(),candidates:[ending('observed-after-resume',6500)]});
    for(const listener of [undefined,actor])
      assert.equal(await queue.wait(listener?.name??'owner',{timeoutMs:0,actor:listener}),undefined);
    queue.observe({...sample,time:new Date(start+8000).toISOString(),candidates:[ending('backlog',7000)]});
    queue.observe({...sample,time:new Date(start+9000).toISOString(),candidates:[ending('backlog',7000)]});
    for(const listener of [undefined,actor]){
      const event=await queue.wait(listener?.name??'owner',{timeoutMs:0,actor:listener});
      assert.equal(event?.goal,'backlog');
      assert.match(event?.reason??'',/^Goal already ended\./);
      assert.equal(await queue.wait(listener?.name??'owner',{timeoutMs:0,actor:listener}),undefined);
    }
  }finally{queue.close();}
});

test('a plain listener receives an ending that occurred 60 s before it registered',async t=>{
  const queue=new WatchQueue(state(t),{autoOwnerWake:false});
  try{
    const start=Date.now(),sample=snapshot([]);
    queue.observe({...sample,time:new Date(start-120_000).toISOString()});
    t.mock.timers.enable({apis:['Date'],now:start});
    queue.register({name:'plain',events:['goal-ended']});
    const ending=(id:string,offset:number)=>({key:id,stable:true as const,history:true as const,
      occurredAt:new Date(start+offset).toISOString(),
      event:{kind:'goal-ended' as const,project:'p',goal:id,ticket:null,reason:'Goal completed.'}});
    // The ending's time is the Temporal server's and the registration's is this host's: 60 s of skew is inside the 2-minute margin.
    queue.observe({...sample,time:new Date(start+2000).toISOString(),candidates:[ending('skewed',-60_000),ending('old',-180_000)]});
    assert.equal((await queue.wait('plain',{timeoutMs:0}))?.goal,'skewed');
    assert.equal(await queue.wait('plain',{timeoutMs:0}),undefined);
  }finally{queue.close();}
});

test('one unread banner per condition survives interruptions and independent watcher positions',async t=>{
  const queue=new WatchQueue(state(t),{autoOwnerWake:false});
  try{
    const actor={name:'listener'};
    queue.register({name:'owner',events:['banner','scheduled']});
    queue.installSuperagent({...actor,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
      ...superagentDefaults,events:['banner','scheduled']});
    const sample=snapshot([]);
    const warning={key:'warning',event:{kind:'banner' as const,project:null,goal:null,ticket:null,reason:'Warning'}};
    queue.observe({...sample,candidates:[warning]});
    const first=await queue.wait('owner',{timeoutMs:0});
    assert.equal(first?.kind,'banner');
    queue.observe({...sample,candidates:[{key:'reminder',event:{
      kind:'scheduled',project:null,goal:null,ticket:null,reason:'Reminder',
    }}]});
    queue.observe({...sample,candidates:[warning]});

    assert.equal((await queue.wait('owner',{timeoutMs:0}))?.kind,'scheduled');
    assert.equal((await queue.wait('owner',{timeoutMs:0}))?.kind,'banner');
    assert.equal((await queue.wait(actor.name,{timeoutMs:0,actor}))?.id,first.id);
    assert.equal((await queue.wait(actor.name,{timeoutMs:0,actor}))?.kind,'scheduled');
    assert.equal(await queue.wait(actor.name,{timeoutMs:0,actor}),undefined);
  }finally{queue.close();}
});

test('a failed automatic wake leaves only one pending copy of a recurring banner',async t=>{
  const directory=state(t),queue=new WatchQueue(directory,{autoOwnerWake:false});
  try{
    const actor={name:'listener'};
    const start=Date.now();
    t.mock.timers.enable({apis:['Date'],now:start});
    queue.installSuperagent({...actor,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
      ...superagentDefaults,events:['banner'],
      launcher:{executable:process.execPath,args:[],cwd:directory,protocol:false}},start);
    const sample=snapshot([]);
    const warning={key:'warning',event:{kind:'banner' as const,project:null,goal:null,ticket:null,reason:'Warning'}};
    queue.observe({...sample,candidates:[warning]});
    const owner={pid:process.pid,identity:'fixture'};
    t.mock.timers.setTime(start+1);
    const admission=queue.reserveSuperagentWake(actor.name,owner,start+1);
    assert.ok(admission);
    assert.ok(queue.startSuperagentWake(admission.run,owner.pid,owner.identity));
    queue.observe(sample);
    queue.observe({...sample,candidates:[warning]});
    t.mock.timers.setTime(start+2);
    queue.finishSuperagentWake(admission.run,'failed',start+2);
    assert.equal((await queue.wait(actor.name,{timeoutMs:0,actor}))?.kind,'banner');
    assert.equal(await queue.wait(actor.name,{timeoutMs:0,actor}),undefined);
  }finally{queue.close();}
});

test('releasing a claimed warning with a recurrence leaves one pending banner',async t=>{
  const queue=new WatchQueue(state(t),{autoOwnerWake:false});
  try{
    const actor={name:'listener',run:randomUUID()};
    queue.installSuperagent({...actor,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(actor.name),
      ...superagentDefaults,events:['banner']});
    const sample=snapshot([]);
    const warning={key:'warning',event:{kind:'banner' as const,project:null,goal:null,ticket:null,reason:'Warning'}};
    queue.observe({...sample,candidates:[warning]});
    const first=await queue.wait(actor.name,{timeoutMs:0,actor});
    assert.equal(first?.kind,'banner');
    queue.superagents.claim(first.id,actor);
    queue.observe(sample);
    queue.observe({...sample,candidates:[warning]});
    queue.superagents.release(first.id,actor);
    const pending=await queue.wait(actor.name,{timeoutMs:0,actor});
    assert.equal(pending?.kind,'banner');
    assert.equal(await queue.wait(actor.name,{timeoutMs:0,actor}),undefined);
  }finally{queue.close();}
});

test('wait collapses consecutive idle events and preserves intervening goal endings',async t=>{
  const directory=state(t),queue=new WatchQueue(directory);
  try {
    queue.register({name:'reader'});
    const observation=snapshot([]);
    queue.observe({...observation,candidates:['idle','idle','goal-ended','idle','idle'].map((kind,i)=>({
      key:String(i),event:{kind:kind as 'idle'|'goal-ended',project:null,goal:null,ticket:null,reason:kind}
    }))});
    const events=[];
    for(let event;event=await queue.wait('reader',{timeoutMs:0});)events.push([event.kind,event.collapsed]);
    assert.deepEqual(events,[['idle',2],['goal-ended',undefined],['idle',2]]);
  } finally {queue.close();}
});

test('a busy watcher database fails immediately so the detector can keep polling and retry the observation',t=>{
  const directory=state(t),queue=new WatchQueue(directory),writer=new DatabaseSync(database(directory));
  try {
    writer.exec('BEGIN IMMEDIATE');
    const observation=snapshot([hold('H1')]),started=performance.now();
    assert.throws(()=>queue.observe(observation),/database is locked/);
    assert.ok(performance.now()-started<250);
    writer.exec('ROLLBACK');
    queue.observe(observation);
    assert.ok(log(directory).some(row=>row.payload?.kind==='needs-owner'));
  } finally {writer.close();queue.close();}
});

test('a late registration receives each open hold and follows the live stream',async t=>{
  const directory=state(t);
  let queue=new WatchQueue(directory);
  const holdInQ={...hold('Q'),id:'q-goal',project:'q'};
  queue.observe(snapshot([hold('old')]));
  queue.observe(snapshot([hold('H1'),holdInQ]));
  queue.close();
  queue=new WatchQueue(directory);
  try {
    const first=await queue.wait('late',{timeoutMs:0});
    const second=await queue.wait('late',{timeoutMs:0});
    assert.deepEqual([first?.goal,second?.goal],['g','q-goal']);
    queue.register({name:'scoped',project:'q'});
    assert.equal((await queue.wait('scoped',{timeoutMs:0}))?.id,second?.id);
    queue.observe(snapshot([hold('H1'),holdInQ]));
    assert.equal(await queue.wait('late',{timeoutMs:0}),undefined);
    queue.observe(snapshot([hold('H2'),holdInQ]));
    assert.equal((await queue.wait('late',{timeoutMs:0}))?.goal,'g');
  } finally {queue.close();}
});

// Live run, day 6: a detector reading that began before a question was applied after it, closed the question as handled and
// opened it again as a replay, so the superagent left it alone.
test('a reading that began before a hold was raised neither closes nor replays it (#1126)',async t=>{
  const queue=new WatchQueue(state(t)),start=Date.now(),at=(seconds:number)=>new Date(start+seconds*1000).toISOString();
  const reading=(seconds:number,goals:Parameters<typeof snapshot>[0])=>queue.observe({...snapshot(goals),time:at(seconds)});
  const events=()=>queue.superagents.snapshot(start+60_000).events.filter(item=>item.event.kind==='needs-owner');
  try{
    queue.register({name:'reader'});
    reading(0,[goal('g','p')]);
    reading(7,[hold('H1')]);
    reading(1,[goal('g','p')]);
    assert.deepEqual(events().map(item=>item.status==='handled'),[false],'the older reading leaves the question open');
    reading(12,[hold('H1')]);
    assert.equal(events().length,1,'the next reading does not raise it again');
    assert.equal((await queue.wait('reader',{timeoutMs:0}))?.kind,'needs-owner');
    reading(20,[goal('g','p')]);
    assert.deepEqual(events().map(item=>item.status==='handled'),[true],'a later reading without it closes it');
  }finally{queue.close();}
});

test('restart reconciles known endings and expired history before emitting idle',async t=>{
  const directory=state(t);
  let queue=new WatchQueue(directory);
  queue.register({name:'reader'});
  queue.observe(snapshot([goal('expired','p'),goal('completed','q')]));
  queue.close();
  queue=new WatchQueue(directory);
  try {
    const unreadable=goal('expired','p',{status:undefined,unavailable:true});
    queue.observe({...snapshot([unreadable],{...up,temporal:'down'}),time:new Date(Date.now()-60_000).toISOString()});
    queue.observe(snapshot([unreadable],{...up,temporal:'down'}));
    assert.equal((await queue.wait('reader',{timeoutMs:0}))?.kind,'banner');
    assert.equal(await queue.wait('reader',{timeoutMs:0}),undefined);
    const current=snapshot([{...unreadable,historyMissing:true},goal('completed','q',{status:'CANCELLED',closedAt:now()})]);
    queue.observe(current);
    queue.observe(current);
    const events=[];
    for(let event;event=await queue.wait('reader',{timeoutMs:0});)events.push([event.kind,event.goal,event.project,event.state,event.reason]);
    assert.deepEqual(events,[
      ['goal-ended','completed','q','cancelled','Goal cancelled.'],['goal-ended','expired','p','unknown','Goal ended with unknown state.'],
      ['idle',null,null,undefined,'No active goals remain.']
    ]);
  } finally {queue.close();}
});

test('the ending of a delivered request carries the words of the owner, of a long one the end',()=>{
  const view=fixtureStates(Date.now()).question!,goal=view.history.find(item=>item.result==='delivered')!;
  const asked=(text:string)=>watchObservation({...view,history:[{...goal,conversation:[{role:'user',text},{role:'assistant',text:'Started.'}]}]})
    .candidates.find(item=>item.event.kind==='goal-ended'&&item.event.goal===goal.id)!.event.asked;
  assert.equal(asked('Add names(cart).\n\nThen open a pull request.'),'Add names(cart). Then open a pull request.');
  assert.match(asked('word '.repeat(500)+'Then open a pull request.')!,/^… [^]{560,600}Then open a pull request\.$|^… [^]{575}Then open a pull request\.$/);
});

test('a request that another one replaced does not end with an unknown state: the other one reports',async t=>{
  const queue=new WatchQueue(state(t));
  queue.register({name:'reader'});
  try {
    queue.observe(snapshot([goal('first','p'),goal('second','p')]));
    const left=snapshot([goal('second','p')]),gone=[{id:'first',title:'Dearest',project:'p',replacedBy:{id:'second',title:'Dearest'}}];
    assert.deepEqual(watchObservation({...fixtureStates(Date.now()).question!,gone}).replaced,['first']);
    queue.observe({...left,replaced:['first']});
    assert.equal(await queue.wait('reader',{timeoutMs:0}),undefined);
  } finally {queue.close();}
});

test('retention prunes consumed rows by age and count and preserves unread rows and sequence order',async t=>{
  const directory=state(t),queue=new WatchQueue(directory),db=new DatabaseSync(database(directory));
  try {
    queue.register({name:'fast',events:['banner']});
    queue.register({name:'slow',goal:'slow'});
    db.prepare('INSERT INTO watch_seen(key) VALUES (?)').run('legacy-key');
    queue.observe(snapshot([goal('slow','p',{status:'CANCELLED',closedAt:now()})]));
    assert.equal(db.prepare("SELECT 1 FROM watch_seen WHERE key='legacy-key'").get(),undefined);
    const continuous={key:'continuous',stable:true as const,
      event:{kind:'progress' as const,project:'p',goal:'visible',ticket:null,reason:'Continues to be visible'}};
    const sample=(index:number,time=now())=>queue.observe({time,complete:true,active:[],uncertain:[],candidates:[{
      key:String(index),stable:true,event:{kind:'banner',project:null,goal:null,ticket:null,reason:'x'.repeat(2200)+index}
    },continuous]});
    for(let index=0;index<300;index++) {
      sample(index,index===0?'2000-01-01T00:00:00.000Z':now());
      assert.ok(await queue.wait('fast',{timeoutMs:0}));
    }
    sample(300);
    assert.ok(Number(db.prepare('SELECT count(*) AS count FROM watch_events').get()!.count)<=257);
    assert.ok(Number(db.prepare('SELECT count(*) AS count FROM watch_seen').get()!.count)<=257);
    assert.equal(db.prepare("SELECT 1 FROM watch_seen WHERE key='0'").get(),undefined);
    assert.equal(db.prepare("SELECT 1 FROM watch_seen WHERE key='continuous'").get(),undefined);
    assert.equal(db.prepare("SELECT 1 FROM watch_events WHERE json_extract(body,'$.time') LIKE '2000%'").get(),undefined);
    assert.ok(existsSync(join(directory,'watcher.log.1')));
    assert.ok(statSync(join(directory,'watcher.log')).size<=256*1024);
    assert.equal((await queue.wait('slow',{timeoutMs:0}))?.goal,'slow');
    assert.match((await queue.wait('fast',{timeoutMs:0}))?.reason??'',/300$/);
  } finally {db.close();queue.close();}
});

test('a permanently failing hook becomes undeliverable once and the next event can run',t=>{
  const directory=watchHookState(t);
  if(!directory)return;
  const queue=new WatchQueue(directory);
  try {
    queue.register({name:'broken',wake:{method:'command',cwd:directory,command:{line:'exit 1'}}});
    queue.observe(snapshot([hold('H1')]));
    const clock=Date.now();
    const first=queue.claim('broken',clock,1)!;
    queue.settle(first,{failure:'failed'},clock+60_000);
    assert.equal(queue.claim('broken',clock+30_000,1),undefined);
    for(let attempt=2;attempt<=5;attempt++) {
      const time=clock+(attempt-1)*60_000;
      const claim=queue.claim('broken',time,1)!;
      assert.equal(claim.event.id,first.event.id);
      queue.settle(claim,{failure:'failed'},time+60_000);
    }
    assert.equal(queue.claim('broken',clock+600_000,1),undefined);
    assert.equal(log(directory).filter(row=>row.event==='undeliverable'&&row.id===first.event.id).length,1);
    queue.observe(snapshot([hold('H2')]));
    const second=queue.claim('broken',clock+600_000,1);
    assert.ok(second);
    assert.notEqual(second.event.id,first.event.id);
  } finally {queue.close();}
});

test('watch wait reports an offline detector once and can explicitly wait without a detector',async t=>{
  const directory=state(t),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const run=(...args:string[])=>promisify(execFile)(process.execPath,['--no-warnings',cli,'watch','wait','--name','reader',
    '--state',directory,...args],{timeout:5000});
  await assert.rejects(run(),(error:unknown)=>{
    const {code,stdout,stderr}=error as {code:number;stdout:string;stderr:string};
    assert.equal(code,3);
    assert.equal(stdout,'');
    assert.match(stderr,/^[^\n]*events cannot arrive until the dashboard is running\.[\r\n]+$/i);
    return true;
  });
  assert.equal((await run('--no-detector-check','--timeout','0.02')).stderr,'');
});

test('a durable observation produces each kind once and scopes events to matching registrations',async t=>{
  const directory=state(t);
  let queue=new WatchQueue(directory);
  queue.register({name:'one',events:[...watchKinds]});
  queue.register({name:'two',events:[...watchKinds]});
  queue.register({name:'project',project:'p'});
  queue.register({name:'goal',goal:'other'});
  queue.observe(snapshot([goal('old','p',{status:'CANCELLED',closedAt:'2000-01-01T00:00:00.000Z'})]));
  const active=snapshot([hold('H1'),goal('other','q')],{...up,temporal:'down'});
  downSince(queue);
  queue.observe(active);
  queue.observe(active);
  queue.close();
  queue=new WatchQueue(directory);
  try {
    queue.observe(active);
    const finished=goal('g','p',{status:'COMPLETED',closedAt:now(),
      outcomes:[{...goal('g','p').outcomes[0]!,receipt:{status:'Delivered'},deliveryMatch:'exact'}]});
    queue.observe(snapshot([finished,goal('other','q',{ended:true})]));
    assert.ok(!log(directory).some(item=>item.event==='detected'&&item.payload.kind==='idle'));
    const ended=snapshot([finished,goal('other','q',{status:'CANCELLED',closedAt:now(),unavailable:true})]);
    queue.observe(ended);
    queue.observe(ended);
    const read=async(name:string)=>{
      const events:WatchEvent[]=[];
      while(await queue.wait(name,{timeoutMs:0,write:event=>events.push(event)})) {/* Drain waking events. */}
      return events;
    };
    const first=await read('one'),second=await read('two');
    assert.deepEqual(first.map(event=>event.kind),['banner','needs-owner','goal-ended','goal-ended','idle']);
    assert.deepEqual(first,second);
    assert.match(first[1]!.reason,/already resolved/i);
    for(const name of ['one','two']) {
      const progress:WatchEvent[]=[];
      assert.equal(queue.progress(name,event=>progress.push(event)),true);
      assert.deepEqual(progress.map(event=>[event.kind,event.ticket]),[['progress','#17']]);
      assert.equal(queue.progress(name,()=>assert.fail('duplicate progress')),false);
    }
    assert.deepEqual((await read('project')).map(event=>event.kind),['needs-owner','goal-ended']);
    assert.deepEqual((await read('goal')).map(event=>[event.kind,event.goal]),[['goal-ended','other']]);
    assert.deepEqual(Object.keys(first[1]!).sort(),['goal','id','kind','project','reason','ticket','time']);
    assert.equal(log(directory).filter(item=>item.event==='detected').length,6);
    assert.ok(!readFileSync(join(directory,'watcher.log'),'utf8').includes('private hold text'));
  } finally {queue.close();}
});

test('wait blocks on an empty queue, consumes each event once, and ack only suppresses that registration',async t=>{
  const directory=state(t),queue=new WatchQueue(directory),producer=new WatchQueue(directory);
  try {
    queue.register({name:'other'});
    let completed=false;
    const pending=queue.wait('implicit',{timeoutMs:2000,pollMs:5}).then(result=>{completed=true;return result;});
    await delay(20);
    assert.equal(completed,false);
    producer.observe(snapshot([hold('H1')]));
    const first=await pending;
    assert.equal(first?.kind,'needs-owner');
    assert.equal(queue.acknowledge('implicit',first!.id),true);
    producer.observe(watchObservation(undefined,'dashboard unavailable'));
    producer.observe(snapshot([goal('g','p',{status:undefined,unavailable:true})]));
    producer.observe(snapshot([hold('H1')]));
    assert.equal((await queue.wait('implicit',{timeoutMs:0}))?.kind,'banner');
    assert.equal(await queue.wait('implicit',{timeoutMs:10,pollMs:3}),undefined);
    assert.equal((await queue.wait('other',{timeoutMs:0}))?.id,first!.id);
    producer.observe(snapshot([hold('H2')]));
    assert.equal(queue.acknowledge('implicit','H2'),true);
    assert.equal(await queue.wait('implicit',{timeoutMs:0}),undefined);
    assert.equal((await queue.wait('other',{timeoutMs:0}))?.kind,'needs-owner');
    assert.equal((await queue.wait('other',{timeoutMs:0}))?.kind,'banner');
    producer.observe(snapshot([hold('H3')]));
    let failed:WatchEvent|undefined;
    await assert.rejects(queue.wait('implicit',{timeoutMs:0,write:event=>{
      failed=event;
      throw Error('output unavailable');
    }}),/output unavailable/);
    const competing=await Promise.all([queue.wait('implicit',{timeoutMs:0}),producer.wait('implicit',{timeoutMs:0})]);
    assert.deepEqual(competing,[failed,undefined]);
    const obsolete=queue.wait('implicit',{timeoutMs:1000,pollMs:5});
    producer.unregister('implicit');
    producer.register({name:'implicit'});
    producer.observe(snapshot([hold('H4')]));
    await assert.rejects(obsolete,/registration changed/);
    assert.equal((await queue.wait('implicit',{timeoutMs:0}))?.kind,'needs-owner');
    assert.ok(!log(directory).some(item=>item.event==='detected'&&item.payload.kind==='idle'));
  } finally {producer.close();queue.close();}
});

test('a webhook registration saved by 1.5.0 wakes nobody, is named to the owner and leaves the others working',async t=>{
  const directory=watchHookState(t);
  if(!directory)return;
  let posts=0;
  const server=createServer((_request,response)=>{posts++;response.writeHead(204).end();});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const queue=new WatchQueue(directory),delivery=new WatchDelivery(queue,{retryMs:20});
  try {
    const command=(name:string)=>queue.register({name,wake:{method:'command',cwd:directory,command:{executable:process.execPath,args:['-e',`require('node:fs').writeFileSync('ran-${name}','')`]}}});
    command('works');command('old-hook');
    using saved=new DatabaseSync(database(directory));
    saved.prepare("UPDATE watch_registrations SET document=json_set(document,'$.wake',json(?)) WHERE name='old-hook'")
      .run(JSON.stringify({method:'webhook',url:`http://127.0.0.1:${(server.address() as {port:number}).port}/hook`,secretFile:join(directory,'gone.txt')}));
    queue.observe(snapshot([hold('H1')]));
    await delivery.pump();
    await delivery.pump();
    assert.ok(existsSync(join(directory,'ran-works')));
    assert.equal(posts,0);
    assert.equal(queue.list().find(item=>item.name==='old-hook')?.method,'webhook');
    assert.match(queue.hookWarning??'',/removed in Crucible 1\.5\.1, so nothing wakes old-hook\. .*crucible watch unregister/);
    queue.unregister('old-hook');
    command('old-hook');
    assert.equal(queue.hookWarning,undefined);
    queue.observe(snapshot([hold('H1'),hold('H2')]));
    await delivery.pump();
    assert.ok(existsSync(join(directory,'ran-old-hook')));
  } finally {
    await delivery.stop();
    queue.close();
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

test('commands receive only the event on stdin, retry nonzero exits, and time out with their child processes',async t=>{
  const directory=watchHookState(t);
  if(!directory)return;
  const queue=new WatchQueue(directory);
  const delivery=new WatchDelivery(queue,{budgetMs:2500,retryMs:15});
  try {
    const direct=(name:string,...args:string[])=>queue.register({name,wake:{method:'command',cwd:directory,command:{executable:process.execPath,args}}});
    direct('direct','-e',`const fs=require('node:fs');
      fs.writeFileSync('hook-input',fs.readFileSync(0,'utf8'));
      console.log('q7nL3w\\nSECOND_LINE_MUST_NOT_BE_LOGGED');
      if(!fs.existsSync('retry')) {fs.writeFileSync('retry','');process.exitCode=19;
        console.error('Authorization: Bearer credential-value');
        console.error('a'.repeat(12000));}`);
    const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
    const registered=await promisify(execFile)(process.execPath,['--no-warnings',cli,'watch','register',
      '--state',directory,'--name','shell','--log-output','--command','echo a && echo b && echo token=credential-value 1>&2'],
      {cwd:directory,windowsHide:true,timeout:8000}).catch((error:Error)=>error);
    queue.observe(snapshot([hold('H1')]));
    await delivery.pump();
    assert.ok(log(directory).some(item=>item.name==='direct'&&item.event==='failure'&&item.failure==='Watcher command exited with 19.'));
    const failed=log(directory).find(item=>item.name==='direct'&&item.event==='failure');
    assert.ok(!JSON.stringify(log(directory)).includes('credential-value'));
    assert.ok(!JSON.stringify(log(directory)).includes('q7nL3w'));
    assert.ok(!JSON.stringify(log(directory)).includes('SECOND_LINE_MUST_NOT_BE_LOGGED'));
    assert.equal(failed.exitCode,19);
    assert.ok(failed.durationMs>=0);
    assert.ok(failed.stderrBytes>12000);
    await delay(20);
    await delivery.pump();
    const delivered=log(directory).find(item=>item.name==='direct'&&item.event==='delivered');
    assert.equal(JSON.parse(readFileSync(join(directory,'hook-input'),'utf8')).ticket,'#17');
    assert.equal(delivered.stdout,undefined);
    assert.ok(delivered.stdoutBytes>0);
    assert.ok(!(registered instanceof Error),String(registered));
    assert.equal(log(directory).find(item=>item.name==='shell'&&item.event==='delivered').stdout,'a');
    assert.equal(log(directory).find(item=>item.name==='shell'&&item.event==='delivered').stderr,'[redacted]');
    const childPid=join(directory,'child-pid');
    direct('timeout','-e',`const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(() => {},10000)'],{stdio:'ignore'});
      require('node:fs').writeFileSync('child-pid',String(child.pid));setInterval(() => {},10000);`);
    queue.unregister('direct');
    queue.unregister('shell');
    queue.observe(snapshot([hold('H2')]));
    await delivery.pump();
    assert.ok(log(directory).some(item=>item.name==='timeout'&&item.failure==='Watcher command timed out or stopped.'));
    const pid=Number(readFileSync(childPid,'utf8'));
    if(process.platform==='win32') {
      const deadline=Date.now()+1000;
      while(processIdentity(pid)&&Date.now()<deadline)await delay(20);
      assert.equal(processIdentity(pid),undefined);
    }
  } finally {await delivery.stop();queue.close();}
});

test('watch CLI uses only its own state and returns a single JSON line or nothing',async t=>{
  const directory=state(t),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const run=(...args:string[])=>promisify(execFile)(process.execPath,['--no-warnings',cli,'watch',...args,'--state',directory],{timeout:8000});
  assert.equal((await run('wait','--name','implicit','--timeout','0','--no-detector-check')).stdout,'');
  assert.equal(existsSync(join(directory,'factory.sqlite')),false);
  registerProject(directory,'p');
  await run('register','--name','scoped','--project','p','--events','needs-owner,progress');
  const queue=new WatchQueue(directory);
  try {queue.reportDetector();queue.observe(snapshot([hold('H1')]));} finally {queue.close();}
  const {stdout}=await run('wait','--name','scoped','--timeout','0');
  assert.equal(stdout.trim().split('\n').length,1);
  const event=JSON.parse(stdout);
  assert.equal(event.kind,'needs-owner');
  await run('ack','--name','scoped',event.id);
  assert.equal((await run('wait','--name','scoped','--timeout','0')).stdout,'');
  assert.deepEqual(JSON.parse((await run('list')).stdout).map((item:{name:string})=>item.name),['implicit','scoped']);
  await run('unregister','--name','scoped');
});

test('watch register preserves help flags passed to the executable after --',async t=>{
  const directory=watchHookState(t);
  if(!directory)return;
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  new WatchQueue(directory).close();
  const tail=['--help','-h','--fixture-flag'];
  const result=await promisify(execFile)(process.execPath,['--no-warnings',cli,'watch','register',
    '--state',directory,'--name','direct','--command',process.execPath,'--',...tail],
    {env:{...process.env,LOCALAPPDATA:directory},timeout:8000});
  assert.equal(result.stdout,'');
  const db=new DatabaseSync(database(directory),{readOnly:true});
  try {
    const saved=db.prepare('SELECT document FROM watch_registrations WHERE name=?').get('direct');
    assert.ok(saved);
    const {wake}=JSON.parse(String(saved.document));
    assert.deepEqual(wake.command,{executable:process.execPath,args:tail});
  } finally {db.close();}
});

test('a crashed log writer never blocks watcher.log, even when its process number belongs to another process now (#1218)',t=>{
  const directory=state(t),queue=new WatchQueue(directory),db=new DatabaseSync(database(directory));
  const left=(owner:string)=>{
    db.prepare('INSERT INTO watch_log(body) VALUES (?)').run('{"event":"kept"}');
    db.prepare("INSERT OR REPLACE INTO watch_meta(key,value) VALUES ('log-owner',?)").run(owner);
    queue.syncLog();
    return Number(db.prepare('SELECT count(*) AS count FROM watch_log').get()!.count);
  };
  const identity=processIdentity(process.pid);
  assert.equal(left(`${process.pid}:another-writer:${identity}`),1,'a living writer keeps the log to itself');
  assert.equal(left(`${process.pid}:another-writer:1`),0,'the number was reused by another process');
  assert.equal(left(`${process.pid}:0b0e9b3a-5435-4670-8c70-28e336a94e9f`),0,'an owner that an earlier version left behind proves nothing');
  assert.equal(left('2147483646:another-writer:1'),0,'the writer is gone');
  assert.equal(log(directory).length,4);
  db.close();queue.close();
});

test('the log writer reads its own identity before it takes the write lock (#1218)',()=>{
  const source=readFileSync(new URL('../src/superagent/watch-queue.ts',import.meta.url),'utf8');
  const body=source.slice(source.indexOf('  syncLog() {'),source.indexOf("this.setMeta('log-owner'"));
  assert.ok(body.indexOf('this.logOwner')>0&&body.indexOf('this.logOwner')<body.indexOf('this.transaction('),'a lookup inside the transaction blocks every other writer on Windows');
  assert.doesNotMatch(body.slice(body.indexOf('this.transaction(')),/logOwner|processIdentity/);
});

test('idle is not told while a request waits for the owner, and an idle notice closes once work goes on (portal faults 52 and 158)',async t=>{
  const directory=state(t),queue=new WatchQueue(directory);
  queue.register({name:'reader',events:['idle']});
  const at=(second:number)=>new Date(Date.now()+second*1000).toISOString();
  const look=(second:number,active:string[],waiting:boolean)=>queue.observe({time:at(second),complete:true,active,waiting,uncertain:[],candidates:[]});
  const idle=()=>queue.superagents.snapshot().events.filter(row=>row.event.kind==='idle');
  try{
    look(0,['a'],false);
    look(1,[],true);
    look(2,['b'],true);
    look(3,[],true);
    assert.deepEqual(idle(),[],'two requests wait');
    look(4,['a'],false);
    look(5,[],false);
    assert.deepEqual(idle().map(row=>row.status),['pending']);
    look(6,[],true);
    assert.deepEqual(idle().map(row=>row.status),['handled'],'a request waits, so the notice is over');
    assert.equal(await queue.wait('reader',{timeoutMs:0}),undefined);
    look(7,['a'],false);
    look(8,[],false);
    assert.equal((await queue.wait('reader',{timeoutMs:0}))?.kind,'idle');
    const view=snapshot([hold('H1')]);
    assert.equal(view.waiting,true);
  }finally{queue.close();}
});

test('a worker that is down is told once it lasted a minute, whatever its text says meanwhile (portal fault 115)',async t=>{
  const directory=state(t),queue=new WatchQueue(directory),begin=Date.now();
  queue.register({name:'reader',events:['banner']});
  const look=(second:number,text?:string)=>queue.observe({time:new Date(begin+second*1000).toISOString(),complete:true,active:['a'],uncertain:[],
    candidates:text?[dashboardBanner('No Crucible worker is running for this state. '+text)]:[]});
  const read=()=>queue.wait('reader',{timeoutMs:0});
  try{
    // The first start: down for half a minute, then up. A later stop starts its own minute.
    look(0,'To start it, run crucible run.');look(30,'Automatically restarting the Crucible worker.');look(40);
    look(50,'To start it, run crucible run.');look(100,'Automatically restarting the Crucible worker.');
    assert.equal(await read(),undefined);
    look(111,'Waiting to retry the Crucible worker restart.');
    const told=await read();
    assert.equal(told?.reason,'The Crucible worker is down.');
    assert.equal(told?.since,new Date(begin+50_000).toISOString());
    // Restarts that fail do not pass by themselves.
    look(120);look(121,'Crucible worker restarts are failing. Read worker.log.');
    assert.equal((await read())?.reason,'The Crucible worker cannot restart.');
  }finally{queue.close();}
});
