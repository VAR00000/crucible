import './require-harness.ts';
import {strict as assert} from 'node:assert';
import {spawn} from 'node:child_process';
import {appendFileSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryProjectId,codebaseMemoryProviderArgs} from '../src/memory/codebase-memory.ts';
import {codebaseMemoryHookUsagePath,readCodebaseMemoryLifecycle,readCodebaseMemoryUsage} from '../src/memory/codebase-memory-usage.ts';

// Each request leg fits on its own. Together they exceed the query budget,
// with seven seconds for recovery before the replacement must receive the retry.
const deadlineMs=15_000, requestLegMs=8_000;
const fake = `
import {createInterface} from 'node:readline';
import {appendFileSync,existsSync} from 'node:fs';
const [marker, mode] = process.argv.slice(2);
const restarted = existsSync(marker);
appendFileSync(marker, 'spawn\\n');
const answer = (id, result) => console.log(JSON.stringify({jsonrpc:'2.0', id, result}));
for await (const {id, method, params} of (async function* () {
 for await (const line of createInterface({input:process.stdin})) yield JSON.parse(line);
})()) {
 if (id === undefined) {
  appendFileSync(marker+'.notifications', method+'\\n');
  continue;
 }
 if (method === 'initialize') answer(id, {protocolVersion:'2024-11-05', capabilities:{tools:{},prompts:{}}, serverInfo:{name:'fake',version:'1'}});
 if (method === 'prompts/list') answer(id, {prompts:[{name:'fixture'}],nextCursor:'next'});
 if (method === 'prompts/get') answer(id, {messages:[{role:'user',content:{type:'text',text:params.name}}]});
 if (method === 'resources/list') answer(id, {resources:[]});
 if (method === 'fixture/echo') answer(id, params);
 if (method === 'fixture/error') console.log(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32602,message:'bad fixture input',data:{field:'name'}}}));
 if (method === 'tools/list') answer(id, {tools:[{name:'search_graph',inputSchema:{type:'object'}},{name:'delete_project'}]});
 if (method !== 'tools/call') continue;
 if (params.name === 'index_status') {
  appendFileSync(marker, 'index_status\\n');
  if (mode === 'failed') { console.error('restart failed'); process.exit(24); }
  answer(id,{content:[{type:'text',text:'indexed: '+(mode==='missing'?'other worktree':process.cwd())}]});
  continue;
 }
 if (params.arguments.name_pattern === 'slow') continue;
 if (mode === 'deadline' && params.arguments.name_pattern === 'delayed-crash') {
  appendFileSync(marker, restarted ? 'retry\\n' : 'first request\\n');
  if (!restarted) setTimeout(() => process.exit(23),${requestLegMs});
  else setTimeout(() => answer(id,{content:[{type:'text',text:'retried'}]}),${requestLegMs}).unref();
  continue;
 }
 if (!restarted && params.arguments.name_pattern === 'crash') { console.error('fake server crash'); process.exit(23); }
 answer(id,{content:[{type:'text',text:params.arguments.name_pattern === 'show-project'
  ? params.arguments.project : params.arguments.name_pattern}]});
}
`;

async function exercise(mode:string,verify:(fixture:{
 request:(method:string,params?:object,expectedError?:object)=>Promise<any>;
 notify:(method:string,params?:object)=>void;
 call:(pattern:string)=>Promise<any>; read:(name:string)=>string;
 notices:object[]; root:string; initialization:any;
})=>Promise<void>,guardMode?:'observe'|'enforce'){
 const root=mkdtempSync(join(tmpdir(),'cbm-lifecycle-')),server=join(root,'fake.mjs'),marker=join(root,'spawns');
 writeFileSync(server,fake);
 if(mode==='previously-unavailable')writeFileSync(join(root,'codebase-memory-lifecycle.jsonl'),
  ['restart','unavailable','unavailability-reported'].map(event=>JSON.stringify({event,at:1})).join('\n')+'\n');
 const proxy=new URL('../src/codebase-memory-mcp.ts',import.meta.url).href;
 const options={executable:process.execPath,args:[server,marker,mode],workspace:root,directory:root,
  queryTimeoutMs:mode==='deadline'?deadlineMs:3_000};
 const args=['timeout','deadline'].includes(mode)?['--input-type=module','-e',
  `import {serveCodebaseMemory} from ${JSON.stringify(proxy)}; serveCodebaseMemory(${JSON.stringify(options)});`]:
  [fileURLToPath(proxy),options.executable,options.workspace,options.directory,...options.args];
 const child=spawn(process.execPath,args,
  {cwd:root,stdio:['pipe','pipe','pipe'],windowsHide:true,
   ...(guardMode?{env:{...process.env,CRUCIBLE_READ_GUARD:guardMode}}:{})});
 const closed=once(child,'close');
 let stderr='',sequence=0;
 child.stderr.setEncoding('utf8').on('data',data=>{stderr+=data;});
 child.stdin.on('error',()=>{});
 const pending=new Map<number,(value:any)=>void>(),notices:object[]=[];
 createInterface({input:child.stdout}).on('line',line=>{
  const message=JSON.parse(line);
  if(message.id===undefined)notices.push(message);
  else pending.get(message.id)?.(message);
 });
 const request=async(method:string,params?:object,expectedError?:object)=>{
  const id=++sequence;
  const response=new Promise<any>(resolve=>{pending.set(id,resolve);});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  try{
   const message=await Promise.race([response,closed.then(()=>{throw Error(stderr||'Proxy exited');})]);
   assert.deepEqual(message.error,expectedError);
   return message.result;
  }finally{pending.delete(id);}
 };
 const notify=(method:string,params?:object)=>{
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n');
 };
 try{
  const initialization=await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'test',version:'1'}});
  notify('notifications/initialized');
  const list=await request('tools/list');
  assert.deepEqual(list.tools.map((tool:{name:string})=>tool.name),mode==='previously-unavailable'?[]:['search_graph']);
  const call=(pattern:string)=>request('tools/call',{name:'search_graph',
   arguments:{project:codebaseMemoryProjectId(root),name_pattern:pattern}});
  await verify({request,notify,call,notices,root,initialization,read:name=>readFileSync(join(root,name),'utf8')});
 }finally{
  child.stdin.end();
  const cleanup=setTimeout(()=>child.kill(),3_000);
  try{await closed;}finally{clearTimeout(cleanup);rmSync(root,{recursive:true,force:true});}
 }
}

test('both guard modes fill an omitted graph project from the worker binding',async()=>{
 for(const mode of ['observe','enforce'] as const)await exercise('recovered',async({request,root})=>{
  const result=await request('tools/call',{name:'search_graph',arguments:{name_pattern:'show-project'}});
  assert.equal(result.content[0].text,codebaseMemoryProjectId(root));
 },mode);
});

test('both guard modes replace a foreign graph project and record the completed call',async()=>{
 for(const mode of ['observe','enforce'] as const)await exercise('recovered',async({request,root})=>{
  const result=await request('tools/call',{name:'search_graph',arguments:{name_pattern:'show-project',project:'foreign'}});
  assert.equal(result.content[0].text,codebaseMemoryProjectId(root));
  assert.equal(readCodebaseMemoryUsage(root,root).graphCompleted,1);
 },mode);
});

test('a refused tool call names the allowed tools',async()=>{
 await exercise('recovered',async({request,root})=>{
  const result=await request('tools/call',{name:'delete_project',arguments:{project:codebaseMemoryProjectId(root)}});
  assert.equal(result.isError,true);
  assert.equal(result.content[0].text,'Codebase Memory tool delete_project is not available here. Available: '+
   'index_status, check_index_coverage, search_graph, trace_path, get_code_snippet, get_architecture, search_code.');
 });
});

test('only protocol notifications reach upstream without a request id',async()=>{
 await exercise('recovered',async({notify,request,read})=>{
  notify('tools/call',{name:'delete_project',arguments:{project:'foreign'}});
  await request('tools/list');
  assert.equal(read('spawns.notifications'),'notifications/initialized\n');
 });
});

test('one restart rechecks the index and retries calls after an upstream exit',{timeout:10_000},async()=>{
 await exercise('recovered',async({call,read})=>{
  assert.equal((await call('before')).content[0].text,'before');
  const results=await Promise.all([call('crash'),call('crash')]);
  assert.deepEqual(results.map(result=>result.content[0].text),['crash','crash']);
  assert.equal((await call('after')).content[0].text,'after');
  assert.equal(read('spawns'),'spawn\nspawn\nindex_status\n');
  assert.match(read('codebase-memory-stderr.log'),/fake server crash/);
  assert.match(read('codebase-memory-lifecycle.jsonl'),/"code":23,"signal":null/);
 });
});

test('failed restart withdraws the tools and reports one clear warning',{timeout:10_000},async()=>{
 await exercise('failed',async({call,request,read,notices})=>{
  const failures=await Promise.all([call('crash'),call('crash')]);
  for(const failure of [...failures,await call('later')]){
   assert.equal(failure.isError,true);
   assert.match(failure.content[0].text,/index is unavailable for this session/i);
  }
  assert.deepEqual((await request('tools/list')).tools,[]);
  assert.equal(notices.filter((entry:any)=>entry.method==='notifications/tools/list_changed').length,1);
  assert.equal(read('spawns'),'spawn\nspawn\nindex_status\n');
  assert.match(read('codebase-memory-stderr.log'),/restart failed/);
 });
});

test('a responsive replacement must confirm the same worktree index',{timeout:10_000},async()=>{
 await exercise('missing',async({call,request,read})=>{
  assert.match((await call('crash')).content[0].text,/index is unavailable for this session/i);
  assert.deepEqual((await request('tools/list')).tools,[]);
  assert.equal(read('spawns'),'spawn\nspawn\nindex_status\n');
 });
});

test('a provider relaunch keeps a previously reported unavailability for the invocation',{timeout:10_000},async()=>{
 await exercise('previously-unavailable',async({call,read})=>{
  assert.equal((await call('later')).isError,true);
  assert.throws(()=>read('spawns'),{code:'ENOENT'});
 });
});

test('one query deadline includes the first request, recovery and retry',{timeout:35_000},async()=>{
 await exercise('deadline',async({call,read})=>{
  const result=await call('delayed-crash');
  assert.equal(result.isError,true);
  assert.match(result.content[0].text,/timed out/i);
  assert.equal(read('spawns'),'spawn\nfirst request\nspawn\nindex_status\nretry\n');
  assert.equal((await call('after')).content[0].text,'after');
 });
});

test('healthy non-tool methods and their error data pass through the proxy',{timeout:10_000},async()=>{
 await exercise('recovered',async({request,initialization})=>{
  assert.deepEqual(await request('prompts/list'),{prompts:[{name:'fixture'}],nextCursor:'next'});
  assert.deepEqual(await request('prompts/get',{name:'fixture'}),{messages:[{role:'user',content:{type:'text',text:'fixture'}}]});
  assert.deepEqual(await request('resources/list'),{resources:[]});
  assert.deepEqual(await request('fixture/echo',{value:[1,2]}),{value:[1,2]});
  await request('fixture/error',{}, {code:-32602,message:'bad fixture input',data:{field:'name'}});
  assert.deepEqual(initialization.capabilities.prompts,{});
 });
});

test('a query timeout returns a tool error and leaves the transport usable',{timeout:10_000},async()=>{
 await exercise('timeout',async({call,read,root})=>{
  const shellRead=(at:number)=>appendFileSync(codebaseMemoryHookUsagePath(root),JSON.stringify({kind:'shellReads',at})+'\n');
  const timedOut=await call('slow');
  assert.equal(timedOut.isError,true);
  assert.match(timedOut.content[0].text,/timed out/i);
  const failure=readCodebaseMemoryLifecycle(root)?.find(event=>event.event==='call-failed');
  assert.ok(failure);
  shellRead(failure.at);
  // Place the next graph completion after the failed call on the persisted clock.
  do{await new Promise(resolve=>setTimeout(resolve,1));}while(Date.now()<=failure.at);
  assert.equal((await call('after')).content[0].text,'after');
  const completion=readCodebaseMemoryLifecycle(root)?.find(event=>event.event==='call-completed');
  assert.ok(completion);
  shellRead(completion.at);
  assert.deepEqual(readCodebaseMemoryUsage(root,root),{graphCalls:0,shellReads:2,nativeReads:0,graphToShellRatio:0,
   graphCompleted:1,graphFailed:1,graphRestarts:0,shellFallbackReads:1});
  assert.equal(read('spawns'),'spawn\n');
 });
});

test('role launches keep each provider on the same invocation-bound proxy',()=>{
 const workspace=join(tmpdir(),'example worktree'),directory=join(tmpdir(),'example invocation');
 const executable=join(tmpdir(),'example-codebase-memory.exe');
 const codex=codebaseMemoryProviderArgs('codex',workspace,executable,true,process.env,directory);
 const claude=JSON.parse(codebaseMemoryProviderArgs('claude',workspace,executable,true,process.env,directory)[1]!)
  .mcpServers[CODEBASE_MEMORY_SERVER];
 const copilot=JSON.parse(codebaseMemoryProviderArgs('copilot',workspace,executable,true,process.env,directory)[0]!.split('=').slice(1).join('='))
  .mcpServers[CODEBASE_MEMORY_SERVER];
 assert.ok(codex.includes(`mcp_servers.${CODEBASE_MEMORY_SERVER}.command=${JSON.stringify(process.execPath)}`));
 assert.ok(codex.includes(`mcp_servers.${CODEBASE_MEMORY_SERVER}.tool_timeout_sec=60`));
 const prefix=`mcp_servers.${CODEBASE_MEMORY_SERVER}.args=`;
 const args=JSON.parse(codex.find(arg=>arg.startsWith(prefix))!.slice(prefix.length));
 assert.match(args[0],/codebase-memory-mcp\.ts$/);
 assert.deepEqual(args.slice(1),[executable,workspace,directory]);
 assert.equal(claude.command,process.execPath);
 assert.deepEqual(claude.args,[...args,'--tool-profile=analysis']);
 assert.equal(copilot.command,process.execPath);
 assert.deepEqual(copilot.args,args);
});
