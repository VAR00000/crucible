import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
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
