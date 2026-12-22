import './require-harness.ts';
import assert from 'node:assert/strict';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {captureInstructions,readInstructionResource} from '../src/contracts/engineering-skills.ts';
import {nativeModelPlugin} from '../src/agents/native-worker-model.ts';
import {copyBuiltWindowsJob} from './windows-job-fixture.ts';

test('native worker plugin exposes adapted TDD and its pinned supporting files to native skill discovery',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-worker-skills-')),snapshot=captureInstructions(root);
 const plugin=nativeModelPlugin(root,'owned',snapshot);
 const original=join(snapshot.directory,'vendor/matt-pocock/.github/skills/tdd');
 assert.equal(readFileSync(join(plugin,'skills/tdd/tests.md'),'utf8'),readFileSync(join(original,'tests.md'),'utf8'));
 assert.equal(readFileSync(join(plugin,'skills/tdd/mocking.md'),'utf8'),readFileSync(join(original,'mocking.md'),'utf8'));
 for(const name of ['implement','tdd','code-review']){
  const method=readFileSync(join(plugin,'skills',name,'SKILL.md'),'utf8');
  assert.equal(method,readFileSync(join(snapshot.directory,'roles/skills',name,'SKILL.md'),'utf8'));
  assert.equal(method,readFileSync(join(snapshot.directory,'skills',name,'SKILL.md'),'utf8'));
  assert.notEqual(method,readFileSync(join(snapshot.directory,'vendor/matt-pocock/.github/skills',name,'SKILL.md'),'utf8'));
  const resource=readInstructionResource(snapshot,`skills/${name}/SKILL.md`);
  assert.equal(resource.content,method);assert.equal(resource.revision,snapshot.revision);
 }
 const graph=readInstructionResource(snapshot,'skills/codebase-memory/SKILL.md');
 assert.equal(readFileSync(join(plugin,'skills/codebase-memory/SKILL.md'),'utf8'),graph.content);
 assert.match(graph.content,/search_graph[\s\S]*trace_path[\s\S]*get_code_snippet/);
});

test('adapted methods retain their assigned bytes across installation updates and reject missing sources',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-adapted-skills-')),install=join(root,'install');
 try{
  mkdirSync(join(install,'src'),{recursive:true});
  for(const module of ['contracts/engineering-skills.ts','platform/remove-owned-directory.ts','platform/path-identity.ts','platform/windows-job.ts','platform/project-git-environment.ts','platform/windows-long-paths.ts','platform/helper-executable.ts'])
   cpSync(resolve('src',module),join(install,'src',module),{recursive:true});
  copyBuiltWindowsJob(install);
  for(const directory of ['prompts','skills'])cpSync(resolve(directory),join(install,directory),{recursive:true});
  const methods=await import(pathToFileURL(join(install,'src/contracts/engineering-skills.ts')).href);
  const assigned=methods.captureInstructions(root),before=methods.engineeringMethods('developer',assigned).prompt;
  const path=join(install,'skills/worker/implement/SKILL.md'),original=readFileSync(path,'utf8');
  writeFileSync(path,original+'\nUpdated implementation method.\n');
  const next=methods.captureInstructions(root);
  assert.notEqual(next.revision,assigned.revision);
  assert.equal(methods.engineeringMethods('developer',assigned).prompt,before);
  assert.match(methods.engineeringMethods('developer',next).prompt,/Updated implementation method/);
  const plugin=join(root,'plugin');methods.installNativeSkills(plugin,assigned);
  assert.equal(readFileSync(join(plugin,'skills/implement/SKILL.md'),'utf8'),original);
  unlinkSync(join(install,'skills/worker/code-review/SKILL.md'));
  assert.throws(()=>methods.captureInstructions(root),/ENOENT/,'A new capture cannot silently substitute the raw upstream review');
  writeFileSync(join(assigned.directory,'skills/implement/SKILL.md'),'Changed assigned method');
  assert.throws(()=>methods.installNativeSkills(plugin,assigned),/differs from its assigned revision/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
