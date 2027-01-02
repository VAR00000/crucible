import './require-harness.ts';
// Exercise the bootstrap exchange and origin-bound owner sessions against the real fixture HTTP server.
import assert from 'node:assert/strict';
import {after,before,test,type TestContext} from 'node:test';
import {execFile,execFileSync,spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {createServer,request as httpRequest,type IncomingHttpHeaders} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {DashboardSessions,SESSION_MS,localSignInAllowed,checkCredentialPath,checkDashboardCredentials,dashboardCredentials,ownerCookie,ownerKey,ownerLink,ownerOrigin,parseDashboardConfig,parseDashboardOrigins,revokeSessions,sessionCookie,tailscaleOwner} from '../src/platform/dashboard-auth.ts';
import {checkDashboard,codeIdentity,DEFAULT_PORT,ensureDashboard,readDashboardRecord,recordDashboard} from '../src/dashboard-launch.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {FactoryStore} from '../src/store.ts';
import {stopOwnedProcess,workerJobMembership} from '../src/platform/windows-job.ts';
import {dashboardFixturePort,fixtureStates} from './dashboard-fixtures.ts';
import {useForeignPowerShellModules} from './fixture-foreign-powershell.ts';

const root = fileURLToPath(new URL('../',import.meta.url));
const directory = mkdtempSync(join(tmpdir(),'hf-dashboard-auth-'));
const fixture = join(directory,'state.json'), app = join(directory,'app');
const instance=randomUUID(),remoteOrigin='https://desk.example.com';
let server:ChildProcess|undefined, port = 0, key = '', cookieName = '';

before(async()=>{
  mkdirSync(join(app,'herdr-factory'),{recursive:true});
  writeFileSync(join(app,'herdr-factory','config.json'),JSON.stringify({version:1,dashboard:{origins:['https://desk.example.com']}}));
  writeFileSync(fixture,JSON.stringify(fixtureStates().approval));
  server = spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--fixture',fixture,'--port','0','--launch-id',instance],
    {cwd:root,stdio:['ignore','pipe','inherit'],env:{...process.env,LOCALAPPDATA:app}});
  port = await dashboardFixturePort(server);
  key = readFileSync(join(dashboardCredentials(fixture,directory),'owner-key'),'utf8');
  cookieName = ownerCookie(fixture,port);
});
after(async()=>{
  if(server?.exitCode===null&&server.signalCode===null){const exited=once(server,'close');server.kill();await exited;}
  rmSync(directory,{recursive:true,force:true});
});

function call(path:string,{method='GET',headers={},body}:{method?:string;headers?:Record<string,string>;body?:string}={},at=port) {
  return new Promise<{status:number;headers:IncomingHttpHeaders;body:string}>((resolve,reject)=>{
    const request = httpRequest({host:'127.0.0.1',port:at,path,method,headers:{host:'127.0.0.1:'+at,...headers}},response=>{
      let text = '';response.on('data',chunk=>text+=chunk);response.on('end',()=>resolve({status:response.statusCode!,headers:response.headers,body:text}));
    });
    request.once('error',reject);request.end(body);
  });
}
const local=()=>ownerOrigin(fixture,port);
const localHost=()=>new URL(local()).host;
const bootstrap=(origin:string,now?:number)=>new URL(ownerLink(origin,key,instance,now)).search;
function sessionHeaders(opened:Awaited<ReturnType<typeof call>>,name=cookieName) {
  assert.equal(opened.status,303);
  const cookie = opened.headers['set-cookie']?.[0]?.split(';',1)[0];
  assert.ok(cookie?.startsWith(name+'='),'bootstrap did not issue the owner cookie');
  const originProof = opened.headers.location?.split('#owner=')[1]??'';
  assert.match(originProof,/^[A-Za-z0-9_-]{43}$/,'bootstrap did not issue the origin proof');
  return {cookie:cookie!,'x-hf-owner-origin':originProof};
}
/** An owner-only write: the page changes no Factory state (#976), so owner notification settings stand in for "acting as the owner". */
const action = (headers:Record<string,string>) => call('/api/notifications',{method:'POST',body:JSON.stringify({kind:'remove',id:'none'}),
  headers:{'content-type':'application/json',host:localHost(),origin:local(),...headers}});

test('a bootstrap still exchanges when the dashboard clock is slightly behind the launcher',()=>{
  const now=Date.UTC(2026,0,15,12), origin=local(), sessions=new DashboardSessions(key,instance);
  const token=(issued:number)=>new URLSearchParams(bootstrap(origin,issued)).get('bootstrap')!;
  assert.ok(sessions.exchange(token(now+1_000),origin,now));
  assert.equal(sessions.exchange(token(now+1_001),origin,now),undefined,'the launcher can be at most one second ahead');
  assert.equal(sessions.exchange(token(now-5*60_000),origin,now),undefined,'a link at its expiry cannot be exchanged');
});

test('a bootstrap is single-use and exchanges for a separate HttpOnly, SameSite=Strict session',async()=>{
  assert.equal((await action({})).status,401,'a same-origin request without a session cannot act');
  assert.equal((await action({cookie:cookieName+'=wrong'})).status,401);
  const query=bootstrap(local()),host=localHost();
  assert.ok(!query.includes(key),'the durable key is absent from the URL');
  const opened = await call('/'+query+'&project=p',{headers:{host}});
  const session = sessionHeaders(opened);
  assert.match(String(opened.headers.location),/^\/\?project=p#owner=[A-Za-z0-9_-]{43}$/);
  const cookie = String(opened.headers['set-cookie']);
  assert.match(cookie,/^hf_owner_[0-9a-f]{16}=[^;]+; HttpOnly; SameSite=Strict; Path=\//);
  assert.equal((await action({cookie:session.cookie})).status,401,'a cookie forwarded from a different port cannot act by itself');
  assert.equal((await action(session)).status,200);
  for(const path of ['/api/action','/api/project-removal','/api/dashboard']){
    const refused=await call(path,{method:'POST',body:'{}',headers:{'content-type':'application/json',host,origin:local(),...session}});
    assert.equal(refused.status,405,`${path} takes no POST: the page is read-only (#976)`);
    assert.equal(refused.headers.allow,'GET, HEAD');
  }
  assert.equal((await call('/'+query,{headers:{host}})).headers['set-cookie'],undefined);
  assert.ok(!cookie.includes(key),'the durable key is absent from the session');
  assert.equal((await action({cookie:cookieName+'='+key})).status,401,'the durable key is not a session');
  assert.equal((await call('/?bootstrap=wrong',{headers:{host}})).headers['set-cookie'],undefined);
  assert.equal((await call('/'+bootstrap(local(),Date.now()-6*60_000),{headers:{host}})).headers['set-cookie'],undefined,'an expired link cannot be exchanged');
  assert.doesNotMatch((await call('/api/dashboard')).body,new RegExp(key),'the key is never in the snapshot');
});

test('external Host, Origin and proxies require an origin-bound session',async()=>{
  assert.equal((await call('/api/dashboard')).status,200,'a direct loopback read needs no key');
  assert.equal((await call('/api/dashboard',{headers:{'x-forwarded-for':'192.0.2.2'}})).status,401);
  assert.equal((await call('/api/dashboard',{headers:{host:'evil.example'}})).status,403,'unknown hosts are refused');
  const external = {host:'desk.example.com','x-forwarded-for':'192.0.2.2','x-forwarded-proto':'https'};
  assert.equal((await call('/api/dashboard',{headers:{host:external.host}})).status,401,'external Host requires a session even without forwarding headers');
  assert.equal((await call('/api/dashboard',{headers:{origin:'https://desk.example.com'}})).status,401,'external Origin requires a session even on the loopback listener');
  assert.equal((await call('/api/dashboard',{headers:external})).status,401);
  const query=bootstrap(remoteOrigin);
  assert.equal((await call('/'+query,{headers:{host:localHost()}})).headers['set-cookie'],undefined,'the bootstrap is bound to the remote origin');
  const opened = await call('/'+query,{headers:external});
  const session = sessionHeaders(opened), {cookie} = session;
  assert.match(String(opened.headers['set-cookie']),/; Secure$/,'over tailscale serve the cookie is Secure');
  assert.equal((await call('/api/dashboard',{headers:{...external,cookie}})).status,401);
  assert.equal((await call('/api/dashboard',{headers:{...external,...session}})).status,200);
  assert.equal((await action({...external,...session,origin:remoteOrigin})).status,200,'actions work through the configured origin');
  assert.equal((await action(session)).status,401,'the remote session cannot act at the loopback origin');
  assert.equal((await action({...external,cookie,origin:'https://other.example.com'})).status,401,'a foreign Origin is refused');
  assert.throws(()=>parseDashboardOrigins({origins:['https://desk.example.com/path']}),/bare origin/);
});

test('pages opened at 127.0.0.1 or localhost move to the owner origin; tools keep their loopback API; sessions never cross origins (#53)',async()=>{
  for (const host of ['127.0.0.1','localhost']) {
    const moved=await call('/project?project=p&x=%20y',{headers:{host:host+':'+port}});
    assert.equal(moved.status,307);
    assert.equal(moved.headers.location,local()+'/project?project=p&x=%20y');
    assert.equal((await call('/',{headers:{host:host+':'+port}})).headers.location,local()+'/');
    assert.equal((await call('/api/health',{headers:{host:host+':'+port}})).status,200,'probes on loopback still answer');
    assert.equal((await call('/api/dashboard',{headers:{host:host+':'+port}})).status,200,'the loopback read for tools still answers');
    assert.equal((await call('/dashboard.js',{headers:{host:host+':'+port}})).status,200);
  }
  assert.equal((await call('/',{headers:{host:localHost()}})).status,200,'the owner origin itself is served');
  assert.notEqual((await call('/',{headers:{'x-forwarded-for':'192.0.2.2'}})).status,307,'a proxied request is not moved');
  const session=sessionHeaders(await call('/'+bootstrap(local()),{headers:{host:localHost()}}));
  assert.equal((await action({...session,host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port})).status,401,'the owner session is not accepted on the loopback origin');
  assert.equal((await action(session)).status,200);
  const body=JSON.parse((await call('/api/dashboard',{headers:{host:'127.0.0.1:'+port}})).body);
  assert.equal(body.canonicalOrigin,local(),'the page learns the origin its session lives on');
});

test('a malformed or garbage credential is no credential and cannot take the dashboard down',async()=>{
  for (const cookie of [cookieName+'=%E0%A4%A',cookieName+'=%','\u00ff\u00fe;;==;'+cookieName+'=%%zz','a'.repeat(8000)]) {
    assert.equal((await action({cookie})).status,401,JSON.stringify(cookie.slice(0,40)));
    assert.equal((await call('/api/dashboard',{headers:{cookie,'x-forwarded-for':'192.0.2.2'}})).status,401);
  }
  assert.equal((await call('/api/dashboard')).status,200,'the server still answers');
});

test('a snapshot serialization error leaves the poll loop and listener running',async()=>{
  const state = join(directory,'poll-state'), preload = join(directory,'poll-fixture.mjs');
  mkdirSync(state);
  const store = new DatabaseSync(join(state,'factory.sqlite'));store.close();
  writeFileSync(preload,`
    import {DashboardData} from ${JSON.stringify(new URL('../src/dashboard/dashboard-data.ts',import.meta.url).href)};
    const snapshot = ${JSON.stringify(fixtureStates().approval)};
    let tick = 0;
    DashboardData.prototype.refresh = async (_active,_warning,{mode}) => {
      // Before the first request, and after a quiet spell, a tick only observes: its snapshot is not serialized.
      if (mode === 'observe') return {...snapshot,tick};
      if (++tick === 2) return {...snapshot,tick,bad:1n};
      if (tick === 3) {
        void Promise.reject(Error('fixture rejection'));
        setImmediate(() => {throw Error('fixture exception');});
      }
      return {...snapshot,tick};
    };
  `);
  const child = spawn(process.execPath,['--no-warnings','--import',pathToFileURL(preload).href,join(root,'src','dashboard.ts'),'--state',state,'--port','0'],
    {cwd:root,stdio:['ignore','pipe','inherit'],env:{...process.env,LOCALAPPDATA:app}});
  const exited = once(child,'close');
  try {
    const at = await dashboardFixturePort(child);
    const url = 'http://127.0.0.1:'+at;
    const logPath = join(state,'dashboard','dashboard.log');
    const faults = [/"event":"poll-error".*"stack":"TypeError: .*BigInt/,
      /"event":"unhandledRejection".*"stack":"Error: fixture rejection/,
      /"event":"uncaughtException".*"stack":"Error: fixture exception/];
    const deadline = Date.now()+10_000;
    let tick = 0, log = '';
    while (Date.now()<deadline) {
      const snapshot = await (await fetch(url+'/api/dashboard')).json() as {snapshot?:{tick?:number}};
      tick = snapshot.snapshot?.tick??0;
      log = readFileSync(logPath,'utf8');
      // The recovered snapshot can be served before the exception's setImmediate runs.
      if (tick>=3 && faults.every(fault=>fault.test(log))) break;
      await delay(200);
    }
    assert.ok(tick>=3,'poll did not recover');
    for (const fault of faults) assert.match(log,fault);
    assert.equal((await fetch(url+'/api/health')).status,200);
  } finally {
    if (child.exitCode===null&&child.signalCode===null) child.kill();
    await exited;
  }
});

test('the owner key fails closed when its file is invalid, and each state and port has its own cookie',()=>{
  const state = mkdtempSync(join(tmpdir(),'hf-owner-key-'));
  try {
    const credentials=dashboardCredentials(state,state);
    const created = ownerKey(credentials);
    assert.equal(ownerKey(credentials),created);
    writeFileSync(join(credentials,'owner-key'),created.slice(0,20));
    assert.throws(()=>ownerKey(credentials),/owner key .* is invalid/,'a truncated key is never accepted or silently replaced');
    assert.notEqual(ownerCookie(join(state,'a'),8240),ownerCookie(join(state,'b'),8240));
    assert.notEqual(ownerCookie(state,8240),ownerCookie(state,8241));
  } finally {rmSync(state,{recursive:true,force:true});}
});

/** Let everyone read a credential file: an ACL grant on Windows, mode bits elsewhere. */
const shareWithEveryone=(file:string)=>process.platform==='win32'
  ?execFileSync(join(process.env.SystemRoot!,'System32','icacls.exe'),[file,'/grant','*S-1-1-0:(R)'],{windowsHide:true}):chmodSync(file,0o644);

test('a key readable by another principal is rejected',()=>{
  const credentials=dashboardCredentials(join(directory,'acl-state'),directory);
  ownerKey(credentials);
  shareWithEveryone(join(credentials,'owner-key'));
  assert.throws(()=>ownerKey(credentials),{message:process.platform==='win32'
    ?'The dashboard credential directory and files must be accessible only to your Windows account.'
    :`The dashboard credential directory and files must be accessible only to your account. Check the owner and the permissions of ${join(credentials,'owner-key')}.`});
});

// #1469: every update was refused for an owner who had signed in, because SQLite made the lock readable by others.
test('signing in leaves only private files, and a lock that an older version left readable is made private',{skip:process.platform==='win32'&&'Windows checks inherited permissions'},()=>{
  const credentials=dashboardCredentials(join(directory,'lock-state'),directory),origin=local(),now=Date.now(),before=process.umask(0o022);
  try{
    const key=ownerKey(credentials),sessions=new DashboardSessions(key,randomUUID(),credentials);
    assert.ok(sessions.exchangeLocal(sessions.localNonce(origin,now),origin,4321,now));
    for(const name of readdirSync(credentials))assert.equal(statSync(join(credentials,name)).mode&0o077,0,name);
    checkDashboardCredentials(credentials);
    const lock=join(credentials,'sessions.json.lock');
    chmodSync(lock,0o644);
    checkDashboardCredentials(credentials);
    assert.equal(statSync(lock).mode&0o777,0o600);
    chmodSync(lock,0o644);
    revokeSessions(credentials);
    assert.equal(statSync(lock).mode&0o777,0o600);
    shareWithEveryone(join(credentials,'owner-key'));
    assert.throws(()=>checkDashboardCredentials(credentials),/owner-key/,'what holds a secret is never repaired in silence');
  }finally{process.umask(before);}
});

test('Windows dashboard credential checks work with a foreign PSModulePath',{skip:process.platform!=='win32'&&'Only Windows checks credentials through PowerShell'},t=>{
  const credentials=dashboardCredentials(join(directory,'pwsh-state'),directory);
  const foreign=useForeignPowerShellModules(t,directory);
  checkDashboardCredentials(credentials);
  assert.ok(!existsSync(credentials),'preflight leaves a new credential directory absent');
  assert.match(ownerKey(credentials),/^[A-Za-z0-9_-]{43}$/);
  checkDashboardCredentials(credentials);
  assert.equal(process.env.PSModulePath,foreign);
});

test('dashboard preflight refuses an invalid key or shared session file without replacing them',()=>{
  const credentials=dashboardCredentials(join(directory,'preflight-state'),directory);
  const key=ownerKey(credentials),file=join(credentials,'owner-key'),sessions=join(credentials,'sessions.json');
  writeFileSync(file,'incomplete');
  assert.throws(()=>checkDashboardCredentials(credentials),/owner key .* is invalid/);
  assert.equal(readFileSync(file,'utf8'),'incomplete');
  writeFileSync(file,key);
  writeFileSync(sessions,'{}');
  shareWithEveryone(sessions);
  assert.throws(()=>checkDashboardCredentials(credentials),/accessible only to your (?:Windows )?account/);
  assert.equal(readFileSync(sessions,'utf8'),'{}');
});

test('Windows dashboard reports why its permission check could not run',{skip:process.platform!=='win32'&&'Only Windows checks credentials through PowerShell'},()=>{
  assert.throws(()=>checkCredentialPath(join(directory,'missing-owner-key')),error=>{
    assert.ok(error instanceof Error);
    assert.match(error.message,/permission check could not run: .*missing-owner-key/i);
    assert.doesNotMatch(error.message,/[\r\n]/);
    return true;
  });
});

test('the explicit launcher bypasses an unrelated listener claiming this state and verifies its own child',async()=>{
  const state=join(directory,'launch-state');
  const fake=createServer((_request,response)=>response.end(JSON.stringify({state,identity:codeIdentity(),root,pid:process.pid})));
  let fakePort=DEFAULT_PORT+1;
  for(;fakePort<DEFAULT_PORT+20;fakePort++){
    try{fake.listen(fakePort,'127.0.0.1');await once(fake,'listening');break;}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EADDRINUSE')throw error;}
  }
  assert.ok(fake.listening,'found a port for the fixture listener');
  const env={...process.env,LOCALAPPDATA:app,HC_TERMINAL_ID:'',HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'};
  const credentials=dashboardCredentials(state,app),record=join(credentials,'server.json');
  try{
    const {stdout}=await promisify(execFile)(process.execPath,['--no-warnings',join(root,'src','cli.ts'),'dashboard','--state',state,'--no-open'],
      {env,encoding:'utf8',windowsHide:true,timeout:15_000});
    const link=new URL(stdout.trim());
    const claimed=JSON.parse(readFileSync(record,'utf8'));
    assert.notEqual(Number(link.port),fakePort);
    assert.equal(Number(link.port),claimed.port);
    assert.equal(link.origin,ownerOrigin(state,claimed.port),'the printed link opens the per-install owner origin');
    // #53: the page's sign-in command is `crucible dashboard`; naming this computer's own origin is accepted too, a loopback address is not.
    const again=await promisify(execFile)(process.execPath,['--no-warnings',join(root,'src','cli.ts'),'dashboard','--state',state,'--origin',link.origin],
      {env,encoding:'utf8',windowsHide:true,timeout:15_000});
    assert.equal(new URL(again.stdout.trim()).origin,link.origin);
    await assert.rejects(promisify(execFile)(process.execPath,['--no-warnings',join(root,'src','cli.ts'),'dashboard','--state',state,'--origin','http://127.0.0.1:'+claimed.port],
      {env,encoding:'utf8',windowsHide:true,timeout:15_000}),/with no --origin/);
    const ensured=await promisify(execFile)(process.execPath,['--no-warnings',join(root,'src','cli.ts'),'dashboard','--state',state,'--ensure','--json'],
      {env,encoding:'utf8',windowsHide:true,timeout:30_000});
    assert.equal(JSON.parse(ensured.stdout).url,link.origin+'/','the address crucible prints for people is the owner origin, not 127.0.0.1');
    assert.equal(claimed.processIdentity,processIdentity(claimed.pid));
    assert.equal(claimed.state,realpathSync.native(state));
    const healthy=await fetch('http://127.0.0.1:'+claimed.port+'/api/health');
    assert.equal((await healthy.json() as {pid:number}).pid,claimed.pid);
    assert.ok(fake.listening);
  }finally{
    fake.close();
    if(existsSync(record)){
      const claimed=JSON.parse(readFileSync(record,'utf8'));
      if(claimed.pid!==process.pid&&claimed.root===root)stopOwnedProcess(claimed.pid,claimed.processIdentity);
    }
  }
});

function previewEnvironment(localAppData:string):NodeJS.ProcessEnv {
  return {...process.env,LOCALAPPDATA:localAppData,CRUCIBLE_CONFIG:join(localAppData,'config.json'),
    HC_TERMINAL_ID:undefined,HF_DASHBOARD_PREVIEW:'1',HF_DASHBOARD_ROUTE_STATE:undefined,HF_DASHBOARD_ORIGINS:undefined,
    HF_DASHBOARD_TAILSCALE_USERS:undefined,CRUCIBLE_DASHBOARD_PORT:undefined,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'};
}

const runDashboard = (state:string,env:NodeJS.ProcessEnv,...args:string[])=>promisify(execFile)(process.execPath,
  ['--no-warnings',join(root,'src','cli.ts'),'dashboard','--state',state,...args],{env,encoding:'utf8',windowsHide:true,timeout:15_000});

async function trackPreview(t:TestContext,state:string,at:number){
  const health=await call('/api/health',{},at);
  assert.equal(health.status,200);
  const listener=JSON.parse(health.body) as {state:string;pid:number;instance:string;lastRestartAt:string|null};
  assert.equal(realpathSync.native(listener.state),realpathSync.native(state));
  const identity=processIdentity(listener.pid),job=process.env.HERDR_FACTORY_CHECK_OWNER?.split('|')[0];
  assert.ok(identity&&job);
  assert.equal(workerJobMembership(job,listener.pid,identity),'owned');
  const stop=()=>stopOwnedProcess(listener.pid,identity);
  t.after(()=>{stop();});
  return {...listener,stop};
}

test('the preview launcher ignores a copied 1.4.0 listener record and leaves the original dashboard running',async t=>{
  const state=join(directory,'original-state'),copy=join(directory,'preview-copy');
  const app=join(directory,'original-app'),localAppData=join(directory,'preview-app');
  for(const path of [state,copy,app,localAppData])mkdirSync(path);
  new FactoryStore(join(state,'factory.sqlite')).close();
  writeFileSync(join(copy,'factory.sqlite'),readFileSync(join(state,'factory.sqlite')));
  const restored=join(copy,'dashboard-preview');
  checkCredentialPath(restored,true);
  const record=join(restored,'server.json');
  const env=previewEnvironment(localAppData);
  const live=spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--state',state,'--port','0'],
    {cwd:root,env:{...previewEnvironment(app),HF_DASHBOARD_PREVIEW:'0'},stdio:['ignore','pipe','inherit'],windowsHide:true});
  const exited=once(live,'close');
  try{
    const livePort=await dashboardFixturePort(live);
    const liveRecord=readDashboardRecord(dashboardCredentials(state,app));
    assert.ok(liveRecord);
    assert.equal(liveRecord.pid,live.pid);
    const ports=new Set([livePort]);
    for(const identity of [liveRecord.identity,'previous-build']){
      const saved:string=JSON.stringify({...liveRecord,state:undefined,identity});
      writeFileSync(record,saved);
      const {stdout}=await runDashboard(copy,env,'--no-open');
      const at=Number(new URL(stdout.trim()).port);
      assert.ok(!ports.has(at),'preview reused an existing dashboard port');
      ports.add(at);
      const preview=await trackPreview(t,copy,at);
      assert.equal(preview.lastRestartAt,null);
      assert.equal(readFileSync(record,'utf8'),saved);
      assert.equal(JSON.parse((await call('/api/health',{},livePort)).body).instance,liveRecord.instance);
    }
    assert.deepEqual(readdirSync(localAppData),[]);
  }finally{
    if(live.exitCode===null&&live.signalCode===null)live.kill();
    await exited;
  }
});

test('preview --origin prints a working owner link for a remote viewer without Tailscale sign-in',async t=>{
  const state=join(directory,'remote-state'),app=join(directory,'remote-app'),origin='https://preview.example.com:8443';
  mkdirSync(state);mkdirSync(app);
  new FactoryStore(join(state,'factory.sqlite')).close();
  const env={...previewEnvironment(app),HF_DASHBOARD_ORIGINS:origin};
  const {stdout,stderr}=await runDashboard(state,env,'--origin',origin);
  const link=new URL(stdout.trim());
  assert.equal(link.origin,origin);
  assert.ok(link.searchParams.has('bootstrap'),'the remote preview needs a sign-in link');
  const listening=/Preview listening at http:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr);
  assert.ok(listening,stderr);
  const at=Number(listening[1]);
  const preview=await trackPreview(t,state,at);
  const headers={host:link.host,'x-forwarded-for':'192.0.2.2','x-forwarded-proto':'https'};
  assert.equal((await call('/api/dashboard',{headers},at)).status,401);
  const opened=await call('/'+link.search,{headers},at);
  const session=sessionHeaders(opened,ownerCookie(state,at));
  assert.match(String(opened.headers['set-cookie']),/; Secure$/);
  const dashboard=await call('/api/dashboard',{headers:{...headers,...session}},at);
  assert.equal(dashboard.status,200);
  assert.equal(JSON.parse(dashboard.body).signedIn,'session');
  assert.equal((await call('/'+link.search,{headers},at)).headers['set-cookie'],undefined);
  assert.equal(preview.stop(),'stopped');

  const restarted=spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--state',state,'--port',String(at)],
    {cwd:root,env,stdio:['ignore','pipe','inherit'],windowsHide:true});
  const exited=once(restarted,'close');
  try{
    let remoteLink:URL|undefined;
    for await(const line of createInterface({input:restarted.stdout!,signal:AbortSignal.timeout(8000)})){
      if(line.startsWith(origin+'/')){remoteLink=new URL(line);break;}
    }
    assert.ok(remoteLink,'a directly started preview publishes its configured remote sign-in link');
    assert.ok(remoteLink.searchParams.has('bootstrap'));
    assert.equal((await call('/api/dashboard',{headers:{...headers,...session}},at)).status,401);
    assert.equal((await call('/'+link.search,{headers},at)).headers['set-cookie'],undefined);
    sessionHeaders(await call('/'+remoteLink.search,{headers},at),ownerCookie(state,at));
  }finally{
    if(restarted.exitCode===null&&restarted.signalCode===null)restarted.kill();
    await exited;
  }
  assert.deepEqual(readdirSync(state),['factory.sqlite']);
  assert.deepEqual(readdirSync(app),[]);
});

test('the worker health check replaces a failed recorded dashboard on its original port',async()=>{
  const state = join(directory,'supervision-state');
  mkdirSync(state);
  const credentials = dashboardCredentials(state,app);
  const store = new DatabaseSync(join(state,'factory.sqlite'));store.close();
  const record = join(credentials,'server.json');
  const identity = codeIdentity();
  let healthy = true;
  const fake = createServer((request,response)=>{
    assert.equal(request.url,'/api/health');
    response.writeHead(healthy?200:503).end(JSON.stringify({state,identity,root,pid:process.pid,instance}));
  });
  let fakePort = DEFAULT_PORT+1;
  for (;fakePort<DEFAULT_PORT+20;fakePort++) {
    try {fake.listen(fakePort,'127.0.0.1');await once(fake,'listening');break;}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EADDRINUSE')throw error;}
  }
  assert.ok(fake.listening);
  const previousApp = process.env.LOCALAPPDATA, previousTerminal = process.env.HC_TERMINAL_ID;
  process.env.LOCALAPPDATA = app;
  delete process.env.HC_TERMINAL_ID;
  try {
    ownerKey(credentials);
    const calls:unknown[] = [];
    const ensure:typeof ensureDashboard = async (...args)=>{calls.push(args);return undefined;};
    await checkDashboard(state,{ensure});
    assert.deepEqual(calls,[],'no recorded dashboard means no supervision');
    recordDashboard(credentials,fakePort,identity,instance,state);
    await checkDashboard(state,{ensure});
    assert.deepEqual(calls,[],'a healthy dashboard is left alone');
    healthy = false;
    await checkDashboard(state,{ensure,activating:()=>true});
    assert.deepEqual(calls,[],'activation excludes a supervised dashboard restart');
    await checkDashboard(state,{ensure});
    assert.deepEqual(calls,[[state,{restart:JSON.parse(readFileSync(record,'utf8'))}]],'a failed dashboard is handed to the existing launcher');
    await new Promise<void>(resolve=>fake.close(()=>resolve()));
    const recovered = await checkDashboard(state,{ensure:(state,options)=>ensureDashboard(state,{...options,force:true})});
    assert.equal(recovered?.port,fakePort);
    assert.equal(recovered.started,true);
    const health = await (await fetch(`http://127.0.0.1:${recovered.port}/api/health`)).json() as {instance:string;lastRestartAt:string};
    assert.equal(health.instance,recovered.instance);
    assert.ok(Number.isFinite(Date.parse(health.lastRestartAt)));
    assert.match(readFileSync(join(state,'dashboard','dashboard.log'),'utf8'),new RegExp('"event":"restart".*"lastRestartAt":"'+health.lastRestartAt+'"'));
  } finally {
    if (previousApp===undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previousApp;
    if (previousTerminal!==undefined) process.env.HC_TERMINAL_ID = previousTerminal;
    fake.close();
    if (existsSync(record)){
      const claimed=JSON.parse(readFileSync(record,'utf8'));
      if(claimed.pid!==process.pid&&claimed.root===root)stopOwnedProcess(claimed.pid,claimed.processIdentity);
    }
  }
});

// Live run: `crucible dashboard` and an owner `crucible intake` both launch on a state with no record yet and picked the same port.
test('two dashboard launches on a state with no record start one dashboard, not two on the same port',async()=>{
  const state=join(directory,'concurrent-launch-state');
  mkdirSync(state);
  new DatabaseSync(join(state,'factory.sqlite')).close();
  const record=join(dashboardCredentials(state,app),'server.json');
  const previousApp=process.env.LOCALAPPDATA,previousTerminal=process.env.HC_TERMINAL_ID;
  process.env.LOCALAPPDATA=app;
  delete process.env.HC_TERMINAL_ID;
  try{
    const [first,second]=await Promise.all([ensureDashboard(state,{force:true}),ensureDashboard(state,{force:true})]);
    assert.ok(first&&second);
    assert.equal(first.port,second.port);
    assert.equal(first.instance,second.instance,'the second launch found the first dashboard');
    assert.deepEqual([first.started,second.started].sort(),[false,true]);
    // What Node itself says while it ends, such as "out of memory", has a place to go.
    assert.ok(existsSync(join(state,'dashboard','crash.log')));
  }finally{
    if(previousApp===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=previousApp;
    if(previousTerminal!==undefined)process.env.HC_TERMINAL_ID=previousTerminal;
    if(existsSync(record)){
      const claimed=JSON.parse(readFileSync(record,'utf8'));
      if(claimed.pid!==process.pid&&claimed.root===root)stopOwnedProcess(claimed.pid,claimed.processIdentity);
    }
  }
});

test('sessions opened from the page are recorded with their process, survive a restart for 24 hours and clear on revoke (#903)',()=>{
  const credentials=dashboardCredentials(join(directory,'local-record-state'),directory);
  const key=ownerKey(credentials),origin=local(),now=Date.now();
  const first=new DashboardSessions(key,randomUUID(),credentials);
  assert.deepEqual(first.recentLocalSessions(now),[]);
  const link=first.exchange(new URL(ownerLink(origin,key,(first as unknown as {instance:string}).instance,now)).searchParams.get('bootstrap')!,origin,now);
  assert.ok(link);
  assert.deepEqual(first.recentLocalSessions(now),[],'a session opened with a link is not a page sign-in');
  assert.ok(first.exchangeLocal(first.localNonce(origin,now),origin,4321,now));
  assert.deepEqual(first.recentLocalSessions(now+1_000),[{created:now,pid:4321}]);
  const stored=Object.values(JSON.parse(readFileSync(join(credentials,'sessions.json'),'utf8')) as Record<string,{kind?:string;pid?:number}>);
  assert.deepEqual(stored.filter(item=>item.kind==='local').map(item=>item.pid),[4321]);
  const restarted=new DashboardSessions(key,randomUUID(),credentials);
  assert.deepEqual(restarted.recentLocalSessions(now+3600_000),[{created:now,pid:4321}],'a restart keeps the record');
  assert.deepEqual(restarted.recentLocalSessions(now+25*3600_000),[],'after 24 hours the notice ends');
  revokeSessions(credentials);
  assert.deepEqual(restarted.recentLocalSessions(now+3600_000),[],'revoke clears it');
});

test('a session lasts 30 days, slides on use, survives a dashboard restart and ends on sign-out or revoke',()=>{
  const credentials=dashboardCredentials(join(directory,'session-state'),directory);
  const key=ownerKey(credentials),origin='https://desk.example.com',cookie='hf_owner_test';
  const now=Date.now();
  const first=new DashboardSessions(key,randomUUID(),credentials);
  const token=new URL(ownerLink(origin,key,(first as unknown as {instance:string}).instance,now)).searchParams.get('bootstrap')!;
  const signed=first.exchange(token,origin,now)!;
  assert.ok(signed);
  assert.match(sessionCookie(cookie,signed.credential,true),/; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000; Secure$/);
  assert.equal(SESSION_MS,30*86400_000);
  const request=(extra:Record<string,string>={})=>({headers:{cookie:cookie+'='+signed.credential,'x-hf-owner-origin':signed.proof,...extra}});
  assert.equal(first.isOwner(request(),cookie,origin,true),true);
  assert.ok(!readFileSync(join(credentials,'sessions.json'),'utf8').includes(signed.credential),'only a hash of the secret is stored');
  // A restarted dashboard (a new launch identity) reads the same sessions.
  const restarted=new DashboardSessions(key,randomUUID(),credentials);
  assert.equal(restarted.isOwner(request(),cookie,origin,true),true);
  assert.equal(restarted.renew(request(),cookie,origin,now+60_000),undefined,'a fresh session is not rewritten on every request');
  assert.equal(restarted.renew(request(),cookie,origin,now+2*3600_000),signed.credential,'an hour later its lifetime slides forward');
  assert.equal(restarted.isOwner(request(),cookie,origin,true),true);
  assert.equal(new DashboardSessions(key,randomUUID(),credentials).renew(request(),cookie,origin,now+31*86400_000),undefined,'30 days unused end it');
  assert.equal(restarted.isOwner(request(),cookie,'http://127.0.0.1:8240',true),false,'a session is bound to its origin');
  revokeSessions(credentials);
  assert.equal(restarted.isOwner(request(),cookie,origin,true),false,'revoke signs out every device at once');
  const again=restarted.exchange(new URL(ownerLink(origin,key,(restarted as unknown as {instance:string}).instance)).searchParams.get('bootstrap')!,origin)!;
  const own={headers:{cookie:cookie+'='+again.credential,'x-hf-owner-origin':again.proof}};
  assert.equal(restarted.signOut(own,cookie,origin),true);
  assert.equal(restarted.isOwner(own,cookie,origin,true),false);
});

test('revocation waits for an in-progress session mutation and removes its result',async()=>{
  const credentials=join(directory,'revoke-race');
  mkdirSync(credentials);
  const sessions=join(credentials,'sessions.json');
  writeFileSync(sessions,'{}');
  const lock=new DatabaseSync(sessions+'.lock');
  lock.exec('BEGIN IMMEDIATE');
  const module=new URL('../src/platform/dashboard-auth.ts',import.meta.url).href;
  const child=spawn(process.execPath,['--input-type=module','-e',
    `import {revokeSessions} from ${JSON.stringify(module)}; console.log('revoking'); revokeSessions(process.argv[1]);`,credentials],
    {windowsHide:true,stdio:['ignore','pipe','pipe']});
  const exited=once(child,'exit');
  try{
    assert.equal(String((await once(child.stdout,'data'))[0]).trim(),'revoking');
    assert.equal(await Promise.race([exited.then(()=>false),delay(400,true)]),true,'revocation waits for the writer');
    writeFileSync(sessions,'{"renewed":true}');
  }finally{lock.close();await exited;}
  assert.equal(child.exitCode,0);
  assert.equal(existsSync(sessions),false);
});

test('a Tailscale login signs in only through Tailscale Serve on a configured origin and only when allow-listed',()=>{
  const config={origins:['https://desk.example.com'],tailscaleUsers:['owner@example.com']};
  const request=(headers:Record<string,string>,remoteAddress='127.0.0.1')=>({headers,socket:{remoteAddress}}) as unknown as Parameters<typeof tailscaleOwner>[0];
  const served={host:'desk.example.com','tailscale-user-login':'Owner@Example.com','x-forwarded-for':'192.0.2.2'};
  assert.equal(tailscaleOwner(request(served),'https://desk.example.com',config),true);
  assert.equal(tailscaleOwner(request({...served,'tailscale-user-login':'other@example.com'}),'https://desk.example.com',config),false,'a login not on the list');
  assert.equal(tailscaleOwner(request(served,'192.0.2.2'),'https://desk.example.com',config),false,'a request that did not come through the local proxy');
  assert.equal(tailscaleOwner(request(served),'http://127.0.0.1:8240',config),false,'the header on an origin that is not configured');
  assert.equal(tailscaleOwner(request({...served,origin:'https://evil.example'}),'https://desk.example.com',config),false);
  assert.equal(tailscaleOwner(request(served),'https://desk.example.com',{...config,tailscaleUsers:[]}),false,'without an allow-list the link is the only way in');
  assert.deepEqual(parseDashboardConfig({origins:['https://desk.example.com'],tailscaleUsers:['owner@example.com']}),config);
  assert.throws(()=>parseDashboardConfig({origins:[],tailscaleUsers:['not a login']}),/tailscaleUsers/);
});

test('through the server: an allow-listed Tailscale login reads and acts without a link; anyone else is told they are signed out',async()=>{
  writeFileSync(join(app,'herdr-factory','config.json'),JSON.stringify({version:1,dashboard:{origins:[remoteOrigin],tailscaleUsers:['owner@example.com']}}));
  try{
    const served={host:'desk.example.com','x-forwarded-for':'192.0.2.2','x-forwarded-proto':'https'};
    assert.equal((await call('/api/dashboard',{headers:{...served,'tailscale-user-login':'owner@example.com'}})).status,200);
    assert.equal((await action({...served,'tailscale-user-login':'owner@example.com',origin:remoteOrigin})).status,200);
    const refused=await call('/api/dashboard',{headers:{...served,'tailscale-user-login':'other@example.com'}});
    assert.equal(refused.status,401);
    assert.deepEqual({...JSON.parse(refused.body),problem:undefined},{signedOut:true,problem:undefined,canonicalOrigin:local(),localSignIn:false,originConfigured:true,remote:true,tailscale:true,tailscaleLogin:true});
    assert.equal((await call('/',{headers:served})).status,200,'the page itself loads so it can say how to sign in');
    const used=await call('/?bootstrap=wrong',{headers:served});
    assert.equal(used.headers.location,'/?signin=expired');
  }finally{
    writeFileSync(join(app,'herdr-factory','config.json'),JSON.stringify({version:1,dashboard:{origins:[remoteOrigin]}}));
  }
});

test('a read-only preview answers every action itself and admits its own origin and tailnet login only for that instance',async()=>{
  const previewOrigin = 'https://preview.example.com:8443', login = 'owner@example.com';
  const env = {HF_DASHBOARD_ORIGINS:previewOrigin,HF_DASHBOARD_TAILSCALE_USERS:login};
  const start = async (extra:Record<string,string>) => {
    const child = spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--fixture',fixture,'--port','0','--launch-id',randomUUID()],
      {cwd:root,stdio:['ignore','pipe','inherit'],env:{...process.env,LOCALAPPDATA:app,...env,...extra}});
    return {child,at:await dashboardFixturePort(child)};
  };
  const ask = (at:number,path:string,options:{method?:string;body?:string}={}) => new Promise<{status:number;body:string}>((resolve,reject)=>{
    const sent = httpRequest({host:'127.0.0.1',port:at,path,method:options.method??'GET',headers:{host:new URL(previewOrigin).host,origin:previewOrigin,
      'content-type':'application/json','tailscale-user-login':login,'x-forwarded-for':'192.0.2.2'}},response=>{
      let text = '';response.on('data',chunk=>text+=chunk);response.on('end',()=>resolve({status:response.statusCode!,body:text}));
    });
    sent.once('error',reject);sent.end(options.body);
  });
  const preview = await start({HF_DASHBOARD_PREVIEW:'1'}), plain = await start({});
  try {
    assert.equal((await ask(preview.at,'/api/dashboard')).status,200,'the preview origin and login read without a link');
    assert.equal((await ask(preview.at,'/api/notifications')).status,403,'the preview changes no settings');
    assert.equal((await ask(plain.at,'/api/dashboard')).status,403,'without HF_DASHBOARD_PREVIEW the extra origin is ignored');
  } finally {
    for (const {child} of [preview,plain]) {const exited = once(child,'close');child.kill();await exited;}
  }
});

test('the Crucible logo, favicons, Apple touch icon and web app manifest are served to a signed-out phone',async()=>{
  const page=await call('/',{headers:{host:localHost()}});
  assert.match(page.body,/<title>Crucible<\/title>/);
  assert.match(page.body,/<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/);
  assert.match(page.body,/<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(page.body,/<img src="\/mark\.png" width="72" height="54"/);
  assert.match(String(page.headers['content-security-policy']),/manifest-src 'self'/);
  const manifest=await call('/manifest.webmanifest');
  assert.equal(manifest.status,200);
  assert.match(String(manifest.headers['content-type']),/^application\/manifest\+json/);
  const parsed=JSON.parse(manifest.body);
  assert.equal(parsed.name,'Crucible');
  assert.deepEqual(parsed.icons.map((icon:{sizes:string})=>icon.sizes),['192x192','512x512']);
  for(const path of ['/favicon.ico','/favicon-16.png','/favicon-32.png','/apple-touch-icon.png','/mark.png',...parsed.icons.map((icon:{src:string})=>icon.src)]){
    const icon=await call(path);
    assert.equal(icon.status,200,path);
    assert.match(String(icon.headers['content-type']),path.endsWith('.ico')?/^image\/x-icon$/:/^image\/png$/,path);
    assert.ok(icon.body.length>100,path);
  }
  // The page's own fonts are fetched once; everything else is read again on each visit.
  for(const [path,type] of [['/fonts/lora-400.ttf','font/ttf'],['/fonts/inter.woff2','font/woff2']] as const){
    assert.ok(page.body.includes(`href="${path}"`)&&(await call('/dashboard.css')).body.includes(`url(${path})`),path);
    const font=await call(path);
    assert.deepEqual([font.status,font.headers['content-type'],font.headers['cache-control']],[200,type,'max-age=31536000, immutable'],path);
  }
  assert.equal((await call('/dashboard.css')).headers['cache-control'],'no-store');
  assert.equal((await call('/goulash-mark.svg')).status,404);
});

const signIn=(extra:Record<string,string>={},body?:unknown)=>call('/api/local-signin',{method:'POST',headers:{'content-type':'application/json',host:localHost(),origin:local(),...extra},
  body:JSON.stringify(body)});
const nonce=async(headers:Record<string,string>={})=>JSON.parse((await call('/api/local-signin',{headers:{host:localHost(),...headers}})).body).nonce as string;

test('a browser on the machine that runs Crucible signs in from the page: loopback peer, owner Host and Origin, a single-use nonce, POST only (#903)',async()=>{
  const signedOut=JSON.parse((await call('/api/dashboard',{headers:{host:localHost()}})).body);
  assert.equal(signedOut.localSignIn,true,'the page is told it may offer the button');
  const first=await nonce();
  assert.match(first,/^[A-Za-z0-9_-]{43}\.\d+\.[A-Za-z0-9_-]+$/);
  assert.equal((await action({})).status,401,'a nonce alone is no session');
  const done=await signIn({},{kind:'local-signin',nonce:first});
  assert.equal(done.status,200);
  const proof=JSON.parse(done.body).proof as string;
  const cookie=String(done.headers['set-cookie']);
  assert.match(cookie,/^hf_owner_[0-9a-f]{16}=[^;]+; HttpOnly; SameSite=Strict; Path=\//);
  assert.equal((await action({cookie:cookie.split(';',1)[0]!,'x-hf-owner-origin':proof})).status,200,'the new session acts at the owner origin');
  assert.equal((await action({cookie:cookie.split(';',1)[0]!})).status,401,'the cookie still needs the origin proof');
  assert.equal((await signIn({},{kind:'local-signin',nonce:first})).status,409,'a nonce works once');
  const afterwards=JSON.parse((await call('/api/dashboard',{headers:{host:localHost(),cookie:cookie.split(';',1)[0]!,'x-hf-owner-origin':proof}})).body);
  assert.equal(afterwards.localSignIn,false,'a signed-in page is not offered the button');
  const told=async()=>JSON.parse((await call('/api/dashboard',{headers:{host:localHost(),cookie:cookie.split(';',1)[0]!,'x-hf-owner-origin':proof}})).body).snapshot?.banners
    ?.some((line:string)=>/signed in from the page.*no link.*crucible dashboard --revoke/.test(line));
  for(let attempt=0;attempt<60&&!await told();attempt++)await delay(250);
  assert.ok(await told(),'the owner is told a session opened without a link');
});

test('sign-in from the page refuses a wrong Host, Origin, proxy header, method, nonce or purpose (#903)',async()=>{
  const good=await nonce();
  assert.equal((await call('/api/local-signin',{method:'POST',headers:{'content-type':'application/json',host:'127.0.0.1:'+port,origin:'http://127.0.0.1:'+port},body:JSON.stringify({kind:'local-signin',nonce:good})})).status,403,'plain 127.0.0.1 is not the owner origin');
  assert.equal((await call('/api/local-signin',{headers:{host:'127.0.0.1:'+port}})).status,403);
  assert.equal((await call('/api/local-signin',{headers:{host:'desk.example.com'}})).status,401,'a configured external origin is answered as signed out, never signed in');
  assert.equal((await call('/api/local-signin',{method:'POST',headers:{'content-type':'application/json',host:'desk.example.com',origin:remoteOrigin},body:JSON.stringify({kind:'local-signin',nonce:good})})).status,401);
  assert.equal((await call('/api/local-signin',{headers:{host:'evil.example'}})).status,403,'a rebinding Host is refused');
  assert.equal((await signIn({origin:'http://evil.example'},{kind:'local-signin',nonce:good})).status,401,'a foreign Origin is not loopback');
  assert.equal((await signIn({origin:'http://127.0.0.1:'+port},{kind:'local-signin',nonce:good})).status,403,'a loopback Origin that is not the owner origin');
  assert.equal((await signIn({},undefined)).status,409,'no body');
  for (const header of ['x-forwarded-for','x-forwarded-host','x-real-ip','forwarded'])
    assert.equal((await signIn({[header]:'192.0.2.2'},{kind:'local-signin',nonce:good})).status,401,header+' marks a proxied request');
  assert.equal((await signIn({'content-type':'text/plain'},{kind:'local-signin',nonce:good})).status,403,'not JSON');
  assert.equal((await signIn({'sec-fetch-site':'cross-site'},{kind:'local-signin',nonce:good})).status,403);
  assert.equal((await call('/api/local-signin',{method:'PUT',headers:{host:localHost()}})).status,405);
  assert.equal((await signIn({},{kind:'local-signin',nonce:good.slice(0,-2)+'xx'})).status,409,'a forged signature');
  assert.equal((await signIn({},{kind:'local-signin',nonce:new URLSearchParams(bootstrap(local())).get('bootstrap')!})).status,409,'a sign-in link is not a nonce');
  const bootstrapped=await call('/?bootstrap='+encodeURIComponent(good),{headers:{host:localHost()}});
  assert.equal(bootstrapped.headers['set-cookie'],undefined,'a nonce is not a sign-in link');
  assert.equal((await signIn({},{kind:'local-signin',nonce:good})).status,200,'the nonce survived every refused attempt');
});

test('local sign-in is never granted to a non-loopback peer or a configured origin, whatever headers it sends (#903)',()=>{
  const origin=local(),host=localHost();
  const request=(headers:Record<string,string>,remoteAddress='127.0.0.1')=>({headers,socket:{remoteAddress}}) as unknown as Parameters<typeof localSignInAllowed>[0];
  assert.equal(localSignInAllowed(request({host}),origin,origin),true);
  assert.equal(localSignInAllowed(request({host,origin}),origin,origin),true);
  assert.equal(localSignInAllowed(request({host}),origin,origin),true);
  for (const address of ['192.0.2.2','::ffff:192.0.2.2','2001:db8::1','10.0.0.5',''])
    assert.equal(localSignInAllowed(request({host,origin},address),origin,origin),false,'peer '+address);
  assert.equal(localSignInAllowed(request({host,'x-forwarded-for':'127.0.0.1'},'192.0.2.2'),origin,origin),false,'X-Forwarded-For cannot make a remote peer local');
  assert.equal(localSignInAllowed(request({host,'x-forwarded-for':'127.0.0.1'}),origin,origin),false,'a loopback proxy is not the machine that runs Crucible');
  assert.equal(localSignInAllowed(request({host:'evil.example',origin}),origin,origin),false);
  assert.equal(localSignInAllowed(request({host:'127.0.0.1:'+port}),'http://127.0.0.1:'+port,origin),false);
  assert.equal(localSignInAllowed(request({host:'desk.example.com'}),remoteOrigin,origin),false);
  assert.equal(localSignInAllowed(request({host,origin:'http://evil.example'}),origin,origin),false);
});

test('the credentials of a new account are made together with its missing data folder',{skip:process.platform==='win32'&&'Windows always has %LOCALAPPDATA%'},t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-account-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const credentials=join(root,'.local','share','crucible-dashboard');
  assert.equal(ownerKey(credentials),ownerKey(credentials));
});

test('crucible dashboard --revoke signs out every session and takes no value',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-dashboard-revoke-')),state=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(state);
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const revoke=()=>execFileSync(process.execPath,[cli,'dashboard','--revoke','--state',state],
    {cwd:root,encoding:'utf8',stdio:'pipe'});
  const credentials=dashboardCredentials(state),origin='http://localhost:8240',now=Date.now();
  const sessions=new DashboardSessions(ownerKey(credentials),randomUUID(),credentials);
  assert.ok(sessions.exchangeLocal(sessions.localNonce(origin,now),origin,4321,now));
  assert.equal(sessions.recentLocalSessions(now).length,1);
  assert.match(revoke(),/Signed out every dashboard session/);
  assert.deepEqual(sessions.recentLocalSessions(now),[]);
});
