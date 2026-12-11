import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {test} from 'node:test';
import {processIdentity} from '../src/process-identity.ts';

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

test('Linux identity is the process start time in epoch centiseconds and distinguishes a terminated process',
  {skip:process.platform!=='linux'&&'Linux process identity'},async()=>{
  const before=Math.floor(Date.now()/10);
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  try{
    assert.ok(child.pid);
    const identity=processIdentity(child.pid);
    assert.match(identity??'',/^[1-9]\d+$/);
    assert.equal(processIdentity(child.pid),identity);
    // Boot time has one-second resolution, so allow it on either side of the spawn.
    assert.ok(Math.abs(Number(identity)-before)<300,`${identity} is not near ${before}`);
    assert.notEqual(processIdentity(process.pid),identity);
    const exited=once(child,'exit');child.kill();await exited;
    assert.equal(processIdentity(child.pid),undefined);
    for(const invalid of [0,-1,1.5,NaN])assert.throws(()=>processIdentity(invalid),/Invalid process identity/);
  }finally{if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}}
});
