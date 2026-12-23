import './require-harness.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {nativeDelegationSystemMessage} from '../src/guard/native-delegation-policy.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {nativeModelPlugin} from '../src/agents/native-worker-model.ts';

test('native delegation customization preserves tool and security rules while removing workload-size exclusions',()=>{
  const original='Keep tool permissions.\nFor all other reviews, audits, and summaries whose total evidence fits a single direct read, handle them directly; never delegate such work or split it by labeled area, angle, or subsystem, regardless of rigor or separate files.\n'
    +'Delegate only work needing substantial separate context; directly handle simple lookups and known-file/immediate-output work.\n'
    +'Do not delegate work you can finish in five or fewer direct tool calls. Do not relaunch agents that return no useful output; continue directly.\nPreserve user authorization.';
  const config=nativeDelegationSystemMessage(captureInstructions(mkdtempSync(join(tmpdir(),'hf-policy-'))))!;
  assert.equal(config.mode,'customize');
  assert.deepEqual(Object.keys(config.sections),['tool_instructions']);
  const changed=config.sections.tool_instructions.action(original);
  assert.ok(!changed.includes('never delegate such work'));
  assert.ok(!changed.includes('Delegate only work needing substantial'));
  assert.ok(!changed.includes('five or fewer'));
  assert.ok(changed.includes('Keep tool permissions.'));
  assert.ok(changed.includes('Do not relaunch agents that return no useful output; continue directly.'));
  assert.ok(changed.includes('Preserve user authorization.'));
  assert.match(changed,/selected method/);assert.match(changed,/independent/);
  assert.equal(config.sections.tool_instructions.action(changed),changed,'Repeated extension joins preserve the same policy');
});

test('replacement processes retain captured delegation guidance after an installation update',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-policy-retention-')),install=join(root,'install');
  for(const folder of ['src','scripts','prompts','skills'])cpSync(resolve(folder),join(install,folder),{recursive:true});
  symlinkSync(resolve('node_modules'),join(install,'node_modules'),'junction');
  const policy=join(install,'prompts/roles/native-delegation-policy.json');
  const first={exclusions:['Old workload restriction.'],content:'Required independent contexts: policy A.'};
  writeFileSync(policy,JSON.stringify(first));
  const module=pathToFileURL(join(install,'src/contracts/engineering-skills.ts')).href;
  const capture=()=>JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',
    `import {captureInstructions} from ${JSON.stringify(module)}; console.log(JSON.stringify(captureInstructions(process.argv[1])));`,join(root,'state')],{encoding:'utf8'}));
  const before=capture();
  writeFileSync(policy,JSON.stringify({...first,content:'Required independent contexts: policy B.'}));
  const after=capture();
  assert.notEqual(before.revision,after.revision,'A policy update must change the captured instruction revision');
  const render=(snapshot:unknown)=>execFileSync(process.execPath,['--input-type=module','-e',
    `import {nativeDelegationSystemMessage} from ${JSON.stringify(pathToFileURL(join(install,'src/guard/native-delegation-policy.ts')).href)};
    const config=nativeDelegationSystemMessage(JSON.parse(process.argv[1])); console.log(config.sections.tool_instructions.action('Old workload restriction. Preserve permissions.'));`,JSON.stringify(snapshot)],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  assert.match(render(before),/policy A/);assert.doesNotMatch(render(before),/policy B|Old workload restriction/);
  assert.match(render(after),/policy B/);
  // Run the generated worker extension in a replacement process. The SDK double
  // records the actual join configuration; it makes no claim about native use.
  const worker=join(root,'replacement'),sdk=join(worker,'node_modules/@github/copilot-sdk');mkdirSync(sdk,{recursive:true});
  writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
  const observed=join(worker,'joined-policy.txt');
  writeFileSync(join(sdk,'extension.mjs'),`import {writeFileSync} from 'node:fs'; export async function joinSession(config){
    writeFileSync(${JSON.stringify(observed)},config.systemMessage.sections.tool_instructions.action('Old workload restriction. Preserve permissions.'));
    writeFileSync(${JSON.stringify(observed+'.child')},JSON.stringify(config.hooks.onSubagentStart({agentName:'reviewer'})));
    throw Error('End configuration probe');}`);
  const plugin=execFileSync(process.execPath,['--input-type=module','-e',
    `import {nativeModelPlugin} from ${JSON.stringify(pathToFileURL(join(install,'src/agents/native-worker-model.ts')).href)};
    console.log(nativeModelPlugin(process.argv[1],'replacement',JSON.parse(process.argv[2])));`,worker,JSON.stringify(before)],{encoding:'utf8'}).trim();
  execFileSync(process.execPath,[join(plugin,'com.github.copilot/extensions/model-observer/extension.mjs')],{stdio:'pipe'});
  assert.match(readFileSync(observed,'utf8'),/policy A/);assert.doesNotMatch(readFileSync(observed,'utf8'),/policy B|Old workload restriction/);
  const child=JSON.parse(readFileSync(observed+'.child','utf8'));
  assert.match(child.additionalContext,/policy A/);assert.doesNotMatch(child.additionalContext,/policy B/);
  assert.ok(child.additionalContext.includes(before.revision),'Child guidance identifies the assigned revision');
  writeFileSync(join(before.directory,'roles/native-delegation-policy.json'),readFileSync(policy));
  assert.throws(()=>render(before),/differs from its assigned revision/);
  assert.throws(()=>nativeModelPlugin(join(root,'tampered-worker'),'tampered',before),/differs from its assigned revision/,
    'Invalid required guidance must stop worker preparation before the native process starts');
});

test('legacy workers retain their policy while a connected foreground can receive an updated snapshot',()=>{
  assert.equal(nativeDelegationSystemMessage(),undefined);
  const snapshot=captureInstructions(mkdtempSync(join(tmpdir(),'hf-legacy-policy-')));
  const file=join(snapshot.directory,'instructions.json'),manifest=JSON.parse(readFileSync(file,'utf8'));
  manifest.files=manifest.files.filter((entry:{path:string})=>entry.path!=='roles/native-delegation-policy.json');
  writeFileSync(file,JSON.stringify(manifest));
  const legacy={...snapshot,revision:createHash('sha256').update(JSON.stringify(manifest.files)).digest('hex')};
  assert.equal(nativeDelegationSystemMessage(legacy),undefined,'An unlisted policy file cannot become assigned guidance');
  let current=legacy;
  const foreground=nativeDelegationSystemMessage(legacy,()=>current);
  assert.ok(foreground,'A connected foreground must be able to receive its first policy at a later refresh');
  assert.equal(foreground.sections.tool_instructions.action('Preserve permissions.'),'Preserve permissions.');
  current=captureInstructions(mkdtempSync(join(tmpdir(),'hf-current-policy-')));
  assert.match(foreground.sections.tool_instructions.action('Preserve permissions.'),/Factory delegation/);
});
