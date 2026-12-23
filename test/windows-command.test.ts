import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {commandLaunch} from '../src/platform/windows-command.ts';

test('a configured Windows batch shim such as npm runs through cmd.exe with its arguments intact',{skip:process.platform!=='win32'},t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-batch-')),bin=join(root,'my bin');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(bin);
 writeFileSync(join(bin,'hf-probe.cmd'),'@node -e "console.log(JSON.stringify(process.argv.slice(1)))" %*\r\n');
 const env={...process.env,PATH:bin+';'+process.env.PATH};
 for(const name of ['hf-probe','hf-probe.cmd']){
  const launch=commandLaunch(name,['run','a b','x&y'],root,env);
  assert.match(launch.executable,/cmd\.exe$/i);
  const result=spawnSync(launch.executable,launch.args,{cwd:root,env,encoding:'utf8',windowsHide:true,windowsVerbatimArguments:launch.windowsVerbatimArguments});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),['run','a b','x&y']);
 }
 assert.deepEqual(commandLaunch('node',['--test'],root,env),{executable:'node',args:['--test']},'an executable is spawned directly');
 assert.deepEqual(commandLaunch('hf-probe',['x'],root,env,'linux'),{executable:'hf-probe',args:['x']});
});
