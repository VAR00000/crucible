import './require-harness.ts';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,mkdirSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {copyBuiltWindowsJob} from './windows-job-fixture.ts';

for(const mode of ['idle','cold-idle','busy','child-idle','child-running','resumed-child','resumed-thinking','resumed-between-tools','policy-change','tampered-policy','reload-failure','retry','lost-ack','read-failure','activity-during-reload','activity-during-tasks'])test('native guidance refresh checkpoint: '+mode,async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-idle-guidance-')),install=join(root,'install'),state=join(root,'state');mkdirSync(install);mkdirSync(state);
  for(const folder of ['src','scripts','prompts','skills'])cpSync(resolve(folder),join(install,folder),{recursive:true});
  symlinkSync(resolve('node_modules'),join(install,'node_modules'),'junction');
  copyBuiltWindowsJob(install);
  const capture=await import(pathToFileURL(join(install,'src/contracts/engineering-skills.ts')).href);
  const {observeFactory}=await import(pathToFileURL(join(install,'src/frontend/native-notifications.ts')).href);
  const old=capture.captureInstructions(state),store=new FactoryStore(join(state,'factory.sqlite'));
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:'owner'},session=randomUUID();
    const intake=store.createNativeIntake('p',{session,owner,suppliedInstructions:old,
      loadedInstructions:{revision:old.revision,session,owner:owner.token,event:'old',observed:{id:'old',timestamp:'2026-11-05T00:00:00Z'}}});
    const job=store.accept({project:'p',effect:'result',outcome:'Retain assessment',acceptance:['Remain paused'],dependencies:[]});
    const paused=store.update(job.id,job.revision,'pause',{phase:'Paused',instructions:old});
    const directory=join(state,'native',intake.id);mkdirSync(join(directory,'plugin/agents'),{recursive:true});
    const prompt=join(directory,'plugin/agents/orchestrator.agent.md');writeFileSync(prompt,'old generated agent');
    const binding=join(directory,'binding.json');writeFileSync(binding,JSON.stringify({state,project:'p',intake:intake.id,session,...owner,bootstrap:'Load context'}));
    const role=join(install,'prompts/roles/native-orchestrator.md');writeFileSync(role,readFileSync(role,'utf8')+'\nUpdated fixture guidance.\n');
    if(mode==='policy-change'||mode==='tampered-policy'){
      const path=join(install,'prompts/roles/native-delegation-policy.json'),policy=JSON.parse(readFileSync(path,'utf8'));
      policy.content+='\nNew delegation policy.';writeFileSync(path,JSON.stringify(policy));
    }
    let reloads=0,reads=0,catalog='old generated agent';const logs:string[]=[];let emit:(event:any)=>void=()=>{};
    let connectedPolicy:()=>string=()=>'',finalPolicy='';
    await observeFactory(async(config:any)=>{
      connectedPolicy=()=>config.systemMessage.sections.tool_instructions.action('Preserve permissions.');
      assert.doesNotMatch(connectedPolicy(),/New delegation policy/);
      if(mode==='tampered-policy')writeFileSync(join(old.directory,'roles/native-delegation-policy.json'),readFileSync(join(install,'prompts/roles/native-delegation-policy.json'),'utf8'));
      const closeObserver=()=>{if(mode==='policy-change')finalPolicy=connectedPolicy();const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined}});};
      const retryDeadline=Date.now()+10000;
      const closeAfterRetry=()=>{
        const current=store.intake(intake.id);
        if((reloads<3||current.native!.suppliedInstructions!.revision===old.revision)&&Date.now()<retryDeadline){
          timer=setTimeout(closeAfterRetry,50);return;
        }
        closeObserver();
      };
      timer=setTimeout(mode==='retry'?closeAfterRetry:closeObserver,1500);
      return {sessionId:session,log:async(message:string)=>{logs.push(message);},
        rpc:{tasks:{list:async()=>{if(mode==='activity-during-tasks'){await Promise.resolve();emit({type:'user.message'});}return {tasks:mode.startsWith('resumed-')?[{id:'child',status:'running'}]:[]};}},model:{getCurrent:async()=>({modelId:'retained',reasoningEffort:'high'})},agent:{getCurrent:async()=>{
          if(mode==='read-failure'&&++reads===2)throw Error('Read after applied reload failed');
          return {agent:{id:'herdr-factory-ui:orchestrator'}};
        },reload:async()=>{
          reloads++;catalog=readFileSync(prompt,'utf8');
          if(mode==='lost-ack'&&reloads===1)throw Error('Reload applied before acknowledgment loss');
          if(mode==='activity-during-reload')emit({type:'user.message'});
          if(mode==='reload-failure'||(mode==='retry'&&reloads===1)){
            if(mode==='retry')setTimeout(()=>emit({type:'session.idle'}),100);
            throw Error('Fixture reload unavailable');
          }
        }}},
        on(handler:(event:any)=>void){emit=handler;
          if(mode==='child-running')handler({type:'subagent.started',data:{agentId:'child',toolCallId:'child-call',agentName:'research'}});
          if(mode.startsWith('resumed-')){
            handler({type:'subagent.started',agentId:'child',data:{toolCallId:'child-call'}});
            handler({type:'subagent.completed',agentId:'child',data:{toolCallId:'child-call'}});
            handler({type:'tool.execution_start',data:{toolCallId:'message',toolName:'write_agent',arguments:{agent_id:'child',message:'Follow up'}}});
            handler({type:'tool.execution_complete',data:{toolCallId:'message',success:true}});
            if(mode!=='resumed-thinking')handler({type:'tool.execution_start',agentId:'child',data:{toolCallId:'child-tool',toolName:'powershell'}});
            if(mode==='resumed-between-tools')handler({type:'tool.execution_complete',agentId:'child',data:{toolCallId:'child-tool',success:true}});
          }
          if(!['cold-idle','activity-during-tasks'].includes(mode))handler({type:'session.idle',...(mode==='child-idle'?{agentId:'child'}:{})});
          if(mode==='busy')handler({type:'user.message'});return ()=>{};}};
    },binding);
    if(mode==='policy-change')assert.match(finalPolicy,/New delegation policy/,'The existing SDK connection must transform with refreshed captured policy');
    assert.equal(reloads,mode==='retry'?3:['busy','child-idle','child-running','resumed-child','resumed-thinking','resumed-between-tools','tampered-policy','activity-during-tasks'].includes(mode)?0:['reload-failure','lost-ack','read-failure'].includes(mode)?2:1);
    const current=store.intake(intake.id),refreshed=['idle','cold-idle','retry','activity-during-reload','policy-change'].includes(mode);
    assert.equal(current.native!.suppliedInstructions!.revision!==old.revision,refreshed);
    assert.equal(current.native!.loadedInstructions?.revision,reloads?undefined:old.revision,'A potentially effective reload invalidates old loaded evidence');
    assert.deepEqual(store.get(job.id),paused);assert.deepEqual(current.messages,[]);
    if(refreshed)assert.ok(logs.some(message=>message.includes('guidance')&&message.includes('next')));
    else assert.equal(readFileSync(prompt,'utf8'),'old generated agent');
    if(['lost-ack','read-failure'].includes(mode))assert.equal(catalog,'old generated agent','Rollback must reconcile the runtime catalog, not only its file');
    if(mode==='activity-during-reload')assert.ok(logs.some(message=>message.includes('activity')&&message.includes('unverified')));
    if(mode==='reload-failure'||mode==='retry')assert.ok(logs.some(message=>message.includes('guidance refresh remains unfinished')));
    assert.doesNotMatch(readFileSync(join(old.directory,'roles/native-orchestrator.md'),'utf8'),/Updated fixture guidance/);
  }finally{if(timer)clearTimeout(timer);store.close();}
});
