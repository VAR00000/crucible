import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir,userInfo} from 'node:os';
import {join} from 'node:path';
import nodeTest,{type TestContext} from 'node:test';
import {createInstallerSystem} from '../src/install/installer-system.ts';
import {dashboardTask,type TaskHost} from '../src/dashboard/dashboard-task.ts';
import type {Installation} from '../src/platform/installation-profile.ts';
import {systemdDouble} from './systemd-double.ts';

const test=process.platform==='linux'?nodeTest:
  ((name:string)=>nodeTest(name,{skip:'systemd user units exist only on Linux'},()=>{})) as typeof nodeTest;

function fixture(t:TestContext,env:NodeJS.ProcessEnv={}){
  const base=mkdtempSync(join(tmpdir(),'crucible-unit-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const units=join(base,'config','systemd','user');
  const systemd=systemdDouble();
  const system:TaskHost={platform:'linux',env:{XDG_CONFIG_HOME:join(base,'config'),PATH:'/opt/agents/bin:/usr/bin',...env},
    run:(command,args)=>systemd.run(command,args)};
  let profile={root:join(base,'checkout'),state:join(base,'state')} as Installation;
  const call=(operation:Parameters<typeof dashboardTask>[2])=>{
    const result=dashboardTask(system,profile,operation);
    if(operation==='install'&&result.status==='correct')profile={...profile,dashboardTask:result.task};
    return result;
  };
  const files=()=>existsSync(units)?readdirSync(units).sort():[];
  const read=(suffix:string)=>readFileSync(join(units,files().find(name=>name.endsWith(suffix))!),'utf8');
  return {base,units,systemd,system,call,files,read,get profile(){return profile;},set profile(value){profile=value;}};
}

test('install writes a oneshot service and a five-minute timer that start the dashboard in its own scope',t=>{
  const f=fixture(t);
  assert.equal(f.call('inspect').status,'missing');
  assert.deepEqual(f.files(),[]);
  const installed=f.call('install');
  assert.equal(installed.status,'correct');
  assert.equal(installed.changed,true);
  assert.match(installed.name,/^crucible-dashboard-[a-f\d]{32}\.timer$/);
  assert.deepEqual(f.files(),[installed.name.replace('.timer','.service'),installed.name]);
  const service=f.read('.service'),timer=f.read('.timer');
  assert.match(service,/^Type=oneshot$/m);
  assert.match(service,/^ExecStart=systemd-run --user --scope --quiet --collect -- "[^"]+" "[^"]+crucible\.mjs" dashboard --ensure --state "[^"]+state"$/m);
  assert.ok(service.includes(`WorkingDirectory=${f.profile.root}\n`));
  assert.match(timer,/^OnStartupSec=0$/m);
  assert.match(timer,/^OnCalendar=\*:0\/5$/m);
  assert.match(timer,/^WantedBy=timers\.target$/m);
  assert.equal(statSync(join(f.units,installed.name)).mode&0o777,0o600,'the environment can hold a proxy password');
  assert.ok(f.systemd.enabled.has(installed.name)&&f.systemd.active.has(installed.name));
  assert.equal(installed.status==='correct'&&installed.task.action.directory,f.profile.root);
  assert.equal(f.call('install').changed,false);
  assert.equal(f.call('inspect').status,'correct');
});

test('the unit carries the parts of the shell environment the dashboard needs and no tokens',t=>{
  const f=fixture(t,{HTTPS_PROXY:'http://user:p%40ss@proxy:3128',NODE_EXTRA_CA_CERTS:'/etc/ssl/own ca.pem',
    XDG_DATA_HOME:'/srv/data',DOCKER_HOST:'unix:///run/user/1001/docker.sock',GH_TOKEN:'secret',ANTHROPIC_API_KEY:'secret',TERM:'xterm'});
  f.call('install');
  const lines=f.read('.service').split('\n').filter(line=>line.startsWith('Environment='));
  assert.ok(lines.includes('Environment="PATH=/opt/agents/bin:/usr/bin"'),lines.join('\n'));
  assert.ok(lines.includes('Environment="HTTPS_PROXY=http://user:p%%40ss@proxy:3128"'));
  assert.ok(lines.includes('Environment="NODE_EXTRA_CA_CERTS=/etc/ssl/own ca.pem"'));
  assert.ok(lines.includes('Environment="XDG_DATA_HOME=/srv/data"'));
  assert.ok(lines.includes('Environment="DOCKER_HOST=unix:///run/user/1001/docker.sock"'));
  assert.doesNotMatch(lines.join('\n'),/secret|TERM=/);
  f.system.env.PATH='/usr/bin';
  assert.equal(f.call('inspect').status,'correct','another shell does not make the unit wrong');
  assert.equal(f.call('install').changed,true,'install records the environment it runs in');
  assert.match(f.read('.service'),/^Environment="PATH=\/usr\/bin"$/m);
});

test('a recorded setting that this shell lacks is kept, and doctor names the difference (#1071)',t=>{
  const proxy='http://user:p%40"\\ss@proxy:3128',f=fixture(t,{HTTPS_PROXY:proxy,DOCKER_HOST:'unix:///a.sock'});
  f.call('install');
  const recorded=f.read('.service');
  const note=()=>{const result=f.call('inspect');return result.status==='correct'?result.settingsNote:assert.fail(result.status);};
  assert.equal(note(),undefined);
  delete f.system.env.HTTPS_PROXY;
  f.system.env.PATH='/usr/bin';
  assert.match(note()!,/^It keeps HTTPS_PROXY from an earlier shell; this shell has no value\.$/);
  f.call('install');
  f.call('install');
  assert.equal(f.read('.service'),recorded.replace('/opt/agents/bin:/usr/bin','/usr/bin'),'only PATH comes from this shell');
  f.system.env.DOCKER_HOST='unix:///b.sock';
  assert.match(note()!,/This shell has another value for DOCKER_HOST; doctor --fix records it\.$/);
  assert.doesNotMatch(note()!,/ss@proxy|b\.sock/,'a value can hold a password');
  f.call('install');
  assert.ok(f.read('.service').includes('Environment="DOCKER_HOST=unix:///b.sock"\n'));
});

test('the recorded PATH leaves out folders that end with the shell or the npm script that installed it',t=>{
  const f=fixture(t),node=join(f.base,'node-v24','bin'),shell=join(f.base,'fnm_multishells','42_1');
  mkdirSync(node,{recursive:true});
  mkdirSync(join(shell,'..'));
  symlinkSync(join(node,'..'),shell);
  f.system.env.PATH=['/work/app/node_modules/.bin','/usr/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin',
    join(shell,'bin'),node,'/usr/bin'].join(':');
  f.system.env.LOCALAPPDATA='/srv/data';
  f.call('install');
  const service=f.read('.service').split('\n');
  assert.ok(service.includes(`Environment="PATH=${node}:/usr/bin"`),service.join('\n'));
  assert.ok(service.includes('Environment="LOCALAPPDATA=/srv/data"'));
});

// `crucible resume` switches the timer on before it starts the dashboard, and the timer starts one at once.
test('resume accepts the dashboard that the timer has just started',async t=>{
  const f=fixture(t),dist=join(f.base,'checkout','dist','src');
  mkdirSync(dist,{recursive:true});
  const launch=(result:string)=>writeFileSync(join(dist,'dashboard-launch.js'),`export const ensureDashboard=async()=>(${result});`);
  const profile={...f.profile,answers:{Q3:{address:'127.0.0.1:1',namespace:'default'},Q9:{port:8240}}} as Installation;
  launch(`{instance:'timer',started:false}`);
  assert.equal((await createInstallerSystem({}).startDashboard(profile)).instance,'timer');
});

test('spaces, percent, dollar, quotes and backslashes in paths are escaped for systemd',t=>{
  const f=fixture(t);
  const odd=join(f.base,'a b %h $HOME "q" c\\d');
  f.profile={root:odd,state:join(odd,'state')} as Installation;
  f.call('install');
  const service=f.read('.service');
  const quoted=(path:string)=>'"'+path.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%').replaceAll('$','$$$$')+'"';
  assert.ok(service.includes(` ${quoted(join(odd,'scripts','crucible.mjs'))} dashboard --ensure --state ${quoted(join(odd,'state'))}\n`),service);
  assert.ok(service.includes(`WorkingDirectory=${odd.replaceAll('%','%%')}\n`));
});

test('disable switches the timer off and enable restores it, without removing files',t=>{
  const f=fixture(t),{name}=f.call('install');
  const disabled=f.call('disable');
  assert.deepEqual([disabled.status,disabled.changed],['correct',true]);
  assert.ok(!f.systemd.enabled.has(name)&&!f.systemd.active.has(name));
  assert.equal(f.files().length,2);
  assert.equal(f.call('disable').changed,false);
  assert.equal(f.call('inspect').status,'mismatch','a disabled timer does not run');
  assert.deepEqual([f.call('enable').changed,f.systemd.enabled.has(name),f.systemd.active.has(name)],[true,true,true]);
});

test('remove deletes the units this installation created',t=>{
  const f=fixture(t),{name}=f.call('install');
  const removed=f.call('remove');
  assert.deepEqual([removed.status,removed.changed],['missing',true]);
  assert.deepEqual(f.files(),[]);
  assert.ok(!f.systemd.enabled.has(name)&&!f.systemd.active.has(name));
});

test('a unit without a creation record, or changed to run something else, is never touched',t=>{
  const f=fixture(t);
  f.call('install');
  const record=f.profile.dashboardTask;
  f.profile={...f.profile,dashboardTask:undefined};
  const before=f.read('.service');
  for(const operation of ['inspect','install','disable','enable','remove'] as const){
    const result=f.call(operation);
    assert.deepEqual([result.status,result.changed],['unrecorded',false],operation);
  }
  assert.equal(f.read('.service'),before);
  f.profile={...f.profile,dashboardTask:record};
  const file=join(f.units,f.files().find(name=>name.endsWith('.service'))!);
  const foreign=before.replace(/^ExecStart=.*$/m,'ExecStart=/bin/true');
  writeFileSync(file,foreign);
  for(const operation of ['inspect','install','disable','remove'] as const){
    const result=f.call(operation);
    assert.deepEqual([result.status,result.changed],['mismatch',false],operation);
  }
  assert.equal(readFileSync(file,'utf8'),foreign);
});

test('boot is reported from lingering, which install turns on only where no password is needed',t=>{
  const f=fixture(t);
  f.systemd.lingerAllowed=false;
  const refused=f.call('install');
  assert.equal(refused.status==='correct'&&refused.task.boot,false);
  assert.ok(f.systemd.calls.includes(`loginctl --no-ask-password enable-linger ${userInfo().username}`));
  f.systemd.lingerAllowed=true;
  const allowed=f.call('install');
  assert.equal(allowed.status==='correct'&&allowed.task.boot,true);
  assert.equal(allowed.changed,true);
  assert.ok(!f.systemd.calls.some(call=>call.includes('sudo')));
});

test('a failed first install leaves no units behind and says why',t=>{
  const f=fixture(t);
  f.systemd.refuseEnable=true;
  assert.throws(()=>f.call('install'),/systemctl --user enable .* failed/);
  assert.deepEqual(f.files(),[]);
});

test('without a systemd user session every operation says why start at boot is unavailable',t=>{
  const f=fixture(t);
  f.systemd.session=false;
  assert.throws(()=>f.call('install'),/systemd user session/);
  assert.deepEqual(f.files(),[]);
});
