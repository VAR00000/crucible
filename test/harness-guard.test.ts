import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempDisposableSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,relative,resolve,sep} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

for(const args of [[],['--test','--test-reporter=tap']])test(`the harness guard blocks ${args.length?'node --test':'node'} before a fixture starts`,()=>{
 assert.equal(process.env.HERDR_FACTORY_TEST_HARNESS,'1');
 using scratch=mkdtempDisposableSync(join(tmpdir(),'hf-harness-guard-'));
 const fixture=join(scratch.path,'guard-probe.test.mjs'),started=join(scratch.path,'started');
 const guard=new URL('./require-harness.ts',import.meta.url);
 writeFileSync(fixture,`import ${JSON.stringify(guard.href)};
 import {writeFileSync} from 'node:fs';
 writeFileSync(${JSON.stringify(started)},'started');`);
 const env={...process.env};
 delete env.HERDR_FACTORY_TEST_HARNESS;
 delete env.NODE_TEST_CONTEXT;
 const result=spawnSync(process.execPath,[...args,fixture],{env,encoding:'utf8',windowsHide:true,timeout:4_000});
 assert.ifError(result.error);
 assert.equal(result.status,1);
 const lines=`${result.stdout}${result.stderr}`.split(/\r?\n/).filter(line=>line.includes('Run this test through the harness'));
 const path=fixture.replaceAll('\\','/'),argument=/\s/.test(path)?JSON.stringify(path):path;
 assert.deepEqual(lines.map(line=>line.replace(/^# /,'')),[
  `Run this test through the harness with node test/run-tests.ts ${argument}`,
 ]);
 assert.equal(existsSync(started),false);
});

test('test entry points that can start services import the harness guard first',()=>{
 const tree=fileURLToPath(new URL('./',import.meta.url)),guard=join(tree,'require-harness.ts');
 const files=readdirSync(tree,{recursive:true,withFileTypes:true})
  .filter(entry=>entry.isFile()&&/\.[cm]?[jt]s$/.test(entry.name))
  .map(entry=>join(entry.parentPath,entry.name));
 const launch=/(?:node:child_process|dashboard-browser-fixture\.ts|['"\\/]dashboard\.[jt]s\b|\b(?:HerdrAdapter|herdrCoreExecutable|ensureDashboard|startDashboardPreview|sharedTemporalService|localTemporalDeployment|TestWorkflowEnvironment|runTemporalWorker|createFactoryWorker)\b)/;
 const guarded=files.map(file=>({file,source:readFileSync(file,'utf8')})).filter(({file,source})=>
  /\.test\.[cm]?[jt]s$/.test(file)||
  (/['"]node:test['"]/.test(source)&&/(?<!\.)\b(?:test|it|describe|suite)(?:\.(?:only|skip|todo))?\s*\(/.test(source))||
  /^Runtime\.install\(/m.test(source)
 ).filter(({file,source})=>
  relative(tree,file).startsWith('temporal'+sep)||source.includes('require-harness.ts')||launch.test(source));
 assert.ok(guarded.length);
 const firstImport=(file:string,source:string)=>{
  const contents=source.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/,'');
  const imported=/^import\s+(?:\{[^}]*\}\s+from\s+)?(['"])([^'"\r\n]+)\1/.exec(contents)?.[2];
  return imported&&resolve(dirname(file),imported);
 };
 const prerequisites=join(tree,'fixture-prerequisites.ts');
 const guardedPrerequisites=firstImport(prerequisites,readFileSync(prerequisites,'utf8'))===guard;
 const missing=guarded.filter(({file,source})=>{
  const imported=firstImport(file,source);
  return imported!==guard&&!(guardedPrerequisites&&imported===prerequisites);
 });
 assert.deepEqual(missing.map(({file})=>relative(tree,file)),[]);
});
