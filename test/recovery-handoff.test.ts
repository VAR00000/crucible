import './require-harness.ts';
import {testModel} from '../src/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GitDelivery} from '../src/git.ts';
import {FactoryStore} from '../src/store.ts';
import {captureInstructions} from '../src/engineering-skills.ts';
import {copilotCommand} from '../src/copilot.ts';
import {readRecoveryEvidence,evidenceReadCommand,isEvidenceReadCommand,type RecoveryReaderBinding} from '../src/recovery-evidence.ts';
import {evaluateMvpHook,type MvpHookPolicy} from '../src/mvp-hook.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {readInstructionResource} from '../src/engineering-skills.ts';
import {backendAgentCommand} from '../src/backend-command.ts';
import {HerdrAdapter,type Invocation,type Handle,type Observation} from '../src/herdr.ts';
import {prepareMvpHooks} from '../src/mvp-native-hooks.ts';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';

async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-recovery-handoff-')),repo=join(root,'repo'),directory=join(root,'prior');mkdirSync(repo);mkdirSync(directory);const git=new GitDelivery();
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Fixture');await git.command(repo,'config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'README.md'),'Existing authorized source\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','source');const base=await git.command(repo,'rev-parse','HEAD');
 const log=join(directory,'stdout.log');writeFileSync(log,'{"type":"session.start"}\n'+('{"type":"tool.output","text":"'+ 'x'.repeat(1500)+' Über Å"}\n').repeat(10500)+'{"type":"assistant.message","data":{"content":"Observed failure: missing consumer path"}}\n');
 const store=new FactoryStore(join(root,'factory.sqlite')),project={id:'p',repo,target:'main',checks:[{name:'required check',kind:'test' as const,executable:process.execPath,args:['-e','process.exit(0)']}]};store.registerProject(project);
 let job=store.accept({project:'p',outcome:'Repair the retained impact report',acceptance:['Preserve consumer behavior','Do not publish business data'],dependencies:[],context:'The explicit amended brief supersedes the old source note. Preserve the paused external campaign.'});
 job=store.update(job.id,job.revision,'retained-recovery',{phase:'Working',workspace:{path:repo,branch:'main',base},candidate:base,controlRevision:4,
  instructions:captureInstructions(root),briefRevision:2,recovery:{attempts:3,lastEvent:'invalid-quality-impact'},feedback:['Correct the report; preserve this candidate'],feedbackEvidence:[directory],
  development:[{candidate:base,invocation:'prior-owner',directory,summary:'Retained author result',evidence:['Detailed historical observation '.repeat(3000)],assumptions:[]}]});
 return {root,repo,directory,log,store,project,job};
}
process.env.CRUCIBLE_READ_GUARD='enforce';

const taskOf=(prompt:string)=>JSON.parse(prompt.split('\n\nAssignment:\n')[1]!.split('\n\nBefore returning')[0]!);
test('recovery handoff is concise while current authority and complete evidence remain available',async t=>{
 const f=await fixture();try{
  const command=copilotCommand('developer',f.job,f.project),prompt=command.stdin!,task=taskOf(prompt);
  assert.ok(Buffer.byteLength(prompt)<24000,`Recovery prompt ${Buffer.byteLength(prompt)} bytes must reference bulky retained guidance/history`);
  t.diagnostic(`Recovery prompt ${Buffer.byteLength(prompt)} bytes; full historical evidence retained`);
  assert.equal(task.outcome,f.job.outcome);assert.deepEqual(task.acceptance,f.job.acceptance);assert.equal(task.context,f.job.context);assert.equal(task.base,f.job.workspace!.base);assert.equal(task.candidate,f.job.candidate);assert.equal(task.briefRevision,2);
  assert.ok(task.recoveryReader,'Bounded retained evidence must be directly usable');assert.ok(task.recoveryReader.commandPrefix);assert.equal(task.controls.controlRevision,4);
  const binding=command.mvpEvidenceReader!;let offset=0,parts:Buffer[]=[];
  while(true){const read=readRecoveryEvidence(binding,{id:'assignment',offset,limit:16384});assert.ok(read.kind==='slice');parts.push(Buffer.from(read.base64,'base64'));if(read.eof)break;assert.ok(read.nextCommand);offset=read.nextOffset;}
  const original=JSON.parse(Buffer.concat(parts).toString('utf8'));assert.equal(original.development[0].evidence[0],f.job.development![0]!.evidence[0]);assert.deepEqual(original.acceptance,f.job.acceptance);assert.equal(original.controls.controlRevision,4);
  for(const resource of ['roles/developer.md','roles/engineering-developer.md','roles/engineering-delegation.md','vendor/stop-that-shit/skills/stop-that-shit/SKILL.md','skills/implement/SKILL.md','skills/tdd/SKILL.md']){
   const full=readInstructionResource(f.job.instructions!,resource);assert.equal(full.content,readFileSync(full.path,'utf8'));assert.ok(prompt.replaceAll('\\','/').includes(full.path.replaceAll('\\','/')));
  }
  assert.ok(readFileSync(f.log).length>15*1024*1024);assert.equal(await new GitDelivery().command(f.repo,'status','--porcelain'),'');
 }finally{f.store.close();}
});

test('large transcript search and bounded reads keep valid byte offsets, complete bytes and immutable identity',async()=>{
 const f=await fixture();try{
  const command=copilotCommand('developer',f.job,f.project),binding=command.mvpEvidenceReader!,task=taskOf(command.stdin!);
  const manifest=JSON.parse(readFileSync(binding.manifest,'utf8')),file=manifest.files.find((file:any)=>file.path===f.log)!;assert.ok(file);
  const original=readFileSync(f.log);assert.equal(file.sha256,createHash('sha256').update(original).digest('hex'));
  const search=readRecoveryEvidence(binding,{id:file.id,find:'assistant.message'});assert.ok(search.kind==='search');assert.equal(search.matches.length,1);assert.ok(search.readFirstMatch);
  const slice=readRecoveryEvidence(binding,{id:file.id,offset:search.matches[0],limit:2048});assert.ok(slice.kind==='slice');assert.match(slice.content,/missing consumer path/);assert.ok(slice.offset+slice.bytes<=original.length);assert.deepEqual(Buffer.from(slice.base64,'base64'),original.subarray(slice.offset,slice.nextOffset));
  const end=readRecoveryEvidence(binding,{id:file.id,offset:Number.MAX_SAFE_INTEGER});assert.ok(end.kind==='slice');assert.equal(end.eof,true);assert.equal(end.bytes,0);assert.equal(end.offset,original.length);
  assert.throws(()=>readRecoveryEvidence(binding,{id:file.id,offset:-1}),/nonnegative/);assert.throws(()=>readRecoveryEvidence(binding,{id:file.id,limit:16385}),/16384/);assert.throws(()=>readRecoveryEvidence(binding,{id:'unassigned/path'}),/unavailable/);
  assert.equal(task.recoveryReader.totalResources,2);writeFileSync(f.log,'Altered retained transcript');assert.throws(()=>readRecoveryEvidence(binding,{id:file.id}),/changed/);
  writeFileSync(binding.manifest,'Altered manifest');assert.throws(()=>readRecoveryEvidence(binding,{id:'manifest'}),/manifest changed/);
 }finally{f.store.close();}
});

/** Agents run reader commands through PowerShell on Windows and a POSIX shell elsewhere. */
const runShell=(script:string)=>process.platform==='win32'
 ?promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:15000})
 :promisify(execFile)('sh',['-c',script],{timeout:15000});

test('real tool-only reader commands work under both read-only provider guards without opening arbitrary shell authority',async()=>{
 const f=await fixture();try{
  const command=copilotCommand('verifier',f.job,f.project),binding=command.mvpEvidenceReader!,task=taskOf(command.stdin!);
  const policy:MvpHookPolicy={version:1,invocation:'recovery-read',cwd:f.repo,snapshot:f.job.instructions!,mode:'review',allowedPaths:null,evidenceReader:binding};
  const allowed=(script:string,provider:'copilot'|'codex')=>evaluateMvpHook(policy,provider,provider==='copilot'?{toolName:'powershell',toolArgs:{command:script}}:{hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{cmd:script}}).allowed;
  for(const provider of ['copilot','codex'] as const){assert.equal(allowed(task.recoveryReader.tail,provider),true);assert.equal(allowed(task.recoveryReader.tail+'; Write-Output bypass',provider),false);}
  const stdout=(await runShell(task.recoveryReader.tail)).stdout;
  const read=JSON.parse(stdout);assert.match(read.content,/missing consumer path/);assert.ok(read.bytes<=8192);
  const search=JSON.parse((await runShell(task.recoveryReader.findRoleResults)).stdout);assert.equal(search.matches.length,1);
  assert.equal(isEvidenceReadCommand(binding,binding.commandPrefix+" 'e30='"),false);
  assert.equal(isEvidenceReadCommand(binding,evidenceReadCommand(binding,{id:'assignment'}).replace(binding.sha256,'0'.repeat(64))),false);
  const settings={version:1 as const,roles:{orchestrator:{cli:'codex' as const,model:testModel.modelId,reasoning:'low'},developer:{cli:'codex' as const,model:testModel.modelId,reasoning:'low'},verifier:{cli:'codex' as const,model:testModel.modelId,reasoning:'low'}}};
  const codex=backendAgentCommand(settings,{codex:{executable:'unlaunched-model',args:[]}})('verifier',f.job,f.project);assert.ok(codex.mvpEvidenceReader);assert.ok(isEvidenceReadCommand(codex.mvpEvidenceReader,task.recoveryReader.tail));
 }finally{f.store.close();}
});

test('manifest replacement after initial validation cannot supply newly accepted bytes',async()=>{
 const f=await fixture();const original=fs.readFileSync;let replaced=false;
 try{
  const binding=copilotCommand('developer',f.job,f.project).mvpEvidenceReader!;
  fs.readFileSync=((path:any,options:any)=>{const content=original(path,options);if(String(path)===binding.manifest&&!replaced){replaced=true;writeFileSync(binding.manifest,'Replaced after initial validation');}return content;}) as typeof fs.readFileSync;
  syncBuiltinESMExports();assert.throws(()=>readRecoveryEvidence(binding,{id:'manifest'}),/changed/);assert.equal(replaced,true);
 }finally{fs.readFileSync=original;syncBuiltinESMExports();f.store.close();}
});
