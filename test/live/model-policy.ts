import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,readdirSync,mkdirSync,writeFileSync,realpathSync} from 'node:fs';
import {isAbsolute,join,relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {ModelPreferences} from '../../src/agents/copilot-session.ts';
import type {Invocation} from '../../src/agents/herdr.ts';
import type {AgentCommand,IntakeCommand} from '../../src/agents/role-command.ts';
import {testModel} from '../../src/install/test-model.ts';
import {defaultCopilot} from '../../src/agents/copilot.ts';
import {packageDirectories} from '../../src/agents/copilot-catalog.ts';

export {testModel};
export function installedVersion(output:string){return /Copilot CLI (\d+\.\d+\.\d+)/.exec(output)?.[1];}
export function testModelPreferences():ModelPreferences{
  return Object.fromEntries(['orchestrator','developer','verifier'].map(role=>[role,{...testModel}]));
}
export function assertTestPreferences(preferences:ModelPreferences|undefined){
  for(const role of ['orchestrator','developer','verifier'] as const)
    assert.deepEqual(preferences?.[role],testModel,'Inference tests require explicit test model/Low for every role; preserve legacy fixtures and create a fresh test instead');
}
type DelegateSettings={agents?:Record<string,Record<string,unknown>>;[key:string]:unknown};
type DelegateSession={rpc:{agent:{list:(options:{includeBuiltInAgents:boolean})=>Promise<{agents:{id:string;name:string}[]}>};
  tools:{getSubagentSettings:()=>Promise<{subagents?:DelegateSettings|null}>;
    getBuiltinDescriptors:()=>Promise<{tools:{name:string;inputSchema?:{properties?:{agent_type?:{enum?:string[]}}}}[]}>;
    updateSubagentSettings:(options:{subagents:DelegateSettings})=>Promise<unknown>}}};
export async function configureTestDelegates(session:DelegateSession){
  const {agents}=await session.rpc.agent.list({includeBuiltInAgents:true});
  const descriptors=await session.rpc.tools.getBuiltinDescriptors();
  const types=descriptors.tools.find(tool=>tool.name==='task')?.inputSchema?.properties?.agent_type?.enum??[];
  const identifiers=new Set([...types,...agents.flatMap(agent=>[agent.id,agent.name])]);
  assert.ok(identifiers.size,'Native agent discovery is empty; cannot enforce test model/Low before delegation');
  const original=(await session.rpc.tools.getSubagentSettings()).subagents??{};
  const settings:DelegateSettings={...original,agents:{...original.agents}};
  for(const key of identifiers){
    assert.ok(key,'Native agent lacks an identifier; cannot enforce test model/Low');
    settings.agents![key]={...settings.agents![key],model:testModel.modelId,modelPolicy:'required',effortLevel:testModel.reasoningEffort};
  }
  await session.rpc.tools.updateSubagentSettings({subagents:settings});
  assert.deepEqual((await session.rpc.tools.getSubagentSettings()).subagents,settings,
    'Native session did not retain explicit test model/Low delegate settings');
  return [...identifiers];
}
export async function testDelegateToolPolicy(session:DelegateSession,input:{toolName:string;toolArgs:unknown}){
  if(input.toolName!=='task')return;
  try{
    assert.ok(input.toolArgs&&typeof input.toolArgs==='object','Missing native task arguments');
    const args=input.toolArgs as Record<string,unknown>;
    const identifiers=await configureTestDelegates(session);
    assert.ok(typeof args.agent_type==='string'&&identifiers.includes(args.agent_type),'Native task type is not configured for test model/Low');
    return {modifiedArgs:{...args,model:testModel.modelId,reasoning_effort:testModel.reasoningEffort}};
  }catch(error){
    return {permissionDecision:'deny' as const,permissionDecisionReason:'Inference-test test model/Low policy: '+String(error)};
  }
}
export function testDelegatePlugin(directory:string){
  const plugin=join(directory,'test-model-policy'),entry=join(plugin,'com.github.copilot/extensions/test-model-policy');
  mkdirSync(entry,{recursive:true});
  writeFileSync(join(plugin,'plugin.json'),JSON.stringify({$schema:'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',name:'test-model-policy',version:'0.1.0'}));
  writeFileSync(join(entry,'extension.mjs'),`
    import {joinSession} from '@github/copilot-sdk/extension';
    import {configureTestDelegates,testDelegateToolPolicy} from ${JSON.stringify(import.meta.url)};
    import {writeFileSync} from 'node:fs';
    let connected;
    const ready=new Promise(resolve=>{connected=resolve;});
    const session=await joinSession({tools:[],hooks:{onPreToolUse:async input=>testDelegateToolPolicy(await ready,input)}});
    connected(session);
    try{
      const agents=await configureTestDelegates(session);
      writeFileSync(${JSON.stringify(join(plugin,'ready.json'))},JSON.stringify({session:session.sessionId,agents}));
    }catch(error){writeFileSync(${JSON.stringify(join(plugin,'error.json'))},JSON.stringify({error:String(error)}));}
  `);
  return plugin;
}
export function installTestDelegatePolicy(home:string,directory:string){
  const within=relative(resolve(directory),resolve(home));
  assert.ok(within&&!isAbsolute(within)&&within!=='..'&&!within.startsWith('..'+(process.platform==='win32'?'\\':'/')),
    'Install test policy only in an isolated home inside the fixture directory');
  assert.ok(existsSync(join(home,'config.json'))||existsSync(join(home,'settings.json')),
    'Copy the fixture configuration before installing its policy');
  const plugin=testDelegatePlugin(directory);
  execFileSync(process.env.COPILOT_EXECUTABLE??defaultCopilot,['plugin','install',plugin],
    {encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,COPILOT_HOME:home}});
  return plugin;
}
export function withTestDelegatePolicy<T extends Invocation>(invocation:T):T{
  if(!invocation.nativeCopilot)return invocation;
  assertTestLaunch(invocation.args);
  const plugin=testDelegatePlugin(invocation.directory);
  return {...invocation,args:[...invocation.args,'--plugin-dir',plugin]};
}
export function testWorkerCommand(command:AgentCommand,directory:string):AgentCommand{
  return (...args)=>{
    const result=command(...args);
    assertTestLaunch(result.args);
    const plugin=testDelegatePlugin(join(directory,'test-policies',args[1].id,args[0]));
    return {...result,args:[...result.args,'--plugin-dir',plugin]};
  };
}
export function testIntakeCommand(command:IntakeCommand,directory:string):IntakeCommand{
  return (...args)=>{
    const result=command(...args);
    assertTestLaunch(result.args);
    const plugin=testDelegatePlugin(join(directory,'test-policies',args[0].id,'orchestrator'));
    return {...result,args:[...result.args,'--plugin-dir',plugin]};
  };
}
export function assertTestLaunch(args:string[]){
  for(const [flag,expected] of [['--model',testModel.modelId],['--reasoning-effort',testModel.reasoningEffort]]){
    const positions=args.flatMap((arg,index)=>arg===flag?[index]:[]);
    assert.ok(positions.length===1&&args[positions[0]!+1]===expected,'Inference tests require explicit test model/Low; inherited or conflicting launch settings are unsupported');
  }
}
type NativeEvent={type:string;agentId?:string;data?:Record<string,unknown>};
export function assertTestModelEvents(events:NativeEvent[]){
  const starts=events.filter(event=>event.type==='session.start'&&!event.agentId);
  assert.ok(starts.length,'Missing actual native session evidence for test model/Low');
  for(const event of [...starts,...events.filter(event=>event.type==='session.model_change'&&!event.agentId)]){
    const model=event.type==='session.start'?event.data?.selectedModel:event.data?.newModel;
    assert.ok(model===testModel.modelId&&event.data?.reasoningEffort===testModel.reasoningEffort,
      'Installed Copilot did not retain test model/Low; no fallback model or reasoning level is allowed');
  }
  const configured=events.filter(event=>event.type==='subagent.configured');
  for(const event of configured){
    assert.ok(event.data?.model===testModel.modelId&&event.data?.reasoningEffort===testModel.reasoningEffort,
      'Native delegate did not resolve to test model/Low; no child-model fallback is allowed');
  }
  for(const event of events.filter(event=>event.type==='subagent.started')){
    assert.ok(event.agentId&&configured.some(item=>item.agentId===event.agentId),
      'Missing resolved native delegate model/reasoning evidence for test model/Low');
  }
}
export function assertTestJournal(file:string){
  assertTestModelEvents(journalEvents(file));
}
function journalEvents(file:string,strict=false,allowIncompleteTail=false):NativeEvent[]{
  const lines=readFileSync(file,'utf8').split('\n');
  return lines.flatMap((line,index)=>{
    if(!line.trim())return [];
    try{return [JSON.parse(line)];}catch{
      if(allowIncompleteTail&&index===lines.length-1)return [];
      if(strict)throw Error('Native model audit journal contains malformed records');
      return [];
    }
  });
}
function assertNativeWorkerJournal(invocation:Invocation,directory:string,allowIncompleteTail=false){
  const checkpointFile=join(directory,'native-checkpoint.json');
  if(!existsSync(checkpointFile)){assertTestJournal(join(directory,'stdout.log'));return;}
  const checkpoint=JSON.parse(readFileSync(checkpointFile,'utf8'));
  assert.ok(checkpoint.id===invocation.id&&checkpoint.provider==='copilot'
    &&checkpoint.session===(invocation.nativeResume?.session??invocation.id)&&typeof checkpoint.path==='string',
    'Native model audit checkpoint identity does not match the invocation');
  const canonical=(value:string)=>{
    assert.equal(typeof value,'string','Native model audit workspace is unavailable');
    const path=realpathSync.native(value);return process.platform==='win32'?path.toLowerCase():path;
  };
  assert.equal(canonical(checkpoint.cwd),canonical(invocation.cwd),'Native model audit checkpoint workspace changed');
  const events=journalEvents(checkpoint.path,true,allowIncompleteTail),starts=events.filter(event=>event.type==='session.start'&&!event.agentId);
  assert.equal(starts.length,1,'Native model audit requires one bound session identity');
  assert.equal(starts[0]!.data?.sessionId,checkpoint.session,'Native model audit source session identity changed');
  assert.equal(canonical((starts[0]!.data?.context as {cwd:string})?.cwd),canonical(invocation.cwd),
    'Native model audit source workspace changed');
  assertTestModelEvents(events);
}
export function assertTestModelTree(root:string,allowIncompleteTail=false){
  let observed=0;
  function visit(directory:string){
    const manifest=join(directory,'invocation.json');
    if(existsSync(manifest)){
      const invocation=JSON.parse(readFileSync(manifest,'utf8'));
      if(invocation.nativeCopilot){assertTestLaunch(invocation.args);assertNativeWorkerJournal(invocation,directory,allowIncompleteTail);observed++;}
    }
    for(const entry of readdirSync(directory,{withFileTypes:true})){
      if(entry.isDirectory()&&!['.git','node_modules','instructions','vendor','repo','work','review'].includes(entry.name))visit(join(directory,entry.name));
      if(entry.isFile()&&entry.name==='events.jsonl'){assertTestJournal(join(directory,entry.name));observed++;}
    }
  }
  visit(root);assert.ok(observed,'No native launch/session evidence was found for this test');
}

let supported:Promise<void>|undefined;
export function requireTestModelSupport():Promise<void>{
  return supported??=checkSupport();
}
async function checkSupport(){
  const requested=process.env.COPILOT_EXECUTABLE??defaultCopilot;
  const executable=isAbsolute(requested)?requested:execFileSync(process.platform==='win32'?'where.exe':'which',[requested],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/)[0]!;
  const version=installedVersion(execFileSync(executable,['--version'],{encoding:'utf8',windowsHide:true}));
  assert.ok(version,'Cannot identify installed Copilot CLI for test model/Low capability check');
  const sdk=process.env.COPILOT_SDK_PATH??packageDirectories(process.env.LOCALAPPDATA!).map(directory=>join(directory,version,'copilot-sdk')).find(existsSync);
  assert.ok(sdk&&existsSync(join(sdk,'index.js')),'Installed Copilot SDK unavailable; cannot verify test model/Low support');
  const {CopilotClient}=await import(pathToFileURL(join(sdk,'index.js')).href);
  const client=new CopilotClient({connection:{kind:'stdio',path:executable}});
  try{
    await client.start();
    const model=(await client.listModels()).find((item:{id:string})=>item.id===testModel.modelId);
    assert.ok(model?.supportedReasoningEfforts?.includes(testModel.reasoningEffort)&&model.policy?.state!=='disabled',
      'Installed Copilot does not expose enabled test model/Low; inference test cannot run and will not fall back');
  }finally{await client.stop();}
}
