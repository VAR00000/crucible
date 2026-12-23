import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {WebSocketServer} from 'ws';
import {codexBudgetHeld,connectCodex} from '../src/agents/codex-connection.ts';
import {codexForegroundCost,codexForegroundSessionCost,proxyCodexForeground} from '../src/agents/codex-foreground-cost.ts';
import {foregroundCodexUsage,foregroundHasCostLimits,invocationSpendReport,requestCostRecheck} from '../src/runtime/invocation-cost.ts';
import {costLedgerFile} from '../src/checks/cost-budget.ts';
import {FactoryStore} from '../src/store.ts';

test('foreground Codex meters its acknowledged turn and refuses another at the budget limit',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-cost-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const projectFile=join(root,'crucible.json');
 writeFileSync(projectFile,JSON.stringify({costBudgets:{goal:{tokens:10}}}));
 const previous=process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY,config=process.env.CRUCIBLE_CONFIG;
 process.env.CRUCIBLE_CONFIG=join(root,'global.json');
 process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=root;
 t.after(()=>{
  if(previous===undefined)delete process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
  else process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=previous;
  if(config===undefined)delete process.env.CRUCIBLE_CONFIG;
  else process.env.CRUCIBLE_CONFIG=config;
  store.close();rmSync(root,{recursive:true,force:true});
 });
 store.registerProject({id:'sample',repo:root,target:'main',checks:[],configFile:projectFile});
 const intake=store.createNativeIntake('sample',{session:'thread'});
 assert.equal(foregroundHasCostLimits(store.project('sample'),intake),true);
 const cost=codexForegroundCost((_params,busy)=>foregroundCodexUsage(store,intake,testModel.modelId,'low',busy));
 const upstream=new WebSocketServer({host:'127.0.0.1',port:0});
 await once(upstream,'listening');
 t.after(()=>upstream.close());
 const address=upstream.address() as AddressInfo;
 const token='fixture-capability',relay=await proxyCodexForeground('ws://127.0.0.1:'+address.port,token,cost);
 t.after(()=>relay.close());
 let launches=0;
 upstream.on('connection',client=>client.on('message',raw=>{
  const {id,method}=JSON.parse(raw.toString());
  if(method==='initialize'){client.send(JSON.stringify({id,result:{userAgent:'fixture'}}));return;}
  if(method==='initialized')return;
  launches++;
  const turn={id:'turn-'+launches};
  const usage={inputTokens:8,outputTokens:2,cachedInputTokens:1};
  const notify=(method:string,params:unknown)=>client.send(JSON.stringify({method,params}));
  notify('turn/started',{threadId:'thread',turn});
  notify('thread/tokenUsage/updated',{threadId:'thread',turnId:turn.id,tokenUsage:{last:usage,
   total:{inputTokens:100+8*launches,outputTokens:20+2*launches,cachedInputTokens:10+launches}}});
  notify('turn/completed',{threadId:'thread',turn});
  client.send(JSON.stringify({id,result:{turn}}));
 }));
 const rpc=await connectCodex({endpoint:relay.endpoint,token});
 t.after(()=>rpc.close());
 await rpc.request('turn/start',{threadId:'thread',clientUserMessageId:'prompt'});
 assert.equal(invocationSpendReport(root,store).goals[0]?.spend.tokens,10);
 for(const method of ['turn/start','thread/queue/add'])
  await assert.rejects(rpc.request(method,{threadId:'thread'}),{code:codexBudgetHeld});
 writeFileSync(projectFile,JSON.stringify({costBudgets:{goal:{tokens:20}}}));
 await assert.rejects(rpc.request('turn/start',{threadId:'thread'}),{code:codexBudgetHeld});
 assert.equal(launches,1);
 assert.equal(requestCostRecheck(store,intake.id).length,1);
 await rpc.request('turn/start',{threadId:'thread'});
 assert.equal(launches,2);
 assert.equal(invocationSpendReport(root,store).goals[0]?.spend.tokens,20);
 assert.deepEqual(invocationSpendReport(root,store).goals[0]?.holds,[]);
});

test('unbudgeted Codex uses direct notifications and records only after completion',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-direct-cost-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const config=process.env.CRUCIBLE_CONFIG,previous=process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;
 process.env.CRUCIBLE_CONFIG=join(root,'global.json');
 process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=root;
 t.after(()=>{
  if(config===undefined)delete process.env.CRUCIBLE_CONFIG;else process.env.CRUCIBLE_CONFIG=config;
  if(previous===undefined)delete process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY;else process.env.CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY=previous;
  store.close();rmSync(root,{recursive:true,force:true});
 });
 const project={id:'sample',repo:root,target:'main',checks:[]};
 store.registerProject(project);
 const intake=store.createNativeIntake('sample',{session:'thread'});
 const tracking=codexForegroundSessionCost(foregroundHasCostLimits(project,intake),
  (_params,busy)=>foregroundCodexUsage(store,intake,testModel.modelId,'low',busy,true),()=> 'thread');
 assert.equal(tracking.foregroundCost,undefined,'the app server endpoint is used directly');
 assert.ok(tracking.notification);
 const turn={id:'fixture-turn'},threadId='thread';
 tracking.notification({method:'turn/started',params:{threadId,turn}});
 tracking.notification({method:'thread/tokenUsage/updated',params:{threadId,turnId:turn.id,tokenUsage:{
  last:{inputTokens:8,outputTokens:2,cachedInputTokens:1},total:{inputTokens:108,outputTokens:22,cachedInputTokens:11}}}});
 assert.equal(existsSync(costLedgerFile(root)),false);
 tracking.notification({method:'turn/completed',params:{threadId,turn}});
 assert.equal(existsSync(costLedgerFile(root)),false,'completion does not wait for SQLite');
 await new Promise<void>(resolve=>setImmediate(resolve));
 assert.equal(invocationSpendReport(root,store).goals[0]?.spend.tokens,10);
});
