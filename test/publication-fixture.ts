// What the tests of deliveries and removals share: a repository, and Git steps that fail.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readlinkSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import type {TestContext} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';

/** A file, none, a link, a file with its rights, or the commit of a submodule. */
export type Files=Record<string,string|null|{link:string}|{mode:number;text:string}|{pin:string}>;
export function repository(t:TestContext,init:string[]=[]){
  const root=mkdtempSync(join(tmpdir(),'hf-publication-safety-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const repo=join(root,'repo');
  mkdirSync(repo);
  const git=(...args:string[])=>{
    const result=spawnSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,args.join(' ')+': '+result.stderr+result.stdout);
    return result.stdout.trim();
  };
  git('init','-q','-b','main',...init);
  git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  // Git for Windows writes other line ends. Here every computer does the same, and a test that wants them sets them itself.
  git('config','core.autocrlf','false');git('config','core.eol','lf');
  const write=(files:Files)=>{
    for(const [name,value] of Object.entries(files)){
      const file=join(repo,name);
      rmSync(file,{recursive:true,force:true});
      if(value===null)continue;
      mkdirSync(dirname(file),{recursive:true});
      if(typeof value==='string')writeFileSync(file,value);
      else if('pin' in value)mkdirSync(file);
      else if('link' in value)symlinkSync(value.link,file);
      else{writeFileSync(file,value.text);chmodSync(file,value.mode);}
    }
  };
  const commit=(files:Files,message='change')=>{
    write(files);git('add','-A','-f','.');
    for(const [name,value] of Object.entries(files))if(value&&typeof value==='object'&&'pin' in value)git('update-index','--add','--cacheinfo',`160000,${value.pin},${name}`);
    git('commit','-q','--allow-empty','-m',message);return git('rev-parse','HEAD');
  };
  /** A candidate on its own branch, with main checked out again. */
  const candidate=(files:Files)=>{git('switch','-q','-c','candidate');const made=commit(files,'candidate');git('switch','-q','main');return made;};
  return {root,repo,git,write,commit,candidate};
}
/** What a person sees in the folder: every tracked and untracked file with its content. */
export function folder(repo:string){
  const names=spawnSync('git',['-C',repo,'ls-files','-z','--cached','--others'],{encoding:'utf8',windowsHide:true}).stdout.split('\0').filter(Boolean);
  return Object.fromEntries([...new Set(names)].sort().map(name=>{
    let found;
    try{found=lstatSync(join(repo,name));}catch{/* Missing, or below a file. */}
    return [name,!found?'missing':found.isSymbolicLink()?'link '+readlinkSync(join(repo,name)):found.isDirectory()?'folder':readFileSync(join(repo,name),'utf8')];
  }));
}
export const state=(git:(...args:string[])=>string,repo:string)=>({main:git('rev-parse','main'),status:git('status','--porcelain'),index:git('ls-files','-s'),files:folder(repo)});

/** Git as it behaves when the disk, a right or another program stops one of its steps. */
export class FailingGit extends GitDelivery {
  steps:string[]=[];failAt=-1;after=false;tamper?:()=>void;
  private async step<T>(args:string[],run:()=>Promise<T>):Promise<T>{
    const index=this.steps.push(args.join(' '))-1;
    const failure=()=>Object.assign(Error('Command failed: git '+args[0]),{stderr:'error: injected failure\n',code:128});
    if(index===this.failAt&&!this.after)throw failure();
    const value=await run();
    if(args[0]==='read-tree'&&args.includes('-u')){const tamper=this.tamper;this.tamper=undefined;tamper?.();}
    if(index===this.failAt)throw failure();
    return value;
  }
  override async commandRaw(cwd:string,...args:string[]){return this.step(args,()=>super.commandRaw(cwd,...args));}
  override async commandWith(cwd:string,input:string,args:string[],settings:NodeJS.ProcessEnv={}){return this.step(args,()=>super.commandWith(cwd,input,args,settings));}
}

/** Makes one Git step of everything in this process fail, and counts the steps. */
export function failingSteps(t:TestContext){
  const control={steps:0,failAt:-1,after:false},{commandRaw,commandWith}=GitDelivery.prototype;
  const step=async<T>(run:()=>Promise<T>)=>{
    const fails=control.steps++===control.failAt,failure=()=>Object.assign(Error('injected failure'),{stderr:'error: injected failure\n',code:128});
    if(fails&&!control.after)throw failure();
    const value=await run();
    if(fails)throw failure();
    return value;
  };
  t.mock.method(GitDelivery.prototype,'commandRaw',function(this:GitDelivery,...args:Parameters<typeof commandRaw>){return step(()=>commandRaw.apply(this,args));});
  t.mock.method(GitDelivery.prototype,'commandWith',function(this:GitDelivery,...args:Parameters<typeof commandWith>){return step(()=>commandWith.apply(this,args));});
  return control;
}
