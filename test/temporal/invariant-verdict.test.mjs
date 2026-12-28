import '../require-harness.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {Runtime,DefaultLogger} from '@temporalio/worker';
import {GitDelivery} from '../../src/project/git.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../../src/checks/invariant-verdict.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {acquireFixtureDispatchSlot,executeFixtureCommand,sharedTemporalService} from './service.mjs';

Runtime.install({logger:new DefaultLogger('WARN')});
const startTemporal=sharedTemporalService({...activities,acquireDispatchSlot:acquireFixtureDispatchSlot,
  executeInvocation:executeFixtureCommand});

// The scripted Verifier always says pass:true; only the factory's reading of its invariants list decides.
const scenarios={
  violated:{label:'a violated invariant is repaired before the candidate passes',repairs:1},
  unflagged:{label:'a changed invariant without changesDecision is repaired',repairs:1},
  decided:{label:'a decision change named by the ticket and recorded in the candidate passes',repairs:0,changesDecision:[1]},
  missing:{label:'a verdict that leaves an invariant out is a rejection',repairs:1},
  compact:{label:'a compact verdict preserves the Runner finding for an omitted invariant',repairs:1},
  scoped:{label:'an invariant scoped away from the candidate is not supplied, and a report on it is ignored',repairs:0},
};
for(const [mode,{label,repairs,changesDecision}] of Object.entries(scenarios))test(`Temporal invariants: ${label}`,{skip: herdrCoreSkip},async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-invariants-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n1. Amounts are integer cents everywhere.\n2. Rounding is half away from zero.\n');
  writeFileSync(join(repo,'stats.js'),'module.exports=cents=>cents;\n');
  mkdirSync(join(repo,'ledger'));writeFileSync(join(repo,'ledger','entries.js'),'module.exports=[];\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={repo,target:'main'},base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner'));
  const launches=join(root,'author-launches');
  const author={id:randomUUID(),directory:join(root,'author'),cwd:workspace.path,executable:process.execPath,timeoutMs:60000,
    stdin:'Add a mean statistic.',args:['-e',`const fs=require('node:fs'),cp=require('node:child_process'),input=fs.readFileSync(0,'utf8');
      fs.appendFileSync(${JSON.stringify(launches)},'author\\n');
      const repaired=input.includes('Repair attempt');if(repaired)fs.writeFileSync(${JSON.stringify(join(root,'repair-input'))},input);
      fs.writeFileSync('stats.js',repaired?'module.exports=cents=>Math.round(cents/2);\\n':'module.exports=cents=>(cents/100).toFixed(2);\\n');
      if(${mode==='decided'})fs.writeFileSync('ARCHITECTURE.md','## Invariants\\n1. Amounts are integer cents, except the mean statistic.\\n2. Rounding is half away from zero.\\n');
      cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m','candidate']);`]};
  const assignment={role:'verifier',architecture:{invariants:[{index:1,rule:'Amounts are integer cents everywhere.',...(mode==='scoped'?{scope:['ledger/']}:{})},{index:2,rule:'Rounding is half away from zero.'}]},
    ...(changesDecision?{changesDecision}:{})};
  const reviewer={id:randomUUID(),directory:join(root,'reviewer'),cwd:workspace.path,executable:process.execPath,timeoutMs:60000,
    stdin:'Verify.'+ROLE_ASSIGNMENT+JSON.stringify(assignment,null,2)+ROLE_EVIDENCE+', complete its evidence.',
    args:['-e',`const fs=require('node:fs'),input=fs.readFileSync(0,'utf8');
      fs.writeFileSync(${JSON.stringify(join(root,'review-input'))},input);
      const candidate=JSON.parse(input.split('Verification candidate:\\n').at(-1)).candidate;
      const floats=fs.readFileSync('stats.js','utf8').includes('/100');
      const first=${JSON.stringify(mode)}==='violated'||${mode==='scoped'}?'violated':${mode==='missing'||mode==='compact'}?undefined:'changed';
      const invariants=[...(floats&&!first?[]:[{index:1,status:floats?first:'held',evidence:'stats.js'}]),{index:2,status:'held',evidence:'Math.round'}];
      console.log(JSON.stringify({candidate,pass:true,summary:'Looks fine',findings:[],
        evidence:[(${mode==='compact'}&&floats)?'Read stats.js '.repeat(800):'Read stats.js'],invariants}));`]};
  const server=await startTemporal(),client=new Client({connection:server.connection, namespace: server.namespace});
  let workflow;
  try{
    await server.run(async()=>{
      workflow=await client.workflow.start('invocationProof',{workflowId:author.id,taskQueue:server.taskQueue,args:[author,[],{invocation:reviewer,base,repair:true,...(mode==='scoped'?{scopedInvariants:true}:{})}]});
      const result=await workflow.result();
      assert.equal(result.verification.pass,true);assert.equal(result.repairs??0,repairs);
      assert.equal(readFileSync(launches,'utf8'),'author\n'.repeat(repairs+1));
      const stats=readFileSync(join(workspace.path,'stats.js'),'utf8');
      assert.equal(stats.includes('/100'),mode==='decided'||mode==='scoped','only a recorded decision change or an out-of-scope rule keeps the float statistic');
      if(mode==='scoped'){
        const supplied=JSON.parse(readFileSync(join(root,'review-input'),'utf8').split(ROLE_ASSIGNMENT).at(-1).split(ROLE_EVIDENCE)[0]).architecture;
        assert.deepEqual(supplied.invariants.map(item=>item.index),[2]);
        assert.deepEqual(supplied.outOfScope.titles,{'ARCHITECTURE.md':['1 Amounts are integer cents everywhere.']});
      }
      if(repairs){
        const repairInput=readFileSync(join(root,'repair-input'),'utf8');
        assert.match(repairInput,mode==='missing'||mode==='compact'?/does not report architecture invariant 1/:mode==='violated'?/invariant 1 .*is violated/:/does not change that decision/,
          'the Developer receives the factory finding for the invariant');
      }
    });
  }finally{
    if(workflow)await workflow.cancel().catch(()=>{});
  }
});
