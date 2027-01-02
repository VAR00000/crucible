import './require-harness.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,renameSync,cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parseProjectChecks,unknownSettingWarnings,type Project} from '../src/project/project.ts';
import {isEnvironmentalCheckFailure} from '../src/temporal/ticket-decisions.ts';
import {FactoryStore} from '../src/store.ts';
import {copilotCommand,copilotIntakeCommand} from '../src/agents/copilot.ts';
import {verificationPolicyHash} from '../src/checks/verification-policy.ts';
import {leanGuidance,leanRoleGuidance} from '../src/checks/lean.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';

const spec={name:'Escrow',kind:'lean',proof:'Escrow.lean',theorems:['releaseOnce'],conformance:'check.mjs',sha256:'a'.repeat(64)};
test('a Lean check binds a fresh integration command and rejects ambiguous settings',()=>{
  const [check]=parseProjectChecks({checks:[spec]}).checks;
  assert.equal(check?.tier,'full');
  assert.equal(check?.runOnIntegration,true);
  assert.deepEqual(unknownSettingWarnings({checks:[spec]}),[]);
  for(const invalid of [{proof:'../escape.lean'},{theorems:[]},{theorems:['a\n#eval 0']},{sha256:''},{tier:'fast'},{runOnContribution:false}])
    assert.throws(()=>parseProjectChecks({checks:[{...spec,...invalid}]}),/Lean/);
});
test('planning, building and review get the Lean instructions only for a protected proof or work that asks for one',()=>{
  const root=mkdtempSync(join(tmpdir(),'lean-roles-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    const instructions=captureInstructions(root);
    const plain:Project={id:'escrow',repo:root,target:'main',checks:[]},proven={...plain,checks:parseProjectChecks({checks:[spec]}).checks};
    store.registerProject(proven);
    const plan=(project:Project,request:string)=>copilotIntakeCommand({...store.createIntake(project.id,request),instructions},project).stdin!;
    const planner=/Lean 4 applies only where the project or owner requests it.*mission-critical.*acceptance.*preserve existing proofs.*baseline outside the ticket.*fresh goal.*lean-proof\/SKILL\.md/;
    assert.doesNotMatch(plan(plain,'Fix release'),/Lean 4|lean-proof/);
    // Nobody has to know that Lean exists: a proof asked for in plain words is offered, and no test passes for one.
    for(const asked of ['Please prove that a payment is never released twice.','I want a proof, not a feeling.','Kannst du beweisen, dass es nie doppelt zahlt?',
      'Necesito una demostración de que nunca paga dos veces.','Can this be formally verified?'])
      assert.match(plan(plain,asked),/may ask for a proof.*Lean 4 proof.*property test.*never call a test a proof/,asked);
    for(const other of ['Improve the release','Approve the release and show the provider'])assert.doesNotMatch(plan(plain,other),/Lean 4/,other);
    assert.doesNotMatch(plan(plain,'Prove it with Lean 4'),/may ask for a proof/,'the choice is made');
    const source=join(root,'issue.json');
    writeFileSync(source,JSON.stringify({body:'The safety board wants it proven that no part flies past its limit.'}));
    const ticket={...store.createIntake(plain.id,'Build #7'),instructions,sources:[{tracker:'github',id:'7',url:'https://github.com/acme/escrow/issues/7',status:'read',file:source}]};
    assert.match(copilotIntakeCommand(ticket as unknown as Parameters<typeof copilotIntakeCommand>[0],plain).stdin!,/may ask for a proof/,'asked for in the ticket');
    assert.match(plan(plain,'Use Lean 4 for release'),planner);
    assert.match(plan(proven,'Fix release'),planner);
    assert.match(plan(proven,'Fix release'),/Protected Lean obligations.*Escrow.lean.*releaseOnce/);
    const job={id:'job',project:'escrow',phase:'Working',revision:1,generation:1,outcome:'Fix the release',acceptance:['It pays once'],dependencies:[],
      workspace:{path:root,branch:'factory/job',base:'base'},instructions} as unknown as Parameters<typeof copilotCommand>[1];
    for(const [role,text] of [['developer',/Lean 4 obligation.*owner-approved baseline.*conformance.*lean-proof\/SKILL\.md/],
      ['verifier',/Lean 4 obligations.*weakened.*sorry.*axioms.*conformance.*lean-proof\/SKILL\.md/]] as const){
      const input=(project:Project,change={})=>copilotCommand(role,{...job,...change},project).stdin!;
      assert.doesNotMatch(input(plain),/Lean 4|lean-proof/,role);
      assert.match(input(proven),text);
      assert.match(input(plain,{acceptance:['A Lean 4 theorem shows that it pays once']}),text);
    }
    const path=/lean-proof skill first: (.*SKILL\.md)/.exec(plan(proven,'Fix release'))![1]!;
    assert.match(readFileSync(path,'utf8'),/^name: lean-proof$/m);
    // Work captured by a version without the skill keeps its original input.
    assert.equal(leanRoleGuidance('developer',proven.checks,[],join(root,'older')),'');
  }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
test('the captured check refuses changed obligations, removal, unfinished proofs and implementation drift',t=>{
  if(spawnSync('lean',['--version']).status!==0){
    if(process.env.CRUCIBLE_REQUIRE_LEAN==='1')assert.fail('CI requires Lean');
    return t.skip('Lean CLI unavailable');
  }
  const cwd=mkdtempSync(join(tmpdir(),'lean-check-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  cpSync('docs/examples/lean',cwd,{recursive:true});
  const read=(file:string)=>readFileSync(join(cwd,file),'utf8');
  const write=(file:string,text:string)=>writeFileSync(join(cwd,file),text);
  const config=read('crucible.json');
  const [check]=parseProjectChecks(JSON.parse(config)).checks;
  const run=(command=check!)=>spawnSync(command.executable,command.args,{cwd,encoding:'utf8'});
  const good=run();
  assert.equal(good.status,0,good.stderr);
  for(const [path,change] of [['crucible.json','{"checks":[]}'],['Escrow.lean','theorem releaseOnce : True := trivial'],['check.mjs',''],['lean-toolchain','other'],['escrow.mjs',read('escrow.mjs').replace('next: false','next: pending')]] as const){
    const original=read(path);
    write(path,change);
    assert.notEqual(run().status,0,path);
    write(path,original);
  }

  const proof=read('Escrow.lean');
  const recapture=(body:string)=>{
    write('Escrow.lean',body);
    const sha256=spawnSync(process.execPath,['digest.mjs'],{cwd,encoding:'utf8'}).stdout.trim();
    const candidate=JSON.parse(config);
    candidate.checks[0].sha256=sha256;
    write('crucible.json',JSON.stringify(candidate));
    return parseProjectChecks(candidate).checks[0]!;
  };
  const authorized=recapture(proof+'\n-- Reviewed revision\n');
  assert.notEqual(verificationPolicyHash({checks:[check!]}),verificationPolicyHash({checks:[authorized]}));
  assert.notEqual(run().status,0);
  assert.equal(run(authorized).status,0);
  const missing=recapture(proof.replace('releaseOnce','renamed'));
  assert.notEqual(run(missing).status,0);
  const indirect=recapture(proof.replace('theorem releaseOnce','axiom unsafePremise : False\ntheorem releaseOnce').replace('exact ⟨rfl, rfl⟩','exact False.elim unsafePremise'));
  assert.match(run(indirect).stderr,/unsafePremise/);
  const unfinished=recapture(proof.replace('exact ⟨rfl, rfl⟩','sorry'));
  assert.match(run(unfinished).stderr,/sorryAx/);
});

test('planning discovers existing Lean files on the target without requiring new checks',()=>{
  const repo=mkdtempSync(join(tmpdir(),'lean-discovery-'));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,stdio:'ignore'});
  try{
    git('init','-b','main');
    writeFileSync(join(repo,'lean-toolchain'),'leanprover/lean4:v4.19.0');
    writeFileSync(join(repo,'Existing.lean'),'theorem existing : True := trivial');
    git('add','.');
    git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','Initial');
    writeFileSync(join(repo,'Draft.lean'),'');
    const text=leanGuidance({repo,target:'main',checks:[]});
    assert.match(text,/Existing\.lean/);
    assert.doesNotMatch(text,/Protected Lean obligations|Draft\.lean/);
  }finally{rmSync(repo,{recursive:true,force:true});}
});

for(const scenario of ['standard axioms','legacy files','early exit','missing tool','empty comparison']){
  test('Lean check handles '+scenario,t=>{
    if(scenario!=='missing tool'&&spawnSync('lean',['--version']).status!==0){
      if(process.env.CRUCIBLE_REQUIRE_LEAN==='1')assert.fail('CI requires Lean');
      return t.skip('Lean CLI unavailable');
    }
    const cwd=mkdtempSync(join(tmpdir(),'lean-review-'));
    t.after(()=>rmSync(cwd,{recursive:true,force:true}));
    cpSync('docs/examples/lean',cwd,{recursive:true});
    const config=join(cwd,'crucible.json');
    const policy=JSON.parse(readFileSync(config,'utf8'));
    const entry=policy.checks[0];
    if(scenario==='standard axioms'){
      writeFileSync(join(cwd,entry.proof),readFileSync(join(cwd,entry.proof),'utf8')+`
theorem balance (amount funds : Nat) (h : amount ≤ funds) : funds - amount + amount = funds := by omega
theorem idem (p : Prop) : (p ∧ p) = p := by simp
theorem choose (p : Prop) : p ∨ ¬ p := Classical.em p
`);
      entry.theorems.push('balance','idem','choose');
    }
    if(scenario==='early exit')writeFileSync(join(cwd,'escrow.mjs'),'process.exit(0); export function release(){}');
    if(scenario==='empty comparison')writeFileSync(join(cwd,entry.conformance),'export function verify() {}');
    entry.sha256=execFileSync(process.execPath,['digest.mjs'],{cwd,encoding:'utf8'}).trim();
    writeFileSync(config,JSON.stringify(policy));
    const [command]=parseProjectChecks(policy).checks;
    const run=()=>spawnSync(command!.executable,command!.args,{cwd,encoding:'utf8',env:scenario==='missing tool'?{...process.env,PATH:cwd}:process.env});
    if(scenario==='legacy files'){
      mkdirSync(join(cwd,'.factory'),{recursive:true});
      renameSync(config,join(cwd,'herdr-factory.json'));
      assert.equal(run().status,0);
      renameSync(join(cwd,'herdr-factory.json'),join(cwd,'.factory/project.json'));
      assert.equal(run().status,0);
      writeFileSync(config,'{"checks":[]}');
      assert.notEqual(run().status,0);
    }else{
      const result=run();
      if(scenario==='missing tool'){
        assert.equal(result.status,75);
        assert.ok(isEnvironmentalCheckFailure({state:'completed',exitCode:75},['Its output ends:\n'+result.stdout]));
      }else if(scenario==='standard axioms')assert.equal(result.status,0,result.stderr);
      else assert.notEqual(result.status,0);
    }
  });
}

test('random inputs of a comparison repeat for one commit, change with the next and can be replayed',t=>{
  if(spawnSync('lean',['--version']).status!==0){
    if(process.env.CRUCIBLE_REQUIRE_LEAN==='1')assert.fail('CI requires Lean');
    return t.skip('Lean CLI unavailable');
  }
  const cwd=mkdtempSync(join(tmpdir(),'lean-random-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  cpSync('docs/examples/lean',cwd,{recursive:true});
  const checks=parseProjectChecks(JSON.parse(readFileSync(join(cwd,'crucible.json'),'utf8'))).checks;
  const env={...process.env};delete env.CRUCIBLE_COMPARISON_SEED;
  const run=(seed?:string)=>spawnSync(checks[1]!.executable,checks[1]!.args,{cwd,encoding:'utf8',env:seed===undefined?env:{...env,CRUCIBLE_COMPARISON_SEED:seed}});
  const git=(...args:string[])=>execFileSync('git',args,{cwd,stdio:'ignore'});
  const commit=()=>git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','Next');
  const seed=(text:string)=>/seed (\d+)/.exec(text)?.[1];

  git('init','-b','main');git('add','.');commit();
  const first=run();
  assert.equal(first.status,0,first.stderr);
  assert.match(first.stdout,/Passed comparisons: 504/);
  assert.ok(seed(first.stdout));
  assert.equal(run().stdout,first.stdout);
  commit();
  assert.notEqual(seed(run().stdout),seed(first.stdout));

  assert.equal(spawnSync(process.execPath,['refund-check.mjs'],{cwd,encoding:'utf8',env}).status,0,'The example also runs by hand');
  // Wrong for every payment except the chosen ones, so only random inputs can find it.
  writeFileSync(join(cwd,'refund.mjs'),'export function refund(paid,refunded,asked){return asked>paid?paid-refunded:paid===500?Math.min(asked,paid-refunded):asked;}');
  const broken=run();
  assert.equal(broken.status,1);
  const found=seed(broken.stderr)!;
  assert.match(broken.stderr,new RegExp('CRUCIBLE_COMPARISON_SEED='+found));
  assert.match(broken.stderr,/input/);
  commit();
  assert.equal(run(found).stderr,broken.stderr,'The seed repeats the failure on another commit');
  for(const wrong of ['','-1','1.5','4294967296','abc'])assert.match(run(wrong).stderr,/CRUCIBLE_COMPARISON_SEED needs a whole number/);
});
