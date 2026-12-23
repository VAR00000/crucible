import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {inspectCopilotCatalog} from '../src/agents/copilot-catalog.ts';
import {processIdentity} from '../src/platform/process-identity.ts';

const windows=process.platform==='win32';
/** Where the CLI unpacks its SDK: LOCALAPPDATA on Windows, the XDG cache directory on Linux. */
function installedSdk(root:string){
 if(windows)return join(root,'copilot/pkg','win32-'+process.arch,'9.9.9/copilot-sdk');
 for(const name of ['COPILOT_PKG_CACHE_HOME','COPILOT_CACHE_HOME','COPILOT_HOME'])delete process.env[name];
 process.env.XDG_CACHE_HOME=join(root,'cache');
 return join(root,'cache/copilot/pkg','linux-'+process.arch,'9.9.9/copilot-sdk');
}

test('installed Copilot SDK catalog metadata establishes readiness without creating model sessions',async()=>{
 const localAppData=mkdtempSync(join(tmpdir(),'hf-copilot-catalog-')),script=join(localAppData,'cli.mjs');
 const sdk=installedSdk(localAppData),log=join(localAppData,'calls.jsonl');
 mkdirSync(sdk,{recursive:true});
 writeFileSync(script,"console.log('GitHub Copilot CLI 9.9.9.');");
 writeFileSync(join(sdk,'package.json'),'{"type":"module"}');
 writeFileSync(join(sdk,'index.js'),`
  import {appendFileSync} from 'node:fs';
  const record=name=>appendFileSync(${JSON.stringify(log)},name+'\\n');
  export class CopilotClient {
   async start(){record('start');}
   async getAuthStatus(){record('auth');return {isAuthenticated:true,login:'private-account'};}
   async listModels(){record('models');return [
    {id:'enabled-model',supportedReasoningEfforts:['low','max'],policy:{state:'enabled'}},
    {id:'disabled-model',supportedReasoningEfforts:['low'],policy:{state:'disabled'}}
   ];}
   async createSession(){throw Error('Model inference is forbidden during preflight');}
   async stop(){record('stop');return [];}
   async forceStop(){record('forceStop');}
  }
 `);
 const catalog=await inspectCopilotCatalog({executable:process.execPath,args:[script]},localAppData);
 assert.deepEqual(catalog,{cli:'copilot',version:'9.9.9',authenticated:true,models:[
  {id:'enabled-model',reasoning:['low','max'],enabled:true},{id:'disabled-model',reasoning:['low'],enabled:false}
 ]});
 assert.deepEqual(readFileSync(log,'utf8').trim().split('\n'),['start','auth','models','stop']);
 assert.equal(JSON.stringify(catalog).includes('private-account'),false);
});

test('oversized worker output is reported as a response limit rather than a timeout',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-large-')),script=join(root,'cli.mjs');
 const sdk=installedSdk(root);
 mkdirSync(sdk,{recursive:true});writeFileSync(script,"console.log('GitHub Copilot CLI 9.9.9.');");
 writeFileSync(join(sdk,'package.json'),'{"type":"module"}');
 writeFileSync(join(sdk,'index.js'),`
  export class CopilotClient {
   async start(){}
   async getAuthStatus(){return {isAuthenticated:true};}
   async listModels(){return Array.from({length:5000},(_,index)=>({id:String(index)+'x'.repeat(500),supportedReasoningEfforts:['low']}));}
   async stop(){return [];}
   async forceStop(){}
  }
 `);
 await assert.rejects(inspectCopilotCatalog({executable:process.execPath,args:[script]},root),/exceeds.*(limit|buffer)|too large/i);
});

test('a timed-out delayed SDK startup cannot continue into auth or leave a native child',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-late-')),script=join(root,'cli.mjs');
 const sdk=installedSdk(root),log=join(root,'calls.txt'),pidFile=join(root,'startup-child.json');
 mkdirSync(sdk,{recursive:true});writeFileSync(script,"console.log('GitHub Copilot CLI 9.9.9.');");
 writeFileSync(join(sdk,'package.json'),'{"type":"module"}');
 writeFileSync(join(sdk,'index.js'),`
  import {spawn} from 'node:child_process';
  import {appendFileSync,writeFileSync} from 'node:fs';
  import {setTimeout} from 'node:timers/promises';
  import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
  export class CopilotClient {
   async start(){
    this.child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
    writeFileSync(${JSON.stringify(pidFile)},JSON.stringify({pid:this.child.pid,identity:processIdentity(this.child.pid)}));
    await setTimeout(30000);
   }
   async getAuthStatus(){appendFileSync(${JSON.stringify(log)},'auth\\n');return {isAuthenticated:true};}
   async listModels(){return [];}
   async stop(){this.child?.kill();return [];}
   async forceStop(){this.child?.kill();}
  }
 `);
 try{
  await assert.rejects(inspectCopilotCatalog({executable:process.execPath,args:[script]},root,10000),/timed out/i);
  assert.ok(existsSync(pidFile),'The deadline must interrupt SDK startup after its child starts');
  const retained=JSON.parse(readFileSync(pidFile,'utf8'));
  assert.ok(retained.identity,'The SDK must record the identity of its running child');
  assert.equal(existsSync(log),false,'Timed-out startup must not continue querying account data');
  assert.notEqual(processIdentity(retained.pid),retained.identity,'The provider child must already be stopped');
 }finally{
  if(existsSync(pidFile)){
   const retained=JSON.parse(readFileSync(pidFile,'utf8'));
   if(retained.identity&&processIdentity(retained.pid)===retained.identity)process.kill(retained.pid);
  }
 }
});

test('the Copilot SDK is found in each directory the Linux CLI unpacks into',{skip:windows&&'Windows has the one LOCALAPPDATA directory'},async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-cache-')),script=join(root,'cli.mjs'),home=join(root,'home');
 const names=['HOME','XDG_CACHE_HOME','COPILOT_PKG_CACHE_HOME','COPILOT_CACHE_HOME','COPILOT_HOME'],previous=names.map(name=>process.env[name]);
 t.after(()=>names.forEach((name,index)=>{if(previous[index]===undefined)delete process.env[name];else process.env[name]=previous[index];}));
 writeFileSync(script,"console.log('GitHub Copilot CLI 9.9.9.');");
 const places:[string|undefined,string][]=[
  ['COPILOT_PKG_CACHE_HOME','pkg/linux-'+process.arch],['COPILOT_CACHE_HOME','pkg/linux-'+process.arch],
  [undefined,'.cache/copilot/pkg/linux-'+process.arch],['COPILOT_HOME','pkg/universal'],[undefined,'.copilot/pkg/universal'],
 ];
 for(const [index,[variable,path]] of places.entries()){
  for(const name of names.slice(1))delete process.env[name];
  process.env.HOME=join(home,String(index));
  const base=variable?join(root,variable):process.env.HOME,sdk=join(base,path,'9.9.9/copilot-sdk');
  if(variable)process.env[variable]=base;
  mkdirSync(sdk,{recursive:true});
  writeFileSync(join(sdk,'package.json'),'{"type":"module"}');
  writeFileSync(join(sdk,'index.js'),`export class CopilotClient {
   async start(){} async getAuthStatus(){return {isAuthenticated:false};} async stop(){return [];} async forceStop(){} }`);
  assert.equal((await inspectCopilotCatalog({executable:process.execPath,args:[script]},join(root,'data'))).version,'9.9.9',path);
 }
});
