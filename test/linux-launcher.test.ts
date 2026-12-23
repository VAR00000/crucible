import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmodSync,chownSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {assertLinuxLauncher} from '../src/platform/linux-launcher.ts';

const skip=process.platform!=='linux'&&'Checks Linux file modes and owners; Windows launchers are .exe files';
const root=process.getuid?.()===0;
const refused=/Choose a launcher that only you or root can change/;

/** An install below the home directory, whose parents are private like a real one. */
function install(t:TestContext,parent=homedir()){
  const directory=mkdtempSync(join(parent,'.crucible-test-launcher-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const folder=(name:string,mode=0o755)=>{
    const path=join(directory,name);mkdirSync(path,{recursive:true});chmodSync(path,mode);return path;
  };
  const file=(path:string,content='#!/bin/sh\nexit 0\n',mode=0o755)=>{writeFileSync(path,content);chmodSync(path,mode);return path;};
  return {directory,folder,file};
}

test('accepts a native file and an npm-style link to a script',{skip},t=>{
  const {folder,file}=install(t),bin=folder('bin'),lib=folder('lib');
  assertLinuxLauncher(file(join(bin,'native')));
  file(join(lib,'codex.js'),'#!/usr/bin/env node\n');
  symlinkSync('../lib/codex.js',join(bin,'codex'));
  assertLinuxLauncher(join(bin,'codex'));
});

test('refuses what is not an executable regular file',{skip},t=>{
  const {folder,file}=install(t),bin=folder('bin');
  assert.throws(()=>assertLinuxLauncher(file(join(bin,'plain'),'data',0o644)),/executable/);
  assert.throws(()=>assertLinuxLauncher(bin),/executable/);
  assert.throws(()=>assertLinuxLauncher(join(bin,'absent')),/ENOENT/);
});

test('refuses a file or a folder that others can write, after following links',{skip},t=>{
  const {folder,file,directory}=install(t),bin=folder('bin');
  assert.throws(()=>assertLinuxLauncher(file(join(bin,'open'),undefined,0o757)),refused);
  const shared=folder('shared',0o777),sticky=folder('sticky',0o1777);
  for(const parent of [shared,sticky]){
    const target=file(join(parent,'agent'));
    assert.throws(()=>assertLinuxLauncher(target),refused);
    symlinkSync(target,join(bin,'to-'+parent.slice(directory.length+1)));
    assert.throws(()=>assertLinuxLauncher(join(bin,'to-'+parent.slice(directory.length+1))),refused);
  }
  // A link that others can repoint is as unsafe as its target.
  symlinkSync(file(join(bin,'safe')),join(shared,'link'));
  assert.throws(()=>assertLinuxLauncher(join(shared,'link')),refused);
  assert.throws(()=>assertLinuxLauncher(file(join(bin,'interpreted'),'#!'+join(shared,'agent')+'\n')),refused);
});

test('refuses a launcher in the shared temporary directory',{skip},t=>{
  const {file,directory}=install(t,tmpdir());
  assert.throws(()=>assertLinuxLauncher(file(join(directory,'agent'))),refused);
});

test("accepts group write only for the owner's own group",{skip},t=>{
  const {folder,file}=install(t),bin=folder('bin',0o775),agent=file(join(bin,'agent'),undefined,0o775);
  // Ubuntu gives each user a group of the same name with umask 002, so npm and native installs look like this.
  // An account whose primary group has another name shares it, as far as Crucible can tell.
  const id=(flag:string)=>execFileSync('id',[flag],{encoding:'utf8'}).trim();
  if(id('-gn')===id('-un'))assertLinuxLauncher(agent);
  else assert.throws(()=>assertLinuxLauncher(agent),refused);
  const other=process.getgroups!().find(group=>group!==process.getgid!())??(root?65534:undefined);
  if(other===undefined){t.diagnostic('This account belongs to no other group.');return;}
  chownSync(bin,process.getuid!(),other);
  assert.throws(()=>assertLinuxLauncher(agent),refused);
});

test('refuses a launcher another account owns',{skip:skip||!root&&'Only root can give a file to another account'},t=>{
  const {folder,file}=install(t),agent=file(join(folder('bin'),'agent'));
  chownSync(agent,65534,65534);
  assert.throws(()=>assertLinuxLauncher(agent),refused);
});
