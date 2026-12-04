import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {GitDelivery,UncommittedChangesError} from '../src/git.ts';
import {contributionIdentities,identified,type IdentifiedOutcome} from '../experiments/temporal/contribution-identity.ts';
type Activities={reviewCandidate:(invocation:{cwd:string},base:string)=>Promise<unknown>;
 containedContributions:(owner:{cwd:string},contributions:(string|{directory:string;base:string})[],base:string)=>Promise<{contained:string|false;ownerUnavailable?:true}[]>};
const activitiesModule='../experiments/temporal/activities.mjs';
const {containedContributions,reviewCandidate}=await import(activitiesModule) as Activities;

async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-capture-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Capture');await git.command(repo,'config','user.email','capture@example.invalid');
 writeFileSync(join(repo,'README.md'),'base\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
 const base=await git.command(repo,'rev-parse','HEAD');
 const worktree=async(name:string)=>{const path=join(root,name);await git.command(repo,'worktree','add','-b',name,path,base);return path;};
 const commit=async(path:string,file:string,text:string)=>{writeFileSync(join(path,file),text);await git.command(path,'add',file);await git.command(path,'commit','-m',file);
  return git.command(path,'rev-parse','HEAD');};
 const invocation=(name:string,cwd:string)=>{const directory=join(root,'invocations',name);mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:name,directory,cwd}));return {id:name,directory,cwd};};
 return {root,repo,git,base,worktree,commit,invocation,close:()=>rmSync(root,{recursive:true,force:true})};
}

test('capture takes HEAD; a file that is neither committed nor ignored, or an uncommitted edit, goes back to the Developer',async()=>{
 const f=await fixture();try{
  const path=await f.worktree('author'),head=await f.commit(path,'a.txt','a\n');
  assert.deepEqual(await reviewCandidate({cwd:path},f.base),{candidate:head});
  // Generated directories missing from .gitignore could be verified without being delivered.
  mkdirSync(join(path,'.runtime'));writeFileSync(join(path,'.runtime','cache.bin'),'generated');writeFileSync(join(path,'imported.js'),'export const x=1;\n');
  assert.equal(await f.git.candidate(path),head,'capture itself still reads the committed candidate');
  assert.deepEqual(await reviewCandidate({cwd:path},f.base),{finding:'Commit these files or add them to .gitignore, then submit again: .runtime/, imported.js',repairable:true});
  await assert.rejects(f.git.candidate(path,true),/not clean/,'a reserved draft must still be pristine');
  // Ignored files (caches, generated environments) are fine.
  writeFileSync(join(path,'.gitignore'),'.runtime/\n');await f.git.command(path,'add','.gitignore','imported.js');await f.git.command(path,'commit','-m','ignore and add');
  assert.deepEqual(await reviewCandidate({cwd:path},f.base),{candidate:await f.git.command(path,'rev-parse','HEAD')});
  writeFileSync(join(path,'README.md'),'edited, not committed\n');
  await assert.rejects(f.git.candidate(path),(error:unknown)=>error instanceof UncommittedChangesError&&error.paths.join()==='README.md');
  assert.deepEqual(await reviewCandidate({cwd:path},f.base),{finding:'Commit or discard these uncommitted changes to tracked files, then submit again: README.md',repairable:true});
 }finally{f.close();}
});

test('only "not an ancestor" is the Developer\'s rebase; a Git failure stays unresolved',async()=>{
 const f=await fixture();try{
  const path=await f.worktree('author'),other=await f.worktree('other');
  await f.commit(path,'a.txt','a\n');const elsewhere=await f.commit(other,'b.txt','b\n');
  assert.deepEqual(await reviewCandidate({cwd:path},elsewhere),{finding:`The candidate does not contain its assignment base ${elsewhere}; merge or rebase onto that base, commit, and submit again.`,repairable:true});
  const missing='0123456789abcdef0123456789abcdef01234567';
  const unresolved=await reviewCandidate({cwd:path},missing) as {finding:string;repairable?:true};
  assert.match(unresolved.finding,/^Candidate capture is unresolved/);assert.equal(unresolved.repairable,undefined);
 }finally{f.close();}
});

test('a contribution is contained when merged or cherry-picked, not when work or a merge resolution is missing, and an unreadable owner is an answer',async()=>{
 const f=await fixture();try{
  const owner=await f.worktree('owner'),merged=await f.worktree('merged'),picked=await f.worktree('picked'),missing=await f.worktree('missing'),idle=await f.worktree('idle'),resolved=await f.worktree('resolved');
  const mergedHead=await f.commit(merged,'merged.txt','merged\n');
  const pickedHead=await f.commit(picked,'picked.txt','picked\n');
  await f.commit(missing,'missing.txt','missing\n');
  // A contributor merges a side branch and resolves a conflict in the merge commit; the owner takes only the ordinary commit.
  const ordinary=await f.commit(resolved,'resolved.txt','ordinary\n');
  await f.git.command(resolved,'checkout','-q','-b','side',f.base);await f.commit(resolved,'resolved.txt','side\n');
  await f.git.command(resolved,'checkout','-q','resolved');
  await f.git.command(resolved,'merge','side','-m','merge side').catch(()=>{});
  writeFileSync(join(resolved,'resolved.txt'),'resolution\n');await f.git.command(resolved,'add','resolved.txt');await f.git.command(resolved,'commit','--no-edit');
  await f.commit(owner,'owner.txt','owner\n');
  await f.git.command(owner,'merge','--no-edit',mergedHead);
  await f.git.command(owner,'cherry-pick',pickedHead,ordinary);
  const results=await containedContributions(f.invocation('owner',owner),[merged,picked,missing,idle,resolved].map((cwd,index)=>
   f.invocation(['merged','picked','missing','idle','resolved'][index]!,cwd).directory),f.base);
  assert.deepEqual(results.map(item=>item.contained),['ancestor','patch-equivalent',false,'empty',false]);
  const gone=await containedContributions({cwd:join(f.root,'no-such-owner')},[f.invocation('merged-again',merged).directory],f.base);
  assert.deepEqual([gone[0]!.contained,gone[0]!.ownerUnavailable],[false,true]);
 }finally{f.close();}
});

test('collected results keep their key and dependency edges at every level; a result without identity has none',()=>{
 const tag=(key:string,dependencies:string[]=[],contributions:IdentifiedOutcome[]=[]):IdentifiedOutcome=>identified({key,dependencies,review:{base:'b'}},{contributions});
 const leaf=tag('leaf'),needs=tag('needs',['leaf']),legacy:IdentifiedOutcome={contributions:[]},child=tag('child',[],[leaf,needs]),sibling=tag('sibling',['child']);
 const identities=contributionIdentities([child,sibling,legacy]);
 assert.deepEqual(identities.get(child),{key:'child',needed:true});
 assert.deepEqual(identities.get(sibling),{key:'sibling',needed:false});
 assert.deepEqual(identities.get(leaf),{key:'leaf',needed:true},'a grandchild is judged by its own siblings, not its parent\'s key');
 assert.deepEqual(identities.get(needs),{key:'needs',needed:false});
 assert.deepEqual(identities.get(legacy),{key:undefined,needed:false},'an unresolved identity keeps the block');
 assert.deepEqual(child.contribution,{key:'child',dependencies:[],base:'b'});
});

test('a contribution is judged from its own base: an unrelated merge in the owner draft does not disqualify its cherry-pick',async()=>{
 const f=await fixture();try{
  const owner=await f.worktree('owner'),side=await f.worktree('side');
  // The owner draft merges an unrelated branch before delegating.
  await f.commit(side,'side.txt','side\n');await f.commit(owner,'draft.txt','draft\n');
  await f.git.command(owner,'merge','--no-edit','side');
  const draft=await f.git.command(owner,'rev-parse','HEAD');
  const child=join(f.root,'child');await f.git.command(f.repo,'worktree','add','-b','child',child,draft);
  const work=await f.commit(child,'child.txt','child\n');
  await f.commit(owner,'more.txt','more\n');await f.git.command(owner,'cherry-pick',work);
  const directory=f.invocation('child',child).directory;
  const [own,shared]=[await containedContributions({cwd:owner},[{directory,base:draft}],f.base),await containedContributions({cwd:owner},[directory],f.base)];
  assert.equal(own[0]!.contained,'patch-equivalent','from its own base the range holds only its commit');
  assert.equal(shared[0]!.contained,false,'from the owner base the unrelated merge would disqualify it');
  // Nothing committed is "empty", which collection treats as not contained.
  const idle=join(f.root,'idle');await f.git.command(f.repo,'worktree','add','-b','idle',idle,draft);
  assert.equal((await containedContributions({cwd:owner},[{directory:f.invocation('idle',idle).directory,base:draft}],f.base))[0]!.contained,'empty');
 }finally{f.close();}
});

test('an empty directory is not an untracked file: git cannot commit it, so it never costs a repair round',async()=>{
 const f=await fixture();try{
  const path=await f.worktree('author'),head=await f.commit(path,'a.txt','a\n');
  mkdirSync(join(path,'empty','nested'),{recursive:true});
  assert.deepEqual(await f.git.untracked(path),[]);
  assert.deepEqual(await reviewCandidate({cwd:path},f.base),{candidate:head});
 }finally{f.close();}
});
