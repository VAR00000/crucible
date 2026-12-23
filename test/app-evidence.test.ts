import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test,{type TestContext} from 'node:test';
import {appEvidenceCli} from '../src/checks/app-evidence.ts';
import {checkEnvironment,environmentUnavailableOutput} from '../src/checks/check-resource-output.ts';
import {ENVIRONMENT_UNAVAILABLE_EXIT} from '../src/checks/environments.ts';
import {captureReadGrants,checkNativeFileRead,ReadScope} from '../src/guard/mvp-read-scope.ts';
import {loadProject,parseProjectChecks} from '../src/project/project.ts';
import {selfApprovalWeakening} from '../src/checks/self-approval.ts';
// @ts-expect-error The activity is plain JavaScript.
import {prepareSourceVerification} from '../src/temporal/contribution-input.mjs';

function scratch(t:TestContext,prefix:string){
  const root=mkdtempSync(join(tmpdir(),prefix));t.after(()=>rmSync(root,{recursive:true,force:true}));return root;
}

const unit={name:'tests',executable:'node',args:['--version']};
const capture={executable:'node',args:['scripts/evidence.mjs']};
const checksOf=(config:object)=>parseProjectChecks({checks:[unit],...config}).checks;

test('appEvidence is off without the block, runs last, and defaults to tickets under its paths',()=>{
  assert.deepEqual(checksOf({}).map(check=>check.name),['tests']);
  assert.deepEqual(checksOf({appEvidence:{...capture,when:'off'}}).map(check=>check.name),['tests']);
  assert.deepEqual(checksOf({appEvidence:{when:'off'}}).map(check=>check.name),['tests']);
  const checks=checksOf({appEvidence:{...capture,paths:['src/ui/']},coverage:{...capture,report:'lcov.info'},
    environments:[{name:'preview',purpose:'Local preview',level:'unattended',tools:[],probe:{executable:'node',args:['--version']}}]});
  assert.deepEqual(checks.map(check=>check.name),['tests','coverage','app evidence']);
  const check=checks.at(-1)!;
  assert.deepEqual([check.tier,check.exclusive,check.runOnContribution,check.appEvidence],
    ['full',true,false,{when:'matching',paths:['src/ui/'],maxImages:6}]);
});

test('appEvidence refuses settings it cannot follow',()=>{
  for(const [setting,problem] of [[capture,/needs paths/],[{...capture,when:'sometimes'},/when must be/],
    [{...capture,paths:['../x']},/paths must list/],[{...capture,when:'all',maxImages:0},/maxImages/],
    [{...capture,when:'all',extra:true},/accepts only/],[{args:[],when:'all'},/appEvidence/],
    [{...capture,when:'all',environment:'missing'},/missing/]] as const)
    assert.throws(()=>checksOf({appEvidence:setting}),problem);
});

test('an environment capture names its profile so an unreachable one waits',()=>{
  const environments=[{name:'preview',purpose:'Local preview',level:'unattended',tools:[],probe:{executable:'node',args:['--version']}}];
  const check=checksOf({environments,appEvidence:{...capture,when:'all',environment:'preview'}}).at(-1)!;
  assert.equal(check.environment,'preview');
  assert.equal(checkEnvironment(check),'preview');
});

function repository(t:TestContext,script:string){
  const repo=scratch(t,'hf-evidence-');
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  git('init','-qb','main');git('config','user.email','t@example.invalid');git('config','user.name','t');
  mkdirSync(join(repo,'ui'));mkdirSync(join(repo,'scripts'));
  writeFileSync(join(repo,'scripts','evidence.mjs'),script);
  git('add','-A');git('commit','-qm','init');
  const base=git('rev-parse','HEAD');
  const change=(file:string)=>{writeFileSync(join(repo,file),file);git('add','-A');git('commit','-qm',file);return git('rev-parse','HEAD');};
  return {repo,base,change};
}

const saves=`import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
const out=process.env.CRUCIBLE_EVIDENCE_DIR;
for(const name of ['b.png','a.png','c.png','log.txt'])writeFileSync(join(out,name),name);`;

function run(repo:string,directory:string,env:Record<string,string>,setting:object={}){
  const check=checksOf({appEvidence:{...capture,paths:['ui/'],maxImages:2,...setting}}).at(-1)!;
  assert.equal(check.args[0],appEvidenceCli);
  mkdirSync(directory,{recursive:true});
  const result=spawnSync(check.executable,check.args,{cwd:repo,encoding:'utf8',windowsHide:true,
    env:{...process.env,CRUCIBLE_EVIDENCE_DIR:join(directory,'evidence'),...env}});
  const manifest=join(directory,'evidence.json');
  return {status:result.status,output:result.stdout+result.stderr,
    evidence:existsSync(manifest)?JSON.parse(readFileSync(manifest,'utf8')):undefined};
}

test('a ticket that changes what users see is captured, with screenshots capped',t=>{
  const {repo,base,change}=repository(t,saves);
  const candidate=change('ui/page.html');
  const {status,evidence,output}=run(repo,join(scratch(t,'hf-evidence-out-'),'check'),{HERDR_CHECK_BASE:base,HERDR_CHECK_CANDIDATE:candidate});
  assert.equal(status,0,output);
  assert.deepEqual(evidence,{candidate,images:['evidence/a.png','evidence/b.png'],files:['evidence/log.txt'],omittedImages:['evidence/c.png']});
});

test('another ticket is skipped, and an unchanged candidate is still captured',t=>{
  const {repo,base,change}=repository(t,saves);
  const candidate=change('server.js'),out=scratch(t,'hf-evidence-out-');
  const skipped=run(repo,join(out,'skip'),{HERDR_CHECK_BASE:base,HERDR_CHECK_CANDIDATE:candidate});
  assert.equal(skipped.status,0,skipped.output);
  assert.match(skipped.evidence.skipped,/No changed file is under appEvidence paths \(ui\/\)/);
  const same=run(repo,join(out,'same'),{HERDR_CHECK_BASE:candidate,HERDR_CHECK_CANDIDATE:candidate});
  assert.equal(same.evidence.images.length,2,same.output);
});

test('a capture that fails or saves nothing fails the check',t=>{
  const out=scratch(t,'hf-evidence-out-');
  const failing=repository(t,'process.exit(3)');
  assert.equal(run(failing.repo,join(out,'failing'),{},{when:'all'}).status,3);
  const empty=repository(t,'');
  const result=run(empty.repo,join(out,'empty'),{},{when:'all'});
  assert.equal(result.status,1);
  assert.match(result.output,/saved nothing/);
});

test('Codex may open a granted screenshot',t=>{
  const workspace=scratch(t,'hf-evidence-read-');
  writeFileSync(join(workspace,'a.png'),'png');
  const scope=new ReadScope(workspace,workspace);
  checkNativeFileRead(scope,'view_image',{path:join(workspace,'a.png'),detail:'original'},workspace);
  assert.throws(()=>checkNativeFileRead(scope,'view_image',{path:join(workspace,'..','outside.png')},workspace));
});

test('the Verifier may read the output of the checks it reviews, and nothing beside it',async t=>{
  const root=scratch(t,'hf-evidence-grant-'),workspace=join(root,'work'),verifier=join(root,'verifier'),issue=join(root,'issue.md');
  const check=join(root,'developer','check-1'),screenshot=join(check,'evidence','1-list.png'),transcript=join(root,'developer','stdout.log');
  for(const directory of [workspace,verifier,join(check,'evidence')])mkdirSync(directory,{recursive:true});
  for(const file of [screenshot,transcript,issue,join(check,'evidence.json')])writeFileSync(file,'x');
  const prepared=await prepareSourceVerification({id:'v',directory:verifier,cwd:workspace,executable:'node',args:[],stdin:'Verify the brief.',
    mvpReadSources:{files:[issue]}},{candidate:'b',author:'/author',contributions:[],
    checks:[{name:'app evidence',invocation:'check-1',candidate:'b',base:'a',state:'completed',exitCode:0,directory:check}]});
  assert.equal(prepared.finding,undefined);
  const scope=new ReadScope(workspace,workspace,captureReadGrants(workspace,verifier,workspace,process.execPath,prepared.mvpReadSources));
  for(const file of [join(check,'evidence.json'),screenshot,issue])checkNativeFileRead(scope,'read',{file_path:file},workspace);
  assert.throws(()=>checkNativeFileRead(scope,'read',{file_path:transcript},workspace),/explicit read grants/);
});

test('narrowing or removing the capture counts as weaker checks',t=>{
  const root=scratch(t,'hf-evidence-approval-');
  execFileSync('git',['init','-qb','main'],{cwd:root,windowsHide:true});
  const project=(appEvidence?:object)=>{
    const file=join(root,'crucible.json');
    writeFileSync(file,JSON.stringify({id:'app',repo:'.',target:'main',checks:[unit],...(appEvidence?{appEvidence}:{})}));
    return {...loadProject(file),timeout:60_000} as unknown as Parameters<typeof selfApprovalWeakening>[0];
  };
  const all=project({...capture,when:'all'}),matching=project({...capture,paths:['ui/','admin/']});
  const narrowed=(before:ReturnType<typeof project>,after:ReturnType<typeof project>)=>
    selfApprovalWeakening(before,after).includes('app evidence captures fewer tickets');
  assert.equal(narrowed(all,matching),true);
  assert.equal(narrowed(matching,project({...capture,paths:['ui/']})),true);
  assert.equal(narrowed(matching,all),false);
  assert.match(selfApprovalWeakening(matching,project()).join(),/app evidence/);
});

test('the invocation worker puts the evidence beside the check logs',async t=>{
  const {repo}=repository(t,saves),directory=join(scratch(t,'hf-evidence-worker-'),'check');
  mkdirSync(directory,{recursive:true});
  const check=checksOf({appEvidence:{...capture,when:'all'}}).at(-1)!;
  writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:'capture',directory,cwd:repo,
    executable:check.executable,args:check.args,timeoutMs:15_000}));
  execFileSync(process.execPath,[resolve('src/invocation-worker.ts'),join(directory,'invocation.json')],
    {env:{...process.env,CRUCIBLE_MACHINE_LEASES:'0'},timeout:20_000,windowsHide:true,stdio:'ignore'});
  assert.equal(JSON.parse(readFileSync(join(directory,'evidence.json'),'utf8')).images.length,3);
});

test('an unreachable environment is recognised through the capture, so it waits',t=>{
  const {repo}=repository(t,saves),directory=join(scratch(t,'hf-evidence-env-'),'check');
  mkdirSync(directory,{recursive:true});
  const environments=[{name:'preview',purpose:'Local preview',level:'unattended',tools:[],probe:{executable:'node',args:['-e','process.exit(1)']}}];
  const check=checksOf({environments,appEvidence:{...capture,when:'all',environment:'preview'}}).at(-1)!;
  const result=spawnSync(check.executable,check.args,{cwd:repo,encoding:'utf8',windowsHide:true,
    env:{...process.env,CRUCIBLE_EVIDENCE_DIR:join(directory,'evidence'),CRUCIBLE_ENVIRONMENT_PROBE_ATTEMPTS:'1'}});
  assert.equal(result.status,ENVIRONMENT_UNAVAILABLE_EXIT);
  assert.equal(environmentUnavailableOutput(result.stdout),true,result.stdout);
});

test('whoever opens a pull request is told how to add the screenshots, and never by committing them',()=>{
  const read=(path:string)=>readFileSync(resolve(import.meta.dirname,'..',path),'utf8');
  const operations=read('prompts/roles/engineering-operations.md'),section=operations.split('## Add screenshots to a PR')[1]?.split('\n## ')[0];
  assert.ok(section);
  assert.match(operations.split('## Add screenshots to a PR')[0]!,/\(#add-screenshots-to-a-pr\)/);
  assert.match(section,/public one anyone can, so add screenshots there only when the human asked/);
  assert.match(section,/never commit the images/);
  for(const route of ['gh pr edit <number> --attach','/pullRequests/<id>/attachments/'])assert.ok(section.includes(route),route);
  // The superagent has no factory-context; its command guide points at the same section.
  const commands=read('skills/superagent/crucible-superagent/references/commands.md');
  assert.match(commands,/\*\*Add screenshots to a PR\*\* in `prompts\/roles\/engineering-operations\.md`/);
});
