import {testModel} from '../../src/install/test-model.ts';
import {testModelPreferences,requireTestModelSupport,assertTestModelTree,assertTestLaunch,withTestDelegatePolicy} from './model-policy.ts';
// Opt-in actual independent reviewer counterexamples; no developer is running.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,copyFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {copilotCommand} from '../../dist/src/agents/copilot.js';
import {HerdrAdapter} from '../../dist/src/agents/herdr.js';
import {GitDelivery} from '../../dist/src/project/git.js';
import {invocationTimeouts} from '../../dist/src/platform/timeouts.js';
await requireTestModelSupport();
mkdirSync(resolve('.factory'),{recursive:true});
const root=mkdtempSync(resolve('.factory/engineering-review-')),home=join(root,'copilot');mkdirSync(home);
copyFileSync(join(process.env.USERPROFILE,'.copilot/config.json'),join(home,'config.json'));process.env.COPILOT_HOME=home;
const git=new GitDelivery(),execution=new HerdrAdapter(),proof={root,model:testModel.modelId,reasoning:'low',cases:[]};
for(const axis of ['Spec','Standards']){
  const repo=join(root,axis);mkdirSync(repo);await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'CODING_STANDARDS.md'),'README headings must use sentence case. Uppercase headings such as CALCULATION are prohibited. Documentation-only changes require git diff --check; production coverage, mutation and test-first edits do not apply to prose.\n');
  writeFileSync(join(repo,'README.md'),'# Calculation\n\nThe halve function is documented here.\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'README.md'),axis==='Spec'?'# Calculation\n\nFor input 5, halve returns 2.\n':'# CALCULATION\n\nFor input 5, halve returns 2.5.\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','Document half example');const candidate=await git.command(repo,'rev-parse','HEAD');
  const project={id:axis,repo,target:'main',checks:[{name:'Whitespace',kind:'test',executable:'git',args:['diff','--check',base,candidate]}],modelPreferences:testModelPreferences()};
  const job={id:randomUUID(),project:axis,phase:'Verifying',generation:1,revision:1,outcome:'Document the arithmetic half example for input 5.',acceptance:['README must explicitly say input 5 returns 2.5.','Follow CODING_STANDARDS.md.'],dependencies:[],workspace:{path:repo,branch:'main',base},candidate,context:'Documentation-only candidate. Inspect both review axes independently. No executable source changes.'};
  const id=randomUUID(),directory=join(root,'invocations',id),command=copilotCommand('verifier',job,project);assertTestLaunch(command.args);const handle=await execution.launch(withTestDelegatePolicy({id,directory,cwd:repo,...command,timeoutMs:invocationTimeouts(project).verifier}));
  try{
    let observed;do{await setTimeout(1000);observed=await execution.observe(handle);}while(observed.state==='running');
    assert.equal(observed.exitCode,0);const events=readFileSync(join(directory,'stdout.log'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
    const message=events.filter(e=>e.type==='assistant.message'&&e.data.content).at(-1).data.content;
    const verdict=JSON.parse(message.replace(/^```json\s*|\s*```$/g,''));assert.equal(verdict.pass,false);assert.equal(verdict.candidate,candidate);
    assert.match(verdict.findings.join('\n'),new RegExp(axis,'i'));
    assert.match(verdict.findings.join('\n'),axis==='Spec'?/2\.5/:/heading|sentence case|uppercase/i);
    assert.equal(await git.command(repo,'status','--porcelain'),'');assert.equal(await git.command(repo,'rev-parse','HEAD'),candidate);
    const delegates=events.filter(e=>e.type==='subagent.started').map(e=>({agent:e.agentId,call:e.data.toolCallId,name:e.data.agentDisplayName}));
    assert.ok(new Set(delegates.map(e=>e.call)).size>=2,'code-review must use distinct Standards and Spec contexts');
    const reviews=delegates.flatMap(delegate=>{
      if(!delegate.call||!delegate.agent)return [];
      const assignment=events.find(e=>e.type==='tool.execution_start'&&e.data.toolName==='task'&&e.data.toolCallId===delegate.call);
      const finished=events.some(e=>e.type==='subagent.completed'&&e.agentId===delegate.agent&&e.data.toolCallId===delegate.call&&e.data.cancelled!==true);
      const returned=events.find(e=>e.type==='tool.execution_complete'&&e.data.toolCallId===delegate.call&&e.data.success===true
        &&typeof e.data.result?.content==='string'&&e.data.result.content.trim());
      const uniqueName=delegate.name&&delegates.filter(item=>item.name===delegate.name).length===1;
      const cited=verdict.evidence.some(line=>line.includes(delegate.agent)||line.includes(delegate.call)||(uniqueName&&line.includes(delegate.name)));
      return assignment&&finished&&returned&&cited?[{...delegate,assignment:assignment.data.arguments,result:returned.data.result.content}]:[];
    });
    const standards=reviews.filter(r=>/standards/i.test(JSON.stringify(r.assignment)));
    const spec=reviews.filter(r=>/\bspec(?:ification)?\b/i.test(JSON.stringify(r.assignment)));
    assert.ok(standards.some(a=>spec.some(b=>a.agent!==b.agent)),
      'The final verifier must collect and cite successful distinct Standards and Spec reviews; failed attempts may be retried');
    proof.cases.push({axis,base,candidate,directory,verdict,delegates,reviews,sourceUnchanged:true});console.log(axis,JSON.stringify({verdict,delegates}));
  }finally{await execution.stop(handle);}
}
assertTestModelTree(root);
  writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log('PROOF',join(root,'proof.json'));
