// Explicit native desktop qualification; no provider or model inference.
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {herdrApp,openInvocationView,releaseInvocationView} from '../../src/agents/herdr-view.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';

const root=mkdtempSync(resolve('.factory/completion-handoff-')),execution=new HerdrAdapter(),before=await herdrApp('status');
let space,handle;
const panes=layout=>layout.spaces.flatMap(s=>s.tabs.flatMap(t=>t.terminals));
try{
 space=await herdrApp('space.new',{name:'Factory completion handoff proof',folder:root,machine:''});
 const anchor=(await herdrApp('ls')).spaces.find(s=>s.id===space.space).tabs[0].terminals[0];
 const id=randomUUID(),finish=join(root,'finish');
 handle=await execution.launch({id,directory:join(root,id),cwd:root,executable:process.execPath,
  args:['-e',`const fs=require('node:fs');console.log('ready');setInterval(()=>{if(fs.existsSync(${JSON.stringify(finish)}))process.exit(0)},100)`],timeoutMs:0,
  agent:{role:'developer',name:'Developer · completion proof',parent:anchor.terminal}});
 const attachmentDeadline=Date.now()+10000;
 for(;;){
  try{await openInvocationView(id,handle.address,anchor.terminal);break;}
  catch(error){
   if(!String(error.stdout??'').includes('no running terminal')||Date.now()>=attachmentDeadline)throw error;
   await setTimeout(200); // A newly opened desktop can lag the Core's terminal inventory.
  }
 }
 const worker=panes(await herdrApp('ls')).find(p=>p.terminal===handle.address);assert.ok(worker);
 await herdrApp('pane.focus',{pane:worker.pane});writeFileSync(finish,'finish');
 let result;const end=Date.now()+15000;
 do{result=await execution.observe(handle);if(result.state!=='running')break;await setTimeout(100);}while(Date.now()<end);
 assert.equal(result.state,'completed');assert.equal(result.exitCode,0);
 await releaseInvocationView(id,handle.address,anchor.terminal);
 assert.ok(!panes(await herdrApp('ls')).some(p=>p.terminal===handle.address));
 assert.equal((await herdrApp('status')).focused_pane,anchor.pane);
 for(const [file,key] of [['started.json','wrapper'],['child.json','child']]){
  const record=JSON.parse(readFileSync(join(handle.directory,file),'utf8'));
  assert.notEqual(processIdentity(record[key+'Pid']),record[key+'Identity']);
 }
 writeFileSync(join(root,'proof.json'),JSON.stringify({invocation:id,terminal:handle.address,result,parked:true,parentFocused:true,processesStopped:true,modelTurns:0}));
 console.log(JSON.stringify({root,passed:true,modelTurns:0}));
}finally{
 if(handle)await execution.stop(handle);
 if(space?.space)await herdrApp('space.close',{id:space.space,confirmed:true});
 if(before.focused_pane)await herdrApp('pane.focus',{pane:before.focused_pane}).catch(()=>{});
}
