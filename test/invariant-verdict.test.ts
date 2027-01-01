import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';
import {criteriaReminder,doubtReminder,inScopeReports,invariantFindings,listInvariants,missingInvariants,reviewedCandidate,ROLE_ASSIGNMENT,ROLE_EVIDENCE,
  suppliedAssignment,suppliedInvariants,suppliesScopedInvariants,violatedReports,withAssignment,withAssignmentAcceptance} from '../src/checks/invariant-verdict.ts';
import {changedRules} from '../src/contracts/changed-rules.ts';
import {emptyLedger,LEDGER_HEADER,ledgerText,ownerChangedRules,recordRejection,recordRulings,revokeRuling,type FindingsLedger} from '../src/checks/findings-ledger.ts';
import {roleReminder,FORMAT_REMINDER} from '../src/checks/role-result.ts';
import {validateIntakeReply} from '../src/work/planning.ts';
import {applyCasePlanning} from '../src/checks/case-dispatch.ts';
import {currentRuleNumbers} from '../src/checks/architecture.ts';
import {prepareRootAssignment} from '../src/temporal/root-assignment.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {testModel} from '../src/install/test-model.ts';
import type {Intake} from '../src/store.ts';

type Verdict={pass:boolean;status:string;findings:string[];ledger?:{finding:number}[]};
const activities:string='../src/temporal/activities.mjs';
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

test('only a known status for a supplied invariant counts as a report, by its number or its ID',()=>{
  const known=[{index:1,id:'MONEY-001',rule:'Cents.'},{index:2,rule:'Rounding.'}];
  const missing=(...reported:unknown[])=>missingInvariants(known,reported);
  assert.deepEqual(missing({index:1,status:'held'},{index:2,status:'changed'}),[]);
  assert.deepEqual(missing({index:' MONEY-001 ',status:'held'}),[2]);
  assert.deepEqual(missing({id:'MONEY-001',status:'violated'}),[2]);
  for(const nothing of [null,'held',7,{status:'held'},{index:1,status:'fine'},{index:1},{index:'1',status:'held'},{id:'MONEY-002',status:'held'},{index:undefined,status:'held'}])
    assert.deepEqual(missing(nothing),[1,2],JSON.stringify(nothing));
  assert.match(invariantFindings(known,[{index:1,status:'violated',evidence:' floats '},{index:2,status:'held'}],{changesDecision:[],recordChanged:false})[0]!,/ Evidence: floats$/);
});

test('a final review names each violated invariant and nothing else',()=>{
  assert.deepEqual(violatedReports([{index:1,status:'held',evidence:'ok'},{index:2,status:'violated',evidence:'x'.repeat(400)},{index:3,id:'MONEY-003',status:'violated'},null]),
    ['2: '+'x'.repeat(300),'MONEY-003']);
  assert.deepEqual(violatedReports(undefined),[]);
});

test('reports on invariants that the ticket left out are dropped, and every other one stays',()=>{
  const reported=[{index:1,status:'violated'},{index:4,status:'violated'},{index:' MONEY-005 ',status:'violated'},{id:'MONEY-006',status:'violated'},null,'odd'];
  const left=(outOfScope:object)=>inScopeReports(reported,{architecture:{outOfScope}});
  assert.deepEqual(left({titles:{'ARCHITECTURE.md':['4 **Fourth.**','MONEY-005 **Fifth.**']}}),[reported[0],reported[3],null,'odd']);
  assert.deepEqual(left({invariants:[{index:4,scope:['src/']},{index:1,scope:[7]},{index:1},null]}),[reported[0],...reported.slice(2)]);
  assert.equal(inScopeReports(reported,{architecture:{}}),reported);
  assert.equal(inScopeReports('none',{architecture:{outOfScope:{titles:{a:['4 x']}}}}),'none');
});

test('an assignment is read and replaced inside its input, and anything unreadable supplies nothing',()=>{
  const assignment={role:'verifier',acceptance:['A']},whole=input(assignment);
  const changed=withAssignmentAcceptance(whole,['B']);
  assert.deepEqual(suppliedAssignment(changed),{role:'verifier',acceptance:['B']});
  assert.equal(changed,input({...assignment,acceptance:['B']}),'the text around it stays');
  assert.throws(()=>withAssignmentAcceptance('nothing',['B']),/has no assignment/);
  assert.throws(()=>withAssignment('nothing',{}),/has no assignment/);
  for(const text of ['[1]','7','null','{broken'])assert.equal(suppliedAssignment(ROLE_ASSIGNMENT+text+ROLE_EVIDENCE),undefined,text);
  assert.equal(suppliedAssignment(ROLE_ASSIGNMENT+'{}'),undefined,'an input that was cut off');
  const supplied=suppliedInvariants({architecture:{invariants:[...invariants,null,{index:'1',rule:'x'},{index:3},{rule:'y'}]},changesDecision:[1,'2',1.5],agreedDocuments:{commit:7}});
  assert.deepEqual(supplied,{invariants,changesDecision:[1]});
  assert.equal(suppliedInvariants({agreedDocuments:{commit:'abc'}}).reference,'abc');
  assert.equal(suppliesScopedInvariants(input({architecture:{invariants}})),false);
  assert.equal(suppliesScopedInvariants(input({architecture:{invariants:[invariants[0],{...invariants[1],scope:['src/']}]}})),true);
  const candidate=(text:string)=>reviewedCandidate('Verify.\n\nVerification candidate:\n'+text);
  assert.deepEqual(candidate('{"candidate":"a"}'),{candidate:'a'});
  for(const text of ['[1]','7','null','{broken'])assert.equal(candidate(text),undefined,text);
});

test('only a Verifier is asked about a doubt beside `held`',()=>{
  const verdict={pass:true,invariants:[{index:1,status:'held',evidence:'A judgment call.'},{index:6,status:'held',evidence:'ok'}]};
  assert.match(doubtReminder(verdict,input({role:'verifier',architecture:{invariants}}))!,/- 1: A judgment call\./);
  assert.equal(doubtReminder(verdict,input({role:'developer',architecture:{invariants}})),undefined);
  assert.equal(doubtReminder(undefined,input({role:'verifier',architecture:{invariants}})),undefined);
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

test('a doubt beside `held` is asked about once',()=>{
  const verifier=input({role:'verifier',architecture:{invariants:[invariants[0],{index:77,id:'MAIL-001',rule:'**Mails go out through the outbox.**'}]}});
  const verdict=(evidence:string,extra:object={},status='held')=>JSON.stringify({candidate:'abc1234',pass:true,invariants:[{index:1,status:'held',evidence:'src/a.ts:3 keeps the total in cents.'},{index:77,status,evidence}],...extra});
  const ask=(reply:string)=>roleReminder(reply,verifier,new Set());
  for(const evidence of ['src/mail.ts:4 sends directly. Judgment call, noted in followUps.','The file is a derived copy.','The owner request explicitly asks for it.','It adds a second writer beside the outbox, which still works.','I am not sure that this counts.','The gate no longer compares the base.','Only the comparison against the current base is removed, as the owner asked.',
    "The invariant's text does not forbid a second copy.",'The rule does not mention a second writer; src/b.ts:4 adds one.','This is not blocking but arguable.'])
    assert.match(ask(verdict(evidence))!,/^Your verdict reports these invariants as `held`[^]*\n- MAIL-001: [^]*\nDecide each one\./,evidence);
  assert.doesNotMatch(ask(verdict('A judgment call.'))!,/\n- 1: /,'only the doubted invariant is named');
  assert.match(ask(verdict('Unchanged.',{followUps:[{kind:'idea',note:'mail-001 should name the new route.'}]}))!,/- MAIL-001: idea mail-001 should name/);
  assert.match(ask(verdict('Unchanged.',{findings:[{summary:'Invariant 1 may not hold.',case:'none'}]}))!,/- 1: Invariant 1 may not hold/);
  for(const plain of [verdict('src/mail.ts:4 queues the mail with queueMail.'),verdict('Unchanged.',{followUps:[{kind:'idea',note:'Invariant 12 has no test.'}]}),verdict('A judgment call.',{},'violated'),verdict('A judgment call.',{waiting:{kind:'external'}}),
    ...['No caller bypasses the outbox.','It cannot be bypassed.','It isn’t a second copy.','No check is removed or loosened.','The guard is never relaxed.','The check still passes after the dead helper is removed.',
      'I tried a second path: src/b.ts:7 also goes through the outbox.'].map(evidence=>verdict(evidence)),verdict('There is no second copy of the data.'),verdict('The ticket requires a new mail; src/mail.ts:9 queues it.'),verdict('Unchanged.',{followUps:[{kind:'idea',note:'E-MAIL-001 is another one.'}]})])
    assert.equal(ask(plain),undefined,plain);
  assert.match(ask(verdict('Unchanged.',{mvpReview:{findings:[{classification:'FOLLOW-UP',summary:'x'.repeat(900)+' MAIL-001 has a new route'}]}}))!,/- MAIL-001: …x+ MAIL-001 has a new route\n/,'a long text is quoted around the name');
  assert.match(ask(verdict('A judgment call.'))!,/`changed` instead when `changesDecision`/);
  const asked=new Set<string>();
  assert.ok(roleReminder(verdict('A judgment call.'),verifier,asked));
  assert.equal(roleReminder(verdict('Not sure.'),verifier,asked),undefined,'the second answer stands');
  assert.equal(roleReminder(verdict('Not sure.'),input({role:'developer',architecture:{invariants}}),new Set()),undefined);
});

test('intake may mark the recorded invariants an outcome changes; anything else is refused',()=>{
  const reply=(changesDecision:unknown)=>validateIntakeReply({message:'m',notes:'n',ready:true,start:true,
    brief:{outcome:'o',acceptance:['a'],dependencies:[],changesDecision}},false);
  assert.deepEqual(reply([2]).brief!.changesDecision,[2]);
  assert.equal(reply(undefined).brief!.changesDecision,undefined);
  assert.equal(reply([]).brief!.changesDecision,undefined,'the schema default [] changes nothing');
  assert.throws(()=>reply(['2']),/changesDecision/);assert.throws(()=>reply([0]),/changesDecision/);
});

test('a plan that says a recorded rule changes needs changesDecision before anyone builds it (#1252)',()=>{
  const reply=(notes:string,extra:object={},acceptance='isEven(4) is true')=>validateIntakeReply({message:'m',notes,ready:true,start:true,
    brief:{outcome:'Add isEven(n)',acceptance:[acceptance],dependencies:[],...extra}},false);
  const chosen='The owner chose. The invariant is changed (option B, the recommendation).';
  assert.throws(()=>reply(chosen),/says "The invariant is changed \(option B, the recommendation\)", but no ticket has changesDecision/);
  assert.throws(()=>reply('n',{},'MATH-001 in docs/invariants/math.md is changed to allow booleans'),/no ticket has changesDecision/);
  assert.throws(()=>reply('- Change the recorded rule MATH-001: booleans are allowed'),/no ticket has changesDecision/);
  assert.deepEqual(reply(chosen,{changesDecision:[2]}).brief!.changesDecision,[2]);
  for(const kept of ['The invariant is not changed.','MATH-001 stays as it is. The README is changed.','If the invariant is changed later, ask again.',
    'Do not change the recorded rule MATH-001.','Invariant 2 holds; the parser changes.','The rate in EUR-USD is replaced.',
    'Replace SHA-256 with BLAKE3.','Change PROJ-123 to use the new parser.','ADR-001 is replaced by ADR-002.'])assert.ok(reply(kept).brief,kept);
  assert.ok(validateIntakeReply({message:'Which?',notes:chosen,ready:false,start:false},false),'a discussion is no plan yet');
});

test('an approved rule change follows its rule when the numbers shift, and never passes to another rule (#1048)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-invariant-shift-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','T');await git.command(repo,'config','user.email','t@example.invalid');
  const commit=async(...rules:string[])=>{
    writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n'+rules.map((rule,index)=>`${index+1}. ${rule}\n`).join(''));
    await git.command(repo,'add','.');await git.command(repo,'commit','-m','rules');
  };
  const cents='**Amounts are integer cents.** Never a float.',audit='**Every change is audited.** No exceptions.',names='**Names are unique.** Per project.';
  await commit(names,cents,audit);
  const project={id:'p',repo,target:'main',checks:[{name:'contract',kind:'test' as const,executable:'node',args:['--test']}],planning:{requireCaseBlock:false}};
  const draft={id:'intake',project:'p',messages:[{role:'user' as const,content:'Use floats for statistics'}]} as unknown as Intake;
  const answer=validateIntakeReply({message:'m',notes:'n',ready:true,start:false,brief:{outcome:'Use floats for statistics',acceptance:['Uses floats'],dependencies:[],changesDecision:[2]}},false);
  const planned=applyCasePlanning(project,draft,answer);
  const copilot={cli:'copilot' as const,model:testModel.modelId,reasoning:'low' as const};
  let run=0;
  const assigned=async(brief:Intake['brief'],plan?:Intake['plan'],planKey?:string)=>{
    const [author,,review]=await prepareRootAssignment({...draft,ready:true,pending:false,notes:'',instructions:captureInstructions(root),brief,plan},project,
      {id:'ticket-'+ ++run,planKey,directory:join(root,'ticket-'+run),base:await git.target(project),
        backend:{configuration:{version:1,roles:{orchestrator:copilot,developer:copilot,verifier:copilot}},commands:{copilot:{executable:'fixture-copilot',args:[]}}} as never});
    const developer=suppliedAssignment(author.stdin)!,verifier=suppliedAssignment(review!.invocation.stdin)!;
    assert.deepEqual(developer.changesDecision,verifier.changesDecision);
    return {numbers:developer.changesDecision,context:String(developer.context??'')};
  };
  assert.deepEqual((await assigned(planned.brief)).numbers,[2]);
  // A rule is added in front before the owner says go. The planning turn for the go repeats the number it was approved under.
  await commit(names,audit.replace('No exceptions.','Always.'),cents,'**Dates are UTC.**');
  const go=applyCasePlanning(project,{...draft,brief:planned.brief},{...answer,start:true});
  assert.deepEqual((await assigned(go.brief)).numbers,[3],'the approval stays with the amounts rule');
  // A plan made now names the number of now.
  const later=applyCasePlanning(project,{...draft,brief:planned.brief},{...answer,brief:{...answer.brief!,changesDecision:[3]}});
  assert.deepEqual((await assigned(later.brief)).numbers,[3]);
  // The rule is gone: its number belongs to a rule nobody approved to change.
  await commit(names,audit);
  const gone=await assigned(planned.brief);
  assert.equal(gone.numbers,undefined);
  assert.match(gone.context,/no longer has the invariant \*\*Amounts are integer cents\.\*\* that this ticket was approved to change/);
  // Another goal put a rule of its own in the place of the approved one.
  await commit(names,'**Amounts are decimals.**',audit);
  assert.equal((await assigned(planned.brief)).numbers,undefined);
  // A ticket this one waits for may change the rule, so new text in its place is that ticket's work. Any other ticket proves nothing.
  const item=(key:string,dependencies:string[],changesDecision?:number[])=>({key,outcome:key,acceptance:['Uses floats'],covers:[0],dependencies,...(changesDecision?{changesDecision}:{})});
  const second=(...plan:ReturnType<typeof item>[])=>assigned(planned.brief,plan as Intake['plan'],'second');
  assert.deepEqual((await second(item('first',[],[2]),item('between',['first']),item('second',['between'],[2]))).numbers,[2]);
  assert.equal((await second(item('first',[],[2]),item('second',[],[2]))).numbers,undefined);
  // The ticket's own agreed document removes the rule: nothing took it away from the ticket.
  await commit(names,cents,audit);
  const own=await assigned({...planned.brief!,documents:[{path:'ARCHITECTURE.md',content:`## Invariants\n1. ${names}\n2. ${audit}\n`}]} as Intake['brief']);
  assert.equal(own.numbers,undefined);
  assert.doesNotMatch(own.context,/no longer has the rule/);
  // It rewrites the rule: the approval covers the new text.
  const rewrite=[{path:'ARCHITECTURE.md',content:`## Invariants\n1. ${names}\n2. **Amounts are decimals.**\n3. ${audit}\n`}];
  assert.deepEqual((await assigned({...planned.brief!,documents:rewrite} as Intake['brief'])).numbers,[2]);
  await commit(names,'**Amounts are decimals.**',audit);
  // A goal planned by an earlier release has no names and keeps its numbers.
  assert.deepEqual((await assigned({...planned.brief!,numberedRules:undefined})).numbers,[2]);
  assert.deepEqual(currentRuleNumbers([7],[{index:1,name:'a'}],[{index:1,name:'a'}]),{numbers:[7],gone:[]},'a named rule has its own number');
});

test('an amendment changes the recorded rules it names at the start of a line or a sentence, and no others (#1119)',()=>{
  for(const [text,named] of [
    ['Change the recorded invariant MATH-001: range(n) returns a list.',['MATH-001']],
    // The older wording of the same phrase still gives the approval.
    ['Change the recorded rule MATH-001: range(n) returns a list.',['MATH-001']],
    ['Keep the tests.\n- Owner: Change the recorded invariants math-001, `6` and 13: see below.',['MATH-001','6','13']],
    ['\uFEFFChange the recorded rule 13 to allow floats.',['13']],
    // The owner's answer, passed on in one line, and the ruling Crucible proposed for it (#1352): both were asked for again without an end.
    ['Keep toRoman in src/math.mjs and return the numeral as text. Change the recorded invariant MATH-001: it may return a string.',['MATH-001']],
    ['Use the proposed ruling. Change the recorded invariant 6: floats are allowed.',['6']],
    ['Keep the invariant, unless the owner answers with a line that starts "Change the recorded invariant MATH-001:".',[]],
    ['Round half up at 10.  Change the recorded invariant 6: floats are allowed.',['6']],
    ['OK. Change the recorded invariant 6: floats are allowed.',['6']],
    ['No, keep it. "Change the recorded invariant 6: floats" is not what I want.',[]],
    ['“Round up.” holds. “Round down. Change the recorded invariant 6: floats.” no longer holds.',[]],
    ['Options: 1. Change the recorded invariant 6. 2. Keep it.',[]],
    ['1. Change the recorded invariant 6\nb. Change the recorded invariant 7',[]],
    ['Should I ask? The options are: Change the recorded invariant 6, or keep it.',[]],
    ['Do not change the recorded invariant 6.',[]],
    ['Do not change the recorded rule 6.',[]],
    ['Ask me first if you need to\nchange the recorded invariant 6.',[]],
    ['Update rule 6 tests so they use the CLI.',[]],
    ['Change the recorded invariant about rounding.',[]],
  ] as const)assert.deepEqual(changedRules(text),named,text);
});

/** A repository whose first candidate changes rule 1 in code only and whose second one also records it, and the Factory's reading of a verdict on either. */
async function verdicts(t:TestContext){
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
  const read=async(name:string,candidate:string,verdict:object,assignment:object={role:'verifier',architecture:{invariants}},appended='')=>{
    const directory=join(root,name);mkdirSync(directory);await git.command(repo,'checkout','-q','--detach',candidate);
    writeFileSync(join(directory,'stdout.log'),JSON.stringify({type:'assistant.message',provider:'codex',data:{content:JSON.stringify({candidate,...verdict}),toolRequests:[]}})+'\n');
    return readVerification({id:name,cwd:repo,directory,stdin:input(assignment)+appended},candidate,base);
  };
  const held=[{index:1,status:'held',evidence:'cents'},{index:6,status:'held',evidence:'half away'}];
  return {floats,recorded,read,held,changed:[{index:1,status:'changed',evidence:'statistics use floats'},held[1]]};
}

test('a verdict is rejected for a violated, unflagged, unrecorded or missing invariant whatever pass says',async t=>{
  const {floats,recorded,read,held,changed}=await verdicts(t);
  assert.equal((await read('held',floats,{pass:true,findings:[],invariants:held})).status,'passed');
  const noted=await read('noted',floats,{pass:false,findings:['Wrong total'],invariants:[{index:1,status:'violated',evidence:'floats'},held[1]],ledger:[{finding:1,class:'state: total'}]});
  assert.deepEqual(noted.ledger?.map(note=>noted.findings[note.finding-1]),['Wrong total'],'a note stays with the finding it numbers');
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

test('a running ticket may change the recorded rule the owner names on it, and no other (#1119)',async t=>{
  const {floats,recorded,read,changed}=await verdicts(t),verdict={pass:true,findings:[],invariants:changed};
  const text='Change the recorded invariant 1: statistics may use floats.',ruling=`Settled by the owner, ruling 1 for "statistics": Float statistics.\nRule: ${text}`;
  // As the workflow writes them: this run's amendments, then the ticket's ledger, which a rerun keeps.
  const amended=(name:string,candidate:string,ledger:FindingsLedger,amendments=text)=>read(name,candidate,verdict,undefined,
    `\n\nAccepted assignment amendments:\n${amendments}${LEDGER_HEADER}${ledgerText(ledger)}\n`);
  const approved=recordRulings(emptyLedger(),[ruling],2,'run',{decision:'D-1'}),other='Change the recorded rule 6: round half to even.';
  assert.equal((await amended('approved',recorded,approved,ruling)).status,'passed');
  assert.match((await amended('unrecorded',floats,approved,ruling)).findings[0]!,/does not update ARCHITECTURE\.md/);
  for(const [name,ledger,amendments] of [
    ['another rule',recordRulings(emptyLedger(),[other],2,'run'),other],
    ['revoked',revokeRuling(approved,'D-1','2026-12-23T19:00:00Z')],
    ['applied itself',recordRulings(emptyLedger(),[text],2,'run',{by:'orchestrator'})],
    ['a finding',recordRejection(emptyLedger(),{run:'run',round:1,briefRevision:1,findings:[text],notes:[]}).ledger],
    ['a number from an earlier run',approved,'Keep the export.'],
  ] as const){
    const {status,findings}=await amended(name,recorded,ledger,amendments);
    assert.equal(status,'rejected',name);
    assert.match(findings[0]!,/that starts "Change the recorded invariant 1:"/,'the refusal names the way out');
  }
  // An ID never moves to another rule, so a rerun keeps the approval.
  const named=[{index:7,id:'MATH-001',rule:'**MATH-001** range is lazy.'}],rerun=recordRulings(emptyLedger(),['Change the recorded rule MATH-001: range returns a list.'],2,'earlier-run');
  assert.deepEqual(ownerChangedRules(LEDGER_HEADER+ledgerText(rerun)+'\n',named),[7]);
  assert.match(invariantFindings(named,[{index:7,status:'changed'}],{changesDecision:[],recordChanged:true})[0]!,/"Change the recorded invariant MATH-001:"/);
});

test('a verdict whose criteria do not match the current acceptance one to one is re-asked once, like a malformed verdict',()=>{
  // Five acceptance lines, three criteria entries, so the met flags sat on the wrong lines.
  const acceptance=['validates DAYS','rejects CSV','appends a Gaps section','tests cover each case','README and help document it'];
  const candidate=String.fromCharCode(10,10)+'Verification candidate:'+String.fromCharCode(10);
  const verifier=input({role:'verifier',acceptance})+candidate+JSON.stringify({candidate:'abc1234'});
  const verdict=(criteria:unknown)=>JSON.stringify({candidate:'abc1234',pass:false,findings:['Gaps precede the top list'],criteria});
  const three=verdict([{met:true,note:'a'},{met:false,note:'b'},{met:true,note:'c'}]),asked=new Set<string>();
  const reminder=roleReminder(three,verifier,asked)!;
  assert.match(reminder,/reports 3 "criteria" entries for 5 current acceptance criteria/);
  assert.match(reminder,/exactly one {"met","note"} entry per criterion, in the order given/);
  assert.equal(roleReminder(three,verifier,asked),undefined,'the criteria reminder is sent once');
  assert.match(roleReminder(verdict(undefined),verifier,new Set())!,/reports 0 "criteria" entries for 5/);
  const five=verdict(acceptance.map(()=>({met:true,note:'observed'})));
  assert.equal(roleReminder(five,verifier,new Set()),undefined);
  assert.equal(criteriaReminder(JSON.parse(five),verifier),undefined);
  // A narrowed review judges the narrowed list supplied beside its candidate.
  const narrowed=input({role:'verifier',acceptance})+candidate+JSON.stringify({candidate:'abc1234',narrowedAcceptance:acceptance.slice(0,3)});
  assert.equal(roleReminder(three,narrowed,new Set()),undefined);
  assert.match(roleReminder(five,narrowed,new Set())!,/reports 5 "criteria" entries for 3/);
  // Invariants first, then criteria: each gap of the same verdict is asked once.
  const both=input({role:'verifier',acceptance,architecture:{invariants}})+candidate+JSON.stringify({candidate:'abc1234'}),sent=new Set<string>();
  assert.match(roleReminder(three,both,sent)!,/every supplied architecture invariant/);
  assert.match(roleReminder(three,both,sent)!,/reports 3 "criteria" entries/);
  assert.equal(roleReminder(three,both,sent),undefined);
  // Other roles, waits, the whole-goal review and inputs without acceptance are left alone.
  assert.equal(roleReminder(three,input({role:'developer',acceptance}),new Set()),undefined);
  assert.equal(roleReminder(three,input({role:'verifier',acceptance,goalReview:{outcomes:[]}}),new Set()),undefined);
  assert.equal(roleReminder(three,input({role:'verifier'}),new Set()),undefined);
  assert.equal(roleReminder('{"waiting":{"kind":"external","reason":"registry down"}}',verifier,new Set()),undefined);
});

test('the criteria reminder is sent once per turn even when the next answer has another wrong count',()=>{
  const acceptance=['a','b','c','d','e'],verifier=input({role:'verifier',acceptance}),asked=new Set<string>();
  const verdict=(count:number)=>JSON.stringify({candidate:'abc1234',pass:false,findings:['x'],criteria:Array.from({length:count},()=>({met:true,note:'n'}))});
  assert.match(roleReminder(verdict(3),verifier,asked)!,/reports 3 "criteria" entries for 5/);
  assert.equal(roleReminder(verdict(4),verifier,asked),undefined);
  assert.equal(roleReminder(verdict(0),verifier,asked),undefined);
});
