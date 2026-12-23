import './require-harness.ts';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {callerCoreTerminal} from '../src/agents/chat.ts';
import {chatCliAncestors} from '../src/platform/windows-job.ts';
import {insideClaudeCode} from './superagent-fixture.ts';

for(const cli of ['claude','codex','copilot'] as const)for(const native of [false,true])
  test(`a command under ${native?`the native ${cli} executable`:`Node running the ${cli} npm package`} finds its chat CLI process (#772, #779)`,t=>{
    const directory=mkdtempSync(join(tmpdir(),'crucible-chat-ancestry-'));
    t.after(()=>rmSync(directory,{recursive:true,force:true,maxRetries:5}));
    const probe=join(directory,'probe.ts');
    writeFileSync(probe,`import {chatCliAncestors} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
process.stdout.write(JSON.stringify({parent:process.ppid,ancestors:chatCliAncestors(process.pid)}));`);
    const [result]=insideClaudeCode(directory,[{args:['--no-warnings',probe],cwd:directory,env:process.env}],{native,cli});
    assert.equal(result!.status,0,result!.stderr);
    const {parent,ancestors}=JSON.parse(result!.stdout) as {parent:number;ancestors:{pid:number;identity:string}[]};
    // The stand-in is the nearest; a real chat CLI session running the suite may follow it.
    assert.equal(ancestors[0]?.pid,parent,result!.stdout);
    assert.match(ancestors[0]!.identity,/^[1-9]\d*$/);
    assert.ok(!chatCliAncestors(process.pid).some(item=>item.pid===parent),'the stand-in is not above the test');
  });

test('on Linux a caller owns a Core terminal only when the terminal process is above it',
  {skip:process.platform==='win32'&&'Windows reads the process tree through PowerShell'},async t=>{
  const directory=mkdtempSync(join(tmpdir(),'crucible-caller-terminal-')),core=join(directory,'hc');
  const other=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  const names=['HC_TERMINAL_ID','HERDR_CORE_PATH','FIXTURE_ROOT'],previous=names.map(name=>process.env[name]);
  const tty=[process.stdin,process.stdout].map(stream=>Object.getOwnPropertyDescriptor(stream,'isTTY'));
  t.after(()=>{
    other.kill();rmSync(directory,{recursive:true,force:true});
    names.forEach((name,index)=>{if(previous[index]===undefined)delete process.env[name];else process.env[name]=previous[index];});
    [process.stdin,process.stdout].forEach((stream,index)=>{const value=tty[index];if(value)Object.defineProperty(stream,'isTTY',value);else delete (stream as {isTTY?:boolean}).isTTY;});
  });
  writeFileSync(core,`#!${process.execPath}
console.log(JSON.stringify({address:'t1',state:'live',pid:Number(process.env.FIXTURE_ROOT)}));
`);
  chmodSync(core,0o755);
  process.env.HC_TERMINAL_ID='t1';process.env.HERDR_CORE_PATH=core;
  for(const stream of [process.stdin,process.stdout])Object.defineProperty(stream,'isTTY',{value:true,configurable:true});
  process.env.FIXTURE_ROOT=String(process.ppid);
  assert.equal(await callerCoreTerminal(),'t1');
  process.env.FIXTURE_ROOT=String(other.pid);
  assert.equal(await callerCoreTerminal(),undefined);
});
