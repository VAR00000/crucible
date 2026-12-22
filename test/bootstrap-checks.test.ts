import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {mutationFailure} from '../src/checks/mutation-check.ts';
import {loadProject,missingChecks} from '../src/project/project.ts';
import {checksForStage} from '../src/checks/check-stages.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {bootstrapAcceptance} from '../src/temporal/root-assignment.ts';
const policyModule:string='../src/temporal/policy.mjs';
const {preparePolicy}=await import(policyModule) as {preparePolicy:(...args:unknown[])=>Promise<{checks?:Invocation[];reuseOnIntegration?:boolean[];finding?:string;repairRequired?:boolean}>};

function bootstrapRepository(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-bootstrap-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo');mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd:repo,encoding:'utf8',windowsHide:true}).trim();
  git('init','-q','-b','main');
  const config=(value:object)=>writeFileSync(join(repo,'herdr-factory.json'),JSON.stringify(value));
  config({id:'fresh',repo:'.',target:'main',checks:[],bootstrap:true});
  git('add','-A');git('commit','-qm','init');
  const base=git('rev-parse','HEAD');
  const project=loadProject(join(repo,'herdr-factory.json'));
  const author={id:'author',directory:join(root,'artifacts'),cwd:repo};
  const commit=(value:object|undefined,message:string)=>{
    if(value)config(value);
    writeFileSync(join(repo,'tool.py'),message);git('add','-A');git('commit','-qm',message);
    return git('rev-parse','HEAD');
  };
  return {project,author,base,commit};
}

test('empty checks require explicit bootstrap',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-bootstrap-config-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'herdr-factory.json');
  assert.throws(()=>loadProject(file,JSON.stringify({id:'x',repo:'.',target:'main',checks:[]})),{message:missingChecks});
  assert.throws(()=>loadProject(file,JSON.stringify({id:'x',repo:'.',target:'main',bootstrap:true,
    checks:[{name:'t',executable:'python',args:[]}]})),/Remove `bootstrap`/);
  assert.equal(loadProject(file,JSON.stringify({id:'x',repo:'.',target:'main',checks:[],bootstrap:true})).bootstrap,true);
});

test('a bootstrap delivery runs the checks its candidate declares',async t=>{
  const f=bootstrapRepository(t);
  const candidate=f.commit({id:'fresh',repo:'.',target:'main',checks:[{name:'tests',executable:'python',args:['-m','unittest','-v']}]},'scaffold');
  const policy=await preparePolicy(f.author,candidate,f.base,f.project);
  assert.equal(policy.finding,undefined);
  assert.deepEqual(policy.checks?.map(check=>[check.executable,check.args]),[['python',['-m','unittest','-v']]]);
});

test('bootstrap selection uses declared tiers and only fast receipts can be reused',async t=>{
  const f=bootstrapRepository(t);
  const command={executable:process.execPath,args:['--version']};
  const candidate=f.commit({id:'fresh',repo:'.',target:'main',checks:[
    {...command,name:'system',tier:'full',runOnIntegration:false},
    {...command,name:'external',tier:'fast',runOnIntegration:true},
    {...command,name:'unit'},
  ]},'declare tiers');
  const policy=await preparePolicy(f.author,candidate,f.base,f.project);
  assert.equal(policy.finding,undefined);
  assert.deepEqual(checksForStage(policy.checks!,'candidate').map(spec=>spec.checkName),['external','unit']);
  assert.deepEqual(policy.reuseOnIntegration,[false,false,true]);
});

test('a bootstrap candidate without real checks goes back to its Developer',async t=>{
  const f=bootstrapRepository(t);
  const unchanged=f.commit(undefined,'no checks');
  let policy=await preparePolicy(f.author,unchanged,f.base,f.project);
  assert.equal(policy.repairRequired,true);
  assert.match(policy.finding!,/Bootstrap.*checks/s);
  const flagged=f.commit({id:'fresh',repo:'.',target:'main',bootstrap:true,checks:[{name:'tests',executable:'python',args:[]}]},'still flagged');
  policy=await preparePolicy(f.author,flagged,f.base,f.project);
  assert.equal(policy.repairRequired,true);
  assert.match(policy.finding!,/Remove `bootstrap`/);
});

test('bootstrap assignments carry the check-declaration criterion, naming the project file the repository uses',t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-bootstrap-name-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  assert.deepEqual(bootstrapAcceptance({bootstrap:true,repo},['It works']).slice(0,1),['It works']);
  assert.match(bootstrapAcceptance({bootstrap:true,repo},['It works'])[1]!,/^crucible\.json.*checks.*bootstrap/s);
  writeFileSync(join(repo,'herdr-factory.json'),'{}');
  assert.match(bootstrapAcceptance({bootstrap:true,repo},['It works'])[1]!,/^herdr-factory\.json.*checks.*bootstrap/s);
  assert.deepEqual(bootstrapAcceptance({repo},['It works']),['It works']);
});

test('a bootstrap candidate may declare its checks in crucible.json beside the old herdr-factory.json',async t=>{
  const f=bootstrapRepository(t);
  writeFileSync(join(f.project.repo,'crucible.json'),JSON.stringify({id:'fresh',repo:'.',target:'main',checks:[{name:'tests',executable:'python',args:['-m','unittest']}]}));
  const declared=f.commit(undefined,'declare in crucible.json');
  const policy=await preparePolicy(f.author,declared,f.base,f.project);
  assert.equal(policy.finding,undefined);
  assert.deepEqual(policy.checks?.map(check=>[check.executable,check.args]),[['python',['-m','unittest']]]);
});

test('mutation receives committed changed paths and defaults to zero survivors',async t=>{
  const f=bootstrapRepository(t);
  const candidate=f.commit({id:'fresh',repo:'.',target:'main',checks:[{name:'tests',executable:'node',args:['--version']}],
    mutation:{executable:'node',args:['mutation.mjs']}},'declare mutation');
  const policy=await preparePolicy(f.author,candidate,f.base,f.project);
  assert.deepEqual(policy.checks!.at(-1)!.mutation,{
    maxSurvivors:0,files:['herdr-factory.json','tool.py'],
  });
});


test('mutation thresholds count reported survivors and malformed output fails closed',()=>{
  const report=JSON.stringify(['file.js: invert condition','file.js: remove call']);
  assert.equal(mutationFailure(report,2),undefined);
  assert.match(mutationFailure(report,1)!,/maximum 1[\s\S]*invert condition[\s\S]*remove call/);
  assert.match(mutationFailure('no report',0)!,/JSON array/);
  assert.match(mutationFailure('[""]',0)!,/JSON array/);
});
