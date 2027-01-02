import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {build} from '../scripts/build.mjs';
import {clearReplaced,replaceFiles,restoreFiles} from '../src/platform/replace-files.ts';
import {builtFromSource} from '../src/platform/program-file.ts';

test('a build replaces dist/ only once everything compiled, and names a source only when it is complete',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-build-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const write=(directory:string,file:string,text:string)=>{mkdirSync(dirname(join(directory,file)),{recursive:true});writeFileSync(join(directory,file),text);};
  const built=(file:string)=>readFileSync(join(root,'dist','src',file),'utf8');
  const compile=(guard:string)=>(stage:string)=>{write(stage,'src/guard.js',guard);write(stage,'src/mvp-hook-cli.js','same');};
  write(root,'tsconfig.json','{}');write(root,'src/guard.ts','one');
  build(root,compile('one'));
  assert.ok(builtFromSource(root));
  const untouched=statSync(join(root,'dist','src','mvp-hook-cli.js')).ino;

  write(root,'src/guard.ts','two');
  assert.throws(()=>build(root,stage=>{compile('two')(stage);assert.equal(built('guard.js'),'one','the guard stays during the build');throw Error('type error');}),/type error/);
  assert.equal(built('guard.js'),'one');
  assert.equal(builtFromSource(root),false,'the old build does not pass for the new source');
  write(root,'src/guard.ts','one');
  assert.ok(builtFromSource(root),'the old build still belongs to the old source');

  t.mock.method(console,'warn');
  build(root,stage=>{compile('two')(stage);write(root,'src/guard.ts','three');});
  assert.equal(builtFromSource(root),false,'the source changed while it was compiled');
  build(root,compile('three'));
  assert.ok(builtFromSource(root));
  assert.equal(built('guard.js'),'three');
  assert.equal(statSync(join(root,'dist','src','mvp-hook-cli.js')).ino,untouched,'a file that stays the same is not written again');
  assert.deepEqual(readdirSync(join(root,'dist')).sort(),['build.json','src']);
});

test('a file that is running makes room for its replacement',{skip:process.platform!=='win32'&&'Only Windows refuses to replace a running program'},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-replace-')),program=join(root,'to','program.exe'),aside=join(root,'aside');
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  for(const folder of ['from','to'])mkdirSync(join(root,folder));
  copyFileSync(process.execPath,program);
  writeFileSync(join(root,'from','program.exe'),'new');
  const running=spawn(program,['-e','process.stdout.write("up");setInterval(()=>{},1000)'],{stdio:['ignore','pipe','ignore'],windowsHide:true});
  const ended=once(running,'exit');
  try{
    await once(running.stdout!,'data');
    replaceFiles(join(root,'from'),join(root,'to'),aside);
    assert.equal(readFileSync(program,'utf8'),'new');
    clearReplaced(aside);
    assert.equal(readdirSync(aside).length,1,'the running program stays until it ends');
  }finally{running.kill();await ended;}
  clearReplaced(aside);
});

test('restoring a folder brings back its files and removes the new ones',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-restore-')),from=join(root,'from'),to=join(root,'to');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const write=(file:string,text:string)=>{mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),text);};
  write('from/a/one.js','old');write('from/two.js','old');write('to/a/one.js','new');write('to/b/three.js','new');
  restoreFiles(from,to,join(to,'.replaced'));
  assert.equal(readFileSync(join(to,'a','one.js'),'utf8'),'old');
  assert.equal(readFileSync(join(to,'two.js'),'utf8'),'old');
  assert.deepEqual(readdirSync(join(to,'b')),[]);
});
