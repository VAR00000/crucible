import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

// #761: Linux job helper hardening. Linux-only helpers, run in their own job directory.
const linux={skip:process.platform!=='linux'&&'Linux job helper'};

function directory(t:import('node:test').TestContext){
  const path=mkdtempSync(join(tmpdir(),'hf-linux-job-'));
  const previous=process.env.CRUCIBLE_LINUX_JOB_DIRECTORY;
  process.env.CRUCIBLE_LINUX_JOB_DIRECTORY=join(path,'jobs');
  t.after(()=>{
    if(previous===undefined)delete process.env.CRUCIBLE_LINUX_JOB_DIRECTORY;else process.env.CRUCIBLE_LINUX_JOB_DIRECTORY=previous;
    rmSync(path,{recursive:true,force:true});
  });
  return join(path,'jobs');
}

test('an abandoned or empty lock is taken over by exactly one of several racing waiters',linux,async t=>{
  const jobs=directory(t);
  const {tryLock,linuxJobDirectory}=await import('../src/platform/linux-job.ts');
  linuxJobDirectory();
  const path=join(jobs,'locks','race.lock');
  const module=new URL('../src/platform/linux-job.ts',import.meta.url).href;
  // Each waiter is a separate process that sleeps until a shared start time, then tries the lock once.
  const script=`const {tryLock}=await import(${JSON.stringify(module)});
const start=Number(process.argv[1]);while(Date.now()<start){}
process.stdout.write(tryLock('race')?'won':'lost');setInterval(()=>{},1000);`;
  for(const abandoned of ['1 1','']){
    rmSync(path,{force:true});
    writeFileSync(path,abandoned);
    const start=String(Date.now()+1500);
    const runs=Array.from({length:4},()=>import('node:child_process').then(({spawn})=>{
      const child=spawn(process.execPath,['--no-warnings','--input-type=module','-e',script,start],
        {env:process.env,stdio:['ignore','pipe','inherit']});
      return new Promise<{child:typeof child;result:string}>(resolve=>{
        let out='';child.stdout.on('data',chunk=>{out+=chunk;if(out==='won'||out==='lost')resolve({child,result:out});});
      });
    }));
    const results=await Promise.all(runs);
    try{
      assert.equal(results.filter(item=>item.result==='won').length,1,`one waiter holds the lock taken over from ${JSON.stringify(abandoned)}`);
    }finally{
      await Promise.all(results.map(({child})=>{const exited=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGKILL');return exited;}));
    }
  }
  assert.deepEqual(readdirSync(join(jobs,'locks')).filter(name=>name.endsWith('.new')||name.endsWith('.takeover')),[],
    'no staging file or takeover lock is left behind');
  assert.equal(tryLock('race'),true,'the next waiter takes over after the holder was killed');
});

test('a takeover left by a killed waiter is cleared, and a live one only makes waiters report busy',linux,async t=>{
  const jobs=directory(t);
  const {tryLock,unlock,linuxJobDirectory}=await import('../src/platform/linux-job.ts');
  const {linuxProcessIdentity}=await import('../src/platform/linux-process-identity.ts');
  linuxJobDirectory();
  const path=join(jobs,'locks','killed.lock');
  writeFileSync(path,'1 1');
  // A live process (this test's parent) holds the takeover: the waiter does not block, it reports busy.
  const parent={pid:process.ppid,identity:linuxProcessIdentity(process.ppid)!};
  writeFileSync(path+'.takeover',`${parent.pid} ${parent.identity}`);
  const started=Date.now();
  assert.equal(tryLock('killed'),false);
  assert.ok(Date.now()-started<1000,'a busy takeover returns at once');
  // Its holder dies (a record no live process matches): the next attempt clears it and takes the lock.
  writeFileSync(path+'.takeover','1 1');
  writeFileSync(`${path}.1-1-${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}.new`,'1 1');
  assert.equal(tryLock('killed'),true);
  assert.deepEqual(readdirSync(join(jobs,'locks')).filter(name=>name.startsWith('killed.lock.')),[],'the dead takeover and staging file are swept');
  unlock('killed');
});

test('a damaged job record fails instead of retrying forever',linux,async t=>{
  const jobs=directory(t);
  const {jobMembers,linuxJobDirectory}=await import('../src/platform/linux-job.ts');
  linuxJobDirectory();
  writeFileSync(join(jobs,'damaged.job'),'{');
  const started=Date.now();
  assert.throws(()=>jobMembers('damaged'),SyntaxError);
  assert.ok(Date.now()-started<10_000);
});

test('the check record directory is private to the user on Linux',linux,async t=>{
  const jobs=directory(t);
  const {checkRecordDirectory,checkRecordPath}=await import('../src/checks/check-records.ts');
  assert.equal(checkRecordDirectory(),join(jobs,'checks'));
  assert.equal(checkRecordPath('x.owner'),join(jobs,'checks','x.owner'));
  for(const path of [jobs,join(jobs,'checks')])
    assert.equal(spawnSync('stat',['-c','%a',path],{encoding:'utf8'}).stdout.trim(),'700',path);
});

// Live run: the host lost power while a check held its workspace. After the reboot the check's owner record, its lock, its job record and
// its keeper all named processes that no longer exist (or whose PIDs other processes had taken: the creation identity carries the boot).
// The next check of the workspace takes the lock over, reclaims the record and runs; it does not wait for a dead owner.
test('a check starts at once over the owner record, lock and job a power-off left behind, and records itself',linux,async t=>{
  const jobs=directory(t);
  const {linuxJobDirectory}=await import('../src/platform/linux-job.ts');
  const {linuxProcessIdentity}=await import('../src/platform/linux-process-identity.ts');
  linuxJobDirectory();
  const key='a'.repeat(64),previous='11111111-1111-4111-8111-111111111111',cwd=join(jobs,'..','workspace');
  mkdirSync(cwd);mkdirSync(join(jobs,'checks'),{mode:0o700});
  // Another boot: the same PID can be alive now, with a different creation identity.
  const reused=`${process.pid}`,otherBoot=String(BigInt(linuxProcessIdentity(process.pid)!)+1n);
  writeFileSync(join(jobs,'checks',key+'.owner'),[previous,reused,otherBoot].join('\n')+'\n');
  writeFileSync(join(jobs,'locks','herdr-check-'+key+'.lock'),`${reused} ${otherBoot}`);
  const job={version:1,name:'herdr-factory-'+previous,root:{pid:process.pid,identity:otherBoot},keeper:{pid:process.pid,identity:otherBoot},members:[]};
  writeFileSync(join(jobs,'herdr-factory-'+previous+'.job'),JSON.stringify(job));
  const cli=new URL('../src/linux-job-cli.ts',import.meta.url).pathname;
  const started=Date.now();
  const result=spawnSync(process.execPath,['--no-warnings',cli,'check',key,cwd,process.execPath,'-e','console.log("ran")'],
    {encoding:'utf8',env:process.env,timeout:30_000});
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),'ran');
  assert.ok(Date.now()-started<20_000,'the check did not wait for the dead owner');
  const owner=readFileSync(join(jobs,'checks',key+'.owner'),'utf8').trim().split('\n');
  assert.notEqual(owner[0],previous,'the record names the new check');
  assert.equal(statSync(join(jobs,'checks',key+'.owner')).mode&0o777,0o600,'the staged record is private to its owner');
  assert.notEqual(owner[2],otherBoot);
  assert.equal(readdirSync(join(jobs,'locks')).filter(name=>name.includes(key)).length,0,'the lock was released');
});

test('a check owner record torn empty by a power-off is reclaimed, not kept as unproven for ever',linux,async t=>{
  const jobs=directory(t);
  const {linuxJobDirectory}=await import('../src/platform/linux-job.ts');
  const {linuxProcessIdentity}=await import('../src/platform/linux-process-identity.ts');
  linuxJobDirectory();
  const key='b'.repeat(64),cwd=join(jobs,'..','workspace');
  mkdirSync(cwd);mkdirSync(join(jobs,'checks'),{mode:0o700});
  // The record was renamed into place and the host lost power before its content reached the disk.
  writeFileSync(join(jobs,'checks',key+'.owner'),'');
  writeFileSync(join(jobs,'checks','exclusive-'+key+'.owner'),'');
  const cli=new URL('../src/linux-job-cli.ts',import.meta.url).pathname;
  const result=spawnSync(process.execPath,['--no-warnings',cli,'check',key,cwd,process.execPath,'-e','console.log("ran")'],
    {encoding:'utf8',env:{...process.env,HERDR_FACTORY_EXCLUSIVE_CHECK:key,HERDR_FACTORY_EXCLUSIVE_OWNER:`${process.pid}|${linuxProcessIdentity(process.pid)}`},timeout:30_000});
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.trim(),'ran');
});
