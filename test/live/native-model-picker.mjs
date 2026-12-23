import {testModel} from '../../src/install/test-model.ts';
import {installTestDelegatePolicy,requireTestModelSupport,assertTestJournal} from './model-policy.ts';
// Installed native picker qualification. Creates only its own repository/space.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout} from 'node:timers/promises';
import {herdrApp} from '../../src/agents/herdr-view.ts';
import {nativeModelPlugin,retainedNativeModel} from '../../src/agents/native-worker-model.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

await requireTestModelSupport();
const root=mkdtempSync(join(tmpdir(),'hf-native-picker-')),repo=join(root,'repo'),id=randomUUID();mkdirSync(repo);
const home=join(root,'copilot');mkdirSync(home);
const originalConfig=join(process.env.COPILOT_HOME??join(process.env.USERPROFILE,'.copilot'),'config.json');
const originalSettings=readFileSync(originalConfig);
copyFileSync(originalConfig,join(home,'config.json'));
installTestDelegatePolicy(home,root);
const launcher=join(root,'launch.mjs');
writeFileSync(launcher,`import {spawnSync} from 'node:child_process';const child=spawnSync('copilot.exe',process.argv.slice(2),{stdio:'inherit',windowsHide:true,env:{...process.env,COPILOT_HOME:${JSON.stringify(home)}}});if(child.error)throw child.error;process.exit(child.status??1);`);
const git=new GitDelivery(),run=promisify(execFile),core=defaultHerdrCorePath();
const hc=async(...args)=>JSON.parse((await run(core,args,{windowsHide:true,timeout:15000,maxBuffer:4*1024*1024})).stdout);
const until=async check=>{const end=Date.now()+90000;while(Date.now()<end){if(await check())return;await setTimeout(100);}throw Error('Picker observation timed out: '+root);};
await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Picker fixture');await git.command(repo,'config','user.email','proof@example.invalid');
writeFileSync(join(repo,'README.md'),'Preserve this source.');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
const base=await git.target({repo,target:'main'}),before=await herdrApp('status');let space;
try{
  space=await herdrApp('space.new',{name:'Native model picker proof',folder:repo,machine:'',argv:[process.execPath,launcher,'--session-id',id,
    '--model',testModel.modelId,'--reasoning-effort','low','--plugin-dir',nativeModelPlugin(root,id),'--experimental','--yolo',
    '-i','Reply with READY. Do not use tools or modify files.']});
  const layout=await herdrApp('ls'),pane=layout.spaces.find(item=>item.id===space.space).tabs[0].terminals[0];
  const journal=join(home,'session-state',id,'events.jsonl');
  writeFileSync(join(root,'control.json'),JSON.stringify({root,id,base,space,pane}));console.log(JSON.stringify({root,id}));
  await until(async()=>existsSync(journal)&&readFileSync(journal,'utf8').includes('assistant.turn_end'));
  await until(async()=>{
    try{await hc('send','--json',pane.terminal,'/model');return true;}
    catch(error){if(String(error.stderr).includes('nothing was typed'))return false;throw error;}
  });
  let picker;
  await until(async()=>{picker=(await hc('read','--json',pane.terminal)).text;return picker.includes('Search models');});
  writeFileSync(join(root,'picker-before.txt'),picker);
  const modelLabel=testModel.modelId.replaceAll('.','\\.').replaceAll('-','[ -]');
  const selectedLow=new RegExp(`^\\s*❯ ${modelLabel}\\s.*${testModel.reasoningEffort}`,'im');
  const appliedModel=new RegExp(`\\b${modelLabel}\\b`,'i');
  for(let step=0;step<30&&!selectedLow.test(picker);step++){
    await hc('keys','--json',pane.terminal,'down');
    picker=(await hc('read','--json',pane.terminal)).text;
  }
  assert.match(picker,selectedLow,'Select the visible row for the configured test model and effort');
  writeFileSync(join(root,'picker-selected.txt'),picker);
  await hc('keys','--json',pane.terminal,'enter');
  let selected;
  await until(async()=>{
    selected=(await hc('read','--json',pane.terminal)).text;
    return !selected.includes('Search models')&&appliedModel.test(selected)
      &&retainedNativeModel(root,id)?.modelId===testModel.modelId&&retainedNativeModel(root,id)?.reasoningEffort==='low';
  });
  writeFileSync(join(root,'picker-applied.txt'),selected);
  await herdrApp('space.close',{id:space.space,confirmed:true});space=undefined;
  const choice=retainedNativeModel(root,id);assert.deepEqual(choice,{modelId:testModel.modelId,reasoningEffort:'low'});
  assert.equal(await git.target({repo,target:'main'}),base);assert.equal(await git.command(repo,'status','--porcelain'),'');
  const events=readFileSync(journal,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(event=>event.type==='session.model_change');
  assert.ok(events.some(event=>event.data.source==='model_picker'&&event.data.newModel===testModel.modelId
    &&event.data.reasoningEffort==='low'),'Native journal must confirm the picker applied the selected pair');
  assertTestJournal(journal);
  assert.deepEqual(readFileSync(originalConfig),originalSettings,'The picker must preserve saved user settings');
  writeFileSync(join(root,'proof.json'),JSON.stringify({root,id,base,choice,events,scope:'Idle native picker test model/Low reselection only; observed selection retained after closure. Does not qualify switching to a different model, immediate closure or an active turn.'},null,2));
}finally{
  if(space)await herdrApp('space.close',{id:space.space,confirmed:true});
  if(before.focused_pane)await herdrApp('pane.focus',{pane:before.focused_pane}).catch(()=>{});
}
