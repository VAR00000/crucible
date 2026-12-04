import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {GitDelivery} from '../src/git.ts';
import {invariantFindings,listInvariants,missingInvariants,ROLE_ASSIGNMENT,ROLE_EVIDENCE,suppliedAssignment} from '../src/invariant-verdict.ts';
import {roleReminder,FORMAT_REMINDER} from '../src/role-result.ts';
import {validateIntakeReply} from '../src/planning.ts';

type Verdict={pass:boolean;status:string;findings:string[]};
const activities:string='../experiments/temporal/activities.mjs';
const {readVerification}=await import(activities) as {readVerification:(invocation:object,candidate:string,base:string)=>Promise<Verdict>};

const invariants=[{index:1,rule:'Amounts are integer cents everywhere.'},{index:6,rule:'Rounding is half away from zero.'}];
const input=(assignment:object)=>'GUIDANCE'+ROLE_ASSIGNMENT+JSON.stringify(assignment,null,2)+ROLE_EVIDENCE+', complete its evidence.';

test('invariants are listed with their recorded numbers, continuation lines included',()=>{
  assert.deepEqual(listInvariants('1. Cents only;\n   no floats.\n2. One normaliser.\n\n6. Half away from zero.'),
    [{index:1,rule:'Cents only; no floats.'},{index:2,rule:'One normaliser.'},{index:6,rule:'Half away from zero.'}]);
  assert.deepEqual(listInvariants('- First\n- Second'),[{index:1,rule:'First'},{index:2,rule:'Second'}]);
  assert.deepEqual(listInvariants('A single paragraph rule.'),[{index:1,rule:'A single paragraph rule.'}]);
});

test('the factory, not the Verifier, decides what each reported invariant status means',()=>{
  const held=[{index:1,status:'held',evidence:'integer cents'},{index:6,status:'held',evidence:'roundHalfAway'}];
  const options={changesDecision:[] as number[],recordChanged:false};
  assert.deepEqual(invariantFindings(invariants,held,options),[]);
  assert.deepEqual(invariantFindings([],undefined,options),[],'no recorded invariants, nothing to enforce');
  const violated=invariantFindings(invariants,[held[0],{index:6,status:'violated',evidence:'toFixed rounds half to even'}],options);
  assert.equal(violated.length,1);assert.match(violated[0]!,/invariant 6 \("Rounding is half away from zero\."\) is violated\. Evidence: toFixed/);
  const changed=[{index:1,status:'changed',evidence:'medianExpense uses floats'},held[1]];
  assert.match(invariantFindings(invariants,changed,options)[0]!,/does not change that decision/,'a change the ticket does not name is a rejection');
  assert.match(invariantFindings(invariants,changed,{changesDecision:[1],recordChanged:false})[0]!,/does not update ARCHITECTURE\.md/);
  assert.deepEqual(invariantFindings(invariants,changed,{changesDecision:[1],recordChanged:true}),[],'a named, recorded decision change passes');
  assert.deepEqual(missingInvariants(invariants,[held[0]]),[6]);
  assert.match(invariantFindings(invariants,[held[0]],options)[0]!,/does not report architecture invariant 6/);
  assert.match(invariantFindings(invariants,undefined,options)[0]!,/invariants 1, 6/);
});

test('one reminder each: the JSON first, then the complete invariants list for a Verifier given invariants',()=>{
  const verifier=input({role:'verifier',architecture:{invariants}}),asked=new Set<string>();
  assert.equal(roleReminder('All done.',verifier,asked),FORMAT_REMINDER);
  assert.equal(roleReminder('All done.',verifier,asked),undefined,'the JSON reminder is sent once');
  assert.match(roleReminder('{"candidate":"abc1234","pass":true}',verifier,asked)!,/every supplied architecture invariant/);
  assert.equal(roleReminder('{"candidate":"abc1234","pass":true}',verifier,asked),undefined,'the invariants reminder is sent once');
  assert.equal(roleReminder('{"candidate":"abc1234","pass":true}',input({role:'developer',architecture:{invariants}}),new Set()),undefined);
  assert.equal(roleReminder('{"candidate":"abc1234","pass":true,"invariants":[{"index":1,"status":"held"},{"index":6,"status":"held"}]}',verifier,new Set()),undefined);
  assert.equal(suppliedAssignment('no assignment here'),undefined);
});

test('intake may mark the recorded invariants an outcome changes; anything else is refused',()=>{
  const reply=(changesDecision:unknown)=>validateIntakeReply({message:'m',notes:'n',ready:true,start:true,
    brief:{outcome:'o',acceptance:['a'],dependencies:[],changesDecision}},false);
  assert.deepEqual(reply([2]).brief!.changesDecision,[2]);
  assert.equal(reply(undefined).brief!.changesDecision,undefined);
  assert.equal(reply([]).brief!.changesDecision,undefined,'the schema default [] changes nothing');
  assert.throws(()=>reply(['2']),/changesDecision/);assert.throws(()=>reply([0]),/changesDecision/);
});

test('a verdict is rejected for a violated, unflagged, unrecorded or missing invariant whatever pass says',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-invariant-verdict-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','T');await git.command(repo,'config','user.email','t@example.invalid');
  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n1. Amounts are integer cents everywhere.\n6. Rounding is half away from zero.\n');
  writeFileSync(join(repo,'stats.js'),'export const mean=c=>c;\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'stats.js'),'export const mean=c=>(c/100).toFixed(2);\n');await git.command(repo,'commit','-am','float mean');
  const floats=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n1. Amounts are integer cents, except statistics.\n6. Rounding is half away from zero.\n');
  await git.command(repo,'commit','-am','record the decision');
  const recorded=await git.command(repo,'rev-parse','HEAD');
  const read=async(name:string,candidate:string,verdict:object,assignment:object={role:'verifier',architecture:{invariants}})=>{
    const directory=join(root,name);mkdirSync(directory);await git.command(repo,'checkout','-q','--detach',candidate);
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',data:{content:JSON.stringify({candidate,...verdict}),toolRequests:[]}})+'\n');
    return readVerification({id:name,cwd:repo,directory,stdin:input(assignment)},candidate,base);
  };
  const held=[{index:1,status:'held',evidence:'cents'},{index:6,status:'held',evidence:'half away'}];
  const changed=[{index:1,status:'changed',evidence:'statistics use floats'},held[1]];
  assert.equal((await read('held',floats,{pass:true,findings:[],invariants:held})).status,'passed');
  const violated=await read('violated',floats,{pass:true,findings:[],invariants:[{index:1,status:'violated',evidence:'stats.js divides by 100'},held[1]]});
  assert.equal(violated.status,'rejected','a pass with a violated invariant is a rejection');
  assert.match(violated.findings[0]!,/invariant 1 .* is violated\. Evidence: stats\.js divides by 100/);
  assert.equal((await read('unflagged',recorded,{pass:true,findings:[],invariants:changed})).status,'rejected','"the user approved" is no decision change');
  assert.match((await read('unrecorded',floats,{pass:true,findings:[],invariants:changed},{role:'verifier',architecture:{invariants},changesDecision:[1]})).findings[0]!,
    /does not update ARCHITECTURE\.md/);
  assert.equal((await read('decided',recorded,{pass:true,findings:[],invariants:changed},{role:'verifier',architecture:{invariants},changesDecision:[1]})).status,'passed',
    'a flagged change recorded in the candidate passes');
  const missing=await read('missing',floats,{pass:true,findings:[],invariants:[held[0]]});
  assert.equal(missing.status,'rejected');assert.match(missing.findings[0]!,/invariant 6/);
  assert.equal((await read('none-supplied',floats,{pass:true,findings:[]},{role:'verifier'})).status,'passed','without recorded invariants nothing changes');
});
