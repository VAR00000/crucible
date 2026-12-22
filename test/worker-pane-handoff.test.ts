import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';

test('finished owned workers leave the pane and restore focused Orchestrator without touching live or foreign terminals',async()=>{
 const original=childProcess.execFile,commands:string[][]=[];
 const env=process.env;
 process.env={...env,HERDR_CORE_PATH:join(tmpdir(),'fixture-hc.exe'),HERDR_APP_PATH:join(tmpdir(),'fixture-herdr-app.exe')};
 let state='finished',owned=true,focused='worker-pane';
 childProcess.execFile=Object.assign(()=>{}, {[promisify.custom]:async(_exe:string,args:string[])=>{
  commands.push(args);
  const result=args[0]==='get'?{state,labels:{'factory-invocation':owned?'invocation':'foreign'}}:
   args[0]==='status'?{focused_pane:focused}:args[0]==='ls'?{spaces:[{tabs:[{terminals:[
    {terminal:'worker',pane:'worker-pane'},{terminal:'parent',pane:'parent-pane'}]}]}]}:{};
  return {stdout:JSON.stringify(result),stderr:''};
 }}) as unknown as typeof childProcess.execFile;syncBuiltinESMExports();
 try{
  const view=await import('../src/agents/herdr-view.ts');
  await view.releaseInvocationView('invocation','worker','parent');
  assert.ok(commands.some(c=>c[1]==='terminal.park'));assert.ok(commands.some(c=>c[1]==='pane.focus'&&c[2]?.includes('parent-pane')));
  for(const scenario of ['live','foreign','unfocused']){
   commands.length=0;state=scenario==='live'?'live':'finished';owned=scenario!=='foreign';focused=scenario==='unfocused'?'other-pane':'worker-pane';
   await view.releaseInvocationView('invocation','worker','parent');
   if(scenario!=='unfocused')assert.equal(commands.length,1,'Live or foreign terminals are read-only');
   else assert.ok(!commands.some(c=>c[1]==='pane.focus'),'Do not steal focus from the human');
  }
 }finally{childProcess.execFile=original;syncBuiltinESMExports();process.env=env;}
});
