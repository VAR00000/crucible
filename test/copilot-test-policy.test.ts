import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {assertCopilotTestPolicy,assertCopilotInvocationPolicy} from './live/copilot-test-policy.ts';
import {publicPolicyDigest} from './live/public-provider-policy.ts';
import {assertTestModelTree} from './live/model-policy.ts';

test('Copilot inference guard rejects changed native bytes, delegate policy and disabled registration',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-policy-')),home=join(root,'home');mkdirSync(home);
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 const executable=join(root,'copilot.exe'),plugin=join(root,'plugin.mjs'),source=join(root,'source-settings.json'),settings=join(home,'settings.json');
 writeFileSync(executable,'qualified native bytes');writeFileSync(plugin,'qualified delegate policy');writeFileSync(source,'original user settings');
 writeFileSync(settings,JSON.stringify({enabledPlugins:{}}));
 const policy={executable,sha256:publicPolicyDigest(executable),home,app:root,policyRoot:root,
  files:[{path:plugin,sha256:publicPolicyDigest(plugin)}],userSettings:{files:[{path:source,sha256:publicPolicyDigest(source)}]}};
 assertCopilotTestPolicy(policy);
 writeFileSync(executable,'different binary');assert.throws(()=>assertCopilotTestPolicy(policy),/Pinned Copilot executable changed/);
 writeFileSync(executable,'qualified native bytes');writeFileSync(plugin,'different delegate policy');
 assert.throws(()=>assertCopilotTestPolicy(policy),/Copilot test policy changed/);
 writeFileSync(plugin,'qualified delegate policy');writeFileSync(settings,JSON.stringify({enabledPlugins:{'test-model-policy':false}}));
 assert.throws(()=>assertCopilotTestPolicy(policy),/policy is disabled/);
 writeFileSync(settings,JSON.stringify({enabledPlugins:{}}));writeFileSync(source,'changed native user policy');
 assert.throws(()=>assertCopilotTestPolicy(policy),/User Copilot settings changed/);
});

test('Copilot worker audit rejects an escaped home and wrong descendant model using actual journals',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-worker-policy-')),home=join(root,'home'),directory=join(root,'invocation'),cwd=join(root,'repo');
 for(const path of [home,directory,cwd])mkdirSync(path);
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 const session='worker-session',journalDirectory=join(home,'session-state',session);mkdirSync(journalDirectory,{recursive:true});
 const journal=join(journalDirectory,'events.jsonl'),checkpoint=join(directory,'native-checkpoint.json');
 const invocation={id:session,nativeCopilot:true,cwd,args:['--model',testModel.modelId,'--reasoning-effort','low']};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
 const policy={home} as Parameters<typeof assertCopilotInvocationPolicy>[1];
 const start={type:'session.start',data:{sessionId:session,selectedModel:testModel.modelId,reasoningEffort:'low',context:{cwd}}};
 const save=(path:string,events:unknown[])=>writeFileSync(path,events.map(event=>JSON.stringify(event)).join('\n')+'\n');
 const bind=(path:string)=>writeFileSync(checkpoint,JSON.stringify({id:session,provider:'copilot',session,path,cwd}));
 save(journal,[start]);bind(journal);assertCopilotInvocationPolicy(directory,policy);
 appendFileSync(journal,'{"type":"assistant.');
 assert.doesNotThrow(()=>assertCopilotInvocationPolicy(directory,policy),'Active native writes can end in an incomplete record');
 assert.throws(()=>assertTestModelTree(directory),/malformed records/,'Final evidence must be complete');
 appendFileSync(journal,'\n');
 assert.throws(()=>assertCopilotInvocationPolicy(directory,policy),/malformed records/,'A malformed complete record must still reject');
 save(journal,[start]);
 const escaped=join(root,'outside-events.jsonl');save(escaped,[start]);bind(escaped);
 rmSync(journal);
 assert.throws(()=>assertCopilotInvocationPolicy(directory,policy),/bypassed the isolated Copilot policy home/);
 save(journal,[start]);
 bind(journal);save(journal,[start,{type:'subagent.configured',agentId:'reviewer',data:{model:'gpt-6.1-sol',reasoningEffort:'low'}},
  {type:'subagent.started',agentId:'reviewer'}]);
 assert.throws(()=>assertCopilotInvocationPolicy(directory,policy),/delegate did not resolve to test model\/Low/);
 bind(journal);writeFileSync(checkpoint,JSON.stringify({id:session,provider:'copilot',session:'different',path:journal,cwd}));
 assert.throws(()=>assertCopilotInvocationPolicy(directory,policy),/session identity changed/);
});
