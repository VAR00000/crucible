import './require-harness.ts';
import assert from 'node:assert/strict';
import {launchFixtureSync} from './fixture-process.ts';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,watch,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {linuxJobDirectory} from '../src/platform/linux-job.ts';
import {linuxProcessEnded,readLinuxProcess} from '../src/platform/linux-process-identity.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {FactoryStore} from '../src/store.ts';
import {WatchDelivery} from '../src/superagent/watch-delivery.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {bindSuperagentWake,stopOwnedProcess} from '../src/platform/windows-job.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';
import {registerProject} from './superagent-fixture.ts';
const linux=process.platform==='linux';
const linuxTest=(name:string,run:(t:TestContext)=>void|Promise<void>)=>test(name,{skip:!linux&&'Linux twin of the Windows launcher and containment checks'},run);

/** Linux launchers need owner-only parents, which the shared temporary directory never has. */
function privateDirectory(t:TestContext){
  const directory=mkdtempSync(join(homedir(),'.crucible-test-launcher-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  return directory;
}
function script(path:string,content:string){writeFileSync(path,content);chmodSync(path,0o755);return path;}
/** Linux: a script stands in for the harness, since a CI Node can live below a world-writable tool cache. */
const nodeLauncher=(t:TestContext)=>linux
  ?script(join(privateDirectory(t),'agent'),'#!/bin/sh\nexec \''+process.execPath+'\' "$@"\n')
  :process.execPath;
/** A launcher `--launcher auto` can find: Windows searches the working directory, Linux only PATH. */
function discoverable(t:TestContext,state:string){
  if(!linux){
    writeFileSync(join(state,'codex.exe'),'An executable discovery marker. It is never invoked.');
    return {};
  }
  const directory=privateDirectory(t);
  for(const name of ['codex','claude','copilot'])script(join(directory,name),'#!/bin/sh\nexit 1\n');
  return {PATH:directory+delimiter+process.env.PATH};
}

const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
const launcherSource=String.raw`
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {launchFixtureSync} from ${JSON.stringify(new URL('./fixture-process.ts',import.meta.url).href)};
import {randomUUID} from 'node:crypto';
import {appendFileSync,existsSync,readFileSync,watch,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
const [mode,state,cli,preload,skill]=process.argv.slice(2);
const name=process.env.CRUCIBLE_SUPERAGENT_NAME;
const token=process.env.CRUCIBLE_SUPERAGENT_TOKEN;
const resumed=process.env.CRUCIBLE_SUPERAGENT_SESSION;
const session=resumed??randomUUID();
const prompt=readFileSync(0,'utf8').trim();
const event=/^Use the crucible-superagent skill to handle watcher event ([a-f\d-]{36})\.$/.exec(prompt)?.[1];
const log=entry=>appendFileSync(join(state,'launches.jsonl'),JSON.stringify({name,pid:process.pid,event,session,resumed:resumed??null,...entry})+'\n');
const redact=value=>value==null?null:token?value.replaceAll(token,'[credential redacted]'):value;
process.on('uncaughtExceptionMonitor',error=>log({kind:'launcher-failed',error:redact(error.stack??String(error))}));
assert.ok(event);
assert.ok(name && token && process.env.CRUCIBLE_SUPERAGENT_RUN);
assert.equal(process.cwd().toLowerCase(),state.toLowerCase());
assert.equal(process.env.SUPERAGENT_TEST_SECRET,undefined);
const childEnv={...process.env,HERDR_FACTORY_DASHBOARD:'off',HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'};
const call=(command,args,env)=>{
  const started=performance.now();
  const aclTrace=join(state,'acl-'+randomUUID()+'.json');
  log({kind:'command-started',command});
  const result=launchFixtureSync(process.execPath,['--no-warnings','--import',preload,cli,...args],
    {cwd:state,env:{...env,WATCH_FIXTURE_ACL_TRACE:aclTrace}});
  const acl=existsSync(aclTrace)?JSON.parse(readFileSync(aclTrace,'utf8')):null;
  log({kind:'command-exited',command,exitCode:result.status,signal:result.signal,stderr:redact(result.stderr),
    error:redact(result.diagnostic),elapsedMs:Math.round(performance.now()-started),acl});
  return result;
};
const run=(...args)=>call(args[0]==='superagent'?args.slice(0,2).join(' '):args[0],[...args,'--as',name,'--state',state],childEnv);
const waitForFile=filename=>new Promise((resolve,reject)=>{
  const file=join(state,filename),changed=watch(state,check).once('error',reject);
  function check(){if(existsSync(file)){changed.close();resolve();}}
  check();
});
log({kind:'launch'});
if(mode==='authority'){
  await waitForFile('owner-tested');
  const goal=readFileSync(join(state,'goal.txt'),'utf8');
  const args=['cancel','--intake',goal];
  const refused=run(...args);
  const dropped=Object.fromEntries(Object.entries(childEnv).filter(([key])=>!key.startsWith('CRUCIBLE_')));
  const retry=call('cancel without credentials',[...args,'--state',join(state,'other')],dropped);
  const preview=call('preview without credentials',['dashboard','--no-open','--state',join(state,'other')],
    {...dropped,HF_DASHBOARD_PREVIEW:'1'});
  assert.equal(preview.status,1);
  assert.match(preview.stderr,/Use --as.*ask the owner/i);
  for(const [command,...args] of [
    ['superagent','permissions',name,'--grant','start','--project','sample'],
    ['submit',join(state,'crucible.json'),join(state,'brief.json')],
    ['intake',join(state,'crucible.json'),join(state,'request.txt')],
  ]){
    const denied=call(command+' without credentials',[command,...args,'--state',state],dropped);
    assert.equal(denied.status,1,denied.stdout||denied.stderr);
    assert.match(denied.stderr,/Use --as.*ask the owner/i);
  }
  log({kind:'authority',refused:refused.status,refusal:redact(refused.stderr),retried:retry.status,retryError:redact(retry.stderr)});
}
if(mode==='fail'||mode==='session'&&resumed&&readFileSync(join(state,'resume.txt'),'utf8')==='fail'){
  console.log(token);console.error(token);process.exit(9);
}
if(mode==='session'&&resumed&&readFileSync(join(state,'resume.txt'),'utf8')==='missing')process.exit(75);
console.log(JSON.stringify({session}));
if(mode==='hang'){
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
  log({kind:'descendant',child:child.pid});
  setInterval(()=>{},1000);
}
if(mode==='answer'||mode==='claim'){
  const entry=readFileSync(skill,'utf8');
  const link=/\]\((\.\.\/crucible-holds\/SKILL\.md)\)/.exec(entry)?.[1];
  assert.ok(link,'The watcher entry must direct the launcher to the holds skill');
  const text=readFileSync(join(dirname(skill),link),'utf8');
  for(const command of ['claim','brief','answer','note'])assert.ok(text.includes('crucible superagent '+command));
  const claimed=run('superagent','claim',event,'--json');
  if(claimed.status!==0){
    const claimConflict=/being handled by/.test(claimed.stderr??'');
    log({kind:'claim-refused',claimConflict});
    process.exit(claimConflict?0:1);
  }
  log({kind:'claimed'});
  if(mode==='claim')setInterval(()=>{},1000);
  else {
    await waitForFile('answer-ready');
    const checked=(...args)=>{
      const result=run(...args);
      assert.equal(result.status,0,result.error?.message??result.stderr);
      return result.stdout;
    };
    const brief=JSON.parse(checked('superagent','brief',event,'--json'));
    assert.equal(brief.event.id,event);
    assert.ok(brief.goal);
    assert.ok(brief.commands.some(command=>command.includes('superagent answer')));
    const steering=readFileSync(brief.steering.find(file=>file.endsWith('CONTEXT.md')),'utf8');
    const [,format,reason]=/^Format: (\w+)\r?\n(.+)$/m.exec(steering);
    const file=join(state,name+'-decision.json');
    writeFileSync(file,JSON.stringify({decision:'Use '+format+'.',reason}));
    checked('superagent','answer',event,file,'--json');
    checked('superagent','note','The hold is answered.','--json');
    checked('watch','list');
    log({kind:'handled'});
  }
}
if(mode==='hang'||mode==='leak') {
  console.log(token);
  console.error(token);
}
`;

type LauncherEntry={kind:string;name:string;pid:number;event:string;session:string;resumed:string|null;child?:number;claimConflict?:boolean;
  command?:string;exitCode?:number;elapsedMs?:number;acl?:{starts:number;elapsedMs:number};
  refused?:number;refusal?:string;retried?:number;retryError?:string};

const aclTraceSource=String.raw`
import childProcess from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const trace=process.env.WATCH_FIXTURE_ACL_TRACE;
if(trace){
  let starts=0,elapsedMs=0;
  function measure(file,args){
    const powershell=/(?:^|[\\/])powershell(?:\.exe)?$/i.test(file);
    if(!powershell&&args?.[0]!=='watch-acl')return;
    if(powershell)starts++;
    const beginning=performance.now();
    return ()=>{elapsedMs+=performance.now()-beginning;};
  }
  const timed=run=>(file,args,options)=>{
    const done=measure(file,args);
    try {return run(file,args,options);} finally {done?.();}
  };
  childProcess.execFileSync=timed(childProcess.execFileSync);
  childProcess.spawnSync=timed(childProcess.spawnSync);
  const spawn=childProcess.ChildProcess.prototype.spawn;
  childProcess.ChildProcess.prototype.spawn=function(options){
    const done=measure(options.file,options.args?.slice(1));
    if(done)this.once('close',done);
    return spawn.call(this,options);
  };
  syncBuiltinESMExports();
  process.once('exit',()=>writeFileSync(trace,JSON.stringify({starts,elapsedMs:Math.round(elapsedMs)})));
}
`;

function fixture(t:TestContext){
  const state=mkdtempSync(join(requireHookFixtureRoot(),'crucible-superagent-wake-'));
  const home=mkdtempSync(join(tmpdir(),'crucible-superagent-home-'));
  const profile={LOCALAPPDATA:home,USERPROFILE:home,CODEX_HOME:join(home,'.codex')};
  const script=join(state,'agent-double.mjs'),preload=join(state,'workflow-double.mjs'),receipt=join(state,'decision-receipt.json');
  const skill=join(home,'.agents','skills','crucible-superagent','SKILL.md');
  writeFileSync(script,launcherSource);
  const workflow='import {writeFileSync} from "node:fs";\n'+
    'export async function requestTemporalSuperagentDecision(_store, goal, _address, outcome, hold, key, decision, actor, fence){\n'+
    '  fence(); writeFileSync('+JSON.stringify(receipt)+',JSON.stringify({goal,outcome,hold,key,decision,actor}),{flag:"wx"});\n}'+
    'export async function requestTemporalControl(_store, goal) { return {goal,cancelled:true}; }';
  writeFileSync(preload,aclTraceSource+'import {registerHooks} from "node:module";\nregisterHooks({resolve(specifier,context,next){\n'+
    '  if(specifier.endsWith("/temporal-delegation.ts")&&context.parentURL.endsWith("/src/cli.ts"))\n'+
    '    return {url:'+JSON.stringify('data:text/javascript,'+encodeURIComponent(`
      export function processTemporalConsoleTurn(){throw Error('Unexpected planning dispatch');}
      export function delegateSelectedTemporalIntake(){throw Error('Unexpected goal dispatch');}`))+',shortCircuit:true};\n'+
    '  if(specifier.endsWith("/temporal-assignment-status.ts")&&/\\/src\\/(?:superagent\\/superagent-)?cli\\.ts$/.test(context.parentURL))\n'+
    '    return {url:'+JSON.stringify('data:text/javascript,'+encodeURIComponent(workflow))+',shortCircuit:true};\n'+
    '  return next(specifier,context);\n}});');
  const queue=new WatchQueue(state,{busyMs:750});
  const clock={now:Date.now()};
  const delivery=new WatchDelivery(queue,{now:()=>clock.now,env:{...process.env,...profile,SUPERAGENT_TEST_SECRET:'private'}});
  t.after(async()=>{
    await delivery.stop();
    queue.close();
    rmSync(state,{recursive:true,force:true});
    rmSync(home,{recursive:true,force:true});
  });
  const launcher=nodeLauncher(t);
  const run=(args:string[],tail:string[]=[],env:NodeJS.ProcessEnv={})=>launchFixtureSync(process.execPath,['--no-warnings','--import',pathToFileURL(preload).href,cli,...args,'--state',state,...(tail.length?['--',...tail]:[])],
    {cwd:state,env:{...process.env,...profile,...env}});
  const install=(name:string,mode:string,limits:string[]=[])=>{
    const result=run(['superagent','install',name,'--tool','codex','--launcher',launcher,'--launcher-cwd',state,
      '--launcher-protocol','--json',...limits],[script,mode,state,cli,pathToFileURL(preload).href,skill]);
    assert.equal(result.status,0,result.diagnostic);
    return JSON.parse(result.stdout) as {tokenFile:string};
  };
  const logFile=join(state,'launches.jsonl');
  const entries=():LauncherEntry[]=>existsSync(logFile)?readFileSync(logFile,'utf8').split('\n').slice(0,-1).map(line=>JSON.parse(line)):[];
  const waitFor=async<T>(active:Promise<void>,step:string,match:(entries:LauncherEntry[])=>T|undefined)=>{
    const reached=Promise.withResolvers<T>();
    const inspect=(settled=false)=>{
      try{
        const rows=entries(),result=match(rows);
        if(result!==undefined)reached.resolve(result);
        else if(settled||rows.some(row=>row.kind==='launcher-failed'))
          reached.reject(Error(`The launcher double did not report ${step}. ${JSON.stringify(rows)}`));
      }catch(error){reached.reject(error);}
    };
    const watcher=watch(state,(_event,file)=>{if(!file||file==='launches.jsonl')inspect();}).on('error',reached.reject);
    // Delivery bounds preflight and enforces the registered wake deadline, including its CLI descendants.
    void active.then(()=>inspect(true),reached.reject);
    try{
      inspect();
      return await reached.promise;
    }finally{watcher.close();}
  };
  const banner=(id:string,reason='A test warning.')=>queue.observe({time:new Date(clock.now).toISOString(),complete:false,active:[],
    uncertain:[],candidates:[{key:id,stable:true,event:{kind:'banner',project:null,goal:null,ticket:null,reason}}]});
  const hold=()=>{
    writeFileSync(join(home,'CONTEXT.md'),'Format: JSON\nThe API reads JSON.\n');
    const store=new FactoryStore(join(state,'factory.sqlite'));
    const project={id:'sample',repo:home,target:'main',checks:[]};
    const goal=store.createIntake(project.id,'Make the response consistent.',{project}).id;
    store.close();
    queue.observe({time:new Date(clock.now).toISOString(),complete:true,active:[goal],uncertain:[],candidates:[{
      key:'hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
      event:{kind:'needs-owner',project:project.id,goal,ticket:'#42',reason:'The ticket needs a decision.'},
    }]});
    return queue.superagents.snapshot(clock.now).events.find(item=>item.event.goal===goal)!.event.id;
  };
  const waking=(name='lookout')=>queue.superagents.snapshot(clock.now).registrations.find(row=>row.name===name)!.superagent!.waking!;
  return {state,home,queue,delivery,clock,run,install,entries,waitFor,banner,hold,receipt,waking};
}

function restrictWakeMarker(t:TestContext,pid:number,access:'unreadable'|'wrong identity'){
  if(linux){
    // The Linux marker is a file in the job directory. A directory in its place cannot be read, even by root.
    const file=join(linuxJobDirectory(),'superagent-wake-'+pid+'.json');
    assert.ok(existsSync(file));
    const run=(JSON.parse(readFileSync(file,'utf8')) as {run:string}).run;
    rmSync(file);
    t.after(()=>rmSync(file,{recursive:true,force:true}));
    if(access==='unreadable')mkdirSync(file);
    else writeFileSync(file,JSON.stringify({identity:'0',run}));
    return;
  }
  const marker='Local\\crucible-superagent-wake-'+pid;
  const script=access==='unreadable'?`
    $map=[IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting('${marker}', 'ReadPermissions, ChangePermissions')
    try {
      $security=$map.GetAccessControl()
      $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
      $security.AddAccessRule([Security.AccessControl.AccessRule[IO.MemoryMappedFiles.MemoryMappedFileRights]]::new($sid, 'Read', 'Deny'))
      $map.SetAccessControl($security)
      try {
        [IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting('${marker}', 'Read').Dispose()
        throw 'The fixture wake marker is still readable'
      } catch [UnauthorizedAccessException] {}
    } finally { $map.Dispose() }
  `:`
    $map=[IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting('${marker}', 'ReadWrite')
    try {
      $view=$map.CreateViewAccessor()
      try { $view.Write(0, [long]0) } finally { $view.Dispose() }
    } finally { $map.Dispose() }
  `;
  const result=launchFixtureSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'\n"+script]);
  assert.equal(result.status,0,result.diagnostic);
}

for(const access of ['readable','unreadable','wrong identity'] as const)test(
  'a descendant without credentials cannot act as owner (wake marker '+access+')',async t=>{
  const f=fixture(t);
  f.install('lookout','authority');
  const event=f.hold(),goal=f.queue.superagents.event(event).event.goal!;
  writeFileSync(join(f.state,'goal.txt'),goal);
  const config=join(f.state,'crucible.json'),brief=join(f.state,'brief.json'),request=join(f.state,'request.txt');
  const store=new FactoryStore(join(f.state,'factory.sqlite'));
  try{
    const project={...store.project('sample'),configFile:config,checks:[{name:'check',kind:'test' as const,executable:process.execPath,args:['-v']}]};
    store.registerProject(project);
    writeFileSync(config,JSON.stringify(project));
  }finally{store.close();}
  writeFileSync(brief,JSON.stringify({outcome:'Use JSON.',acceptance:['The response is JSON.']}));
  writeFileSync(request,'Use JSON.');
  const ownerCommand=['cancel','--intake',goal];
  const active=f.delivery.pump();
  try{
    await f.waitFor(active,'wake startup',rows=>rows.find(entry=>entry.kind==='launch'));
    const [wake]=f.queue.superagents.activeWakes();
    assert.ok(wake?.pid&&wake.identity);
    assert.throws(()=>bindSuperagentWake(wake.id,wake.pid!,String(BigInt(wake.identity!)-1n)),/wake root changed/i);
    assert.equal(f.run(ownerCommand).status,0,'the fixture owner shell can cancel during the wake');
    if(access!=='readable')restrictWakeMarker(t,wake.pid,access);
    assert.equal(f.run(ownerCommand).status,0,'an unrelated wake marker does not restrict the owner shell');
  }finally{
    writeFileSync(join(f.state,'owner-tested'),'');
    await active;
  }
  const receipt=f.entries().find(entry=>entry.kind==='authority');
  assert.ok(receipt,JSON.stringify(f.entries()));
  assert.equal(receipt.refused,1,JSON.stringify(f.entries()));
  assert.match(receipt.refusal??'',/missing permission 'cancel'/i);
  assert.equal(receipt.retried,1,JSON.stringify(f.entries()));
  assert.equal(receipt.retryError?.trim(),'Use --as <name> in a superagent session or ask the owner to run this command.');
  assert.equal(existsSync(join(f.state,'other','factory.sqlite')),false);
  assert.equal(f.queue.superagents.get('lookout').startGrants,undefined);
  assert.equal(f.queue.superagents.log().some(row=>row.superagent==='owner'&&['grant start','submit','intake'].includes(row.action)),false);
  const markerOnly=f.run(ownerCommand,[],{CRUCIBLE_SUPERAGENT_NAME:'lookout'});
  assert.equal(markerOnly.status,1);
  assert.match(markerOnly.stderr,/--as.*ask the owner/i);
});

test('one wake handles a burst while the rest of the events wait durably',async t=>{
  const f=fixture(t),start=f.clock.now;
  f.install('lookout','leak',['--min-interval-seconds','60']);
  for(let n=0;n<10;n++){
    f.clock.now=start+n*6_000;
    f.banner('banner-'+n);
    await f.delivery.pump();
  }
  assert.equal(f.entries().filter(entry=>entry.kind==='launch').length,1);
  assert.equal(f.queue.superagents.snapshot(f.clock.now).events.filter(row=>row.event.kind==='banner'&&row.status==='pending').length,10);
  assert.equal(f.queue.superagents.snapshot(f.clock.now).events.filter(row=>row.event.kind==='escalation').length,0);
  f.clock.now=start+60_000;
  await f.delivery.pump();
  assert.equal(f.entries().filter(entry=>entry.kind==='launch').length,2);
});

for(const mode of ['ready','paused','hourly cap','daily cap','within interval','past deadline','detector offline'] as const)
test(`owner wake for an automatic superagent that is ${mode}`,async t=>{
  const f=fixture(t),start=f.clock.now;
  f.install('lookout','leak',['--pickup-seconds','120','--listening-seconds','1','--min-interval-seconds',
    mode==='past deadline'?'180':'60',...(mode==='hourly cap'?['--runs-per-hour','1']:mode==='daily cap'?['--runs-per-day','1']:[])]);
  if(mode==='paused')f.queue.superagents.pause('lookout',true,start);
  if(['hourly cap','daily cap','within interval','past deadline'].includes(mode)){
    f.banner('previous-run');
    await f.delivery.pump();
    assert.equal(f.entries().filter(entry=>entry.kind==='launch').length,1);
    f.clock.now+=2_000;
  }
  assert.equal(f.queue.superagents.get('lookout',f.clock.now).listening,false);
  if(mode!=='detector offline')f.queue.reportDetector();
  const event=f.hold(),deadline=f.clock.now+120_000;
  const ownerWakes=()=>f.queue.wakeEventsAfter(0).holds.filter(row=>row.ownerWake);
  if(mode!=='ready'&&mode!=='within interval'){
    assert.deepEqual(ownerWakes().map(row=>row.id),[event]);
    return;
  }
  assert.deepEqual(ownerWakes(),[]);
  if(mode==='within interval'){
    await f.delivery.pump();
    assert.equal(f.entries().filter(entry=>entry.event===event&&entry.kind==='launch').length,0);
    f.clock.now=start+60_000;
  }
  await f.delivery.pump();
  assert.equal(f.entries().filter(entry=>entry.event===event&&entry.kind==='launch').length,1);
  f.queue.tickSuperagent(deadline-1);
  assert.deepEqual(ownerWakes(),[]);
  f.queue.tickSuperagent(deadline);
  f.queue.tickSuperagent(deadline+1);
  const [wake]=ownerWakes();
  assert.equal(ownerWakes().length,1);
  assert.equal(wake?.kind,'escalation');
  assert.equal(wake?.reason,'Pick-up deadline missed.');
  assert.equal(f.queue.ownerWakeTarget(event).event,wake?.id);
});

test('wake caps escalate once and retry when capacity returns, preserving an owner pause',async t=>{
  const f=fixture(t);
  const start=f.clock.now;
  f.queue.register({name:'owner-watch',events:['escalation']});
  f.install('lookout','leak',['--min-interval-seconds','1','--runs-per-hour','1','--runs-per-day','2','--pickup-seconds','86400']);
  const launches=()=>f.entries().filter(entry=>entry.kind==='launch').map(entry=>entry.event);
  const banner=(name:string)=>{
    f.banner(name,name);
    return f.queue.superagents.snapshot(f.clock.now).events.find(row=>row.event.reason===name)!.event.id;
  };
  const first=banner('first warning');
  await f.delivery.pump();
  f.clock.now=start+1_000;
  const second=banner('second warning');
  await f.delivery.pump();
  const reader=new WatchQueue(f.state);
  try{
    assert.deepEqual(launches(),[first]);
    assert.equal(f.waking().pausedReason,null);
    assert.equal(f.waking().cooldownUntil,new Date(start+3_600_000).toISOString());
    const notice=await reader.wait('owner-watch',{timeoutMs:0});
    assert.match(notice?.reason??'',/hourly wake limit/);
    assert.equal(notice?.relatedEvent,second);
    f.clock.now=start+3_599_999;
    await f.delivery.pump();
    assert.equal(await reader.wait('owner-watch',{timeoutMs:0}),undefined);
    assert.deepEqual(launches(),[first]);
    f.clock.now=start+3_600_000;
    await f.delivery.pump();
    assert.deepEqual(launches(),[first,second]);
    f.clock.now+=1_000;
    banner('third warning');
    // The hourly warning is also a subscribed event, so the daily cap may update it in place.
    await f.delivery.pump();
    assert.equal(f.waking().cooldownUntil,new Date(start+86_400_000).toISOString());
    f.queue.superagents.pause('lookout',true,f.clock.now);
    f.clock.now=start+86_400_000;
    await f.delivery.pump();
    assert.deepEqual(launches(),[first,second]);
    assert.equal(f.queue.superagents.paused('lookout'),true);
  }finally{reader.close();}
});

test('a later escalation cause updates the existing banner for the same event',t=>{
  const f=fixture(t),start=f.clock.now;
  f.install('lookout','leak',['--min-interval-seconds','1','--runs-per-hour','1','--pickup-seconds','120']);
  const owner={pid:process.pid,identity:processIdentity(process.pid)!};
  f.banner('first');
  const first=f.queue.reserveSuperagentWake('lookout',owner,start)!;
  assert.equal(f.queue.startSuperagentWake(first.run,owner.pid,owner.identity),true);
  const actor={name:first.run.name,run:first.run.id};
  f.queue.superagents.claim(first.run.event,actor,start);
  f.queue.superagents.complete(first.run.event,actor,'Checked the warning.',start);
  f.queue.finishSuperagentWake(first.run,'finished',start);
  f.clock.now+=1_000;
  f.banner('second');
  assert.equal(f.queue.reserveSuperagentWake('lookout',owner,f.clock.now),undefined);
  const notices=(now:number)=>f.queue.superagents.snapshot(now).events.filter(row=>row.event.kind==='escalation');
  const [cap]=notices(f.clock.now);
  assert.match(cap?.event.reason??'',/hourly wake limit/);
  assert.deepEqual(notices(f.clock.now+120_000).map(({event})=>[event.id,event.reason]),
    [[cap!.event.id,'Pick-up deadline missed.']]);
});

for(const deferred of [false,true])test(deferred?
  'wake limits and launcher timeouts leave a deferred needs-owner wake to the pick-up deadline':
  'a timed-out wake updates the cap banner for an immediately surfaced hold',t=>{
  const f=fixture(t),start=f.clock.now;
  f.install('lookout','leak',['--min-interval-seconds','1','--runs-per-hour','1','--pickup-seconds','7200','--max-run-seconds','30']);
  const owner={pid:process.pid,identity:processIdentity(process.pid)!};
  if(deferred)f.queue.reportDetector(start);
  f.banner('first');
  const hold=f.hold();
  const first=f.queue.reserveSuperagentWake('lookout',owner,start)!;
  assert.notEqual(first.run.event,hold);
  assert.equal(f.queue.startSuperagentWake(first.run,owner.pid,owner.identity),true);
  const actor={name:first.run.name,run:first.run.id};
  f.queue.superagents.claim(first.run.event,actor,start);
  f.queue.superagents.complete(first.run.event,actor,'Checked the warning.',start);
  f.queue.finishSuperagentWake(first.run,'finished',start);
  assert.equal(f.queue.ownerWakeTarget(hold).event,deferred?null:hold);

  f.clock.now=start+1_000;
  assert.equal(f.queue.reserveSuperagentWake('lookout',owner,f.clock.now),undefined);
  const notices=()=>f.queue.superagents.snapshot(f.clock.now).events.filter(row=>row.event.kind==='escalation');
  const cap=notices()[0];
  if(deferred){
    assert.equal(f.waking().cooldownUntil,new Date(start+3_600_000).toISOString());
    assert.equal(f.queue.ownerWakeTarget(hold).event,null);
    assert.deepEqual(notices(),[]);
  }else{
    assert.equal(cap?.event.relatedEvent,hold);
    assert.match(cap!.event.reason,/hourly wake limit/);
  }

  f.clock.now=start+3_600_000;
  const resumed=f.queue.reserveSuperagentWake('lookout',owner,f.clock.now)!;
  assert.equal(resumed.run.event,hold);
  assert.equal(f.queue.startSuperagentWake(resumed.run,owner.pid,owner.identity),true);
  f.clock.now=resumed.run.deadline;
  f.queue.finishSuperagentWake(resumed.run,'timed-out',f.clock.now);
  const reason='The superagent exceeded its maximum run duration and was stopped.';
  assert.equal(f.waking().pausedReason,reason);
  if(deferred){
    f.clock.now=start+7_200_000-1;
    f.queue.tickSuperagent(f.clock.now);
    assert.equal(f.queue.ownerWakeTarget(hold).event,null);
    assert.deepEqual(notices(),[]);
    f.clock.now++;
    f.queue.tickSuperagent(f.clock.now);
    const [wake]=f.queue.wakeEventsAfter(0).holds.filter(row=>row.ownerWake);
    assert.ok(wake);
    assert.equal(wake.reason,'Pick-up deadline missed.');
    assert.equal(f.queue.ownerWakeTarget(hold).event,wake.id);
  }else assert.deepEqual(notices().map(({event})=>[event.id,event.relatedEvent,event.superagent,event.reason]),
    [[cap!.event.id,hold,'lookout',reason]]);
});

test('consecutive launcher failures pause and escalate across hours and supervisor restarts (intended, test updated: the failure cap precedes pick-up expiry)',async t=>{
  const f=fixture(t);
  const start=f.clock.now;
  f.queue.register({name:'owner-watch',events:['escalation']});
  f.install('lookout','fail',['--min-interval-seconds','7200','--pickup-seconds','86400']);
  f.banner('retry');
  const owner={pid:process.pid,identity:processIdentity(process.pid)!},offered:string[]=[];
  assert.ok(owner.identity);
  for(let n=0;n<6;n++){
    f.clock.now=start+n*7_200_000;
    const queue=new WatchQueue(f.state);
    try {
      const admission=queue.reserveSuperagentWake('lookout',owner,f.clock.now);
      if(!admission)continue;
      assert.equal(queue.startSuperagentWake(admission.run,owner.pid,owner.identity),true);
      offered.push(admission.run.event);
      queue.finishSuperagentWake(admission.run,'failed',f.clock.now);
    }finally{queue.close();}
  }
  assert.equal(offered.length,3);
  assert.match(f.waking().pausedReason??'',/consecutive.*fail/i);
  const notice=await f.queue.wait('owner-watch',{timeoutMs:0});
  assert.ok(offered.every(event=>event===notice?.relatedEvent));
  f.queue.reportDetector();
  const hold=f.hold();
  assert.equal(f.queue.ownerWakeTarget(hold).event,hold);
  assert.match(notice?.reason??'',/consecutive.*fail/i);
  assert.equal(await f.queue.wait('owner-watch',{timeoutMs:0}),undefined);
  assert.equal(f.queue.superagents.snapshot(f.clock.now).events.find(row=>row.event.id===notice?.relatedEvent)?.status,'pending');
});

test('a failed wake says why, without credentials, and a reinstall with another launcher is what wakes from then on (#1090, #1091)',async t=>{
  const f=fixture(t),settings=['--min-interval-seconds','1','--runs-per-hour','8'];
  const failed=()=>JSON.parse(f.run(['superagent','log','--json']).stdout).filter((entry:{action:string;result:string})=>entry.action==='superagent wake'&&entry.result==='failed');
  const token=readFileSync(f.install('lookout','fail',settings).tokenFile,'utf8').trim();
  for(const label of ['one','two','three']){f.banner(label);await f.delivery.pump();f.clock.now+=1_000;}
  assert.deepEqual(failed().map((entry:{decision:string})=>entry.decision),Array(3).fill('The launcher ended with exit code 9: [credential redacted].'));
  assert.equal(f.waking().pausedReason,'The superagent launcher reached 3 consecutive wake failures. The launcher ended with exit code 9: [credential redacted].');
  // Another launcher starts its own count: its first failure does not pause it.
  f.install('lookout','fail');
  f.banner('again');
  await f.delivery.pump();
  f.clock.now+=1_000;
  assert.deepEqual([failed().length,f.waking().pausedReason],[4,null]);
  f.install('lookout','session',['--runs-per-day','9']);
  assert.deepEqual([f.waking().pausedReason,f.waking().limits.runsPerDay,f.waking().limits.runsPerHour],[null,9,8],'the limits that were not named stay');
  assert.equal(readFileSync(f.install('lookout','session').tokenFile,'utf8').trim(),token,'the identity stays');
  f.banner('four');
  await f.delivery.pump();
  assert.ok(f.waking().session,'the new launcher opened its session');
  assert.equal(failed().length,4);
});

test('a superagent without a launcher is woken once it is installed again with one (#1090)',async t=>{
  const f=fixture(t),plain=f.run(['superagent','install','lookout','--tool','codex','--json']);
  assert.equal(plain.status,0,plain.diagnostic);
  f.banner('before');
  await f.delivery.pump();
  assert.equal(f.entries().length,0);
  f.install('lookout','session',['--min-interval-seconds','1']);
  await f.delivery.pump();
  assert.ok(f.entries().some(entry=>entry.kind==='launch'),'the event that waited for a listener wakes it now');
  assert.ok(f.waking().session);
});

test('the end of a run on the old launcher does not pause the corrected one (#1090)',async t=>{
  const f=fixture(t);
  f.install('lookout','hang',['--max-run-seconds','30']);
  f.banner('hang');
  const active=f.delivery.pump();
  await f.waitFor(active,'descendant startup',rows=>rows.find(entry=>entry.kind==='descendant'));
  f.queue.changeSuperagentLauncher('lookout',{executable:process.execPath,cwd:f.state,args:['corrected'],protocol:true},{},f.clock.now+1_000);
  f.clock.now+=30_000;
  await f.delivery.pump();
  await active;
  assert.equal(f.waking().pausedReason,null);
  assert.equal(f.queue.superagents.launcherFolder('lookout'),f.state,'the folder it is woken in');
});

linuxTest('a helper that Copilot leaves running holds neither a finished nor a failed wake (#1091)',async t=>{
  const f=fixture(t),directory=privateDirectory(t),home=join(directory,'copilot-home');
  const program=join(directory,'copilot.cjs');
  writeFileSync(program,`
    const {appendFileSync,existsSync,mkdirSync}=require('node:fs'),{join}=require('node:path');
    const at=name=>process.argv[process.argv.indexOf(name)+1],folder=join(process.env.COPILOT_HOME,'session-state',at('--session-id'));
    require('node:child_process').spawn('/bin/sleep',['20'],{stdio:['ignore','ignore','inherit'],detached:true}).unref();
    if(process.argv[2]==='bad'){console.error('error: unknown option bad');process.exitCode=2;}
    else{
      mkdirSync(folder,{recursive:true});
      if(!existsSync(join(folder,'events.jsonl')))appendFileSync(join(folder,'events.jsonl'),JSON.stringify({type:'session.start',data:{sessionId:at('--session-id')}})+'\\n');
      appendFileSync(join(folder,'events.jsonl'),JSON.stringify({type:'user.message',data:{content:at('--prompt')}})+'\\n');
    }`);
  const copilot=script(join(directory,'copilot'),`#!/bin/sh\nexec '${process.execPath}' '${program}' "$@"\n`);
  const before=process.env.COPILOT_HOME;
  process.env.COPILOT_HOME=home;
  t.after(()=>{if(before===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=before;});
  const queue=f.queue,delivery=new WatchDelivery(queue,{now:()=>f.clock.now,env:{...process.env,LOCALAPPDATA:f.home,USERPROFILE:f.home,COPILOT_HOME:home}});
  t.after(()=>delivery.stop());
  const install=(mode:string)=>{
    const result=f.run(['superagent','install','pilot','--tool','copilot','--launcher',copilot,'--launcher-cwd',f.state,'--min-interval-seconds','1','--json'],[mode],{COPILOT_HOME:home});
    assert.equal(result.status,0,result.diagnostic);
  };
  for(const [mode,result] of [['good','finished'],['bad','failed']] as const){
    install(mode);
    f.banner(mode);
    const started=performance.now();
    await delivery.pump();
    assert.ok(performance.now()-started<10_000,'the wake waited for the helper');
    const wake=queue.superagents.log().find(entry=>entry.action==='superagent wake');
    assert.deepEqual([wake?.result,wake?.decision],[result,mode==='bad'?'The launcher ended with exit code 2: error: unknown option bad.':null]);
    f.clock.now+=2_000;
  }
});

test('a refused skill refresh leaves the launcher as it is (#1090)',async t=>{
  const f=fixture(t);
  f.install('lookout','session');
  const instructions=join(f.home,'.codex','AGENTS.md');
  writeFileSync(instructions,readFileSync(instructions,'utf8').replace('<!-- Crucible superagent -->','$&\nMy own line.'));
  const refused=f.run(['superagent','install','lookout','--tool','codex','--launcher',nodeLauncher(t),'--launcher-cwd',f.home]);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/local changes/);
  assert.equal(f.queue.superagents.launcherFolder('lookout'),f.state);
});

test('a wake past its maximum is stopped with its descendants and escalated',async t=>{
  const f=fixture(t);
  f.install('lookout','hang',['--max-run-seconds','30']);
  f.banner('hang');
  const active=f.delivery.pump();
  const started=await f.waitFor(active,'descendant startup',rows=>rows.find(entry=>entry.kind==='descendant'));
  const identity=processIdentity(started.pid),descendant=processIdentity(started.child!);
  assert.ok(identity&&descendant);
  f.banner('during-run');
  await f.delivery.pump();
  assert.equal(f.entries().filter(entry=>entry.kind==='launch').length,1);
  f.clock.now+=30_000;
  await f.delivery.pump();
  await active;
  assert.notEqual(processIdentity(started.pid),identity);
  assert.notEqual(processIdentity(started.child!),descendant);
  assert.match(f.waking().pausedReason??'',/duration/i);
  assert.ok(f.queue.superagents.snapshot(f.clock.now).events.some(row=>row.event.kind==='escalation'&&/duration/i.test(row.event.reason)));
});

test('a killed claimant escalates at its handling deadline under the injected clock',async t=>{
  const f=fixture(t);
  f.queue.register({name:'owner-watch',events:['escalation']});
  f.install('lookout','claim',['--handling-seconds','60']);
  const event=f.hold(),active=f.delivery.pump();
  const claimed=await f.waitFor(active,'the claim result',rows=>rows.find(entry=>entry.kind==='claimed'||entry.kind==='claim-refused'));
  assert.equal(claimed.kind,'claimed',JSON.stringify(f.entries()));
  const claim=f.queue.superagents.snapshot(Date.now()).events.find(row=>row.event.id===event)?.claim;
  assert.ok(claim);
  const identity=processIdentity(claimed.pid);
  assert.ok(identity);
  assert.equal(stopOwnedProcess(claimed.pid,identity),'stopped');
  await active;
  const deadline=Date.parse(claim.since)+60_000;
  f.queue.tickSuperagent(deadline-1);
  assert.equal(await f.queue.wait('owner-watch',{timeoutMs:0}),undefined);
  f.queue.tickSuperagent(deadline);
  const notice=await f.queue.wait('owner-watch',{timeoutMs:0});
  assert.equal(notice?.relatedEvent,event);
  assert.match(notice.reason,/Handling deadline/);
  assert.equal(f.queue.superagents.snapshot(deadline).events.find(row=>row.event.id===event)?.status,'unhandled');
});

test('install resolves the selected native launcher to a fixed executable before the first wake',t=>{
  const f=fixture(t),env=discoverable(t,f.state);
  const result=f.run(['superagent','install','lookout','--tool','codex','--launcher','auto','--json'],['--skip-git-repo-check'],env);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(f.queue.list().map(row=>[row.name,row.method]),[['lookout','superagent']]);
  assert.deepEqual(f.waking().limits,{minIntervalMs:60_000,runsPerHour:6,runsPerDay:24,maxRunMs:900_000});
  assert.deepEqual(f.entries(),[]);
});

test('every skill install or watcher registration example preserves the selected project, or says when to name one',t=>{
  const f=fixture(t),project='chosen-project';
  registerProject(f.state,project);
  const directory=fileURLToPath(new URL('../skills/superagent/',import.meta.url));
  const env=discoverable(t,f.state);
  const examples=readdirSync(directory,{recursive:true,withFileTypes:true}).filter(file=>file.name.endsWith('.md')).flatMap(file=>
    [...readFileSync(join(file.parentPath,file.name),'utf8').matchAll(/crucible (superagent install|watch register) ([^\r\n`]+)([^\r\n]*)/g)]
      .map(match=>[match[1]!,match[2]!,match[3]!] as const));
  assert.ok(examples.length>=3);
  for(const [index,[command,example,after]] of examples.entries()){
    const name='skill-example-'+index;
    const args=Array.from(example.matchAll(/'([^']*)'|"([^"]*)"|(<[^>]+>|\S+)/g),match=>
      (match[1]??match[2]??match[3]!).replace(/^<?(?:lookout|name|superagent)>?$/,name)
        .replace(/^<tool>$|^codex\|claude\|copilot$/,'codex')
        .replace(/^<?project id>?$/,project)
        .replace(/^<?(?:state directory|working directory)>?$/,f.state));
    const delimiter=args.indexOf('--'),flags=delimiter<0?args:args.slice(0,delimiter),tail=delimiter<0?[]:args.slice(delimiter+1);
    if(flags.includes('--state'))flags.splice(flags.indexOf('--state'),2);
    const result=f.run([...command.split(' '),...flags],tail,env);
    assert.equal(result.status,0,result.stderr);
    // The owner's own chat looks after every project, so that it can set up the next one. The same line says how to limit it.
    const everywhere=!example.includes('--project')&&after.includes("Add `--project '<project id>'` only when the owner wants");
    assert.equal(f.queue.list().find(row=>row.name===name)?.project,everywhere?undefined:project,command+' '+example);
  }
});

test('two automatically woken identities use their installed skill and exactly one answers the hold',async t=>{
  const f=fixture(t);
  f.install('first','answer');f.install('second','answer');
  // The launcher double answers with a free-text ruling, which needs the amend grant (#767).
  for(const name of ['first','second'])f.queue.superagents.permissions(name,['amend'],[]);
  const event=f.hold(),active=f.delivery.pump();
  const claims=await f.waitFor(active,'both claim results',rows=>{
    const attempts=rows.filter(entry=>entry.kind==='claimed'||entry.kind==='claim-refused');
    return attempts.length===2?attempts:undefined;
  });
  assert.equal(claims.filter(entry=>entry.kind==='claimed').length,1,JSON.stringify(f.entries()));
  assert.equal(claims.filter(entry=>entry.claimConflict).length,1,JSON.stringify(f.entries()));
  writeFileSync(join(f.state,'answer-ready'),'');
  await active;
  const entries=f.entries();
  assert.deepEqual(entries.filter(entry=>entry.kind==='launch').map(entry=>entry.name).sort(),['first','second']);
  assert.equal(entries.filter(entry=>entry.kind==='handled').length,1,JSON.stringify(entries));
  const calls=entries.filter(entry=>entry.kind==='command-exited');
  t.diagnostic(JSON.stringify(calls.map(({command,exitCode,elapsedMs,acl})=>({command,exitCode,elapsedMs,acl}))));
  for(const {command,acl} of calls){
    assert.ok(acl,`Missing ACL timing for ${command}`);
    assert.ok(acl.starts<=1,`${command} started PowerShell ${acl.starts} times`);
  }
  assert.deepEqual(JSON.parse(readFileSync(f.receipt,'utf8')).decision,{action:'answer',decision:'Use JSON.',reason:'The API reads JSON.'});
  const answers=f.queue.superagents.log().filter(row=>row.event===event&&row.action==='answer'&&row.result==='handled');
  assert.equal(answers.length,1);
  assert.equal(answers[0]!.decision,'Use JSON.');
  f.queue.tickSuperagent(f.clock.now+3_600_000);
  assert.ok(!f.queue.superagents.snapshot(f.clock.now).events.some(row=>row.event.kind==='escalation'));
});

test('the standing session survives ordinary failures, is replaced on an unavailable resume, and can be reset',async t=>{
  const f=fixture(t);
  f.install('lookout','session',['--min-interval-seconds','1','--runs-per-hour','8']);
  const next=async(label:string,mode:string)=>{
    writeFileSync(join(f.state,'resume.txt'),mode);
    f.banner(label);
    await f.delivery.pump();
    f.clock.now+=1_000;
    return f.entries().filter(entry=>entry.kind==='launch');
  };
  const [first]=await next('one','yes');
  assert.equal(f.waking().session,first?.session);
  const [,second]=await next('two','yes');
  assert.equal(second?.resumed,first?.session);
  assert.equal((await next('three','fail')).length,3);
  assert.equal(f.waking().session,first?.session);
  const [, , ,resuming,replacement]=await next('four','missing');
  assert.equal(resuming?.resumed,first?.session);
  assert.equal(replacement?.resumed,null);
  assert.notEqual(replacement?.session,first?.session);
  assert.equal(f.waking().session,replacement?.session);
  assert.equal(f.run(['superagent','reset-session','lookout','--json']).status,0);
  assert.equal(f.waking().session,null);
});

test('the launcher token stays out of output, watcher events, the dashboard data and action logs',async t=>{
  const f=fixture(t);
  const installed=f.install('lookout','leak');
  const token=readFileSync(installed.tokenFile,'utf8').trim();
  f.banner('one','A warning mentioning '+token);
  await f.delivery.pump();
  const persisted=readFileSync(join(f.state,'watcher.log'),'utf8');
  const list=f.run(['superagent','list','--json']),log=f.run(['superagent','log','--json']);
  assert.equal(list.status,0,list.stderr);assert.equal(log.status,0,log.stderr);
  assert.ok(!JSON.stringify([installed,persisted,f.queue.superagents.snapshot(f.clock.now),list.stdout,log.stdout]).includes(token));
  assert.equal(f.entries().filter(entry=>entry.kind==='launch').length,1);
});

test('a busy queue during session open preserves the session at wake settlement',async t=>{
  const f=fixture(t);
  f.install('lookout','leak');
  const original=f.queue.superagents.wakeSession.bind(f.queue.superagents);
  let blocked=false;
  t.mock.method(f.queue.superagents,'wakeSession',(...args:Parameters<typeof original>)=>{
    if(!blocked){blocked=true;throw Object.assign(Error('Database is busy.'),{errcode:5});}
    original(...args);
  });
  f.banner('busy');
  await f.delivery.pump();
  assert.ok(blocked);
  assert.equal(f.waking().session,f.entries()[0]?.session);
  assert.equal(f.queue.superagents.registrations()[0]?.lastWakeResult,'finished');
});

linuxTest('install refuses a launcher that another account could replace',t=>{
  const f=fixture(t),launcher=script(join(f.state,'agent'),'#!/bin/sh\nexit 0\n');
  const result=f.run(['superagent','install','lookout','--tool','codex','--launcher',launcher,'--launcher-protocol','--json']);
  assert.equal(result.status,1,result.stdout);
  assert.match(result.stderr,/Choose a launcher that only you or root can change/);
  assert.doesNotMatch(result.stderr,/Windows|PowerShell|\.exe/);
  assert.deepEqual(f.queue.list(),[]);
});

linuxTest('an npm-style launcher wakes when the dashboard PATH has no Node, with the session bus its sign-in needs',async t=>{
  const f=fixture(t),directory=privateDirectory(t),seen=join(f.state,'seen.json');
  const launcher=script(join(directory,'agent'),'#!/usr/bin/env node\n'+
    'require("node:fs").writeFileSync('+JSON.stringify(seen)+',JSON.stringify([process.env.DBUS_SESSION_BUS_ADDRESS,process.env.XDG_RUNTIME_DIR]));\n'+
    'console.log(JSON.stringify({session:require("node:crypto").randomUUID()}));\n');
  const installed=f.run(['superagent','install','lookout','--tool','codex','--launcher',launcher,'--launcher-cwd',f.state,'--launcher-protocol','--json']);
  assert.equal(installed.status,0,installed.stderr);
  const bin=privateDirectory(t);
  symlinkSync('/bin/sh',join(bin,'sh'));
  const delivery=new WatchDelivery(f.queue,{env:{...process.env,PATH:bin,LOCALAPPDATA:f.home,USERPROFILE:f.home,
    DBUS_SESSION_BUS_ADDRESS:'unix:path=/fixture/bus',XDG_RUNTIME_DIR:'/fixture'}});
  t.after(()=>delivery.stop());
  f.banner('wake');
  await delivery.pump();
  assert.equal(f.queue.superagents.registrations()[0]?.lastWakeResult,'finished');
  assert.deepEqual(JSON.parse(readFileSync(seen,'utf8')),['unix:path=/fixture/bus','/fixture']);
});

linuxTest('a command wake stops a process that left its process group',async t=>{
  const f=fixture(t),pidFile=join(f.state,'escaped.pid');
  f.queue.register({name:'hook',wake:{method:'command',cwd:f.state,
    command:{line:'setsid sleep 60 </dev/null >/dev/null 2>&1 & echo $! > escaped.pid; sleep 1'}}});
  f.banner('wake');
  await f.delivery.pump();
  const pid=Number(readFileSync(pidFile,'utf8'));
  const alive=()=>{const entry=readLinuxProcess(pid);return !linuxProcessEnded(entry);};
  t.after(()=>{if(alive())process.kill(pid,'SIGKILL');});
  for(const deadline=Date.now()+5_000;alive()&&Date.now()<deadline;)await delay(20);
  assert.equal(alive(),false);
});
