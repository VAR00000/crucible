import {testModel} from '../../src/install/test-model.ts';
// Controlled transport fault at the real native checkpoint boundary. No model turn.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,existsSync} from 'node:fs';
import {join,resolve,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {connectCodex} from '../../src/agents/codex-connection.ts';
import {prepareCodexThread,persistCodexThread,validateCodexThreadDirectory} from '../../src/agents/codex-session.ts';
import {readCodexHooks} from '../../src/agents/codex-hooks.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {launchContainedProcess,inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {writeNativeTestPolicy,verifyNativeTestPolicy} from './codex-test-policy.ts';
import {writeGuardedPublicCodex,assertGuardedPublicCodex} from './codex-public-policy.ts';

const root=mkdtempSync(join(homedir(),'AppData/Local/Temp/hf-checkpoint-')),home=join(root,'home'),cwd=join(root,'repo');
mkdirSync(home);mkdirSync(cwd);
const execute=promisify(execFile),native=process.argv[2];assert.ok(native&&isAbsolute(native),'Supply the absolute qualified Codex executable');
assert.equal((await execute(native,['--version'],{windowsHide:true})).stdout.trim(),'codex-cli 0.166.0');
const policy=writeNativeTestPolicy(root),userHome=process.env.CODEX_HOME??join(homedir(),'.codex');
const hash=path=>existsSync(path)?createHash('sha256').update(readFileSync(path)).digest('hex'):null;
const settings=[join(userHome,'config.toml'),join(process.env.LOCALAPPDATA,'herdr-factory/config.json')].map(path=>({path,sha256:hash(path)}));
const catalogCache=join(userHome,'models_cache.json');
if(existsSync(catalogCache))copyFileSync(catalogCache,join(home,'models_cache.json'));
writeFileSync(join(home,'config.toml'),`model = "${testModel.modelId}"\nmodel_reasoning_effort = "low"\nsandbox_mode = "read-only"\napproval_policy = "never"\n`);
await execute('git',['init','-b','main'],{cwd,windowsHide:true});
const guard=await writeGuardedPublicCodex(root,policy,{executable:resolve(native),args:[]});
const token=randomBytes(32).toString('base64url'),tokenHash=createHash('sha256').update(token).digest('hex');
const job=randomUUID(),entry=join(root,'server.mjs'),log=join(root,'server.log'),receipt=join(root,'receipt.json');
// The contained entry transports only this private provider home to its native child.
writeFileSync(entry,`import {spawn} from 'node:child_process';process.env.CODEX_HOME=${JSON.stringify(home)};const child=spawn(${JSON.stringify(guard.command.executable)},${JSON.stringify(['app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256',tokenHash])},{cwd:${JSON.stringify(cwd)},env:process.env,windowsHide:true,stdio:'inherit'});child.on('error',error=>{console.error(error);process.exitCode=1;});child.on('close',code=>process.exitCode=code??1);`);
const owner=launchContainedProcess(job,process.execPath,[entry],cwd,log,receipt);
const notifications=[],records=[],transport=[];let connection,actual,heldTimer,thread,outcome,writes=0;
const wait=async(check,ms)=>{const end=Date.now()+ms;while(Date.now()<end){const value=check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,25));}throw Error('Owned native observation deadline elapsed');};
try{
 assertGuardedPublicCodex(guard);
 for(const setting of settings)assert.equal(hash(setting.path),setting.sha256,'Normal settings changed');
 const endpoint=await wait(()=>existsSync(log)&&readFileSync(log,'utf8').match(/ws:\/\/127\.0\.0\.1:[1-9][0-9]+/)?.[0],15000);
 class DelayedSocket extends EventTarget {
  constructor(){
   super();actual=new WebSocket(endpoint,{headers:{Authorization:'Bearer '+token}});
   for(const method of ['open','close','error'])actual.addEventListener(method,()=>this.dispatchEvent(new Event(method)));
   actual.addEventListener('message',event=>this.dispatchEvent(new MessageEvent('message',{data:event.data})));
  }
  send(text){
   const message=JSON.parse(text);
   if(message.method==='thread/inject_items'){
    writes++;transport.push({event:'held',at:new Date().toISOString(),id:message.id});
    heldTimer=setTimeout(()=>{transport.push({event:'forwarded',at:new Date().toISOString(),id:message.id});actual.send(text);},20000);
   }else actual.send(text);
  }
  close(){clearTimeout(heldTimer);actual.close();}
 }
 connection=await connectCodex({endpoint,token,notification:event=>notifications.push(event)},()=>new DelayedSocket());
 await verifyNativeTestPolicy(connection,cwd,policy.catalog);
 const prompt='Controlled native checkpoint transport observation.';
 const opened=await prepareCodexThread(connection,{cwd,prompt,binding:{cli:'codex',model:testModel.modelId,reasoning:'low'}});
 thread=opened.thread;validateCodexThreadDirectory(thread.cwd,cwd);assert.equal(thread.cliVersion,'0.166.0');assert.equal(opened.sandbox.type,'readOnly');assert.equal(opened.approvalPolicy,'never');
 const hooks=await readCodexHooks(connection,cwd);assert.equal(hooks.errors,0);assert.deepEqual(hooks.needsReview,[]);
 let live=true;void connection.ended.then(()=>{live=false;});
 await persistCodexThread(connection,{id:job,prompt,checkpoint:{path:thread.path,live:()=>live},record:(name,value)=>records.push({name,...value})},thread.id);
 assert.equal(writes,1);assert.equal(transport.filter(row=>row.event==='forwarded').length,1);
 const items=readFileSync(thread.path,'utf8').trim().split(/\r?\n/).map(JSON.parse)
  .flatMap(row=>row.payload?.content??[]).filter(item=>item.text?.includes('"invocation":"'+job+'"'));
 assert.equal(items.length,1);
 outcome={status:'persisted'};
}catch(error){outcome={status:'failed',error:String(error)};process.exitCode=1;}
finally{
 clearTimeout(heldTimer);connection?.close();
 const journal=thread?.path&&existsSync(thread.path)?readFileSync(thread.path):Buffer.alloc(0);
 const turnsStarted=notifications.filter(event=>event.method==='turn/started').length;assert.equal(turnsStarted,0);
 if(inspectWorkerJob(job)>0)inspectWorkerJob(job,true);
 await wait(()=>processIdentity(owner.pid)!==owner.identity&&inspectWorkerJob(job)===-1,15000);
 assertGuardedPublicCodex(guard);
 for(const setting of settings)assert.equal(hash(setting.path),setting.sha256,'Normal settings changed');
 const proof={root,job,owner,thread,guard,settings,outcome,writes,transport,records,turnsStarted,cleanup:'stopped',
  journalBytes:journal.length,journalSha256:createHash('sha256').update(journal).digest('hex'),harnessSha256:createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex')};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify({root,outcome,writes,transport,records,turnsStarted,cleanup:'stopped',journalBytes:journal.length}));
}
