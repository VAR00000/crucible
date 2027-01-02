import './require-harness.ts';
import assert from 'node:assert/strict';
import {launchFixtureSync} from './fixture-process.ts';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {CancellationScope,RootCancellationScope} from '@temporalio/workflow/lib/cancellation-scope';
import {maybeGetActivator,setActivator} from '@temporalio/workflow/lib/global-attributes';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {GitDelivery} from '../src/project/git.ts';
import {readInvocationResult,type Invocation} from '../src/agents/herdr.ts';
import {roleInvocationPolicy} from '../src/guard/role-invocation-policy.ts';
import {roleResult} from '../src/checks/role-result.ts';
import {invocationProof} from '../src/temporal/invocation-workflow.ts';
import {type InvocationOutcome} from '../src/temporal/invocation-types.ts';
import {bundledNpmCli} from '../src/platform/npm-cli.ts';


const wrapper=fileURLToPath(new URL('../src/invocation-worker.ts',import.meta.url));
const brief={outcome:'Deliver the fixture change',acceptance:['The revised README is committed']};
const commit='git commit -q -m "Fix canary #27" -m "Keep author evidence"';

async function scriptedDeveloper(mode:'commit'|'guard denial'|'build denial'|'dependency denial'|'signing prerequisite',buildCommand?:string){
 const root=mkdtempSync(join(tmpdir(),'hf-developer-hook-')),repo=join(root,'repo'),directory=join(root,'developer');
 const git=new GitDelivery(),id=randomUUID();
 mkdirSync(repo);mkdirSync(directory);
 await git.command(repo,'init','-b','main');
 await git.command(repo,'config','user.name','Fixture');await git.command(repo,'config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'README.md'),'base\n');
 const buildStep=mode==='build denial'?'build':mode==='dependency denial'?'generate:tests':undefined;
 if(buildStep){
  writeFileSync(join(repo,'package.json'),JSON.stringify({
   scripts:{[buildStep]:'node build.cjs',test:mode==='dependency denial'?'npm run generate:tests && node dist/test.cjs':'node dist/test.cjs'},
  }));
  writeFileSync(join(repo,'build.cjs'),"require('node:fs').mkdirSync('dist',{recursive:true}); require('node:fs').writeFileSync('dist/test.cjs','');");
  await git.command(repo,'add','package.json','build.cjs');
 }
 await git.command(repo,'add','README.md');await git.command(repo,'commit','-m','base');
 if(mode==='signing prerequisite'){
  await git.command(repo,'config','--local','commit.gpgSign','true');
  // A user's global config may sign with SSH or X.509; pin OpenPGP so gpg.program decides.
  await git.command(repo,'config','--local','gpg.format','openpgp');
  await git.command(repo,'config','--local','gpg.program',join(root,'unavailable-gpg.exe'));
 }
 const npm=bundledNpmCli();
 const project={id:'fixture',repo,target:'main',checks:buildStep?[{name:'Tests',kind:'test' as const,executable:process.execPath,args:[npm,'test']}]:[]};
 const workspace=await git.create(project,id,join(root,'worktree'));
 const instructions=captureInstructions(root),script=join(root,'developer.cjs');
 const blockedCommit=buildCommand??(buildStep?`npm run ${buildStep}`:'git commit -q -F ../repo/README.md');
 writeFileSync(script,String.raw`
  const {spawnSync}=require('node:child_process');
  const {executeFixtureSync}=require(${JSON.stringify(fileURLToPath(new URL('./fixture-process.ts',import.meta.url)))});
  const {appendFileSync,mkdirSync,readFileSync,unlinkSync,writeFileSync}=require('node:fs');
  const {join}=require('node:path');
  const option=name=>process.argv[process.argv.indexOf(name)+1];
  const cwd=process.cwd(),session=option('--session-id');
  const journal=join(process.env.COPILOT_HOME,'session-state',session,'events.jsonl');
  mkdirSync(require('node:path').dirname(journal),{recursive:true});
  const event=(type,data)=>appendFileSync(journal,JSON.stringify({type,data})+'\n');
  event('session.start',{sessionId:session,context:{cwd}});
  event('user.message',{content:option('-i')});
  const [hook]=JSON.parse(readFileSync(join(option('--plugin-dir'),'hooks','hooks.json'),'utf8')).hooks.preToolUse;
  const allow=command=>{
   // Copilot's shell tool is PowerShell on Windows and bash elsewhere.
   const {stdout:output}=executeFixtureSync(hook.exec,hook.args,{input:JSON.stringify({cwd,toolName:process.platform==='win32'?'powershell':'bash',
    toolArgs:JSON.stringify({command})})});
   return output.trim()?JSON.parse(output).permissionDecisionReason:undefined;
  };
  const shell=command=>{
   const denial=allow(command);
   if(denial)throw Error(command+' denied: '+denial);
   if(process.platform!=='win32')return executeFixtureSync('sh',['-c',command]).stdout.trim();
   const encoded=Buffer.from(command,'utf16le').toString('base64');
   return executeFixtureSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',encoded]).stdout.trim();
  };
  writeFileSync('README.md','candidate\n');
  shell('git add README.md');
  const mode=${JSON.stringify(mode)},blocked=${JSON.stringify(blockedCommit)};
  let result;
  if(mode==='commit'){
   const candidate=shell(${JSON.stringify(commit+'; git rev-parse HEAD')});
   result={candidate,summary:'Committed the fixture'};
  }else if(mode.endsWith('denial')){
   const reason=allow(blocked);
   if(!reason)throw Error('The guard admitted the protected command');
   const {command,at}=JSON.parse(readFileSync(${JSON.stringify(join(directory,'mvp-guard','events.jsonl'))},'utf8'));
   result={waiting:{kind:'external',reason:'The command is denied by a PreToolUse hook',
    resumeCondition:'The Developer can run it',evidence:[reason],guardDenial:{command,at}}};
  }else{
   const hookFile=${JSON.stringify(join(repo,'.git','hooks','pre-commit'))},command=${JSON.stringify(commit)};
   writeFileSync(hookFile,'#!/bin/sh\nexit 0\n');
   const earlierDenial=allow(command);
   if(!earlierDenial)throw Error('The guard admitted the configured fixture hook');
   unlinkSync(hookFile);
   if(allow(command))throw Error('The guard still refused the commit after the hook was removed');
   const retried=spawnSync('git',['commit','-q','-m','Fix canary #27','-m','Keep author evidence'],{encoding:'utf8'});
   if(retried.status===0||!retried.stderr.includes('unavailable-gpg.exe'))throw Error('Expected the retried commit to fail at signing');
   result={waiting:{kind:'external',reason:'git commit is blocked by a signing hook error',
    resumeCondition:'The signing credential is restored',evidence:[earlierDenial,retried.stderr.trim()]}};
  }
  event('assistant.message',{content:JSON.stringify(result)});
  event('assistant.turn_end',{turnId:'fixture'});
  // An interactive provider stays alive after its turn. Let the wrapper stop it.
  setTimeout(()=>{throw Error('Wrapper did not stop the scripted Developer after its final turn');},60_000);
 `);
 const invocation:Invocation={id,directory,cwd:workspace.path,executable:process.execPath,args:[script],stdin:brief.outcome,
  instructions,nativeCopilot:true,codebaseMemory:false,
  ...roleInvocationPolicy('developer',{id,outcome:brief.outcome,effect:'change',instructions,workspace},project)};
 const manifest=join(directory,'invocation.json');writeFileSync(manifest,JSON.stringify(invocation));
 const child=launchFixtureSync(process.execPath,[wrapper,manifest],{cwd:workspace.path,timeout:90_000,
  env:{...process.env,COPILOT_HOME:join(root,'copilot')}});
 const completion=readInvocationResult(invocation);
 const log=join(directory,'stderr.log');
 const stderr=(child.status!==0||completion.exitCode!==0)&&existsSync(log)?readFileSync(log,'utf8').trim():'';
 const diagnostics=[child.diagnostic,completion.failure,stderr].filter(Boolean).join(' | ');
 assert.equal(child.status,0,`Scripted Developer wrapper ${mode} failed (${child.status ?? child.signal}). ${diagnostics}`);
 assert.equal(completion.exitCode,0,diagnostics || `Scripted Developer ${mode} has no successful completion receipt`);
 assert.ok(existsSync(join(directory,'native-stop-request.json')),'The wrapper must own scripted Developer shutdown');
 return {invocation,workspace,repo,git,blockedCommit};
}

test('a scripted native Developer commits through the generated hook CLI and returns the actual candidate',async()=>{
 const {git,workspace,invocation,repo}=await scriptedDeveloper('commit');
 const candidate=await git.candidate(workspace.path);
 assert.notEqual(candidate,workspace.base);
 assert.equal(roleResult(invocation.directory).candidate,candidate);
 const {reviewCandidate}=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href);
 assert.deepEqual(await reviewCandidate(invocation,workspace.base),{candidate});
 assert.equal(await git.command(workspace.path,'log','-1','--format=%B'),'Fix canary #27\n\nKeep author evidence');
 assert.equal(await git.command(repo,'rev-parse','main'),workspace.base);
});

test('the Runner attributes a blocked Developer wait to the recorded hook denial and names its command',async()=>{
 const {invocation,workspace,blockedCommit}=await scriptedDeveloper('guard denial');
 const {readAssignments}=await import(new URL('../src/temporal/assignments.mjs',import.meta.url).href);
 const decision=await readAssignments(invocation,workspace.base,'change',[],brief);
 assert.equal(decision.failureCode,'CRUCIBLE_GUARD_DENIED');
 assert.ok(decision.failure.includes(blockedCommit),decision.failure);
 assert.match(decision.failure,/Crucible fault/);
 assert.match(decision.failure,/\(rule [^)]+\)/);
 assert.equal(decision.waiting,undefined,'An observed guard fault must not become an owner hold');
 const {waiting}=roleResult(invocation.directory) as {waiting:{evidence:string[];guardDenial:{command:string;at:string}}};
 assert.ok(waiting.evidence[0]?.includes(JSON.stringify(waiting.guardDenial)),'The native refusal must provide the exact command and time');
});

test('a later signing failure on the same commit command remains an owner decision',async()=>{
 const unrelated=await scriptedDeveloper('signing prerequisite');
 const {readAssignments}=await import(new URL('../src/temporal/assignments.mjs',import.meta.url).href);
 const external=await readAssignments(unrelated.invocation,unrelated.workspace.base,'change',[],brief);
 assert.equal(external.waiting?.kind,'external');
 assert.equal(external.failureCode,undefined);
});

for(const [mode,script,command] of [
 ['build denial','build','npm run build -- --production'],
 ['build denial','build','npm run build --if-present'],
 ['build denial','build','npm run-script build'],
 ['dependency denial','generate:tests','npm run generate:tests'],
] as const){
 test(`a denied ${command} points to the missing configured check`,async()=>{
  const {invocation,workspace}=await scriptedDeveloper(mode,command);
  const {readAssignments}=await import(new URL('../src/temporal/assignments.mjs',import.meta.url).href);
  const decision=await readAssignments(invocation,workspace.base,'change',[],brief);
  const guidance=`Add npm run ${script} as a project check after Install`;
  assert.ok((roleResult(invocation.directory).waiting as {evidence:string[]}).evidence[0]!.includes(guidance));
  assert.ok(decision.ownerHold?.reason.startsWith(`Project checks are missing a step. ${guidance}`));
  assert.equal(decision.failureCode,undefined);
 });
}

test('a guard denial reference must match both the exact command and its timestamp',async()=>{
 const {invocation,workspace}=await scriptedDeveloper('guard denial');
 const {readAssignments}=await import(new URL('../src/temporal/assignments.mjs',import.meta.url).href);
 const {waiting}=roleResult(invocation.directory) as {waiting:{guardDenial:{command:string;at:string}}};
 for(const guardDenial of [{...waiting.guardDenial,command:commit},
  {...waiting.guardDenial,at:new Date(Date.parse(waiting.guardDenial.at)+1000).toISOString()}]){
  writeFileSync(join(invocation.directory,'stdout.log'),JSON.stringify({waiting:{...waiting,guardDenial}})+'\n');
  const decision=await readAssignments(invocation,workspace.base,'change',[],brief);
  assert.equal(decision.waiting?.kind,'external',JSON.stringify(guardDenial));
  assert.equal(decision.failureCode,undefined);
 }
});

// #1465: two goals ended as a fault of Crucible because their worker was not allowed to merge a commit.
test('a refused commit becomes a question to the owner that says what may be brought in',async()=>{
 const {invocation,workspace}=await scriptedDeveloper('guard denial');
 const {readAssignments}=await import(new URL('../src/temporal/assignments.mjs',import.meta.url).href);
 const command='git merge --no-edit 3efab6a',at=new Date().toISOString();
 writeFileSync(join(invocation.directory,'mvp-guard','events.jsonl'),JSON.stringify({type:'tool.guard_denied',at,invocation:invocation.id,
  observed:false,rule:'WRITE_SCOPE',reason:'Read scope requires a merge',revision:true,command})+'\n');
 writeFileSync(join(invocation.directory,'stdout.log'),JSON.stringify({waiting:{kind:'external',reason:'The guard refuses it',
  resumeCondition:'The guard permits it',evidence:['refused'],guardDenial:{command,at}}})+'\n');
 const decision=await readAssignments({...invocation,mvpGit:{...invocation.mvpGit!,target:'feature/export',integration:'main'}},workspace.base,'change',[],brief);
 assert.equal(decision.failureCode,undefined);
 assert.equal(decision.waiting?.reason,'The Developer needs commits that are not part of this ticket, for `git merge --no-edit 3efab6a`. '+
  'A ticket can use only its own work, earlier work on the same ticket, and what is on feature/export or main.');
 assert.equal(decision.waiting?.resumeCondition,'Bring those commits into feature/export, or say how the ticket goes on without them.');
});

test('a contribution guard fault preserves its sibling’s owner hold',async t=>{
 const owner:Invocation={id:'owner',directory:'owner',cwd:'worktree',executable:process.execPath,args:[]};
 const fault:InvocationOutcome={state:'completed',exitCode:0,directory:'guard',failureCode:'CRUCIBLE_GUARD_DENIED',
  failure:'The guard denied the commit',contribution:{key:'guard',dependencies:[]}};
 const reason='Restore the signing credential';
 const held:InvocationOutcome={state:'completed',exitCode:0,directory:'signing',requiredVerification:true,
  contribution:{key:'signing',dependencies:[]},verification:{base:'base',pass:false,status:'unavailable',
   directory:'signing',findings:[reason],evidence:[],ownerHold:{kind:'decision',cause:{kind:'other'},reason}}};
 const previous=maybeGetActivator();
 const rootScope=new RootCancellationScope();
 t.mock.method(CancellationScope,'current',()=>rootScope);
 t.mock.method(CancellationScope.prototype,'run',<T>(fn:()=>Promise<T>)=>fn());
 setActivator({
  rootScope,patchInternal:()=>true,updateHandlers:new Map(),signalHandlers:new Map(),queryHandlers:new Map(),
  dispatchBufferedUpdates(){},dispatchBufferedSignals(){},nextSeqs:{activity:1},bindCurrentRandom:<T>(fn:T)=>fn,
  interceptors:{outbound:[{async scheduleActivity({activityType,args}:{activityType:string;args:[Invocation,{directory:string}[]]}){
   assert.equal(activityType,'containedContributions');
   return args[1].map(({directory})=>({directory,contained:directory===fault.directory?'empty':'ancestor'}));
  }}]},
 } as unknown as NonNullable<typeof previous>);
 try{
  const review={invocation:owner,base:'base',sourceContribution:true,contributionLead:owner.cwd};
  const observed={state:'completed',exitCode:0,directory:owner.directory};
  const guardOnly=await invocationProof(owner,[],review,{...observed,contributions:[fault]});
  assert.equal(guardOnly.failureCode,fault.failureCode);
  const mixed=await invocationProof(owner,[],review,{...observed,contributions:[fault,held]});
  assert.equal(mixed.verification?.ownerHold?.reason,`Contribution signing: ${reason}`);
  assert.equal(mixed.failureCode,undefined);
  assert.equal(mixed.contributions?.[0]?.failureCode,fault.failureCode);
 }finally{setActivator(previous);}
});
