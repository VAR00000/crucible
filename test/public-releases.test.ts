import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync,mkdtempSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setImmediate as flush, setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import * as releases from '../src/install/public-releases.ts';

const published = (tag_name:string, prerelease=false, draft=false) => ({tag_name,prerelease,draft});
const response = (body:unknown) => new Response(JSON.stringify(body));

function releaseTokens(t:TestContext, gh?:string, github?:string):void {
  for (const [key,value] of [['GH_TOKEN',gh],['GITHUB_TOKEN',github]] as const) {
    const previous = process.env[key];
    const set = (token:string|undefined) => {
      if (token === undefined) delete process.env[key];
      else process.env[key] = token;
    };
    set(value);
    t.after(()=>set(previous));
  }
}

test('public release discovery uses the stable endpoint and ignores drafts and non-canary pre-releases', async t=>{
  releaseTokens(t);
  const request:typeof fetch = async (input,init) => {
    const url = new URL(String(input));
    assert.equal(url.host,'api.github.com');
    assert.equal(init?.credentials,'omit');
    assert.equal(init?.redirect,'error');
    assert.equal(new Headers(init?.headers).get('authorization'),null);
    if(url.pathname.endsWith('/latest')) return response(published('v2.0.0'));
    return response([published('v2.2.0-canary.20261204',true,true),published('v2.2.0-preview',true),
      published('v2.1.0'),published('v2.2.0-canary.20261203',true),published('v2.2.0-canary.20261203.2',true),
      published('v2.2.0-canary.20261203.10',true),published('v2.2.0-canary.20261202',true)]);
  };
  assert.equal(await releases.latestPublishedRelease('stable',request),'v2.0.0');
  assert.equal(await releases.latestPublishedRelease('canary',request),'v2.2.0-canary.20261203.10');
  await assert.rejects(releases.latestPublishedRelease('stable',async()=>response(published('v2.1.0-canary.20261203.2',true))),/No published stable/);
});

test('release discovery prefers GH_TOKEN and falls back to GITHUB_TOKEN',async t=>{
  releaseTokens(t,'preferred-fixture-token','fallback-fixture-token');
  const authorizations:(string|null)[] = [];
  const request:typeof fetch = async (input,init) => {
    assert.equal(new URL(String(input)).origin,'https://api.github.com');
    authorizations.push(new Headers(init?.headers).get('authorization'));
    return response(published('v2.0.0'));
  };
  await releases.latestPublishedRelease('stable',request);
  delete process.env.GH_TOKEN;
  await releases.latestPublishedRelease('stable',request);
  assert.deepEqual(authorizations,['Bearer preferred-fixture-token','Bearer fallback-fixture-token']);
});

test('authenticated release discovery refuses redirects to another host',async t=>{
  releaseTokens(t,'release-fixture-token');
  const origins:string[] = [];
  await assert.rejects(releases.latestPublishedRelease('stable',async (input,init)=>{
    origins.push(new URL(String(input)).origin);
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer release-fixture-token');
    assert.equal(init?.redirect,'error');
    return Response.redirect('https://elsewhere.invalid/releases');
  }),{message:'The public stable release check failed (HTTP 302).'});
  assert.deepEqual(origins,['https://api.github.com']);
});

const rateLimitTime = Date.UTC(2026,11,6);
for (const [status,headers,wait] of [
  [403,{'x-ratelimit-reset':String(rateLimitTime/1000+3)},3_000],
  [429,{'retry-after':'90','x-ratelimit-reset':String(rateLimitTime/1000+3)},60_000],
] as const) {
  test(`release discovery retries HTTP ${status} after the bounded rate-limit delay`,async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:rateLimitTime});
    let attempts = 0;
    const check = releases.latestPublishedRelease('stable',async()=>++attempts === 1
      ? new Response(null,{status,headers}) : response(published('v2.0.0')));
    void check.catch(()=>{});
    await flush();
    t.mock.timers.tick(wait-1);
    await flush();
    assert.equal(attempts,1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(attempts,2);
    assert.equal(await check,'v2.0.0');
  });
}

test('release discovery reports the second HTTP 403 without exposing the token',async t=>{
  const token = 'release-fixture-token';
  releaseTokens(t,token);
  let attempts = 0;
  await assert.rejects(releases.latestPublishedRelease('stable',async()=>{
    attempts++;
    return new Response(token,{status:403,headers:{'retry-after':'0'}});
  }),{message:'The public stable release check failed (HTTP 403).'});
  assert.equal(attempts,2);
});

test('release discovery does not expose authenticated request errors',async t=>{
  const token = 'release-fixture-token';
  releaseTokens(t,token);
  await assert.rejects(releases.latestPublishedRelease('stable',async()=>{
    throw Error(`Invalid Authorization header: Bearer ${token}`);
  }),error=>error instanceof Error && !error.message.includes(token) && error.cause === undefined);
});

test('release discovery bounds streamed responses and does not expose malformed content',async()=>{
  const start = Buffer.from('{"tag_name":"v2.1.0","draft":false,"prerelease":false,"body":"');
  let chunks = 0, cancelled = false;
  const oversized = () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (chunks++ === 0) controller.enqueue(start);
      else if (chunks <= 64) controller.enqueue(Buffer.alloc(128*1024,'x'));
      else { controller.enqueue(Buffer.from('"}')); controller.close(); }
    },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(releases.latestPublishedRelease('stable',async()=>oversized(),{singleRequest:true}),/response is too large/i);
  assert.ok(cancelled && chunks < 64);
  await assert.rejects(releases.latestPublishedRelease('stable',async()=>new Response('opaque fixture instructions')),
    {message:'The public release response is invalid.'});
  await assert.rejects(releases.latestPublishedRelease('stable',async()=>response(published('v2.1.0\n'))),/No published stable/);
});

test('the automatic lookup can finish after the requesting process has exited',async t=>{
  const root = mkdtempSync(join(tmpdir(),'crucible-background-check-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'.factory'));
  const gate = join(root,'proceed'), mock = join(root,'mock-fetch.mjs');
  writeFileSync(mock,`
    import {existsSync} from 'node:fs';
    import {setTimeout as delay} from 'node:timers/promises';
    globalThis.fetch = async (_url,{signal}) => {
      while (!existsSync(process.env.RELEASE_CHECK_GATE)) await delay(10,undefined,{signal});
      return new Response(JSON.stringify({tag_name:'v2.1.0',draft:false,prerelease:false,body:'Fixture text'}));
    };
  `);
  const now = new Date(), module = new URL('../src/install/public-releases.ts',import.meta.url).href;
  const caller = await promisify(execFile)(process.execPath,['--input-type=module','-e',`
    import {dailyReleaseNotice,launchReleaseCheck} from ${JSON.stringify(module)};
    const notice = await dailyReleaseNotice(process.argv[1],'2.0.0','stable',{
      now:new Date(process.argv[2]),launch:launchReleaseCheck,
    });
    console.log(notice.status);
  `,root,now.toISOString()],{windowsHide:true,timeout:6000,env:{...process.env,
    NODE_OPTIONS:'--import='+pathToFileURL(mock).href,RELEASE_CHECK_GATE:gate}});
  assert.equal(caller.stdout.trim(),'checking');
  writeFileSync(gate,'');
  const cached = () => releases.dailyReleaseNotice(root,'2.0.0','stable',{now,lookup:async()=>assert.fail('Repeat request')});
  const deadline = Date.now()+6000;
  let notice = await cached();
  while (notice.status==='checking' && Date.now()<deadline) {await delay(20);notice=await cached();}
  assert.deepEqual(notice,{status:'available',version:'2.1.0'});
});

test('automatic checks share one request per UTC day and make no request when disabled',async t=>{
  const root = mkdtempSync(join(tmpdir(),'crucible-release-notice-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const directory = join(root,'.factory');
  mkdirSync(directory);
  let requests = 0;
  const now = new Date('2026-12-02T18:00:00Z');
  const lookup = async (channel:string, singleRequest:boolean) => {
    assert.equal(channel,'stable');
    assert.equal(singleRequest,true);
    requests++;
    return 'v2.1.0';
  };
  const check = (enabled:boolean) => releases.dailyReleaseNotice(root,'2.0.0','stable',{enabled,now,lookup});
  assert.equal((await check(false)).status,'disabled');
  assert.deepEqual(readdirSync(directory),[]);
  await Promise.all([check(true),check(true)]);
  assert.deepEqual(await check(true),{status:'available',version:'2.1.0'});
  assert.equal(requests,1);
  assert.equal((await releases.dailyReleaseNotice(root,'2.1.0-canary.20261202','canary',{now,lookup})).status,'unavailable');
  assert.equal((await check(false)).status,'disabled');
  assert.equal(requests,1);
  now.setUTCDate(3);
  assert.equal((await check(true)).status,'available');
  assert.equal(requests,2);
});
