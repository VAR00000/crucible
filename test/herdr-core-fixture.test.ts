import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {herdrCoreFixturePath,pinnedHerdrCore,prepareHerdrCore} from '../src/agents/herdr-core-fixture.ts';

const repository=fileURLToPath(new URL('..',import.meta.url));
const checkout=(t:import('node:test').TestContext)=>{
 const root=mkdtempSync(join(tmpdir(),'herdr-core-fixture-test-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 return root;
};

test('an explicit HERDR_CORE_PATH wins and nothing is installed, even on hosted CI',async t=>{
 const root=checkout(t);
 assert.equal(await prepareHerdrCore(root,{HERDR_CORE_PATH:'/chosen/hc',GITHUB_ACTIONS:'true'}),'/chosen/hc');
});

test('outside CI the default Herdr Core stays unless the fixture is installed',async t=>{
 const root=checkout(t);
 assert.equal(await prepareHerdrCore(root,{}),undefined);
 const fixture=herdrCoreFixturePath(root),record=join(fixture,'..','installed.json');
 mkdirSync(join(fixture,'..'),{recursive:true});
 writeFileSync(fixture,'');
 writeFileSync(record,JSON.stringify({version:'0.0.1'}));
 assert.equal(await prepareHerdrCore(root,{}),undefined,'a fixture from an older pin is ignored');
 writeFileSync(record,JSON.stringify({version:pinnedHerdrCore.version}));
 assert.equal(await prepareHerdrCore(root,{}),fixture);
 assert.match(fixture,process.platform==='win32'?/[\\/]hc\.exe$/:/\/hc$/,'leftover cleanup recognizes Herdr Core by its image name');
});

test('hosted CI fails clearly instead of skipping when Herdr Core cannot be installed',async t=>{
 const root=checkout(t);
 for(const env of [{GITHUB_ACTIONS:'true'},{CRUCIBLE_REQUIRE_HERDR_CORE:'1'}])
  await assert.rejects(prepareHerdrCore(root,{...env,HERDR_CORE_VERSION:'latest'}),
   /^Error: Herdr Core is required for this test run but could not be installed: HERDR_CORE_VERSION must be a major\.minor\.patch version$/);
});

test('an installed fixture of the pinned version is not downloaded again',async t=>{
 const root=checkout(t),fixture=herdrCoreFixturePath(root);
 mkdirSync(join(fixture,'..'),{recursive:true});
 writeFileSync(fixture,'');
 writeFileSync(join(fixture,'..','installed.json'),JSON.stringify({version:pinnedHerdrCore.version}));
 assert.equal(await prepareHerdrCore(root,{GITHUB_ACTIONS:'true'}),fixture);
});

test('hosted test files refuse to load without Herdr Core rather than skip its tests',t=>{
 const root=checkout(t),probe=join(root,'probe.ts');
 writeFileSync(probe,`await import(${JSON.stringify(new URL('./fixture-prerequisites.ts',import.meta.url).href)});`);
 const result=spawnSync(process.execPath,[probe],{cwd:repository,encoding:'utf8',
  env:{...process.env,GITHUB_ACTIONS:'true',HERDR_CORE_PATH:join(root,'missing-hc')}});
 assert.notEqual(result.status,0);
 assert.match(result.stderr,/Herdr Core is required for this test run but is missing at /);
});

test('every known Herdr Core failure skip names its follow-up issue',async()=>{
 const {herdrCoreSkip,herdrCoreTestSkip,knownHerdrCoreFailures}=await import('./fixture-prerequisites.ts');
 for(const [name,{reason,platform}] of Object.entries(knownHerdrCoreFailures)){
  assert.match(reason,/ \(#\d+\)$/,name);
  assert.equal(herdrCoreTestSkip(name),herdrCoreSkip||((!platform||platform===process.platform)&&reason));
 }
 assert.equal(herdrCoreTestSkip('an unlisted test'),herdrCoreSkip);
});

test('only an optional Linux Core fixture can skip a denied Unix socket', {skip: process.platform!=='linux'},t=>{
 const root=checkout(t),probe=join(root,'socket-probe.mjs');
 writeFileSync(probe,`import {Server} from 'node:net';
   Server.prototype.listen=function(){
     process.nextTick(()=>this.emit('error',Object.assign(Error('bind failed'),{code:process.argv[2]})));
     return this;
   };
   const {herdrCoreSkip}=await import(${JSON.stringify(new URL('./fixture-prerequisites.ts',import.meta.url).href)});
   console.log(herdrCoreSkip);`);
 const run=(code:string,env:NodeJS.ProcessEnv={})=>spawnSync(process.execPath,[probe,code],{cwd:repository,encoding:'utf8',
   env:{...process.env,HERDR_CORE_PATH:process.execPath,GITHUB_ACTIONS:'false',CRUCIBLE_REQUIRE_HERDR_CORE:'0',XDG_RUNTIME_DIR:root,...env}});
 const optional=run('EPERM');
 assert.equal(optional.status,0,optional.stderr);
 assert.match(optional.stdout,/Unix socket.*EPERM/);
 for(const env of [{GITHUB_ACTIONS:'true'},{CRUCIBLE_REQUIRE_HERDR_CORE:'1'}]){
   const required=run('EPERM',env);
   assert.notEqual(required.status,0);
   assert.match(required.stderr,/Herdr Core is required.*cannot bind a Unix socket/);
 }
 assert.notEqual(run('EADDRINUSE').status,0);
});
