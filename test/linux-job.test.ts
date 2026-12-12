import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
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
  const {tryLock,linuxJobDirectory}=await import('../src/linux-job.ts');
  linuxJobDirectory();
  const path=join(jobs,'locks','race.lock');
  const module=new URL('../src/linux-job.ts',import.meta.url).href;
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
  const {tryLock,unlock,linuxJobDirectory}=await import('../src/linux-job.ts');
  const {linuxProcessIdentity}=await import('../src/linux-process-identity.ts');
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
  const {jobMembers,linuxJobDirectory}=await import('../src/linux-job.ts');
  linuxJobDirectory();
  writeFileSync(join(jobs,'damaged.job'),'{');
  const started=Date.now();
  assert.throws(()=>jobMembers('damaged'),SyntaxError);
  assert.ok(Date.now()-started<10_000);
});

test('the check record directory is private to the user on Linux',linux,async t=>{
  const jobs=directory(t);
  const {checkRecordDirectory,checkRecordPath}=await import('../src/check-records.ts');
  assert.equal(checkRecordDirectory(),join(jobs,'checks'));
  assert.equal(checkRecordPath('x.owner'),join(jobs,'checks','x.owner'));
  for(const path of [jobs,join(jobs,'checks')])
    assert.equal(spawnSync('stat',['-c','%a',path],{encoding:'utf8'}).stdout.trim(),'700',path);
});
