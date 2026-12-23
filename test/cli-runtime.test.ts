import './require-harness.ts';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,mkdirSync,writeFileSync,unlinkSync,realpathSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {findCliExecutable,persistedWindowsPath} from '../src/platform/cli-runtime.ts';

const windows=process.platform!=='win32'&&'Windows CLI discovery';
const linux=process.platform!=='linux'&&'Linux CLI discovery';

test('Windows CLI discovery resolves native binaries and the installed Codex npm payload without running a shim',{skip:windows},()=>{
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

test('Windows CLI discovery falls back to the persisted PATH when the launching terminal predates the install',{skip:windows},()=>{
 const stale=mkdtempSync(join(tmpdir(),'hf-cli-stale-')),installed=mkdtempSync(join(tmpdir(),'hf-cli-installed-')),previousPath=process.env.PATH;
 try{
  process.env.PATH=stale;
  const native=join(installed,'claude.exe');writeFileSync(native,'native fixture');
  assert.equal(realpathSync.native(findCliExecutable('claude',{persistedPath:()=>installed})),realpathSync.native(native));
  assert.throws(()=>findCliExecutable('claude',{persistedPath:()=>stale}),/claude CLI is unavailable/);
 }finally{if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;}
});

test('persisted Windows PATH is read from the registry with variables expanded',{skip:windows},()=>{
 const path=persistedWindowsPath();
 assert.ok(path&&!/%SystemRoot%/i.test(path));
 assert.ok(path.toLowerCase().includes('system32'));
});

test('Linux CLI discovery takes the first executable on PATH and resolves an npm Codex launcher to its native payload',{skip:linux},()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-cli-runtime-')),previousPath=process.env.PATH;
 const bin=join(root,'bin'),other=join(root,'other');
 mkdirSync(bin);mkdirSync(other);
 try{
  process.env.PATH=[bin,other].join(':');
  const plain=join(bin,'claude');writeFileSync(plain,'not executable');
  const native=join(other,'claude');writeFileSync(native,'#!/bin/sh\n');chmodSync(native,0o755);
  assert.equal(findCliExecutable('claude'),native,'A file without the execute bit is not a CLI');
  const codex=join(root,'lib/node_modules/@openai/codex'),launcher=join(codex,'bin/codex.js');
  const payload=join(codex,'node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/codex/codex');
  mkdirSync(join(codex,'bin'),{recursive:true});writeFileSync(launcher,'#!/usr/bin/env node\n');chmodSync(launcher,0o755);
  symlinkSync(launcher,join(bin,'codex'));
  assert.equal(findCliExecutable('codex'),join(bin,'codex'),'Without a payload the launcher itself runs');
  if(process.arch==='x64'){
   mkdirSync(join(payload,'..'),{recursive:true});writeFileSync(payload,'native fixture');
   assert.equal(findCliExecutable('codex'),payload);
  }
  assert.throws(()=>findCliExecutable('copilot'),/copilot CLI is unavailable/);
  const later=join(root,'later'),copilot=join(later,'copilot');
  mkdirSync(later);writeFileSync(copilot,'#!/bin/sh\n');chmodSync(copilot,0o755);
  assert.equal(findCliExecutable('copilot',{persistedPath:()=>later}),copilot);
 }finally{if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;}
});
