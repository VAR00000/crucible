import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {setTimeout} from 'node:timers/promises';

test('cancelling a queued pane attachment does not wait for an unrelated desktop command',async()=>{
  const original=childProcess.execFile;
  let release!:()=>void,started!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;}),entered=new Promise<void>(resolve=>{started=resolve;});
  let commands=0;
  const command=Object.assign(()=>{}, {[promisify.custom]:async()=>{
    commands++;started();await held;
    return {stdout:JSON.stringify({state:'stopped'}),stderr:''};
  }});
  childProcess.execFile=command as unknown as typeof childProcess.execFile;syncBuiltinESMExports();
  try{
    const {openInvocationView}=await import('../src/agents/herdr-view.ts');
    const first=openInvocationView('first','first-terminal');await entered;
    const abort=new AbortController(),second=openInvocationView('second','second-terminal',undefined,abort.signal);
    const rejected=assert.rejects(second,/cancelled pane/);
    abort.abort(Error('cancelled pane'));
    try{
      await Promise.race([rejected,setTimeout(500).then(()=>{throw Error('Cancellation waited for the unrelated desktop command');})]);
    }finally{release();await first;await rejected;}
    assert.equal(commands,1,'The cancelled queued attachment must never call the desktop');
  }finally{release();childProcess.execFile=original;syncBuiltinESMExports();}
});
