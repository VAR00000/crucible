import {testModel} from '../../src/install/test-model.ts';
// Opt-in native MCP qualification. Default is model-free; --model adds one test model/Low turn.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,appendFileSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {FactoryStore} from '../../src/store.ts';
import {attachWorkerJob} from '../../src/platform/windows-job.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {findCliExecutable} from '../../src/platform/cli-runtime.ts';
import {connectCodex} from '../../src/agents/codex-connection.ts';
import {codexSessionModels} from '../../src/agents/codex-model.ts';
import {readCodexFamily} from '../../src/agents/codex-family.ts';
import {auditCodexResultReceipts} from '../../src/agents/codex-receipts.ts';
import {CodexRoleEvents} from '../../src/agents/codex-role-events.ts';
import {collectCodexRole,codexRoleCommand} from '../../src/agents/codex-worker.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {codebaseMemoryProviderArgs,codebaseMemoryProjectId,CODEBASE_MEMORY_SERVER,CODEBASE_MEMORY_TOOLS} from '../../src/memory/codebase-memory.ts';
import {indexInvocationCodebaseMemory} from '../../src/memory/codebase-memory-hooks.ts';
import {writeNativeTestPolicy,verifyNativeTestPolicy} from './codex-test-policy.ts';
import {probeNativeTestPolicy} from './codex-test-policy.ts';

const id=randomUUID(),identity=processIdentity(process.pid);assert.ok(identity);attachWorkerJob(id,process.pid,identity);
const root=mkdtempSync(resolve('.factory/codex-factory-bridge-')),workspaceOption=process.argv.indexOf('--workspace');
const externalWorkspace=workspaceOption>=0?realpathSync.native(resolve(process.argv[workspaceOption+1])):undefined;
const repo=externalWorkspace??join(root,'repo'),state=join(root,'state');if(!externalWorkspace)mkdirSync(repo);mkdirSync(state);
const ownership={id,pid:process.pid,identity},run=promisify(execFile);
writeFileSync(join(root,'ownership.json'),JSON.stringify(ownership));
const configFile=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml');
const userConfigHash=()=>existsSync(configFile)?createHash('sha256').update(readFileSync(configFile)).digest('hex'):'absent';
const children=process.argv.includes('--children'),modelControls=process.argv.includes('--model-controls'),withModel=process.argv.includes('--model')||modelControls||children,
 beforeConfig=userConfigHash(),deadline=setTimeout(()=>process.exit(2),withModel?90000:30000);
const native=args=>run('git',args,{cwd:repo,windowsHide:true,timeout:5000});
let store,connection,thread,turns=0,completed,usage,childEvidence,roleEvents,resourceCatalog;
const usages=new Map();
const toolResults=[];
const roleResources=process.argv.includes('--role-resources'),codebaseMemory=process.argv.includes('--codebase-memory');let roleResourceRead,codebaseMemoryEvidence;
const roleDisabled=process.argv.includes('--role-disabled');
const roleBuilt=process.argv.includes('--role-built');
try{
 assert.ok(!(roleDisabled||roleBuilt)||roleResources,'Role options require --role-resources');
 if(!externalWorkspace){
  await native(['init','-b','main']);await native(['config','user.name','Factory Proof']);await native(['config','user.email','factory@example.invalid']);
  writeFileSync(join(repo,'README.md'),'Factory bridge protocol fixture. No source edits.\n');
 }
 if(codebaseMemory&&!externalWorkspace){
  mkdirSync(join(repo,'src'));
  writeFileSync(join(repo,'src','routes.js'),'export function dispatchRoute(path) { return path; }\nexport function handleRequest(path) { return dispatchRoute(path); }\n');
 }
 if(!externalWorkspace){await native(['add','.']);await native(['commit','-m','baseline']);}
 let indexResult;
 if(codebaseMemory){
  assert.ok(process.env.CODEBASE_MEMORY_EXECUTABLE,'Set CODEBASE_MEMORY_EXECUTABLE to the qualified pinned MCP executable');
  assert.ok(process.env.CBM_CACHE_DIR&&process.env.CBM_RUNTIME_DIR,'The proof requires the shared canonical cache and runtime roots');
  const indexed=await indexInvocationCodebaseMemory(root,id,{executable:process.env.CODEBASE_MEMORY_EXECUTABLE,workspace:repo,
   project:codebaseMemoryProjectId(repo),cache:process.env.CBM_CACHE_DIR,runtime:process.env.CBM_RUNTIME_DIR},15000,(name,value)=>{
    indexResult=value;writeFileSync(join(root,name+'.json'),JSON.stringify(value));
   });
  assert.ok(indexed,'Exact-root Factory index did not complete: '+JSON.stringify(indexResult));
 }
 const base=(await native(['rev-parse','HEAD'])).stdout.trim(),sourceStatus=(await native(['status','--porcelain'])).stdout.trim();
 writeFileSync(join(root,'baseline.json'),JSON.stringify({head:base,providerConfigHash:beforeConfig}));
 store=new FactoryStore(join(state,'factory.sqlite'));
 const target=externalWorkspace?(await native(['branch','--show-current'])).stdout.trim()||'main':'main';
 store.registerProject({id:'fixture',repo,target,checks:[]});
 const backend={cli:'codex',model:testModel.modelId,reasoning:'low'},owner={pid:process.pid,identity,token:randomUUID()};
 const suppliedInstructions=process.argv.includes('--resource-catalog')||roleResources?captureInstructions(state):undefined;
 const intake=store.createNativeIntake('fixture',{session:randomUUID(),owner,backend,suppliedInstructions}),bindingFile=join(state,'binding.json');
 const capability=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(capability).digest('hex');
 const executable=process.argv.includes('--codex-executable')?resolve(process.argv[process.argv.indexOf('--codex-executable')+1]):findCliExecutable('codex');
 const testPolicy=writeNativeTestPolicy(root);await probeNativeTestPolicy(repo,{executable,args:testPolicy.args},testPolicy.catalog);
 const version=(await run(executable,['--version'],{windowsHide:true,timeout:5000})).stdout.trim();
 assert.match(version,/\b0\.166\.0\b/,'This native bridge proof targets the pinned inspected protocol');
 const mcp=`mcp_servers={herdr_factory={command=${JSON.stringify(process.execPath)},args=[${JSON.stringify(resolve('src/codex-mcp.ts'))},${JSON.stringify(bindingFile)}]}}`;
 const delegation=children?['-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c','agents.default_subagent_reasoning_effort="low"']:['-c','features.multi_agent=false'];
 let nativeCommand={executable,args:[...testPolicy.args,'-c',mcp,...delegation]},roleManifest;
 if(codebaseMemory)nativeCommand.args.push(...codebaseMemoryProviderArgs('codex',repo,process.env.CODEBASE_MEMORY_EXECUTABLE,true));
 if(roleResources){
  assert.equal(withModel,false,'Role resource qualification starts no inference');
  const directory=join(root,'invocation');mkdirSync(directory);
  roleManifest={id,directory,cwd:repo,executable,args:roleDisabled?['-c','mcp_servers.herdr_factory.enabled=false']:[],backend,instructions:suppliedInstructions,stdin:'Read-only native resource qualification.'};
  writeFileSync(join(directory,'invocation.json'),JSON.stringify(roleManifest));
  nativeCommand=roleBuilt?(await import('../../dist/src/agents/codex-worker.js')).codexRoleCommand(roleManifest):codexRoleCommand(roleManifest);
 }
 const server=spawn(nativeCommand.executable,[...nativeCommand.args,'app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256',hash],
  {cwd:repo,windowsHide:true,stdio:['ignore','pipe','pipe']});
 ownership.server={pid:server.pid,identity:processIdentity(server.pid)};assert.ok(ownership.server.identity);
 writeFileSync(join(root,'ownership.json'),JSON.stringify(ownership));
 if(roleManifest)writeFileSync(join(roleManifest.directory,'child.json'),JSON.stringify({id,childPid:server.pid,childIdentity:ownership.server.identity}));
 const binding={state,project:'fixture',intake:intake.id,session:intake.native.session,...owner,backend,
  backendConfiguration:{version:1,roles:{orchestrator:backend,developer:backend,verifier:backend}},
  codexServer:{...ownership.server},bootstrap:'Load context.'};
 writeFileSync(bindingFile,JSON.stringify(binding));server.stdout.resume();
 const endpoint=await new Promise((resolve,reject)=>{
  let buffer='';server.once('error',reject);server.once('close',code=>reject(Error('Native server exited '+code)));
  server.stderr.on('data',data=>{buffer=(buffer+data).slice(-8192);const match=[...buffer.matchAll(/ws:\/\/127\.0\.0\.1:(\d+)/g)].find(m=>Number(m[1])>0);if(match)resolve(match[0]);});
 });
 binding.codexServer={...ownership.server,endpoint,token:capability};writeFileSync(bindingFile,JSON.stringify(binding));
 connection=await connectCodex({endpoint,token:capability,notification:e=>{
  appendFileSync(join(root,'native-events.jsonl'),JSON.stringify(e)+'\n');
  roleEvents?.accept(e);
  if(e.method==='turn/started')turns++;
  if(e.method==='turn/completed'&&e.params.threadId===thread)completed=e.params.turn;
  if(e.method==='thread/tokenUsage/updated'){usages.set(e.params.threadId,e.params.tokenUsage);if(e.params.threadId===thread)usage=e.params.tokenUsage;}
  if(e.method==='item/completed'&&e.params.item?.type==='mcpToolCall')toolResults.push(e.params.item);
 }});
 if(children){
  assert.equal(modelControls,false);const effective=await connection.request('config/read',{cwd:repo,includeLayers:false});
  assert.equal(effective.config.agents?.default_subagent_model,backend.model);assert.equal(effective.config.agents?.default_subagent_reasoning_effort,backend.reasoning);
  writeFileSync(join(root,'child-defaults.json'),JSON.stringify({model:backend.model,reasoning:backend.reasoning}));
 }
 const started=await connection.request('thread/start',{model:backend.model,cwd:repo,config:{model_reasoning_effort:backend.reasoning},ephemeral:!children,historyMode:'legacy',allowProviderModelFallback:false});
 thread=started.thread.id;assert.equal(started.model,backend.model);assert.equal(started.reasoningEffort,backend.reasoning);assert.equal(realpathSync.native(started.thread.cwd),repo);
 await verifyNativeTestPolicy(connection,repo,testPolicy.catalog);
 const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native,session:thread}});
 writeFileSync(bindingFile,JSON.stringify({...binding,session:thread}));
 let settingsVerified=false;
 if(process.argv.includes('--settings')){
  assert.equal(withModel,false,'Settings-only proof must not start inference');
  const models=codexSessionModels(connection,thread,()=>assert.equal(store.intake(intake.id).native.session,thread));
  assert.deepEqual(await models.getCurrent(),{modelId:backend.model,reasoningEffort:'low'});
  const catalog=await models.list({}),selected=catalog.list.find(item=>item.id===backend.model);
  assert.ok(selected?.capabilities.supports.reasoning_effort.includes('medium'));
  await models.switchTo({modelId:backend.model,reasoningEffort:'medium'});
  assert.deepEqual(await models.getCurrent(),{modelId:backend.model,reasoningEffort:'medium'});
  await models.switchTo({modelId:backend.model,reasoningEffort:'low'});
  settingsVerified=true;
 }
 if(roleResources){
 const inventory=await connection.request('mcpServerStatus/list',{threadId:thread,serverName:'herdr_factory',detail:'toolsAndAuthOnly'});
  const own=inventory.data.find(server=>server.name==='herdr_factory');
  if(roleDisabled){
   assert.deepEqual(Object.keys(own?.tools??{}),[],'An explicit native disable must remain authoritative');
   roleResourceRead={disabled:true,toolsAvailable:0};
  }else{
  assert.ok(own,'The production role command must stage captured-resource access');
  assert.deepEqual(Object.values(own.tools).map(tool=>tool.name),['factory-read_instructions']);
  const read=await connection.request('mcpServer/tool/call',{threadId:thread,server:'herdr_factory',tool:'factory-read_instructions',arguments:{path:'roles/verifier.md'}});
  assert.ok(read.isError===undefined||read.isError===false);const resource=JSON.parse(read.content[0].text);assert.equal(resource.revision,suppliedInstructions.revision);
  assert.match(resource.content,/# Independent verifier/);assert.deepEqual(store.intake(intake.id).native.skills??[],[]);
  roleResourceRead={path:resource.path,revision:resource.revision,sha256:resource.sha256,readOnly:true};
  }
  writeFileSync(join(root,'native-role-resource.json'),JSON.stringify(roleResourceRead,null,2));
 }
 if(codebaseMemory){
  const factoryInventory=await connection.request('mcpServerStatus/list',{threadId:thread,serverName:'herdr_factory',detail:'toolsAndAuthOnly'});
  const factoryServer=factoryInventory.data.find(server=>server.name==='herdr_factory');assert.ok(factoryServer,'The direct native parent must authenticate the Factory bridge');
  const factoryTools=Object.values(factoryServer.tools).map(tool=>tool.name);assert.ok(factoryTools.includes('factory-context'));
  const inventory=await connection.request('mcpServerStatus/list',{threadId:thread,serverName:CODEBASE_MEMORY_SERVER,detail:'toolsAndAuthOnly'});
  const serverInfo=inventory.data.find(server=>server.name===CODEBASE_MEMORY_SERVER);assert.ok(serverInfo,'The direct native parent must authenticate the Codebase Memory MCP server');
  const tools=Object.values(serverInfo.tools).map(tool=>tool.name);assert.deepEqual(tools.sort(),[...CODEBASE_MEMORY_TOOLS].sort(),'Only the bound structural tool allowlist may be exposed');
  const call=async(tool,arguments_)=>{
   const result=await connection.request('mcpServer/tool/call',{threadId:thread,server:CODEBASE_MEMORY_SERVER,tool,arguments:arguments_});
   writeFileSync(join(root,`cbm-${tool}.json`),JSON.stringify(result,null,2));
   assert.ok(result.isError===undefined||result.isError===false,`${tool} failed: ${JSON.stringify(result)}`);
   if(result.structuredContent)return result.structuredContent;
   const text=result.content?.[0]?.text??'';
   try{return JSON.parse(text);}catch{return text;}
  };
  const projectName=codebaseMemoryProjectId(repo);
  const status=await call('index_status',{project:projectName});
  const queryPath=process.argv.includes('--query-path')?process.argv[process.argv.indexOf('--query-path')+1]:'src/routes.js';
  const coverage=await call('check_index_coverage',{project:projectName,paths:[queryPath]});
  const querySymbol=process.argv.includes('--query-symbol')?process.argv[process.argv.indexOf('--query-symbol')+1]:'dispatchRoute';
  const relationshipCaller=process.argv.includes('--relationship-caller')?process.argv[process.argv.indexOf('--relationship-caller')+1]:'handleRequest';
  const query=await call('search_graph',{project:projectName,name_pattern:querySymbol,limit:10});
  const relationships=await call('trace_path',{project:projectName,function_name:relationshipCaller,direction:'outbound',edge_types:['CALLS'],depth:2,limit:20});
  assert.ok(JSON.stringify(query).includes(querySymbol),`The exact fixture root must return ${querySymbol}`);
  if(!process.argv.includes('--query-symbol')||process.argv.includes('--relationship-caller')){
   assert.match(JSON.stringify(relationships),new RegExp(relationshipCaller));assert.match(JSON.stringify(relationships),/dispatchRoute/);
  }
  const normalizedWorkspace=repo.toLowerCase().replaceAll('\\','/');
  assert.ok(String(status).toLowerCase().replaceAll('\\','/').includes(normalizedWorkspace),'Index status must report the exact requested root');
  codebaseMemoryEvidence={workspace:repo,server:CODEBASE_MEMORY_SERVER,tools,factoryTools,indexResult,projectName,status,coverage,query,relationships,querySymbol,queryPath,relationshipCaller,
   cache:process.env.CBM_CACHE_DIR,runtime:process.env.CBM_RUNTIME_DIR,zeroModelTurns:true};
  writeFileSync(join(root,'codebase-memory-inventory.json'),JSON.stringify(codebaseMemoryEvidence,null,2));
 }
 const result=roleResources?undefined:await connection.request('mcpServer/tool/call',{threadId:thread,server:'herdr_factory',tool:'factory-context',arguments:{}});
 if(result)writeFileSync(join(root,'native-tool-result.json'),JSON.stringify(result,null,2));
 if(result){assert.equal(result.isError,true,'A direct API call supplies no engine actor metadata and must be fenced');
 assert.match(result.content[0].text,/native Codex thread identity/);}
 if(process.argv.includes('--resource-catalog')){
  assert.equal(withModel,false,'Resource catalog qualification starts no inference');
  const inventory=await connection.request('mcpServerStatus/list',{threadId:thread,serverName:'herdr_factory',detail:'toolsAndAuthOnly'});
  const own=inventory.data.find(server=>server.name==='herdr_factory');assert.ok(own);
  const selected=Object.values(own.tools).find(tool=>tool.name==='factory-read_instructions');assert.ok(selected);
  assert.equal(selected.annotations?.readOnlyHint,true);assert.equal(selected.annotations?.destructiveHint,false);
  resourceCatalog={name:selected.name,annotations:selected.annotations,capturedRevision:suppliedInstructions.revision};
  writeFileSync(join(root,'native-resource-catalog.json'),JSON.stringify(resourceCatalog,null,2));
 }
 if(withModel){
  const requestedTool=modelControls?'factory-model':'factory-context';
  if(children)clearTimeout(deadline); // Observe this owned inference run to terminal state; never restart it on elapsed observation.
  if(children){
   await connection.request('thread/inject_items',{threadId:thread,items:[{type:'message',role:'developer',content:[{type:'input_text',text:`Read-only native tool inheritance diagnostic. Spawn exactly one default native child named tool_lead, without model/effort overrides (defaults are explicitly ${testModel.modelId}/low). Give it this task: spawn exactly one default native child named tool_witness, also without overrides; tell the witness to call the inherited herdr_factory MCP factory-context tool exactly once and return its observed intake ID, then collect that actual result and report it to you. Collect the lead result and return only native-child-tools-ok after successful native tool evidence. Do not substitute a different agent type or fabricate results. Nobody may run commands, edit files, change settings, save factory answers or start factory jobs. No other delegation. Report unavailable if the required tool cannot be used.`}]}]});
   roleEvents=new CodexRoleEvents(thread,()=>{});
   await Promise.race([collectCodexRole(connection,thread,backend,roleEvents,(name,value)=>writeFileSync(join(root,name+'.json'),JSON.stringify(value))),
    connection.ended.then(end=>{throw end.reason;})]);
  }else await connection.request('turn/start',{threadId:thread,model:backend.model,effort:backend.reasoning,input:[{type:'text',text:
   `Read-only factory transport diagnostic: call the herdr_factory MCP ${requestedTool} tool exactly once${modelControls?' with list true':''}, then finish. Do not run commands, delegate, save replies, change model settings or edit files.`}]});
  const end=Date.now()+75000;while(!completed&&(children||Date.now()<end))await delay(100);
  assert.equal(completed?.status,'completed',JSON.stringify(completed));
  if(children){
   const family=await readCodexFamily(connection,thread);writeFileSync(join(root,'native-family.json'),JSON.stringify(family));assert.equal(family.threads.length,2);assert.deepEqual(family.outstanding,[]);
   const observedThreads=[];
   for(const child of family.threads){
    const result=await connection.request('thread/read',{threadId:child.id,includeTurns:true});observedThreads.push(result.thread);
    assert.equal(result.thread.model,backend.model);assert.equal(result.thread.reasoningEffort,backend.reasoning);
    const rows=readFileSync(result.thread.path,'utf8').trim().split('\n').map(JSON.parse),turn=rows.findLast(row=>row.type==='turn_context').payload;
    assert.equal(turn.model,backend.model);assert.equal(turn.effort,backend.reasoning);
   }
   writeFileSync(join(root,'child-threads.json'),JSON.stringify(observedThreads,null,2));
   const witness=observedThreads.find(child=>child.parentThreadId!==thread);assert.ok(witness,'A genuinely nested child must call the inherited tool');
   const calls=witness.turns.flatMap(turn=>turn.items).filter(item=>item.type==='mcpToolCall'&&item.server==='herdr_factory'&&item.tool==='factory-context');
   assert.equal(calls.length,1);assert.equal(calls[0].status,'completed');assert.ok(!calls[0].result.isError);
   const context=JSON.parse(calls[0].result.content[0].text);assert.equal(context.intake.id,intake.id);assert.equal(context.intake.native.session,thread);
   const answer=completed.items.findLast(item=>item.type==='agentMessage'&&(item.phase==null||item.phase==='final_answer'));assert.equal(answer.text.trim(),'native-child-tools-ok');
   const receipts=await auditCodexResultReceipts(connection,thread,completed.id,answer.text,family.threads);assert.deepEqual(receipts.outstanding,[]);assert.ok(receipts.receipts.every(receipt=>receipt.state==='collected'));
   const ids=[thread,...family.threads.map(child=>child.id)],usageByThread=Object.fromEntries(ids.map(id=>[id,usages.get(id)??null]));
   childEvidence={family,witness:witness.id,toolResult:calls[0].result,receipts,usageByThread,totalKnownTokens:ids.reduce((sum,id)=>sum+(usages.get(id)?.total.totalTokens??0),0),unknownUsageThreads:ids.filter(id=>!usages.has(id))};
   writeFileSync(join(root,'child-tool-evidence.json'),JSON.stringify(childEvidence,null,2));
  }else{
  writeFileSync(join(root,'model-tool-results.json'),JSON.stringify(toolResults,null,2));
  const calls=toolResults.filter(item=>item.server==='herdr_factory'&&item.tool===requestedTool);assert.equal(calls.length,1,JSON.stringify(toolResults));
  assert.equal(calls[0].status,'completed');const context=JSON.parse(calls[0].result.content[0].text);
  if(modelControls){
   assert.deepEqual(context.current,{modelId:backend.model,reasoningEffort:backend.reasoning});
   assert.equal(context.roles.developer.cli,'codex');
   assert.ok(context.available.some(model=>model.id===backend.model&&model.reasoning.includes(backend.reasoning)));
  }else{
   assert.equal(context.intake.id,intake.id);assert.equal(context.intake.native.session,thread);assert.equal(context.intake.native.backend.cli,'codex');
  }
  }
 }
 const observed=await connection.request('thread/read',{threadId:thread,includeTurns:false});
 assert.equal(observed.thread.model,backend.model);assert.equal(observed.thread.reasoningEffort,backend.reasoning);
 if(children)assert.ok(turns>=3);else assert.equal(turns,withModel?1:0);
 assert.equal(store.list().length,0);assert.equal((await native(['rev-parse','HEAD'])).stdout.trim(),base);assert.equal((await native(['status','--porcelain'])).stdout.trim(),sourceStatus);
 assert.equal(userConfigHash(),beforeConfig);
 const proof={root,version,thread,nativeFactoryContext:withModel&&!modelControls,nativeModelTool:modelControls,settingsVerified,resourceCatalog,roleResourceRead,roleResourceBuilt:roleResources&&roleBuilt,codebaseMemoryEvidence,metadataFreeCallFenced:!roleResources,model:started.model,reasoning:started.reasoningEffort,modelTurnsStarted:turns,usage,childEvidence,sourcePreserved:true,userConfigPreserved:true,
  scope:roleDisabled?'Explicit native role resource disable preserved, with no available tool or model turn.':roleResources?'Production role command, native read-only resource registration and deterministic read. No model loading, method execution or delivery proof.':children?'Read-only native nested tool inheritance, test model/Low evidence and completed-result receipt audit; TUI roles, active controls, cutover and application delivery remain unqualified.'
   :modelControls?'Native engine MCP model-tool inspection through owned observer connection; human-authorized mutation, children, roles and delivery remain unqualified.'
   :withModel?'Native engine MCP context call with actor metadata; human capture, children, roles and delivery remain unqualified.'
   :settingsVerified?'Native model catalog and authoritative settings update/readback, plus MCP initialization and metadata-free call rejection; zero inference.'
   :'Native MCP initialization/parent identity and metadata-free direct-call rejection only; no model-driven tool proof.'};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));connection.close();store.close();clearTimeout(deadline);console.log(JSON.stringify(proof));process.exit(0);
}catch(error){
 writeFileSync(join(root,'failure.json'),JSON.stringify({root,error:String(error),thread}));connection?.close();store?.close();clearTimeout(deadline);console.error(JSON.stringify({root,error:String(error)}));process.exit(1);
}
