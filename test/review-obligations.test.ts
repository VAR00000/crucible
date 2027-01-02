import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {validateIntakeReply} from '../src/work/planning.ts';
import {conformanceDescriptions,conformanceFindings,conformanceGuidance,fileConformanceTickets,securityAssignment,securitySectionFindings,validSecurity,type SecurityReview} from '../src/checks/review-obligations.ts';

type Verdict={pass:boolean;status:string;findings:string[]};
const activities:string='../src/temporal/activities.mjs';
const {readVerification}=await import(activities) as {readVerification:(invocation:object,candidate:string,base:string)=>Promise<Verdict>};
const input=(assignment:object)=>'GUIDANCE'+ROLE_ASSIGNMENT+JSON.stringify(assignment,null,2)+ROLE_EVIDENCE+', complete its evidence.';

const security:SecurityReview={signals:[{kind:'untrusted-input',where:'issue text reaches the shell'},{kind:'secrets',where:'the deploy token'}],
  deployment:'public',review:'required',reason:'Untrusted text reaches a shell in a public service'};
const brief={outcome:'Run the issue command',acceptance:['The command runs'],dependencies:[]};

test('planning records the security pass on the brief and refuses a malformed one',()=>{
  const reply=(value:unknown)=>validateIntakeReply({message:'Ready.',notes:'',ready:true,brief:{...brief,security:value}},false);
  assert.deepEqual(reply(security).brief?.security,security);
  assert.equal(reply(undefined).brief?.security,undefined);
  const none={signals:[],deployment:'local',review:'not-required',reason:'A local formatter with no input from outside'};
  assert.deepEqual(validSecurity(none),none);
  for(const invalid of [{...security,review:'maybe'},{...security,reason:' '},{...security,deployment:'cloud'},
    {...security,signals:[{kind:'shell',where:'x'}]},{...security,signals:[{kind:'secrets'}]},{...security,extra:true},[]])
    assert.throws(()=>reply(invalid),/security needs \{signals/);
});

test('an agreed contract document must load as the factory reads it',()=>{
  const reply=(content:string)=>validateIntakeReply({message:'Ready.',notes:'',ready:true,
    brief:{...brief,documents:[{path:'.factory/contract.yaml',content}]}},false);
  assert.ok(reply('api: []\ninvariants: []\nambiguities: []\n').brief?.documents);
  assert.throws(()=>reply('api: []\ninvariants: []\nambiguities:\n  - {question: Which dates?, stage: s, ticket: 1}\n'),/ambiguities\[0\]\.about: required/);
});

test('a ticket Verifier pass counts only with the security section planning required',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-security-verdict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','T');await git.command(repo,'config','user.email','t@example.invalid');
  writeFileSync(join(repo,'run.js'),'export const run=()=>0;\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'run.js'),'export const run=text=>JSON.stringify(text);\n');
  await git.command(repo,'commit','-am','Quote the issue text');
  const candidate=await git.command(repo,'rev-parse','HEAD');
  let count=0;
  const read=async(verdict:object,assignment:object)=>{
    const directory=join(root,'verifier-'+count++);mkdirSync(directory);
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',
      data:{content:JSON.stringify({candidate,findings:[],...verdict}),toolRequests:[]}})+'\n');
    return readVerification({id:'v'+count,cwd:repo,directory,stdin:input(assignment)},candidate,base);
  };
  const required={role:'verifier',securityReview:securityAssignment(security,'verifier')};
  const missing=await read({pass:true},required);
  assert.equal(missing.pass,false);
  assert.deepEqual(missing.findings,['The independent Verifier passed without the required security section for untrusted-input, secrets.']);
  const partial=await read({pass:true,security:{summary:'Checked',signals:[{kind:'untrusted-input',evidence:'quoted as JSON'}]}},required);
  assert.match(partial.findings[0]!,/for secrets\.$/);
  // #61: a refusal about the verdict's own fields is marked, so the same Verifier is asked once to resubmit it.
  assert.equal((missing as {correctable?:true}).correctable,true);
  assert.equal(((await read({findings:[]},{role:'verifier'})) as {correctable?:true}).correctable,true,'no pass value');
  assert.equal(((await read({pass:false,findings:['It fails.']},required)) as {correctable?:true}).correctable,undefined,'a rejection is not');
  const complete={summary:'Both signals are handled',signals:[{kind:'untrusted-input',evidence:'run.js quotes the text'},{kind:'secrets',evidence:'no token is read'}]};
  assert.equal((await read({pass:true,security:complete},required)).status,'passed');
  assert.equal((await read({pass:false,findings:['The command still runs raw text']},required)).status,'rejected','a rejection needs no section');
  const notRequired={role:'verifier',securityReview:securityAssignment({...security,review:'not-required'},'verifier')};
  assert.equal((await read({pass:true},notRequired)).status,'passed');
  assert.equal((await read({pass:true},{role:'verifier'})).status,'passed');
});

test('each role reads the security pass with its own rule',()=>{
  assert.match(securityAssignment(security,'verifier').rule,/Add top-level "security"/);
  assert.match(securityAssignment(security,'developer').rule,/Handle each signal safely/);
  assert.match(securityAssignment({...security,review:'not-required'},'verifier').rule,/no security review necessary/);
  assert.deepEqual(securitySectionFindings(undefined,{pass:true}),[]);
});

test('conformance findings are read strictly, shown as follow-ups and filed once',async t=>{
  const drift={kind:'drift',summary:'The docs name a retired importer.',acceptance:'The docs name the current importer'};
  assert.deepEqual(conformanceFindings([drift]),[drift]);
  assert.deepEqual(conformanceFindings([]),[]);
  assert.equal(conformanceFindings(undefined),undefined);
  assert.equal(conformanceFindings([{...drift,kind:'style'}]),undefined);
  assert.equal(conformanceFindings([{...drift,acceptance:''}]),undefined);
  const uncovered={kind:'uncovered',summary:'The new CSV export has no test, invariant scope or eval.',acceptance:'A check fails when the export drops a column'};
  assert.deepEqual(conformanceFindings([uncovered]),[uncovered],'new behaviour nothing would catch is a conformance kind (#998)');
  assert.match(conformanceGuidance,/uncovered a new behaviour/);
  assert.match(conformanceGuidance,/a sentence of the README or a guide that is no longer true/);
  assert.match(conformanceDescriptions.uncovered,/new behaviour that no check, invariant or eval would catch/);
  const directory=mkdtempSync(join(tmpdir(),'hf-conformance-'));t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const filed=await fileConformanceTickets({repo:directory,tracker:{type:'none'}},'goal',directory,[drift as never]);
  assert.deepEqual(filed,[{...drift,local:true}]);
  const receipt=JSON.parse(readFileSync(join(directory,'conformance-tickets.json'),'utf8'));
  assert.deepEqual(receipt.filed,filed);
  assert.deepEqual(await fileConformanceTickets({repo:directory,tracker:{type:'none'}},'goal',directory,[]),filed,'a repeated read keeps the first filing');
});

test('a ticket\'s Developer and Verifier receive the goal\'s security pass with their own rule',async t=>{
  const {FactoryStore}=await import('../src/store.ts');
  const {captureInstructions}=await import('../src/contracts/engineering-skills.ts');
  const {prepareRootAssignment}=await import('../src/temporal/root-assignment.ts');
  const {suppliedAssignment}=await import('../src/checks/invariant-verdict.ts');
  const root=mkdtempSync(join(tmpdir(),'hf-security-assignment-')),repo=join(root,'repo');mkdirSync(repo);
  const store=new FactoryStore(join(root,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const git=new GitDelivery();
  await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Initial');
  const project={id:'fixture',repo,target:'main',tracker:{type:'none' as const},planning:{requireCaseBlock:false},
    checks:[{name:'unit',kind:'test' as const,executable:process.execPath,args:['--version']}]};
  store.registerProject(project);
  const intake=store.createIntake(project.id,brief.outcome,{brief:{...brief,security},instructions:captureInstructions(root)});
  const ready=store.updateIntake(intake.id,intake.revision,{ready:true});
  const [developer,,review]=await prepareRootAssignment(ready,project,{id:'secure',base:await git.target(project),directory:join(root,'secure')});
  const developerRule=suppliedAssignment(developer.stdin)?.securityReview as {rule:string;signals:unknown};
  const verifierRule=suppliedAssignment(review?.invocation.stdin)?.securityReview as {rule:string;signals:unknown};
  assert.deepEqual(developerRule.signals,security.signals);
  assert.match(developerRule.rule,/Handle each signal safely/);
  assert.match(verifierRule.rule,/Add top-level "security"/);
});

test('a plan for a delivery branch may hold no document that the branch refuses',async t=>{
  const {retainIntakeReply}=await import(activities) as {retainIntakeReply:(directory:string)=>Promise<{finding?:string;correction?:true;path?:string}>};
  const root=mkdtempSync(join(tmpdir(),'hf-fixed-policy-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const turn=async(name:string,path:string,fixedPolicy?:object)=>{
    const directory=join(root,name);mkdirSync(directory);
    writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:name,directory,cwd:root,executable:'unused',args:[],...(fixedPolicy?{fixedPolicy}:{})}));
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',
      data:{content:JSON.stringify({message:'Ready.',notes:'',ready:true,brief:{...brief,documents:[{path,content:'# Agreed'}]}}),toolRequests:[]}})+'\n');
    return retainIntakeReply(directory);
  };
  const fixed={files:['crucible.json','.factory/architecture.md'],target:'main'};
  const refused=await turn('rules','.factory\\Architecture.md',fixed);
  assert.equal(refused.correction,true);
  assert.match(refused.finding!,/architecture\.md, and this work goes to a delivery branch\. They stay as they are on main/i);
  assert.ok((await turn('map','ARCHITECTURE.md',fixed)).path,'the recorded architecture may be agreed there');
  assert.ok((await turn('target','.factory/architecture.md')).path,'work for the target branch may change it');
});

test('a planner whose captured instructions ask for the security pass cannot settle a brief without it',async t=>{
  const {captureInstructions}=await import('../src/contracts/engineering-skills.ts');
  const {planningRequiresSecurity}=await import('../src/checks/review-obligations.ts');
  const {retainIntakeReply}=await import(activities) as {retainIntakeReply:(directory:string)=>Promise<{finding?:string;correction?:true;path?:string}>};
  const root=mkdtempSync(join(tmpdir(),'hf-security-required-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const instructions=captureInstructions(root);
  assert.equal(planningRequiresSecurity(instructions),true);
  assert.equal(planningRequiresSecurity(undefined),false,'an intake without captured instructions keeps the old contract');
  assert.throws(()=>validateIntakeReply({message:'Ready.',notes:'',ready:true,brief},false,{security:true}),/A settled brief needs brief\.security/);
  assert.ok(validateIntakeReply({message:'Still asking.',notes:'',ready:false,brief},false,{security:true}));
  const turn=async (name:string,reply:object)=>{
    const directory=join(root,name);mkdirSync(directory);
    writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:name,directory,cwd:root,executable:'unused',args:[],instructions}));
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',
      data:{content:JSON.stringify(reply),toolRequests:[]}})+'\n');
    return retainIntakeReply(directory);
  };
  const refused=await turn('without',{message:'Ready.',notes:'',ready:true,brief});
  assert.equal(refused.correction,true);
  assert.match(refused.finding!,/brief\.security/);
  // The correction carries an example that passes as it is copied (portal fault 414).
  const example=JSON.parse('{'+/"security":\{"signals":\[\].*?\}/.exec(refused.finding!)![0]+'}').security;
  assert.deepEqual(validSecurity(example),example);
  assert.ok((await turn('with',{message:'Ready.',notes:'',ready:true,brief:{...brief,security}})).path);
});
