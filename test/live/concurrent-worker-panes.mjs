// Installed Herdr acceptance: concurrent attachment must respect each parent.
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {herdrApp,openInvocationView} from '../../src/agents/herdr-view.ts';

const root=mkdtempSync(resolve('.factory/concurrent-panes-')),adapter=new HerdrAdapter();
const before=await herdrApp('status'),members=[];
try{
  for(const name of ['First','Second']){
    const space=await herdrApp('space.new',{name:'Concurrent pane '+name,folder:root,machine:'',argv:[process.execPath,'-e','setInterval(()=>{},1000)']});
    const layout=await herdrApp('ls'),tab=layout.spaces.find(item=>item.id===space.space).tabs[0],anchor=tab.terminals[0];
    const id=randomUUID(),spec={id,directory:join(root,id),cwd:root,executable:process.execPath,args:['-e','setInterval(()=>{},1000)'],
      agent:{role:'developer',name:'Concurrent '+name,parent:anchor.terminal}};
    const member={space,tab:tab.id,anchor,spec};members.push(member);member.handle=await adapter.launch(spec);
  }
  const first=members[0];
  await assert.rejects(openInvocationView(first.spec.id,first.handle.address,'missing-parent'),/Open the Orchestrator pane/);
  await assert.rejects(openInvocationView(first.spec.id,first.handle.address,first.anchor.terminal,AbortSignal.abort()),/abort/i);
  const unattached=await herdrApp('ls');
  assert.ok(!unattached.spaces.flatMap(space=>space.tabs).flatMap(tab=>tab.terminals).some(pane=>pane.terminal===first.handle.address));
  if(process.argv.includes('--processes')){
    const helper=new URL('../../src/agents/herdr-view.ts',import.meta.url).href;
    await Promise.all(members.map(member=>promisify(execFile)(process.execPath,['--input-type=module','-e',`
      import {openInvocationView} from ${JSON.stringify(helper)};
      import {setTimeout} from 'node:timers/promises';
      const deadline=Date.now()+15000;let failure;
      while(Date.now()<deadline){try{if(await openInvocationView(...JSON.parse(process.argv[1])))process.exit(0);}catch(error){failure=error;}
        await setTimeout(100);}
      throw failure??Error('Pane never appeared');`,JSON.stringify([member.spec.id,member.handle.address,member.anchor.terminal])],{windowsHide:true,timeout:20000})));
  }else await Promise.all(members.map(member=>openInvocationView(member.spec.id,member.handle.address,member.anchor.terminal)));
  const layout=await herdrApp('ls');
  for(const member of members){
    const space=layout.spaces.find(item=>item.id===member.space.space),tab=space.tabs.find(item=>item.id===member.tab);
    assert.equal(tab.terminals.filter(item=>item.terminal===member.handle.address).length,1,'Each worker must appear once beside its own parent');
  }
  writeFileSync(join(root,'proof.json'),JSON.stringify({members,layout},null,2));console.log(root);
}finally{
  for(const member of members){if(member.handle)await adapter.stop(member.handle);await herdrApp('space.close',{id:member.space.space,confirmed:true});}
  if(before.focused_pane)await herdrApp('pane.focus',{pane:before.focused_pane}).catch(()=>{});
}
