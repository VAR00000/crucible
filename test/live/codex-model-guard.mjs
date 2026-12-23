import {testModel} from '../../src/install/test-model.ts';
// Real pinned native validation with canned local Responses events. No model inference.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {findCliExecutable} from '../../src/platform/cli-runtime.ts';
import {connectCodex} from '../../src/agents/codex-connection.ts';
import {attachWorkerJob,inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {restrictTestCatalog,verifyNativeTestPolicy} from './codex-test-policy.ts';

if(!process.argv.includes('--contained-worker')){
 try{
  const result=await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url),...process.argv.slice(2),'--contained-worker'],{windowsHide:true,timeout:40_000});
  const {root}=JSON.parse(result.stdout.trim()),ownership=JSON.parse(readFileSync(join(root,'ownership.json'),'utf8'));
  assert.notEqual(processIdentity(ownership.pid),ownership.identity,'Contained guard driver must exit before proof publication');
  let active=inspectWorkerJob(ownership.id);
  for(let count=0;count<50&&active>0;count++){await delay(50);active=inspectWorkerJob(ownership.id);}
  assert.ok(active<=0,'Contained guard process tree must be stopped before proof publication');
  const proof=JSON.parse(readFileSync(join(root,'proof-pending-cleanup.json'),'utf8'));
  proof.cleanup={serverStopped:true,driverStopped:true,containmentStopped:true};writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));
  console.log(JSON.stringify({root,passed:true,modelInferenceCalls:0}));
 }catch(error){
  console.error(error.stdout?.trim()||error.stderr?.trim()||String(error));process.exitCode=1;
 }
 process.exit(process.exitCode??0);
}

const id=randomUUID(),root=mkdtempSync(resolve('.factory/codex-model-guard-')),repo=join(root,'repo');mkdirSync(repo);
const identity=processIdentity(process.pid);assert.ok(identity);attachWorkerJob(id,process.pid,identity);
const ownership={id,pid:process.pid,identity,root};writeFileSync(join(root,'ownership.json'),JSON.stringify(ownership));
const home=process.env.CODEX_HOME??join(homedir(),'.codex'),configFile=join(home,'config.toml');
const configHash=()=>existsSync(configFile)?createHash('sha256').update(readFileSync(configFile)).digest('hex'):'absent';
const before=configHash(),cache=JSON.parse(readFileSync(join(home,'models_cache.json'),'utf8'));
const catalog=join(root,'models.json'),unrestricted=process.argv.includes('--unrestricted');
writeFileSync(catalog,JSON.stringify(unrestricted?{models:cache.models}:restrictTestCatalog(cache)));
const calls=[
 {call_id:'guard-model',model:'gpt-6.1-sol',reasoning_effort:'medium',task_name:'model'},
 {call_id:'guard-effort',model:testModel.modelId,reasoning_effort:'high',task_name:'effort'},
 {call_id:'guard-control',model:testModel.modelId,reasoning_effort:'low',task_name:'control'},
];
const observed={requests:[],outputs:[],threads:[],tools:[],modelInferenceCalls:0};let mockFailure,connection,native,failure;
const deadline=setTimeout(()=>{console.error(JSON.stringify({root,failed:'Model-free guard probe exceeded its transaction deadline'}));process.exit(2);},30_000);
const mock=createServer(async(request,response)=>{
 try{
  assert.equal(request.method,'POST');assert.equal(request.url,'/v1/responses');assert.equal(request.headers.authorization,undefined,'Mock provider must not receive credentials');
  const chunks=[];let size=0;for await(const chunk of request){size+=chunk.length;assert.ok(size<16*1024*1024);chunks.push(chunk);}
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  observed.requests.push({model:body.model,effort:body.reasoning?.effort,keys:Object.keys(body),inputTypes:body.input?.map(item=>item.type)});
  assert.equal(body.model,testModel.modelId);assert.equal(body.reasoning?.effort,'low');assert.ok(observed.requests.length<=2,'Unexpected native request; never forward it');
  const events=[{type:'response.created',response:{id:'mock-'+observed.requests.length}}];
  if(observed.requests.length===1){
   const tools=body.tools??body.input.find(item=>item.type==='additional_tools')?.tools;
   observed.tools=tools?.map(tool=>({type:tool.type,name:tool.name,tools:tool.tools?.map(child=>({type:child.type,name:child.name}))}))??[];
   const locate=(tools,namespace)=>{for(const tool of tools??[]){if(tool.name==='spawn_agent')return {namespace};if(tool.tools){const found=locate(tool.tools,tool.name);if(found)return found;}}};
   const tool=locate(tools);assert.ok(tool,'Native spawn_agent must be available');
   for(const {call_id,...args} of calls)events.push({type:'response.output_item.done',item:{type:'function_call',call_id,name:'spawn_agent',
    ...(tool.namespace?{namespace:tool.namespace}:{}),arguments:JSON.stringify({...args,agent_type:'factory_guard_unknown_role',fork_turns:'none',message:'No work. Local canned policy validation only.'})}});
  }else{
   for(const call of calls){
    const output=body.input.find(item=>item.type==='function_call_output'&&item.call_id===call.call_id);
    assert.ok(output,'Native child preparation must return a tool result');
    observed.outputs.push({call:call.call_id,output:typeof output.output==='string'?output.output:JSON.stringify(output.output)});
   }
   events.push({type:'response.output_item.done',item:{id:'mock-final',type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'Native guard probe complete.'}]}});
  }
  events.push({type:'response.completed',response:{id:'mock-'+observed.requests.length,usage:{input_tokens:0,output_tokens:0,total_tokens:0}}});
  response.writeHead(200,{'content-type':'text/event-stream'});response.end(events.map(event=>'event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n').join(''));
 }catch(error){mockFailure??=error;response.writeHead(400);response.end('Local model-free policy probe rejected request');}
});
try{
 await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));const address=mock.address();assert.ok(address&&typeof address!=='string');
 const token=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(token).digest('hex');
 native=spawn(findCliExecutable('codex'),['-c','model_catalog_json='+JSON.stringify(catalog),
  '-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c','agents.default_subagent_reasoning_effort="low"',
  '-c','model_provider="herdr_factory_mock"','-c',`model_providers.herdr_factory_mock={name="Factory local canned responses",base_url="http://127.0.0.1:${address.port}/v1",wire_api="responses",requires_openai_auth=false}`,
  'app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256',hash],{cwd:repo,stdio:['ignore','pipe','pipe'],windowsHide:true});
 ownership.server={pid:native.pid,identity:processIdentity(native.pid)};writeFileSync(join(root,'ownership.json'),JSON.stringify(ownership));native.stdout.resume();
 const endpoint=await new Promise((resolve,reject)=>{let buffer='';native.once('error',reject);native.once('exit',code=>reject(Error('Native guard server exited '+code)));
  native.stderr.on('data',data=>{buffer=(buffer+data).slice(-8192);const found=buffer.match(/ws:\/\/127\.0\.0\.1:([1-9]\d*)/);if(found)resolve(found[0]);});});
 let finished;const completion=new Promise(resolve=>{finished=resolve;});
 connection=await connectCodex({endpoint,token,notification:event=>{
  if(event.method==='thread/started')observed.threads.push(event.params.thread.id);
  if(event.method==='turn/completed')finished(event.params.turn);
 }});
 if(!unrestricted)await verifyNativeTestPolicy(connection,repo,catalog);
 const started=await connection.request('thread/start',{model:testModel.modelId,cwd:repo,config:{model_reasoning_effort:'low'},ephemeral:true,historyMode:'legacy',allowProviderModelFallback:false});
 assert.equal(started.thread.cliVersion,'0.166.0');assert.equal(started.model,testModel.modelId);assert.equal(started.reasoningEffort,'low');
 await connection.request('turn/start',{threadId:started.thread.id,input:[{type:'text',text:'Run only the local canned child-preparation validation.'}],model:testModel.modelId,effort:'low'});
 const turn=await completion;if(mockFailure)throw mockFailure;assert.equal(turn.status,'completed');
 assert.equal(observed.requests.length,2);assert.deepEqual(observed.threads,[started.thread.id],'No actual child may be created, even in the unrestricted RED control');
 assert.match(observed.outputs.find(item=>item.call==='guard-model').output,/Unknown model.*gpt-6\.1-sol/i);
 assert.match(observed.outputs.find(item=>item.call==='guard-effort').output,/reasoning effort.*high.*not supported|unsupported.*high|does not support.*high/i);
 assert.match(observed.outputs.find(item=>item.call==='guard-control').output,/unknown agent_type.*factory_guard_unknown_role/i,'test model/Low must pass model validation and reach role validation');
 assert.equal(configHash(),before);
}catch(error){
 failure=error;
}finally{
 const cleanup=[];
 try{connection?.close();}catch(error){cleanup.push(String(error));}
 try{mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));}catch(error){cleanup.push(String(error));}
 try{
  if(native&&processIdentity(native.pid)===ownership.server.identity){native.kill();for(let count=0;count<50&&processIdentity(native.pid)===ownership.server.identity;count++)await delay(50);}
  if(native)assert.notEqual(processIdentity(native.pid),ownership.server.identity,'Owned native guard server must be stopped');
 }catch(error){cleanup.push(String(error));}
 if(cleanup.length)failure=new AggregateError([...(failure?[failure]:[]),...cleanup],'Native guard probe or cleanup failed');
 assert.equal(configHash(),before,'User configuration changed during guard cleanup');
 if(failure){
  writeFileSync(join(root,'failure.json'),JSON.stringify({error:String(failure),cleanup,observed,configurationUnchanged:configHash()===before},null,2));
  console.error(JSON.stringify({root,failed:String(failure)}));process.exitCode=1;
  native?.stdout.destroy();native?.stderr.destroy();native?.unref();
 }else{
  writeFileSync(join(root,'proof-pending-cleanup.json'),JSON.stringify({scope:'Pinned native child preparation; local canned HTTP responses, zero model inference. Unknown agent type prevents all backend child starts, including the unrestricted negative control.',observed,configurationUnchanged:true},null,2));
  console.log(JSON.stringify({root,pendingCleanup:true,modelInferenceCalls:0}));
 }
 clearTimeout(deadline);
}
