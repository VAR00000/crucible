import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const activities:string='../experiments/temporal/activities.mjs';
const {prepareSourceReconciliation}=await import(activities) as {prepareSourceReconciliation:(owner:object,project:object,base:string,identity:string)=>Promise<{cwd:string;executable:string;args:string[]}>};
const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.invalid',...args],{cwd,encoding:'utf8',windowsHide:true}).trim();
const env={...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.invalid',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.invalid'};

function setup(conflict:boolean){
 const root=mkdtempSync(join(tmpdir(),'hf-reconcile-')),repo=join(root,'repo'),work=join(root,'work');mkdirSync(repo);
 git(repo,'init','-q','-b','main');writeFileSync(join(repo,'a.txt'),'base\n');git(repo,'add','.');git(repo,'commit','-qm','base');
 git(repo,'worktree','add','-q','-b','factory/outcome',work,'main');
 writeFileSync(join(work,conflict?'a.txt':'b.txt'),'outcome\n');git(work,'add','.');git(work,'commit','-qm','outcome change');
 writeFileSync(join(repo,'a.txt'),'moved target\n');git(repo,'commit','-qam','other outcome delivered');
 return {root,repo,work,target:git(repo,'rev-parse','main')};
}

async function reconcile(work:string,repo:string,target:string){
 const spec=await prepareSourceReconciliation({cwd:work,directory:join(work,'..','invocation')},{repo,target:'main'},target,'id');
 return spawnSync(spec.executable,spec.args,{cwd:spec.cwd,env,encoding:'utf8',windowsHide:true});
}

test('a candidate is replayed onto a moved target without a merge commit',async t=>{
 const {root,repo,work,target}=setup(false);t.after(()=>rmSync(root,{recursive:true,force:true}));
 assert.equal((await reconcile(work,repo,target)).status,0);
 assert.deepEqual(git(work,'log','--format=%s','main..HEAD').split('\n'),['outcome change']);
 assert.equal(git(work,'rev-parse','HEAD~1'),target,'the outcome sits directly on the moved target');
});

test('a conflicting replay falls back to a named merge that leaves the conflict for the Developer',async t=>{
 const {root,repo,work,target}=setup(true);t.after(()=>rmSync(root,{recursive:true,force:true}));
 assert.notEqual((await reconcile(work,repo,target)).status,0);
 assert.match(git(work,'status','--porcelain'),/^UU a\.txt/m,'the merge conflict is left in place');
 assert.equal(spawnSync('git',['rev-parse','-q','--verify','REBASE_HEAD'],{cwd:work}).status!==0,true,'no rebase is left in progress');
});
