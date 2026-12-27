import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {targetConflictHold} from '../src/temporal/ticket-decisions.ts';

const activities:string='../src/temporal/activities.mjs';
const {prepareSourceReconciliation,describeTargetConflict}=await import(activities) as {describeTargetConflict:(cwd:string,base:string,target?:string)=>Promise<string|undefined>;prepareSourceReconciliation:(owner:object,project:object,base:string,identity:string)=>Promise<{cwd:string;executable:string;args:string[]}>};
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
 const merged=await reconcile(work,repo,target);
 assert.notEqual(merged.status,0);
 assert.match(merged.stdout,/^CONFLICT \(content\): Merge conflict in a\.txt\r?$/m,'the dashboard reads the files in conflict from this line');
 assert.match(git(work,'status','--porcelain'),/^UU a\.txt/m,'the merge conflict is left in place');
 // The owner reads which file it is and what was delivered there, never a word about a retained merge (portal fault 148).
 const words=await describeTargetConflict(work,target,'main');
 assert.equal(words,`main changed while this ticket was being built. Both changed the same place in a.txt. main already has "other outcome delivered" (commit ${git(repo,'rev-parse','--short','main')}).`);
 const verification={base:target,pass:false,status:'rejected' as const,reconciliation:true as const,directory:work,evidence:[],
  findings:['Reconcile the candidate with the current target; the retained Git merge needs repair',words!]};
 const hold=targetConflictHold(verification)!;
 assert.equal(hold.reason,words);
 assert.deepEqual(hold.ask!.suggestions.map(item=>item.label),['Join the two','Keep what is already delivered']);
 assert.doesNotMatch(JSON.stringify(hold),/Reconcile|retained/);
 assert.equal(targetConflictHold({...verification,findings:verification.findings.slice(0,1)}),undefined,'a ticket from before keeps its own words');
 assert.equal(spawnSync('git',['rev-parse','-q','--verify','REBASE_HEAD'],{cwd:work}).status!==0,true,'no rebase is left in progress');
});
