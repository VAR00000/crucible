import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,unlinkSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {findCliExecutable,persistedWindowsPath} from '../src/cli-runtime.ts';

test('Windows CLI discovery resolves native binaries and the installed Codex npm payload without running a shim',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-cli-runtime-')),previousPath=process.env.PATH;
 try{
  process.env.PATH=root;
  const native=join(root,'codex.exe');writeFileSync(native,'native fixture');
  assert.equal(realpathSync.native(findCliExecutable('codex')),realpathSync.native(native));
  unlinkSync(native);
  writeFileSync(join(root,'codex.cmd'),'@echo NEVER EXECUTE THIS SHIM\r\n');
  const payload=join(root,'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin');
  mkdirSync(payload,{recursive:true});writeFileSync(join(payload,'codex.exe'),'native fixture');
  assert.equal(realpathSync.native(findCliExecutable('codex')),realpathSync.native(join(payload,'codex.exe')));
  assert.throws(()=>findCliExecutable('copilot',{persistedPath:()=>undefined}),/copilot.*unavailable/i);
 }finally{if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;}
});

test('Windows CLI discovery falls back to the persisted PATH when the launching terminal predates the install',()=>{
 const stale=mkdtempSync(join(tmpdir(),'hf-cli-stale-')),installed=mkdtempSync(join(tmpdir(),'hf-cli-installed-')),previousPath=process.env.PATH;
 try{
  process.env.PATH=stale;
  const native=join(installed,'claude.exe');writeFileSync(native,'native fixture');
  assert.equal(realpathSync.native(findCliExecutable('claude',{persistedPath:()=>installed})),realpathSync.native(native));
  assert.throws(()=>findCliExecutable('claude',{persistedPath:()=>stale}),/claude CLI is unavailable/);
 }finally{if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;}
});

test('persisted Windows PATH is read from the registry with variables expanded',()=>{
 const path=persistedWindowsPath();
 assert.ok(path&&!/%SystemRoot%/i.test(path));
 assert.ok(path.toLowerCase().includes('system32'));
});
