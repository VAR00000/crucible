import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {publicPolicyDigest,publicProviderLauncherSource,claimPublicProviderRun} from './live/public-provider-policy.ts';

test('generated public launcher checks policy before entering the CLI and always releases its lifetime',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-public-provider-')),home=join(root,'home'),app=join(root,'appdata');
 mkdirSync(home);mkdirSync(join(app,'herdr-factory'),{recursive:true});
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 const put=(name:string,contents:string)=>{const path=join(root,name);writeFileSync(path,contents);return path;};
 const prefix=put('codex-prefix.exe','deterministic prefix bytes'),native=put('codex-native.exe','deterministic native bytes'),
  catalog=put('catalog.json','{}'),copilot=put('copilot.exe','deterministic Copilot bytes'),plugin=put('plugin.mjs','deterministic policy bytes');
 const sourceSettings=put('user-settings.json','retained original settings');
 writeFileSync(join(home,'settings.json'),JSON.stringify({enabledPlugins:{}}));
 const marker=join(root,'entered'),cli=put('stand-in.mjs',`import {appendFileSync} from 'node:fs';appendFileSync(${JSON.stringify(marker)},${JSON.stringify('entered\n')});`);
 const hash=(path:string)=>({path,sha256:publicPolicyDigest(path)}),expected={cli:'codex' as const,model:testModel.modelId,reasoning:'low'};
 const control={root,home,app,core:'unused-native-core',guarded:{command:{executable:prefix,args:[]},files:[hash(prefix)],sourceFiles:[],
  native:{executable:native,sha256:publicPolicyDigest(native)},catalog:hash(catalog)},nativeTestPolicy:{catalog,sha256:publicPolicyDigest(catalog)},
  copilot:{executable:copilot,sha256:publicPolicyDigest(copilot),files:[hash(plugin)],userSettings:{files:[hash(sourceSettings)]}},providerHashes:[]};
 const configuration=join(app,'herdr-factory/config.json'),run=promisify(execFile);
 const launch=async()=>{
  const lifetime={job:randomUUID(),owner:join(root,randomUUID()+'.json')},file=join(root,randomUUID()+'.mjs');
  writeFileSync(file,publicProviderLauncherSource(control,lifetime,[process.execPath,cli],process.env.PATH!,expected));
  try{await run(process.execPath,[file],{windowsHide:true,timeout:10000});}
  finally{assert.equal(inspectWorkerJob(lifetime.job),-1,'The generated process and descendants must stop on success or rejection');}
 };
 writeFileSync(configuration,JSON.stringify({version:1,default:expected}));await launch();
 assert.equal(readFileSync(marker,'utf8'),'entered\n');
 writeFileSync(configuration,JSON.stringify({version:1,default:{...expected,model:'gpt-6.1-sol'}}));
 await assert.rejects(launch);assert.equal(readFileSync(marker,'utf8'),'entered\n','A changed root model must not enter the CLI');
 writeFileSync(configuration,JSON.stringify({version:1,default:expected}));writeFileSync(plugin,'changed delegate policy');
 await assert.rejects(launch);assert.equal(readFileSync(marker,'utf8'),'entered\n','A changed delegate guard must not enter the CLI');
});

test('a losing public test controller cannot overwrite the existing run claim',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-public-provider-'));
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 const run=promisify(execFile),source=`import {claimPublicProviderRun} from ${JSON.stringify(new URL('./live/public-provider-policy.ts',import.meta.url).href)};
  claimPublicProviderRun(process.argv[1]);`;
 const results=await Promise.allSettled([run(process.execPath,['--input-type=module','-e',source,root],{windowsHide:true,timeout:10000}),
  run(process.execPath,['--input-type=module','-e',source,root],{windowsHide:true,timeout:10000})]);
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal(results.filter(result=>result.status==='rejected').length,1);
 const file=join(root,'run-started.json'),before=readFileSync(file);
 assert.throws(()=>claimPublicProviderRun(root),{code:'EEXIST'});assert.deepEqual(readFileSync(file),before);
});
