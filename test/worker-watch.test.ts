import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {openWorkerView} from '../src/agents/herdr-view.ts';
import {processIdentity} from '../src/platform/process-identity.ts';

test('a worker watch shows actual model, tool activity and waiting reason without changing the assignment',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-watch-')),directory=join(root,'invocation');mkdirSync(directory);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const accepted=store.accept({project:'p',outcome:'Implement the export',acceptance:['The export works'],dependencies:[]});
    const job=store.update(accepted.id,accepted.revision,'waiting',{phase:'Waiting',feedback:['Required helper test mapping is missing'],
      invocation:{kind:'developer',spec:{id:'owned',directory,cwd:root,executable:'copilot.exe',args:[]}}});
    writeFileSync(join(directory,'stdout.log'),[
      {type:'session.start',data:{model:'fixture-model'}},
      {type:'tool.execution_start',data:{toolName:'powershell',arguments:{command:'dotnet test Tests.csproj'}}},
      {type:'tool.execution_complete',data:{success:true,result:{content:'Passed: 12 tests'}}},
    ].map(item=>JSON.stringify(item)).join('\n')+'\n');writeFileSync(join(directory,'stderr.log'),'');
    const result=await promisify(execFile)(process.execPath,[resolve('src/cli.ts'),'watch',job.id,'--once','--state',root],{windowsHide:true,timeout:15000});
    assert.match(result.stdout,/Implement the export/);assert.match(result.stdout,/fixture-model/);assert.match(result.stdout,/dotnet test Tests.csproj/);assert.match(result.stdout,/Passed: 12 tests/);assert.match(result.stdout,/Required helper test mapping is missing/);
    assert.doesNotMatch(result.stdout,/state=blocked/,'A watch-only worker never asks the human for input');
    assert.match(result.stdout,/Developer/,'The coding owner has a readable role name');assert.match(result.stdout,/orchestrator/i,'Problems route to the main conversation');
    assert.deepEqual(store.get(job.id),job,'Watching must not dispatch or control the coding owner');
  }finally{store.close();}
});

test('worker watch distinguishes agent, tool and failure output in a colored Herdr pane',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-watch-colors-')),directory=join(root,'invocation');mkdirSync(directory);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const accepted=store.accept({project:'p',outcome:'Build the report',acceptance:['A report is generated'],dependencies:[]});
    const job=store.update(accepted.id,accepted.revision,'waiting',{phase:'Waiting',invocation:{kind:'developer',spec:{id:'owned',directory,cwd:root,executable:'copilot.exe',args:[]}}});
    writeFileSync(join(directory,'stdout.log'),[
      {type:'assistant.message',data:{content:'I am checking the report output'}},
      {type:'tool.execution_start',data:{toolName:'powershell',arguments:{command:'dotnet test'}}},
      {type:'tool.execution_complete',data:{success:false,result:{content:'Test failed'}}},
    ].map(item=>JSON.stringify(item)).join('\n')+'\n');
    const cli=[resolve('src/cli.ts'),'watch',job.id,'--once','--state',root];
    const colored=await promisify(execFile)(process.execPath,cli,{env:{...process.env,HERDR_FACTORY_COLOR:'always',NO_COLOR:undefined},timeout:15000});
    assert.match(colored.stdout,/\u001b\[1;96mBuild the report\u001b\[0m/);
    assert.match(colored.stdout,/\u001b\[1;95mAgent\u001b\[0m: I am checking the report output/);
    assert.match(colored.stdout,/\u001b\[96mTool\u001b\[0m: powershell/);
    assert.match(colored.stdout,/\u001b\[91mTool failed\u001b\[0m: Test failed/);
    const plain=await promisify(execFile)(process.execPath,cli,{env:{...process.env,HERDR_FACTORY_COLOR:'never'},timeout:15000});
    assert.doesNotMatch(plain.stdout,/\u001b\[[\d;]*m/,'Redirected or opt-out output must remain readable');
  }finally{store.close();}
});
test('opening workers while no model invocation is running does not create a watch process',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-hidden-watch-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:root,target:'delivery',checks:[{name:'tests',kind:'test',executable:process.execPath,args:['--version']}]});
    const job=store.accept({project:'p',outcome:'Export',acceptance:['Export works'],dependencies:[]});
    store.createNativeIntake('p',{session:'00000000-0000-0000-0000-000000000000',owner:{pid:process.pid,identity:processIdentity(process.pid)!,token:'fixture'},workerViews:{[job.id]:'closed-view'}});
    const opened=await openWorkerView(store,root,job.id,'closed-watch-fixture',true);
    assert.equal(opened,undefined);assert.deepEqual(store.get(job.id),job,'Opening the UI cannot dispatch a worker or change its assignment');
  }finally{store.close();}
});
