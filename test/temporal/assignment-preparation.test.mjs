import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {GitDelivery} from '../../src/project/git.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE,suppliedAssignment} from '../../src/checks/invariant-verdict.ts';
import {recordedArchitecture} from '../../src/checks/architecture.ts';
import {emptyLedger,LEDGER_HEADER,ledgerText,recordRulings} from '../../src/checks/findings-ledger.ts';
import {serializedCheckShell} from '../../src/checks/serialized-check.ts';
import {prepareAssignments} from '../../src/temporal/assignments.mjs';

test('a contribution to a throwaway prototype keeps the prototype rule and its own artifact grant',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-team-prototype-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Contract\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'p',repo,target:'main',checks:[]},base=await git.target(project),instructions=captureInstructions(root);
  try{
    const [child]=await prepareAssignments({id:randomUUID(),cwd:repo,instructions},
      {id:'owner',owner:'owner',outcome:'Try streaming',acceptance:['Decision recorded'],project,directory:join(root,'team'),effect:'change',rolePolicy:1,prototype:true},
      {base,assignments:[{key:'bench',outcome:'Benchmark a generator',acceptance:['Timings reported']}]},
      [{job:randomUUID(),author:randomUUID(),verifier:randomUUID()}]);
    assert.match(suppliedAssignment(child.invocation.stdin)?.prototype?.rule??'',/Throwaway prototype/);
    assert.ok(suppliedAssignment(child.review.invocation.stdin)?.prototype,'the contributor\'s Verifier gate applies too');
    assert.ok(child.invocation.mvpArtifactDirectory?.endsWith('artifacts'));
  }finally{rmSync(root,{recursive:true,force:true});}
});

// #1156: a contribution was held to a recorded rule its ticket was allowed to change.
test('a contribution may change the recorded rules its ticket may change, by planning or by the owner while it runs',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-team-rules-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  const rules=['**Input order.** Rows keep their input order.','**Plain ids.** Ids are lower case.','**One writer.** Only the store writes.'];
  writeFileSync(join(repo,'ARCHITECTURE.md'),'# Architecture\n\n## Invariants\n\n'+rules.map((rule,index)=>`${index+1}. ${rule}`).join('\n')+'\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'p',repo,target:'main',checks:[]},base=await git.target(project),instructions=captureInstructions(root);
  const amendment='Change the recorded rule 3: the importer writes too.';
  const ledger=LEDGER_HEADER+ledgerText(recordRulings(emptyLedger(),[amendment],1,'ticket'))+'\n';
  const assignment=changesDecision=>ROLE_ASSIGNMENT+JSON.stringify({changesDecision,architecture:{invariants:rules.map((rule,index)=>({index:index+1,rule}))}})+ROLE_EVIDENCE;
  const contribution=async(stdin,team={})=>{
    const [child]=await prepareAssignments({id:randomUUID(),cwd:repo,instructions,stdin},
      {id:'owner',owner:'owner',outcome:'Import rows',acceptance:['Rows imported'],project,directory:join(root,randomUUID()),effect:'change',rolePolicy:1,...team},
      {base,assignments:[{key:'importer',outcome:'Write the importer',acceptance:['Rows written']}]},
      [{job:randomUUID(),author:randomUUID(),verifier:randomUUID()}]);
    return [child.invocation,child.review.invocation].map(role=>suppliedAssignment(role.stdin)?.changesDecision);
  };
  try{
    assert.deepEqual(await contribution(assignment([1])),[[1],[1]],'planned');
    assert.deepEqual(await contribution(assignment([1])+'\n'+amendment,{ledger}),[[1,3],[1,3]],'planned and amended');
    assert.deepEqual(await contribution(assignment([])),[undefined,undefined],'nothing is changed without the owner');
    assert.deepEqual(await contribution(assignment([]),{ledger}),[undefined,undefined],'a number from an earlier run, whose amendment this run lacks, names nothing');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('an approved rule without a title, which its Developer reads by its first sentence, keeps its approval when its number moves',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-team-untitled-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  const rule='Entries are never changed. A correction is a new entry.\n   scope: ledger/\n',record=rules=>writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n'+rules.map((text,index)=>`${index+1}. ${text}`).join(''));
  record([rule]);
  // An input of a release before 1.5.7 has the whole text.
  const inputs=[recordedArchitecture(repo,'developer'),recordedArchitecture(repo)].map(architecture=>ROLE_ASSIGNMENT+JSON.stringify({changesDecision:[1],architecture})+ROLE_EVIDENCE);
  record(['Amounts are integer cents.\n',rule]);
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'p',repo,target:'main',checks:[]},base=await git.target(project);
  try{
    for(const stdin of inputs){
      const [child]=await prepareAssignments({id:randomUUID(),cwd:repo,instructions:captureInstructions(root),stdin},
        {id:'owner',owner:'owner',outcome:'Import rows',acceptance:['Rows imported'],project,directory:join(root,randomUUID()),effect:'change',rolePolicy:1},
        {base,assignments:[{key:'importer',outcome:'Write the importer',acceptance:['Rows written']}]},
        [{job:randomUUID(),author:randomUUID(),verifier:randomUUID()}]);
      assert.deepEqual(suppliedAssignment(child.invocation.stdin)?.changesDecision,[2]);
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

for(const configured of [false,true])test(`contribution preparation preserves full briefs, native names and ${configured?'configured':'default'} role deadlines`,async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-team-name-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Contract\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'p',repo,target:'main',checks:[],...(configured?{timeouts:{developer:5400000,verifier:3600000}}:{})},base=await git.target(project),instructions=captureInstructions(root);
  const outcome='Implement the complete export_orders contract in orders.py and add test-first coverage for filtering and input preservation.\nPreserve all supplied evidence and caller inputs.';
  const [child]=await prepareAssignments({id:randomUUID(),cwd:repo,instructions},
    {id:'owner',owner:'owner',outcome:'Deliver export',acceptance:['Preserve inputs'],project,directory:join(root,'team'),effect:'change',...(configured?{rolePolicy:1}:{})},
    {base,assignments:[{key:'export',outcome,acceptance:['Cover filters and preservation']}]},
    [{job:randomUUID(),author:randomUUID(),verifier:randomUUID()}]);
  assert.ok(child.review.livePatches.includes('hold-vanished-verifier'),'#920: a contribution Review records the patch decisions');
  for(const invocation of [child.invocation,child.review.invocation]){
    assert.ok(invocation.agent.name.length<=100,'Copilot rejects session names longer than 100 characters');
    assert.doesNotMatch(invocation.agent.name,/[\x00-\x1f\x7f]/);
    assert.equal(invocation.agent.task,outcome,'Display formatting cannot truncate the actual delegated task');
    assert.ok(invocation.stdin.includes(JSON.stringify(outcome)),'The complete outcome must remain in the assignment');
  }
  if(configured){
    assert.equal(child.invocation.mvpMode,'change');
    assert.equal(child.review.invocation.mvpMode,'review');
  }
  assert.equal(child.invocation.timeoutMs,configured?5400000:0,'Developer must receive the effective project deadline rather than a generic command fallback');
  assert.equal(child.review.invocation.timeoutMs,configured?3600000:0,'Independent verification must receive its own effective deadline');
});

for(const changed of ['dirty','committed'])test(`preparation retry preserves and rejects ${changed} contributor source`,async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-team-retry-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'README.md'),'Contract\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'p',repo,target:'main',checks:[]},base=await git.target(project);
  const owner={id:randomUUID(),cwd:repo,instructions:captureInstructions(root)};
  const team={id:'owner',outcome:'Document contract',acceptance:['Accurate documentation'],project,directory:join(root,'team'),effect:'change'};
  const request={base,assignments:[{key:'docs',outcome:'Document contract',acceptance:['Accurate documentation']}]};
  const identities=[{job:randomUUID(),author:randomUUID(),verifier:randomUUID()}];
  const [child]=await prepareAssignments(owner,team,request,identities);
  const [retried]=await prepareAssignments(owner,team,request,identities);
  assert.equal(retried.invocation.cwd,child.invocation.cwd,'An unchanged retry reuses the reserved workspace');
  writeFileSync(join(child.invocation.cwd,'README.md'),'Unexpected retained work\n');
  if(changed==='committed'){
    await git.command(child.invocation.cwd,'add','.');await git.command(child.invocation.cwd,'commit','-m','unexpected work');
  }
  const head=await git.command(child.invocation.cwd,'rev-parse','HEAD');
  const status=await git.command(child.invocation.cwd,'status','--porcelain');
  await assert.rejects(prepareAssignments(owner,team,request,identities),/not clean|uncommitted|reserved draft/);
  assert.equal(await git.command(child.invocation.cwd,'rev-parse','HEAD'),head,'Preparation must not reset retained commits');
  assert.equal(await git.command(child.invocation.cwd,'status','--porcelain'),status,'Preparation must not discard retained edits');
  assert.equal(readFileSync(join(child.invocation.cwd,'README.md'),'utf8'),'Unexpected retained work\n');
});

test('nested assignment preparation retains the configured role bindings across retry', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-team-provider-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = new GitDelivery();
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Factory Proof');
  await git.command(repo, 'config', 'user.email', 'proof@example.invalid');
  writeFileSync(join(repo, 'README.md'), 'Contract\n');
  await git.command(repo, 'add', '.');
  await git.command(repo, 'commit', '-m', 'baseline');
  const project = { id: 'p', repo, target: 'main', checks: [{ name: 'test', kind: 'test', executable: 'npm', args: ['test'] }] };
  const base = await git.target(project);
  const instructions = captureInstructions(root);
  const owner = { id: randomUUID(), cwd: repo, instructions };
  const copilot = { cli: 'copilot', model: testModel.modelId, reasoning: 'low' };
  const codex = { ...copilot, cli: 'codex' };
  const backend = {
    configuration: { version: 1, roles: { orchestrator: copilot, developer: codex, verifier: copilot } },
    commands: {
      codex: { executable: 'test-codex', args: ['codex-prefix'] },
      copilot: { executable: 'test-copilot', args: ['copilot-prefix'] },
    },
  };
  const team = { id: owner.id, outcome: 'Document contract', acceptance: ['Accurate wording'],
    project, directory: join(root, 'team'), effect: 'change', backend, rolePolicy: 1 };
  const prepare = (parent, scope, key, identities) => prepareAssignments(parent, scope, {
    base, assignments: [{ key, outcome: 'Inspect contract', acceptance: ['Inspect wording'] }],
  }, identities);
  const reserve = () => [{ job: randomUUID(), author: randomUUID(), verifier: randomUUID() }];

  const identities = reserve();
  const [child] = await prepare(owner, team, 'first', identities);
  assert.deepEqual(await prepare(owner, team, 'first', identities), [child]);
  const [nested] = await prepare(child.invocation, child.review.team, 'nested', reserve());
  for (const entry of [child, nested]) {
    assert.deepEqual(entry.invocation.backend, codex);
    assert.deepEqual(entry.invocation.backendCommand, backend.commands.codex);
    assert.deepEqual(entry.invocation.args, ['codex-prefix']);
    assert.deepEqual(entry.review.invocation.backend, copilot);
    assert.deepEqual(entry.review.invocation.backendCommand, backend.commands.copilot);
    assert.equal(entry.review.invocation.args[0], 'copilot-prefix');
    assert.equal(entry.invocation.modelObservation, 1);
    assert.equal(entry.review.invocation.modelObservation, 1);
    assert.notEqual(entry.invocation.id, entry.review.invocation.id);
    assert.equal(entry.invocation.mvpMode, 'change', 'Every contribution is a change assignment');
    assert.equal(entry.review.invocation.mvpMode, 'review');
    assert.equal(entry.review.invocation.mvpArtifactDirectory, undefined, 'Code-only reviewers cannot receive the author artifact write directory');
    const configuredChecks = [{ name: 'test', kind: 'test', executable: 'npm', args: ['test'] }];
    assert.deepEqual(entry.review.project.checks, configuredChecks);
    assert.deepEqual(entry.review.team.project.checks, configuredChecks);
    const scheduler = serializedCheckShell(entry.invocation.cwd, configuredChecks[0], repo);
    assert.deepEqual(entry.invocation.mvpChecks, [scheduler]);
    assert.deepEqual(suppliedAssignment(entry.invocation.stdin)?.checkScheduler, [scheduler]);
  }
});
