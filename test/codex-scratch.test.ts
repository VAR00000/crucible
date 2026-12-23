import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {codexSessionEnvironment} from '../src/agents/codex-session.ts';

test('native scratch keeps full-range Git operations usable below deep invocation directories', {skip:process.platform!=='win32'}, t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-scratch-'));
 const directory=join(root,'invocations','a'.repeat(Math.max(1,110-root.length-13)));mkdirSync(directory,{recursive:true});
 const previous=process.env.LOCALAPPDATA,previousTemp=process.env.TEMP;
 let environment:ReturnType<typeof codexSessionEnvironment>;
 try{
  process.env.LOCALAPPDATA=directory;process.env.TEMP=directory;
  environment=codexSessionEnvironment(directory);
 }finally{
  if(previous===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=previous;
  if(previousTemp===undefined)delete process.env.TEMP;else process.env.TEMP=previousTemp;
 }
 const scratch=environment.TEMP!;
 const scratchRoot=join(homedir(),'AppData','Local','Temp');
 const removeScratch=(path:string)=>{
  assert.ok(resolve(path)===resolve(directory,'native-tmp')
   ||dirname(resolve(path))===scratchRoot&&basename(path).startsWith('hf-cdx-'));
  rmSync(path,{recursive:true,force:true});
 };
 t.after(()=>{
  // Only remove the actual scratch returned by this test and its own invocation root.
  removeScratch(scratch);rmSync(root,{recursive:true,force:true});
 });
 assert.equal(environment.TMP,scratch);assert.equal(environment.TMPDIR,scratch);
 const cwd=join(scratch,'hf-concurrency-fixture','work','4c215cef-3b10-4bc6-a5d0-ff1c2aec3032');mkdirSync(cwd,{recursive:true});
 const git=(...args:string[])=>execFileSync('git',args,{cwd,env:environment,windowsHide:true,encoding:'utf8'}).trim();
 git('init','-b','main');git('config','user.name','Test');git('config','user.email','test@example.invalid');
 // Exercise the ordinary Windows Git limit regardless of the machine's saved setting.
 git('config','core.longpaths','false');
 writeFileSync(join(cwd,'one.txt'),'one');git('add','.');git('commit','-m','base');const base=git('rev-parse','HEAD');
 writeFileSync(join(cwd,'one.txt'),'two');git('add','.');git('commit','-m','candidate');const candidate=git('rev-parse','HEAD');
 const diff=spawnSync('git',['diff','--stat',`${base}...${candidate}`],{cwd,env:environment,windowsHide:true,encoding:'utf8'});
 assert.equal(diff.status,0,diff.stderr);assert.match(diff.stdout,/one\.txt/);
 const other=codexSessionEnvironment(directory);
 try{assert.notEqual(other.TEMP,scratch,'Separate native processes must not share their sandbox scratch');}
 finally{removeScratch(other.TEMP!);}
});
