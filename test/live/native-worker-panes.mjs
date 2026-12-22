// Installed Herdr desktop acceptance; creates and removes only its own space.
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,existsSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {setTimeout} from 'node:timers/promises';
import {FactoryStore} from '../../src/store.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {herdrApp,openInvocationView,openWorkerView} from '../../src/agents/herdr-view.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {roleInvocationPolicy} from '../../src/guard/role-invocation-policy.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const root=mkdtempSync(resolve('.factory/worker-panes-')),store=new FactoryStore(join(root,'factory.sqlite')),adapter=new HerdrAdapter();
const before=await herdrApp('status');let space;
const handles=[];
const foregroundJob=randomUUID();
try{
  await new GitDelivery().command(root,'init','-b','main');
  const project={id:'fixture',repo:root,target:'main',checks:[]};
  const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
  const foreground=join(root,'foreground.mjs');
  writeFileSync(foreground,`import {observeCodexPaneStatus,reportFactoryPane} from ${JSON.stringify(new URL('../../src/platform/terminal-appearance.ts',import.meta.url).href)};
    import {attachWorkerJob} from ${JSON.stringify(new URL('../../src/platform/windows-job.ts',import.meta.url).href)};
    import {processIdentity} from ${JSON.stringify(new URL('../../src/platform/process-identity.ts',import.meta.url).href)};
    attachWorkerJob(${JSON.stringify(foregroundJob)},process.pid,processIdentity(process.pid));
    const pane={role:'Orchestrator',title:'Orchestrator · Factory fixture'};
    reportFactoryPane(pane.role,'idle',pane.title);
    observeCodexPaneStatus(${JSON.stringify(core)},process.env.HC_TERMINAL_ID,pane,new AbortController().signal,error=>{throw error;});
    process.stdout.write('\x1b]7501;state=blocked:app=codex:kind=permission\x07');
    console.log('Foreground fixture ready');setInterval(()=>{},1000);`);
  space=await herdrApp('space.new',{name:'Factory worker pane check',folder:root,machine:'',
    argv:[process.execPath,foreground]});
  const layout=await herdrApp('ls'),tab=layout.spaces.find(item=>item.id===space.space).tabs[0],anchor=tab.terminals[0];
  store.registerProject(project);
  store.createNativeIntake('fixture',{session:randomUUID(),owner:{pid:process.pid,identity:processIdentity(process.pid),token:randomUUID(),space:space.space,terminal:anchor.terminal}});
  const proof=[];
  const details=address=>JSON.parse(execFileSync(core,['get','--json',address],{encoding:'utf8',windowsHide:true}));
  for(const role of ['developer','verifier']){
    const task=role==='developer'?'Fix Dataverse reads':'Check retry behavior';
    let job=store.accept({project:'fixture',outcome:task,acceptance:['Each role is an actual Herdr session'],dependencies:[]});
    const id=randomUUID(),spec={id,directory:join(root,id),cwd:root,executable:process.execPath,
      args:['-e',`console.log('${role} executing in this terminal');setInterval(()=>{},1000)`],
      ...roleInvocationPolicy(role,job,project,anchor.terminal)};
    const handle=await adapter.launch(spec);
    handles.push(handle);
    const output=join(spec.directory,'stdout.log'),ready=Date.now()+15000;
    while(Date.now()<ready&&(!existsSync(output)||!readFileSync(output,'utf8').includes(role+' executing in this terminal')))await setTimeout(100);
    assert.ok(existsSync(output)&&readFileSync(output,'utf8').includes(role+' executing in this terminal'),'Wait for the actual terminal program before attaching it');
    job=store.update(job.id,job.revision,'fixture-started',{phase:role==='developer'?'Working':'Verifying',invocation:{kind:role,spec,handle}});
    const opened=await openWorkerView(store,root,job.id,space.space,true);
    assert.equal(opened,handle.address,'Open the actual execution terminal, never start a watch process');
    await setTimeout(500);
    const shown=await herdrApp('ls'),pane=shown.spaces.find(item=>item.id===space.space).tabs.flatMap(tab=>tab.terminals).find(p=>p.terminal===handle.address);
    assert.ok(pane,'The source agent is visible in its own pane');
    assert.equal(await openWorkerView(store,root,job.id,space.space,true),handle.address,'Repeated observation does not duplicate the pane');
    const detail=details(handle.address),label=role==='developer'?'Developer':'Verifier';
    assert.equal(detail.status.app,label);
    assert.equal(detail.status.title,`${label} · ${task}`);
    assert.equal(detail.status.msg,task);
    assert.ok(detail.name.startsWith(role+'-'+task.split(' ')[0].toLowerCase()+'-'));
    assert.equal(detail.labels['factory-invocation'],id);
    proof.push({role,invocation:id,terminal:handle.address,pane:pane.pane,title:detail.status.title,task,pid:detail.pid});
  }
  assert.notEqual(proof[0].terminal,proof[1].terminal);
  await herdrApp('pane.focus',{pane:proof[1].pane});
  for(const item of proof){
    await herdrApp('terminal.park',{terminal:item.terminal});
    assert.equal(await openInvocationView(item.invocation,item.terminal,anchor.terminal),item.terminal);
    assert.equal(details(item.terminal).pid,item.pid);
  }
  await herdrApp('tab.rename',{id:tab.id,name:'Shared fixture location'});
  const renamed=(await herdrApp('ls')).spaces.find(item=>item.id===space.space).tabs.find(item=>item.id===tab.id);
  assert.equal(renamed.name,'Shared fixture location');
  assert.deepEqual(new Set(renamed.terminals.map(pane=>pane.terminal)),new Set([anchor.terminal,...proof.map(item=>item.terminal)]));
  const foregroundStatus=details(anchor.terminal).status;
  assert.deepEqual({app:foregroundStatus.app,title:foregroundStatus.title,state:foregroundStatus.state,kind:foregroundStatus.kind},
    {app:'Orchestrator',title:'Orchestrator · Factory fixture',state:'blocked',kind:'permission'});
  for(const item of proof)assert.equal(details(item.terminal).status.title,item.title);
  const screenshot=join(root,'shared-tab.png');
  execFileSync(process.env.HERDR_APP_PATH??join(process.env.LOCALAPPDATA,'Programs/herdr-app/herdr-app.exe'),['shot',screenshot],{windowsHide:true});
  writeFileSync(join(root,'proof.json'),JSON.stringify({tab:tab.id,orchestrator:anchor.terminal,proof,screenshot},null,2));
  console.log(JSON.stringify({root,proof,screenshot}));
}finally{
  for(const handle of handles)await adapter.stop(handle);
  if(inspectWorkerJob(foregroundJob)>0)inspectWorkerJob(foregroundJob,true);
  if(space?.space)await herdrApp('space.close',{id:space.space,confirmed:true});
  if(before.focused_pane)await herdrApp('pane.focus',{pane:before.focused_pane}).catch(()=>{});
  store.close();
}
