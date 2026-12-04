import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {copyCopilotTestSettings,assertCopilotSettingsPreserved} from './live/copilot-settings.ts';

test('isolated Copilot qualification retains current and legacy settings without copying login files',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-settings-')),source=join(root,'source'),isolated=join(root,'isolated');
 mkdirSync(source);mkdirSync(isolated);
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 const legacy='// Settings moved to settings.json.\n{}\n';
 const settings=JSON.stringify({disabledSkills:['private-skill'],deniedTools:['forbidden-tool'],experimental:true},null,2)+'\n';
 writeFileSync(join(source,'config.json'),legacy);writeFileSync(join(source,'settings.json'),settings);
 writeFileSync(join(source,'authentication.json'),'PRIVATE LOGIN SENTINEL');
 const snapshot=copyCopilotTestSettings(source,isolated);
 assert.equal(existsSync(join(isolated,'settings.json')),true,'Modern native settings must survive isolation');
 assert.equal(readFileSync(join(isolated,'settings.json'),'utf8'),settings);
 assert.equal(readFileSync(join(isolated,'config.json'),'utf8'),legacy);
 assert.equal(existsSync(join(isolated,'authentication.json')),false);
 writeFileSync(join(isolated,'settings.json'),'fixture-owned updates');assertCopilotSettingsPreserved(snapshot);
 writeFileSync(join(source,'settings.json'),'changed user policy');
 assert.throws(()=>assertCopilotSettingsPreserved(snapshot),/User Copilot settings changed/);
});

test('settings preparation refuses the original home and an invented empty policy',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-settings-')),source=join(root,'source'),isolated=join(root,'isolated');
 mkdirSync(source);mkdirSync(isolated);
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 assert.throws(()=>copyCopilotTestSettings(source,isolated),/settings are unavailable/);
 writeFileSync(join(source,'settings.json'),'real native settings');
 assert.throws(()=>copyCopilotTestSettings(source,source),/separate isolated home/);
 assert.equal(readFileSync(join(source,'settings.json'),'utf8'),'real native settings');
});

test('a newly created user settings file invalidates the preservation evidence',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-settings-')),source=join(root,'source'),isolated=join(root,'isolated');
 mkdirSync(source);mkdirSync(isolated);
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 writeFileSync(join(source,'config.json'),'legacy settings');
 const snapshot=copyCopilotTestSettings(source,isolated);assertCopilotSettingsPreserved(snapshot);
 writeFileSync(join(source,'settings.json'),'new user policy');
 assert.throws(()=>assertCopilotSettingsPreserved(snapshot),/User Copilot settings changed/);
});

test('the installed policy path accepts a modern settings-only fixture home',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-settings-')),home=join(root,'home'),marker=join(root,'installed');mkdirSync(home);
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 writeFileSync(join(home,'settings.json'),JSON.stringify({disabledSkills:['private-skill']}));
 // A deterministic installer consumes the real plugin-install arguments; no provider is launched.
 writeFileSync(join(root,'plugin'),"require('node:assert/strict').equal(process.argv[2],'install');require('node:fs').writeFileSync(process.env.HF_TEST_INSTALL_MARKER,process.argv[3]);");
 const script=`import {installTestDelegatePolicy} from ${JSON.stringify(new URL('./live/model-policy.ts',import.meta.url).href)};
  process.env.COPILOT_EXECUTABLE=process.execPath;installTestDelegatePolicy(${JSON.stringify(home)},${JSON.stringify(root)});`;
 execFileSync(process.execPath,['--input-type=module','-e',script],{cwd:root,windowsHide:true,timeout:5000,
  env:{...process.env,HF_TEST_INSTALL_MARKER:marker}});
 assert.equal(readFileSync(marker,'utf8'),join(root,'test-model-policy'));
 assert.equal(existsSync(join(home,'config.json')),false,'Do not invent a legacy configuration');
 assert.equal(readFileSync(join(home,'settings.json'),'utf8'),JSON.stringify({disabledSkills:['private-skill']}));
});
