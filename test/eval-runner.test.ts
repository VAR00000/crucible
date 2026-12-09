import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempDisposableSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {runEvaluation} from '../scripts/eval/run.mjs';
import {testModel} from '../src/test-model.ts';

const fakeCli = `
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,mkdirSync,appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {briefCaseList} from ${JSON.stringify(new URL('../src/closed-cases.ts',import.meta.url).href)};
const [command,...args] = process.argv.slice(2);
const state = args[args.indexOf('--state')+1];
assert.equal(state,process.env.CRUCIBLE_STATE);
assert.equal(process.env.HERDR_TEMPORAL_ADDRESS,'eval-address');
assert.equal(process.env.HERDR_TEMPORAL_NAMESPACE,'eval-namespace');
appendFileSync(join(state,'commands'),command+'\\n');
const id = args[args.indexOf('--intake')+1];
const out = value => console.log(JSON.stringify(value));
if(command==='config'){
 out({roles:Object.fromEntries(['orchestrator','developer','verifier','triage','rulingReview'].map(role=>[role,{cli:'codex',model:${JSON.stringify(testModel.modelId)},reasoning:${JSON.stringify(testModel.reasoningEffort)}}]))});
}else if(command==='intake'){
 const project = JSON.parse(readFileSync(args[0],'utf8'));
 if(args[2]==='--json'){
  const request = readFileSync(args[1],'utf8');
  assert.match(request,/Make a change/);
  const guard = join(state,'native',project.id,'artifacts','mvp-guard');
  mkdirSync(guard,{recursive:true});
  writeFileSync(join(guard,'events.jsonl'),[
   {type:'tool.guard_denied',reason:'refusal'},
   {type:'tool.read_denied',reason:'observation',observed:true},
  ].map(row=>JSON.stringify({...row,invocation:'worker'})).join('\\n'));
  const verifier = join(state,'native',project.id,'artifacts','temporal-2','verifier');
  mkdirSync(verifier,{recursive:true});
  writeFileSync(join(verifier,'stderr.log'),[
   'Guarded public Codex test launch rejected: Unqualified native configuration override',
   'unrelated provider error',
   'Guarded public Codex test launch rejected: Conflicting model policy override',
  ].join('\\r\\n'));
  out({id:project.id,revision:1,ready:false,messages:[{role:'assistant',content:'Which format?',ownerPending:true}]});
 }else{
  assert.equal(readFileSync(args[1],'utf8'),'Use JSON.');
  out({id:args[2],revision:2,ready:true,messages:[{role:'assistant',content:'Ready.',ownerPending:false}]});
 }
}else if(command==='submit'){
 const project = JSON.parse(readFileSync(args[0],'utf8'));
 const brief = JSON.parse(readFileSync(args[1],'utf8'));
 assert.equal(brief.outcome,'Make a change');
 assert.equal(brief.acceptance[0],'JSON is emitted');
 assert.deepEqual(briefCaseList(brief),[{id:'case-1',text:'JSON is emitted'},{id:'case-2',text:'The input is preserved'}]);
 out({intake:project.id,engine:'temporal'});
}else if(command==='delegate'){
 assert.equal(args[1],'2');
 out({engine:'temporal'});
}else if(command==='status'){
 const marker=join(state,'polled-'+id);
 if(existsSync(join(state,'cancelled-'+id)))out({status:'CANCELLED'});
 else if(id==='ticket-holds'&&(!existsSync(join(state,'answered-satisfaction'))||!existsSync(join(state,'answered-supersession'))))out({status:'RUNNING'});
 else if(id==='unanswered-hold'||id==='unanswered-outcome-hold')out({status:'RUNNING'});
 else if(id==='blocked-review')out({status:'COMPLETED',outcomeReceipts:[{key:'change',status:'Blocked'}],
  aggregate:{pass:false,finding:'Aggregate review needs every outcome delivered; blocked: change'}});
 else if(id==='rejected-review')out({status:'COMPLETED',outcomeReceipts:[{key:'change',status:'Delivered'}],
  aggregate:{pass:false,status:'rejected',directory:'review',findings:['Acceptance failed.'],evidence:['Missing output.']}});
 else if(id==='held'&&!existsSync(join(state,'amended-'+id)))out({status:'RUNNING'});
 else if(!existsSync(marker)||id==='timeout'){
  writeFileSync(marker,'');
  out({status:'RUNNING',outcomes:[{key:'change',workflowId:'workflow'}]});
 }else out({status:'COMPLETED',outcomeReceipts:[{key:'change',status:'Delivered'}],
  cost:{goals:[{goal:id,spend:{usageStatus:'partly unknown',tokens:123,costStatus:'unknown',usd:0}}]}});
}else if(command==='amend'){
 assert.equal(id,'held');
 assert.equal(args[2],'3');
 assert.equal(readFileSync(args[4],'utf8'),'Use JSON.');
 assert.equal(args[5],'change');
 writeFileSync(join(state,'amended-'+id),'');
 out({status:'amended'});
}else if(command==='cancel'){
 writeFileSync(join(state,'cancelled-'+id),'');
 out({status:'cancellation-requested'});
}else throw Error('Unexpected command '+command);
`;

test('isolates seed copies, answers once, records observed results and stops unfinished tickets',async()=>{
 using scratch=mkdtempDisposableSync(join(tmpdir(),'crucible-eval-'));
 const checkout=join(scratch.path,'checkout'),repo=join(scratch.path,'factory-testbed');
 const state=join(scratch.path,'state'),output=join(scratch.path,'results.json');
 mkdirSync(join(checkout,'scripts'),{recursive:true});
 mkdirSync(repo);
 mkdirSync(state);
 writeFileSync(join(checkout,'scripts','crucible.mjs'),fakeCli);
 writeFileSync(join(state,'config.json'),JSON.stringify({version:1,default:{cli:'codex',model:testModel.modelId,reasoning:testModel.reasoningEffort}}));
 const git=(cwd:string,...args:string[])=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8'}).trim();
 for(const path of [checkout,repo]){
  git(path,'init','--initial-branch=main');
  git(path,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','seed');
 }
 const answers=join(scratch.path,'answers.json'),tickets=join(scratch.path,'tickets.json');
 writeFileSync(answers,JSON.stringify([{kind:'planning',text:'Use JSON.'}]));
 writeFileSync(join(scratch.path,'decision.json'),JSON.stringify([{kind:'decision',match:'Which format?',text:'Use JSON.'}]));
 writeFileSync(join(scratch.path,'ticket-decisions.json'),JSON.stringify([
  {kind:'decision',match:'as superseded',text:'dispatch'},
  {kind:'decision',match:'already satisfied',text:'close'},
 ]));
 const intakeTickets=['delivered','unanswered','timeout'];
 const answerFiles:Record<string,string>={delivered:'answers.json',timeout:'answers.json',held:'decision.json',
  'unanswered-outcome-hold':'decision.json','ticket-holds':'ticket-decisions.json'};
 writeFileSync(tickets,JSON.stringify({checks:[{name:'unit',executable:'node',args:['--test']}],
  tickets:[...intakeTickets,'held','unanswered-outcome-hold','ticket-holds','unanswered-hold','blocked-review','rejected-review'].map(id=>({
   id,seed:'main',request:'Make a change',cases:['JSON is emitted','The input is preserved'],flow:intakeTickets.includes(id)?'intake':'submit',
   timeoutSeconds:id==='timeout'?3:15,answers:answerFiles[id],
  }))}));
 const ticketHolds={
  satisfied:{kind:'decision',id:'satisfaction-hold',reason:'The ticket may need no further work.',
   ask:{question:'Is this ticket already satisfied?',suggestions:[{id:'close'},{id:'dispatch'}]}},
  replaced:{kind:'decision',id:'supersession-hold',reason:'Close this ticket as superseded by the replacement?',
   ask:{suggestions:[{id:'close'},{id:'dispatch'}]}},
 };
 const outcomeHolds:Record<string,object>={
  held:{kind:'decision',id:'hold',reason:'A format decision is required.',ask:{question:'Which format?'}},
  'unanswered-outcome-hold':{kind:'decision',id:'hold',reason:'Which format?',ask:{question:'Which encoding?'}},
 };
 const ticketAnswers:object[]=[];
 await runEvaluation({checkout,repo,state,tickets,output,address:'eval-address',namespace:'eval-namespace',pollMs:10},
  async (_env,_checkout,_state,id,operation,_timeout,decision)=>{
   if(operation==='answer-ticket'){
    assert.equal(id,'ticket-holds');
    assert.ok(decision);
    ticketAnswers.push(decision);
    writeFileSync(join(state,'answered-'+decision.hold.split('-')[0]),'',{flag:'wx'});
    return {};
   }
   if(id==='ticket-holds')return {ticketHolds};
   if(id==='unanswered-hold')return {ticketHolds:{replaced:ticketHolds.replaced}};
   if(id==='blocked-review'||id==='rejected-review')return {};
   return {progress:[{key:'change',runId:'child',controlRevision:3,
    ...(operation==='goal'&&outcomeHolds[id]?{needs:outcomeHolds[id]}:{}),events:[
    {sequence:1,stage:'GateRejected',directory:'one'},
    {sequence:2,stage:'Verifying',directory:'two'},
    {sequence:3,stage:'Rejected',directory:'two'},
    {sequence:4,stage:'Verifying',directory:'three'},
   ]}]};
  });
 const report=JSON.parse(readFileSync(output,'utf8'));
 const [delivered,unanswered,timeout,held,unansweredOutcomeHold,ticketDecisions,unansweredHold,blockedReview,rejectedReview]=report.tickets;
 assert.deepEqual(report.tickets.map((row:{status:string})=>row.status),
  ['delivered','needs owner','timed out','delivered','needs owner','delivered','needs owner','ended','ended']);
 assert.deepEqual({rounds:delivered.reviewRounds,gates:delivered.gateRejections,verifier:delivered.verifierRejections,
  tokens:delivered.tokens,cost:delivered.costUsd,guard:delivered.guardRefusals,
  observations:delivered.guardObservations,questions:delivered.ownerQuestions},
  {rounds:2,gates:1,verifier:1,tokens:{known:123,incomplete:true},cost:'unknown',guard:1,observations:1,questions:1});
 assert.equal(delivered.launcherRefusals,2);
 assert.equal(held.launcherRefusals,0);
 assert.equal(unanswered.ownerQuestions,1);
 assert.equal(unanswered.tokens,'unknown');
 assert.equal(timeout.delivered,false);
 assert.equal(held.ownerQuestions,1);
 assert.ok(existsSync(join(state,'amended-held')));
 assert.equal(unansweredOutcomeHold.ownerQuestions,1);
 assert.ok(existsSync(join(state,'cancelled-unanswered-outcome-hold')));
 assert.equal(ticketDecisions.ownerQuestions,2);
 assert.equal(unansweredHold.ownerQuestions,1);
 assert.ok(existsSync(join(state,'cancelled-unanswered-hold')));
 assert.deepEqual(ticketAnswers,[
  {outcome:'satisfied',hold:'satisfaction-hold',answer:'close'},
  {outcome:'replaced',hold:'supersession-hold',answer:'dispatch'},
 ]);
 assert.deepEqual([blockedReview.reviewRounds,blockedReview.verifierRejections],[0,0]);
 assert.deepEqual([rejectedReview.reviewRounds,rejectedReview.verifierRejections],[1,1]);
 assert.ok(timeout.wallMs>=2900);
 assert.equal(git(repo,'rev-parse','main'),delivered.seed);
 assert.equal(git(join(state,'eval-tickets','delivered','repo'),'remote'),'');
 assert.match(readFileSync(join(state,'commands'),'utf8'),/cancel\s+status/);
 assert.equal(report.complete,true);
});

test('the eval command handles help and malformed arguments before starting work',()=>{
 const script=fileURLToPath(new URL('../scripts/eval/run.mjs',import.meta.url));
 for(const args of [['--help'],['--unexpected'],['--repo']]){
  const result=spawnSync(process.execPath,[script,...args],{encoding:'utf8'});
  assert.equal(result.status,args[0]==='--help'?0:1);
  assert.match(result.stdout+result.stderr,/Usage: node scripts\/eval\/run.mjs/);
 }
});
