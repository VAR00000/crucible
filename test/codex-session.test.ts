import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,win32} from 'node:path';
import {CODEX_NETWORK_PROFILE,admitCodexWorkerViewer,prepareCodexThread,persistCodexThread,validateCodexThreadDirectory} from '../src/agents/codex-session.ts';
import {codexPermissionFingerprint} from '../src/agents/codex-permissions.ts';
import {codexRoleCommand} from '../src/agents/codex-worker.ts';

test('an authenticated worker can proceed while its viewer is still opening',async()=>{
 const binding={cli:'codex' as const,model:testModel.modelId,reasoning:'low'};
 const actual={modelId:binding.model,reasoningEffort:binding.reasoning};
 const viewer=Promise.withResolvers<void>(),failure=Promise.withResolvers<unknown>();
 let started=false;
 await admitCodexWorkerViewer(binding,async()=>actual,choice=>assert.deepEqual(choice,actual),
  ()=>{started=true;return viewer.promise;},failure.resolve);
 assert.ok(started);
 viewer.reject(Error('viewer exited'));
 assert.match(String(await failure.promise),/viewer exited/);
 await assert.rejects(admitCodexWorkerViewer(binding,async()=>({...actual,reasoningEffort:'high'}),
  ()=>assert.fail('Unexpected worker readiness'),()=>assert.fail('Unexpected viewer launch'),()=>{}),/role binding/);
});

test('a normal Codex launch rejects effective permissions broader than its workspace configuration', async () => {
  const connection = { request: async <T>(method: string) => method === 'config/read'
    ? { config: { approval_policy: 'on-request', sandbox_mode: 'read-only' } } as T
    : { thread: { id: 'native-role', cliVersion: '0.166.0' }, model: testModel.modelId, reasoningEffort: 'low',
      approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } } as T };
  await assert.rejects(prepareCodexThread(connection, { binding: { cli: 'codex', model: testModel.modelId, reasoning: 'low' },
    cwd: 'C:/worktree', prompt: 'Metadata only', command: { executable: 'codex.exe', args: [] } }), /qualified permission settings/);
});

test('a resumed Codex launch rejects a changed permission binding before reopening its thread', async () => {
  const config = { approval_policy: 'on-request', sandbox_mode: 'read-only' };
  const connection = { request: async <T>(method: string) => {
    assert.equal(method, 'config/read');
    return { config } as T;
  } };
  await assert.rejects(prepareCodexThread(connection, { binding: { cli: 'codex', model: testModel.modelId, reasoning: 'low' },
    cwd: 'C:/worktree', prompt: 'Metadata only', session: 'retained-role',
    command: { executable: 'codex.exe', args: [], codexPermissions: {
      cwd: 'C:/project', fingerprint: codexPermissionFingerprint({ ...config, approval_policy: 'never' }),
    } } }), /changed since startup qualification/);
});

test('a matching custom profile name cannot authorize an unrestricted normal launch', async () => {
  const connection = { request: async <T>(method: string) => method === 'config/read'
    ? { config: { default_permissions: 'routine' } } as T
    : { thread: { id: 'native-role', cliVersion: '0.166.0' }, model: testModel.modelId, reasoningEffort: 'low',
      approvalPolicy: 'on-request', sandbox: { type: 'dangerFullAccess' }, activePermissionProfile: { id: 'routine' } } as T };
  await assert.rejects(prepareCodexThread(connection, { binding: { cli: 'codex', model: testModel.modelId, reasoning: 'low' },
    cwd: 'C:/worktree', prompt: 'Metadata only', command: { executable: 'codex.exe', args: [] } }), /qualified permission settings/);
});

test('native directory proof rejects a missing/foreign workspace and preserves Windows path equivalence',()=>{
 const windows=process.platform==='win32',repo=windows?'C:\\fixture\\repo':'/fixture/repo';
 validateCodexThreadDirectory(windows?'c:/fixture/repo':'/fixture/repo/',repo);
 assert.throws(()=>validateCodexThreadDirectory(undefined,repo),/directory/);
 assert.throws(()=>validateCodexThreadDirectory(windows?'C:\\foreign':'/foreign',repo),/directory/);
 if(!windows)assert.throws(()=>validateCodexThreadDirectory('/Fixture/Repo',repo),/directory/,'Linux paths are case-sensitive');
});

for(const sticky of [false,true])test(`normal reopening ${sticky?'rejects failed restoration':'restores provider defaults'} after a previous yolo session`,async()=>{
 const calls:{method:string;params:Record<string,unknown>}[]=[];
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  calls.push({method,params});
  if(method==='thread/unsubscribe')return {status:'unsubscribed'} as T;
  const normal=method==='thread/start'||!sticky&&params.approvalPolicy==='on-request';
  return {thread:{id:method==='thread/start'?'ephemeral':'thread',cliVersion:'0.167.0'},model:'gpt-6.1-sol',reasoningEffort:'medium',
   approvalPolicy:normal?'on-request':'never',sandbox:{type:normal?'readOnly':'dangerFullAccess'}} as T;
 }};
 const launch=prepareCodexThread(connection,{binding:{cli:'codex',model:'gpt-6.1-sol',reasoning:'medium'},cwd:'C:/project',prompt:'Assignment',session:'thread'});
 if(sticky)await assert.rejects(launch,/did not restore/);else await launch;
 assert.deepEqual(calls.map(call=>call.method),['thread/resume','thread/start','thread/unsubscribe','thread/resume']);
 assert.equal(calls[1]!.params.ephemeral,true);assert.equal(calls[1]!.params.developerInstructions,undefined);
 assert.equal(calls[3]!.params.approvalPolicy,'on-request');assert.equal(calls[3]!.params.sandbox,'read-only');
});

for(const resumed of [false,true])test(`explicit yolo applies and verifies native policy for ${resumed?'resumed':'fresh'} threads`,async()=>{
 const calls:Record<string,unknown>[]=[];
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{
  calls.push(params);
  return {thread:{id:'thread',cliVersion:'0.167.0'},model:'gpt-6.1-sol',reasoningEffort:'medium',approvalPolicy:'never',sandbox:{type:'dangerFullAccess'}} as T;
 }};
 await prepareCodexThread(connection,{binding:{cli:'codex',model:'gpt-6.1-sol',reasoning:'medium'},cwd:'C:/project',prompt:'Assignment',yolo:true,session:resumed?'thread':undefined});
 assert.equal(calls[0]!.approvalPolicy,'never');assert.equal(calls[0]!.sandbox,'danger-full-access');
 await assert.rejects(prepareCodexThread({request:async<T>()=>({thread:{id:'thread',cliVersion:'0.167.0'},model:'gpt-6.1-sol',reasoningEffort:'medium',approvalPolicy:'on-request',sandbox:{type:'workspaceWrite'}} as T)},
  {binding:{cli:'codex',model:'gpt-6.1-sol',reasoning:'medium'},cwd:'C:/project',prompt:'Assignment',yolo:true}),/requested yolo policy/);
});

test('authorized fresh workers select an allowed workspace profile without changing approval policy',async t=>{
 const cwd=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-codex-permissions-')));
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 execFileSync('git',['init','-b','main'],{cwd,windowsHide:true,stdio:'ignore'});
 const calls:{method:string;params:Record<string,any>}[]=[];
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  calls.push({method,params});
  if(method==='config/read')return {config:{sandbox_mode:null,default_permissions:null},origins:{}} as T;
  if(method==='permissionProfile/list')return {data:[{id:':workspace',allowed:true}],nextCursor:null} as T;
  return {thread:{id:'thread',cliVersion:'0.167.0'},model:testModel.modelId,reasoningEffort:'low',approvalPolicy:'on-request',activePermissionProfile:{id:':workspace'},sandbox:{type:'workspaceWrite'}} as T;
 }};
 await prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd,prompt:'Delegated coding and checks.',workspace:true});
 const launch=calls.find(call=>call.method==='thread/start')!;
 assert.equal(launch.params.permissions,':workspace');
 // Codex keys trust by canonical path and lower-cases it only on Windows.
 assert.deepEqual(launch.params.config.projects,{[process.platform==='win32'?win32.resolve(cwd).toLowerCase():cwd]:{trust_level:'trusted'}});
 for(const key of ['approvalPolicy','approvalsReviewer','sandbox','baseInstructions'])assert.equal(Object.hasOwn(launch.params,key),false);
 assert.equal(calls.filter(call=>call.method==='config/read').length,1);
});

for(const override of [false,true])test(`an external worker worktree preserves source trust${override?' despite Git environment overrides':''}`,async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-trust-')),repo=join(root,'repo'),workspace=join(root,'worker');mkdirSync(repo);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,windowsHide:true,stdio:'ignore'});
 git('init','-b','main');writeFileSync(join(repo,'README.md'),'baseline');git('add','.');
 git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','baseline');
 git('worktree','add','-b','worker',workspace);
 const foreign=join(root,'foreign');mkdirSync(foreign);execFileSync('git',['init','-b','main'],{cwd:foreign,windowsHide:true,stdio:'ignore'});
 let launch:Record<string,any>|undefined;
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  if(method==='config/read')return {config:{projects:{[repo]:{trust_level:'untrusted'}}},origins:{}} as T;
  if(method==='permissionProfile/list')return {data:[{id:':workspace',allowed:true}]} as T;
  launch=params;return {thread:{id:'thread',cliVersion:'0.167.0'},model:testModel.modelId,reasoningEffort:'low'} as T;
 }};
 const previous=process.env.GIT_DIR;
 try{
  if(override)process.env.GIT_DIR=join(foreign,'.git');
  await prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd:workspace,prompt:'Assigned coding.',workspace:true});
 }finally{if(previous===undefined)delete process.env.GIT_DIR;else process.env.GIT_DIR=previous;}
 assert.ok(launch);assert.equal(Object.hasOwn(launch,'permissions'),false);assert.deepEqual(launch.config,{model_reasoning_effort:'low'});
});

for(const policy of ['sandbox','profile','untrusted','extended-path','resumed','denied'])test(`delegated workspace selection preserves native ${policy} restrictions`,
 {skip:policy==='extended-path'&&process.platform!=='win32'&&'Extended-length \\\\?\\ paths exist only on Windows'},async()=>{
 let launch:Record<string,any>|undefined;
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  if(method==='config/read')return {config:{sandbox_mode:policy==='sandbox'?'read-only':null,
   default_permissions:policy==='profile'?':read-only':null,
   projects:policy==='untrusted'?{'C:/Project':{trust_level:'untrusted'}}:policy==='extended-path'?{'\\\\?\\C:\\Project':{trust_level:'untrusted'}}:{}},origins:{}} as T;
  if(method==='permissionProfile/list')return {data:[{id:':workspace',allowed:policy!=='denied'}]} as T;
  launch=params;return {thread:{id:'thread',cliVersion:'0.167.0'},model:testModel.modelId,reasoningEffort:'low'} as T;
 }};
 await prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd:'C:/Project/worker',prompt:'Assigned work.',workspace:true,...(policy==='resumed'?{session:'thread'}:{})});
 assert.ok(launch);assert.equal(Object.hasOwn(launch,'permissions'),false);
 assert.deepEqual(launch.config,{model_reasoning_effort:'low'});
});

for(const resumed of [false,true])test(`native ${resumed?'resumed':'fresh'} role persistence keeps only a machine checkpoint, without duplicating the assignment`,async()=>{
 const calls:{method:string;params:Record<string,any>}[]=[];
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{calls.push({method,params});return {} as T;}};
 await persistCodexThread(connection,{id:'invocation',prompt:'Current confidential assignment text.',assignmentAtTurn:true,...(resumed?{session:'thread'}:{})},'thread');
 assert.equal(calls.length,1);assert.equal(calls[0]!.method,'thread/inject_items');assert.equal(calls[0]!.params.threadId,'thread');
 const text=calls[0]!.params.items[0].content[0].text;
 assert.doesNotMatch(text,/Current confidential assignment text/);assert.match(text,/machine context, not a human request/);
 assert.match(text,/"invocation":"invocation"/);assert.match(text,/"guidanceSha256":"[a-f0-9]{64}"/);
});

test('foreground resume preserves its complete handoff until native application refresh is qualified',async()=>{
 let text:unknown;
 const connection={request:async<T>(_method:string,params:Record<string,any>):Promise<T>=>{text=params.items[0].content[0].text;return {} as T;}};
 await persistCodexThread(connection,{id:'foreground',session:'thread',prompt:'Current foreground factory instructions.'},'thread');
 assert.equal(text,'Current foreground factory instructions.');
});

for(const resumed of [false,true])test(`native ${resumed?'resumed':'fresh'} Codex context receives the complete current factory instructions`,async()=>{
 const calls:{method:string;params:Record<string,unknown>}[]=[];
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  calls.push({method,params});
  return {thread:{id:'native-thread',cliVersion:'0.167.0',path:'C:/native/thread.jsonl'},model:testModel.modelId,reasoningEffort:'low'} as T;
 }};
 const prepared=await prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd:'C:/project',
  prompt:'Current factory assignment: preserve dirty edits and verify the exact candidate.',...(resumed?{session:'native-thread'}:{})});
 assert.equal(prepared.thread.id,'native-thread');assert.equal(calls.length,1);
 assert.equal(calls[0]!.method,resumed?'thread/resume':'thread/start');
 assert.equal(calls[0]!.params.developerInstructions,'Current factory assignment: preserve dirty edits and verify the exact candidate.');
 assert.equal(calls[0]!.params.cwd,'C:/project');
 for(const key of ['approvalPolicy','approvalsReviewer','permissions','sandbox','baseInstructions'])
  assert.equal(Object.hasOwn(calls[0]!.params,key),false,`Factory guidance cannot replace native ${key}`);
});

for(const fault of ['version','model','effort','session','uncertain'])test(`native instruction setup rejects ${fault} without another request`,async()=>{
 let attempts=0;
 const connection={request:async<T>():Promise<T>=>{
  attempts++;if(fault==='uncertain')throw Error('Uncertain native startup acknowledgment');
  return {thread:{id:fault==='session'?'foreign':'native-thread',cliVersion:fault==='version'?'unsupported':'0.167.0'},
   model:fault==='model'?'another-model':testModel.modelId,reasoningEffort:fault==='effort'?'high':'low'} as T;
 }};
 await assert.rejects(prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd:'C:/project',
  prompt:'Current assigned instructions.',session:'native-thread'}),/binding|identity|acknowledgment/);
 assert.equal(attempts,1);
});

test('a sandboxed worker with project network hosts gets the workspace profile plus exactly those domains',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-codex-network-'));
 try{
  execFileSync('git',['init','-b','main'],{cwd,windowsHide:true,stdio:'ignore'});
  const calls:{method:string;params:Record<string,any>}[]=[];
  const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
   calls.push({method,params});
   if(method==='config/read')return {config:{sandbox_mode:null,default_permissions:null},origins:{}} as T;
   if(method==='permissionProfile/list')return {data:[{id:':workspace',allowed:true}],nextCursor:null} as T;
   return {thread:{id:'thread',cliVersion:'0.172.0'},model:testModel.modelId,reasoningEffort:'low',approvalPolicy:'on-request',
    activePermissionProfile:{id:CODEX_NETWORK_PROFILE,extends:':workspace'},sandbox:{type:'workspaceWrite',networkAccess:true}} as T;
  }};
  await prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd,prompt:'Install dependencies.',workspace:true,
   command:{executable:'codex.exe',args:[],network:['pypi.org','files.pythonhosted.org']}});
  const launch=calls.find(call=>call.method==='thread/start')!;
  assert.equal(launch.params.permissions,CODEX_NETWORK_PROFILE);
  assert.deepEqual(launch.params.config.features,{network_proxy:true});
  assert.deepEqual(launch.params.config.permissions[CODEX_NETWORK_PROFILE],{extends:':workspace',network:{enabled:true,domains:{'pypi.org':'allow','files.pythonhosted.org':'allow'}}});
  // Through the worker's real adapter: the captured hosts reach the session.
  calls.length=0;
  const invocation={id:'i',directory:cwd,cwd,executable:'codex.exe',args:[],backend:{cli:'codex' as const,model:testModel.modelId,reasoning:'low'},
   backendCommand:{executable:'codex.exe',args:[],network:['pypi.org'],approvalWaitMinutes:5}};
  const adapted=codexRoleCommand(invocation);
  assert.deepEqual([adapted.network,adapted.approvalWaitMinutes],[['pypi.org'],5]);
  await prepareCodexThread(connection,{binding:invocation.backend,cwd,prompt:'Install dependencies.',workspace:true,command:adapted});
  assert.equal(calls.find(call=>call.method==='thread/start')?.params.permissions,CODEX_NETWORK_PROFILE);
  calls.length=0;
  const elevated={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
   calls.push({method,params});
   if(method==='config/read')return {config:{sandbox_mode:null,default_permissions:null},origins:{}} as T;
   return {thread:{id:'thread',cliVersion:'0.172.0'},model:testModel.modelId,reasoningEffort:'low',approvalPolicy:'never',sandbox:{type:'dangerFullAccess'}} as T;
  }};
  await prepareCodexThread(elevated,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd,prompt:'Install dependencies.',workspace:true,yolo:true,
   command:{executable:'codex.exe',args:['--yolo'],network:['pypi.org']}});
  const start=calls.find(call=>call.method==='thread/start');
  assert.ok(start,'the elevated thread started');
  assert.equal(start.params.permissions,undefined,'yolo needs no network profile');assert.equal(start.params.sandbox,'danger-full-access');
 }finally{rmSync(cwd,{recursive:true,force:true});}
});
