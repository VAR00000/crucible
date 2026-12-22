import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {processIdentity} from '../src/platform/process-identity.ts';

test('native identity matches retained Windows ticks and distinguishes a terminated process',{skip:process.platform!=='win32'&&'Windows process identity'},async()=>{
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
  try{
    assert.ok(child.pid);
    const expected=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      `[Diagnostics.Process]::GetProcessById(${child.pid}).StartTime.ToUniversalTime().Ticks`],{windowsHide:true,encoding:'utf8'}).trim();
    assert.equal(processIdentity(child.pid),expected);
    assert.equal(processIdentity(child.pid),expected);
    const exited=once(child,'exit');child.kill();await exited;
    assert.equal(processIdentity(child.pid),undefined);
    for(const invalid of [0,-1,1.5,NaN])assert.throws(()=>processIdentity(invalid),/Invalid process identity/);
  }finally{if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}}
});

test('Linux identity is the boot plus the process start time and distinguishes a terminated process',
  {skip:process.platform!=='linux'&&'Linux process identity'},async()=>{
  // #761: keyed on the kernel boot_id, not the wall-clock boot time that moves when the clock is stepped.
  const bootId=readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim().replaceAll('-','');
  const prefix=BigInt('0x'+bootId.slice(0,12))*10n**15n;
  const uptime=BigInt(Math.floor(Number(readFileSync('/proc/uptime','utf8').split(' ')[0])*100));
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  try{
    assert.ok(child.pid);
    const identity=processIdentity(child.pid);
    assert.match(identity??'',/^[1-9]\d+$/);
    assert.equal(processIdentity(child.pid),identity);
    const started=BigInt(identity!)-prefix;
    assert.ok(started>=0n&&started<10n**15n,'the identity carries this boot\'s prefix');
    assert.ok(started<=uptime+100n&&uptime-started<300n,`start ${started} is not near uptime ${uptime}`);
    assert.ok(BigInt(identity!)>BigInt(processIdentity(process.pid)!),'a child orders after its parent');
    assert.notEqual(processIdentity(process.pid),identity);
    const exited=once(child,'exit');child.kill();await exited;
    assert.equal(processIdentity(child.pid),undefined);
    for(const invalid of [0,-1,1.5,NaN])assert.throws(()=>processIdentity(invalid),/Invalid process identity/);
  }finally{if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}}
});
