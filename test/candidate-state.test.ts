import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {GitDelivery,UncommittedChangesError} from '../src/project/git.ts';

function repository(t:{after(action:()=>void):void}){
  const root=mkdtempSync(join(tmpdir(),'hf-candidate-')),repo=join(root,'repo');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:'pipe'}).trim();
  git(repo,'init','-b','main');git(repo,'config','user.name','Proof');git(repo,'config','user.email','proof@example.invalid');
  return {root,repo,git};
}

test('a candidate is the commit of a worktree without changes, and every kind of change is named',async t=>{
  const {repo,git}=repository(t),delivery=new GitDelivery();
  await assert.rejects(delivery.candidate(repo),/has no commit/);
  for(const file of ['edited file.txt','old name.txt','gone.txt'])writeFileSync(join(repo,file),file+'\n'.repeat(9));
  git(repo,'add','.');git(repo,'commit','-m','base');
  assert.equal(await delivery.candidate(repo),git(repo,'rev-parse','HEAD'));
  writeFileSync(join(repo,'new.txt'),'');
  assert.equal(await delivery.candidate(repo),git(repo,'rev-parse','HEAD'),'an untracked file is reported elsewhere');
  await assert.rejects(delivery.candidate(repo,true),/Candidate worktree is not clean/);
  rmSync(join(repo,'new.txt'));
  writeFileSync(join(repo,'edited file.txt'),'changed');rmSync(join(repo,'gone.txt'));
  renameSync(join(repo,'old name.txt'),join(repo,'new näme.txt'));git(repo,'add','-A','old name.txt','new näme.txt');
  await assert.rejects(delivery.candidate(repo),error=>{
    assert.ok(error instanceof UncommittedChangesError);
    assert.deepEqual(error.paths.toSorted(),['edited file.txt','gone.txt','old name.txt -> new näme.txt']);
    return true;
  });
});

test('a conflicted file is a change too',async t=>{
  const {repo,git}=repository(t),file=join(repo,'a file.txt');
  const commit=(text:string)=>{writeFileSync(file,text);git(repo,'add','.');git(repo,'commit','-m',text);};
  commit('base');git(repo,'checkout','-b','other');commit('theirs');git(repo,'checkout','main');commit('ours');
  assert.throws(()=>git(repo,'merge','other'));
  await assert.rejects(new GitDelivery().candidate(repo),error=>error instanceof UncommittedChangesError&&error.paths.join()==='a file.txt');
});

test('the common directory is the one Git names, from a repository, a worktree, a folder in it, a bare repository and a submodule',async t=>{
  const {root,repo,git}=repository(t),delivery=new GitDelivery();
  mkdirSync(join(repo,'inner'));writeFileSync(join(repo,'inner','a.txt'),'a');git(repo,'add','.');git(repo,'commit','-m','base');
  const linked=join(root,'linked'),bare=join(root,'bare.git'),host=join(root,'host');
  git(repo,'worktree','add','--detach',linked);git(root,'clone','--bare',repo,bare);git(root,'clone',repo,host);
  git(host,'-c','protocol.file.allow=always','submodule','add',repo.replaceAll('\\','/'),'sub');
  mkdirSync(join(repo,'inner','.git'));
  for(const cwd of [repo,linked,join(linked,'inner'),join(repo,'inner'),bare,host,join(host,'sub')])
    assert.equal(await delivery.commonDirectory(cwd),realpathSync.native(git(cwd,'rev-parse','--path-format=absolute','--git-common-dir')),cwd);
  await assert.rejects(delivery.commonDirectory(root),/not a git repository/);
});
