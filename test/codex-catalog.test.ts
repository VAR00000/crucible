import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {setTimeout} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {inspectCodexCatalog} from '../src/codex-catalog.ts';
import {validateBackendStartup} from '../src/backend-preflight.ts';
import {processIdentity} from '../src/process-identity.ts';

for(const policy of [{enabled:true},{enabled:false},{enabled:true,disabled_tools:['factory-answer']},
 {enabled:true,enabled_tools:['factory-context']}])test(`startup inspection reads exact cwd hook and factory bridge policy (${JSON.stringify(policy)}) without inference`,async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-startup-')),script=join(root,'cli.mjs'),log=join(root,'requests.jsonl');
 writeFileSync(script,`
  import {createInterface} from 'node:readline';import {appendFileSync} from 'node:fs';
  if(process.argv.includes('--version')){console.log('codex-cli 0.167.0');process.exit(0);}
  for await(const line of createInterface({input:process.stdin})){
   const request=JSON.parse(line);appendFileSync(${JSON.stringify(log)},line+'\\n');if(request.id===undefined)continue;
   let result;
   if(request.method==='initialize')result={};
   else if(request.method==='account/read')result={account:{type:'chatgpt'}};
   else if(request.method==='model/list')result={data:[{model:'m',supportedReasoningEfforts:[{reasoningEffort:'low'}]}],nextCursor:null};
   else if(request.method==='config/read'){
    if(request.params.cwd!==${JSON.stringify(root)}||request.params.includeLayers!==false)throw Error('Wrong config scope');
    result={config:{mcp_servers:{herdr_factory:${JSON.stringify(policy)}}},origins:{}};
   }
   else if(request.method==='hooks/list'){
    if(process.cwd()!==${JSON.stringify(root)})throw Error('Wrong process cwd');
    result={data:[{cwd:request.params.cwds[0],errors:[],warnings:[],hooks:[
     {key:'disabled-modified',currentHash:'changed',sourcePath:'plugin',trustStatus:'modified',enabled:false}
    ]}]};
   }else throw Error('Unexpected operation '+request.method);
   console.log(JSON.stringify({id:request.id,result}));
  }
 `);
 const catalog=await inspectCodexCatalog({executable:process.execPath,args:[script]},15000,root);
 assert.equal(catalog.startup?.factoryBridgeEnabled,policy.enabled);
 const missing=policy.disabled_tools??(policy.enabled_tools?['factory-read_instructions','factory-model','factory-read_sources','factory-delegate','factory-answer','factory-new_goal','factory-clear_goal','factory-open_workers','factory-review','factory-review_feedback']:[]);
 assert.deepEqual(catalog.startup,{cwd:root,hookReviews:1,hookErrors:0,factoryBridgeEnabled:policy.enabled,factoryBridgeMissingTools:missing,
  codexPermissionFingerprint:'95bb3085d37286b397951c130c3c7230febf8407c51705774d68e1b1d6d0a8af'});
 const binding={cli:'codex',model:'m',reasoning:'low'} as const;
 assert.throws(()=>validateBackendStartup({version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},[catalog],root),/ordinary provider review/);
 const requests=readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(requests.map(request=>request.method),['initialize','initialized','account/read','model/list','hooks/list','config/read']);
 assert.deepEqual(requests.at(-2).params,{cwds:[root]});
});

test('an untested Codex version still rejects missing required hook protocol capabilities',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-capability-')),script=join(root,'cli.mjs');
 writeFileSync(script,`
  import {createInterface} from 'node:readline';
  if(process.argv.includes('--version')){console.log('codex-cli 0.167.0');process.exit(0);}
  for await(const line of createInterface({input:process.stdin})){
   const request=JSON.parse(line);if(request.id===undefined)continue;
   if(request.method==='hooks/list'){
    console.log(JSON.stringify({id:request.id,error:{code:-32601,message:'Method unavailable'}}));continue;
   }
   const result=request.method==='account/read'?{account:{type:'chatgpt'}}:
    request.method==='model/list'?{data:[{model:'m',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]}:{};
   console.log(JSON.stringify({id:request.id,result}));
  }
 `);
 await assert.rejects(inspectCodexCatalog({executable:process.execPath,args:[script]},15000,root),/catalog inspection unavailable/);
});

test('Codex catalog inspection completes the handshake and pagination without starting inference',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-catalog-')),script=join(root,'cli.mjs'),log=join(root,'requests.jsonl');
 writeFileSync(script,`
  import {createInterface} from 'node:readline';
  import {appendFileSync} from 'node:fs';
  if(process.argv.includes('--version')){console.log('codex-cli 0.167.0');process.exit(0);}
  let ready=false;
  for await(const line of createInterface({input:process.stdin})){
   const request=JSON.parse(line);appendFileSync(${JSON.stringify(log)},line+'\\n');
   if(request.method==='initialized'){ready=true;continue;}
   let result;
   if(request.method==='initialize')result={userAgent:'herdr_factory_preflight/0.166.0'};
   else if(!ready){console.log(JSON.stringify({id:request.id,error:{code:-32000,message:'Not initialized'}}));continue;}
   else if(request.method==='account/read'){
    if(request.params.refreshToken!==false)throw Error('Catalog inspection must not renew credentials');
    result={account:{type:'chatgpt'},requiresOpenaiAuth:true};
   }else if(request.method==='model/list')result=request.params.cursor
    ?{data:[{id:'second',model:'second',supportedReasoningEfforts:[{reasoningEffort:'low'}]}],nextCursor:null}
    :{data:[{id:'first',model:'first',displayName:'Native first',supportedReasoningEfforts:[{reasoningEffort:'low'},{reasoningEffort:'medium'}]}],nextCursor:'page-2'};
   else throw Error('Unexpected operation '+request.method);
   console.log(JSON.stringify({id:request.id,result}));
  }
 `);
 const catalog=await inspectCodexCatalog({executable:process.execPath,args:[script]});
 assert.deepEqual(catalog,{cli:'codex',version:'0.167.0',authenticated:true,models:[
  {id:'first',name:'Native first',reasoning:['low','medium'],enabled:true},{id:'second',reasoning:['low'],enabled:true}
 ]});
 assert.deepEqual(readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line).method),[
  'initialize','initialized','account/read','model/list','model/list'
 ]);
});

test('failed native identity setup cannot launch an unmanaged Codex process',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-identity-')),script=join(root,'cli.mjs'),launcher=join(root,'launch.mjs');
 const pidFile=join(root,'native-pid.json'),brokenTemporary=join(root,'not-a-directory'),failureFile=join(root,'failure.txt');
 writeFileSync(brokenTemporary,'occupied');
 writeFileSync(script,`
  import {writeFileSync} from 'node:fs';
  if(process.argv.includes('--version')){console.log('codex-cli 0.167.0');process.exit(0);}
  writeFileSync(${JSON.stringify(pidFile)},JSON.stringify({pid:process.pid}));
  process.stdin.resume();setInterval(()=>{},1000);
 `);
 writeFileSync(launcher,`
  import {inspectCodexCatalog} from ${JSON.stringify(new URL('../src/codex-catalog.ts',import.meta.url).href)};
  import {writeFileSync} from 'node:fs';
  try{await inspectCodexCatalog({executable:process.execPath,args:[${JSON.stringify(script)}]},500);process.exit(2);}
  catch(error){writeFileSync(${JSON.stringify(failureFile)},String(error));await new Promise(resolve=>setTimeout(resolve,500));process.stdout.write('unavailable',()=>process.exit(0));}
 `);
 let owned:{pid:number;identity?:string}|undefined;
 try{
  const output=execFileSync(process.execPath,[launcher],{encoding:'utf8',windowsHide:true,timeout:3000,
   env:{...process.env,TEMP:brokenTemporary,TMP:brokenTemporary}});
  assert.equal(output,'unavailable');
  assert.match(readFileSync(failureFile,'utf8'),/EEXIST|ENOTDIR|containment setup/,'The probe must actually reach the injected native identity setup failure');
  await setTimeout(250);
  if(existsSync(pidFile)){const {pid}=JSON.parse(readFileSync(pidFile,'utf8'));owned={pid,identity:processIdentity(pid)};}
  assert.equal(existsSync(pidFile),false,'Native CLI must not launch before verified probe containment');
 }finally{if(owned?.identity&&processIdentity(owned.pid)===owned.identity)process.kill(owned.pid);}
});

test('a catalog timeout stops the owned probe and leaves no native process behind',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-timeout-')),script=join(root,'cli.mjs'),pidFile=join(root,'pid.json');
 writeFileSync(script,`
  import {writeFileSync} from 'node:fs';
  if(process.argv.includes('--version')){console.log('codex-cli 0.167.0');process.exit(0);}
  writeFileSync(${JSON.stringify(pidFile)},JSON.stringify({pid:process.pid}));
  process.stdin.resume();setInterval(()=>{},1000);
 `);
 // Include Windows worker/containment startup in the budget so this reaches
 // the hung native probe; the PID and stopped-process assertions stay required.
 await assert.rejects(inspectCodexCatalog({executable:process.execPath,args:[script]},10_000),/timed out/);
 const {pid}=JSON.parse(readFileSync(pidFile,'utf8'));
 assert.equal(processIdentity(pid),undefined,'Timed-out catalog probe must be stopped before preflight returns');
});

test('malformed or ambiguous native catalog metadata is rejected rather than accepted as readiness',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-invalid-')),script=join(root,'cli.mjs');
 for(const response of [
  {account:{account:'signed in'},page:{data:[],nextCursor:null}},
  {account:{account:{type:'chatgpt'}},page:{data:[{model:'m',supportedReasoningEfforts:[{reasoningEffort:7}]}],nextCursor:null}},
  {account:{account:{type:'chatgpt'}},page:{data:[{model:'m',supportedReasoningEfforts:[]},{model:'m',supportedReasoningEfforts:[]}],nextCursor:null}}
 ]){
  writeFileSync(script,`
   import {createInterface} from 'node:readline';
   if(process.argv.includes('--version')){console.log('codex-cli 0.167.0');process.exit(0);}
   for await(const line of createInterface({input:process.stdin})){
    const request=JSON.parse(line);if(request.id===undefined)continue;
    const response=${JSON.stringify(response)};
    const result=request.method==='account/read'?response.account:request.method==='model/list'?response.page:{};
    console.log(JSON.stringify({id:request.id,result}));
   }
  `);
  await assert.rejects(inspectCodexCatalog({executable:process.execPath,args:[script]}),/invalid.*codex.*(account|model|catalog)/i);
 }
});
