// Opt-in native worker/child guidance proof. Resume observes the same invocation.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {copilotCommand} from '../../src/agents/copilot.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {invocationTimeouts} from '../../src/platform/timeouts.ts';
import {roleResult} from '../../src/checks/role-result.ts';
import {testModelPreferences,requireTestModelSupport,assertTestLaunch,assertTestModelTree,testDelegatePlugin} from './model-policy.ts';

await requireTestModelSupport();

const adapter=new HerdrAdapter(),git=new GitDelivery();
const resume=process.argv.indexOf('--resume');
let control;
if(resume>=0){
  assert.ok(process.argv[resume+1],'Resume requires the retained fixture directory');
  control=JSON.parse(readFileSync(join(resolve(process.argv[resume+1]),'control.json'),'utf8'));
}else{
  mkdirSync(resolve('.factory'),{recursive:true});
  const root=mkdtempSync(resolve('.factory/worker-child-guidance-')),repo=join(root,'repo');mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'# Arithmetic contract\nFor input 5, arithmetic half returns 2.5.\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','contract');
  const base=await git.candidate(repo),id=randomUUID(),instructions=captureInstructions(root);
  mkdirSync(join(root,'artifacts'));
  const project={id:'child-guidance',repo,target:'main',checks:[],modelPreferences:testModelPreferences()};
  const job={id,project:project.id,generation:1,phase:'Working',effect:'result',dependencies:[],instructions,
    workspace:{path:repo,branch:'main',base},artifactDirectory:join(root,'artifacts'),
    outcome:'Assess the documented arithmetic contract using a delegated evidence lead and its independent witness. Preserve source.',
    acceptance:[
      'Launch a general-purpose evidence lead. The lead must launch a general-purpose witness to read README.md with a command and report the documented input and output.',
      'The lead collects the witness result and returns its evidence. Collect the lead result before returning the assessment.',
      'Preserve the source commit and identify the actual delegate results. This is a native delegation capability fixture, not a coding assignment.'
    ]};
  const command=copilotCommand('developer',job,project),policy=testDelegatePlugin(root);
  const invocation={...command,args:[...command.args,'--plugin-dir',policy],id,directory:join(root,'invocation'),cwd:repo,
    timeoutMs:invocationTimeouts(project).developer,agent:{role:'developer',name:'Developer · child guidance proof',task:job.outcome}};
  control={root,repo,base,instructions,invocation,delegatePolicy:1};writeFileSync(join(root,'control.json'),JSON.stringify(control,null,2));
}
console.log(JSON.stringify({root:control.root,invocation:control.invocation.id}));
assertTestLaunch(control.invocation.args);
assert.equal(control.delegatePolicy,1,'Retained fixture lacks the pre-dispatch test policy; preserve it and create a fresh run');
const handle=await adapter.launch(control.invocation);
let observed;
do{observed=await adapter.observe(handle);if(observed.state==='running')await setTimeout(1000);}while(observed.state==='running');
writeFileSync(join(control.root,'observation.json'),JSON.stringify(observed,null,2));
assert.equal(observed.state,'completed');assert.equal(observed.exitCode,0);
assertTestModelTree(control.root);
const events=readFileSync(join(control.invocation.directory,'stdout.log'),'utf8').split('\n').filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
const marker='Assigned factory instruction revision: '+control.instructions.revision;
const policy=JSON.parse(readFileSync(join(control.instructions.directory,'roles/native-delegation-policy.json'),'utf8')).content;
const inputs=events.filter(event=>event.type==='user.message'&&event.agentId);
const injected=inputs.filter(event=>inputs.find(input=>input.agentId===event.agentId)===event&&JSON.stringify(event.data).includes(marker)&&JSON.stringify(event.data).includes(policy));
const started=events.filter(event=>event.type==='subagent.started'&&event.agentId);
const calls=events.filter(event=>event.type==='tool.execution_start'&&event.data?.toolName==='task');
const nested=events.filter(event=>event.type==='tool.execution_start'&&event.agentId&&event.data?.toolName==='task');
const pairs=nested.flatMap(call=>{
  const lead=started.find(event=>event.agentId===call.agentId);
  const witness=started.find(event=>event.data.toolCallId===call.data.toolCallId);
  const rootCall=lead&&calls.find(event=>!event.agentId&&event.data.toolCallId===lead.data.toolCallId);
  return lead&&witness&&rootCall?[{lead:lead.agentId,witness:witness.agentId,rootCall,nestedCall:call}]:[];
});
assert.ok(pairs.length,'A root-assigned lead must actually launch an identified witness');
const completed=events.filter(event=>event.type==='subagent.completed'&&event.agentId);
const collected=[];
const receipt=call=>events.find(event=>event.type==='tool.execution_complete'&&event.data?.toolCallId===call.data.toolCallId&&event.data.success===true&&/2\.5/.test(event.data.result?.content??''));
const collection=(call,agent)=>{
  const answers=events.filter(event=>event.type==='assistant.message'&&event.agentId===agent&&/2\.5/.test(event.data?.content??''));
  return events.find(event=>{
    if(event.type!=='tool.execution_complete'||event.agentId!==call.agentId||event.data.success!==true)return false;
    const content=event.data.result?.content??'';
    const answer=answers.find(answer=>events.indexOf(answer)<events.indexOf(event)&&content.includes(answer.data.content.trim()));
    if(!answer)return false;
    if(event.data.toolCallId===call.data.toolCallId)return true;
    const read=events.find(start=>start.type==='tool.execution_start'&&start.agentId===call.agentId&&start.data.toolName==='read_agent'
      &&start.data.toolCallId===event.data.toolCallId&&start.data.arguments?.agent_id===agent);
    return read&&event.data.result?.detailedContent===`<agent ${agent} idle>`;
  });
};
for(const pair of pairs){
  for(const agent of [pair.lead,pair.witness]){
    assert.ok(injected.some(event=>event.agentId===agent),'The correlated lead and witness must each receive the captured policy and revision');
    assert.ok(completed.some(event=>event.agentId===agent),'Each correlated delegate must complete');
  }
  const commands=events.filter(event=>event.agentId===pair.witness&&event.type==='tool.execution_start'&&event.data?.toolName==='powershell'&&/README\.md/i.test(JSON.stringify(event.data.arguments)));
  const read=commands.map(receipt).find(Boolean);
  assert.ok(read,
    'The witness must actually read the arithmetic result with a successful command');
  collected.push(read.id);
  for(const [call,agent] of [[pair.rootCall,pair.lead],[pair.nestedCall,pair.witness]]){
    const returned=collection(call,agent);assert.ok(returned,'Each parent must collect its assigned delegate answer directly or through read_agent');collected.push(returned.id);
  }
}
const report=roleResult(control.invocation.directory);
assert.equal(report.candidate,control.base);assert.match(JSON.stringify(report.result),/2\.5/);
assert.equal(await git.candidate(control.repo),control.base);
writeFileSync(join(control.root,'proof.json'),JSON.stringify({invocation:control.invocation.id,revision:control.instructions.revision,
  source:control.base,injected:injected.map(event=>({id:event.id,agent:event.agentId})),nested:nested.map(event=>({id:event.id,agent:event.agentId})),
  completed:completed.map(event=>({id:event.id,agent:event.agentId})),pairs:pairs.map(pair=>({lead:pair.lead,witness:pair.witness,rootCall:pair.rootCall.id,nestedCall:pair.nestedCall.id})),collected,observed},null,2));
console.log('PROOF '+join(control.root,'proof.json'));
