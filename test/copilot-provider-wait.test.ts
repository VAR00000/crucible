import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {copilotHold,ProviderWaits} from '../src/agents/claude-worker.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';

// What Copilot CLI 1.0.129 wrote to its journal for a provider that answered so, or not at all.
const down={errorType:'query',statusCode:503,message:'Failed to get response from the AI model; retried 5 times (total retry wait time: 16.75 seconds) Last error: 503 Service Unavailable'};
const limited={errorType:'rate_limit',errorCode:'user_weekly_rate_limited',statusCode:429,
  message:'Sorry, you have been rate-limited. Please wait 5 hours 52 minutes before trying again or consider switching to Auto.'};
const signedOut={errorType:'authentication',statusCode:401,message:'Authentication failed with provider (HTTP 401).'};
const answer='{"waiting":{"kind":"external","reason":"fixture","resumeCondition":"fixture","evidence":["fixture"]}}';

type Launch={error:object}|{answer:string}|{silent:true}|{noSession:true};
/** Runs the wrapper with a Copilot double that behaves as the next launch says. Long waits and the start limit pass quickly. */
async function role(t:TestContext,launches:Launch[],invocation:object={agent:{role:'developer',name:'Developer: fixture'}},sdk?:{authenticated:boolean}){
  const root=mkdtempSync(join(tmpdir(),'hf-copilot-wait-')),id=randomUUID(),directory=join(root,'invocation'),seen=join(root,'launches.jsonl');
  mkdirSync(directory);writeFileSync(seen,'');
  t.after(()=>{inspectWorkerJob(id,true);rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const double=join(root,'copilot-double.cjs'),clock=join(root,'clock.mjs');
  // What the wrapper asks the CLI's own SDK about the sign-in.
  const cache=join(root,'cache'),packages=process.platform==='win32'?join(cache,'copilot','pkg','win32-'+process.arch):join(cache,'pkg','linux-'+process.arch);
  if(sdk){
    mkdirSync(join(packages,'1.0.129','copilot-sdk'),{recursive:true});
    writeFileSync(join(packages,'1.0.129','copilot-sdk','package.json'),'{"type":"module"}');
    writeFileSync(join(packages,'1.0.129','copilot-sdk','index.js'),`export class CopilotClient{async start(){}async stop(){return [];}async forceStop(){}async getAuthStatus(){return {isAuthenticated:${sdk.authenticated}};}}`);
  }
  writeFileSync(double,`const fs=require('node:fs'),path=require('node:path');
    if(process.argv.includes('--version')){console.log('GitHub Copilot CLI 1.0.129.');process.exit(0);}
    const args=process.argv.slice(2),session=args[args.indexOf('--session-id')+1],prompt=args[args.indexOf('-i')+1];
    const launch=${JSON.stringify(launches)}[fs.readFileSync(${JSON.stringify(seen)},'utf8').split('\\n').length-1];
    fs.appendFileSync(${JSON.stringify(seen)},JSON.stringify({session,prompt,named:args.includes('--name')})+'\\n');
    if(launch.noSession){setInterval(()=>{},1000);return;}
    const dir=path.join(process.env.COPILOT_HOME,'session-state',session),journal=path.join(dir,'events.jsonl');fs.mkdirSync(dir,{recursive:true});
    const write=(type,data)=>fs.appendFileSync(journal,JSON.stringify({type,data})+'\\n');
    write(fs.existsSync(journal)?'session.resume':'session.start',{sessionId:session,copilotVersion:'1.0.105',context:{cwd:process.cwd()}});
    if(!launch.silent){write('user.message',{content:prompt});write('assistant.turn_start',{});}
    if(launch.answer)write('assistant.message',{content:launch.answer});
    if(!launch.silent)write('assistant.turn_end',{});
    if(launch.error)write('session.error',launch.error);
    setInterval(()=>{},1000);`);
  writeFileSync(clock,`const wait=globalThis.setTimeout,now=Date.now,from=now();
    globalThis.setTimeout=(work,ms,...rest)=>wait(work,ms>=30_000?20:ms,...rest);
    ${launches.some(launch=>'silent' in launch||'noSession' in launch)?'Date.now=()=>from+(now()-from)*200;':''}`);
  const manifest=join(directory,'invocation.json');
  writeFileSync(manifest,JSON.stringify({id,directory,cwd:root,executable:process.execPath,args:[double],stdin:'fixture assignment',nativeCopilot:true,backendCommand:{executable:process.execPath,args:[double]},codebaseMemory:false,timeoutMs:0,
    instructions:captureInstructions(root),...invocation}));
  await promisify(execFile)(process.execPath,['--import',pathToFileURL(clock).href,resolve('src/invocation-worker.ts'),manifest],
    {cwd:root,windowsHide:true,timeout:30_000,env:{...process.env,COPILOT_HOME:join(root,'copilot'),...(sdk?{LOCALAPPDATA:cache,COPILOT_PKG_CACHE_HOME:cache}:{})}}).catch(()=>{});
  const read=(name:string)=>{try{return JSON.parse(readFileSync(join(directory,name+'.json'),'utf8'));}catch{return undefined;}};
  return {id,launches:readFileSync(seen,'utf8').trim().split('\n').map(line=>JSON.parse(line)),result:read('result'),wait:read('provider-wait'),ended:read('provider-wait-ended'),answered:read('provider-answered'),started:read('started'),admitted:read('machine-admitted')};
}
const minutes=(wait:{since:string;resumeAt:string})=>Math.round((Date.parse(wait.resumeAt)-Date.parse(wait.since))/60_000);

test('a Copilot role waits for a lost connection and for a limit, and goes on in the same session (#1114)',async t=>{
  const ran=await role(t,[{error:down},{error:limited},{answer}]);
  assert.equal(ran.result?.exitCode,0,JSON.stringify(ran.result));
  assert.deepEqual(ran.launches.map(({session,named})=>({session,named})),[{session:ran.id,named:true},{session:ran.id,named:false},{session:ran.id,named:false}]);
  assert.match(ran.launches[0].prompt,/stdin\.txt/);
  assert.match(ran.launches[1].prompt,/^The connection to the provider is back\. Continue the assigned turn/);
  assert.match(ran.launches[2].prompt,/^The provider usage limit has reset\. Continue the assigned turn/);
  assert.deepEqual([ran.wait.id,ran.wait.provider,ran.wait.attempt,ran.wait.offline,ran.ended.attempt],[ran.id,'copilot',2,undefined,2]);
  assert.ok(Number.isFinite(ran.ended.waitedMs)&&ran.ended.waitedMs>=Date.parse(ran.ended.at)-Date.parse(ran.wait.since),'every wait of the run is on record: '+JSON.stringify(ran.ended));
  assert.match(ran.wait.reason,/rate-limited/);
  assert.equal(minutes(ran.wait),5*60+52+1,'the stated reset and a minute');
});

test('a Copilot role that opens without a connection never sends its prompt; it tries again with the assignment (#1114)',async t=>{
  const ran=await role(t,[{silent:true},{answer}]);
  assert.equal(ran.result?.exitCode,0,JSON.stringify(ran.result));
  assert.equal(ran.launches[1].prompt,ran.launches[0].prompt);
  assert.equal(ran.wait.offline,true);
  assert.match(ran.wait.reason,/did not start the turn/);
});

test('a Copilot planning turn that opens without a connection ends with the reason instead of hanging (#1350)',async t=>{
  const ran=await role(t,[{silent:true}],{});
  assert.equal(ran.launches.length,1);
  assert.equal(ran.wait,undefined,'a person can ask again, so it does not wait');
  assert.match(ran.result?.failure??'no result',/did not start the turn/);
});

test('the wait of a Copilot role does not use up its time limit (#1114, #1137)',async t=>{
  const ran=await role(t,[{error:limited},{answer}],{agent:{role:'verifier',name:'Verifier: fixture'},timeoutMs:25_000});
  assert.equal(ran.result?.exitCode,0,JSON.stringify(ran.result));
  const first=(ran.admitted??ran.started).deadlineAt;
  assert.ok(Number.isFinite(first)&&ran.ended.deadlineAt>first,JSON.stringify({first,ended:ran.ended}));
});

test('a Copilot failure that another try does not change ends the role at once (#1114)',async t=>{
  const ran=await role(t,[{error:{errorType:'context_limit',message:'The conversation is too long.'}}]);
  assert.equal(ran.launches.length,1);
  assert.equal(ran.wait,undefined);
  assert.match(ran.result.failure,/too long/);
});

test('a Copilot role whose sign-in has run out waits, and goes on in the same session once it works again',async t=>{
  const ran=await role(t,[{error:signedOut},{error:signedOut},{answer}]);
  assert.equal(ran.result?.exitCode,0,JSON.stringify(ran.result));
  assert.match(ran.launches[2].prompt,/^The sign-in to the provider works again\. Continue the assigned turn/);
  assert.deepEqual([ran.wait.signedOut,ran.wait.attempt,ran.answered.attempt],[true,2,2]);
});

test('a Copilot CLI that was never signed in shows that only on its screen; its own answer about the sign-in makes it a wait',async t=>{
  const ran=await role(t,[{noSession:true},{answer}],{agent:{role:'developer',name:'Developer: fixture'}},{authenticated:false});
  assert.equal(ran.result?.exitCode,0,JSON.stringify(ran.result));
  assert.equal(ran.wait.signedOut,true);
  assert.equal(ran.launches[1].prompt,ran.launches[0].prompt,'the assignment was never sent');
});

test('Copilot names the kind of a failure, so its wording does not decide (#1114)',()=>{
  const now=Date.parse('2026-12-23T12:00:00Z');
  for(const failure of [down,{errorType:'query',message:'Could not connect to local model provider at http://127.0.0.1:18199/v1.\n  Check that the service is running and the port is correct.'},
    {errorType:'query',message:'Failed to get response from the AI model; retried 5 times (total retry wait time: 5.00 seconds) Last error: Failed native model HTTP request: error decoding response body'}])
    assert.equal(copilotHold(failure,now)?.offline,true,failure.message);
  assert.deepEqual(copilotHold(limited,now),{reason:limited.message,resumeAt:new Date(now+(5*60+52)*60_000).toISOString()});
  assert.deepEqual(copilotHold({errorType:'quota',errorCode:'quota_exceeded',message:'You have no quota left'},now),{reason:'You have no quota left'});
  assert.deepEqual(copilotHold(signedOut,now),{reason:signedOut.message,signedOut:true});
  for(const failure of [{errorType:'quota',errorCode:'billing_not_configured',message:'No billing'},{errorType:'context_limit',message:'Too long'},
    {errorType:'query',statusCode:400,message:'400 bad request'},{errorType:'query',message:'No model available'}])assert.equal(copilotHold(failure,now),undefined,failure.message);
  assert.equal(new ProviderWaits({waitsForConnection:false}).next(copilotHold(down,now)),undefined,'a planning turn, whose owner is at the prompt, does not wait for a connection');
});
