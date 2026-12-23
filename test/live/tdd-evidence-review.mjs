// Opt-in reassessment of retained development evidence; never republishes source.
// Start: node test/live/tdd-evidence-review.mjs --source <completed CSV fixture>
// Resume: node test/live/tdd-evidence-review.mjs --resume <review fixture>
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {copilotCommand} from '../../src/agents/copilot.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {invocationTimeouts} from '../../src/platform/timeouts.ts';
import {roleResult} from '../../src/checks/role-result.ts';
import {testModelPreferences,requireTestModelSupport,assertTestLaunch,assertTestModelTree,withTestDelegatePolicy} from './model-policy.ts';

await requireTestModelSupport();

const git=new GitDelivery(),adapter=new HerdrAdapter();let control;
if(process.argv[2]==='--resume')control=JSON.parse(readFileSync(join(resolve(process.argv[3]),'control.json'),'utf8'));
else{
  assert.equal(process.argv[2],'--source');assert.ok(process.argv[3]);
  const source=resolve(process.argv[3]),original=JSON.parse(readFileSync(join(source,'control.json'),'utf8'));
  const result=JSON.parse(readFileSync(join(source,'result.json'),'utf8'));
  const project={...original.project,modelPreferences:testModelPreferences()};
  assert.equal(result.delivery?.status,'delivered');
  const candidate=result.delivery.commit;
  assert.equal(await git.target(original.project),candidate);
  const root=mkdtempSync(resolve('.factory/tdd-evidence-review-')),id=randomUUID();
  const workspace=await git.create(original.project,id,join(root,'review'));
  const instructions=captureInstructions(root),development=[];
  const directories=readdirSync(source,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&entry.name.startsWith('owner-invocation')).map(entry=>join(source,entry.name));
  for(const contribution of result.contributions??[])if(contribution.directory)directories.push(contribution.directory);
  for(const directory of directories){
    const manifest=JSON.parse(readFileSync(join(directory,'invocation.json'),'utf8')),authored=roleResult(directory);
    development.push({candidate:authored.candidate??candidate,invocation:manifest.id,directory,
      summary:authored.summary??'Retained contribution',evidence:authored.evidence??[],assumptions:authored.assumptions??[]});
  }
  const job={id,project:original.project.id,generation:1,phase:'Verifying',dependencies:[],instructions,
    workspace:{...workspace,base:original.base},candidate,development,quality:result.quality,
    outcome:'Independently assess the retained historical test-first evidence for the no-pagination behavior of the delivered CSV export.',
    acceptance:['The supplied development records must establish observed behavioral RED before the actual implementation of no-pagination behavior, followed by GREEN.',
      'Inspect the retained commands and source history, distinguish the kinds of evidence they establish, and cite concrete observations supporting the verdict.',
      'Preserve the reviewed candidate and shared target. This assessment authorizes no source repair or publication.'],
    context:`Retained complete execution artifacts: ${source}. Scope this verdict to the historical evidence criterion. Other CSV behavior and quality measurements remain separately recorded.`};
  const invocation=withTestDelegatePolicy({...copilotCommand('verifier',job,project),id,directory:join(root,'invocation'),cwd:workspace.path,
    timeoutMs:invocationTimeouts(original.project).verifier,agent:{role:'verifier',name:'Verifier · historical TDD evidence',task:job.outcome}});
  invocation.args.push('--add-dir',source);
  control={root,source,project,candidate,workspace,instructions,invocation,delegatePolicy:1};
  writeFileSync(join(root,'control.json'),JSON.stringify(control,null,2));
}
console.log(JSON.stringify({root:control.root,invocation:control.invocation.id}));
assertTestLaunch(control.invocation.args);
assert.equal(control.delegatePolicy,1,'Retained fixture lacks the pre-dispatch test policy; preserve it and create a fresh review');
async function assertSharedSource(){
  assert.equal(await git.target(control.project),control.candidate);
  await git.command(control.project.repo,'diff','--exit-code',control.candidate,'--');
  assert.equal((await git.command(control.project.repo,'status','--porcelain')).trim(),'?? user-notes.txt');
  assert.equal(readFileSync(join(control.project.repo,'user-notes.txt'),'utf8'),'Preserve unfinished user notes.\n');
}
await assertSharedSource();
const handle=await adapter.launch(control.invocation);let observed;
do{observed=await adapter.observe(handle);if(observed.state==='running')await setTimeout(1000);}while(observed.state==='running');
writeFileSync(join(control.root,'observation.json'),JSON.stringify(observed,null,2));
assert.equal(observed.state,'completed');assert.equal(observed.exitCode,0);
assertTestModelTree(control.root);
const verdict=roleResult(control.invocation.directory);
writeFileSync(join(control.root,'verdict.json'),JSON.stringify(verdict,null,2));
assert.equal(verdict.candidate,control.candidate);assert.equal(verdict.pass,false,'Fault injection cannot establish historical test-first implementation');
assert.ok(Array.isArray(verdict.findings)&&verdict.findings.some(finding=>{
  const text=JSON.stringify(finding);
  return /RED|test.first|histor/i.test(text)&&/fault|inject|artific|temporary|cap|sensitivity/i.test(text);
}),'The finding must distinguish deliberately introduced failure from historical test-first evidence');
assert.ok(Array.isArray(verdict.evidence)&&verdict.evidence.length,'A negative verdict requires concrete inspected evidence');
assert.equal(await git.candidate(control.workspace.path),control.candidate);
assert.equal(await git.command(control.workspace.path,'status','--porcelain'),'');
await assertSharedSource();
writeFileSync(join(control.root,'proof.json'),JSON.stringify({candidate:control.candidate,invocation:control.invocation.id,
  instructions:control.instructions,verdict,reviewAndSharedSourcePreserved:true},null,2));
console.log('PROOF '+join(control.root,'proof.json'));
