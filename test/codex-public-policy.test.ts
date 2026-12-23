import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,symlinkSync,writeFileSync,existsSync,readFileSync,realpathSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {inspectCodexCatalog} from '../src/agents/codex-catalog.ts';
import {publishInvocationArtifact} from '../src/contracts/invocation-input.ts';
import {writeGuardedPublicCodex,writeGuardedPublicCodexAdmission,writeGuardedCodexMetadataOnly,assertGuardedPublicCodex} from './live/codex-public-policy.ts';
import {nativeTestPolicyArgs} from './live/codex-test-policy.ts';
import {CODEBASE_MEMORY_TOOLS,codebaseMemoryProjectId} from '../src/memory/codebase-memory.ts';

const execute=promisify(execFile);
const launcherWatchdog=60_000;

test('Codex metadata launcher admits one exact guarded TUI continuation',async t=>{
 const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-codex-remote-grant-')));
 // Model hosted SDKs with an implicit workload package source without changing the installed SDK.
 const libraryPacks=join(root,'library-packs'),previousLibraryPacks=process.env._WorkloadLibraryPacksFolder;
 mkdirSync(libraryPacks);
 process.env._WorkloadLibraryPacksFolder=libraryPacks;
 t.after(()=>{
  if(previousLibraryPacks===undefined)delete process.env._WorkloadLibraryPacksFolder;
  else process.env._WorkloadLibraryPacksFolder=previousLibraryPacks;
 });
 const catalog=join(root,'catalog.json'),script=join(root,'provider.mjs'),path=join(root,'remote.json');
 const workspace=join(root,'workspace'),home=join(root,'home'),session=randomUUID(),marker=join(root,'starts.log');
 mkdirSync(workspace);mkdirSync(home);
 writeFileSync(join(home,'config.toml'),'[features]\nmulti_agent = false\n');
 writeFileSync(catalog,'{}');
 writeFileSync(script,`import {appendFileSync} from 'node:fs';
  if(process.argv.includes('app-server')){console.error('listening ws://127.0.0.1:23456');for await(const _ of process.stdin){}}
  else appendFileSync(${JSON.stringify(marker)},${JSON.stringify('started\n')});`);
 const guarded=await writeGuardedCodexMetadataOnly(root,{catalog,sha256:createHash('sha256').update('{}').digest('hex')},
  {executable:process.execPath,args:[script]},{path,workspace,home});
 if(process.platform==='win32'){
  // Only the Windows launcher is built with the .NET SDK; Linux runs the Node port directly.
  const assets=JSON.parse(readFileSync(join(root,'native-launcher-source','obj','project.assets.json'),'utf8'));
  assert.deepEqual(Object.keys(assets.project.restore.sources??{}),[],'The launcher restore must use zero package feeds');
  assert.deepEqual(assets.project.restore.configFilePaths,[join(root,'native-launcher-source','NuGet.Config')]);
  assert.ok(existsSync(join(root,'dotnet-home')));
 }
 const args=['--remote','ws://127.0.0.1:23456','--remote-auth-token-env','HERDR_FACTORY_CODEX_WORKER_TOKEN','--model',testModel.modelId,
  '-c','model_reasoning_effort="low"','-c','tui.status_line=["thread-id","model","reasoning"]','--no-alt-screen','resume',session];
 const env={...process.env,CODEX_HOME:home,HERDR_FACTORY_CODEX_WORKER_TOKEN:'controlled-test-capability'};
 const launch=(argv:string[],cwd=workspace,environment=env)=>execute(guarded.command.executable,argv,
  {cwd,env:environment,timeout:launcherWatchdog,windowsHide:true});
 writeFileSync(path+'.arm',JSON.stringify({session}));
 writeFileSync(path,JSON.stringify({session:randomUUID()}));
 await assert.rejects(launch(args),/does not name the retained Codex thread/);
 writeFileSync(path,JSON.stringify({session}));
 await assert.rejects(launch(args,root),/workspace or private home changed/);
 await assert.rejects(launch(args,workspace,{...env,CODEX_HOME:root}),/workspace or private home changed/);
 await assert.rejects(launch(args.map(arg=>arg==='ws://127.0.0.1:23456'?'ws://example.invalid:23456':arg)),/arguments do not match/);
 await assert.rejects(launch([...args,'unqualified prompt']),/arguments do not match/);
 assert.equal(existsSync(marker),false);
 assert.equal(existsSync(path+'.claimed'),false);
 const hash=createHash('sha256').update(env.HERDR_FACTORY_CODEX_WORKER_TOKEN).digest('hex');
 const serverArgs=['app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256',hash];
 await assert.rejects(launch(serverArgs,root),/app-server workspace or private home changed/);
 await assert.rejects(launch(serverArgs,workspace,{...env,CODEX_HOME:root}),/app-server workspace or private home changed/);
 assert.equal(existsSync(path+'.server'),false);
 const running=launch(serverArgs);
 try{
  // The launcher forwards the readiness line after it publishes the capability binding.
  await Promise.race([once(running.child.stderr!,'data'),running.then(()=>assert.fail('App-server exited before readiness'))]);
  assert.ok(existsSync(path+'.server'));
  await assert.rejects(launch(args.map(arg=>arg==='ws://127.0.0.1:23456'?'ws://127.0.0.1:9999':arg)),/owned app-server capability/);
  await assert.rejects(launch(args,workspace,{...env,HERDR_FACTORY_CODEX_WORKER_TOKEN:'foreign'}),/owned app-server capability/);
  assert.equal(existsSync(marker),false);
  unlinkSync(path);
  const contenders=[launch(args),launch(args)];
  const dispatched=Promise.allSettled(contenders);
  await Promise.all(contenders.map(contender=>once(contender.child,'spawn')));
  assert.equal(existsSync(marker),false);
  assert.equal(publishInvocationArtifact(path,JSON.stringify({session})),true);
  const results=await dispatched;
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(readFileSync(marker,'utf8'),'started\n');
  assert.deepEqual(JSON.parse(readFileSync(path+'.claimed','utf8')),{session});
 }finally{running.child.stdin!.end();await running;}
});

test('public native test launcher enforces model policy at the executable boundary',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-public-policy-')),catalog=join(root,'catalog.json'),script=join(root,'provider.mjs'),marker=join(root,'started');
 writeFileSync(catalog,JSON.stringify({models:[{slug:testModel.modelId}]}));
 const core=join(root,'custom core.exe'),app=join(root,'custom app.exe');
 const workspace=join(root,'project-root'),workspaceAlias=join(root,'project-root-alias');mkdirSync(workspace);symlinkSync(workspace,workspaceAlias,'junction');
 const memory={executable:join(root,'codebase-memory.exe'),workspace:workspaceAlias,cache:join(root,'cbm-cache'),runtime:join(root,'cbm-runtime')};
 writeFileSync(core,'bound core');writeFileSync(app,'bound app');writeFileSync(memory.executable,'bound Codebase Memory server');
 memory.executable=realpathSync.native(memory.executable);
 writeFileSync(script,`import {appendFileSync} from 'node:fs';import {createInterface} from 'node:readline';appendFileSync(${JSON.stringify(marker)},'started\\n');
 if(process.argv.includes('--version'))console.log('codex-cli 0.166.0');
 else if(process.argv.includes('app-server')){
  for await(const line of createInterface({input:process.stdin})){
   const r=JSON.parse(line);if(r.id===undefined)continue;let result;
   if(r.method==='initialize')result={};
   else if(r.method==='account/read')result={account:{type:'chatgpt'}};
   else if(r.method==='model/list')result={data:[{model:'${testModel.modelId}',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]};
   else if(r.method==='hooks/list')result={data:[{cwd:r.params.cwds[0],hooks:[],errors:[],warnings:[]}]};
   else if(r.method==='config/read')result={config:{}};
   else throw Error('Unsupported protocol request');
   console.log(JSON.stringify({id:r.id,result}));
  }
 }else{
  let input='';for await(const chunk of process.stdin)input+=chunk;
  console.log(JSON.stringify({args:process.argv.slice(2),input}));if(process.argv.includes('EXIT7'))process.exitCode=7;
 }`);
 const guarded=await writeGuardedPublicCodex(root,{catalog,sha256:createHash('sha256').update(JSON.stringify({models:[{slug:testModel.modelId}]})).digest('hex')},
  {executable:process.execPath,args:[script]},{HERDR_CORE_PATH:core,HERDR_APP_PATH:app},memory);
 assert.equal(guarded.codebaseMemory?.workspace,realpathSync.native(workspace));
 assert.equal(guarded.codebaseMemory?.project,codebaseMemoryProjectId(guarded.codebaseMemory!.workspace));
 await assert.rejects(writeGuardedPublicCodex(root,{catalog,sha256:createHash('sha256').update(JSON.stringify({models:[{slug:testModel.modelId}]})).digest('hex')},
  {executable:process.execPath,args:[script]},{HERDR_CORE_PATH:core,HERDR_APP_PATH:app},{...memory,project:codebaseMemoryProjectId(workspaceAlias)}),/derived from the actual workspace/);
 const supervisor=join(root,'supervisor.mjs');
 writeFileSync(supervisor,`
  import {attachWorkerJob} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
  import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
  import {execFileSync} from 'node:child_process';
  attachWorkerJob(process.argv[2],process.pid,processIdentity(process.pid));
  let result;
  try{result={status:0,stdout:execFileSync(${JSON.stringify(guarded.command.executable)},JSON.parse(process.argv[3]),
   {windowsHide:true,encoding:'utf8',stdio:['pipe','pipe','pipe'],input:Buffer.from(process.argv[4],'base64')})};}
  catch(error){if(typeof error.status!=='number')throw error;
   result={status:error.status,stdout:String(error.stdout??''),stderr:String(error.stderr??'')};}
  process.stdout.write(JSON.stringify(result),()=>process.exit(0));
 `);
 const invocation=async(args:string[],input='')=>{
  const id=randomUUID();
  try{
   const result=await execute(process.execPath,[supervisor,id,JSON.stringify(args),Buffer.from(input).toString('base64')],{windowsHide:true,timeout:launcherWatchdog});
   return JSON.parse(result.stdout) as {status:number|null;stdout:string;stderr?:string};
  }finally{assert.equal(inspectWorkerJob(id),-1,'Every deterministic probe must release its contained process tree');}
 };
 const markerText=()=>existsSync(marker)?readFileSync(marker,'utf8'):'';
 const rejects=async(args:string[])=>{
  const before=markerText();assert.equal((await invocation(args)).status,78);
  assert.equal(markerText(),before,'The provider must not start after a policy violation');
 };
 await t.test('allows only the literal Verifier delegation-off override',async()=>{
  const args=['-c','features.multi_agent=false'];
  const accepted=await invocation(args);
  assert.equal(accepted.status,0,accepted.stderr??'');
  assert.deepEqual(JSON.parse(accepted.stdout).args.slice(-args.length),args);
  for(const setting of ['features.multi_agent=true','features.multi_agent="false"','features.multi_agent = false',
   'features={multi_agent=false}','features.other=false'])await rejects(['-c',setting]);
 });
 await t.test('allows only the empty terminal title used by Factory panes',async()=>{
  const accepted=await invocation(['-c','tui.terminal_title=[]']);
  assert.equal(accepted.status,0,accepted.stderr??'');
  await rejects(['-c','tui.terminal_title=["model"]']);
  await rejects(['-c','tui.terminal_title="changed"']);
 });
 await t.test('allows only manifest-bound Herdr bridge paths and unchanged executable bytes',async()=>{
  const args=['-c','mcp_servers.herdr_factory.env.HERDR_CORE_PATH='+JSON.stringify(core),
   '-c','mcp_servers.herdr_factory.env.HERDR_APP_PATH='+JSON.stringify(app)];
  const accepted=await invocation(args);assert.equal(accepted.status,0,accepted.stderr??'');
  await rejects(['-c','mcp_servers.herdr_factory.env.HERDR_CORE_PATH='+JSON.stringify(app)]);
  await rejects(['-c','mcp_servers.herdr_factory.env.UNRELATED_TOKEN="value"']);
  await rejects(['-c','mcp_servers.herdr_factory.env={HERDR_CORE_PATH="foreign"}']);
  try{writeFileSync(core,'changed executable');await rejects(args);}
  finally{writeFileSync(core,'bound core');}
 });
 await t.test('allows only the bound Codebase Memory server and non-secret project/cache/runtime paths',async()=>{
  const prefix='mcp_servers.herdr_factory_codebase_memory_mcp.';
  const args=['-c',prefix+'command='+JSON.stringify(memory.executable),'-c',prefix+'args=[]','-c',prefix+'cwd='+JSON.stringify(guarded.codebaseMemory!.workspace),
   '-c',prefix+'startup_timeout_sec=60','-c',prefix+'enabled_tools='+JSON.stringify(CODEBASE_MEMORY_TOOLS),
   '-c',prefix+'env.CBM_CACHE_DIR='+JSON.stringify(memory.cache),'-c',prefix+'env.CBM_RUNTIME_DIR='+JSON.stringify(memory.runtime)];
  const accepted=await invocation(args);assert.equal(accepted.status,0,accepted.stderr??'');
  for(const rejected of [
   ['-c',prefix+'command='+JSON.stringify(app)],['-c',prefix+'cwd='+JSON.stringify(app)],
   ['-c',prefix+'env.CBM_CACHE_DIR='+JSON.stringify(app)],['-c',prefix+'env.CBM_RUNTIME_DIR='+JSON.stringify(app)],
   ['-c',prefix+'env.API_TOKEN="secret"'],['-c',prefix+'args='+JSON.stringify(['--unqualified'])],['-c',prefix+'startup_timeout_sec=600'],
   ['-c',prefix+'enabled_tools='+JSON.stringify([...CODEBASE_MEMORY_TOOLS,'query_graph'])]
  ])await rejects(rejected);
  await rejects(args.filter((_,index)=>index!==8&&index!==9));
  try{writeFileSync(memory.executable,'changed Codebase Memory server');await rejects(args);}
  finally{writeFileSync(memory.executable,'bound Codebase Memory server');}
 });
 await t.test('rejects child, root, effort, role-file and catalog overrides',async()=>{
  for(const args of [
   ['-c','agents.default_subagent_model="gpt-6.1-sol"'],['--model=gpt-6.1-sol'],
   ['--config=model_reasoning_effort="high"'],['-cagents.reviewer.config_file="custom.toml"'],
   ['--config','model_catalog_json="foreign.json"'],
   ['-c=model_reasoning_effort="high"'],['-c','agents={reviewer={config_file="custom.toml"}}'],
   ['-c','"model_catalog_json"="foreign.json"'],['--profile','unqualified'],
  ])await rejects(args);
 });
 await t.test('forwards matching policy, quoted arguments, stdin and native exit status',async()=>{
  const args=[...nativeTestPolicyArgs(catalog),'-c=model_reasoning_effort="low"','-c','mcp_servers.herdr_factory.args='+JSON.stringify(['path with spaces','a "quoted" value']),'EXIT7'];
  const returned=await invocation(args,'metadata input\n');assert.equal(returned.status,7);
  const result=JSON.parse(returned.stdout) as {args:string[];input:string};
  assert.ok(result);assert.deepEqual(result.args.slice(-args.length),args);assert.equal(result.input,'metadata input\n');
  assert.ok(result.args.includes(`model="${testModel.modelId}"`));assert.ok(result.args.includes('model_reasoning_effort="low"'));
 });
 await t.test('accepts the read-only native footer while rejecting malformed or redirected readiness settings',async()=>{
  const args=['-c','tui.status_line='+JSON.stringify(['thread-id','model','reasoning','context-remaining'])];
  const result=await invocation(args);assert.equal(result.status,0,result.stderr??'');
  assert.deepEqual(JSON.parse(result.stdout).args.slice(-args.length),args);
  await rejects(['-c','tui.status_line='+JSON.stringify(['model','thread-id','reasoning'])]);
  await rejects(['-c','tui.status_line={model="gpt-6.1-sol"}']);
 });
 await t.test('metadata RPC responses arrive while the caller keeps stdin open',async()=>{
  const catalog=await inspectCodexCatalog(guarded.command,10000,root);
  assert.equal(catalog.version,'0.166.0');assert.equal(catalog.authenticated,true);
  assert.deepEqual(catalog.models,[{id:testModel.modelId,reasoning:['low'],enabled:true}]);
 });
 await t.test('a changed private catalog rejects before provider creation',async()=>{
  const original=readFileSync(catalog);try{
   writeFileSync(catalog,'changed');assert.throws(()=>assertGuardedPublicCodex(guarded),/catalog changed/);await rejects([]);
  }finally{writeFileSync(catalog,original);}
 });
 await t.test('changed launcher bytes fail the public-startup integrity check',()=>{
  const file=guarded.files.find(file=>file.path.endsWith(process.platform==='win32'?'.dll':'launcher.mjs'))!.path,original=readFileSync(file);
  try{writeFileSync(file,Buffer.concat([original,Buffer.from('changed')]));assert.throws(()=>assertGuardedPublicCodex(guarded),/launcher changed/);}
  finally{writeFileSync(file,original);}
  assertGuardedPublicCodex(guarded);
 });
});

test('direct native admission validates actual MCP arguments without starting the provider',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-public-admission-')),catalog=join(root,'catalog.json'),script=join(root,'provider.mjs'),marker=join(root,'started');
 writeFileSync(catalog,JSON.stringify({models:[{slug:testModel.modelId}]}));
 writeFileSync(script,`import {appendFileSync} from 'node:fs';appendFileSync(${JSON.stringify(marker)},'started\\n');`);
 const policy={catalog,sha256:createHash('sha256').update(JSON.stringify({models:[{slug:testModel.modelId}]})).digest('hex')};
 const validate=async(args:string[])=>await promisify(execFile)(guarded.validator!.executable,['__validate_only',...args],{windowsHide:true,timeout:10000});
 const workspace=realpathSync.native(root),memory={executable:join(root,'codebase-memory.exe'),workspace,project:codebaseMemoryProjectId(workspace),cache:join(root,'cache'),runtime:join(root,'runtime')};
 writeFileSync(memory.executable,'bound');memory.executable=realpathSync.native(memory.executable);
 const native={executable:process.execPath,args:[]},guarded=await writeGuardedPublicCodexAdmission(root,policy,native,process.env,memory);
 const prefix='mcp_servers.herdr_factory_codebase_memory_mcp.';
 const args=[...nativeTestPolicyArgs(catalog),'-c',prefix+'command='+JSON.stringify(memory.executable),'-c',prefix+'args=[]',
  '-c',prefix+'cwd='+JSON.stringify(memory.workspace),'-c',prefix+'startup_timeout_sec=60','-c',prefix+'enabled_tools='+JSON.stringify(CODEBASE_MEMORY_TOOLS),
  '-c',prefix+'env.CBM_CACHE_DIR='+JSON.stringify(memory.cache),'-c',prefix+'env.CBM_RUNTIME_DIR='+JSON.stringify(memory.runtime)];
 await validate(args);assert.equal(existsSync(marker),false,'Admission must not start the native provider');
 await assert.rejects(validate([...args,'-c',prefix+'command='+JSON.stringify(script)]));
 assert.equal(existsSync(marker),false,'Rejected admission must not start the native provider');
 assertGuardedPublicCodex(guarded);
});
