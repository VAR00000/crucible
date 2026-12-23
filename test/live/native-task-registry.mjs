// Opt-in actual SDK task-state proof, including a resumed delegate.
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {copilotCommand} from '../../src/agents/copilot.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {invocationTimeouts} from '../../src/platform/timeouts.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {testModelPreferences,requireTestModelSupport,assertTestLaunch,assertTestModelTree} from './model-policy.ts';

await requireTestModelSupport();

const git=new GitDelivery(),adapter=new HerdrAdapter();let control;
if(process.argv[2]==='--resume')control=JSON.parse(readFileSync(join(resolve(process.argv[3]),'control.json'),'utf8'));
else{
  const root=mkdtempSync(resolve('.factory/native-task-registry-')),repo=join(root,'repo');mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Registry fixture: preserve this source.\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const base=await git.candidate(repo),id=randomUUID(),instructions=captureInstructions(root);
  const output=join(root,'registry.json'),ready=join(root,'ready.txt'),release=join(root,'release.txt');
  const plugin=join(root,'registry-probe'),entry=join(plugin,'com.github.copilot/extensions/registry-probe');mkdirSync(entry,{recursive:true});
  writeFileSync(join(plugin,'plugin.json'),JSON.stringify({$schema:'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',name:'registry-probe',version:'0.1.0'}));
  // The held command is fixture-owned; its filesystem effects stay outside source.
  const held=`Get-Content -LiteralPath 'README.md'; @{pid=$PID;identity=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks.ToString()} | ConvertTo-Json -Compress | Set-Content -LiteralPath '${ready.replaceAll("'","''")}'; while (-not (Test-Path -LiteralPath '${release.replaceAll("'","''")}')) { Start-Sleep -Milliseconds 200 }; Write-Output 'registry-released'`;
  writeFileSync(join(entry,'extension.mjs'),`
    import {joinSession} from '@github/copilot-sdk/extension';
    import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
    import {processIdentity} from ${JSON.stringify(new URL('../../src/platform/process-identity.ts',import.meta.url).href)};
    import {configureTestDelegates,testModel} from ${JSON.stringify(new URL('./model-policy.ts',import.meta.url).href)};
    import {setTimeout} from 'node:timers/promises';
    const output=${JSON.stringify(output)},release=${JSON.stringify(release)};
    const record=value=>{writeFileSync(output+'.tmp',JSON.stringify(value));renameSync(output+'.tmp',output);};
    let session,agent,unsubscribe;const lifecycle=[];
    try{
      session=await joinSession({tools:[]});
      const configured=await configureTestDelegates(session);
      if(!configured.includes('general-purpose'))throw Error('Native registry witness type is unavailable for explicit test model/Low');
      unsubscribe=session.on(event=>{if(event.agentId&&event.type.startsWith('subagent.'))lifecycle.push({type:event.type,agent:event.agentId,id:event.id,timestamp:event.timestamp});});
      const wait=async predicate=>{for(;;){const value=await predicate();if(value)return value;await setTimeout(100);}};
      const started=await session.rpc.tasks.startAgent({agentType:'general-purpose',model:testModel.modelId,name:'Registry witness',prompt:'Read README.md using a command, preserve source and return REGISTRY_READY. Do not delegate.'});
      agent=started.agentId;
      const task=async()=>{
        const value=(await session.rpc.tasks.list()).tasks.find(item=>item.id===agent);
        if(value&&['failed','cancelled'].includes(value.status))throw Error('Witness task '+value.status);
        return value;
      };
      const before=await wait(async()=>{const value=await task();return value&&['idle','completed'].includes(value.status)&&value;});
      const sent=await session.rpc.tasks.sendMessage({id:agent,message:${JSON.stringify('Run this single PowerShell command and await its completion, then return REGISTRY_RESUMED. Preserve source and do not delegate. Command: '+held)}});
      if(!sent.sent)throw Error(sent.error??'Follow-up was not sent');
      const resumed=await wait(async()=>{const value=await task();return value?.status==='running'&&value;});
      await wait(async()=>{
        if(existsSync(${JSON.stringify(ready)}))return true;
        const value=await task();
        if(!value||['idle','completed'].includes(value.status))throw Error('Witness ended without the held-command artifact');
        return false;
      });
      const holding=await task();if(holding?.status!=='running')throw Error('Held delegate was not reported running');
      const {pid,identity}=JSON.parse(readFileSync(${JSON.stringify(ready)},'utf8'));
      if(!identity||processIdentity(pid)!==identity)throw Error('Held command process identity unavailable');
      writeFileSync(${JSON.stringify(join(root,'held-command.json'))},JSON.stringify({pid,identity}));
      writeFileSync(release,'release fixture command');
      const after=await wait(async()=>{const value=await task();return value&&['idle','completed'].includes(value.status)&&value;});
      record({session:session.sessionId,agent,configured,before:before.status,resumed:resumed.status,holding:holding.status,after:after.status,command:{pid,identity},lifecycle});
    }catch(error){writeFileSync(release,'release on failure');if(session&&agent)await session.rpc.tasks.cancel({id:agent}).catch(()=>{});record({error:String(error),agent,lifecycle});}
    finally{unsubscribe?.();}
  `);
  const project={id:'registry',repo,target:'main',checks:[],modelPreferences:testModelPreferences()};
  const job={id,project:project.id,generation:1,phase:'Working',effect:'result',dependencies:[],instructions,
    workspace:{path:repo,branch:'main',base},artifactDirectory:root,
    outcome:'Observe the fixture-owned SDK background-task registry probe and report its recorded result.',
    acceptance:[`Wait for ${output} to exist using a read-only polling command, then read it and return the recorded result. The fixture extension launches and resumes its own witness. Preserve source; do not launch additional delegates or write the probe result yourself.`]};
  const command=copilotCommand('developer',job,project);
  const invocation={...command,id,directory:join(root,'invocation'),cwd:repo,args:[...command.args,'--plugin-dir',plugin],
    timeoutMs:invocationTimeouts(project).developer,agent:{role:'developer',name:'Developer · native registry probe',task:job.outcome}};
  control={root,repo,base,id,output,invocation,delegatePolicy:1};writeFileSync(join(root,'control.json'),JSON.stringify(control,null,2));
}
console.log(JSON.stringify({root:control.root,invocation:control.id}));
assertTestLaunch(control.invocation.args);
assert.equal(control.delegatePolicy,1,'Retained registry fixture lacks pre-dispatch test model/Low setup; preserve it and create a fresh test');
const handle=await adapter.launch(control.invocation);let observed;
do{observed=await adapter.observe(handle);if(observed.state==='running')await setTimeout(1000);}while(observed.state==='running');
writeFileSync(join(control.root,'observation.json'),JSON.stringify(observed,null,2));
let proof;
try{
assert.equal(observed.state,'completed');assert.equal(observed.exitCode,0);assert.ok(existsSync(control.output));
const result=JSON.parse(readFileSync(control.output,'utf8'));assert.equal(result.error,undefined);
assert.equal(result.session,control.id);assert.equal(result.resumed,'running');assert.equal(result.holding,'running');
assert.ok(['idle','completed'].includes(result.before)&&['idle','completed'].includes(result.after));
const events=readFileSync(join(control.invocation.directory,'stdout.log'),'utf8').split('\n').filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
const command=events.find(event=>event.agentId===result.agent&&event.type==='tool.execution_start'
  &&JSON.stringify(event.data?.arguments).includes('ready.txt'));
assert.ok(command,'The resumed delegate must actually execute the held command');
const completed=events.find(event=>event.agentId===result.agent&&event.type==='tool.execution_complete'
  &&event.data?.toolCallId===command.data.toolCallId&&event.data.success===true&&event.data.result?.content?.includes('registry-released'));
assert.ok(completed,'The held command must finish after release');
assert.notEqual(processIdentity(result.command.pid),result.command.identity,'The held command process must exit');
assert.equal(await git.candidate(control.repo),control.base);assert.equal(await git.command(control.repo,'status','--porcelain'),'');
proof={base:control.base,...result,commandEvents:[command.id,completed.id]};
}finally{
  // Observation failures while still running preserve the invocation for resume;
  // this cleanup runs only after an authoritative terminal observation.
  writeFileSync(join(control.root,'release.txt'),'terminal cleanup');
  await adapter.stop(handle);
  const held=join(control.root,'held-command.json');
  const ready=join(control.root,'ready.txt');
  const saved=existsSync(held)?JSON.parse(readFileSync(held,'utf8')):
    (existsSync(control.output)?JSON.parse(readFileSync(control.output,'utf8')).command:undefined)
    ??(existsSync(ready)?JSON.parse(readFileSync(ready,'utf8')):undefined);
  if(saved?.pid&&saved?.identity){
    const end=Date.now()+15000;
    while(processIdentity(saved.pid)===saved.identity&&Date.now()<end)await setTimeout(100);
    assert.notEqual(processIdentity(saved.pid),saved.identity,'Terminal cleanup must release the recorded command process');
  }
}
assertTestModelTree(control.root);
writeFileSync(join(control.root,'proof.json'),JSON.stringify(proof,null,2));
console.log('PROOF '+join(control.root,'proof.json'));
