import './require-harness.ts';
import {checkRecordPath} from '../src/checks/check-records.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import type {MvpHookPolicy} from '../src/guard/mvp-hook.ts';
import {evaluateMvpHook} from './read-guard-fixture.ts';
import {configuredCheckCommand,serializedCheck,serializedCheckShell,checkWorkspaceKey} from '../src/checks/serialized-check.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {exclusiveCheckKey} from '../src/contracts/exclusive-check-key.ts';
import {observeSharedCheck} from '../src/runtime/shared-check.ts';


const execute=promisify(execFile);

test('native direct dotnet build/test calls must use the workspace check scheduler',()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-direct-check-')),snapshot=captureInstructions(cwd);
 const policy:MvpHookPolicy={version:1,invocation:'check-owner',cwd,snapshot,mode:'change',allowedPaths:null};
 for(const command of ['dotnet test App.sln','dotnet build App.sln',"& 'C:/Program Files/dotnet/dotnet.exe' test App.sln",'& "dotnet" test App.sln','dotnet test App.sln; dotnet build App.sln']){
  const result=evaluateMvpHook(policy,'copilot',{toolName:'powershell',toolArgs:{command}});assert.equal(result.allowed,false,command);assert.match(result.reason!,/serial|scheduler/i);
 }
 assert.equal(evaluateMvpHook(policy,'codex',{hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{cmd:'dotnet test App.sln'}}).allowed,false);
});

function probe(){
 const root=mkdtempSync(join(tmpdir(),'hf-check-contention-')),script=join(root,'probe.cjs');
 writeFileSync(script,`const fs=require('node:fs'),path=require('node:path'),[output,id,barrier]=process.argv.slice(2),lock=path.join(output,'shared.dll.lock'),events=path.join(output,'events.jsonl');
 let fd;try{fd=fs.openSync(lock,'wx');}catch{console.error('CS2012-like shared output writer collision');process.exit(2);}
 const log=kind=>fs.appendFileSync(events,JSON.stringify({id,kind,time:Date.now()})+'\\n');log('start');
 fs.writeFileSync(path.join(output,id+'.ready'),'ready');
 (async()=>{if(barrier){fs.writeFileSync(path.join(barrier,id+'.ready'),'ready');let end=Date.now()+8000;while(!(fs.existsSync(path.join(barrier,'a.ready'))&&fs.existsSync(path.join(barrier,'b.ready')))){if(Date.now()>end)process.exit(3);await new Promise(r=>setTimeout(r,20));}}
 await new Promise(r=>setTimeout(r,200));log('end');fs.closeSync(fd);fs.unlinkSync(lock);console.log(id+' complete');})();`);
 return {root,script};
}
test('actual competing shared-output commands collide raw and complete serially through one workspace',async()=>{
 const {root,script}=probe(),workspace=join(root,'workspace');mkdirSync(workspace);
 const first=execute(process.execPath,[script,workspace,'raw-a'],{windowsHide:true});
 const deadline=Date.now()+8000;while(!existsSync(join(workspace,'raw-a.ready'))&&Date.now()<deadline)await setTimeout(10);assert.ok(existsSync(join(workspace,'raw-a.ready')));
 const raw=await Promise.allSettled([first,execute(process.execPath,[script,workspace,'raw-b'],{windowsHide:true})]);assert.equal(raw[1]!.status,'rejected','Negative control reproduces the actual writer collision');
 writeFileSync(join(workspace,'events.jsonl'),'');
 const specs=['a','b'].map(id=>serializedCheck(workspace,{executable:process.execPath,args:[script,workspace,id]}));
 const results=await Promise.all(specs.map(spec=>execute(spec.executable,spec.args,{windowsHide:true,timeout:15000})));assert.ok(results.every(result=>/complete/.test(result.stdout)));
 const events=readFileSync(join(workspace,'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));assert.deepEqual(events.map(event=>event.kind),['start','end','start','end']);
 const owner=readFileSync(checkRecordPath(checkWorkspaceKey(workspace)+'.owner'),'utf8').trim().split(/\r?\n/);assert.notEqual(processIdentity(Number(owner[1])),owner[2]);assert.ok(inspectWorkerJob(owner[0]!)<=0);
});
test('isolated workspaces remain concurrent and serialized checks preserve arguments and exit failures',async()=>{
 const {root,script}=probe(),barrier=join(root,'barrier');mkdirSync(barrier);const workspaces=['a','b'].map(id=>{const path=join(root,id);mkdirSync(path);return path;});
 await Promise.all(workspaces.map((workspace,index)=>{const spec=serializedCheck(workspace,{executable:process.execPath,args:[script,workspace,index?'b':'a',barrier]});return execute(spec.executable,spec.args,{windowsHide:true,timeout:15000});}));
 const intervals=workspaces.map(workspace=>readFileSync(join(workspace,'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line).time));assert.ok(Math.max(intervals[0]![0],intervals[1]![0])<=Math.min(intervals[0]![1],intervals[1]![1]));
 const values=['space word','quote"word','ending\\','Über Å'],spec=serializedCheck(workspaces[0]!,{executable:process.execPath,args:['-e','process.stdout.write(JSON.stringify(process.argv.slice(1)));process.exit(7)',...values]});
 await assert.rejects(execute(spec.executable,spec.args,{windowsHide:true}),error=>{const result=error as any;assert.equal(result.code,7);assert.equal(result.stdout,JSON.stringify(values),'Preserve actual output bytes, including no trailing newline');return true;});
 const policy:MvpHookPolicy={version:1,invocation:'check-owner',cwd:workspaces[0]!,snapshot:captureInstructions(root),mode:'review',allowedPaths:null,checks:[serializedCheckShell(workspaces[0]!,{executable:'dotnet',args:['test']})]};
 assert.equal(evaluateMvpHook(policy,'copilot',{toolName:'powershell',toolArgs:{command:policy.checks![0]}}).allowed,true,'Review permits the exact Runner-owned serialized check');
 assert.equal(evaluateMvpHook(policy,'codex',{hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{cmd:policy.checks![0]}}).allowed,true,'Codex cmd uses the same exact configured check contract');
});
test('the scheduler command handed to an agent runs in its shell and is admitted as written',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-check-shell-')),workspace=join(root,"it's a workspace");mkdirSync(workspace);
 const check={executable:process.execPath,args:['-e','process.stdout.write(process.argv[1])',"it's $HOME `x`"]};
 const command=serializedCheckShell(workspace,check);
 const shell=process.platform==='win32'?['powershell.exe',['-NoProfile','-NonInteractive','-Command',command]] as const:['bash',['-c',command]] as const;
 assert.equal((await execute(shell[0],[...shell[1]],{windowsHide:true,timeout:30000})).stdout,"it's $HOME `x`");
 assert.deepEqual(configuredCheckCommand(command),check);
 const policy:MvpHookPolicy={version:1,invocation:'check-owner',cwd:workspace,snapshot:captureInstructions(root),mode:'review',allowedPaths:null,checks:[command]};
 const evaluate=(cmd:string)=>evaluateMvpHook(policy,'codex',{hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{cmd}}).allowed;
 assert.equal(evaluate(command),true);
 assert.equal(evaluate(command+'; touch marker'),false);
});

test('an abandoned workspace lock cannot outlive owned physical cleanup',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-check-abandon-')),workspace=join(root,'workspace');mkdirSync(workspace);
 const childScript=join(root,'child.cjs');writeFileSync(childScript,`const fs=require('node:fs');fs.writeFileSync(process.argv[2],String(process.pid));setInterval(()=>{},1000);`);
 const marker=join(root,'child.pid'),spec=serializedCheck(workspace,{executable:process.execPath,args:[childScript,marker]}),wrapper=spawn(spec.executable,spec.args,{windowsHide:true,stdio:'ignore'}),identity=processIdentity(wrapper.pid!);
 let owner:string[]|undefined;
 try{
  const end=Date.now()+8000;while(!existsSync(marker)&&Date.now()<end)await setTimeout(20);assert.ok(existsSync(marker));
  owner=readFileSync(checkRecordPath(checkWorkspaceKey(workspace)+'.owner'),'utf8').trim().split(/\r?\n/);assert.equal(processIdentity(Number(owner[1])),owner[2]);
  const child=Number(readFileSync(marker,'utf8')),childIdentity=processIdentity(child);assert.ok(childIdentity);inspectWorkerJob(owner[0]!,true);
  for(let n=0;n<100&&processIdentity(child)===childIdentity;n++)await setTimeout(20);assert.notEqual(processIdentity(child),childIdentity);
  const next=serializedCheck(workspace,{executable:process.execPath,args:['-e','console.log("reconciled")']});assert.match((await execute(next.executable,next.args,{windowsHide:true,timeout:10000})).stdout,/reconciled/);
 }finally{
  if(owner&&inspectWorkerJob(owner[0]!)>0)inspectWorkerJob(owner[0]!,true);
  for(let n=0;n<100&&processIdentity(wrapper.pid!)===identity;n++)await setTimeout(20);assert.notEqual(processIdentity(wrapper.pid!),identity,'Owned CLI wrapper must actually exit');
 }
});

for(const tier of ['fast','full'] as const)test(`a ${tier} agent check is visible to an overlapping Runner in another worktree`,async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-agent-check-peer-')),workspace=join(root,'workspace');mkdirSync(workspace);
 const ready=join(root,'ready'),release=join(root,'release');
 const spec=serializedCheck(workspace,{name:'system',tier,executable:process.execPath,args:['-e',
   `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(ready)},'');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(timer);},20);`]},root);
 const running=execute(spec.executable,spec.args,{windowsHide:true,timeout:15000});
 try{
  const end=Date.now()+8000;while(!existsSync(ready)&&Date.now()<end)await setTimeout(20);assert.ok(existsSync(ready));
  const finish=observeSharedCheck(exclusiveCheckKey(root,'system'),{pid:process.pid,identity:processIdentity(process.pid)!});
  const observed=finish(true);
  assert.equal(observed?.peers?.length,1);
  assert.equal(observed?.suggestExclusive,true);
 }finally{writeFileSync(release,'');await running;}
});

test('a configured bare command that is a Windows batch shim (npm -> npm.cmd) runs through the serialized check',{skip:process.platform!=='win32'&&'Windows batch shims'},async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-serialized-cmd-')),bin=join(root,'bin'),workspace=join(root,'work');
 mkdirSync(bin);mkdirSync(workspace);
 writeFileSync(join(bin,'fakenpm.cmd'),'@echo off\r\necho ran %1 %2\r\nexit /b 3\r\n');
 const spec=serializedCheck(workspace,{name:'check',executable:'fakenpm',args:['run','check']},root);
 const env={...process.env,PATH:bin+';'+(process.env.PATH??'')};
 await assert.rejects(execute(spec.executable,spec.args,{windowsHide:true,env,timeout:30000}),error=>{
  const result=error as any;
  assert.equal(result.code,3,result.stderr);
  assert.match(result.stdout,/ran "?run"? "?check"?/);
  return true;
 });
});
