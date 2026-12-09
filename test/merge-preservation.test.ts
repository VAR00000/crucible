import './require-harness.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {GitDelivery} from '../src/git.ts';
import {FactoryStore} from '../src/store.ts';
import {HerdrAdapter,type Invocation,type Handle,type Observation} from '../src/herdr.ts';
import {mergeReviewRequirement,validMergePreservation,type MergeReviewRequest} from '../src/merge-preservation.ts';
import {verificationPolicyHash} from '../src/verification-policy.ts';
import {captureInstructions} from '../src/engineering-skills.ts';
import {ensureTemporalRoute} from '../src/temporal-route.ts';
import {captureGoalManifest,prepareGoalIntegration} from '../src/temporal/goal-preparation.ts';
import type {TicketIntegrationMember} from '../src/temporal/ticket-integration.ts';
import {asyncLocalStorage,type Context} from '@temporalio/activity';

const execute=promisify(execFile);
class Commands extends HerdrAdapter{
 override async launch(spec:Invocation):Promise<Handle>{mkdirSync(spec.directory,{recursive:true});const result=await execute(spec.executable,spec.args,{cwd:spec.cwd,windowsHide:true,timeout:15000});writeFileSync(join(spec.directory,'stdout.log'),result.stdout);return {id:spec.id,address:'completed-tool-process',directory:spec.directory};}
 override async observe(_handle:Handle):Promise<Observation>{return {state:'completed',exitCode:0};}
 override async stop(_handle:Handle):Promise<void>{}
}
const program=(vat:boolean,stage:boolean)=>`const flags={vat:${vat},stage:${stage}}; console.log(process.argv[2]==='--stage-workbook'?(flags.stage?'staged':'missing-stage'):(flags.vat?'mapped':'missing-vat'));\n`;
const report=(request:MergeReviewRequest)=>({fingerprint:request.fingerprint,comparisons:request.merges.flatMap(merge=>merge.parents.map(parent=>({merge:merge.commit,parent:parent.commit,paths:parent.paths,evidence:['Fixture author claims parent behavior preserved; independently check this claim'],checks:['Existing VAT check returned mapped']})))});
async function fixture(documentation=true){
 const root=mkdtempSync(join(tmpdir(),'hf-merge-preservation-')),repo=join(root,'repo');mkdirSync(repo);const git=new GitDelivery();
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Fixture');await git.command(repo,'config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'workflow.cjs'),program(false,false));writeFileSync(join(repo,'calc.py'),'def value(): return 1\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
 await git.command(repo,'switch','-c','source');writeFileSync(join(repo,'workflow.cjs'),program(true,false));await git.command(repo,'commit','-am','VAT mapping');const base=await git.command(repo,'rev-parse','HEAD');await git.command(repo,'branch','delivery');
 await git.command(repo,'switch','main');writeFileSync(join(repo,'workflow.cjs'),program(false,true));if(documentation)writeFileSync(join(repo,'README.md'),'Workbook staging workflow\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','workbook staging');const incoming=await git.command(repo,'rev-parse','HEAD');
 await git.command(repo,'switch','source');await assert.rejects(git.command(repo,'merge','--no-ff','--no-commit','main'));
 writeFileSync(join(repo,'workflow.cjs'),program(true,false));await git.command(repo,'add','.');await git.command(repo,'commit','-m','bad merge keeps VAT but loses staging');const candidate=await git.command(repo,'rev-parse','HEAD');
 await git.command(repo,'merge-base','--is-ancestor',base,candidate);await git.command(repo,'merge-base','--is-ancestor',incoming,candidate);
 const invoke=async(path:string,arg:string)=>(await execute(process.execPath,[path,arg],{cwd:repo,windowsHide:true})).stdout.trim();
 assert.equal(await invoke('workflow.cjs','--vat'),'mapped','Existing VAT check still passes');
 assert.equal(await invoke('workflow.cjs','--stage-workbook'),'missing-stage','Reproduces dropped public workflow');
 const parentPath=join(root,'incoming.cjs');writeFileSync(parentPath,await git.command(repo,'show',`${incoming}:workflow.cjs`));assert.equal(await invoke(parentPath,'--stage-workbook'),'staged');
 return {root,repo,git,base,incoming,candidate};
}
test('merge evidence binds all parent paths, final candidate and policy, while corrected public workflows execute',async()=>{
 const f=await fixture(),request=(await mergeReviewRequirement(f.git,f.repo,f.base,f.candidate,'policy'))!;
 assert.equal(request.merges.length,1);assert.deepEqual(request.merges[0]!.parents.map(parent=>parent.commit),[f.base,f.incoming]);
 assert.ok(request.merges[0]!.parents.every(parent=>parent.paths.includes('workflow.cjs')));
 assert.equal(validMergePreservation(report(request),request),true);
 for(const invalid of [null,{...report(request),fingerprint:'stale'},{...report(request),comparisons:report(request).comparisons.slice(0,1)},
  {...report(request),comparisons:report(request).comparisons.map(row=>({...row,paths:[]}))},
  {...report(request),comparisons:report(request).comparisons.map(row=>({...row,checks:[]}))}])assert.equal(validMergePreservation(invalid,request),false);
 writeFileSync(join(f.repo,'workflow.cjs'),program(true,true));await f.git.command(f.repo,'commit','-am','preserve both workflows');const candidate=await f.git.command(f.repo,'rev-parse','HEAD');
 for(const [arg,expected] of [['--vat','mapped'],['--stage-workbook','staged']])assert.equal((await execute(process.execPath,['workflow.cjs',arg!],{cwd:f.repo,windowsHide:true})).stdout.trim(),expected);
 const fresh=(await mergeReviewRequirement(f.git,f.repo,f.base,candidate,'policy'))!;assert.notEqual(fresh.fingerprint,request.fingerprint);assert.equal(validMergePreservation(report(request),fresh),false);
 const policy=(await mergeReviewRequirement(f.git,f.repo,f.base,candidate,'new-policy'))!;assert.notEqual(policy.fingerprint,fresh.fingerprint);
});

test('merge enumeration treats the revision range as a revision in a deep Windows worktree',{skip:process.platform!=='win32'},async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-deep-'));let parent=root;
 while(parent.length<190)parent=join(parent,'workspace-segment');
 const deep=join(parent,'repo');mkdirSync(deep,{recursive:true});
 assert.ok(deep.length+83>260,'Exercise revision/path disambiguation beyond MAX_PATH');
 const gitDir=join(mkdtempSync(join(tmpdir(),'hf-gitdir-')),'repo.git'),git=new GitDelivery();
 await git.command(deep,'init','--separate-git-dir='+gitDir,'-b','main','.');
 await git.command(deep,'config','user.name','Fixture');await git.command(deep,'config','user.email','fixture@example.invalid');
 writeFileSync(join(deep,'base.txt'),'base\n');await git.command(deep,'add','.');await git.command(deep,'commit','-m','base');const base=await git.command(deep,'rev-parse','HEAD');
 await git.command(deep,'switch','-c','side');writeFileSync(join(deep,'side.txt'),'side\n');await git.command(deep,'add','.');await git.command(deep,'commit','-m','side');
 await git.command(deep,'switch','main');writeFileSync(join(deep,'main.txt'),'main\n');await git.command(deep,'add','.');await git.command(deep,'commit','-m','main');const incoming=await git.command(deep,'rev-parse','HEAD');
 await git.command(deep,'switch','side');await git.command(deep,'merge','--no-ff','main','-m','merge');const candidate=await git.command(deep,'rev-parse','HEAD');
 const request=await mergeReviewRequirement(git,deep,base,candidate,'policy');
 assert.equal(request?.merges.length,1);
 assert.deepEqual(request?.merges[0]?.parents.map(parent=>parent.commit),[await git.command(deep,'rev-parse',`${candidate}^1`),incoming]);
 assert.ok(request?.merges[0]?.parents.every(parent=>parent.paths.length>0));
 assert.equal(await mergeReviewRequirement(git,deep,candidate,candidate,'policy'),undefined);
});

test('joint integration stages conflicts and binds its resolution to every source head',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-joint-merge-')),repo=join(root,'repo'),directory=join(root,'goal'),git=new GitDelivery();
 mkdirSync(repo);await git.command(repo,'init','-b','main');
 await git.command(repo,'config','user.name','Fixture');await git.command(repo,'config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'shared.txt'),'baseline\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
 const project={id:'merge-fixture',repo,target:'main',checks:[{name:'fixture',kind:'test' as const,executable:process.execPath,args:['-e','']}]};
 const base=await git.target(project),store=new FactoryStore(join(root,'factory.sqlite'));
 t.after(()=>store.close());
 ensureTemporalRoute(store,project);
 const keys=['alpha','beta','gamma'];
 const plan=keys.map((key,index)=>({key,outcome:caseOutcome('Keep '+key,'Read '+key),acceptance:['Read '+key],covers:[index],dependencies:[]}));
 const brief={outcome:'Keep every behavior',acceptance:plan.flatMap(item=>item.acceptance),dependencies:[]};
 const intake=store.createIntake(project.id,brief.outcome,{project,brief});
 store.updateIntake(intake.id,intake.revision,{brief,plan,ready:true,pending:false,instructions:captureInstructions(root)});
 const manifest=await captureGoalManifest(store,intake.id,store.intake(intake.id).revision,directory);
 const members:TicketIntegrationMember[]=[];
 for(const item of plan){
  const {key}=item,cwd=(await git.create(project,randomUUID(),join(root,key),base)).path;
  writeFileSync(join(cwd,'shared.txt'),'baseline\n'+key+'\n');
  await git.command(cwd,'commit','-am',key);
  const candidate=await git.candidate(cwd),evidenceDirectory=join(directory,key,'verifier');
  mkdirSync(evidenceDirectory,{recursive:true});
  writeFileSync(join(evidenceDirectory,'stdout.log'),JSON.stringify({candidate,pass:true,findings:[]}));
  members.push({...item,workflowId:'goal/outcome/'+key,base,candidate,files:['shared.txt'],
   policyHash:verificationPolicyHash(project),authorDirectory:join(directory,key,'developer'),evidenceDirectory});
 }
 const context={cancellationSignal:new AbortController().signal} as Context;
 const prepared=await asyncLocalStorage.run(context,()=>prepareGoalIntegration(manifest,members,randomUUID(),{developer:randomUUID(),verifier:randomUUID()}));
 if('finding' in prepared)assert.fail(prepared.finding);
 assert.deepEqual(prepared.conflicts,['shared.txt']);
 const [author,,review]=prepared.args;
 assert.ok(review?.integrationTree);
 assert.match(readFileSync(join(author.cwd,'shared.txt'),'utf8'),/^<<<<<<</m);
 writeFileSync(join(author.cwd,'shared.txt'),['baseline',...keys,''].join('\n'));
 await git.command(author.cwd,'add','--','shared.txt');await git.command(author.cwd,'commit','-m','Resolve the shared file');
 const merged=await git.candidate(author.cwd);
 const activityModule='../src/temporal/activities.mjs';
 const {validateIntegrationCandidate}=await import(activityModule);
 assert.equal(await validateIntegrationCandidate(review.invocation,base,merged,review.integrationTree,members),undefined);
 const resolution=readFileSync(join(review.invocation.directory,'resolutions.diff'),'utf8');
 assert.match(resolution,/^-<<<<<<</m);
 assert.match(resolution,/^ gamma$/m);
 assert.match(await validateIntegrationCandidate(review.invocation,base,members[0]!.candidate,review.integrationTree,members),/every approved ticket commit/);
 assert.equal(await git.target(project),base);
 for(const member of members)assert.equal(await git.candidate(join(root,member.key)),member.candidate);
});
