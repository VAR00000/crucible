import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {captureGlassboxSnapshot,completeGlassboxExport,GlassboxReviewLedger,openGlassboxReview,recoverGlassboxCompletions,resolveGlassboxComparison,type GlassboxComparison,type GlassboxLauncher} from '../src/checks/glassbox-review.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {FactoryStore} from '../src/store.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';

const execute=promisify(execFile);
async function git(cwd:string,...args:string[]):Promise<string>{return (await execute('git',args,{cwd,windowsHide:true})).stdout.trim();}

test('a branch review starts at the merge base and invalid refs do not become an empty comparison',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-branch-')),repo=join(root,'repo');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'shared.txt'),'base\n');await git(repo,'add','.');await git(repo,'commit','-m','base');
 const base=await git(repo,'rev-parse','HEAD');await git(repo,'branch','feature');
 writeFileSync(join(repo,'shared.txt'),'base plus target\n');await git(repo,'commit','-am','advance target');
 await git(repo,'switch','feature');writeFileSync(join(repo,'change.txt'),'feature change\n');await git(repo,'add','.');await git(repo,'commit','-m','feature');
 const result=await resolveGlassboxComparison(repo,{mode:'branch',head:'feature',base:'main'});
 assert.equal(result.base,base,'branch diff must exclude target-only commits');
 assert.equal(result.head,await git(repo,'rev-parse','feature'));
 assert.equal(result.mode,'branch');
 await assert.rejects(resolveGlassboxComparison(repo,{mode:'branch',head:'feature',base:'missing-branch'}),/invalid|unknown|ambiguous|not a valid/i);
});

test('a commit review uses its first parent and a root commit compares against the empty tree',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-commit-')),repo=join(root,'repo');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'root.txt'),'root\n');await git(repo,'add','.');await git(repo,'commit','-m','root');
 const rootCommit=await git(repo,'rev-parse','HEAD');
 const rootComparison=await resolveGlassboxComparison(repo,{mode:'commit',commit:rootCommit});
 assert.equal(rootComparison.base,'4b825dc642cb6eb9a060e54bf8d69288fbee4904');
 assert.equal(rootComparison.head,rootCommit);
 writeFileSync(join(repo,'first.txt'),'first\n');await git(repo,'add','.');await git(repo,'commit','-m','first parent');
 await git(repo,'branch','side');
 writeFileSync(join(repo,'main.txt'),'main side\n');await git(repo,'add','.');await git(repo,'commit','-m','main child');
 await git(repo,'switch','side');writeFileSync(join(repo,'side.txt'),'side child\n');await git(repo,'add','.');await git(repo,'commit','-m','side child');
 await git(repo,'switch','main');await git(repo,'merge','--no-ff','side','-m','merge sides');
 const merge=await git(repo,'rev-parse','HEAD');
 const mergeComparison=await resolveGlassboxComparison(repo,{mode:'commit',commit:merge});
 assert.equal(mergeComparison.base,await git(repo,'rev-parse',`${merge}^1`),'merge commit review follows its first parent');
});

test('an explicit two-revision comparison uses both endpoints without a merge-base substitution',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-revisions-')),repo=join(root,'repo');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'file.txt'),'one\n');await git(repo,'add','.');await git(repo,'commit','-m','one');const base=await git(repo,'rev-parse','HEAD');
 writeFileSync(join(repo,'file.txt'),'two\n');await git(repo,'commit','-am','two');const head=await git(repo,'rev-parse','HEAD');
 assert.deepEqual(await resolveGlassboxComparison(repo,{mode:'revisions',base,head}),{mode:'revisions',base,head,baseCommit:base,headCommit:head});
});

test('an uncommitted snapshot includes staged, unstaged, and nonignored untracked files without changing the project',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-working-')),repo=join(root,'repo');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'.gitignore'),'ignored.txt\n');writeFileSync(join(repo,'staged.txt'),'before\n');writeFileSync(join(repo,'unstaged.txt'),'before\n');
 await git(repo,'add','.');await git(repo,'commit','-m','base');
 writeFileSync(join(repo,'staged.txt'),'staged edit\n');await git(repo,'add','staged.txt');
 writeFileSync(join(repo,'unstaged.txt'),'unstaged edit\n');writeFileSync(join(repo,'new.txt'),'untracked edit\n');writeFileSync(join(repo,'ignored.txt'),'ignored edit\n');
 const before=await git(repo,'status','--porcelain','--untracked-files=all'),branch=await git(repo,'branch','--show-current'),head=await git(repo,'rev-parse','HEAD');
 const comparison=await resolveGlassboxComparison(repo,{mode:'working'}),snapshot=await captureGlassboxSnapshot(repo,comparison,join(root,'snapshot'));
 assert.equal(comparison.head,head);assert.equal(readFileSync(join(snapshot.headPath,'staged.txt'),'utf8'),'staged edit\n');
 assert.equal(readFileSync(join(snapshot.headPath,'unstaged.txt'),'utf8'),'unstaged edit\n');assert.equal(readFileSync(join(snapshot.headPath,'new.txt'),'utf8'),'untracked edit\n');
 assert.equal(readFileSync(join(snapshot.basePath,'staged.txt'),'utf8').replaceAll('\r\n','\n'),'before\n');assert.equal(existsSync(join(snapshot.headPath,'ignored.txt')),false);
 assert.equal(await git(repo,'status','--porcelain','--untracked-files=all'),before);assert.equal(await git(repo,'branch','--show-current'),branch);
});

test('a worktree symlink or junction cannot make a supposedly immutable review read mutable live content',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-links-')),repo=join(root,'repo'),outside=join(root,'outside');mkdirSync(repo);mkdirSync(outside);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'tracked.txt'),'base\n');await git(repo,'add','.');await git(repo,'commit','-m','base');
 writeFileSync(join(outside,'mutable.txt'),'outside\n');symlinkSync(outside,join(repo,'linked'),'junction');
 const comparison=await resolveGlassboxComparison(repo,{mode:'working'});
 await assert.rejects(captureGlassboxSnapshot(repo,comparison,join(root,'snapshot')),/symlinks or junctions/);
});

test('working snapshot rejects copied bytes that differ from the stable source observation',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-mixed-copy-')),repo=join(root,'repo');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'file.txt'),'stable source\n');await git(repo,'add','.');await git(repo,'commit','-m','base');
 writeFileSync(join(repo,'file.txt'),'accepted observation\n');const comparison=await resolveGlassboxComparison(repo,{mode:'working'});
 const alteredCopy=async(_source:string,names:readonly string[],destination:string)=>{
  mkdirSync(destination,{recursive:true});for(const name of names)writeFileSync(join(destination,name),name==='file.txt'?'transient mixed bytes\n':readFileSync(join(repo,name)));
 };
 const captureWithCopy=captureGlassboxSnapshot as unknown as (repo:string,comparison:GlassboxComparison,directory:string,copy:typeof alteredCopy)=>Promise<unknown>;
 await assert.rejects(captureWithCopy(repo,comparison,join(root,'snapshot'),alteredCopy),/worktree changed during snapshot capture/);
 assert.equal(readFileSync(join(repo,'file.txt'),'utf8'),'accepted observation\n','the source has returned to its pre-copy value');
});

test('Glassbox completion accepts only explicit export revisions once and retains comment anchors',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-complete-')),repo=join(root,'repo');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'file.txt'),'source\n');await git(repo,'add','.');await git(repo,'commit','-m','base');const head=await git(repo,'rev-parse','HEAD');
 const database=join(root,'factory.sqlite'),snapshot=join(root,'snapshot'),glassboxId='review-1',id='factory-review-1';
 const comparison=await resolveGlassboxComparison(repo,{mode:'commit',commit:head}),captured=await captureGlassboxSnapshot(repo,comparison,snapshot);
 const ledger=new GlassboxReviewLedger(database);ledger.save({id,intake:'intake',session:'session',project:'p',repo,mode:'commit',base:comparison.base,head:comparison.head,
  snapshotId:captured.snapshotId,snapshotDirectory:snapshot,dataDirectory:join(root,'data'),comparisonKey:'key',status:'open',glassboxId,revisions:[],
  createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});ledger.close();
 const exportPath=join(snapshot,'.glassbox',`review-${glassboxId}.json`);mkdirSync(join(snapshot,'.glassbox'),{recursive:true});
 const exported=(comment:string,date:string)=>({schemaVersion:1,review:{id:glassboxId,repoName:'fixture',mode:'commit',modeType:'commit',date,isCurrent:true},
  comparisons:[{fileId:'file-1',path:'src/file.ts',status:'reviewed',groundTruth:null,annotations:[{id:'annotation-1',category:'bug',content:comment,lineNumber:4,region:null,attachments:[]}]}]});
 writeFileSync(exportPath,JSON.stringify(exported('Use the checked value.','2026-01-01T00:00:00.000Z')));
 assert.deepEqual(await recoverGlassboxCompletions(database),[{review:id,revision:1}], 'a retained export recovers a completion after the hook did not record it');
 const latestPath=join(snapshot,'.glassbox','latest-review.json');
 writeFileSync(latestPath,JSON.stringify({...exported('An unrelated review overwrote latest.','2026-01-02T00:00:00.000Z'),review:{id:'other-review'}}));
 assert.deepEqual(await completeGlassboxExport(database,id,glassboxId,latestPath),{revision:1,duplicate:true,status:'received'},
  'the callback binds the immutable per-review export, not Glassbox latest-review.json');
 writeFileSync(exportPath,JSON.stringify(exported('Use the checked value.','2026-01-02T00:00:00.000Z')));
 const replay=await completeGlassboxExport(database,id,glassboxId,exportPath);
 assert.deepEqual(replay,{revision:1,duplicate:true,status:'received'});
 const stored=new GlassboxReviewLedger(database);const record=stored.get(id)!;stored.close();
 assert.deepEqual(record.revisions[0]!.comments[0],{id:'annotation-1',path:'src/file.ts',anchor:{line:4},comment:'Use the checked value.',category:'bug',snapshotId:captured.snapshotId,
  staleness:{reviewedHead:head,currentHead:head,workingTreeChanged:false}});
 writeFileSync(exportPath,JSON.stringify(exported('Use the safe value.','2026-01-03T00:00:00.000Z')));
 assert.deepEqual(await completeGlassboxExport(database,id,glassboxId,exportPath),{revision:2,duplicate:false,status:'received'});
 const retained=new GlassboxReviewLedger(database),completed=retained.get(id)!;retained.close();
 assert.equal(completed.status,'completed');
 assert.deepEqual(await recoverGlassboxCompletions(database),[{review:id,revision:2}],
  'a changed export after callback failure is recovered even after the prior revision completed');
 assert.deepEqual(await recoverGlassboxCompletions(database),[{review:id,revision:2}],
  'replayed recovery preserves the new revision identity without duplication');
});

test('opening a review uses a stable snapshot, reuses its live comparison, and keeps later drafts distinct',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-open-')),repo=join(root,'repo');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'file.txt'),'base\n');await git(repo,'add','.');await git(repo,'commit','-m','base');
 writeFileSync(join(repo,'file.txt'),'review this\n');const comparison=await resolveGlassboxComparison(repo,{mode:'working'});
 let launches=0,failOpen=false,opens:string[]=[];const launcher:GlassboxLauncher={findExecutable:()=>({entrypoint:'installed-glassbox',version:'1.2.3'}),
  isLive:async()=>true,openReview:async(url)=>{if(failOpen)throw Error('default browser is unavailable');opens.push(url);},launch:async({record,executable})=>({reviewId:`glassbox-${++launches}`,url:'http://localhost:4183/?reviewId='+launches,port:4183,
   pid:process.pid,identity:processIdentity(process.pid)!,executable:executable.entrypoint})};
 const input={database:join(root,'factory.sqlite'),state:join(root,'state'),intake:'intake',session:'session',project:'project',repo,comparison};
 const before=await git(repo,'status','--porcelain','--untracked-files=all'),branch=await git(repo,'branch','--show-current');
 const first=await openGlassboxReview(input,launcher),second=await openGlassboxReview(input,launcher);
 assert.equal('reviewId' in first&&first.reviewId,'glassbox-1');assert.equal('reused' in second&&second.reused,true);assert.equal(launches,1);
 assert.deepEqual(opens,['http://localhost:4183/?reviewId=1'],'an explicit matching request reopens the retained UI without starting another server');
 failOpen=true;await assert.rejects(openGlassboxReview(input,launcher),/default browser is unavailable/);failOpen=false;
 const stillLive=new GlassboxReviewLedger(input.database),liveRecord=stillLive.all()[0]!;stillLive.close();
 assert.equal(liveRecord.status,'open','a browser-open failure preserves the healthy review server and its retained completion state');assert.equal(launches,1);
 assert.equal(await git(repo,'status','--porcelain','--untracked-files=all'),before);assert.equal(await git(repo,'branch','--show-current'),branch);
 const ledgerBeforeCompletion=new GlassboxReviewLedger(input.database),completed=ledgerBeforeCompletion.all()[0]!;
 ledgerBeforeCompletion.save({...completed,status:'completed'});ledgerBeforeCompletion.close();
 const afterCompletion=await openGlassboxReview(input,launcher);assert.equal('reviewId' in afterCompletion&&afterCompletion.reviewId,'glassbox-1');
 assert.equal('reused' in afterCompletion&&afterCompletion.reused,true,'a matching completed review keeps its ID and earlier drafts');assert.equal(launches,1);
 writeFileSync(join(repo,'file.txt'),'a later draft\n');
 const third=await openGlassboxReview(input,launcher);assert.equal('reviewId' in third&&third.reviewId,'glassbox-2');assert.equal(launches,2);
 const ledger=new GlassboxReviewLedger(input.database),records=ledger.all();ledger.close();
 assert.equal(records.length,2);assert.notEqual(records[0]!.snapshotId,records[1]!.snapshotId);
});

test('a natural-language Orchestrator review tool opens the current project snapshot without pausing work',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-native-')),repo=join(root,'repo');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 await git(repo,'init','-b','main');await git(repo,'config','user.name','Factory Test');await git(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'file.txt'),'base\n');await git(repo,'add','.');await git(repo,'commit','-m','base');writeFileSync(join(repo,'file.txt'),'review this\n');
 const database=join(root,'factory.sqlite'),store=new FactoryStore(database),project={id:'p',repo,target:'main',checks:[]};
 store.registerProject(project);const initial=store.createIntake('p','Please review my uncommitted changes');
 const token='native-owner',session=randomUUID(),identity=processIdentity(process.pid)!;
 const intake=store.updateIntake(initial.id,initial.revision,{pending:false,native:{session,owner:{pid:process.pid,identity,token}}});
 const binding=join(root,'native.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,pid:process.pid,identity,token,bootstrap:'Load Factory context.'}));
 let launches=0;const launcher:GlassboxLauncher={findExecutable:()=>({entrypoint:'installed-glassbox',version:'1.2.3'}),isLive:async()=>true,
  openReview:async()=>{},launch:async({record,executable})=>({reviewId:`native-${++launches}`,url:'http://localhost:4190/?reviewId=native-'+launches,port:4190,pid:process.pid,identity,executable:executable.entrypoint})};
 const factory=openNativeFactory(binding,()=>undefined,launcher);
 try{
  const tool=factory.tools.find(item=>item.name==='factory-review')!;
  const result=await tool.handler({mode:'working'});assert.equal(result.resultType,'success',result.textResultForLlm);const opened=JSON.parse(result.textResultForLlm);
  assert.equal(opened.status,'open');assert.match(opened.url,/^http:\/\/localhost:4190\/\?reviewId=native-1$/);
  assert.equal(opened.mode,'working');assert.equal(opened.inProgress,false);assert.equal(launches,1);
  assert.equal(store.intake(intake.id).native?.input,undefined);assert.equal(store.intake(intake.id).native?.owner?.token,token);
  assert.notEqual(await git(repo,'status','--porcelain'),'', 'project work remains uncommitted and untouched');
  const ledger=new GlassboxReviewLedger(database),record=ledger.all()[0]!;ledger.close();
  const exportPath=join(record.snapshotDirectory,'.glassbox','review-native-1.json');mkdirSync(join(record.snapshotDirectory,'.glassbox'),{recursive:true});
  writeFileSync(exportPath,JSON.stringify({schemaVersion:1,review:{id:'native-1',repoName:'repo',mode:'working',modeType:'diff',date:new Date().toISOString(),isCurrent:true},
   comparisons:[{fileId:'file',path:'file.txt',status:'reviewed',groundTruth:null,annotations:[{id:'annotation',category:'bug',content:'Check the updated value.',lineNumber:1,region:null,attachments:[]}]}]}));
  await completeGlassboxExport(database,record.id,'native-1',exportPath);
  const feedbackTool=factory.tools.find(item=>item.name==='factory-review_feedback')!,dispositions=[{commentId:'annotation',status:'relevant',reason:'The current working tree still has the condition described by this comment.'}];
  let originRevisionBeforeFeedback=store.intake(intake.id).revision;
  let originNow=store.intake(intake.id);store.updateIntake(originNow.id,originNow.revision,{native:{...originNow.native!,codexGoalPaused:true}});
  const held=await feedbackTool.handler({reviewId:'native-1',revision:1,dispositions}),heldValue=JSON.parse(held.textResultForLlm);
  assert.equal(heldValue.status,'received');assert.equal(store.list('p').length,0,'authoritative conversation holds retain received comments without dispatch');
  const heldLedger=new GlassboxReviewLedger(database),heldRecord=heldLedger.get(record.id)!;heldLedger.close();
  assert.equal(heldRecord.revisions[0]!.status,'received','held no-job feedback remains eligible for later admission');
  assert.equal(store.intakes('p').length,1);assert.equal(store.intake(intake.id).glassboxFollowups,undefined);
  originNow=store.intake(intake.id);store.updateIntake(originNow.id,originNow.revision,{native:{...originNow.native!,discussionOnly:true,codexGoalPaused:false}});
  const discussionHeld=await feedbackTool.handler({reviewId:'native-1',revision:1,dispositions});assert.equal(JSON.parse(discussionHeld.textResultForLlm).status,'received');
  assert.equal(store.list('p').length,0);
  originNow=store.intake(intake.id);store.updateIntake(originNow.id,originNow.revision,{native:{...originNow.native!,discussionOnly:false,codexGoalPaused:false}});
  originRevisionBeforeFeedback=store.intake(intake.id).revision;
  const routed=await feedbackTool.handler({reviewId:'native-1',revision:1,dispositions}),routedValue=JSON.parse(routed.textResultForLlm);
  assert.equal(routed.resultType,'success',routed.textResultForLlm);assert.equal(routedValue.status,'queued');
  assert.equal(store.list('p').length,1);assert.equal(store.list('p')[0]!.phase,'Queued');
  assert.equal(store.intakes('p').length,2,'comments without a Factory job use an ordinary scoped intake');
  assert.deepEqual(store.list('p')[0]!.glassboxFeedbackRefs,[{review:record.id,revision:1}]);
  const origin=store.intake(intake.id),followup=store.list('p')[0]!;
  assert.equal(origin.revision,originRevisionBeforeFeedback,'linking callback metadata cannot invalidate the active human turn');
  assert.deepEqual(origin.glassboxFollowups,[{review:record.id,revision:1,job:followup.id}],
   'the scoped follow-up remains linked to the exact originating Orchestrator conversation and revision');
  assert.ok(store.conversationJobs(origin).some(item=>item.id===followup.id));
  const contextTool=factory.tools.find(item=>item.name==='factory-context')!,contextValue=JSON.parse((await contextTool.handler({})).textResultForLlm);
  assert.equal(contextValue.glassboxReviews[0].revisions[0].job,followup.id);
  assert.equal(contextValue.glassboxReviews[0].revisions[0].delivery,'Queued');
  const replay=await feedbackTool.handler({reviewId:'native-1',revision:1,dispositions});assert.equal(JSON.parse(replay.textResultForLlm).duplicate,true);
  assert.equal(store.list('p').length,1,'a callback replay cannot create another follow-up');
  const reviewBase=await git(repo,'rev-parse','HEAD');
  let job=store.update(followup.id,followup.revision,'workspace-ready',{phase:'Working',workspace:{path:repo,branch:'main',base:reviewBase}});
  writeFileSync(join(repo,'file.txt'),'a distinct existing-job review snapshot\n');
  const existingReview=JSON.parse((await tool.handler({mode:'working',jobId:followup.id})).textResultForLlm);
  assert.equal(existingReview.status,'open');assert.equal(existingReview.job,followup.id);
  const existingLedger=new GlassboxReviewLedger(database),existingRecord=existingLedger.all().find(item=>item.glassboxId==='native-2')!;existingLedger.close();
  const existingExport=join(existingRecord.snapshotDirectory,'.glassbox','review-native-2.json');mkdirSync(join(existingRecord.snapshotDirectory,'.glassbox'),{recursive:true});
  writeFileSync(existingExport,JSON.stringify({schemaVersion:1,review:{id:'native-2',repoName:'repo',mode:'working',modeType:'diff',date:new Date().toISOString(),isCurrent:true},
   comparisons:[{fileId:'file',path:'file.txt',status:'reviewed',groundTruth:null,annotations:[{id:'existing-annotation',category:'bug',content:'Preserve this existing-job correction.',lineNumber:1,region:null,attachments:[]}]}]}));
  await completeGlassboxExport(database,existingRecord.id,'native-2',existingExport);
  job=store.update(followup.id,job.revision,'fixture-delivered',{phase:'Delivered',deliveredCommit:reviewBase});
  const controlObservedBeforeSubmission=store.intake(intake.id);
  originNow=store.intake(intake.id);store.updateIntake(originNow.id,originNow.revision,{native:{...originNow.native!,discussionOnly:true}});
  assert.equal(controlObservedBeforeSubmission.native?.discussionOnly,false,'the request began under the earlier open control state');
  const admissionRace=store.queueGlassboxFeedback(intake.id,followup.id,'admission-race-review',1,['Scoped correction from a concurrent submission.']);
  assert.equal(admissionRace.queued,false,'Store admission rereads a discussion hold that changed after request context was observed');
  assert.equal(store.get(followup.id).phase,'Delivered');
  const existingDispositions=[{commentId:'existing-annotation',status:'relevant',reason:'The delivered code still has the reviewed condition.'}];
  const discussionBlocked=JSON.parse((await feedbackTool.handler({reviewId:'native-2',revision:1,dispositions:existingDispositions})).textResultForLlm);
  assert.equal(discussionBlocked.status,'received');assert.equal(store.get(followup.id).phase,'Delivered');
  const existingHeldLedger=new GlassboxReviewLedger(database),existingHeldRecord=existingHeldLedger.get(existingRecord.id)!;existingHeldLedger.close();
  assert.equal(existingHeldRecord.revisions[0]!.status,'received','held existing-job feedback is retained for later admission');
  assert.deepEqual(store.get(followup.id).glassboxFeedbackRefs,[{review:record.id,revision:1}],
   'discussion-only feedback is retained without reopening or attaching dispatch authority to a delivered job');
  originNow=store.intake(intake.id);store.updateIntake(originNow.id,originNow.revision,{native:{...originNow.native!,discussionOnly:false,codexGoalPaused:true}});
  const pauseBlocked=JSON.parse((await feedbackTool.handler({reviewId:'native-2',revision:1,dispositions:existingDispositions})).textResultForLlm);
  assert.equal(pauseBlocked.status,'received');assert.equal(store.get(followup.id).phase,'Delivered');
  originNow=store.intake(intake.id);store.updateIntake(originNow.id,originNow.revision,{native:{...originNow.native!,codexGoalPaused:false}});
  const admitted=JSON.parse((await feedbackTool.handler({reviewId:'native-2',revision:1,dispositions:existingDispositions})).textResultForLlm);
  assert.equal(admitted.status,'queued');assert.equal(store.get(followup.id).phase,'Working');
  assert.ok(store.get(followup.id).glassboxFeedbackRefs?.some(ref=>ref.review===existingRecord.id&&ref.revision===1));
  const afterAdmission=store.get(followup.id);store.update(followup.id,afterAdmission.revision,'fixture-finished',{phase:'Delivered',workspace:undefined,deliveredCommit:reviewBase});
  writeFileSync(join(repo,'file.txt'),'another draft\n');const emptyReview=await tool.handler({mode:'working'}),emptyOpened=JSON.parse(emptyReview.textResultForLlm);
  const emptyLedger=new GlassboxReviewLedger(database),emptyRecord=emptyLedger.all().find(item=>item.glassboxId===emptyOpened.reviewId)!;emptyLedger.close();
  const emptyPath=join(emptyRecord.snapshotDirectory,'.glassbox',`review-${emptyOpened.reviewId}.json`);mkdirSync(join(emptyRecord.snapshotDirectory,'.glassbox'),{recursive:true});
  writeFileSync(emptyPath,JSON.stringify({schemaVersion:1,review:{id:emptyOpened.reviewId},comparisons:[]}));
  await completeGlassboxExport(database,emptyRecord.id,emptyOpened.reviewId,emptyPath);
  const emptyResult=await feedbackTool.handler({reviewId:emptyOpened.reviewId,revision:1,dispositions:[]});
  assert.equal(JSON.parse(emptyResult.textResultForLlm).status,'applied');assert.equal(store.list('p').length,1,'empty submissions never create a job');
  const currentIntake=store.intake(intake.id),settled=store.updateIntake(currentIntake.id,currentIntake.revision,{pending:false,ready:true,
   brief:{outcome:'Choose a review workspace',acceptance:['Inspect first workspace','Inspect second workspace'],dependencies:[]},
   plan:[{key:'first',outcome:'First active workspace',acceptance:['Inspect first workspace'],covers:[0],dependencies:[]},
    {key:'second',outcome:'Second active workspace',acceptance:['Inspect second workspace'],covers:[1],dependencies:[]}]});
  store.delegateIntake(settled.id,settled.revision);
  const choices=store.conversationJobs(store.intake(intake.id)).filter(item=>item.outcome.includes('active workspace'));
  for(const choice of choices)store.update(choice.id,choice.revision,'workspace-prepared',{phase:'Working',workspace:{path:repo,branch:'main',base:await git(repo,'rev-parse','HEAD')}});
  const launchCount=launches;
  const ambiguous=JSON.parse((await tool.handler({mode:'working'})).textResultForLlm);
  assert.equal(ambiguous.status,'ambiguous');assert.equal(ambiguous.choices.length,2);assert.equal(launches,launchCount,
   'a review must ask the Orchestrator to identify one workspace instead of falling back to the project root');
 }finally{factory.close();store.close();}
});

test('a project-checkout review target bypasses one or many job workspaces without changing either checkout',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-glassbox-project-target-')),repo=join(root,'project'),firstRepo=join(root,'first-job'),secondRepo=join(root,'second-job');
 for(const path of [repo,firstRepo,secondRepo])mkdirSync(path);t.after(()=>rmSync(root,{recursive:true,force:true}));
 const prepare=async(path:string,label:string)=>{
  await git(path,'init','-b','main');await git(path,'config','user.name','Factory Test');await git(path,'config','user.email','factory@example.invalid');
  writeFileSync(join(path,'target.txt'),`${label} base\n`);await git(path,'add','.');await git(path,'commit','-m',`${label} base`);
  writeFileSync(join(path,'target.txt'),`${label} working content\n`);
 };
 await prepare(repo,'project');await prepare(firstRepo,'first job');await prepare(secondRepo,'second job');
 const database=join(root,'factory.sqlite'),store=new FactoryStore(database),project={id:'p',repo,target:'main',checks:[]};store.registerProject(project);
 const created=store.createIntake('p','Review uncommitted changes in the project checkout.');
 const intake=store.updateIntake(created.id,created.revision,{pending:false});
 const followup=(review:string,outcome:string)=>{const result=store.createGlassboxFollowup('p',intake.id,review,1,[`Review ${outcome}`],outcome,[`Review ${outcome}`]);
  if(result.held)throw Error(result.reason);return result.job;};
 const first=followup('project-target-first','First job'),second=followup('project-target-second','Second job');
 const firstJob=store.get(first.id),secondJob=store.get(second.id);
 store.update(first.id,firstJob.revision,'fixture-workspace',{phase:'Working',workspace:{path:firstRepo,branch:'main',base:await git(firstRepo,'rev-parse','HEAD')}});
 store.update(second.id,secondJob.revision,'fixture-workspace',{phase:'Paused',workspace:{path:secondRepo,branch:'main',base:await git(secondRepo,'rev-parse','HEAD')}});
 const token='project-target-owner',session=randomUUID(),identity=processIdentity(process.pid)!;
 const current=store.intake(intake.id),owned=store.updateIntake(current.id,current.revision,{native:{session,owner:{pid:process.pid,identity,token}}});
 const binding=join(root,'native.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:owned.id,session,pid:process.pid,identity,token,bootstrap:'Load Factory context.'}));
 const captures:{review:string;repo:string;text:string}[]=[];let launches=0;
 const launcher:GlassboxLauncher={findExecutable:()=>({entrypoint:'installed-glassbox',version:'1.2.3'}),isLive:async()=>true,openReview:async()=>{},
  launch:async({record,executable})=>{launches++;captures.push({review:record.id,repo:record.repo,text:readFileSync(join(record.snapshotDirectory,'head','target.txt'),'utf8')});
   return {reviewId:`project-target-${launches}`,url:`http://localhost:4191/?reviewId=project-target-${launches}`,port:4191,pid:process.pid,identity,executable:executable.entrypoint};}};
 const factory=openNativeFactory(binding,()=>undefined,launcher),tool=factory.tools.find(item=>item.name==='factory-review')!;
 assert.deepEqual((tool.parameters as any).properties.target.enum,['project'],'the native review tool exposes the explicit project-checkout target');
 const state=async(path:string)=>({head:await git(path,'rev-parse','HEAD'),branch:await git(path,'branch','--show-current'),status:await git(path,'status','--porcelain','--untracked-files=all')});
 try{
  const before={project:await state(repo),first:await state(firstRepo),second:await state(secondRepo),intake:store.intake(intake.id),jobs:[store.get(first.id),store.get(second.id)]};
  const sole=JSON.parse((await tool.handler({mode:'working'})).textResultForLlm);
  assert.equal(sole.job,first.id);assert.equal(captures.at(-1)?.repo,firstRepo);assert.equal(captures.at(-1)?.text,'first job working content\n');
  const projectReview=await tool.handler({mode:'working',target:'project'});
  assert.equal(projectReview.resultType,'success',projectReview.textResultForLlm);const projectOpened=JSON.parse(projectReview.textResultForLlm);
  assert.equal(projectOpened.job,undefined);assert.equal(captures.at(-1)?.repo,repo);assert.equal(captures.at(-1)?.text,'project working content\n');
  assert.deepEqual(store.intake(intake.id),before.intake,'project reviews do not change conversation controls');
  assert.deepEqual([store.get(first.id),store.get(second.id)],before.jobs,'project reviews do not change either job control or workspace');
  const conflict=await tool.handler({mode:'working',target:'project',jobId:first.id});assert.equal(conflict.resultType,'failure');assert.match(conflict.error!,/cannot.*job|conflict/i);
  const pausedSecond=store.get(second.id);store.update(second.id,pausedSecond.revision,'fixture-resumed',{phase:'Working',control:undefined});
  const multipleJobs=[store.get(first.id),store.get(second.id)];
  const ambiguous=JSON.parse((await tool.handler({mode:'working'})).textResultForLlm);assert.equal(ambiguous.status,'ambiguous');assert.equal(launches,2);
  const projectAmongMany=JSON.parse((await tool.handler({mode:'working',target:'project'})).textResultForLlm);
  assert.equal(projectAmongMany.job,undefined);assert.equal(captures.at(-1)?.repo,repo);assert.equal(captures.at(-1)?.text,'project working content\n');
  const named=JSON.parse((await tool.handler({mode:'working',jobId:second.id})).textResultForLlm);
  assert.equal(named.job,second.id);assert.equal(captures.at(-1)?.repo,secondRepo);assert.equal(captures.at(-1)?.text,'second job working content\n');
  assert.deepEqual({project:await state(repo),first:await state(firstRepo),second:await state(secondRepo)},
   {project:before.project,first:before.first,second:before.second},'review capture does not modify project or job source, index, branch or refs');
  assert.deepEqual(store.intake(intake.id),before.intake,'project reviews do not change conversation controls');
  assert.deepEqual([store.get(first.id),store.get(second.id)],multipleJobs,'project reviews do not change either job control or workspace');
 }finally{factory.close();store.close();}
});
