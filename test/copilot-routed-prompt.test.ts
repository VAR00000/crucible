import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { admitRoutedCopilotPrompt, assertRoutedCopilotModelProgress, claimRoutedCopilotWitness, readRoutedCopilotWitness } from './live/copilot-routed-prompt.ts';
import {assertTestModelEvents} from './live/model-policy.ts';

test('routed Copilot admits only one exact grant after fresh root and delegate readback', async () => {
 const directory=mkdtempSync(join(tmpdir(),'hf-routed-prompt-'));
 const session=randomUUID(),prompt='Read the exact fixture assignment';
 const binding={session,grant:join(directory,'grant.json'),ready:join(directory,'ready.json')};
 const expected={model:testModel.modelId,effortLevel:'low',modelPolicy:'required'};
 const choice=async()=>({modelId:testModel.modelId,reasoningEffort:'low'});
 const agents=async()=>({'general-purpose':expected});
 const admit=(input=prompt,active=session,root=choice,delegates=agents)=>admitRoutedCopilotPrompt(binding,active,input,root,delegates);
 const sha256=createHash('sha256').update(prompt).digest('hex');

 assert.equal(await admit(),false,'The absence of an issued grant must block the prompt');
 writeFileSync(binding.grant,JSON.stringify({session,sha256}));
 writeFileSync(binding.ready,JSON.stringify({session:randomUUID(),agents:['general-purpose']}));
 assert.equal(await admit(),false,'A stale delegate receipt must block the prompt');
 writeFileSync(binding.ready,JSON.stringify({session,agents:['general-purpose']}));
 assert.equal(await admit('different'),false);
 assert.equal(await admit(prompt,randomUUID()),false);
 assert.equal(await admit(prompt,session,async()=>({modelId:testModel.modelId,reasoningEffort:'high'})),false);
 assert.equal(await admit(prompt,session,choice,async()=>({'general-purpose':{...expected,modelPolicy:'preferred'}})),false);
 assert.equal(await admit(prompt,session,choice,async()=>({'general-purpose':expected,unexpected:{...expected,effortLevel:'high'}})),false);
 assert.equal(await admit(prompt,session,async()=>{unlinkSync(binding.grant);return choice();}),false,
  'Revocation during native readback must block the prompt');
 writeFileSync(binding.grant,JSON.stringify({session,sha256}));
 assert.equal(existsSync(binding.grant+'.claimed'),false);
 assert.deepEqual((await Promise.all([admit(),admit()])).sort(),[false,true]);
 assert.equal(await admit(),false,'An admitted prompt may never be retried');
});

test('live model observation accepts pending child configuration and final audit requires it',()=>{
 const agentId=randomUUID();
 const root={type:'session.start',data:{selectedModel:testModel.modelId,reasoningEffort:'low'}};
 const start={type:'subagent.started',agentId,data:{model:testModel.modelId}};
 assert.throws(()=>assertTestModelEvents([root,start]),/Missing resolved native delegate/);
 assert.doesNotThrow(()=>assertRoutedCopilotModelProgress([root,start]));
 assert.throws(()=>assertRoutedCopilotModelProgress([root,start,{type:'assistant.turn_start',agentId,data:{}}]),/before configuration/);
 assert.throws(()=>assertRoutedCopilotModelProgress([root,{...start,data:{model:'other'}}]));
 const configured={type:'subagent.configured',agentId,data:{model:testModel.modelId,reasoningEffort:'low'}};
 assert.throws(()=>assertRoutedCopilotModelProgress([root,start,{type:'assistant.turn_start',agentId,data:{}},configured]),/before configuration/);
 assert.doesNotThrow(()=>assertRoutedCopilotModelProgress([root,start,configured]));
 assert.throws(()=>assertRoutedCopilotModelProgress([root,start,{...configured,data:{model:testModel.modelId,reasoningEffort:'high'}}]));
});

test('a granted root can admit only its exact configured general-purpose witness', () => {
 const directory=mkdtempSync(join(tmpdir(),'hf-routed-witness-'));
 const session=randomUUID(),child=randomUUID(),call='call-fixture';
 const binding={session,grant:join(directory,'grant.json'),ready:join(directory,'ready.json'),witnessCwd:directory,
  witnessJournal:join(directory,'events.jsonl')};
 const root={session,sha256:createHash('sha256').update('root prompt').digest('hex')};
 writeFileSync(binding.grant,JSON.stringify(root));
 const input={sessionId:child,agentId:child,agentType:'general-purpose',parentAgentId:session,cwd:directory,prompt:'Read README.md'};
 const events=[{type:'tool.execution_start',data:{toolName:'task',toolCallId:call,arguments:{agent_type:'general-purpose'}}},
  {type:'subagent.started',agentId:child,data:{toolCallId:call,agentType:'general-purpose',model:testModel.modelId}},
  {type:'subagent.configured',agentId:child,data:{model:testModel.modelId,reasoningEffort:'low'}}];
 assert.equal(claimRoutedCopilotWitness(binding,session,input,events),false);
 writeFileSync(binding.grant+'.claimed',JSON.stringify(root));
 assert.equal(claimRoutedCopilotWitness(binding,session,{...input,parentAgentId:randomUUID()},events),false);
 assert.equal(claimRoutedCopilotWitness(binding,session,{...input,cwd:tmpdir()},events),false);
 assert.equal(claimRoutedCopilotWitness(binding,session,input,events.slice(0,2)),false);
 assert.equal(claimRoutedCopilotWitness(binding,session,input,events.map(event=>event.type==='subagent.configured'
  ?{...event,data:{...event.data,reasoningEffort:'high'}}:event)),false);
 assert.equal(claimRoutedCopilotWitness(binding,session,input,[...events,{type:'subagent.failed',agentId:child,data:{toolCallId:call}}]),false);
 const hook={type:'hook.start',agentId:child,data:{hookType:'userPromptSubmitted',parentToolCallId:call,input}};
 const callback={agentId:child,prompt:input.prompt};
 const journal=(sessionId:string)=>[{type:'session.start',data:{sessionId}},...events,hook].map(row=>JSON.stringify(row)).join('\n')+'\n';
 writeFileSync(binding.witnessJournal,journal(randomUUID()));
 assert.equal(readRoutedCopilotWitness(binding,child,callback).allowed,false);
 writeFileSync(binding.witnessJournal,journal(session));
 assert.equal(readRoutedCopilotWitness(binding,child,{...callback,prompt:'wrong'}).allowed,false);
 assert.equal(readRoutedCopilotWitness(binding,child,callback).allowed,true);
 assert.equal(claimRoutedCopilotWitness(binding,session,input,events),false);
});

test('a routed source review admits only one exact Standards and one exact Spec delegate',()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-routed-review-'));
 const session=randomUUID();
 const review={prefix:'Captured policy\n\n',prompts:{standards:'Check Markdown and diff hygiene.',spec:'Check the two README criteria.'}};
 const binding={session,grant:join(directory,'grant.json'),ready:join(directory,'ready.json'),witnessCwd:directory,review};
 const grant=JSON.stringify({session,sha256:createHash('sha256').update('root review').digest('hex')});
 writeFileSync(binding.grant,grant);
 writeFileSync(binding.grant+'.claimed',grant);
 const task=(prompt:string,mode='sync')=>{
  const agentId=randomUUID(),toolCallId=randomUUID();
  const input={sessionId:agentId,agentId,agentType:'general-purpose',parentAgentId:session,cwd:directory,prompt:review.prefix+prompt};
  const events=[{type:'tool.execution_start',data:{toolName:'task',toolCallId,arguments:{agent_type:'general-purpose',prompt,mode}}},
   {type:'subagent.started',agentId,data:{toolCallId,agentType:'general-purpose',model:testModel.modelId}},
   {type:'subagent.configured',agentId,data:{model:testModel.modelId,reasoningEffort:'low'}}];
  return {input,events,toolCallId};
 };
 const standards=task(review.prompts.standards),spec=task(review.prompts.spec);
 const evidence=[...standards.events,...spec.events];
 const unscoped=task('Make an unrelated change.');
 assert.equal(claimRoutedCopilotWitness(binding,session,unscoped.input,unscoped.events),false);
 const asyncReview=task(review.prompts.standards,'background');
 assert.equal(claimRoutedCopilotWitness(binding,session,asyncReview.input,asyncReview.events),false);
 assert.equal(claimRoutedCopilotWitness(binding,session,{...standards.input,prompt:review.prompts.standards},evidence),false);
 assert.equal(claimRoutedCopilotWitness(binding,session,standards.input,evidence,spec.toolCallId),false);
 assert.equal(claimRoutedCopilotWitness(binding,session,standards.input,evidence,standards.toolCallId),true);
 assert.equal(claimRoutedCopilotWitness(binding,session,spec.input,evidence,spec.toolCallId),true);
 assert.equal(claimRoutedCopilotWitness(binding,session,standards.input,evidence),false);
 const duplicate=task(review.prompts.standards);
 assert.equal(claimRoutedCopilotWitness(binding,session,duplicate.input,duplicate.events),false);
});
