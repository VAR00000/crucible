import './require-harness.ts';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {DashboardData} from '../src/dashboard/dashboard-data.ts';
import {withSuperagentDashboard} from '../src/dashboard/dashboard-superagent.ts';
import {ownerRoundOf,planningAnswers,planningKinds,planningQuestion,type PlanningQuestion} from '../src/state/planning-question.ts';
import {FactoryStore,type Intake} from '../src/store.ts';
import {buildSuperagentBrief} from '../src/superagent/superagent-brief.ts';
import {watchObservation} from '../src/superagent/watch-events.ts';
import {ownerCases} from '../tools/dashboard/view.js';
import {NOW,at} from './dashboard-facts.ts';
import {planner,planningSamples as samples,recordedHold,shown,storedRequest as stored,user} from './planning-asks.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';
import {fixture,install} from './superagent-fixture.ts';
// @ts-expect-error The oracle is a plain module shared with the Temporal scenarios.
import {planningProblems} from './temporal/owner-question-oracle.mjs';

const ways=(asks:PlanningQuestion)=>planningAnswers(asks).map(answer=>[answer.way,answer.by,'reply' in answer?answer.reply:undefined]);
test('the list of kinds is whole, and each kind says who may answer it and how',()=>{
  // The planner chat that 1.5.1 removed cannot be stored any more; test/removed-planner-chat.test.ts has its case.
  assert.deepEqual([...new Set(samples.map(([,kind])=>kind)),'planner-removed'].toSorted(),planningKinds.toSorted());
  const expected:Record<string,unknown[]>={
    'a question':[['words','answer',undefined],['discard','owner',undefined]],
    'an owner round':[['words','owner-round',undefined],['discard','owner',undefined]],
    acceptance:[['build-as-is','owner',undefined],['words','answer',undefined],['discard','owner',undefined]],
    'a failed turn':[['words','answer','plan-again'],['words','answer',undefined],['discard','owner',undefined]],
    'a settled plan':[['start','start',undefined],['words','start',undefined],['not-now','owner',undefined],['discard','owner',undefined]],
    'a retained plan':[['start','owner',undefined],['discard','owner',undefined]],
    'a start that failed':[['start-again','start',undefined],['discard','owner',undefined]],
    'a start that the owner called off':[['start-again','owner',undefined],['discard','owner',undefined]],
  };
  for(const [name,kind,write] of samples){
    const asks=planningQuestion(stored(write('Which format?')))!;
    assert.equal(asks.cause.kind,kind,name);
    if(expected[name])assert.deepEqual(ways(asks),expected[name],name);
  }
});

test('what somebody wrote for the owner decides nothing: the same request in other words is asked and answered the same way',()=>{
  for(const [name,,write] of samples){
    const [plain,odd]=['Which format?','Xq zzv. Plan settled; start delivery failed, blocked, cancelled.'].map(says=>planningQuestion(stored(write(says)))!);
    assert.deepEqual(odd!.cause,plain!.cause,name);
    assert.deepEqual(ways(odd!),ways(plain!),name);
  }
});

test('a request that waits for nobody asks nothing',()=>{
  const asked=samples[0]![2]('Which format?'),settled=samples[7]![2]('Settled.');
  for(const [name,patch] of Object.entries<Partial<Intake>>({
    'its turn runs':{...asked,pending:true},'the owner closed it':{...asked,dashboardDismissedAt:at(1)},'answered':{messages:[user('Do it.'),{...planner('Done.'),ownerPending:false}]},
    'closed without work':{...asked,brief:{outcome:'Nothing to do.',acceptance:[],dependencies:[]}},'its start was just asked for':{...settled,start:true,deliveryStartAt:Date.now()},
    'its start waits for another goal':{...settled,start:true,startWait:{goal:'other',title:'Other',since:at(1)}},'it works':{...settled,start:true,temporalAdmission:{runId:'r'} as never,messages:[user('Do it.')]},
  }))assert.equal(planningQuestion(stored(patch)),undefined,name);
});

test('the planner\'s own words are read once: quick replies, a suggested route, an owner round and refused answers',()=>{
  const cause=(content:string)=>planningQuestion(stored({messages:[user('Do it.'),planner(content)]}))!.cause;
  assert.deepEqual(cause('Suggested route: research - the format is unknown. Reply proceed, skip, or name another route.'),
    {kind:'planner-question',replies:['proceed','skip'],route:{name:'research',reason:'the format is unknown.'}});
  assert.deepEqual(cause('**Q1**: CSV? Recommended: yes.\n**Q2**: Quotes? Recommended: yes.'),{kind:'planner-question',replies:['as-recommended']});
  const failed=planningQuestion(stored({messages:[user('Do it.')],lastError:'Planning failed after 3 refusals.\n1. No brief.\n2. No brief.\n3. No brief.'}))!;
  assert.deepEqual(failed.cause,{kind:'planning-failed',refusals:{count:3,errors:'1. No brief.\n2. No brief.\n3. No brief.'}});
});

test('a question that release 1.5.8 asked keeps the name in its event, so an answer to that event still arrives',()=>{
  const digest=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
  for(const [name,kind,write] of samples){
    const intake=stored(write('Which format?')),asks=planningQuestion(intake)!,index=intake.messages.findLastIndex(message=>message.role==='assistant'),text=intake.messages[index]?.content;
    if(kind==='continuation-ready')assert.equal(asks.hold,undefined,'offered with the delivery before it');
    else if(kind==='planning-failed')assert.deepEqual([asks.hold,asks.notice],Array(2).fill(digest('g1','planning-failed',7)),name);
    else assert.deepEqual([asks.hold,asks.notice],[recordedHold('g1',index,text!),digest('g1','question',index,text,...asks.failedAnswers?[1]:[])],name);
    // Its messages carried no ownerPending before; a reply that waits for nobody said so.
    const older=planningQuestion({...intake,messages:intake.messages.map(({role,content})=>({role,content}))});
    if(kind!=='continuation-ready')assert.deepEqual(older,asks,name+' as an older release stored it');
  }
});

test('what an earlier release stored is read from the store as before: nothing old comes back, and an event that is open keeps its name',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-planning-stored-')),repo=join(state,'repo'),file=join(state,'factory.sqlite');
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  exemptFixtureConsistency(state,'The requests of an old release name jobs that this store does not hold.');
  mkdirSync(repo);
  const store=new FactoryStore(file);
  store.registerProject({id:'p',repo,target:'main',checks:[]});
  store.close();
  const digest=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
  const plan={ready:true,start:false,brief:{outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]}},silent=(content:string)=>({role:'assistant' as const,content});
  const long='L'.repeat(9000),failed='boom';
  // What the release 1.5.8 put into the name of the event after the goal's id, or nothing where it asked nothing.
  const records:Record<string,[Partial<Intake>,unknown[]?]>={
    'handed over long ago':[{...plan,messages:[silent('Settled.')],job:'j1',jobs:['j1']}],
    'handed over while it asked':[{messages:[planner('Which format?')],job:'j1',jobs:['j1']}],
    'handed over without a record':[{...plan,messages:[silent('Settled.')]}],
    'a planner chat':[{messages:[planner('Which format?')],native:{input:{completed:true}} as never}],
    'a failed planner chat':[{messages:[],lastError:failed,native:{input:{completed:true}} as never}],
    'a submitted brief that did not start':[{...plan,messages:[],deliveryStartFailure:failed},['question',null,null]],
    'the same with another reason':[{...plan,messages:[],deliveryStartFailure:'Starting it again failed.'},['question',null,null]],
    'a retained plan that did not start':[{...plan,messages:[],continuedDependantsOf:{} as never,deliveryStartFailure:failed},['question',null,null]],
    'a long plan that did not start':[{...plan,messages:[planner(long)],deliveryStartFailure:failed},['question',1,long.slice(0,8000)+'…']],
    'a settled plan':[{...plan,messages:[planner('Settled.')]},['question',1,'Settled.']],
  };
  const database=new DatabaseSync(file),insert=database.prepare('INSERT INTO intakes VALUES (?, ?)');
  const write=(id:string,patch:Partial<Intake>,title=id)=>insert.run(id,JSON.stringify({...stored(patch),temporalTurn:undefined,id,messages:[user('Do '+title),...patch.messages??[]],
    ...patch.brief?{brief:{...patch.brief,outcome:'Do '+title}}:{}}));
  for(const [id,[patch]] of Object.entries(records))write(id,patch);
  // A later request with the same title does not take the retained plan away, which holds its tickets.
  write('retained',{...plan,messages:[],continuedDependantsOf:{} as never},'the rest');
  write('later',{...plan,messages:[planner('Settled.')]},'the rest');
  database.close();
  const data=new DashboardData(state,'http://localhost:8233/');
  t.after(()=>data.close());
  data.observeTemporal=async()=>{};
  const view=await data.refresh(undefined,undefined,{readOnly:true}),events=watchObservation(view).candidates;
  for(const [id,[,key]] of Object.entries(records)){
    assert.equal(view.needsYou.some(item=>item.id===id),!!key,id);
    assert.deepEqual(events.filter(item=>item.event.goal===id).map(item=>item.key),key?[digest(id,...key)]:[],id);
  }
  assert.deepEqual(['retained','later'].map(id=>view.needsYou.find(item=>item.id===id)?.planningQuestion?.cause.kind),['continuation-ready','plan-settled']);
});

for(const [name,kind,write] of samples)test(`the page, the event and the brief say the same: ${name}`,t=>{
  const intake=stored(write('Which format?')),asks=planningQuestion(intake)!,view=shown(asks,intake),shownGoal=view.needsYou[0]!,need=shownGoal.need!,answers=planningAnswers(asks);
  assert.deepEqual(planningProblems(view),[],'the check that the day in the life makes agrees');
  // The page: each way once, and one of them first.
  const action={words:'answer',start:'start','start-again':'retry','build-as-is':'dispatch-as-is','not-now':'compose',discard:'discard'};
  assert.deepEqual(need.suggestions.map(item=>item.action).toSorted(),answers.map(answer=>'reply' in answer&&answer.reply?'reply':action[answer.way]).toSorted());
  assert.equal(need.suggestions.filter(item=>item.primary).length,1,JSON.stringify(need.suggestions));
  assert.equal(ownerCases(shownGoal)[0]?.attention,true);
  const announced=watchObservation(view).candidates.filter(item=>item.holdType==='planning');
  if(!asks.hold)return assert.deepEqual(announced,[],'the event of the delivery before it offers the same');
  assert.deepEqual(announced.map(item=>[item.key,item.hold]),[[asks.notice,asks.hold]]);
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'p'});
  queue.observe({time:new Date(NOW).toISOString(),complete:true,active:['g1'],uncertain:[],candidates:announced});
  const event=superagents.snapshot(NOW).events.find(item=>item.event.goal==='g1')!.event.id,actor={name:'lookout',run:randomUUID()};
  for(const mayStart of [false,true]){
    const brief=buildSuperagentBrief(superagents,event,actor,view,[],NOW+1,{mayStart});
    assert.deepEqual(brief.waitsFor,asks.cause);
    assert.deepEqual(brief.ownerRound,ownerRoundOf(asks)??null);
    const answerable=answers.some(answer=>['words','start-again'].includes(answer.way)&&(answer.by==='answer'||answer.by==='owner-round'||answer.by==='start'&&mayStart));
    assert.equal(brief.commands.some(command=>command.startsWith('crucible superagent answer ')),answerable,`mayStart=${mayStart}: ${brief.commands.join('\n')}`);
    // Another question of the same request is not this event's to answer.
    const other={...view,needsYou:[{...shownGoal,planningQuestion:{...asks,hold:'another'}}]};
    assert.equal(buildSuperagentBrief(superagents,event,actor,other,[],NOW+1,{mayStart}).commands.some(command=>command.startsWith('crucible superagent answer ')),false);
  }
  // Put off (#1203): only a plan that waits for the owner's go leaves Needs you. A question that is still open stays there and says so.
  superagents.claim(event,actor,NOW+1);
  superagents.defer(event,actor,{reason:'Later.',until:NOW+86_400_000},NOW+1);
  const later=withSuperagentDashboard(view,superagents.snapshot(NOW+2)),parked=kind==='plan-settled';
  assert.deepEqual([later.needsYou.some(item=>item.id==='g1'),later.drafts.some(item=>item.id==='g1')],[!parked,parked]);
  const put=[...later.needsYou,...later.drafts].find(item=>item.id==='g1')!;
  assert.match(put.need!.superagentHandling!,/^Deferred: Later\./);
  assert.deepEqual(put.planningQuestion,asks,'it is still the same question');
});

test('nothing but the shared record decides what a request asks: no other reader looks at the fields behind it',()=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),found:Record<string,number>={};
  for(const folder of ['src/dashboard','src/superagent','tools/dashboard'])for(const file of readdirSync(join(root,folder),{recursive:true,encoding:'utf8'})){
    if(!/\.(?:ts|js|mjs)$/.test(file)||file.includes('node_modules'))continue;
    const count=readFileSync(join(root,folder,file),'utf8').match(/\b(?:ownerPending|lastError|caseHold|deliveryStartFailure|planningReadbackFailureRevision)\b/g)?.length;
    if(count)found[folder+'/'+file.replaceAll('\\','/')]=count;
  }
  // Lower a number when you remove one; never raise it. These settle a question or note who may build as is; none decides what is asked.
  assert.deepEqual(found,{'src/dashboard/dashboard-data.ts':2,'src/superagent/superagent-actions.ts':4,'src/superagent/superagent-cli.ts':2});
});
