import './require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip,herdrCoreTestSkip} from './fixture-prerequisites.ts';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {hasPassingCheckReceipt} from '../src/checks/check-receipt.ts';
import {inCheckCheckout,type CheckCheckout} from '../src/checks/check-stages.ts';
import {GitDelivery} from '../src/project/git.ts';
import {HerdrAdapter} from '../src/agents/herdr.ts';
import {loadProject,projectCheckInvocations,requiredProjectChecks} from '../src/project/project.ts';
import {parseAffectedCheck,planAffectedCheck} from '../src/checks/affected-checks.ts';
import {verificationPolicyHash} from '../src/checks/verification-policy.ts';
import {serializedCheck} from '../src/checks/serialized-check.ts';
import {FactoryStore,} from '../src/store.ts';
import {CHECK_FIXTURE_PREREQUISITE} from '../src/contracts/temporal-evidence-signatures.ts';
import {copyBuiltWindowsJob} from './windows-job-fixture.ts';


const execute=promisify(execFile);
const ordinaryPayload='{"components":[{"paths":["README.md"],"executable":"node.exe","args":[]}],"sharedPaths":[]}';

test('Temporal requires fresh integration for an affected check registered through the built CLI',{skip: herdrCoreTestSkip('Temporal requires fresh integration for an affected check registered through the built CLI')},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-built-affected-'));
  const repo=join(root,'repo'),install=join(root,'install'),state=join(root,'state');
  const git=new GitDelivery();
  let checkout:CheckCheckout|undefined;
  t.after(async()=>{
    try{if(checkout)await git.removeDetachedWorktree(repo,checkout.path,checkout.owner);}
    finally{rmSync(root,{recursive:true,force:true});}
  });
  mkdirSync(repo);
  mkdirSync(install);
  mkdirSync(join(install,'scripts'));
  copyFileSync(resolve('scripts/windows-job.cs'),join(install,'scripts','windows-job.cs'));
  symlinkSync(resolve('node_modules'),join(install,'node_modules'),'junction');
  writeFileSync(join(install,'package.json'),'{"type":"module"}');
  await execute(process.execPath,[resolve('node_modules/typescript/bin/tsc'),'--outDir',join(install,'dist')]);
  copyBuiltWindowsJob(install);

  const config=join(repo,'herdr-factory.json'),brief=join(root,'brief.json');
  const script='affected-check-cli.js';
  writeFileSync(join(repo,script),'console.log("Component passed")');
  writeFileSync(config,JSON.stringify({id:'built-affected',repo:'.',target:'main',checks:[
    {name:'Ordinary command',kind:'test',executable:process.execPath,args:[script,ordinaryPayload]},
    {name:'Affected command',kind:'affected',components:[{
      paths:['README.md'],executable:process.execPath,args:[script],
    }]},
  ]}));
  writeFileSync(brief,JSON.stringify({outcome:'Update documentation',acceptance:['README says updated']}));
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Factory Test');
  await git.command(repo,'config','user.email','factory@example.invalid');
  await git.command(repo,'add','-A');
  await git.command(repo,'commit','-m','Baseline');
  const base=await git.command(repo,'rev-parse','HEAD');
  // Submission registers the project on its Temporal route before delegating; this minimal install has no
  // Temporal runtime, so only the registration it performed is asserted below.
  await execute(process.execPath,[join(install,'dist/src/cli.js'),'submit',config,brief,'--state',state],
    {cwd:repo,env:{...process.env,LOCALAPPDATA:root}}).catch(()=>undefined);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const project=store.project('built-affected');
  store.close();
  assert.ok(project);
  assert.equal(project.checks[1]?.args[0],join(install,'dist/src/affected-check-cli.js'));

  writeFileSync(join(repo,'README.md'),'updated');
  await git.command(repo,'add','README.md');
  await git.command(repo,'commit','-m','Update documentation');
  const candidate=await git.command(repo,'rev-parse','HEAD'),policyHash=verificationPolicyHash(project);
  const activities=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href);
  const policy=await activities.preparePolicy({id:randomUUID(),directory:join(root,'candidate'),cwd:repo},
    candidate,base,project,undefined,'workspace');
  assert.equal(policy.finding,undefined);
  assert.equal(policy.policyHash,policyHash);
  assert.equal(policy.checks.length,2);
  const prepared=await activities.prepareCheckWorkspace(project,policy.checks[0].cwd,candidate);
  assert.equal(typeof prepared,'object',String(prepared));
  checkout=prepared;
  const cleanCheckout:string=prepared.path;
  const adapter=new HerdrAdapter();
  const reused=[];
  for(const logical of policy.checks){
    const spec=inCheckCheckout(logical,cleanCheckout);
    const handle=await adapter.launch(spec);
    const deadline=Date.now()+30000;
    let observed=await adapter.observe(handle);
    try {
      while(observed.state==='running'&&Date.now()<deadline){
        await delay(30);
        observed=await adapter.observe(handle);
      }
      assert.equal(observed.state,'completed');
      assert.equal(observed.exitCode,0,JSON.stringify(observed));
    } finally {
      if(observed.state==='running')await adapter.stop(handle);
    }
    assert.match(readFileSync(join(spec.directory,'stdout.log'),'utf8'),/Component passed/);
    const receipt={candidate,base,policyHash,invocation:spec.id,directory:spec.directory,...observed,execution:spec};
    reused.push(await activities.checkReuseRefusal(logical,receipt,candidate,base,policyHash,cleanCheckout));
  }
  t.diagnostic(JSON.stringify({base,candidate,policyHash,reused}));
  assert.deepEqual(reused,[undefined,'an affected check has no input fingerprint'],'Only the ordinary command can reuse a candidate receipt');
});

test('Temporal retries a declarative check when its selected executable is restored in place',{skip: herdrCoreSkip},async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-affected-recovery-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();
  const executable=join(root,process.platform==='win32'?'component.exe':'component');
  const unrelated=join(root,'unrelated.exe');
  mkdirSync(repo);
  writeFileSync(join(repo,'README.md'),'baseline');
  const config=join(root,'herdr-factory.json');
  writeFileSync(config,JSON.stringify({id:'affected-recovery',repo,target:'main',checks:[{
    name:'Affected checks',kind:'affected',components:[
      {paths:['README.md'],executable,args:['--version']},
      {paths:['unrelated/'],executable:unrelated,args:['--version']},
    ],
  }]}));
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Factory Test');
  await git.command(repo,'config','user.email','factory@example.invalid');
  await git.command(repo,'add','README.md');
  await git.command(repo,'commit','-m','Baseline');
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'README.md'),'updated');
  await git.command(repo,'commit','-am','Select the affected executable');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  const project=loadProject(config),policyHash=verificationPolicyHash(project);
  const adapter=new HerdrAdapter();
  const plan=(id:string)=>{
    const [check]=projectCheckInvocations({id,directory:join(root,id),cwd:repo},
      requiredProjectChecks(project,false),15000,undefined,{base,candidate});
    return {...check!,...serializedCheck(repo,check!)};
  };
  const run=async (spec:ReturnType<typeof plan>)=>{
    const handle=await adapter.launch(spec);
    const deadline=Date.now()+30000;
    let observed=await adapter.observe(handle);
    try {
      while(observed.state==='running'&&Date.now()<deadline){
        await delay(30);
        observed=await adapter.observe(handle);
      }
      assert.equal(observed.state,'completed');
      return observed;
    } finally {
      if(observed.state==='running')await adapter.stop(handle);
    }
  };
  const failed=plan(randomUUID()),fresh=plan(randomUUID());
  const observed=await run(failed);
  assert.equal(observed.state,'completed');
  assert.notEqual(observed.exitCode,0);
  const activity=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href);
  const receipt={candidate,base,policyHash,invocation:failed.id,directory:failed.directory,...observed};
  assert.equal(await activity.changedFailedCheckInputs(failed,receipt,fresh),false);
  copyFileSync(process.execPath,executable);
  assert.equal(await activity.changedFailedCheckInputs(failed,receipt,fresh),true,
    'Restoring the selected executable must admit the same candidate without requiring the unrelated tool');
  assert.equal(observed.failureCode,CHECK_FIXTURE_PREREQUISITE);
  assert.match(observed.failure??'',/component(?:\.exe)?/);
  assert.doesNotMatch(observed.failure??'',/unrelated\.exe/);
  const retried=await run(fresh);
  assert.equal(retried.exitCode,0,JSON.stringify(retried));
  assert.match(readFileSync(join(fresh.directory,'stdout.log'),'utf8'),/^v\d+\.\d+\.\d+/m);
  assert.equal(hasPassingCheckReceipt(fresh),false);
  assert.equal(hasPassingCheckReceipt(fresh,true),true);
  t.diagnostic(JSON.stringify({base,candidate,policyHash,failed:failed.id,retry:fresh.id,exit:retried.exitCode}));
});

test('ordinary configured Python checks run the repository selector with both committed revisions',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-python-affected-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'project'),git=new GitDelivery();
  mkdirSync(repo);
  const docs=readFileSync(resolve('docs/REFERENCE.md'),'utf8');
  const published=docs.match(/<!-- affected-python-project -->\r?\n```json\r?\n([\s\S]*?)```/)?.[1];
  assert.ok(published,'The published project configuration must be loadable as shown');
  // The published example names the Windows interpreter. Elsewhere Python is python3.
  const python=process.platform==='win32'?'python.exe':'python3';
  const config=published.replaceAll('"python.exe"',JSON.stringify(python));
  writeFileSync(join(repo,'herdr-factory.json'),config);
  mkdirSync(join(repo,'tests'));
  writeFileSync(join(repo,'tests/__init__.py'),'');
  writeFileSync(join(repo,'shared.py'),'VALUE = 42\n');
  for(const component of ['catalog','billing']){
    mkdirSync(join(repo,component));
    writeFileSync(join(repo,component,'data.py'),'OFFSET = 0\n');
    writeFileSync(join(repo,'tests',`test_${component}.py`),`import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.dont_write_bytecode = True
from shared import VALUE
from ${component}.data import OFFSET

class ProvenBehavior(unittest.TestCase):
    def test_${component}(self):
        self.assertEqual(VALUE + OFFSET, 42)

if __name__ == "__main__":
    unittest.main(verbosity=2)
`);
  }
  writeFileSync(join(repo,'tests/test_contract.py'),'import unittest\nclass Contract(unittest.TestCase):\n    def test_contract(self): self.assertTrue(__debug__)\n');
  writeFileSync(join(repo,'catalog/obsolete.py'),'# safe to remove\n');
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Factory Test');
  await git.command(repo,'config','user.email','factory@example.invalid');
  const commit=async (message:string)=>{
    await git.command(repo,'add','-A');await git.command(repo,'commit','-m',message);
    return git.command(repo,'rev-parse','HEAD');
  };
  const project=loadProject(join(repo,'herdr-factory.json'));
  const checks=requiredProjectChecks(project,false);
  assert.equal(checks.length,2);
  const base=await commit('Baseline');
  const run=async (id:string,base:string,candidate:string,selected:string[])=>{
    const specs=projectCheckInvocations({id,directory:join(root,id),cwd:repo},checks,15000,undefined,{base,candidate});
    const executions=[];
    for(const planned of specs){
      const spec={...planned,...serializedCheck(repo,planned)};
      mkdirSync(spec.directory,{recursive:true});
      const manifest=join(spec.directory,'invocation.json');
      writeFileSync(manifest,JSON.stringify(spec));
      const worker=await execute(process.execPath,[resolve('src/invocation-worker.ts'),manifest],{timeout:30000})
        .then(({stdout,stderr})=>({code:0,signal:null,killed:false,stdout,stderr}),error=>({
          code:error.code??null,signal:error.signal??null,killed:error.killed??false,
          stdout:error.stdout??'',stderr:error.stderr??'',error:error.message,
        }));
      const result=join(spec.directory,'result.json');
      assert.ok(existsSync(result),`Worker did not write ${result}. ${JSON.stringify(worker)}`);
      const {exitCode}=JSON.parse(readFileSync(result,'utf8'));
      assert.equal(worker.code,exitCode,JSON.stringify(worker));
      const stdout=readFileSync(join(spec.directory,'stdout.log'),'utf8');
      const stderr=readFileSync(join(spec.directory,'stderr.log'),'utf8');
      executions.push({exitCode,stdout,stderr});
      if(planned===specs[1]&&id==='independent'){
        const dependency=join(repo,'catalog/data.py');
        const original=readFileSync(dependency,'utf8');
        writeFileSync(dependency,'OFFSET = 1\n');
        try {
          assert.equal(hasPassingCheckReceipt(spec),false,'The unchanged Python entry point imports changed inputs');
        } finally { writeFileSync(dependency,original); }
        assert.equal(hasPassingCheckReceipt({...spec,checkAdmission:{base:candidate,candidate}},true),false);
      }
      const affected=planned===specs[1];
      assert.equal(hasPassingCheckReceipt(spec),!affected&&exitCode===0);
      assert.equal(hasPassingCheckReceipt(spec,affected),exitCode===0);
    }
    assert.equal(executions[0]?.exitCode,0,JSON.stringify(executions[0]));
    assert.match(executions[0]!.stderr,/test_contract/);
    const affected=executions[1]!;
    assert.equal(affected.exitCode,0,affected.stderr);
    assert.deepEqual(Array.from(affected.stderr.matchAll(/^test_(billing|catalog) /gm),match=>match[1]),selected);
    assert.ok(affected.stdout.includes(base)&&affected.stdout.includes(candidate));
    const commands=affected.stdout.split(/\r?\n/).filter(line=>line.startsWith('[')).map(line=>JSON.parse(line));
    assert.deepEqual(commands,selected.map(component=>[python,`tests/test_${component}.py`]));
    t.diagnostic(JSON.stringify({id,base,candidate,commands,exit:affected.exitCode}));
  };
  writeFileSync(join(repo,'catalog/data.py'),'OFFSET = 0 # catalog only\n');
  let head=await commit('Change catalog');
  await run('independent',base,head,['catalog']);
  writeFileSync(join(repo,'shared.py'),'VALUE = 42 # common behavior\n');
  writeFileSync(join(repo,'billing/data.py'),'OFFSET = 0 # billing too\n');
  let next=await commit('Change shared and billing');
  await run('mixed-shared',head,next,['billing','catalog']);
  head=next;
  await git.command(repo,'mv','catalog/obsolete.py','billing/moved.py');
  next=await commit('Move a module across components');
  await run('rename',head,next,['billing','catalog']);
  head=next;
  await git.command(repo,'rm','billing/moved.py');
  next=await commit('Delete the module from billing');
  await run('deletion',head,next,['billing']);
  head=next;
  writeFileSync(join(repo,'unmapped.py'),'VALUE = 1\n');
  next=await commit('Add an unowned module');
  await run('unmapped',head,next,['billing','catalog']);

  await git.command(repo,'config','diff.ignoreSubmodules','all');
  await git.command(repo,'update-index','--add','--cacheinfo',`160000,${base},external`);
  await git.command(repo,'commit','-m','Add a gitlink without an owner');
  // Git makes this folder when it checks such a commit out. Without it the submodule counts as deleted, and that is unfinished work.
  mkdirSync(join(repo,'external'));
  const gitlink=await git.command(repo,'rev-parse','HEAD');
  await run('ignored-gitlink',next,gitlink,['billing','catalog']);
});

test('an affected check never blocks an unmapped change: it runs its default commands, otherwise every component',async t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-affected-fallback-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Factory Test');
  await git.command(repo,'config','user.email','factory@example.invalid');
  mkdirSync(join(repo,'api'));mkdirSync(join(repo,'web'));
  writeFileSync(join(repo,'api/a.js'),'1');writeFileSync(join(repo,'web/w.js'),'1');writeFileSync(join(repo,'README.md'),'# x');
  const commit=async()=>{await git.command(repo,'add','-A');await git.command(repo,'commit','-m','c');return git.command(repo,'rev-parse','HEAD');};
  const base=await commit();
  writeFileSync(join(repo,'README.md'),'# docs only');
  const docs=await commit();
  const api={paths:['api/'],executable:'node',args:['api.test.js']},web={paths:['web/'],executable:'node',args:['web.test.js']};
  const commands=(configuration:object,from:string,to:string)=>
    planAffectedCheck(repo,JSON.stringify(configuration),from,to).commands.map(({executable,args})=>[executable,...args]);
  assert.deepEqual(commands({components:[api,web]},base,docs),[['node','api.test.js'],['node','web.test.js']],
    'Without a default, an unmapped path runs every component');
  const fallback={components:[api,web],default:[{executable:'node',args:['--test']}]};
  assert.deepEqual(parseAffectedCheck(fallback).default,[{executable:'node',args:['--test']}]);
  assert.deepEqual(commands(fallback,base,docs),[['node','--test']],'A docs-only change runs the configured default');
  const version={executable:process.execPath,args:['--version']};
  const config={components:[{paths:['api/'],...version}]};
  const log=(configuration:object,candidate:string,from=base)=>execute(process.execPath,
    [resolve('src/affected-check-cli.ts'),JSON.stringify(configuration)],
    {cwd:repo,env:{...process.env,HERDR_CHECK_BASE:from,HERDR_CHECK_CANDIDATE:candidate}}).then(result=>result.stdout);
  const all=await log(config,docs);
  assert.ok(all.includes(`${base}..${docs}`),all);
  assert.match(all,/Unmapped paths.*"README\.md".*running every component because no default is configured/);
  assert.match(await log({...config,default:[version]},docs),/Unmapped paths.*"README\.md".*running the configured default/);
  writeFileSync(join(repo,'api/a.js'),'2');
  const mixed=await commit();
  assert.deepEqual(commands(fallback,docs,mixed),[['node','api.test.js']],'Mapped changes keep their narrow selection');
  assert.doesNotMatch(await log(config,mixed,docs),/Unmapped paths/);
  writeFileSync(join(repo,'web/w.js'),'2');writeFileSync(join(repo,'NOTES.md'),'n');
  const both=await commit();
  assert.deepEqual(commands(fallback,mixed,both),[['node','web.test.js'],['node','--test']]);
  assert.throws(()=>parseAffectedCheck({components:[api],default:[{executable:'',args:[]}]}),/default/);
});
