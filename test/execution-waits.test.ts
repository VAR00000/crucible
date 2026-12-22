import './require-harness.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {captureInstructions,engineeringGuidance,readInstructionResource} from '../src/contracts/engineering-skills.ts';

// The Developer contract states its own wait rule and the native Orchestrator's operations reference repeats it;
// the shared file goes to the remaining profile.
const roles=['verifier'] as const;
test('fresh role bundles expose their captured command-wait guidance inline and through exact references',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-waits-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const snapshot=captureInstructions(root),resource=readInstructionResource(snapshot,'roles/execution-waits.md');
 for(const role of roles){
  assert.ok(engineeringGuidance(role,snapshot).prompt.includes(resource.content),`${role} receives the captured shared guidance`);
  assert.ok(engineeringGuidance(role,snapshot,{referencesOnly:true}).prompt.includes(resource.path),`${role} can read the exact captured resource`);
 }
 for(const role of ['developer','intake','native'] as const)assert.ok(!engineeringGuidance(role,snapshot).prompt.includes(resource.content));
 const operations=readInstructionResource(snapshot,'roles/engineering-operations.md');
 assert.match(operations.content,/interruptible tool wait of 30–45 seconds, never above 60\. Silence or a timeout does not prove termination: inspect the handle/);
 assert.ok(engineeringGuidance('native',snapshot).prompt.includes('Requested operations reference: '+operations.path.replaceAll('\\','/')),'The native Orchestrator is given the exact reference');
 assert.match(readInstructionResource(snapshot,'roles/developer.md').content,/interruptible tool wait of 30–45 seconds, never above 60[^\r\n]*Silence or a timeout does not prove termination: inspect the handle/);
});

test('an older retained instruction bundle stays usable without importing newly installed wait guidance',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-old-waits-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const snapshot=captureInstructions(root),path=join(snapshot.directory,'instructions.json');
 const waitContent=readInstructionResource(snapshot,'roles/execution-waits.md').content;
 const prompts=new Map(roles.map(role=>[role,engineeringGuidance(role,snapshot).prompt]));
 const manifest=JSON.parse(readFileSync(path,'utf8')) as {files:{path:string;sha256:string}[]};
 manifest.files=manifest.files.filter(file=>file.path!=='roles/execution-waits.md');
 writeFileSync(path,JSON.stringify(manifest));
 const removed=join(snapshot.directory,'roles/execution-waits.md');if(existsSync(removed))unlinkSync(removed);
 const legacy={directory:snapshot.directory,revision:createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex')};
 for(const role of roles){
  const prompt=engineeringGuidance(role,legacy).prompt;
  assert.ok(prompt.includes('Pinned engineering skills:'));
  assert.doesNotMatch(prompt,/Waiting for owned commands/,'An old assignment keeps its captured instruction set');
  const expected=prompts.get(role)!.replace(`Captured instruction revision: ${snapshot.revision}`,`Captured instruction revision: ${legacy.revision}`)
   .replace(`\n\n${waitContent}`,'');
  assert.ok(prompt===expected,'Adding wait guidance preserves the exact earlier prompt bytes for retained assignments');
 }
 assert.throws(()=>readInstructionResource(legacy,'roles/execution-waits.md'),/outside the captured instruction manifest/);
 writeFileSync(removed,'Unassigned waiting instructions');
 for(const role of roles)assert.ok(!engineeringGuidance(role,legacy).prompt.includes('Unassigned waiting instructions'),
  'An extra unmanifested file cannot add instructions to an older assignment');
});
