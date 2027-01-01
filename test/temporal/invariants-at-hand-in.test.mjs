import '../require-harness.ts';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {Runtime,DefaultLogger} from '@temporalio/worker';
import {GitDelivery} from '../../src/project/git.ts';
import {recordedArchitecture} from '../../src/checks/architecture.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../../src/checks/invariant-verdict.ts';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import * as activities from '../../src/temporal/activities.mjs';
import {until} from './recovery-worker.mjs';
import {acquireFixtureDispatchSlot,executeFixtureCommand,sharedTemporalService} from './service.mjs';

Runtime.install({logger:new DefaultLogger('WARN')});
const startTemporal=sharedTemporalService({...activities,acquireDispatchSlot:acquireFixtureDispatchSlot,
  executeInvocation:executeFixtureCommand,
  reviewCandidate:async(invocation,...rest)=>{captured.push(invocation.directory);return activities.reviewCandidate(invocation,...rest);},
  // The fixture stops a command by itself. A resume finds the first turn completed, as the real one does by its retained evidence.
  stopInvocation:async spec=>{stopped.push(spec.directory);return 'stopped';},
  prepareResume:async spec=>({observation:{state:'completed',exitCode:0,directory:spec.directory}})});
const stopped=[],captured=[];
const ledger='**The ledger is append-only.** A correction is a new entry, never a change to an old one.';
const reports='**Reports read one snapshot.** Two queries of one report never see different ledgers.';

/**
 * What each Developer turn does to the repository, given how many ran before it. Every turn keeps the input it got.
 * The Verifier rejects once when `rejects`, then passes. `during` replaces waiting for the end, for a turn that `hangs`.
 */
async function run({turns,named=false,patches=livePatchIds,rejects=false,long=false,team,during}){
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-hand-in-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  if(named){
    mkdirSync(join(repo,'docs/invariants'),{recursive:true});
    const links=['MONEY-001','MONEY-002','MONEY-003'].map(id=>'['+id+'](docs/invariants/money.md#'+id.toLowerCase()+')');
    writeFileSync(join(repo,'ARCHITECTURE.md'),['## Areas','### Money',...links].join('\n\n'));
    writeFileSync(join(repo,'docs/invariants/money.md'),[
      '# Money','## MONEY-001','**Amounts are integer cents.**','## MONEY-002',ledger,'scope: ledger/',
      '## MONEY-003',reports,'scope: reports/','',
    ].join('\n'));
  }else writeFileSync(join(repo,'ARCHITECTURE.md'),`## Invariants\n1. Amounts are integer cents.\n2. ${ledger}\n   scope: ledger/\n3. ${reports}\n   scope: reports/\n`);
  for(const folder of ['ledger','reports']){mkdirSync(join(repo,folder));writeFileSync(join(repo,folder,'a.js'),'one\n');}
  writeFileSync(join(repo,'app.js'),'one\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={repo,target:'main'},base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner'));
  const inputs=join(root,'inputs');mkdirSync(inputs);
  const role=(name,script,assignment)=>({id:randomUUID(),directory:join(root,name),cwd:workspace.path,executable:process.execPath,timeoutMs:60000,agent:{role:name,name},
    stdin:name+ROLE_ASSIGNMENT+JSON.stringify({role:name,...assignment},null,2)+ROLE_EVIDENCE+', complete its evidence.',
    args:['-e',`const fs=require('node:fs'),cp=require('node:child_process'),input=fs.readFileSync(0,'utf8');
      const turn=fs.readdirSync(${JSON.stringify(inputs)}).filter(file=>file.startsWith('${name}')).length;
      fs.writeFileSync(${JSON.stringify(inputs)}+'/${name}-'+turn,input);
      const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8'}).trim();${script}`]});
  const developer=role('developer',`const changes=${JSON.stringify(turns)}[turn]??{};
      for(const [path,text] of Object.entries(changes.files??{}))fs.writeFileSync(path,text);
      if(changes.files){git('add','.');git('commit','-m','turn '+turn);}
      if(changes.hangs)setInterval(()=>{},1000);
      else console.log(JSON.stringify(changes.reply??{candidate:git('rev-parse','HEAD'),summary:'Done.',...(changes.choices?{choices:changes.choices}:{})}));`,{architecture:recordedArchitecture(repo,'developer')});
  const verifier=role('verifier',`const pass=!${rejects}||turn>0;
      const supplied=JSON.parse(input.split(${JSON.stringify(ROLE_ASSIGNMENT)}).at(-1).split(${JSON.stringify(ROLE_EVIDENCE)})[0]).architecture.invariants;
      console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass,summary:'Read.',findings:pass?[]:['app.js:1 misses a case'+' and more'.repeat(${long?1500:0})],evidence:['Read the change'],
        invariants:supplied.map(({index})=>({index,status:'held',evidence:'Read.'}))}));`,{architecture:recordedArchitecture(repo)});
  const server=await startTemporal(),client=new Client({connection:server.connection,namespace:server.namespace});
  let workflow;
  try{
    return await server.run(async()=>{
      workflow=await client.workflow.start('invocationProof',{workflowId:developer.id,taskQueue:server.taskQueue,
        args:[developer,[],{invocation:verifier,base,repair:true,scopedInvariants:true,livePatches:patches,...(team?{team}:{})}]});
      const read=name=>readdirSync(inputs).filter(file=>file.startsWith(name)).sort().map(file=>readFileSync(join(inputs,file),'utf8'));
      if(during)return during(workflow,()=>read('developer').length);
      const result=await workflow.result();
      return {result,owner:developer.directory,developer:read('developer'),verifier:read('verifier'),file:path=>readFileSync(join(workspace.path,path),'utf8')};
    });
  }finally{if(workflow)await workflow.cancel().catch(()=>{});}
}

test('a Developer whose commit falls under an invariant it had only the title of gets the text before the review, and corrects its work',{skip:herdrCoreSkip},async()=>{
  const {result,developer,verifier,file}=await run({turns:[{files:{'ledger/a.js':'changed\n'}},{files:{'ledger/a.js':'one\ntwo\n'}}]});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification));
  assert.equal(result.repairs??0,0,'comparing the change is not a repair');
  assert.equal(developer.length,2);assert.equal(verifier.length,1,'the review starts once, after it');
  assert.ok(!developer[0].includes('A correction is a new entry'));
  const told=developer[1].split('\nInvariants:\n').at(-1);
  assert.deepEqual(JSON.parse(told),[{index:2,rule:ledger,files:['ledger/a.js']}],'only the one its change falls under');
  assert.ok(developer[1].startsWith(developer[0]),'without a session to continue, the turn starts with the assignment');
  assert.equal(file('ledger/a.js'),'one\ntwo\n');
  assert.match(result.directory,/-invariants-[0-9a-f]{8}$/);
});

test('links-only architecture retains global, post-commit and scoped review behavior',{skip:herdrCoreSkip},async()=>{
  const {result,developer,verifier}=await run({named:true,turns:[{files:{'ledger/a.js':'changed\n'}}]});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification));
  assert.equal(developer.length,2);
  assert.match(developer[0],/Amounts are integer cents/);
  assert.doesNotMatch(developer[0],/A correction is a new entry/);
  assert.match(developer[1],/A correction is a new entry/);
  assert.equal(verifier.length,1);
  const review=JSON.parse(verifier[0].split(ROLE_ASSIGNMENT).at(-1).split(ROLE_EVIDENCE)[0]).architecture;
  assert.deepEqual(review.invariants.map(rule=>rule.id),['MONEY-001','MONEY-002']);
  assert.equal(review.outOfScope.count,1);
  assert.doesNotMatch(verifier[0],/Two queries of one report/);
});

test('a correction that reaches another scope is told about that one too, and nothing twice',{skip:herdrCoreSkip},async()=>{
  const {result,developer}=await run({turns:[{files:{'ledger/a.js':'one\ntwo\n'}},{files:{'reports/a.js':'two\n'}}]});
  assert.equal(result.verification.pass,true);
  assert.deepEqual(developer.slice(1).map(input=>JSON.parse(input.split('\nInvariants:\n').at(-1)).map(item=>item.index)),[[2],[3]]);
  assert.deepEqual(result.appliedInvariants.map(item=>item.index),[2,3]);
});

test('a repair starts with the invariants its ticket falls under and is not told again',{skip:herdrCoreSkip},async()=>{
  const {result,developer}=await run({rejects:true,turns:[{files:{'ledger/a.js':'one\ntwo\n'}},{},{files:{'app.js':'two\n'}}]});
  assert.equal(result.verification.pass,true);assert.equal(result.repairs,1);
  assert.equal(developer.length,3);
  assert.ok(developer[2].includes('Repair attempt 1')&&developer[2].includes(JSON.stringify(ledger)));
  assert.equal(developer[2].split('"role":"developer","architecture"').length-1+developer[2].split('"role": "developer",\n  "architecture"').length-1,1,'the evidence does not repeat the assignment');
  assert.ok(!developer[2].includes('"execution"'));
});

test('a repair reads what the earlier attempt chose without asking, so that it can still name it',{skip:herdrCoreSkip},async()=>{
  const choices=[{chose:'Saved as CSV',rejected:'JSON',undo:'hard'}];
  const {result,developer}=await run({rejects:true,team:{outcome:'Save the ledger',acceptance:['It is saved']},turns:[{files:{'app.js':'two\n'},choices},{files:{'app.js':'three\n'},choices:[]}]});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification));assert.equal(result.repairs,1);
  assert.deepEqual(JSON.parse(developer[1].split('Repair evidence:\n').at(-1)).choices,choices);
  assert.equal(result.choices,undefined,'the last attempt says what its candidate contains');
});

test('no turn is added for a change outside every scope, for a reply without a candidate, or for a ticket that started before this',{skip:herdrCoreSkip},async()=>{
  const outside=await run({turns:[{files:{'app.js':'two\n'}}]});
  assert.equal(outside.result.verification.pass,true);assert.equal(outside.developer.length,1);
  assert.equal(outside.result.appliedInvariants,undefined);
  const older=await run({turns:[{files:{'ledger/a.js':'one\ntwo\n'}}],patches:livePatchIds.filter(id=>id!=='invariants-at-hand-in')});
  assert.equal(older.result.verification.pass,true);assert.equal(older.developer.length,1);
  const waits=await run({turns:[{files:{'ledger/a.js':'one\ntwo\n'},reply:{waiting:{kind:'external',reason:'No key'}}}]});
  assert.equal(waits.developer.length,1);
});

test('what a turn was told stays told, also when its change left that scope in between',{skip:herdrCoreSkip},async()=>{
  const {result,developer}=await run({turns:[{files:{'ledger/a.js':'one\ntwo\n'}},{files:{'ledger/a.js':'one\n','reports/a.js':'two\n'}},{files:{'ledger/a.js':'one\nthree\n'}}]});
  assert.equal(result.verification.pass,true);
  assert.deepEqual(developer.slice(1).map(input=>JSON.parse(input.split('\nInvariants:\n').at(-1)).map(item=>item.index)),[[2],[3]]);
  assert.deepEqual(result.appliedInvariants.map(item=>item.index),[2,3]);
});

test('a pause stops the turn that got the invariants, also after a resume started it again',{skip:herdrCoreSkip},async()=>{
  stopped.length=0;
  await run({turns:[{files:{'ledger/a.js':'one\ntwo\n'}},{hangs:true},{hangs:true}],during:async(workflow,turns)=>{
    for(const count of [1,2]){
      await until(()=>turns()===count+1);
      await workflow.signal('pause');
      await until(async()=>(await workflow.query('controlState')).phase==='Paused');
      assert.equal(stopped.length,count);assert.match(stopped.at(-1),/-invariants-[0-9a-f]{8}$/);
      if(count===1)await workflow.signal('resume');
    }
  }});
});

for(const named of [false,true])test('a hosted Developer gets no local turn unless it fell back here, '+(named?'named':'numbered')+' rule',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-hosted-hand-in-')),git=new GitDelivery();
  await git.command(root,'init','-b','main');await git.command(root,'config','user.name','Proof');await git.command(root,'config','user.email','proof@example.invalid');
  if(named){
    mkdirSync(join(root,'docs/invariants'),{recursive:true});
    writeFileSync(join(root,'ARCHITECTURE.md'),'[MONEY-002](docs/invariants/money.md#money-002)');
    writeFileSync(join(root,'docs/invariants/money.md'),`## MONEY-002\n${ledger}\nscope: ledger/\n`);
  }else writeFileSync(join(root,'ARCHITECTURE.md'),`## Invariants\n1. ${ledger}\n   scope: ledger/\n`);mkdirSync(join(root,'ledger'));
  await git.command(root,'add','.');await git.command(root,'commit','-m','baseline');
  const base=await git.command(root,'rev-parse','HEAD');
  writeFileSync(join(root,'ledger','a.js'),'one\n');await git.command(root,'add','ledger');await git.command(root,'commit','-m','work');
  const directory=mkdtempSync(join(tmpdir(),'hf-hosted-result-')),handIn=()=>activities.invariantsAtHandIn({cwd:root,stdin:''},directory,base);
  writeFileSync(join(directory,'stdout.log'),JSON.stringify({candidate:await git.command(root,'rev-parse','HEAD')})+'\n');
  assert.deepEqual((await handIn()).missing.map(item=>item.id??item.index),[named?'MONEY-002':1]);
  writeFileSync(join(directory,'remote-writer-result.json'),'{}');
  assert.deepEqual(await handIn(),{applied:[],missing:[]});
});

test('the ticket keeps its owner through a hand-in: a pause looks for its candidate and publication there',{skip:herdrCoreSkip},async()=>{
  captured.length=0;
  const {result,owner}=await run({turns:[{files:{'ledger/a.js':'one\ntwo\n'}}]});
  assert.equal(result.verification.pass,true);
  assert.match(result.directory,/-invariants-[0-9a-f]{8}$/);
  assert.ok(captured.length);assert.deepEqual([...new Set(captured)],[owner]);
});

test('a repair whose input is kept in a file keeps it there through its own hand-in',{skip:herdrCoreSkip},async()=>{
  const {result,developer}=await run({rejects:true,long:true,turns:[{files:{'app.js':'two\n'}},{files:{'reports/a.js':'two\n'}}]});
  assert.equal(result.verification.pass,true);assert.equal(developer.length,3);
  assert.ok(developer[2].startsWith(developer[1]));
  assert.ok(result.execution.stdinArtifact);assert.equal(result.execution.stdin,undefined,'a resume compares it with the repair');
});
