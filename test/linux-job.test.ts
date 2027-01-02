import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

// #761: Linux job helper hardening. Linux-only helpers, run in their own job directory.
const linux={skip:process.platform!=='linux'&&'Linux job helper'};

function directory(t:import('node:test').TestContext){
  const path=mkdtempSync(join(tmpdir(),'hf-linux-job-'));
  const previous=process.env.CRUCIBLE_LINUX_JOB_DIRECTORY;
  process.env.CRUCIBLE_LINUX_JOB_DIRECTORY=join(path,'jobs');
  t.after(()=>{
    if(previous===undefined)delete process.env.CRUCIBLE_LINUX_JOB_DIRECTORY;else process.env.CRUCIBLE_LINUX_JOB_DIRECTORY=previous;
    // A keeper may still remove its record while the folder goes.
    rmSync(path,{recursive:true,force:true,maxRetries:10,retryDelay:50});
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

// #1081: Windows drops a Job Object with its root process. Here the record stays until the keeper's next scan, which a busy machine delays.
test('a job whose processes have all ended reads as gone before its keeper has scanned',linux,async t=>{
  const jobs=directory(t);
  const {inspectJob,linuxJobDirectory}=await import('../src/platform/linux-job.ts');
  const {linuxProcessIdentity}=await import('../src/platform/linux-process-identity.ts');
  linuxJobDirectory();
  const identity=linuxProcessIdentity(process.pid)!,keeper={pid:process.pid,identity};
  const gone={pid:process.pid,identity:String(BigInt(identity)+10n**15n)};
  const job=(name:string,members:object[])=>
    writeFileSync(join(jobs,name+'.job'),JSON.stringify({version:1,name,root:gone,keeper,members}));
  job('ended',[gone]);
  assert.equal(inspectJob('ended',false),-1);
  assert.equal(inspectJob('ended',true),-1);
  assert.ok(existsSync(join(jobs,'ended.job')),'its keeper removes the record');
  job('draining',[{pid:process.ppid,identity:linuxProcessIdentity(process.ppid)!}]);
  assert.ok(inspectJob('draining',false)>0,'a member that outlives the root still counts');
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

// #1058: systemd cleans /tmp, so a job that outlived 10 or 30 days lost its record and looked unowned.
test('job records live under the per-user data root, whatever TMPDIR, XDG_RUNTIME_DIR or the start of the process',linux,async()=>{
  const {defaultLinuxJobDirectory:at}=await import('../src/platform/linux-job.ts');
  const directory=at({HOME:'/srv/o',TMPDIR:'/a',XDG_RUNTIME_DIR:'/b'});
  assert.ok(directory===join('/srv/o/.local/share/crucible-jobs')||directory.startsWith('/srv/o/.local/share/crucible-jobs/'),directory);
  assert.equal(at({HOME:'/srv/o'}),directory,'TMPDIR and XDG_RUNTIME_DIR play no part');
  // A Herdr Core terminal gets the server's environment; the launcher restores LOCALAPPDATA, not XDG_DATA_HOME.
  assert.equal(at({HOME:'/srv/o',XDG_DATA_HOME:'/data'}),at({HOME:'/srv/o',LOCALAPPDATA:'/data'}));
  assert.ok(at({HOME:'/srv/o',XDG_DATA_HOME:'/data'}).startsWith('/data/crucible-jobs'));
  assert.equal(at({HOME:'/srv/o',XDG_DATA_HOME:'relative',LOCALAPPDATA:''}),directory,'a relative root would depend on the working directory');
  assert.ok(at({}).startsWith(join(userInfo().homedir,'.local','share','crucible-jobs')),'no HOME: the account home');
});

test('the default job directory is created private, and the harness keeps tests out of it',linux,async t=>{
  assert.ok(process.env.CRUCIBLE_LINUX_JOB_DIRECTORY,'the harness gives tests their own job directory');
  assert.ok(!process.env.CRUCIBLE_LINUX_JOB_DIRECTORY!.startsWith(join(userInfo().homedir,'.local')));
  const root=mkdtempSync(join(tmpdir(),'hf-linux-data-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const module=new URL('../src/platform/linux-job.ts',import.meta.url).href;
  const result=spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',
    `const {linuxJobDirectory}=await import(${JSON.stringify(module)});process.stdout.write(linuxJobDirectory());`],
    {encoding:'utf8',env:{PATH:process.env.PATH,XDG_DATA_HOME:root,TMPDIR:'/nonexistent'}});
  assert.equal(result.status,0,result.stderr);
  assert.ok(result.stdout.startsWith(join(root,'crucible-jobs')),result.stdout);
  for(const path of [result.stdout,join(result.stdout,'locks')])assert.equal(statSync(path).mode&0o777,0o700,path);
});

test('records left by an earlier boot are removed, and records of live processes are kept',linux,async t=>{
  const jobs=directory(t);
  const {linuxJobDirectory,pruneDeadLinuxRecords}=await import('../src/platform/linux-job.ts');
  const {linuxProcessIdentity}=await import('../src/platform/linux-process-identity.ts');
  linuxJobDirectory();
  const identity=linuxProcessIdentity(process.pid)!,otherBoot=String(BigInt(identity)+10n**15n);
  const live={pid:process.pid,identity},gone={pid:process.pid,identity:otherBoot};
  const job=(name:string,root:object,keeper:object,members:object[]=[])=>
    writeFileSync(join(jobs,name+'.job'),JSON.stringify({version:1,name,root,keeper,members}));
  job('earlier',gone,gone,[gone]);job('live-root',live,gone);job('live-keeper',gone,live);job('live-member',gone,gone,[live]);
  writeFileSync(join(jobs,'damaged.job'),'{');
  // A loss of power can leave a record without its content (#1167).
  writeFileSync(join(jobs,'empty.job'),'');writeFileSync(join(jobs,'zeros.job'),'\0'.repeat(200));
  writeFileSync(join(jobs,`superagent-wake-${process.pid}.json`),JSON.stringify({identity:otherBoot,run:'x'}));
  writeFileSync(join(jobs,'superagent-wake-1.json'),JSON.stringify({identity:linuxProcessIdentity(1),run:'x'}));
  pruneDeadLinuxRecords();
  assert.deepEqual(readdirSync(jobs).filter(name=>name!=='locks').sort(),
    ['damaged.job','live-keeper.job','live-member.job','live-root.job','superagent-wake-1.json']);
});

test('a clock step does not remove the marker of a live wake, and a reused PID still does',linux,async t=>{
  const jobs=directory(t);
  const {linuxJobDirectory}=await import('../src/platform/linux-job.ts');
  const {linuxProcessIdentity}=await import('../src/platform/linux-process-identity.ts');
  linuxJobDirectory();
  const marker=join(jobs,`superagent-wake-${process.pid}.json`),identity=linuxProcessIdentity(process.pid)!;
  const cli=new URL('../src/linux-job-cli.ts',import.meta.url).pathname;
  const write=(owner:string)=>{
    writeFileSync(marker,JSON.stringify({identity:owner,run:'11111111-1111-4111-8111-111111111111'}));
    utimesSync(marker,new Date(0),new Date(0));
    assert.equal(spawnSync(process.execPath,['--no-warnings',cli,'in-superagent-wake',String(process.pid)],
      {encoding:'utf8',env:process.env}).stdout.trim(),'no');
  };
  write(identity);
  assert.ok(existsSync(marker),'the live root keeps its marker');
  write(String(BigInt(identity)-1n));
  assert.ok(!existsSync(marker),'a marker older than the process that now has its PID is stale');
});

test('a process below a live wake stays restricted with another job folder and a cleared environment',linux,async t=>{
  const jobs=directory(t),folder=join(jobs,'..'),cli=new URL('../src/linux-job-cli.ts',import.meta.url).pathname;
  // The chain of a real wake: its wrapper, the agent CLI with the wake's variable, and a shell that drops every trace.
  const shell=`spawnSync('sh',['-c','"$0" --no-warnings "$1" in-superagent-wake $$',process.execPath,${JSON.stringify(cli)}],`+
    `{stdio:'inherit',env:{PATH:process.env.PATH,CRUCIBLE_LINUX_JOB_DIRECTORY:${JSON.stringify(join(folder,'elsewhere'))}}})`;
  const agent=`require('node:child_process').${shell}`;
  const membership=(wrapper:string)=>{
    writeFileSync(join(folder,wrapper),`import {spawnSync} from 'node:child_process';
spawnSync(process.execPath,['-e',${JSON.stringify(agent)}],{stdio:'inherit',env:{...process.env,CRUCIBLE_SUPERAGENT_WAKE:'1'}});`);
    const result=spawnSync(process.execPath,[join(folder,wrapper)],{encoding:'utf8',env:process.env});
    return result.stdout.trim()||result.stderr;
  };
  assert.equal(membership('watch-command.js'),'marked');
  assert.equal(membership('other-program.js'),'no','without a live wrapper nothing is restricted');
});

// #1069: a double fork or `setsid … &` as the last thing a command does leaves its tree before the keeper's next scan.
test('a program that detaches itself at the very end is stopped with its job, and Herdr Core\'s server is not',linux,async t=>{
  const jobs=directory(t),folder=join(jobs,'..');
  const {linuxProcessIdentity}=await import('../src/platform/linux-process-identity.ts');
  const jobModule=JSON.stringify(new URL('../src/platform/linux-job.ts',import.meta.url).href);
  const identityModule=JSON.stringify(new URL('../src/platform/linux-process-identity.ts',import.meta.url).href);
  const root=join(folder,'root.mjs'),core=join(folder,'hc'),{copyFileSync}=await import('node:fs');
  // Not a copy of sleep: where the core utilities are one program, it goes by the name it is called with.
  copyFileSync(process.execPath,core);
  // The shell and the root end at once, so the detached programs are already orphans when the keeper looks.
  writeFileSync(root,`import {spawnSync} from 'node:child_process';
import {attachJob,markJob} from ${jobModule};
import {linuxProcessIdentity} from ${identityModule};
attachJob(process.pid,linuxProcessIdentity(process.pid),'detached');
markJob('detached');
spawnSync('sh',['-c','setsid sleep 60 & echo $! > "$1/plain"; setsid "$1/hc" -e "setTimeout(()=>{},60000)" & echo $! > "$1/core"','sh',${JSON.stringify(folder)}],{stdio:'ignore'});`);
  for(let round=0;round<5;round++){
    const result=spawnSync(process.execPath,['--no-warnings',root],{encoding:'utf8',env:process.env});
    assert.equal(result.status,0,result.stderr);
    const [plain,server]=['plain','core'].map(name=>Number(readFileSync(join(folder,name),'utf8')));
    const deadline=Date.now()+10_000;
    while(existsSync(join(jobs,'detached.job'))){assert.ok(Date.now()<deadline,'the keeper finishes');await delay(20);}
    const left=linuxProcessIdentity(server!);
    if(left)process.kill(server!,'SIGKILL');
    assert.equal(linuxProcessIdentity(plain!),undefined,'the detached program ended with its job');
    assert.ok(left,'the server that holds the owner\'s terminals is left alone');
  }
});

test('a detached process of a wake stays restricted with another job folder and without the wake\'s variables (#1069)',linux,async t=>{
  const jobs=directory(t),folder=join(jobs,'..'),cli=new URL('../src/linux-job-cli.ts',import.meta.url).pathname;
  const jobModule=JSON.stringify(new URL('../src/platform/linux-job.ts',import.meta.url).href);
  const wrapper=join(folder,'watch-command.js'),run='11111111-1111-4111-8111-111111111111',answer=join(folder,'answer');
  writeFileSync(join(folder,'package.json'),'{"type":"module"}');
  const script=join(folder,'detached.sh');
  writeFileSync(script,`sleep 1\n'${process.execPath}' --no-warnings '${cli}' in-superagent-wake $$ > '${answer}.new'\nmv '${answer}.new' '${answer}'\n`);
  writeFileSync(wrapper,`import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {attachJob} from ${jobModule};
const cli=(...args)=>spawnSync(process.execPath,['--no-warnings',${JSON.stringify(cli)},...args],{encoding:'utf8'}).stdout.trim();
const identity=cli('identity',String(process.pid));
attachJob(process.pid,identity,'herdr-factory-${run}');
cli('bind-superagent-wake',${JSON.stringify(run)},String(process.pid),identity);
// The keeper sees the process before its parent ends; what it does then is to look for its wake somewhere else.
spawnSync('sh',['-c','env -i PATH="$PATH" CRUCIBLE_LINUX_JOB_DIRECTORY="$2" setsid sh "$1" & sleep 0.5','sh',${JSON.stringify(script)},${JSON.stringify(join(folder,'elsewhere'))}],{stdio:'ignore'});
for(let wait=0;wait<200&&!existsSync(${JSON.stringify(answer)});wait++)await delay(50);`);
  const result=spawnSync(process.execPath,['--no-warnings',wrapper],{encoding:'utf8',env:process.env});
  assert.ok(existsSync(answer),result.stderr);
  assert.equal(readFileSync(answer,'utf8').trim(),'yes');
});

// #1058: on Windows the dashboard needs a Core launch to leave its terminal's Job Object; Linux has no such container.
test('a dashboard and a worker started from a Herdr terminal keep running after that terminal is killed',
  {skip:linux.skip||herdrCoreSkip},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-linux-core-')),state=join(root,'state'),ready=join(root,'ready.json'),marker=join(root,'worker.pid');
  mkdirSync(state);mkdirSync(join(root,'data'));
  const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
  const env={LOCALAPPDATA:join(root,'data'),HERDR_CORE_PATH:core,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1',
    CRUCIBLE_LINUX_JOB_DIRECTORY:process.env.CRUCIBLE_LINUX_JOB_DIRECTORY!};
  const hc=(...args:string[])=>{
    const result=spawnSync(core,args,{encoding:'utf8',timeout:20_000});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout) as {address:string;state:string};
  };
  const module=(path:string)=>JSON.stringify(new URL(path,import.meta.url).href);
  const worker=join(root,'worker.mjs'),owner=join(root,'owner.mjs');
  writeFileSync(worker,`import {writeFileSync} from 'node:fs';
writeFileSync(process.argv[2],String(process.pid));setInterval(()=>{},1000);`);
  // A Core terminal gets the server's environment, so the script sets its own.
  writeFileSync(owner,`Object.assign(process.env,${JSON.stringify(env)});
import {writeFileSync,renameSync} from 'node:fs';
const {FactoryStore}=await import(${module('../src/store.ts')});
const {ensureDashboard}=await import(${module('../src/dashboard-launch.ts')});
const {launchFactoryProcess}=await import(${module('../src/agents/chat.ts')});
new FactoryStore(${JSON.stringify(join(state,'factory.sqlite'))}).close();
const worker=await launchFactoryProcess(${JSON.stringify(state)},${JSON.stringify(worker)},[${JSON.stringify(marker)}]);
const dashboard=await ensureDashboard(${JSON.stringify(state)},{force:true});
writeFileSync(${JSON.stringify(ready+'.new')},JSON.stringify({worker,port:dashboard.port,instance:dashboard.instance}));
renameSync(${JSON.stringify(ready+'.new')},${JSON.stringify(ready)});
setInterval(()=>{},1000);`);
  const {processIdentity}=await import('../src/platform/process-identity.ts');
  const {stopOwnedProcess}=await import('../src/platform/windows-job.ts');
  const {readDashboardRecord}=await import('../src/dashboard-launch.ts');
  const {dashboardCredentials}=await import('../src/platform/dashboard-auth.ts');
  const until=async(what:string,done:()=>boolean)=>{
    const deadline=Date.now()+60_000;
    while(!done()){assert.ok(Date.now()<deadline,what);await delay(100);}
  };
  const terminal=hc('run','--json','--bg','--no-parent','--cwd',root,'--',process.execPath,owner).address;
  const stop:(()=>void)[]=[()=>{spawnSync(core,['kill',terminal]);}];
  t.after(()=>{for(const action of stop)action();rmSync(root,{recursive:true,force:true});});
  await until('the terminal started both',()=>existsSync(ready)&&existsSync(marker))
    .catch((error:Error)=>{throw Error(error.message+': '+spawnSync(core,['read',terminal],{encoding:'utf8'}).stdout);});
  const started=JSON.parse(readFileSync(ready,'utf8')) as {worker:string;port:number;instance:string};
  const record=readDashboardRecord(dashboardCredentials(state,env.LOCALAPPDATA))!;
  const pid=Number(readFileSync(marker,'utf8')),identity=processIdentity(pid);
  stop.push(()=>{spawnSync(core,['kill',started.worker]);},()=>{stopOwnedProcess(record.pid,record.processIdentity);});
  hc('kill','--json',terminal);
  await until('the starting terminal ended',()=>hc('get','--json',terminal).state!=='live');
  await delay(1000);
  const health=await (await fetch(`http://127.0.0.1:${started.port}/api/health`)).json() as {pid:number;instance:string};
  assert.deepEqual([health.pid,health.instance],[record.pid,started.instance],'the dashboard still serves');
  assert.equal(processIdentity(pid),identity,'the worker still runs');
  assert.equal(hc('get','--json',started.worker).state,'live','in a terminal of its own');
});

test('a launch script restores the job directory override, which a Core terminal does not inherit',linux,async t=>{
  const jobs=directory(t);
  const {writeNativeLaunch}=await import('../src/platform/native-launch-environment.ts');
  for(const complete of [false,true]){
    const file=writeNativeLaunch(join(jobs,'..',`launch-${complete}.mjs`),'entry.mjs',[],{CRUCIBLE_LINUX_JOB_DIRECTORY:jobs},complete);
    assert.ok(readFileSync(file,'utf8').includes(`"CRUCIBLE_LINUX_JOB_DIRECTORY":${JSON.stringify(jobs)}`),file);
  }
});

test('the worker reads the state of a job itself, without starting a program for each question (#1096)',linux,async t=>{
  directory(t);
  const {default:childProcess}=await import('node:child_process');
  const {syncBuiltinESMExports}=await import('node:module');
  const {attachWorkerJob,inspectWorkerJob,readProcessIdentity,workerJobMembership}=await import('../src/platform/windows-job.ts');
  const child=childProcess.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  t.after(()=>{child.kill('SIGKILL');});
  const identity=readProcessIdentity(child.pid!)!,id='question-'+child.pid;
  attachWorkerJob(id,child.pid!,identity);
  const started=t.mock.method(childProcess,'execFileSync',()=>{throw Error('started a program');});
  syncBuiltinESMExports();
  t.after(()=>{started.mock.restore();syncBuiltinESMExports();});
  assert.equal(workerJobMembership(id,child.pid!,identity),'owned');
  assert.equal(workerJobMembership(id,child.pid!,'1'),'foreign');
  assert.equal(workerJobMembership(id,process.pid,readProcessIdentity(process.pid)!),'unowned');
  assert.equal(inspectWorkerJob(id),1);
  assert.equal(inspectWorkerJob('question-none'),-1);
  const exited=new Promise(resolve=>child.once('exit',resolve));
  child.kill('SIGKILL');await exited;
  for(const end=Date.now()+5000;Date.now()<end&&inspectWorkerJob(id)>=0;)await delay(25);
  assert.equal(inspectWorkerJob(id),-1);
  assert.equal(workerJobMembership(id,child.pid!,identity),'absent');
  assert.equal(started.mock.callCount(),0);
});

// The keeper looks forty times a second. Reading every process each time used 6% of a core for each running job.
test('a look between two full ones finds what a tree started, without its threads and without other processes',linux,async t=>{
  const {JobTree}=await import('../src/platform/linux-job.ts');
  const {linuxProcessIdentity}=await import('../src/platform/linux-process-identity.ts');
  const {spawn}=await import('node:child_process');
  const base=mkdtempSync(join(tmpdir(),'hf-job-tree-')),file=join(base,'pids');
  const script=`const {spawn}=require('node:child_process'),{Worker}=require('node:worker_threads');
const grandchild=spawn('/bin/sleep',['60'],{detached:true,stdio:'ignore'});
new Worker('setInterval(()=>{},1000)',{eval:true});
require('node:fs').writeFileSync(${JSON.stringify(file)},String(grandchild.pid));setInterval(()=>{},1000);`;
  const other=spawn('/bin/sh',['-c','sleep 60 & echo $!'],{stdio:['ignore','pipe','ignore']});
  const record={version:1 as const,name:'tree',root:{pid:process.pid,identity:linuxProcessIdentity(process.pid)!},members:[]};
  const pids=(tree:InstanceType<typeof JobTree>,now=0)=>tree.update(record,now).map(member=>member.pid);
  const stray=Number(await new Promise<string>(resolve=>other.stdout.once('data',data=>resolve(String(data)))));
  await new Promise(resolve=>other.once('exit',resolve));
  const tree=new JobTree();
  assert.ok(!pids(tree).includes(stray),'an orphan of an earlier program is not in the tree');
  const child=spawn(process.execPath,['-e',script],{stdio:'ignore'});
  let grandchild=0;
  t.after(()=>{for(const pid of [grandchild,stray,child.pid!])try{if(pid)process.kill(pid,'SIGKILL');}catch{/* Already gone. */}rmSync(base,{recursive:true,force:true});});
  let seen:number[]=[];
  const until=async(done:()=>boolean)=>{const end=Date.now()+10_000;while(!done()){assert.ok(Date.now()<end,'seen '+seen);await delay(25);seen=pids(tree);}};
  await until(()=>existsSync(file)&&readFileSync(file,'utf8')!==''&&seen.includes(Number(readFileSync(file,'utf8'))));
  grandchild=Number(readFileSync(file,'utf8'));
  await delay(200);
  assert.deepEqual(pids(tree).toSorted((a,b)=>a-b),[child.pid!,grandchild].toSorted((a,b)=>a-b));
  const ended=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGKILL');await ended;
  assert.ok(pids(tree).includes(grandchild),'an orphan stays in the tree it started in');
});
