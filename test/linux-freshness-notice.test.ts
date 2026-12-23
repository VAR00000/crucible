import './require-harness.ts';
import assert from 'node:assert/strict';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {checkAndNotifySkillFreshness} from '../src/superagent/skill-freshness.ts';

const skip=process.platform!=='linux'&&'Twin of the Windows tray notice, which test/live/windows-freshness-notice.mjs covers';
const notice=/local Matt Pocock skill bundle is missing or modified/;

/** A desktop whose notification tools are doubles that record their arguments. */
function desktop(t:TestContext,tools:Record<string,number>,bus:'address'|'runtime'|'none'='address'){
  const root=mkdtempSync(join(tmpdir(),'crucible-notice-')),bin=join(root,'bin'),calls=join(root,'calls'),runtime=join(root,'runtime');
  const install=join(root,'install');
  for(const path of [bin,runtime,install])mkdirSync(path);
  for(const [tool,code] of Object.entries(tools)){
    const file=join(bin,tool);
    writeFileSync(file,'#!/bin/sh\nprintf \'%s\\n\' '+tool+' "$DBUS_SESSION_BUS_ADDRESS" "$@" >> \''+calls+'\'\nexit '+code+'\n');
    chmodSync(file,0o755);
  }
  if(bus==='runtime')writeFileSync(join(runtime,'bus'),'');
  const before={...process.env};
  Object.assign(process.env,{PATH:bin,LOCALAPPDATA:join(root,'data'),XDG_RUNTIME_DIR:runtime});
  if(bus==='address')process.env.DBUS_SESSION_BUS_ADDRESS='unix:path=/fixture/bus';
  else delete process.env.DBUS_SESSION_BUS_ADDRESS;
  t.after(()=>{process.env=before;rmSync(root,{recursive:true,force:true});});
  const errors=t.mock.method(console,'error',()=>{});
  return {
    // An install without a skill bundle yields a notice without asking upstream.
    check:()=>checkAndNotifySkillFreshness(join(root,'state'),install),
    calls:()=>existsSync(calls)?readFileSync(calls,'utf8').split('\n'):[],
    errors,runtime,
  };
}

test('the notice is shown once through notify-send',{skip},async t=>{
  const d=desktop(t,{'notify-send':0,gdbus:0});
  await d.check();
  await d.check();
  const calls=d.calls();
  assert.equal(calls.filter(line=>line==='notify-send').length,1);
  assert.equal(calls.filter(line=>line==='gdbus').length,0);
  assert.ok(calls.some(line=>notice.test(line)));
});

test('without notify-send the notification service is called over the session bus',{skip},async t=>{
  const d=desktop(t,{gdbus:0},'runtime');
  await d.check();
  const calls=d.calls();
  assert.equal(calls[0],'gdbus');
  assert.equal(calls[1],'unix:path='+join(d.runtime,'bus'));
  assert.ok(calls.includes('org.freedesktop.Notifications.Notify'));
  assert.ok(calls.some(line=>notice.test(line)));
});

for(const [name,tools,bus] of [
  ['there is no session bus',{'notify-send':0},'none'],
  ['no tool is installed',{},'address'],
  ['there is no notification service',{'notify-send':1,gdbus:1},'address'],
] as const)test('the notice stays quiet when '+name,{skip},async t=>{
  const d=desktop(t,tools,bus);
  await d.check();
  assert.equal(d.errors.mock.callCount(),0);
  if(bus==='none')assert.deepEqual(d.calls(),[]);
});
