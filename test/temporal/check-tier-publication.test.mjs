import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import fs,{existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {asyncLocalStorage} from '@temporalio/activity';
import {GitDelivery} from '../../src/git.ts';
import {HerdrAdapter,readInvocationResult} from '../../src/herdr.ts';
import {checkEnvironment,checkInputFiles} from '../../src/check-environment.ts';
import {checkLocation,inCheckCheckout} from '../../src/check-stages.ts';
import {temporalPublicationProcess} from '../../src/repository-ownership.ts';
import {processIdentity} from '../../src/process-identity.ts';
import {reservePublication} from '../../src/temporal/publication-ownership.mjs';
import {carryCheckReceipt,deliverCandidate,prepareCheckWorkspace,preparePolicy,readVerification,removeCheckWorkspace} from '../../src/temporal/activities.mjs';

const publicationWorker=fileURLToPath(new URL('../../src/temporal/publication-worker.mjs',import.meta.url));

async function fixture(t,tier,legacy=false){
  const root=mkdtempSync(join(tmpdir(),'tier-')),repo=join(root,'repo'),git=new GitDelivery();
  let checkout;
  t.after(async()=>{
    try{if(checkout)await git.removeDetachedWorktree(repo,checkout.path,checkout.owner);}
    finally{rmSync(root,{recursive:true,force:true});}
  });
  mkdirSync(repo);
  const command=(cwd,...args)=>git.command(cwd,...args);
  await command(repo,'init','-b','main');
  await command(repo,'config','user.name','Fixture');
  await command(repo,'config','user.email','fixture@example.invalid');
  await command(repo,'commit','--allow-empty','-m','base');
  const project={id:'test',repo,target:'main',timeouts:{check:15000},checks:[{name:'test',kind:'test',tier,executable:process.execPath,args:['verify.cjs'],
    ...(legacy?{}:{crossBaseInputs:{exclude:['logo.txt']}})}]};
  const {base,path:cwd}=await git.create(project,'owner',join(root,'workspace'));
  writeFileSync(join(cwd,'verify.cjs'),'// required check');
  await command(cwd,'add','verify.cjs');await command(cwd,'commit','-m','candidate');
  const candidate=await git.candidate(cwd);
  const owner={id:'owner',cwd,directory:join(root,'owner')};
  const verifier={...owner,id:'verifier',directory:join(root,'verifier')};
  const policy=await preparePolicy(owner,candidate,base,project,true,'target');
  assert.ok(policy.policyHash,policy.finding);
  if(legacy){
    delete policy.reuseOnIntegration;
    // Freeze the pre-545 persisted contract independently of the current builder.
    policy.checks=[{id:'owner-check-0',directory:join(owner.directory,'check-0'),cwd,
      executable:process.execPath,args:['verify.cjs'],timeoutMs:15000,verificationSlot:true,
      checkAdmission:{candidate,base,target:{repo,target:'main'}}}];
  }
  if(!legacy){
    const prepared=await prepareCheckWorkspace(project,policy.checks[0].cwd,candidate);
    assert.equal(typeof prepared,'object',String(prepared));
    checkout=prepared;
  }
  const retain=(spec,output)=>{
    mkdirSync(spec.directory,{recursive:true});
    writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
    writeFileSync(join(spec.directory,'started.json'),JSON.stringify({id:spec.id,checkEnvironment:checkEnvironment()}));
    const checkInputs=spec.checkAdmission?checkInputFiles(spec):undefined;
    writeFileSync(join(spec.directory,'verification-started.json'),JSON.stringify({id:spec.id,checkInputs}));
    writeFileSync(join(spec.directory,'result.json'),JSON.stringify({id:spec.id,exitCode:0,checkInputs}));
    if(output)writeFileSync(join(spec.directory,'stdout.log'),output);
    return {invocation:spec.id,directory:spec.directory,candidate,base,state:'completed',exitCode:0,policyHash:policy.policyHash,
      ...checkLocation(spec),...(spec.checkLogicalCwd?{execution:spec}:{})};
  };
  retain(verifier,JSON.stringify({candidate,pass:true,findings:[],evidence:['Checked the candidate']}));
  const verification=await readVerification(verifier,candidate,base);
  assert.ok(verification.pass,JSON.stringify(verification));
  const spec=inCheckCheckout(policy.checks[0],checkout?.path),receipt=retain(spec);
  const integrated=retain({...spec,id:spec.id+'-integration',directory:spec.directory+'-integration'});
  const evidence={checks:tier==='fast'||legacy?[receipt]:[],integrationChecks:[integrated],verification};
  const review={project,base,concurrentDelivery:true};
  // Only the native terminal transport is replaced. Publication still runs its
  // configured worker against the temporary Git repository and ownership store.
  t.mock.method(HerdrAdapter.prototype,'find',async()=>undefined);
  t.mock.method(HerdrAdapter.prototype,'checkEnvironment',async()=>checkEnvironment());
  t.mock.method(HerdrAdapter.prototype,'observe',async handle=>readInvocationResult(handle));
  t.mock.method(HerdrAdapter.prototype,'launch',async invocation=>{
    assert.equal(invocation.args[0],publicationWorker);
    retain(invocation,execFileSync(invocation.executable,invocation.args,{cwd:repo,encoding:'utf8',windowsHide:true}));
    return invocation;
  });
  const deliver=()=>asyncLocalStorage.run({info:{attempt:1},heartbeat(){},cancellationSignal:new AbortController().signal},
    ()=>deliverCandidate(owner,review,evidence,policy,verifier,undefined,checkout?.path));
  return {owner,repo,checkout,evidence,review,receipt,deliver,base,candidate,policy,git,project,target:()=>git.target(project)};
}

test('a partial checkout cleanup can leave locked files without stranding the next attempt',async t=>{
  const root=mkdtempSync(join(tmpdir(),'tier-')),repo=join(root,'repo'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  await git.command(root,'init','-b','main',repo);
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','base');
  const project={repo,target:'main'},candidate=await git.target(project),logical=join(root,'c','assignment');
  const {path:first,owner:firstOwner}=await prepareCheckWorkspace(project,logical,candidate);
  const locked=join(first,'locked');
  writeFileSync(locked,'leftover output');
  const script=`
    $file = [IO.File]::Open($env:HF_TEST_LOCKED_FILE, 'Open', 'Read', 'Read')
    try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() }
    finally { $file.Dispose() }
  `;
  const holder=spawn(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,env:{...process.env,HF_TEST_LOCKED_FILE:locked},stdio:['pipe','pipe','inherit']});
  const closed=once(holder,'close');
  void closed.catch(()=>{});
  let second;
  try{
    const lines=createInterface({input:holder.stdout});
    assert.equal((await lines[Symbol.asyncIterator]().next()).value,'ready');
    lines.close();
    assert.match(await removeCheckWorkspace(project,first,firstOwner),/sharing violation|being used by another process/i);
    assert.equal(existsSync(join(first,'.git')),true);
    assert.match(await git.command(repo,'worktree','list','--porcelain'),/locked herdr-factory-check-/);
    second=await prepareCheckWorkspace(project,logical,candidate);
    assert.equal(typeof second,'object',String(second));
    assert.notEqual(second.path,first);
    assert.equal(await git.candidate(second.path),candidate);
    assert.equal(existsSync(join(second.path,'locked')),false);
    assert.equal(readFileSync(locked,'utf8'),'leftover output');
  }finally{holder.stdin.end();assert.equal((await closed)[0],0);}
  const third=await prepareCheckWorkspace(project,logical,candidate);
  assert.equal(existsSync(first),false,'the next preparation retries retired cleanup');
  assert.equal(await git.candidate(second.path),candidate,'an active predecessor remains owned by its attempt');
  assert.equal(await removeCheckWorkspace(project,second.path,second.owner),undefined);
  assert.equal(await removeCheckWorkspace(project,third.path,third.owner),undefined);
});

test('stale cleanup cannot remove a newly owned checkout even if the path is reused',async t=>{
  const root=mkdtempSync(join(tmpdir(),'tier-')),repo=join(root,'repo'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  await git.command(root,'init','-b','main',repo);
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','base');
  const project={repo,target:'main'},candidate=await git.target(project),logical=join(root,'c','assignment');
  const first=await prepareCheckWorkspace(project,logical,candidate);
  assert.equal(await removeCheckWorkspace(project,first.path,first.owner),undefined);
  const reuse=t.mock.method(fs,'mkdtempSync',()=>{mkdirSync(first.path);return first.path;});
  syncBuiltinESMExports();
  let second;
  try{second=await prepareCheckWorkspace(project,logical,candidate);}
  finally{reuse.mock.restore();syncBuiltinESMExports();}
  assert.equal(second.path,first.path);
  assert.equal(await removeCheckWorkspace(project,first.path,first.owner),undefined);
  assert.equal(existsSync(second.path),true);
  assert.equal(await git.candidate(second.path),candidate);
  assert.equal(await removeCheckWorkspace(project,second.path,second.owner),undefined);
});

test('publication reuses a passing check in the clean checkout and rejects a changed receipt cwd',async t=>{
  const f=await fixture(t,'fast');
  assert.notEqual(f.receipt.cwd,f.owner.cwd);
  f.evidence.checks=[{...f.receipt,cwd:f.owner.cwd}];
  f.evidence.integrationChecks=[{...f.evidence.checks[0],reusedFrom:f.receipt.invocation}];
  const changed=await f.deliver();
  assert.equal(changed.status,'unavailable');assert.match(changed.finding,/evidence is stale/);
  assert.equal(await f.target(),f.base);
  f.evidence.checks=[f.receipt];
  f.evidence.integrationChecks=[{...f.receipt,reusedFrom:f.receipt.invocation}];
  assert.equal((await f.deliver()).status,'delivered');
  assert.equal(await f.target(),f.candidate);
});

test('a clean check receipt carries after the target moves across only excluded paths',async t=>{
  const f=await fixture(t,'fast'),[previous]=f.policy.checks;
  await removeCheckWorkspace(f.project,f.checkout.path,f.checkout.owner);
  writeFileSync(join(f.repo,'logo.txt'),'a new logo');
  await f.git.command(f.repo,'add','logo.txt');await f.git.command(f.repo,'commit','-m','move target');
  const base=await f.target();
  await f.git.command(f.owner.cwd,'merge','--no-edit',base);
  const candidate=await f.git.candidate(f.owner.cwd),owner={...f.owner,id:'reconciled'};
  const policy=await preparePolicy(owner,candidate,base,f.project,true,'target'),[spec]=policy.checks;
  assert.equal(spec.cwd,previous.cwd);
  const {path:checkout,owner:checkoutOwner}=await prepareCheckWorkspace(f.project,spec.cwd,candidate);
  assert.ok(checkout);
  try{
    assert.notEqual(checkout,f.checkout.path);
    assert.equal(existsSync(f.checkout.path),false);
    const carried=await carryCheckReceipt(spec,{spec:previous,receipt:f.receipt},policy.policyHash,checkout);
    assert.equal(carried?.carriedFrom.receipt.candidate,f.candidate);
    assert.equal(carried.candidate,candidate);
    assert.equal(carried.base,base);
    assert.equal(carried.cwd,previous.cwd);
    assert.equal(carried.checkWorkspace,'clean');
  }finally{assert.equal(await removeCheckWorkspace(f.project,checkout,checkoutOwner),undefined);}
});

for(const tier of ['fast','full'])test('publication validates a retained '+tier+' invocation with fresh integration evidence written before check tiers',async t=>{
  const f=await fixture(t,tier,true);
  const result=await f.deliver();
  assert.equal(result.status,'delivered',JSON.stringify(result));
  assert.equal(await f.target(),f.candidate);
});

test('legacy validation still rejects a changed command in the retained integration manifest',async t=>{
  const f=await fixture(t,'fast',true);
  const path=join(f.evidence.integrationChecks[0].directory,'invocation.json');
  const manifest=JSON.parse(readFileSync(path,'utf8'));
  writeFileSync(path,JSON.stringify({...manifest,args:['--help']}));
  const result=await f.deliver();
  assert.equal(result.status,'unavailable');assert.match(result.finding,/Retained invocation identity changed/);
  assert.equal(await f.target(),f.base);
});

test('a pre-tier full check contract refreshes before a new publication',async t=>{
  const f=await fixture(t,'full',true);
  f.evidence.integrationChecks=[{...f.receipt,reusedFrom:f.receipt.invocation}];
  assert.deepEqual(await f.deliver(),{status:'refresh'});
  assert.equal(await f.target(),f.base);
});

test('an existing pre-tier publication reservation finishes under its captured full-check contract',async t=>{
  const f=await fixture(t,'full',true);
  f.evidence.integrationChecks=[{...f.receipt,reusedFrom:f.receipt.invocation}];
  const database=join(realpathSync.native(join(f.repo,'.git')).toLowerCase(),'herdr-factory-owner.sqlite');
  const identity=temporalPublicationProcess(f.owner);
  const publication={...identity,cwd:f.repo,executable:process.execPath,timeoutMs:300000,
    args:[publicationWorker,JSON.stringify({database,invocation:f.owner.id,
      publication:identity.id,project:{repo:f.repo,target:'main'},candidate:f.candidate,base:f.base})]};
  const db=new DatabaseSync(database);
  try{
    db.exec('CREATE TABLE ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
    reservePublication(db,{state:f.owner.directory,owner:{pid:process.pid,identity:processIdentity(process.pid)},
      effect:{kind:'temporal-delivery',invocation:f.owner.id,candidate:f.candidate,base:f.base,publication}});
    const result=await f.deliver();
    assert.equal(result.status,'delivered',JSON.stringify(result));
    assert.equal(await f.target(),f.candidate);
    assert.equal(db.prepare('SELECT id FROM ownership').get(),undefined);
  }finally{db.close();}
});

test('publication refreshes after the target leaves the candidate base ancestry',async t=>{
  const f=await fixture(t,'full');
  f.review.candidateChecksBase=f.candidate; // A reset from that commit to its parent.
  assert.deepEqual(await f.deliver(),{status:'refresh'});
  assert.equal(await f.target(),f.base);
});

for(const kind of ['reused','carried','candidate']){
  test('publication rejects a '+kind+' receipt for an integration-only check',async t=>{
    const f=await fixture(t,'full');
    f.evidence.integrationChecks=[kind==='reused'?{...f.receipt,reusedFrom:f.receipt.invocation}:
      kind==='carried'?{...f.receipt,carriedFrom:{receipt:f.receipt}}:f.receipt];
    const result=await f.deliver();
    assert.equal(result.status,{reused:'recheck',carried:'refresh',candidate:'unavailable'}[kind]);
    assert.equal(await f.target(),f.base);
  });
}
