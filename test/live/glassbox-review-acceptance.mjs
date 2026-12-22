import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {FactoryStore} from '../../src/store.ts';
import {openNativeFactory} from '../../src/frontend/native-tools.ts';
import {GlassboxReviewLedger,InstalledGlassboxLauncher} from '../../src/checks/glassbox-review.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {attachWorkerJob,inspectWorkerJob,readProcessIdentity,workerJobMembership} from '../../src/platform/windows-job.ts';

const execute=promisify(execFile),python=process.env.GLASSBOX_TEST_PYTHON ?? 'python';
const owner={pid:process.pid,identity:processIdentity(process.pid),job:randomUUID()};
if(!owner.identity)throw Error('The acceptance owner process identity is unavailable');
attachWorkerJob(owner.job,owner.pid,owner.identity);
const baseline=inspectWorkerJob(owner.job);
const root=mkdtempSync(join(tmpdir(),'hf-glassbox-native-')),repo=join(root,'repo'),database=join(root,'factory.sqlite');
let factory,store,glassbox;
let failed=false;
try{
 mkdirSync(repo);const git=async(...args)=>(await execute('git',args,{cwd:repo,windowsHide:true})).stdout.trim();
 await git('init','-b','main');await git('config','user.name','Factory Native Acceptance');await git('config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'review.txt'),'base version\n');await git('add','.');await git('commit','-m','base');const base=await git('rev-parse','HEAD');
 writeFileSync(join(repo,'review.txt'),'reviewed immutable version\n');
 store=new FactoryStore(database);store.registerProject({id:'p',repo,target:'main',checks:[{name:'fixture check',kind:'test',executable:process.execPath,args:['-e','process.exit(0)']}]});
 const initial=store.createIntake('p','Please review my uncommitted changes'),token=randomUUID(),session=randomUUID(),identity=processIdentity(process.pid);
 assert.ok(identity);
 const intake=store.updateIntake(initial.id,initial.revision,{pending:false,native:{session,owner:{pid:process.pid,identity,token}}});
 const binding=join(root,'native.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,pid:process.pid,identity,token,bootstrap:'Review the local snapshot.'}));
 factory=openNativeFactory(binding,()=>undefined,new InstalledGlassboxLauncher(false));
 const openedTool=factory.tools.find(item=>item.name==='factory-review');assert.ok(openedTool);
 const response=await openedTool.handler({mode:'working'});assert.equal(response.resultType,'success',response.textResultForLlm);
 const review=JSON.parse(response.textResultForLlm);assert.equal(review.status,'open');assert.match(review.url,/^http:\/\/localhost:/);
 const ledger=new GlassboxReviewLedger(database),record=ledger.all()[0];ledger.close();assert.ok(record);
 glassbox={pid:record.pid,identity:record.processIdentity,job:record.processJob};assert.ok(glassbox.pid&&glassbox.identity&&glassbox.job);
 assert.ok(readProcessIdentity(glassbox.pid)===glassbox.identity,'Glassbox process identity is observed');
 assert.equal(workerJobMembership(glassbox.job,glassbox.pid,glassbox.identity),'owned','the live Glassbox server is in its exact dedicated Job Object');
 assert.ok(inspectWorkerJob(glassbox.job)>=1,'Glassbox starts under its owned server containment group');
 writeFileSync(join(repo,'review.txt'),'later source edit\n');assert.equal(await git('branch','--show-current'),'main');
 const script=`import json,sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
url=sys.argv[1]
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    try:
        page=browser.new_page()
        page.goto(url,wait_until='networkidle',timeout=30000)
        page.wait_for_selector('.diff-line',timeout=15000)
        page.reload(wait_until='networkidle')
        assert 'reviewed immutable version' in page.locator('body').inner_text()
        assert 'later source edit' not in page.locator('body').inner_text()
        page.get_by_title('Refresh diffs').click()
        page.wait_for_timeout(500)
        assert 'reviewed immutable version' in page.locator('body').inner_text()
        line=page.locator('.diff-line[data-side="new"]').filter(has_text='reviewed immutable version').first
        line.click()
        page.wait_for_timeout(300)
        page.locator('textarea').fill('Keep the validation in this path.')
        page.get_by_role('button',name='Save').click()
        page.get_by_text('Keep the validation in this path.',exact=True).wait_for(timeout=10000)
        page.on('dialog',lambda dialog:dialog.accept())
        with page.expect_response(lambda response:response.request.method=='POST' and urlparse(response.url).path.endswith('/review/complete'),timeout=30000) as completed:
            page.get_by_role('button',name='Complete Review').click()
        completion=completed.value.json()
        assert completion['status']=='completed'
        page.get_by_role('button',name='Reopen Review').wait_for(timeout=10000)
        print(json.dumps({'title':page.title(),'url':page.url,'snapshotVisible':'reviewed immutable version' in page.locator('body').inner_text(),
          'sourceEditVisible':'later source edit' in page.locator('body').inner_text(),'submittedComment':'Keep the validation in this path.' in page.locator('body').inner_text(),
          'completion':completion}))
        page.screenshot(path=sys.argv[2],full_page=True)
    finally:
        browser.close()
`;
 const result=await execute(python,['-c',script,review.url,join(root,'glassbox-ui.png')],{windowsHide:true,timeout:60000,maxBuffer:2*1024*1024});
 const ui=JSON.parse(result.stdout.trim());assert.equal(ui.snapshotVisible,true);assert.equal(ui.sourceEditVisible,false);assert.equal(ui.submittedComment,true);
 assert.equal(ui.completion.hook.ok,true,JSON.stringify(ui.completion.hook));
 const completedLedger=new GlassboxReviewLedger(database),completedRecord=completedLedger.all()[0];assert.ok(completedRecord);
 assert.equal(completedRecord.status,'completed');assert.equal(completedRecord.revisions.length,1);
 const submitted=completedRecord.revisions[0];assert.equal(submitted.status,'received');assert.equal(submitted.comments.length,1);
 assert.deepEqual({path:submitted.comments[0].path,line:submitted.comments[0].anchor.line,comment:submitted.comments[0].comment,
   snapshotId:submitted.comments[0].snapshotId,workingTreeChanged:submitted.comments[0].staleness.workingTreeChanged},
  {path:'review.txt',line:1,comment:'Keep the validation in this path.',snapshotId:review.snapshotId,workingTreeChanged:true});
 const feedbackTool=factory.tools.find(item=>item.name==='factory-review_feedback');assert.ok(feedbackTool);
 const routed=await feedbackTool.handler({reviewId:review.reviewId,revision:1,dispositions:[{commentId:submitted.comments[0].id,status:'relevant',
  reason:'The edited source currently has the reviewed condition and the request targets this file.'}]});
 assert.equal(routed.resultType,'success',routed.textResultForLlm);const feedback=JSON.parse(routed.textResultForLlm);
 assert.equal(feedback.status,'queued');assert.equal(store.list('p').length,1);assert.equal(store.intakes('p').length,2);
 completedLedger.close();
 console.log(JSON.stringify({phase:'glassbox-native-acceptance',installed:record.executable,version:'1.2.3',base,
  review:{id:review.reviewId,url:review.url,mode:review.mode,snapshotId:review.snapshotId},ui,feedback:{status:feedback.status,job:feedback.job,
   comment:submitted.comments[0]}}));
}catch(error){failed=true;throw error;
}finally{
 factory?.close();store?.close();
 if(glassbox&&inspectWorkerJob(glassbox.job)>0)inspectWorkerJob(glassbox.job,true);
 if(glassbox){const deadline=Date.now()+5000;while(inspectWorkerJob(glassbox.job)>0&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
  if(readProcessIdentity(glassbox.pid)===glassbox.identity||inspectWorkerJob(glassbox.job)>0)throw Error(`Owned Glassbox containment cleanup is unconfirmed: ${glassbox.pid}/${glassbox.identity}/${glassbox.job}`);}
 const remaining=inspectWorkerJob(owner.job);if(remaining!==baseline)throw Error(`Owned browser process group cleanup is unconfirmed: before=${baseline}, after=${remaining}`);
 if(failed)console.log(JSON.stringify({phase:'failed-fixture-retained-for-diagnosis',root,owner,remaining}));
 else{rmSync(root,{recursive:true,force:true});
  if(!existsSync(root))console.log(JSON.stringify({phase:'cleanup',owner,remaining,glassbox:glassbox&&inspectWorkerJob(glassbox.job)<=0?'stopped':'foreign-or-absent'}));}
}
