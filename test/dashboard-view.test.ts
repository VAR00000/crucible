import './require-harness.ts';
import {plannerAsks} from './planning-asks.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {PILL,lastKnown,pageLines,ownerWaits,stillLanes,stilled,resumeWay,activitySummary,ago,checkResults,clock,dotReason,duration,figure,filtered,goalStatus,goalGraph,graphLayout,isLong,linkCurves,liveRows,phaseOf,projectBlocks,projectGraph,projectTickets,queueRow,richText,since,splitProgress,stagesOf,staleness,stepDuration,summary,ticketFindings,ticketStage,workerOutput} from '../tools/dashboard/view.js';
import {dashboardView,goalView,type Approval,type DashboardView,type GoalFacts,type GoalView,type Need,type NeedKind,type OutcomeFacts,type OutcomeView} from '../src/dashboard/dashboard-model.ts';
import type {SuperagentAction} from '../src/superagent/superagent-queue.ts';
import {commandAuthority} from '../src/superagent/superagent-authority.ts';
import {prepareUsage} from '../src/dashboard/dashboard-usage.ts';
import {decisionStory,eventStory,listenerStory,scheduleTime} from '../tools/dashboard/superagent-view.js';
import {deliveredDetailFacts,fixtureStates} from './dashboard-fixtures.ts';
import {outcome as outcomeFacts} from './dashboard-facts.ts';
import {dayName,needLine,needsTotal,nowBoard,outcomeCase,outcomeStatus,ownerCases,primaryOwnerCase,pipelineLanes,queueGroups,spendShort,ticketStatusItem} from '../tools/dashboard/view.js';

test('the shared What’s new page renders each release as an article with its changes and actions',()=>{
  class Element {
    dataset:Record<string,string> = {};
    children:(Element|string)[] = [];
    tag:string;
    constructor(tag:string) { this.tag = tag; }
    setAttribute() {}
    addEventListener() {}
    append(...children:unknown[]) { this.children.push(...children.map(value=>value instanceof Element?value:String(value))); }
    replaceChildren(...children:unknown[]) { this.children.length = 0; this.append(...children); }
    get text():string { return this.children.map(child=>child instanceof Element?child.text:child).join(' '); }
  }
  const page = new Element('section');
  const source = readFileSync(new URL('../tools/dashboard/dashboard.js',import.meta.url),'utf8');
  const helper = source.slice(source.indexOf('function h('),source.indexOf('const external'));
  const render = source.slice(source.indexOf('function renderWhatsNew('),source.indexOf('\nfunction render()'));
  const view = {whatsNew:{releaseId:'fixture',sections:[
    {version:'2.0.0',changes:['Fixture change'],actions:[{text:'Run `fixture`'}]},
    {version:'2.1.0',changes:['Another change'],actions:[]},
  ]}};
  runInNewContext(`${helper}\n${render}\nrenderWhatsNew();`,{
    $:()=>page, document:{createElement:(tag:string)=>new Element(tag)}, view, whatsNew:()=>view.whatsNew,
  });
  const articles = page.children.slice(1);
  assert.deepEqual(articles.map(child=>child instanceof Element?child.tag:child),['article','article']);
  assert.match((articles[0] as Element).text,/2\.0\.0.*Fixture change.*Run\s+fixture/);
  assert.match((articles[1] as Element).text,/2\.1\.0.*Another change.*Nothing to do/);
});

const now = Date.parse('2026-11-27T14:00:00Z');
const before = (minutes:number) => new Date(now-minutes*60_000).toISOString();
test('a project summary counts only the current goals and tickets',()=>{
  const snapshot = fixtureStates(now)['phone-run']!;
  const block = projectBlocks(snapshot,now)[0]!;
  assert.equal(block.line,'1 goal · 2 tickets in progress · 3 waiting · nothing needs you');
  assert.equal(block.tickets,16);
  assert.equal(projectGraph(snapshot,block.id).counts.find(item=>item.kind==='done')?.count,11);
  assert.equal(block.details,'Parallelism auto: 1 ticket running · 1 queued (CPU 95%)','the counts stand in the graph');
  const current = snapshot.running[0]!;
  assert.equal(figure(current,now),'0 of 5 delivered · 3 waiting for #101, #102');
  assert.equal(figure(current,now,true),'0 of 5 delivered');
  const [checking,handedOff] = liveRows(current);
  assert.equal(activitySummary(checking!.tail!,checking!.role),'reviewing');
  assert.equal(activitySummary(handedOff!.tail!,handedOff!.role),'submitted candidate d26c6c4');
  assert.equal(activitySummary({role:'Runner',text:'Running npm test'}),'running checks');
  assert.equal(activitySummary({role:'Developer',text:'Running tests',command:'npm test'}),'running checks','a described test run');
  assert.equal(activitySummary({role:'Developer',text:'Running rg -n limit tests/integration'}),'working on the ticket');
  assert.equal(projectBlocks(fixtureStates(now)['two-holds']!,now)[0]!.line,'1 goal · 1 ticket in progress · 2 need you');
});

const goal = (id:string,project:string,extra:Partial<GoalView>={}):GoalView => ({id,project,projectName:project.toUpperCase(),title:id,tickets:[],
  state:'delivered',step:'Delivered',rounds:0,pipeline:[],outcomes:[],active:false,needsYou:false,actions:[],endedAt:before(30),...extra});

// #677: a goal's own row in a ticket list says it is a goal, with its tickets' titles, never the planning sentence.
test('a goal row in a ticket list is labelled Goal and titled by its tickets',()=>{
  const outcome = (key:string,extra:Partial<OutcomeView>):OutcomeView => ({key,title:key,state:'queued',step:'',rounds:0,pipeline:[],repairs:[],...extra});
  const planning='Deliver a source-verified draft architecture record for Crucible and remove proven unreferenced legacy files on builder/integration under existing tracker issues #14 and #16';
  const split=goal('g','builder',{title:planning,state:'running',active:true,step:'Queued: machine limit',outcomes:[
    outcome('a',{ticket:{label:'#14',url:'',title:''},title:'Draft the architecture record',state:'queued',phase:'not-started'}),
    outcome('b',{ticket:{label:'#16',url:'',title:''},title:'Remove unreferenced legacy files',state:'queued',phase:'not-started'})]});
  const row=queueRow(split);
  assert.deepEqual([row.ticket,row.title,row.activity],['Goal','Draft the architecture record · Remove unreferenced legacy files','0 of 2 delivered']);
  // Search finds a goal by every one of its tickets, also those its row does not show.
  const long=queueRow(goal('many','builder',{title:planning,outcomes:[1,2,3,4].map(n=>
    outcome('k'+n,{ticket:{label:'#'+(30+n),url:'',title:''},title:'Ticket number '+['one','two','three','four'][n-1]}))}));
  assert.doesNotMatch(long.title,/four/);
  for (const search of ['#34','number four','#31']) assert.equal(queueGroups([long],{search}).length,1,search);
  assert.equal(queueGroups([long],{search:'#35'}).length,0);
  const single=goal('s','builder',{title:planning,outcomes:[outcome('a',{ticket:{label:'#14',url:'',title:''},title:'Draft the architecture record',state:'delivered'})]});
  assert.deepEqual([queueRow(single).ticket,queueRow(single).title],['#14','Draft the architecture record']);
  const unplanned=queueRow(goal('p','builder',{title:planning+'.\nMore detail.',state:'stopped'}));
  assert.equal(unplanned.ticket,'Goal');
  assert.ok(unplanned.title.length<=80&&!unplanned.title.includes('\n'),unplanned.title);
  assert.equal(queueRow(goal('d','builder',{title:'Add a CSV export',draft:true})).ticket,'Draft');
  assert.equal(queueRow(goal('t','builder',{title:planning,state:'planning',tickets:[{label:'#14',url:'',title:''}]})).ticket,'#14');
  // A waiting goal whose one ticket is queued shows the ticket's own status in its detail.
  const queuedOne=goal('w','builder',{state:'waiting',active:true,outcomes:[outcome('a',{state:'queued',phase:'not-started'})]});
  assert.equal(ticketStatusItem(queuedOne),queuedOne.outcomes[0]);
});

test('a removed ticket keeps suggestions that can still act on the goal',()=>{
  const actions = ['reply','approve','decline','dismiss','open'] as const;
  const suggestions = [...actions,'recheck','pause'].map(action=>({action,label:action}));
  const entry = {actions:[...actions,'recheck','pause'],needs:[{kind:'question',outcome:'gone',suggestions}]} as unknown as GoalView;
  assert.deepEqual(ownerCases(entry)[0]?.controls.map(control=>control.action),actions);
});

test('incomplete needs keep available questions and never require a primary need',()=>{
  const entry = {needs:[{kind:'question',question:'Which format?'}]} as unknown as GoalView;
  assert.deepEqual(ownerCases(entry).map(card=>[card.question,card.reply]),[['Which format?',true]]);
  assert.doesNotThrow(()=>ownerCases({outcomes:[{need:{kind:'blocked'}}]} as unknown as GoalView));
});

test('the row of a ticket that needs the owner says what for, without its number again',()=>{
  const line = (need:object,outcomes:object[]=[]) => needLine(ownerCases({id:'g',title:'Totals',needsYou:true,actions:['reply'],outcomes,needs:[{suggestions:[],...need}]} as unknown as GoalView)[0]!);
  const ticket = [{key:'a',title:'Totals',ticket:{label:'AB#12'}}];
  assert.equal(line({kind:'owner-decision',outcome:'a',summary:'AB#12 needs your decision. The lint check cannot run.'},ticket),'Needs your decision. The lint check cannot run.');
  assert.equal(line({kind:'re-planning',outcome:'a',summary:'AB#12: the Orchestrator asks: Round or not?'},ticket),'The Orchestrator asks: Round or not?');
  assert.equal(line({kind:'question',question:'I could not read item 12 (https://dev.azure.com/acme/Shop/_workitems/edit/12).',summary:'The Orchestrator asks: I could not read it.'}),'I could not read item 12.');
  assert.equal(line({kind:'question',question:'Suggested route: diagnosing-bugs - it is slow.',summary:'The Orchestrator suggests to find the cause first: It is slow.'}),
    'The Orchestrator suggests to find the cause first: It is slow.');
  // A list shows no Markdown, and a long text starts where it asks something.
  assert.equal(line({kind:'question',question:'Add **`lightest(cart)`** to [the cart](https://example.test/cart)?'}),'Add lightest(cart) to the cart?');
  // Between two pieces of code stands no code, also after a lone backtick; a sign alone keeps its quotes (rehearsal fault 420).
  assert.equal(line({kind:'question',question:'Split it: exporting `sum(list)`; `src/lists/mean.mjs` exporting `mean(list)`?'}),
    'Split it: exporting sum(list); src/lists/mean.mjs exporting mean(list)?');
  assert.equal(line({kind:'question',question:'Is `cut the title, exporting `sum(list)`; `src/mean.mjs` with `.` right?'}),
    'Is cut the title, exporting sum(list); src/mean.mjs with “.” right?');
  // A path or a file name keeps its first letter (rehearsal fault 218).
  assert.equal(line({kind:'question',question:'test/cart.test.mjs:5 asserts total(...). Keep it?'}),'test/cart.test.mjs:5 asserts total(...). Keep it?');
  assert.equal(line({kind:'question',question:'1. `cart.mjs` or the page?'}),'cart.mjs or the page?');
  assert.equal(line({kind:'question',question:'keep it?'}),'Keep it?');
  const story='1. The request wants `total(cart)` to return 0 for an empty cart, e.g. for the start page. The project rule says that an empty cart is an error, and three callers rely on that error today.';
  assert.equal(line({kind:'question',question:story+'\n\nWhich do you want? (a) Keep the error. (b) Return 0. I recommend (a).'}),
    story.slice(3).replaceAll('`','')+'\n\nWhich do you want? (a) Keep the error. (b) Return 0. I recommend (a).','the reason stays in front of the question');
  assert.equal(line({kind:'question',question:story}),story.slice(3).replaceAll('`',''),'nothing is cut where nothing is asked');
});

test('a question can arrive in the need, goal, ticket ask or rule summary',()=>{
  const question = 'Which format?';
  const base = {id:'g',actions:['reply'],needsYou:true};
  const raw = {kind:'question',suggestions:[]};
  for (const entry of [
    {...base,needs:[{...raw,question}]},
    {...base,needs:[{...raw,summary:question}]},
    {...base,needs:[raw],planningQuestion:{cause:{kind:'planner-question',replies:[]},text:question}},
    {...base,needs:[raw],question},
    {...base,needs:[{...raw,ruleCard:{summary:[question]}}]},
    {...base,needs:[{...raw,outcome:'a'}],outcomes:[{key:'a',asks:{ask:{question}}}]},
    {...base,needs:[{...raw,outcome:'a'}],outcomes:[{key:'a',asks:{ask:{ruleCard:{summary:[question]}}}}]},
  ]) {
    const card = ownerCases(entry as unknown as GoalView)[0]!;
    assert.deepEqual([card.question,card.reply],[question,true]);
  }
  const rule = ownerCases({...base,needs:[{...raw,summary:question,ruleCard:{summary:['A proposed rule.']}}]} as unknown as GoalView)[0]!;
  assert.equal(rule.showQuestion,true,'the rule summary does not contain the question');
});

test('dashboard renderers use view rules for tracker labels, needs and step text',()=>{
  const directory = new URL('../tools/dashboard/',import.meta.url);
  const rawModelField = /(?:\?\.|(?<!\.)\.)\s*(?:step|headline|needs?|needsYou)\b/;
  const rawTrackerLabel = /\b(?:ticket|tickets\s*\[[^\]]+\])\s*\??\.\s*label\b/;
  const violations = readdirSync(directory,{encoding:'utf8',recursive:true}).filter(file=>/\.(?:[cm]?js|ts|html)$/.test(file)&&file!=='view.js'&&file!=='view.d.ts')
    .flatMap(file=>readFileSync(new URL(file.replaceAll('\\','/'),directory),'utf8').split('\n').flatMap((line,index)=>
      rawModelField.test(line)||rawTrackerLabel.test(line)
        ? [`${file}:${index+1} ${line.trim()}`] : []));
  assert.deepEqual(violations,[]);
});

test('one ticket and one request have one status, round and cost on every page (DASHBOARD-006)',()=>{
  const now=Date.now();let tickets=0,rows=0,delivered=0;
  for(const [name,view] of Object.entries(fixtureStates(now))){
    const lists=[...view.needsYou,...view.running,...view.drafts,...view.history],said=new Map<string,string>();
    const facts=(goal:GoalView)=>JSON.stringify([goal.state,goal.step,goal.rounds,goal.spend,goal.outcomes.map(item=>[item.key,item.state,item.step,item.rounds])]);
    const status=(goal:GoalView,outcome:OutcomeView)=>outcomeStatus(outcome,outcomeCase(goal,outcome)).label;
    // Deliveries count from the first recorded day on, so one old run stands before them all.
    const usage=prepareUsage([{project:'',goal:'',role:'developer',model:'',day:'2000-01-01'} as unknown as Parameters<typeof prepareUsage>[0][number]],view,now,(goal,outcome)=>queueRow(goal,outcome).status);
    for(const goal of lists){
      assert.equal(facts(goal),said.get(goal.id)??facts(goal),`${name}: ${goal.id} is told in two ways`);
      said.set(goal.id,facts(goal));
      for(const outcome of goal.outcomes){
        tickets++;
        assert.equal(queueRow(goal,outcome).status,status(goal,outcome),`${name}: the row of ${goal.id} ${outcome.key}`);
      }
    }
    for(const item of usage.history){
      delivered++;
      const goal=lists.find(entry=>entry.id===item.goal)!,outcome=goal.outcomes.find(entry=>entry.key===item.ticket)!;
      assert.deepEqual([item.status,item.repairs],[status(goal,outcome),outcome.rounds],`${name}: Usage and ${item.title}`);
    }
    // A pause, a standstill and a stuck question are said on Now as such, in place of the status.
    if('standstill' in view)continue;
    for(const {id,rows:shown} of nowBoard(view,projectBlocks(view,now),new Map(),now))for(const row of shown){
      const {outcome,chip}=row,goal=lists.find(item=>item.id===row.goal?.id);
      if(!goal||['Paused','Stuck'].includes(chip.label)||goal.waitsForGoal)continue;
      rows++;
      const own=outcome?[status(goal,outcome)]:[goalStatus(goal,goal.draft?undefined:primaryOwnerCase(ownerCases(goal))).label,...goal.outcomes.map(item=>status(goal,item))];
      assert.ok(own.includes(chip.label),`${name}: Now says ${chip.label} of ${row.id}, its page ${own.join(' or ')}`);
      if(id==='running')assert.equal(row.spend,spendShort(goal.spend),`${name}: the cost of ${row.id}`);
    }
  }
  assert.ok(tickets>200&&rows>100&&delivered>50,`${tickets} tickets, ${rows} rows and ${delivered} deliveries were compared`);
});

test('fewer and fewer places read a fact out of one of Crucible’s own sentences (DASHBOARD-007)',()=>{
  // A test or a comparison on the words of a step, note, detail, reason or summary, where a field could carry the fact.
  const word = '(?:step|note|detail|reason|summary|headline)';
  const reads = new RegExp([`\\.(?:test|exec)\\((?:[^()]|\\([^()]*\\))*?\\b${word}\\b(?!\\.(?!replace|trim))`,`\\b${word}\\??\\.(?:startsWith|endsWith|includes|match|replace)\\(`,
    `\\b${word}\\s*[!=]==\\s*['\`A-Z]`,`\\]\\.includes\\((?:\\w+\\??\\.)*${word}\\)`].join('|'),'g');
  const count = (file:string) => readFileSync(new URL('../'+file,import.meta.url),'utf8').match(reads)?.length;
  // These numbers only fall. Rather than raise one, let the code that knows the fact hand it on in a field, such as `wait` or `ci.state`.
  assert.deepEqual({model:count('src/dashboard/dashboard-model.ts'),page:count('tools/dashboard/view.js')},{model:45,page:31});
});

test('the shared detail view reads the delivery and its retained evidence',async t=>{
  const state = mkdtempSync(join(tmpdir(),'hf-dashboard-detail-view-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const request = goalView(await deliveredDetailFacts(state,now),now);
  const [ticket] = request.outcomes;
  await t.test('the headline reflects delivery in either scope',()=>{
    assert.equal(goalStatus(request).currentText,'Delivered to main.');
    assert.equal(outcomeStatus(ticket!).currentText,'Delivered to main.');
  });
  await t.test('the receipt-backed Checks step is passed and the merge has no duration',()=>{
    const steps = pipelineLanes(ticket!).flatMap(lane=>lane.steps);
    assert.equal(steps.find(step=>step.name==='Checks')?.marker,'passed');
    assert.equal(stepDuration(steps.find(step=>step.name==='Merged')!,now),'');
  });
  await t.test('runs are labelled separately and their total uses unrounded times',()=>{
    assert.deepEqual(checkResults(ticket!),{
      lines:['npm run check (candidate) · passed in 30 s','npm test (clean checkout) · passed in 16 s','Mutation tests: not set up for this project','Coverage: not set up for this project','Property tests: not set up for this project'],total:'47 s',
    });
  });
  await t.test('a passed review can have a finding or follow-up',()=>{
    assert.deepEqual(ticketFindings(ticket!),{lines:['Consider covering a very large ledger.']});
  });
  await t.test('a delivery with missing role logs explains their absence',async()=>{
    const missing = mkdtempSync(join(tmpdir(),'hf-dashboard-detail-missing-'));
    try {
      const request = goalView(await deliveredDetailFacts(missing,now,{keepOutput:false}),now);
      assert.deepEqual(workerOutput(request.outcomes[0]!),[
        {role:'Developer',text:'Output was not kept after delivery.'},
        {role:'Verifier',text:'Output was not kept after delivery.'},
      ]);
    } finally {rmSync(missing,{recursive:true,force:true});}
  });
});

type MatrixKind = Exclude<NeedKind,'cost-budget'|'dependent-continuation'>;
const kindFacts = {
  question:{},
  're-check':{needs:{kind:'recheck',reason:'The full check failed.'}},
  approval:{},
  'owner-decision':{needs:{kind:'decision',reason:'Review the recorded finding.'}},
  're-planning':{needs:{kind:'replan',reason:'Re-plan this ticket.'}},
  'blocked-after-repairs':{receipt:{status:'Blocked'},repairs:[{round:1,cause:'Check',findings:['A check failed.']}]},
  blocked:{receipt:{status:'Blocked'}},
  'crucible-fault':{receipt:{status:'Blocked',failureCode:'CRUCIBLE_GUARD_DENIED',reason:'The guard denied git commit.'}},
  'external-wait':{needs:null,events:[{stage:'NeedsOwner',directory:'a/developer',at:before(2)}]},
} satisfies Record<MatrixKind,Partial<OutcomeFacts>>;
const needKinds = Object.keys(kindFacts) as MatrixKind[];
const context = {at:before(0),state:'fixture',build:'test',temporalUi:'',health:{temporal:'up',worker:'up'},projects:[]} as const;

function matrixSnapshot(kind:MatrixKind,labelled:boolean,company:'alone'|'sibling'|'same ticket',answered:boolean,firstAnswered=answered) {
  const outcome = (key:string,label?:string):OutcomeFacts => ({key,title:'Ticket '+key,dependencies:[],repairs:[],
    ...(label?{ticket:{label,title:'Tracker title '+key,url:'https://example.test/'+key}}:{}),
    events:[{stage:'Working',directory:key+'/developer',at:before(5)}]});
  const approval = (key:string,answer:boolean):Approval => ({invocation:key,thread:'thread',requestId:1,
    method:'item/commandExecution/requestApproval',role:'Developer',answered:answer?'accept':undefined});
  const first:OutcomeFacts = {...outcome('a',labelled?'#12':undefined),...kindFacts[kind],
    ...(kind==='approval'?{approval:approval('a',firstAnswered)}:{})};
  if (kind==='question'&&company==='same ticket') Object.assign(first,kindFacts['re-check']);
  const outcomes = company==='sibling'?[first,{...outcome('b','#42'),approval:approval('b',answered)}]:[first];
  const facts:GoalFacts = {id:'g',project:'a',projectName:'A',title:'Original request',target:'main',pending:false,noWork:false,
    turns:[],tickets:outcomes.flatMap(item=>item.ticket?[item.ticket]:[]),admitted:true,status:'RUNNING',outcomes,
    ...(kind==='question'||company==='same ticket'?plannerAsks('Which format?',{running:true}):{})};
  return dashboardView([goalView(facts,now)],{...context,projects:[]});
}

const pauseNow=Date.parse('2026-12-26T10:30:00Z'),stamp=(minute:number)=>new Date(Date.parse('2026-12-26T09:00:00Z')+minute*60_000).toISOString();
const wall=(value:string)=>new Date(value).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
const pauseFacts=(fields:Partial<GoalFacts>):GoalFacts=>({id:'g',project:'a',projectName:'A',title:'Round',target:'main',pending:false,noWork:false,
  turns:[],tickets:[],admitted:true,status:'RUNNING',outcomes:[],...fields});
const shopTicket=(label:string)=>({label,title:'Round '+label,url:'https://dev.azure.com/acme/shop/_workitems/edit/'+label.slice(3)});
const worked=(label:string,fields:Partial<OutcomeFacts>={}):OutcomeFacts=>outcomeFacts({key:label,title:'Round '+label,ticket:shopTicket(label),
  events:[{stage:'Working',at:stamp(1),directory:'a/developer'}],...fields});

test('a paused ticket says who paused it, since when, that nothing is lost and how to go on (rehearsal fault 82)',()=>{
  const next=(pause:GoalFacts['pause'])=>goalView(pauseFacts({paused:'user',pause,outcomes:[worked('AB#215')]}),pauseNow).outcomes[0]!.next;
  assert.equal(next({by:'owner',since:stamp(29)}),`You paused this at ${wall(stamp(29))}. This is no fault, and nothing is lost. To go on, tell your superagent: resume AB#215.`);
  assert.equal(next({by:'owner',since:stamp(29),crucible:true}),`You paused Crucible at ${wall(stamp(29))}. This is no fault, and nothing is lost. To go on, run crucible resume.`);
  assert.match(next({by:'scout',since:stamp(29)})!,/^The superagent scout paused this at /);
  // Nothing is made up where the record is silent.
  assert.equal(next({by:'unknown'}),'This was paused. This is no fault, and nothing is lost. To go on, tell your superagent: resume AB#215.');
});

test('while a pause takes hold, the row and the ticket name who is still at work (rehearsal fault 416)',()=>{
  const shown=(fields:Partial<GoalFacts>)=>{
    const goal=goalView(pauseFacts({workers:[{id:'w',role:'developer',cli:'claude',model:'claude-haiku-5-5'}],pausedAt:stamp(20),pause:{by:'owner',since:stamp(20)},...fields}),pauseNow);
    const view=dashboardView([goal],{...context,projects:[]});
    const row=(standstill=false)=>nowBoard({...view,standstill} as typeof view,projectBlocks(view,pauseNow),new Map(),pauseNow).find(section=>section.id==='running')!.rows[0]!;
    return {goal,view,row,next:goal.next!};
  };
  const at=(label:string,fields:Partial<OutcomeFacts>={})=>worked(label,{workerActive:true,...fields});
  const pausing=shown({paused:'pausing',outcomes:[at('AB#412')]});
  assert.deepEqual([pausing.row().currentStep,pausing.row().who],['Pausing','Developer · claude-haiku-5-5']);
  assert.equal(goalStatus(pausing.goal).label,'Pausing','the pill does not say Paused beside it (#1276)');
  assert.match(pausing.next,/^The Developer finishes its step, then nothing more starts\. You paused this at /);
  assert.equal(pausing.goal.outcomes[0]!.pipeline.find(step=>step.name==='Developer')!.state,'current');
  assert.equal(pausing.row(true).who,'Nobody: work stands still','without the worker nobody works on it');
  // A pause of one ticket, or of all of Crucible, stops the agent.
  assert.match(shown({outcomes:[at('AB#412',{paused:true,pausing:true})]}).next,/^The Developer stops, then nothing more starts\. /);
  // Several tickets are one row, which names the one at work.
  const split=shown({paused:'pausing',outcomes:[worked('AB#411',{workerActive:false}),at('AB#412')]});
  assert.equal(split.row().who,'AB#412 Developer · claude-haiku-5-5');
  assert.match(split.next,/^The Developer finishes its step/);
  const check={stage:'Checking',at:stamp(3),directory:'a/check-1',check:{phase:'candidate' as const,position:1,total:1,name:'test',tier:'fast' as const,startedAt:stamp(3)}};
  const checking=shown({paused:'pausing',outcomes:[worked('AB#412',{events:[check]})]});
  assert.equal(checking.row().who,'Runner');
  assert.match(checking.next,/^The running check finishes, then nothing more starts\. /);
  assert.equal(shown({paused:'pausing',outcomes:[worked('AB#412',{workerActive:false})]}).row().who,'Crucible');
  // Only a complete pause has nobody at work.
  const paused=shown({paused:'user',outcomes:[at('AB#412')]});
  assert.deepEqual([paused.row().currentStep,paused.row().who],['Paused','Nobody: it waits']);
  assert.match(paused.next,/^You paused this at /);
  pausing.view.factoryPause={since:stamp(25),by:'owner'};
  stilled(pausing.view);
  assert.deepEqual([pausing.row().currentStep,pausing.row().who],['Paused','Nobody: it waits']);
  assert.match(pausing.goal.next!,/^Crucible is paused\./);
});

test('a request kept during a pause says that it waits for crucible resume (rehearsal fault 88)',()=>{
  const shown=goalView(pauseFacts({admitted:false,status:undefined,pending:true,waitsForResume:true}),pauseNow);
  assert.deepEqual([shown.state,shown.step,shown.needsYou,shown.active],['waiting','Waits for crucible resume',false,true]);
  assert.match(shown.next!,/This is kept and starts by itself after crucible resume\.$/);
});

test('while Crucible is paused and no worker runs, no step runs and no clock counts (rehearsal fault 89)',()=>{
  const goal=goalView(pauseFacts({outcomes:[worked('AB#215')]}),pauseNow);
  const view=dashboardView([goal],{...context,projects:[],factoryPause:{since:stamp(5),by:'owner'}});
  const badges=()=>pipelineLanes(view.running[0]!.outcomes[0]!).flatMap(lane=>lane.steps).filter(step=>step.marker==='running');
  assert.ok(badges().length,'the last read shows the Developer at work');
  stilled(view);
  assert.deepEqual(badges(),[]);
  const [shown]=view.running,[ticketShown]=shown!.outcomes;
  assert.deepEqual([shown!.state,ticketShown!.state,ticketShown!.step],['waiting','waiting','Paused']);
  const developer=ticketShown!.pipeline.find(step=>step.name==='Developer')!;
  assert.equal(stepDuration(developer,pauseNow),stepDuration(developer,pauseNow+600_000));
});

test('a pause says that a started check waits, tells two runs of one check apart, and names every way out (rehearsal faults 98 and 404)',()=>{
  const check=(stage:string,position:number,at:number,startedAt?:string)=>({stage,at:stamp(at),directory:'a/check-'+position,
    check:{phase:'candidate' as const,position,total:2,name:'test',tier:'fast' as const,checkWorkspace:'clean' as const,...(startedAt?{startedAt}:{}),...(stage==='CheckPassed'?{runMs:1000}:{})}});
  const events=[check('CheckPassed',1,20,stamp(19)),check('Checking',2,21,stamp(21))];
  const checks=(fields:Partial<GoalFacts>)=>goalView(pauseFacts({outcomes:[worked('AB#281',{events})],...fields}),pauseNow).outcomes[0]!.pipeline.find(step=>step.checkRuns)!;
  const paused=checks({paused:'user',pausedAt:stamp(25),pause:{by:'owner',since:stamp(25)}});
  assert.deepEqual([paused.state,paused.note,paused.checkRuns!.map(run=>run.result)],['waiting','Fast check (clean checkout) waits',['passed','waiting']]);
  assert.deepEqual(paused.checkRuns!.map(run=>run.repeat),[undefined,'run again']);
  // While the pause still takes hold, the check does run.
  assert.equal(checks({paused:'pausing',pausedAt:stamp(25)}).checkRuns![1]!.result,'running');
  // The same for a pause of all of Crucible, from the last read before it.
  const view=dashboardView([goalView(pauseFacts({outcomes:[worked('AB#281',{events})]}),pauseNow)],{...context,projects:[],factoryPause:{since:stamp(25),by:'owner'}});
  stilled(view);
  const shown=view.running[0]!.outcomes[0]!;
  assert.deepEqual(shown.pipeline.find(step=>step.checkRuns)!.checkRuns!.map(run=>run.result),['passed','waiting']);
  assert.match(shown.next!,/To go on, run crucible resume on the computer that runs Crucible\.$/);
  const way=(ownerProjects:string[])=>resumeWay({superagent:{registrations:[{superagent:{ownerProjects}}]}});
  assert.match(way(['*']),/^tell your superagent “resume Crucible”, or run `crucible resume`/);
  assert.doesNotMatch(way(['shop']),/superagent/);
});

test('a goal delivered except for what the owner cancelled, with a passed final review, is finished (rehearsal fault 90)',()=>{
  const delivered=(label:string)=>worked(label,{receipt:{status:'Delivered'},deliveryMatch:'exact',events:[{stage:'Delivered',at:stamp(60),directory:'a/developer'}]});
  const dropped=(by?:string)=>worked('AB#3',{cancelled:true,...(by?{cancellation:{by,at:stamp(79)}}:{})});
  const shown=(fields:Partial<GoalFacts>,third=dropped('owner'))=>goalView(pauseFacts({status:'COMPLETED',closedAt:stamp(80),aggregatePassed:true,
    outcomes:[delivered('AB#1'),delivered('AB#2'),third],...fields}),pauseNow);
  const goal=shown({});
  assert.deepEqual([goal.state,goal.result,goal.step],['delivered','completed',`Finished: 2 delivered, 1 cancelled by you at ${wall(stamp(79))}`]);
  assert.deepEqual(goal.pipeline.filter(step=>['Tickets','Final review'].includes(step.name)).map(step=>step.state),['done','done']);
  assert.equal(outcomeStatus(goal.outcomes[0]!).label,'Delivered');
  assert.equal(goalStatus(goal).label,'Finished');
  assert.doesNotMatch(JSON.stringify(pipelineLanes(goal)),/Stopped/);
  // The same words as on the cancelled ticket: a superagent only passes the owner's word on.
  assert.equal(shown({},dropped('scout')).step,`Finished: 2 delivered, 1 cancelled by you, passed on by scout at ${wall(stamp(79))}`);
  // Only the record says who cancelled.
  assert.equal(shown({},dropped()).step,'Finished: 2 delivered, 1 cancelled');
  // A goal that was itself cancelled, or whose final review did not pass, keeps its state.
  assert.equal(shown({status:'CANCELLED'}).state,'stopped');
  assert.equal(shown({aggregatePassed:undefined}).state,'stopped');
});

test('Needs you contract covers combinations from goal facts',async t=>{
  for (const kind of needKinds) for (const labelled of [false,true]) {
    for (const company of ['alone','sibling','same ticket'] as const) {
      for (const removed of [false,true]) for (const answered of [false,true]) {
        await t.test(JSON.stringify({kind,labelled,company,removed,answered}),()=>{
          const {running:[snapshot]} = matrixSnapshot(kind,labelled,company,answered);
          assert.ok(snapshot?.needs);
          assert.ok(snapshot.needs.some(need=>need.kind===kind));
          assert.equal(snapshot.needs.length,company==='alone'?1:2);
          // Simulate a ticket leaving the plan after its need was recorded.
          const entry = removed?{...snapshot,outcomes:snapshot.outcomes.filter(item=>item.key!=='a')}:snapshot;
          const cards = ownerCases(entry);
          assert.equal(cards.length,snapshot.needs.length);
          for (const [index,need] of snapshot.needs.entries()) {
            const card = cards[index]!;
            const missing = removed&&need.outcome==='a';
            const label = missing||!need.outcome?'Original request':need.outcome==='b'?'#42':labelled?'#12':'Ticket a';
            const attention = need.kind!=='external-wait';
            assert.equal(need.attention,attention);
            assert.equal(card.attention,attention);
            assert.equal(card.key,JSON.stringify(['g',need.outcome??'goal',need.id??need.kind]));
            assert.equal(card.label,label);
            assert.equal(card.notice,missing?'This ticket is no longer in the plan':undefined);
            if (need.kind==='crucible-fault') assert.deepEqual([card.rowStatus,card.stepStatus],
              ['Crucible fault','Crucible fault']);
            else if (attention) assert.deepEqual([card.rowStatus,card.stepStatus],
              need.answered?['Waiting','Waiting']:['Needs you','Waiting for you']);
            else {
              assert.doesNotMatch([card.rowStatus,card.stepStatus].join(' '),/Needs you|Waiting for you/);
              assert.equal(card.stepStatus,card.outcome?.step??entry.step);
            }
            const goalActions = ['reply','approve','decline','dismiss','open','answer','review'];
            assert.deepEqual(card.controls,missing?need.suggestions.filter(item=>goalActions.includes(item.action)):need.suggestions);
            assert.equal(card.reply,need.kind==='question');
            assert.equal(card.question,need.question);
          }
        });
      }
    }
  }
});

test('Now, the menu and the Needs you page count the same needs, whatever their kind',()=>{
  const same = (name:string,view:DashboardView&{standstill?:boolean},expected?:number) => {
    const blocks = projectBlocks(view,now), cards = blocks.flatMap(block=>block.attention);
    const needs = nowBoard(view,blocks,new Map(),now).find(section=>section.id==='needs')!;
    const badge = needsTotal(view,blocks);
    assert.deepEqual([needs.count,needs.rows.length],[badge,cards.length],name);
    // What stops all work is one more in every count; a pause is none.
    for (const calm of [false,true]) {
      const stopped = {...view,stop:{calm}}, count = nowBoard(stopped,blocks,new Map(),now).find(section=>section.id==='needs')!.count;
      assert.deepEqual([count,needsTotal(stopped,blocks)],calm?[badge,badge]:[badge+1,badge+1],name);
    }
    assert.deepEqual(needs.rows.map(row=>row.wants).sort(),cards.map(needLine).sort(),name);
    assert.equal(new Set(needs.rows.map(row=>row.id)).size,cards.length,name+': each need has a row of its own');
    if (expected!==undefined) assert.equal(badge,expected,name);
  };
  for (const kind of needKinds) for (const company of ['alone','sibling','same ticket'] as const) for (const answered of [false,true])
    same([kind,company,answered].join(' '),matrixSnapshot(kind,true,company,answered));
  for (const [name,state] of Object.entries(fixtureStates(now))) same(name,state);
  // Needs that offer no answer here, on a running, a stopped and a paused ticket.
  const need = (kind:NeedKind,extra:Partial<Need>={}):Need => ({kind,attention:true,summary:'Something waits.',suggestions:[],...extra});
  const outcome = {key:'a',title:'Ticket a',state:'waiting',phase:'external-wait',step:'CI stopped on Azure Pipelines',rounds:0,pipeline:[],repairs:[]} as OutcomeView;
  for (const kind of [...needKinds,'cost-budget','dependent-continuation'] as NeedKind[]) for (const state of ['waiting','stopped'] as const)
    for (const actions of [['pause','cancel'],['resume','cancel']] as GoalView['actions'][]) for (const several of [false,true]) {
      const entry = goal('g','a',{state:'waiting',active:true,needsYou:true,step:'Waiting',actions,needs:[need(kind,{outcome:'a'})],
        outcomes:[{...outcome,state},...several?[{...outcome,key:'b',title:'Ticket b'}]:[]]});
      same([kind,state,actions[0],several].join(' '),{...context,projects:[],banners:[],running:[entry],needsYou:[entry],drafts:[],recent:[],history:[]} as unknown as DashboardView,1);
    }
});

test('the longest wait stands first under Needs you',()=>{
  const asks = (id:string,minutes?:number) => goal(id,'a',{state:'question',step:'Waiting for your reply',needsYou:true,actions:['reply'],outcomes:[],startedAt:undefined,
    since:minutes===undefined?undefined:before(minutes),needs:[{kind:'question',attention:true,question:'Which `format`?',summary:'',suggestions:[]}]});
  const view = {...context,projects:[],banners:[],running:[],needsYou:[asks('new',1),asks('unknown'),asks('old',9),asks('middle',4)],drafts:[],recent:[],history:[]} as unknown as DashboardView;
  const rows = nowBoard(view,projectBlocks(view,now),new Map(),now).find(section=>section.id==='needs')!.rows;
  assert.deepEqual(rows.map(row=>[row.goal!.id,row.updated,row.wants]),[['old',before(9),'Which format?'],['middle',before(4),'Which format?'],
    ['new',before(1),'Which format?'],['unknown',undefined,'Which format?']]);
});

test('the first need stays unanswered when the second need is answered',()=>{
  const entry = matrixSnapshot('approval',true,'sibling',false).running[0]!;
  // Rebuild through the model with the second approval already answered.
  const snapshot = matrixSnapshot('approval',true,'sibling',true,false).running[0]!;
  assert.deepEqual(ownerCases(entry).map(card=>card.rowStatus),['Needs you','Needs you']);
  assert.deepEqual(ownerCases(snapshot).map(card=>[card.ticketKey,card.rowStatus]),[['a','Needs you'],['b','Waiting']]);
});

test('view rules tolerate 400 random field deletions from real snapshots',()=>{
  const snapshots = Object.values(fixtureStates(now));
  let seed = 193;
  const randomIndex = (length:number) => {
    seed = (Math.imul(seed,1664525)+1013904223)>>>0;
    return Math.floor(seed/2**32*length);
  };
  for (let index=0;index<400;index++) {
    const snapshot = structuredClone(snapshots[randomIndex(snapshots.length)]!);
    const fields:[object,string][] = [];
    function collect(value:unknown) {
      if (!value||typeof value!=='object') return;
      for (const [key,child] of Object.entries(value)) {
        if (!Array.isArray(value)) fields.push([value,key]);
        collect(child);
      }
    }
    collect(snapshot);
    for (let count=1+randomIndex(25);count>0&&fields.length;count--) {
      const [[parent,key]] = fields.splice(randomIndex(fields.length),1) as [[object,string]];
      Reflect.deleteProperty(parent,key);
    }
    assert.doesNotThrow(()=>{
      filtered(snapshot,'');
      summary(snapshot,'',now);
      projectBlocks(snapshot,now);
      for (const entry of [...snapshot.running??[],...snapshot.needsYou??[],...snapshot.history??[],...snapshot.drafts??[]]) {
        const cards = ownerCases(entry);
        figure(entry,now);
        liveRows(entry);
        goalGraph(snapshot,entry);
        for (const card of cards) pipelineLanes(card.outcome??entry,card);
      }
    },'snapshot '+index);
  }
});

test('Needs you goal keys and titleless ticket keys never borrow a tracker label',()=>{
  const needs:Need[] = [{kind:'question',summary:'Which format?',suggestions:[]},
    {kind:'blocked',outcome:'ticket-key',summary:'Stopped',suggestions:[]}];
  const entry = {...goal('g','a',{title:'Request title',tickets:[{label:'#42',title:'Sibling',url:''}],
    outcomes:[{key:'ticket-key',title:'',state:'blocked',step:'Stopped',repairs:[],rounds:0,pipeline:[]}]}),needs};
  assert.deepEqual(ownerCases(entry).map(card=>[card.key,card.label]),[
    [JSON.stringify(['g','goal','question']),'Request title'],[JSON.stringify(['g','ticket-key','blocked']),'ticket-key']
  ]);
});

test('pipeline lanes group repairs, keep proposals neutral, and name the current owner step',()=>{
  const lanes = pipelineLanes({step:'Waiting for your decision',state:'waiting',pipeline:[
    {name:'Developer',state:'done'}, {name:'Verifier',state:'failed',findings:['Imported passwords get through.']},
    {name:'Repair 1',state:'done'}, {name:'Checks',state:'failed',note:'Fast check failed'},
    {name:'Repair 2',state:'done'}, {name:'Orchestrator triage',state:'done',note:'proposed: a rule'},
    {name:'Ruling review',state:'done'}, {name:'Waited for you',state:'waiting',owner:true}, {name:'Merged',state:'todo'}
  ]});
  // #684: no separate Ruling lane; triage, ruling review and the owner step belong to the attempt they followed.
  assert.deepEqual(lanes.map(lane=>[lane.label,lane.steps.length]),[['Round 1 · initial attempt',2],['Round 2 · repair 1',2],['Round 3 · repair 2',5]]);
  const steps = lanes.flatMap(lane=>lane.steps);
  assert.deepEqual(steps.map(step=>step.marker),['passed','failed','passed','failed','passed','neutral','passed','owner','unreached']);
  assert.equal(steps.find(step=>step.name==='Verifier')?.reason,'Imported passwords get through.');
  assert.deepEqual(steps.filter(step=>step.current).map(step=>step.name),['Waiting for you']);
  assert.equal(steps.at(-1)?.connected,false);
  assert.equal(steps.find(step=>step.name==='Checks')?.connected,true);
});

test('a run that ended gets a stopped last step whose time does not grow',()=>{
  for (const state of ['stopped','blocked'] as const) {
    const last = pipelineLanes({state,step:'Cancelled',since:'2026-01-15T10:00:00.000Z',pipeline:[{name:'Planning',state:'done'}]})
      .flatMap(lane=>lane.steps).at(-1)!;
    assert.deepEqual([last.marker,last.reason,stepDuration(last)],['stopped',undefined,''],state);
  }
});

test('ticket findings list what is still open, not what a later repair fixed',()=>{
  const failed = (name:string,finding:string)=>({name,state:'failed' as const,findings:[finding]});
  const done = (name:string)=>({name,state:'done' as const});
  const item = (...pipeline:object[])=>({state:'running',pipeline}) as unknown as Parameters<typeof ticketFindings>[0];
  assert.deepEqual(ticketFindings(item(done('Developer'),failed('Verifier','Old defect'),done('Repair 1'),done('Verifier'),failed('Checks','Open defect'))).lines,['Open defect']);
  assert.deepEqual(ticketFindings(item(failed('Checks','Fixed check'),done('Repair 1'),done('Verifier'),done('Checks'))).lines,[]);
  assert.deepEqual(ticketFindings(item(failed('Verifier','Still open'),{name:'Repair 1',state:'current'})).lines,['Still open']);
  // A split goal's summary step counts tickets; that count is no finding.
  assert.deepEqual(ticketFindings(item({name:'Tickets',state:'failed',note:'2 of 5 delivered'})),{lines:[],empty:'No findings recorded.'});
});

test('pipeline lanes preserve step results through pauses and select one current step',()=>{
  const lanes = pipelineLanes({step:'Paused',state:'waiting',pipeline:[
    {name:'Developer',state:'waiting'}, {name:'Merged',state:'todo'}
  ]});
  const steps = lanes.flatMap(lane=>lane.steps);
  assert.deepEqual(steps.filter(step=>step.current).map(step=>[step.name,step.marker]),[['Paused','neutral']]);
  assert.equal(steps.find(step=>step.name==='Developer')?.marker,'neutral');
});

test('running pipeline rows show status without repeating the row name',()=>{
  const selfLabelled = [
    {state:'planning',step:'Orchestrator planning',name:'Planning'},
    {state:'running',step:'Reviewing ruling',name:'Ruling review'},
  ] as const;
  for (const {state,step,name} of selfLabelled) {
    const rows = pipelineLanes({state,step,pipeline:[{name,state:'current'}]}).flatMap(lane=>lane.steps);
    assert.deepEqual(rows.filter(row=>row.current).map(row=>[row.name,row.marker,row.currentStatus]),[[name,'running',undefined]]);
  }
  const rows = pipelineLanes({state:'running',step:'Developer working',pipeline:[
    {name:'Orchestrator triage',state:'current'}, {name:'Developer',state:'current'},
  ]}).flatMap(lane=>lane.steps);
  assert.deepEqual(rows.map(row=>[row.name,row.current,row.currentStatus]),[
    ['Orchestrator triage',true,'Running'], ['Developer',true,'Running'],
  ]);
});

test('approval chips and current steps use the same answer state',()=>{
  for (const answered of ['accept','decline',undefined] as const) {
    const item:OutcomeView = {key:'capture',title:'Capture',state:'waiting',step:'Developer waiting for your approval',rounds:0,repairs:[],
      approval:{invocation:'worker',thread:'thread',requestId:1,method:'item/commandExecution/requestApproval',role:'Developer',answered},
      pipeline:[{name:'Waiting for you',state:'waiting',owner:true}]};
    const request = goal('approval','a',{outcomes:[item],needsYou:true,
      needs:[{kind:'approval',outcome:item.key,summary:'Approval requested',suggestions:[]}]});
    const card = ownerCases(request)[0]!;
    assert.deepEqual([outcomeStatus(item,card).label,...pipelineLanes(item,card).flatMap(lane=>lane.steps)
      .filter(step=>step.current).map(step=>step.name)],answered?['Waiting','Waiting']:['Needs you','Waiting for you']);
  }
});

test('a partial dashboard snapshot keeps the project usable and marks unavailable details',async t=>{
  const missingSuggestions = {key:'capture',title:'Capture',state:'waiting',step:'Waiting for your decision',rounds:0,repairs:[],
    pipeline:[{name:'Checks',state:'unrecognized'}],need:{kind:'re-check',outcome:'capture',summary:'Check stopped'}};
  const unknownKind = {...missingSuggestions,key:'other',need:{kind:'unrecognized',outcome:'other',summary:'Unknown hold',suggestions:[]}};
  const snapshot = {running:[{...goal('partial','a'),outcomes:undefined},{...goal('split','a'),outcomes:[missingSuggestions,unknownKind],needs:[missingSuggestions.need,unknownKind.need]}],
    needsYou:[],history:[],projects:[{id:'a',name:'A'}]} as unknown as Pick<DashboardView,'running'|'needsYou'|'history'|'projects'>;
  const split = snapshot.running[1]!;
  await t.test('missing outcomes',()=>{
    assert.equal(projectTickets(snapshot,'a').tickets.length,2);
    assert.match(projectBlocks(snapshot,now)[0]!.details,/Details unavailable/);
  });
  await t.test('missing suggestions',()=>assert.equal(ownerCases(split)[0]?.content.summary,'Details unavailable'));
  await t.test('unknown step state',()=>assert.equal(pipelineLanes(split.outcomes[0]!).flatMap(lane=>lane.steps)[0]?.name,'Details unavailable'));
  await t.test('unknown hold kind',()=>assert.equal(ownerCases(split)[1]?.content.summary,'Details unavailable'));
});

test('checks resumed after a hold stay in the attempt they belong to',()=>{
  for (const decision of ['Re-check','Use the proposed ruling']) {
    const lanes = pipelineLanes({step:'Delivered',state:'delivered',pipeline:[
      {name:'Developer',state:'done'}, {name:'Checks',state:'failed',note:'Check failed'},
      {name:'Waited for you',state:'done',owner:true,note:'decided: '+decision},
      {name:'Checks',state:'done'}, {name:'Merged',state:'done'}
    ]});
    assert.deepEqual(lanes.map(lane=>[lane.label,lane.steps.map(step=>step.name)]),[
      ['Round 1 · initial attempt',['Developer','Checks','Waited for you','Checks','Merged']]
    ]);
  }
});

test('queue filtering and sorting retain project groups and do not mutate rows',()=>{
  const rows = [
    {id:'one',project:'a',ticket:'#10',title:'Source checks',status:'Running',role:'Verifier',activity:'Reviewing',updated:before(2)},
    {id:'two',project:'b',ticket:'#1',title:'Source data',status:'Running',role:'Developer',activity:'Editing',updated:before(1)},
    {id:'three',project:'a',ticket:'#2',title:'Source import',status:'Running',role:'Developer',activity:'Testing',updated:before(4)},
    {id:'four',project:'b',ticket:'#9',title:'Reports',status:'Delivered',role:'',activity:'Merged',updated:before(5)}
  ];
  assert.deepEqual(queueGroups(rows,{search:' source ',status:'Running',sort:'ticket'},row=>row.project).map(group=>group.rows.map(row=>row.id)),[['two'],['three','one']]);
  assert.deepEqual(queueGroups(rows,{project:'b',sort:'updated',descending:true}).map(group=>group.rows.map(row=>row.id)),[['two','four']]);
  assert.deepEqual(queueGroups(rows,{search:'reviewing'}).map(group=>group.rows.map(row=>row.id)),[['one']]);
  assert.deepEqual(rows.map(row=>row.id),['one','two','three','four']);
});

test('queue sorting by project orders the project groups by name and keeps rows newest first',()=>{
  const row = (id:string,project:string,projectName:string,updated:string) => ({id,project,projectName,ticket:'#'+id,title:id,status:'Running',role:'',activity:'',updated});
  const rows = [row('one','a','Zeta',before(3)),row('two','b','Alpha',before(2)),row('three','a','Zeta',before(1)),row('four','c','mid',before(4))];
  const order = (descending:boolean) => queueGroups(rows,{sort:'project',descending},row=>row.project).map(group=>[group.label,group.rows.map(item=>item.id)]);
  assert.deepEqual(order(false),[['b',['two']],['c',['four']],['a',['three','one']]]);
  assert.deepEqual(order(true),[['a',['three','one']],['c',['four']],['b',['two']]]);
  assert.deepEqual(queueGroups(rows,{search:'zeta',sort:'project'},row=>row.project).map(group=>group.label),['a']);
});

test('durations and times read as a person says them',()=>{
  assert.equal(duration(2900),'2 s');
  assert.equal(duration(75_000),'1 min 15 s');
  assert.equal(duration(7_500_000),'2 h 05 min');
  assert.equal(duration(3*86400_000),'3 days');
  assert.equal(duration(Number.NaN),'');
  assert.equal(since(before(3),now),'3 min 00 s');
  assert.equal(since(before(-5),now),'','a future time has no elapsed time');
  assert.equal(ago(before(0.2),now),'just now');
  assert.equal(ago(before(12),now),'12 min ago');
  assert.match(ago(before(90),now),/^\d\d:\d\d$/);
  assert.match(clock(before(24*60),now),/^yesterday \d\d:\d\d$/);
  assert.match(clock(before(5000),now),/^\d+ \w+ \d\d:\d\d$/);
});

test('yesterday is the calendar day before, also in the night after the clocks went forward',t=>{
  const zone = process.env.TZ;
  t.after(()=>{if (zone===undefined) delete process.env.TZ;else process.env.TZ=zone;});
  process.env.TZ='Europe/Berlin';
  // 29 March 2026 had 23 hours.
  const night = new Date(2026,2,30,0,30).getTime();
  assert.equal(clock(new Date(2026,2,29,12,0).toISOString(),night),'yesterday 12:00');
  assert.equal(clock(new Date(2026,2,28,23,40).toISOString(),night),'28 Mar 23:40');
});

test('a run that failed, timed out or was terminated is named so, not Stopped',()=>{
  const ended = (result:GoalView['result'],step:string) => queueRow(goal('a','p',{state:'stopped',result,step})).status;
  assert.deepEqual([ended('failed','Run failed'),ended('timed-out','Run timed out'),ended('terminated','Terminated'),ended('cancelled','Cancelled'),ended('completed','Delivery not confirmed')],
    ['Failed','Timed out','Terminated','Cancelled','Stopped']);
});

test('a current step runs until now, a finished step uses its end, a step not started has no time',()=>{
  assert.equal(stepDuration({name:'Verifier',state:'current',at:before(2)},now),'2 min 00 s');
  assert.equal(stepDuration({name:'Developer',state:'done',at:before(10),end:before(4)},now),'6 min');
  assert.equal(stepDuration({name:'Checks',state:'todo'},now),'');
});

test('every status has a word and an icon, so it reads without colour',()=>{
  const {label,icon,tone} = goalStatus(goal('a','p',{state:'running',active:true}));
  assert.deepEqual({label,icon,tone},{label:'Running',icon:'●',tone:'live'});
  assert.equal(goalStatus(goal('a','p',{state:'question',needsYou:true,actions:['reply','discard']})).label,'Your reply');
  assert.equal(goalStatus(goal('a','p',{state:'question',planningQuestion:{cause:{kind:'plan-settled'},text:'Settled.'},actions:['start','reply','discard']})).label,'Plan ready');
  assert.equal(goalStatus(goal('a','p',{state:'question',draft:true})).label,'Draft');
  assert.equal(goalStatus(goal('a','p',{state:'waiting',step:'Waiting for provider limit, resumes ~15:10',wait:{on:'limit'}})).label,'Provider limit');
  assert.equal(goalStatus(goal('a','p',{state:'waiting',step:'Waiting for the provider connection, next try ~15:10',wait:{on:'connection'}})).label,'No connection');
  assert.equal(goalStatus(goal('a','p',{state:'waiting',step:'Waiting for the Codex limit, resumes ~15:10',wait:{on:'limit',cli:'codex'}})).label,'Codex limit');
  assert.equal(goalStatus(goal('a','p',{state:'waiting',step:'Waiting for Copilot, next try 15:10',wait:{on:'connection',cli:'copilot'}})).label,'No connection');
  assert.equal(goalStatus(goal('a','p',{state:'blocked',needsYou:true})).label,'Blocked');
  assert.equal(goalStatus(goal('a','p',{state:'stopped',step:'Cancelled'})).label,'Cancelled');
});

test('Orchestrator text keeps bold runs as data and long text is clamped',()=>{
  assert.deepEqual(richText('**Q1 - Columns**: same as `text`?'),[{bold:true,text:'Q1 - Columns'},{text:': same as text?'}]);
  assert.deepEqual(richText('<b>x</b>'),[{text:'<b>x</b>'}],'markup stays text');
  assert.equal(isLong('short'),false);
  assert.equal(isLong('x\n'.repeat(11)),true);
  assert.equal(isLong('x'.repeat(1000)),true);
  assert.equal(isLong('x'.repeat(500)),false,'a paragraph is shown whole');
});

test('the project filter applies to every group and history groups by project, newest first',()=>{
  const view = {running:[goal('r','a',{active:true,state:'running'})],needsYou:[goal('n','b')],drafts:[goal('d','b',{draft:true})],recent:[],
    history:[goal('h1','a'),goal('h2','b'),goal('h3','a',{endedAt:before(2000)})]};
  const all = filtered(view,'');
  assert.deepEqual(all.history.map(group=>[group.name,group.goals.map(item=>item.id)]),[['A',['h1','h3']],['B',['h2']]]);
  const only = filtered(view,'b');
  assert.deepEqual([only.running.length,only.needsYou.length,only.drafts.length,only.history.length],[0,1,1,1]);
  assert.deepEqual(summary(view,'',now),{running:1,needsYou:1,delivered:2,drafts:1});
});

test('the page warns when its data is older than thirty seconds',()=>{
  assert.equal(staleness(before(0.2),now),'');
  assert.equal(staleness(before(2),now),'The dashboard has not refreshed Crucible state since '+clock(before(2),now)+'.');
  assert.equal(staleness(before(2),now),staleness(before(2),now+5_000),'its words stand still while it lasts');
});

const ticketOf = (key:string,dependsOn:string[]=[],extra:Partial<OutcomeView>={}):OutcomeView => ({key,title:'Ticket '+key,ticket:{label:'#'+key,url:'',title:'Ticket '+key},
  state:'queued',step:'',rounds:0,pipeline:[],repairs:[],...(dependsOn.length?{dependsOn}:{}),...extra});

// ---------- main page and project graph ----------
const link = (id:string) => ({label:'#'+id,url:'https://github.com/example-owner/ledger-lab/issues/'+id,title:''});
/** A ticket of the project graph: number, state and what it waits for. */
const dotOf = (id:string,phase:NonNullable<OutcomeView['phase']>,dependsOn:string[]=[],extra:Partial<OutcomeView>={}):OutcomeView =>
  ticketOf(id,dependsOn,{title:'Ticket '+id,ticket:link(id),phase,
    state:phase==='delivered'?'delivered':phase==='blocked'?'blocked':phase==='waits-for-ticket'||phase==='not-started'?'held':'running',...extra});
const request = (id:string,outcomes:OutcomeView[],extra:Partial<GoalView>={}):GoalView =>
  goal(id,'p',{title:'Request '+id,state:'running',active:true,endedAt:undefined,startedAt:before(60),outcomes,...extra});
const graphOf = (running:GoalView[],history:GoalView[]=[],queue?:Parameters<typeof projectGraph>[2]) => projectGraph({running,needsYou:[],history},'p',queue);
test('the goal graph uses the project map for just this run and its earlier attempts',()=>{
  const selected = request('current',[dotOf('1','running'),dotOf('2','not-started',['1'])],{tickets:[link('1'),link('2')]});
  const prior = request('prior',[dotOf('1','delivered'),dotOf('9','delivered')],{tickets:[link('1'),link('9')],startedAt:before(120),state:'delivered',active:false});
  const view = {running:[selected,request('other',[dotOf('3','running')])],needsYou:[],history:[prior]};
  const map = goalGraph(view,selected);
  assert.deepEqual(map.nodes.map(node=>node.key),['#1','#2']);
  assert.deepEqual(map.byKey.get('#2')!.before.map(node=>node.key),['#1']);
  assert.equal(map.byKey.get('#1')!.entry.runs,2);
  assert.equal(map.byKey.get('#1')!.entry.earlier?.length,1);
  const past = goalGraph(view,prior);
  assert.deepEqual([past.lines.length,past.blocks[0]!.open.map(node=>node.kind)],[0,['done','done']],'a past run shows its own tickets, delivered, even if one runs again');
  assert.equal(goalGraph(view,prior).byKey.get('#1')!.entry.runs,1);
});

test('goal maps route a diamond past delivered dependencies and tolerate cycles and missing tickets',()=>{
  const selected = request('split',[dotOf('1','delivered'),dotOf('2','repairing',['1']),dotOf('3','running',['1']),
    dotOf('4','waits-for-ticket',['2','3','1']),dotOf('5','waits-for-ticket',['4','missing'])]);
  const draw = () => goalGraph({running:[selected],needsYou:[],history:[]},selected);
  const map = draw();
  assert.deepEqual(map.byKey.get('#4')!.before.map(dot=>dot.key),['#2','#3']);
  assert.deepEqual(map.blocks[0]!.open.map(dot=>dot.depth),[0,0,1,2]);
  assert.equal(map.byKey.get('#2')!.word,'Repairing');
  selected.outcomes[3]!.dependsOn = ['4','5'];
  assert.equal(draw().nodes.length,5);
});

const DESKTOP = {width:1156,height:600}, PHONE = {width:390,height:560,narrow:true};
/** Every way the drawn graph could mislead: a dot outside its request, requests over each other, a link through another ticket's dot. */
function drawingProblems(graph:ReturnType<typeof projectGraph>,layout:ReturnType<typeof graphLayout>) {
  const problems:string[] = [], dots = graph.blocks.flatMap(block=>block.open), frames = [...graph.blocks,...graph.lines];
  for (const block of graph.blocks) for (const dot of block.open) {
    if (dot.x-dot.radius<block.startX || dot.x+dot.radius>block.x+block.width || dot.y-dot.radius<block.y || dot.y+(dot.beside?Math.max(dot.radius,dot.textHeight/2):dot.radius+dot.textHeight)>block.y+block.height+1) problems.push(dot.key+' leaves its request');
    for (const other of block.open) if (other!==dot && Math.hypot(dot.x-other.x,dot.y-other.y)<44) problems.push(dot.key+' and '+other.key+' are too close to tap');
  }
  for (const [index,one] of frames.entries()) for (const other of frames.slice(index+1))
    if (one.x<other.x+other.width && other.x<one.x+one.width && one.y<other.y+other.height && other.y<one.y+one.height) problems.push(one.name+' overlaps '+other.name);
  for (const drawn of layout.links) {
    const curves = linkCurves(drawn), name = drawn.from.key+'>'+drawn.to.key;
    if (curves[0]![0]!==drawn.from.x || curves[0]![1]!==drawn.from.y || curves.at(-1)![6]!==drawn.to.x || curves.at(-1)![7]!==drawn.to.y) problems.push(name+' does not run from one ticket to the other');
    for (const curve of curves) for (let step = 0; step<=25; step++) {
      const u = step/25, v = 1-u;
      const [x,y] = [0,1].map(axis=>v**3*curve[axis]!+3*v*v*u*curve[axis+2]!+3*v*u*u*curve[axis+4]!+u**3*curve[axis+6]!) as [number,number];
      for (const other of dots) if (other!==drawn.from && other!==drawn.to && Math.hypot(x-other.x,y-other.y)<other.radius+3) problems.push(name+' passes '+other.key);
    }
  }
  return [...new Set(problems)];
}

test('Up next names only what still holds a ticket back: not a cancelled ticket, nor one that ended with a report (#1325)',()=>{
  const next=(fields:Partial<OutcomeFacts>)=>{
    const goal=goalView(pauseFacts({outcomes:[worked('AB#1',{events:[],...fields}),worked('AB#2',{events:[],dependencies:['AB#1']})]}),pauseNow);
    const view=dashboardView([goal],{...context,projects:[]});
    return nowBoard(view,projectBlocks(view,pauseNow),new Map(),pauseNow).find(section=>section.id==='queued')!.rows.find(row=>row.outcome?.key==='AB#2')!.wants;
  };
  assert.equal(next({}),'Waits for AB#1');
  assert.equal(next({cancelled:true,receipt:{status:'Blocked'}}),undefined);
  assert.equal(next({receipt:{status:'Completed'}}),undefined);
});

test('the ring follows the order of the current attempt, and never goes back (#1325)',()=>{
  const step=(name:string,state:'done'|'current'|'todo'|'failed',minute?:number)=>({name,state,...(minute===undefined?{}:{at:stamp(minute)})});
  const shown=(...pipeline:ReturnType<typeof step>[])=>[stagesOf({pipeline}).join(' '),ticketStage({pipeline})];
  const usual='Planned Developer Verifier Checks Merged', checksAhead='Planned Developer Checks Verifier Merged';
  const developer=step('Developer','done',1), passed=step('Verifier','done',2);
  // The review passed and an integration check runs, which its own review may follow.
  assert.deepEqual(shown(developer,passed,step('Checks','current',3),step('Verifier','todo'),step('Merged','todo')),[usual,3]);
  // A repair of a check that failed after its review keeps the usual order.
  assert.deepEqual(shown(developer,passed,step('Checks','failed',3),step('Repair 1','current',4),step('Verifier','todo'),step('Checks','todo')),[usual,1]);
  // Checks that run ahead of the review: the ring goes on from them to the review, and on.
  const ring=[
    shown(developer,step('Checks','current',2),step('Verifier','todo')),
    shown(developer,step('Checks','done',2),step('Verifier','todo')),
    shown(developer,step('Verifier','current',3),step('Checks','done',2)),
    shown(developer,step('Verifier','done',3),step('Checks','done',2),step('Merged','todo')),
  ];
  assert.deepEqual(ring.slice(0,3),[[checksAhead,2],[checksAhead,2],[checksAhead,3]]);
  assert.deepEqual(ring[3],[usual,4]);
});

test('the ring round a ticket counts its steps: Developer, Verifier, Checks, Merged, and a repair starts again',()=>{
  const step = (name:string,state:'done'|'current'|'todo'|'failed',owner=false) => ({name,state,...(owner?{owner}:{})});
  const stage = (...pipeline:ReturnType<typeof step>[]) => ticketStage({pipeline});
  assert.equal(stage(),0);
  assert.equal(stage(step('Still needed?','done'),step('Developer','todo'),step('Merged','todo')),0,'nothing has worked on it yet');
  assert.equal(stage(step('Developer','current'),step('Verifier','todo')),1);
  assert.equal(stage(step('Developer','done'),step('Verifier','current'),step('Checks','todo')),2);
  assert.equal(stage(step('Developer','done'),step('Verifier','failed'),step('Checks','todo')),2,'it stopped in the Verifier step');
  assert.equal(stage(step('Developer','done'),step('Verifier','done'),step('Checks','current')),3);
  assert.equal(stage(step('Developer','done'),step('Verifier','done'),step('Checks','done'),step('Merged','todo')),4,'only the merge is left');
  assert.equal(stage(step('Developer','done'),step('Verifier','failed'),step('Repair 1','current'),step('Verifier','todo')),1);
  assert.equal(stage(step('Developer','done'),step('Verifier','failed'),step('Repair 1','done'),step('Verifier','current')),2);
  const [developer,verifier,checks] = ['Developer','Verifier','Checks'].map(name=>step(name,'done'));
  assert.equal(stage(developer!,verifier!,checks!,step('CI · build','todo'),step('Merged','todo')),3,'the hosted CI is one of the checks');
  assert.equal(stage(developer!,verifier!,checks!,step('CI · build','current'),step('Merged','todo')),3);
  assert.equal(stage(developer!,verifier!,checks!,step('CI · build','failed'),step('Merged','todo')),3);
  assert.equal(stage(developer!,verifier!,checks!,step('CI · lint','failed'),step('CI · build','done'),step('Merged','todo')),3);
  assert.equal(stage(developer!,verifier!,checks!,step('CI · build','done'),step('Merged','todo')),4);
  assert.equal(stage(developer!,verifier!,checks!,step('Waiting for sibling tickets','current'),step('Merged','todo')),4);
  const decided = step('Waited for you','done',true), rejected = step('Verifier','failed'), failed = step('Checks','failed');
  assert.equal(stage(developer!,rejected,decided,step('Merged','todo')),2,'nothing ran since the decision');
  assert.equal(stage(developer!,rejected,decided,step('Checks','current')),3,'the owner let it go on after a rejection');
  assert.equal(stage(developer!,rejected,decided,checks!,step('Merged','todo')),4,'a settled rejection does not come back once the checks pass');
  assert.equal(stage(developer!,rejected,decided,checks!,step('CI · build','todo'),step('Merged','todo')),3);
  assert.equal(stage(developer!,verifier!,failed,decided,checks!,step('Merged','todo')),4,'a passed Re-check replaces the failed check');
  assert.equal(stage(developer!,verifier!,failed,decided,failed,step('Waited for you','current',true)),3,'the Re-check failed again');
  for (const name of ['Waiting for sibling tickets','Final review of the whole goal','Merging into main'])
    assert.equal(stage(developer!,verifier!,failed,decided,checks!,step(name,'current')),4,name);
  assert.equal(stage(developer!,step('Verifier','failed'),checks!,step('Merged','todo')),2,'checks that ran ahead do not carry a rejected ticket on');
  assert.equal(stage(developer!,step('Verifier','current'),checks!),2);
});

test('the project graph folds what is over into lines and draws one block per open request',()=>{
  const graph = graphOf([
    request('calm',[dotOf('1','delivered'),dotOf('2','running'),dotOf('3','waits-for-ticket',['2','1'],{waitsFor:['#2']}),dotOf('4','not-started')]),
    request('stuck',[dotOf('5','needs-owner',[],{state:'waiting',asks:{kind:'recheck',cause:{kind:'check-failed'},reason:'It failed.'}})]),
  ],[
    goal('early','p',{outcomes:[dotOf('6','delivered')],endedAt:before(300)}),
    goal('late','p',{outcomes:[dotOf('7','delivered'),dotOf('8','delivered')],endedAt:before(100)}),
    goal('ended','p',{state:'blocked',outcomes:[dotOf('9','blocked'),dotOf('10','waits-for-ticket',['9'],{waitsFor:['#9']})]}),
  ],{issues:[{...link('12'),identity:'github:example-owner/ledger-lab#12',title:'Second',dependencies:[]},{...link('11'),identity:'github:example-owner/ledger-lab#11',title:'First',dependencies:[]}]} as never);
  assert.deepEqual(graph.blocks.map(block=>[block.name,block.solo,block.done.map(dot=>dot.label),block.open.map(dot=>dot.label+' '+dot.kind)]),[
    ['#5 Ticket 5',true,[],['#5 needs']],
    ['Request calm',false,['#1'],['#2 running','#3 next','#4 next']]],'what needs the owner comes first; a request of one ticket has the ticket\'s name');
  const [three,four] = ['#3','#4'].map(label=>graph.nodes.find(dot=>dot.label===label)!);
  assert.deepEqual([three!.before.map(dot=>dot.label),three!.ready,three!.depth],[['#2'],false,1],'a delivered prerequisite is no link');
  assert.deepEqual([four!.before,four!.ready,four!.depth],[[],true,0],'it waits for a free place only');
  assert.deepEqual(graph.lines.map(line=>[line.key,line.name,line.nodes.length]),[
    ['queue','2 tickets queued in the tracker',2],['finished','2 goals delivered',3],['stopped','1 goal ended early',2]]);
  assert.deepEqual(graph.lines[0]!.nodes.map(dot=>dot.label),['#12','#11'],'the queue keeps the tracker\'s order');
  assert.deepEqual(graph.lines[2]!.nodes.map(dot=>[dot.label,dot.kind,dot.word]),[['#9','stopped','Blocked'],['#10','stopped','Not started']],'nothing of an ended request asks for the owner');
  assert.deepEqual(graph.counts.map(item=>item.count+' '+item.word),['1 Needs you','1 Running','2 Not started','2 Stopped','2 Queued','4 Delivered']);
});

test('a request says for itself what none of its tickets says: a rejected final review, a question, its planning',()=>{
  const rejected = fixtureStates(now)['final-review-rejected']!, project = rejected.needsYou[0]!.project;
  const shown = projectGraph(rejected,project);
  assert.deepEqual(shown.lines,[],'a request that needs the owner is not among the delivered ones');
  assert.deepEqual(shown.counts.map(item=>item.count+' '+item.word),['1 Needs you','5 Delivered']);
  const [block] = shown.blocks, own = block!.open[0]!;
  assert.deepEqual([block!.done.length,block!.total,block!.open.length,own.name,own.word,own.depth],[5,5,1,'Final review blocked','Needs you',0]);
  assert.match(dotReason(own),/The final review of the whole goal did not pass: The reports use different totals\. Answer in your superagent chat\.$/);
  // Every need the page counts for a project stands in its graph.
  for (const [name,state] of Object.entries(fixtureStates(now))) for (const {id,needsCount} of projectBlocks(state,now)) {
    const needs = projectGraph(state,id).counts.find(item=>item.kind==='needs')?.count ?? 0;
    assert.equal(needs>0,needsCount>0,name+': '+id+' has '+needsCount+' needs and shows '+needs);
  }
  const planning = projectGraph({running:[goal('plan','p',{state:'planning',active:true,title:'Import bank statements',step:'Planning the work',endedAt:undefined})],needsYou:[],history:[]},'p');
  assert.deepEqual(planning.blocks.map(item=>[item.name,item.solo,item.open.map(dot=>[dot.kind,dot.word])]),[['Import bank statements',true,[['running','Planning']]]]);
  const reviewing = graphOf([request('r',[dotOf('1','delivered'),dotOf('2','delivered')],{step:'Final review of the whole goal'})]);
  assert.deepEqual(reviewing.blocks[0]!.open.map(dot=>[dot.name,dot.word,dotReason(dot)]),[['Final review of the whole goal','Running','']]);
  assert.deepEqual(drawingProblems(reviewing,graphLayout(reviewing,PHONE)),[]);
});

test('a finished request is never called ended early, and only a ticket that still waits has a link',()=>{
  const over = (id:string,step:string) => dotOf(id,'stopped',[],{step,state:'stopped'});
  const superseded = goal('swap','p',{state:'delivered',outcomes:[dotOf('1','delivered'),over('2','Superseded')]});
  const report = goal('report','p',{state:'finished',outcomes:[over('3','Report ready')]});
  const history = graphOf([],[superseded,report]);
  assert.deepEqual(history.lines.map(line=>line.name),['2 goals finished']);
  assert.deepEqual(history.counts.map(item=>item.count+' '+item.word),['2 Finished','1 Delivered']);
  assert.deepEqual(graphOf([],[superseded]).lines.map(line=>line.name),['1 goal delivered']);
  const replaced = graphOf([],[goal('chain','p',{state:'delivered',outcomes:[dotOf('8','delivered'),{...dotOf('9','not-started',['8']),state:'delivered',step:'Superseded'}]})]);
  assert.deepEqual([replaced.lines.map(line=>line.name),replaced.nodes.map(dot=>dot.label+' '+dot.kind+' '+dot.word)],[['1 goal delivered'],['#8 done Delivered','#9 over Superseded']],'also when its prerequisite was delivered');
  const running = graphOf([request('r',[over('4','Superseded'),dotOf('5','running',['4','7']),dotOf('6','waits-for-ticket',['4','5']),dotOf('7','running')])]);
  assert.deepEqual(running.nodes.map(dot=>[dot.label,dot.word,dot.before.map(other=>other.label)]),[['#4','Superseded',[]],['#5','Running',[]],['#6','Not started',['#5']],['#7','Running',[]]]);
});

test('a request that ended undelivered is never among the delivered ones, and one that could not be read is not called ended',()=>{
  const done = [dotOf('1','delivered'),dotOf('2','delivered')], told = (graph:ReturnType<typeof graphOf>) => graph.nodes.filter(dot=>dot.request).map(dot=>[dot.name,dot.kind,dot.word,dotReason(dot)]);
  // Dismissed, or older than the week in which it asks the owner.
  const dismissed = graphOf([],[goal('r','p',{state:'blocked',result:'blocked',step:'Final review blocked',headline:'All 2 tickets were delivered. The final review of the whole goal did not pass: Totals differ.',outcomes:done})]);
  assert.deepEqual(dismissed.lines.map(line=>line.name),['1 goal ended early']);
  assert.deepEqual(told(dismissed),[['Final review blocked','stopped','Blocked','All 2 tickets were delivered. The final review of the whole goal did not pass: Totals differ.']]);
  const rerun = graphOf([request('new',[dotOf('3','running')])],[goal('old','p',{state:'stopped',result:'cancelled',step:'Cancelled',outcomes:[...done,dotOf('3','stopped')],startedAt:before(900)})]);
  assert.deepEqual([rerun.lines.map(line=>line.name),told(rerun)],[['1 goal ended early'],[['The whole goal','stopped','Cancelled','']]],'its open ticket moved to a newer request');
  const unread = graphOf([],[goal('u','p',{state:'unknown',step:'Status unavailable',reason:'Temporal is unreachable.',outcomes:[done[0]!,dotOf('4','stopped',[],{step:'Not delivered'})]})]);
  assert.deepEqual(unread.lines.map(line=>[line.name,line.nodes.map(dot=>dot.label+' '+dot.word)]),[['1 goal with unknown status',['#1 Delivered','#4 Unknown']]]);
  assert.equal(dotReason(unread.nodes[1]!),'Temporal is unreachable.');
});

test('a paused request asks nothing of the owner in the graph, as on the page',()=>{
  const held = graphOf([request('r',[dotOf('1','paused',[],{state:'waiting',step:'Paused'}),dotOf('2','paused',[],{state:'waiting',step:'Paused',pipeline:[{name:'Developer',state:'done'},{name:'Waited for you',state:'waiting',owner:true}]})],{state:'waiting',step:'Paused',actions:['resume','cancel']})]);
  assert.deepEqual(held.counts.map(item=>item.count+' '+item.word),['2 Paused']);
  const review = graphOf([request('r',[dotOf('3','delivered')],{state:'waiting',step:'Final review of the whole goal',actions:['resume','cancel']})]);
  assert.deepEqual(review.blocks[0]!.open.map(dot=>[dot.name,dot.word]),[['Final review of the whole goal','Paused']]);
});

test('a ticket\'s card in the graph says one line that adds to its status, and never repeats what it waits for',()=>{
  const graph = graphOf([request('r',[
    dotOf('1','running',[],{step:'Developer working'}),dotOf('2','waits-for-ticket',['1'],{waitsFor:['#1'],step:'Not started: waits for #1'}),
    dotOf('3','not-started',[],{step:'Not started'}),dotOf('4','paused',[],{step:'Paused'}),dotOf('5','blocked',[],{step:'Blocked',headline:'Blocked at #5 (repair cap)\nmore'})])],
  [],{issues:[{...link('6'),identity:'github:example-owner/ledger-lab#6',title:'Queued',dependencies:[]}]} as never);
  assert.deepEqual(graph.nodes.map(dot=>[dot.label,dotReason(dot)]),[['#1','Developer working'],['#2',''],['#3','Waits for a free place.'],['#4',''],
    ['#5','Blocked at #5 (repair cap). Answer in your superagent chat.'],['#6','Open in the tracker; no goal works on it.']]);
});

test('one-ticket requests fill the screen side by side and never stack into a tower',()=>{
  for (const count of [1,2,4,7,12]) {
    const graph = graphOf(Array.from({length:count},(_,index)=>request('r'+index,[dotOf(String(index+1),'running')])));
    const wide = graphLayout(graph,DESKTOP);
    assert.deepEqual(drawingProblems(graph,wide),[]);
    assert.ok(wide.scale.all>=.9,count+' requests fit a desktop at reading size, not at '+wide.scale.all);
    if (count>2) assert.ok(wide.width>wide.height,count+' requests are wider than tall: '+Math.round(wide.width)+' x '+Math.round(wide.height));
    const phone = graphLayout(graph,PHONE);
    assert.deepEqual(drawingProblems(graph,phone),[]);
    assert.ok(phone.width*phone.scale.home>=PHONE.width*.85,count+' requests use the width of a phone, not '+Math.round(phone.width*phone.scale.home)+' px');
  }
});

test('links keep clear of every other ticket, also past a column they skip, between requests and in a cycle',()=>{
  const skips = graphOf([request('r',[dotOf('1','running'),dotOf('2','waits-for-ticket',['1']),dotOf('3','waits-for-ticket',['2','1']),dotOf('4','waits-for-ticket',['3','1'])])]);
  const layout = graphLayout(skips,DESKTOP);
  assert.deepEqual(skips.nodes.map(dot=>dot.depth),[0,1,2,3],'a ticket stands one column after the deepest one it waits for');
  assert.deepEqual(layout.links.map(item=>item.from.label+item.to.label+item.via.length).sort(),['#1#20','#1#31','#1#42','#2#30','#3#40'],'a lane per skipped column');
  assert.deepEqual(drawingProblems(skips,layout),[]);
  const cycle = graphOf([request('r',[dotOf('1','waits-for-ticket',['2']),dotOf('2','waits-for-ticket',['3','1']),dotOf('3','waits-for-ticket',['1'])])]);
  assert.equal(graphLayout(cycle,DESKTOP).links.length,4);
  assert.deepEqual(drawingProblems(cycle,graphLayout(cycle,PHONE)),[]);
  let seed = 7;
  const random = () => (seed = (seed*48271)%2147483647)/2147483647;
  for (let round = 0; round<40; round++) {
    let id = 0;
    const requests = Array.from({length:1+Math.floor(random()*6)},(_,index)=>{
      const own:OutcomeView[] = [];
      for (let ticket = 0; ticket<1+Math.floor(random()*8); ticket++) {
        const dependsOn = own.map(item=>item.key).filter(()=>random()<.35);
        own.push(dotOf(String(++id),dependsOn.length?'waits-for-ticket':random()<.6?'running':'not-started',dependsOn));
      }
      return request('r'+index,own);
    });
    const graph = graphOf(requests);
    for (const stage of [DESKTOP,PHONE]) {
      const drawn = graphLayout(graph,stage);
      assert.deepEqual(drawingProblems(graph,drawn),[],'round '+round+' at '+stage.width);
      assert.equal(drawn.links.length,requests.flatMap(item=>item.outcomes).reduce((sum,item)=>sum+(item.dependsOn?.length??0),0));
      const {all,home} = drawn.scale;
      assert.ok(drawn.width*all<=stage.width,'nothing to pan sideways');
      if (stage!==PHONE) assert.ok(drawn.height*all<=stage.height+1,'the whole project fits the screen');
      else assert.ok(home>=.76&&(home===.76||drawn.width*home<=stage.width),'a phone opens at reading width, moved sideways only for a long chain');
    }
  }
});

test('a phone opens with one column at reading width, however long, and Fit shows all of it (#1234)',()=>{
  const single = (index:number) => request('s'+index,[dotOf(String(900+index),'running')]);
  const split = (index:number) => request('r'+index,[1,2,3].map(ticket=>dotOf(String(index*10+ticket),ticket>1?'waits-for-ticket':'running',ticket>1?[String(index*10+1)]:[])));
  for (const width of [320,360,390,430]) for (const count of [1,2,3,4,6,12,40]) for (const make of [single,split]) {
    const graph = graphOf(Array.from({length:count},(_,index)=>make(index))), stage = {...PHONE,width}, drawn = graphLayout(graph,stage), {home} = drawn.scale;
    const said = `${count} requests at ${width} px`, columns = [...new Set(graph.blocks.map(block=>block.x))].sort((a,b)=>a-b), wide = graph.blocks[0]!.width*home;
    assert.equal(columns.length,1,said);
    const whole = graphOf(Array.from({length:count},(_,index)=>make(index))), fit = graphLayout(whole,{...stage,whole:true});
    assert.ok(fit.height*fit.scale.all<=stage.height&&fit.width*fit.scale.all<=width,said+' all fit');
    assert.deepEqual(drawingProblems(whole,fit),[],said+' in the Fit view');
    assert.ok(Math.abs(wide-(width-2*drawn.margin))<1||home>=1.1,said+' fill the width: '+wide);
    const column = [...graph.blocks].sort((a,b)=>a.y-b.y);
    assert.ok(column.every((block,index)=>!index||(block.y-column[index-1]!.y-column[index-1]!.height)*home>=9.9),said+' have a gap below');
    assert.deepEqual(drawingProblems(graph,drawn),[],said);
  }
});

test('on a phone a ticket name of up to four lines keeps its room, on the desktop three (#1095)',()=>{
  const named = () => graphOf([request('r',[dotOf('1','running',[],{title:'Payment provider adapter with idempotent retries and a fallback'}),dotOf('2','waits-for-ticket',['1']),dotOf('3','waits-for-ticket',['2'])])]);
  const height = (stage:Parameters<typeof graphLayout>[1]) => {const graph = named();graphLayout(graph,stage);return graph.blocks[0]!.open.find(dot=>dot.entry.outcome.key==='1')!;};
  const phone = height(PHONE), lines = Math.round(phone.textHeight/17)-1;
  assert.equal(lines,4,`at ${phone.textWidth} px`);
  assert.ok(height({...PHONE,narrow:false}).textHeight/17-1<=3);
  // A word longer than its column and a name with hyphens break inside, so they get the lines they take.
  const reserved = (title:string) => {
    const graph = graphOf([request('r',[dotOf('1','running',[],{title}),dotOf('2','waits-for-ticket',['1']),dotOf('3','waits-for-ticket',['2'])])]);
    graphLayout(graph,PHONE);
    return Math.round(graph.blocks[0]!.open.find(dot=>dot.entry.outcome.key==='1')!.textHeight/17)-1;
  };
  assert.equal(reserved('FactoryStoreMigrationCoordinator'),4,'number, then the word on three lines');
  assert.equal(reserved('Split project-graph-camera'),3);
});

test('a project too big for the screen keeps every request wide enough to read, without an empty band above its tickets',()=>{
  const graph = graphOf(Array.from({length:40},(_,index)=>request('r'+index,[1,2,3].map(ticket=>dotOf(String(index*10+ticket),ticket>1?'waits-for-ticket':'running',ticket>1?[String(index*10+1)]:[])))));
  for (const stage of [PHONE,DESKTOP]) {
    const drawn = graphLayout(graph,stage), all = drawn.scale[stage===PHONE?'home':'all'];
    assert.ok(graph.blocks[0]!.width*all>=83.9,stage.width+' px: '+graph.blocks[0]!.width*all);
    assert.ok(drawn.width*all<=stage.width,'nothing to pan sideways at the opening size');
    assert.ok(drawn.lead*all<=52,stage.width+' px: '+drawn.lead*all);
  }
});

test('a split request never counts a superseded ticket as delivered, and a repair reads "repair N" in its row (P55, P60)',()=>{
  const item = (key:string,extra:Partial<OutcomeView>):OutcomeView => ({key,title:key,state:'delivered',step:'Superseded',rounds:0,pipeline:[],repairs:[],...extra});
  const view = (outcomes:OutcomeView[],extra:object={}) => ({id:'g',state:'finished',actions:[],rounds:0,outcomes,...extra}) as unknown as GoalView;
  assert.equal(splitProgress(view([item('a',{}),item('b',{})])),'0 delivered, 2 superseded');
  assert.equal(splitProgress(view([item('a',{}),item('b',{step:'Delivered'}),item('c',{state:'blocked',step:'Blocked'})])),'1 delivered, 1 superseded · 1 needs you');
  assert.equal(splitProgress(view([item('a',{step:'Delivered'}),item('b',{state:'running',step:'Working'})])),'1 of 2 delivered · 1 running');
  const repairing = item('a',{state:'running',phase:'repairing',step:'Developer repairing (repair 2)',rounds:2});
  assert.equal(figure(view([repairing],{state:'running'}),now),'repairing (repair 2)');
});

test('the main page reads one row per live ticket, one figure per request and one status line per project',()=>{
  const outcome = (key:string,extra:Partial<OutcomeView>):OutcomeView => ({key,title:key,state:'queued',step:'',rounds:0,pipeline:[],repairs:[],...extra});
  const split = goal('s','ledger-lab',{state:'running',active:true,step:'#26: developer repairing (repair 1)',startedAt:before(90),
    tickets:[{label:'#19',url:'',title:''},{label:'#26',url:'',title:''}],
    outcomes:[outcome('a',{ticket:{label:'#19',url:'',title:''},state:'delivered',phase:'delivered',step:'Delivered'}),
      outcome('b',{ticket:{label:'#26',url:'',title:''},title:'Remove ambient timezone lookup',state:'running',phase:'repairing',step:'Developer repairing (repair 1)',rounds:1,since:before(12),
        tail:{role:'Developer',text:'Running rg -n -i \'quota|reset\' src/ledger_lab',at:before(0.1)}}),
      outcome('c',{ticket:{label:'#21',url:'',title:''},dependsOn:['b'],phase:'waits-for-ticket',step:'Waiting for #26'})]});
  const rows = liveRows(split);
  assert.equal(rows.length,1,'only the live ticket');
  assert.deepEqual([rows[0]!.ticket,rows[0]!.title,rows[0]!.role,rows[0]!.since],['#26','Remove ambient timezone lookup','Developer',before(12)]);
  assert.match(rows[0]!.tail!.text,/^Running rg -n/);
  const planning = liveRows(goal('p','ledger-lab',{state:'planning',active:true,step:'Orchestrator planning (turn 2)',since:before(1)}));
  assert.equal(planning[0]!.role,'Orchestrator');
  const verifying = liveRows(goal('v','testbed',{state:'running',active:true,step:'Verifier reviewing',outcomes:[outcome('o',{state:'running',phase:'running',step:'Verifier reviewing'})]}));
  assert.equal(verifying[0]!.role,'Verifier');
  assert.equal(figure(split,now),'1 of 3 delivered · 1 waiting for #26');
  // #677: a goal whose tickets all wait for a slot says so with the count.
  const queued = goal('q','ledger-lab',{state:'waiting',active:true,step:'Queued: machine limit',
    outcomes:['a','b','c'].map(key=>outcome(key,{state:'queued',phase:'not-started',step:'Queued: machine limit'}))});
  assert.equal(figure(queued,now),'0 of 3 delivered · 3 not started');
  assert.equal(figure(goal('d','x',{rounds:2,outcomes:[outcome('o',{state:'delivered',rounds:2})],endedAt:before(5)}),now),'after 2 repairs · 5 min ago');
  assert.equal(figure(goal('b','x',{state:'blocked',outcomes:[outcome('o',{state:'blocked',rounds:3})]}),now),'blocked after 3 repairs');
  assert.equal(figure(goal('q','x',{state:'question',actions:['reply']}),now),'waits for your answer');
  const view = {projects:[{id:'ledger-lab',name:'ledger-lab'},{id:'ledger-web',name:'ledger-web'}],
    running:[split],needsYou:[],drafts:[],history:[goal('h','ledger-lab',{startedAt:before(300),outcomes:[outcome('z',{ticket:{label:'#5',url:'',title:''},state:'delivered',phase:'delivered'})]})]};
  const blocks = projectBlocks(view,now);
  assert.deepEqual(blocks.map(block=>[block.id,block.mark,block.line]),[
    ['ledger-lab','LL','1 goal · 1 ticket in progress · 1 waiting · nothing needs you'],['ledger-web','LW','idle']]);
  const {tickets,requests} = projectTickets(view,'ledger-lab');
  assert.deepEqual(tickets.map(entry=>[entry.key,entry.deps,entry.request]),[['#19',[],'R2'],['#26',[],'R2'],['#21',['#26'],'R2'],['#5',[],'R1']]);
  assert.equal(requests.length,2);
});

test('a split request in its final review says so on its line',()=>{
  const outcome = (key:string,extra:Partial<OutcomeView>):OutcomeView => ({key,title:key,state:'running',step:'',rounds:0,pipeline:[],repairs:[],...extra});
  const reviewing = goal('f','ledger-lab',{state:'running',active:true,step:'#16: final review of the whole goal',finalReview:{state:'running',at:before(2)},
    outcomes:[outcome('a',{state:'delivered'}),outcome('b',{checked:true,step:'Final review of the whole goal'}),outcome('c',{checked:true})]});
  assert.equal(figure(reviewing,now),'3 of 3 checked · final review running');
  assert.equal(figure({...reviewing,finalReview:{state:'rejected',at:before(9),end:before(1),sendsBack:'#16'}},now),'final review rejected · #16 goes back');
});

test('a running split request\'s line names its phase: merging a ticket, or what its tickets wait for',()=>{
  const outcome = (key:string,extra:Partial<OutcomeView>):OutcomeView => ({key,title:key,state:'running',step:'',rounds:0,pipeline:[],repairs:[],...extra});
  const label = (id:string) => ({label:'#'+id,url:'',title:''});
  const merging = goal('m','ledger-lab',{state:'running',active:true,outcomes:[outcome('a',{state:'delivered',ticket:label('27')}),
    outcome('b',{ticket:label('16'),checked:true,pipeline:[{name:'Merging into main',state:'current'}]})]});
  assert.equal(figure(merging,now),'merging #16');
  const waiting = goal('w','ledger-lab',{state:'running',active:true,outcomes:[outcome('a',{state:'delivered',ticket:label('12')}),
    outcome('b',{ticket:label('13'),phase:'running'}),outcome('c',{state:'queued',phase:'waits-for-ticket',ticket:label('14'),dependsOn:['b']})]});
  assert.equal(figure(waiting,now),'1 of 3 delivered · 1 waiting for #13');
});

test('the project graph shows every ticket\'s latest state across requests and never a stale blocker',()=>{
  const link = (id:string,closed=false) => ({label:'#'+id,url:'https://github.com/example-owner/ledger-lab/issues/'+id,title:'',...(closed?{closed:true as const}:{})});
  const outcome = (key:string,id:string,state:OutcomeView['state'],extra:Partial<OutcomeView>={}):OutcomeView =>
    ({key,title:key,ticket:link(id,state==='delivered'),state,phase:state==='delivered'?'delivered':state==='blocked'?'blocked':'not-started',step:'',rounds:0,pipeline:[],repairs:[],...extra});
  // First request: #13 blocked, #16 and #12 never started because of it, #14 and #17 delivered.
  const old = goal('archived-first','ledger-lab',{state:'blocked',startedAt:before(900),outcomes:[outcome('decision','13','blocked'),outcome('reconciliation','14','delivered'),
    outcome('activities','16','held',{dependsOn:['decision'],waitsFor:['#13'],step:'Not started: waits for #13',headline:'Not started: waits for #13, which is blocked. Nothing is wrong with this ticket.'}),
    outcome('budgets','17','delivered'),outcome('map','12','held',{dependsOn:['decision','activities'],waitsFor:['#13'],step:'Not started: waits for #13',
      headline:'Not started: waits for #13, which is blocked. Nothing is wrong with this ticket.',next:'It starts when #13 is run again.'})]});
  // The next request delivers #13, #14 and #17. The last delivers #27 and #16 and names parent #12.
  const later = goal('archived-next','ledger-lab',{startedAt:before(600),outcomes:[outcome('decision','13','delivered'),outcome('accounting','14','delivered'),outcome('map','17','delivered')]});
  const last = goal('current','ledger-lab',{startedAt:before(120),parent:link('12'),title:'Deliver #27 and #16, then resolve parent #12',
    outcomes:[outcome('budget','27','delivered'),outcome('activities','16','delivered')]});
  const {tickets} = projectTickets({running:[],needsYou:[],history:[last,later,old]},'ledger-lab');
  const state = (label:string) => tickets.find(entry=>entry.key===label)!;
  assert.deepEqual(['#13','#14','#16','#17','#27'].map(label=>phaseOf(state(label).outcome)),['delivered','delivered','delivered','delivered','delivered'],'a later delivery supersedes an earlier stop');
  assert.equal(phaseOf(state('#12').outcome),'not-started','the parent has no delivery evidence of its own');
  assert.equal(state('#12').outcome.step,'Not run since #13 and #16 were delivered');
  assert.doesNotMatch(JSON.stringify(state('#12').outcome),/which is blocked|run again/,'no stale blocker');
  // Without the request that delivered #16 and resolved #12: #12 waits for #16 only, and #16 names #13 as delivered, not blocked.
  const without = projectTickets({running:[],needsYou:[],history:[later,old]},'ledger-lab').tickets;
  const stale = without.find(entry=>entry.key==='#12')!, sixteen = without.find(entry=>entry.key==='#16')!;
  assert.equal(phaseOf(stale.outcome),'not-started');
  assert.equal(stale.outcome.step,'Not started: waits for #16');
  assert.deepEqual(stale.waitsFor,['#16']);
  assert.equal(sixteen.outcome.step,'Not run since #13 was delivered');
  assert.doesNotMatch(JSON.stringify([stale.outcome,sixteen.outcome]),/which is blocked|starts when #13 is run again/);
});

test('a team ticket shows each live contributor on its own sub-row with its own worker line',()=>{
  const lead:OutcomeView = {key:'a',title:'Parse Feed dates',state:'running',phase:'running',step:'Developer working',rounds:0,pipeline:[],repairs:[],
    ticket:{label:'#24',url:'',title:''},tail:{role:'Developer',text:'integrating slices',at:before(0.1)},
    team:[{name:'developer-tests',tail:{role:'Developer',text:'Running pytest tests/test_feed.py',at:before(0.2)}},{name:'developer-docs'}]};
  const rows = liveRows(goal('t','ledger-lab',{state:'running',active:true,step:'Developer working',outcomes:[lead]}));
  assert.deepEqual(rows.map(row=>[row.title,row.sub??false,row.tail?.text]),
    [['Parse Feed dates',false,'integrating slices'],['↳ developer-tests',true,'Running pytest tests/test_feed.py'],['↳ developer-docs',true,undefined]]);
});

test('694 an unknown goal shows its own status and reason, not its single ticket',()=>{
  const outcome={key:'outcome',title:'Work',state:'queued',step:'Queued',rounds:0,pipeline:[]} as unknown as OutcomeView;
  const goal={id:'g',state:'unknown',step:'Status unavailable',reason:'Temporal at 127.0.0.1:7233 is unreachable.',pipeline:[],outcomes:[outcome]} as unknown as GoalView;
  const item=ticketStatusItem(goal);
  assert.equal(item,goal);
  assert.equal(goalStatus(goal).stepStatus,'Status unavailable');
  const notes=pipelineLanes(item).flatMap(group=>group.steps).map(step=>step.note);
  assert.ok(notes.includes('Temporal at 127.0.0.1:7233 is unreachable.'),JSON.stringify(notes));
  // A goal that is merely starting still shows its single ticket.
  assert.equal(ticketStatusItem({...goal,step:'Starting',reason:undefined} as unknown as GoalView),outcome);
});

// #979: work in progress is one list with one row per running goal. The portal walk (#974) asks, per running goal: which
// ticket, which step, which agent, for how long; this checks the page model answers each, plus the goal's spend so far.
test('work in progress has one row per running goal with its stage, who works on it, time in stage and spend',()=>{
  const snapshot = structuredClone(fixtureStates(now).busy!);
  const spent = (usd:number,extra={}) => ({tokens:usd*100_000,input:0,output:0,cached:0,cacheCreation:0,unknown:0,unreported:0,inFlight:0,usd,
    unknownCost:0,unpriced:0,unpricedModels:[],usageStatus:'complete' as const,costStatus:'complete' as const,...extra});
  const byId = new Map(snapshot.running.map(goal=>[goal.id,goal]));
  byId.get('r1')!.spend = spent(0.42);
  byId.get('r2')!.spend = spent(1.5,{costStatus:'partly unknown'});
  byId.get('r1')!.workers = [{id:'w',role:'developer',cli:'claude',model:'claude-haiku-5-5'}];
  const board = nowBoard(snapshot,projectBlocks(snapshot,now),new Map(),now);
  const rows = board.find(section=>section.id==='running')!.rows;
  assert.equal(board.find(section=>section.id==='running')!.label,'Work in progress');
  assert.deepEqual(rows.map(row=>row.id).sort(),['m1','p1','r1','r2','w1'],'one row per running goal, keyed by the goal');
  const row = (id:string) => {
    const {ticket,currentStep,who,since,spend} = rows.find(item=>item.id===id)!;
    return {ticket,stage:currentStep,who,since,spend};
  };
  const at = (minutes:number) => new Date(now-minutes*60_000).toISOString();
  assert.deepEqual(row('r1'),{ticket:'#8',stage:'Developer working',who:'Developer · claude-haiku-5-5',since:at(5.5),spend:'$0.42'});
  assert.deepEqual(row('r2'),{ticket:'#17',stage:'Developer repairing (repair 1)',who:'Developer',since:at(3.8),spend:'≥ $1.50'});
  // m1 has several tickets and one live: the row names the goal, the ticket goes with its stage (#974).
  assert.deepEqual(row('m1'),{ticket:'Goal',stage:'#21 Check 2 of 3 running',who:'#21 Runner',since:at(1.2),spend:'None recorded'});
  assert.equal(row('w1').who,'Nobody: it waits');
  // `crucible status` says the same words, so a chat can tell the owner what the page says (portal fault 425).
  const lines = pageLines(snapshot,now), waits = rows.find(item=>item.id==='w1')!;
  assert.deepEqual(lines.r1,[{ticket:'#8',step:'Developer working',who:'Developer · claude-haiku-5-5',since:at(5.5)}]);
  assert.deepEqual([lines.w1![0]!.step,lines.w1![0]!.who,lines.w1![0]!.since],[waits.currentStep,waits.who,waits.since]);
  const [asked] = board.find(section=>section.id==='needs')!.rows;
  assert.ok(asked?.wants&&lines[asked.goal!.id]!.some(line=>line.who==='You'&&line.waitsFor===asked.wants&&line.since===asked.updated));
  assert.match(row('w1').stage??'',/^Waiting for provider limit, resumes/);
  assert.equal(row('p1').who,'Orchestrator');
  assert.equal(spendShort(spent(0,{costStatus:'unknown',usageStatus:'unknown'})),'Unknown');
  assert.equal(spendShort(spent(0.001)),'<$0.01','less than a cent is not shown as nothing (#1325)');
  assert.equal(spendShort(spent(0.3,{costStatus:'unknown'})),'30,000 tokens');
  // A goal with two live tickets is still one row: each ticket's stage and who, the first one's time.
  const split = structuredClone(fixtureStates(now)['phone-run']!);
  const [wip] = nowBoard(split,projectBlocks(split,now),new Map(),now).find(section=>section.id==='running')!.rows;
  assert.equal(nowBoard(split,projectBlocks(split,now),new Map(),now).find(section=>section.id==='running')!.rows.length,1);
  assert.deepEqual([wip!.id,wip!.ticket,wip!.currentStep,wip!.who],
    ['phone-run','Goal','#101 Fast check (clean checkout) running · #102 Verifier reviewing','#101 Runner · #102 Verifier']);
  assert.equal(wip!.outcome,undefined,'the row opens the whole goal');
});

test('while all work stands still, an open ticket says the same as its row, and its clock is stopped',()=>{
  const goal = structuredClone(fixtureStates(now).busy!).running.find(item=>item.id==='r1')!, outcome = goal.outcomes[0]!, status = outcomeStatus(outcome);
  const since = new Date(Date.parse(outcome.pipeline.find(step=>step.state==='current')!.at!)+60_000).toISOString();
  const value = lastKnown(outcome,status);
  assert.deepEqual([value.currentText,value.label,value.tone],['Last known: '+status.currentText,'Waiting','waiting']);
  const lanes = pipelineLanes(outcome), still = stillLanes(lanes,since).flatMap(lane=>lane.steps), step = still.find(item=>item.current)!;
  assert.deepEqual([step.marker,step.currentStatus,stepDuration(step,now),stepDuration(step,now+3600_000)],['waiting',undefined,'1 min','1 min']);
  assert.ok(!still.some(item=>item.marker==='running'));
  assert.ok(lanes.flatMap(lane=>lane.steps).some(item=>item.marker==='running'),'the snapshot itself is left as it was');
  // What waits, or ended, reads as before.
  const done = {...outcome,state:'delivered'}, delivered = outcomeStatus(done as never);
  assert.equal(lastKnown(done,delivered),delivered);
});

test('while all work stands still, no row claims that somebody works, and rows that wait or are paused stay as they are',()=>{
  const snapshot = structuredClone(fixtureStates(now).busy!);
  const rows = (view:DashboardView&{standstill?:boolean}) => new Map(nowBoard(view,projectBlocks(view,now),new Map(),now).find(section=>section.id==='running')!.rows
    .map(row=>[row.id,[row.currentStep,row.who,row.chip.label,row.chip.tone]]));
  const before = rows(snapshot), still = rows({...snapshot,standstill:true});
  assert.deepEqual(still.get('r1'),['Last known: Developer working','Nobody: work stands still','Waiting','waiting']);
  assert.deepEqual(still.get('m1'),['Last known: #21 Check 2 of 3 running','Nobody: work stands still','Waiting','waiting']);
  assert.deepEqual(still.get('p1')!.slice(1),['Nobody: work stands still','Waiting','waiting']);
  assert.deepEqual(still.get('w1'),before.get('w1'));
  assert.deepEqual(rows({...snapshot,standstill:false}),before);
  const paused = structuredClone(snapshot), goal = paused.running.find(item=>item.id==='r1')!;
  Object.assign(goal,{state:'waiting',step:'Paused',paused:true,actions:['resume','cancel']});
  Object.assign(goal.outcomes[0]!,{state:'waiting',step:'Paused',paused:true,phase:'paused'});
  assert.deepEqual(rows({...paused,standstill:true}).get('r1'),rows(paused).get('r1'));
  assert.equal(rows(paused).get('r1')![2],'Paused');
});

// The portal walk (#974) found a multi-ticket goal titled by one of its tickets on Now, and a settled plan waiting on
// another goal shown only under Drafts.
test('a multi-ticket goal\'s work-in-progress row carries the goal\'s title, with each live ticket in its stage',()=>{
  const split = structuredClone(fixtureStates(now)['phone-run']!);
  const wip = (view:DashboardView) => nowBoard(view,projectBlocks(view,now),new Map(),now).find(section=>section.id==='running')!.rows;
  assert.deepEqual(wip(split).map(row=>[row.ticket,row.title]),[['Goal','Prepare the reporting repository']]);
  // With one live ticket left the row still names the goal; the ticket stays in the stage column.
  const goal = split.running.find(item=>item.id==='phone-run')!;
  goal.outcomes[1] = {...goal.outcomes[0]!,...goal.outcomes[2]!};
  const [row] = wip(split);
  assert.deepEqual([row!.ticket,row!.title],['Goal','Prepare the reporting repository']);
  assert.match(row!.currentStep??'',/^#101 /);
});

test('a status pill holds one short stage; the stages of several tickets, or a long one, stand under the title',()=>{
  const snapshot = structuredClone(fixtureStates(now).busy!), goal = snapshot.running.find(item=>item.id==='m1')!;
  const row = () => nowBoard(snapshot,projectBlocks(snapshot,now),new Map(),now).find(section=>section.id==='running')!.rows.find(item=>item.id==='m1')!;
  const seen = () => {const {pill,stages} = row();return {pill,stages};};
  assert.deepEqual(seen(),{pill:'Running',stages:['#21 Check 2 of 3 running']});
  const long = "Waiting for the owner's capture of the Registry dataset (run rates-tool capture on the owner's machine)";
  goal.outcomes[2] = {...goal.outcomes[1]!,key:'report',ticket:goal.outcomes[2]!.ticket!,state:'waiting',phase:'external-wait',step:long};
  const several = seen();
  assert.equal(several.pill,row().chip.label);
  assert.deepEqual([...several.stages!].sort(),['#21 Check 2 of 3 running','#22 '+long]);
  goal.outcomes.splice(1,1);
  assert.deepEqual(seen(),{pill:'Waiting',stages:['#22 '+long]});
  for (const {pill} of nowBoard(snapshot,projectBlocks(snapshot,now),new Map(),now).flatMap(section=>section.rows)) assert.ok((pill??'').length<=PILL,pill);
});

test('a settled plan waiting on another goal to land shows under Up next with the goal it waits for',()=>{
  const view = structuredClone(fixtureStates(now)['phone-run']!);
  const base = view.running.find(item=>item.id==='phone-run')!;
  view.drafts.push({...base,id:'both',title:'Add both parts',state:'waiting',draft:true,active:false,needsYou:false,outcomes:[],tickets:[],
    step:'Plan settled; waiting on goal phone-run to land',waitsForGoal:'phone-run',actions:['cancel'],since:new Date(now-60_000).toISOString()} as GoalView);
  const board = nowBoard(view,projectBlocks(view,now),new Map(),now);
  const queued = board.find(section=>section.id==='queued')!;
  const row = queued.rows.find(item=>item.goal?.id==='both');
  assert.ok(row,JSON.stringify(queued.rows.map(item=>item.id)));
  assert.deepEqual([row.ticket,row.title,row.chip.label,row.currentStep],
    ['Goal','Add both parts','Queued','Plan settled; waiting for goal Prepare the reporting repository to land']);
  assert.equal(board.find(section=>section.id==='needs')!.rows.some(item=>item.goal?.id==='both'),false);
});

test('a ticket listed under Needs you stays out of its goal\'s work-in-progress row',()=>{
  const snapshot = fixtureStates(now)['split-partly']!;
  const board = nowBoard(snapshot,projectBlocks(snapshot,now),new Map(),now);
  const title = 'Validated dataset from the owner capture';
  const held = board.find(section=>section.id==='needs')!.rows.find(row=>row.title===title)!;
  assert.ok(held,'the held ticket is under Needs you');
  const wip = board.find(section=>section.id==='running')!.rows.filter(row=>row.goal?.id===held.goal!.id);
  assert.ok(wip.every(row=>!/owner's capture|Validated dataset/.test([row.title,row.currentStep].join(' '))),JSON.stringify(wip.map(row=>row.currentStep)));
});

test('running work keeps its row and its place when a later goal delivered the same ticket (portal fault 149)',()=>{
  const view = structuredClone(fixtureStates(now)['phone-run']!), open = view.running.find(goal=>goal.id==='phone-run')!;
  const outcome = open.outcomes[0]!, twin = structuredClone(open);
  Object.assign(twin,{id:'twin',active:false,needsYou:false,state:'delivered',result:'delivered',startedAt:new Date(now-60_000).toISOString(),endedAt:new Date(now-30_000).toISOString()});
  twin.outcomes = [{...outcome,state:'delivered',step:'Delivered',deliveredAt:twin.endedAt!}];
  const line = projectBlocks(view,now)[0]!.line;
  view.history = [twin,...view.history];
  assert.ok(outcome.ticket?.url,'the fixture has a ticket');
  const board = nowBoard(view,projectBlocks(view,now),new Map(),now), ids = (section:string) => board.find(item=>item.id===section)!.rows.map(row=>row.goal?.id);
  assert.ok(ids('running').includes('phone-run'));
  assert.ok(!ids('running').includes('twin'));
  assert.equal(projectBlocks(view,now)[0]!.line,line,'the counts stay');
  const entry = projectTickets(view,open.project).tickets.find(item=>item.outcome.ticket?.url===outcome.ticket!.url)!;
  assert.equal(entry.goal!.id,'phone-run','the graph shows the run at work');
});

test('since you last looked lists every result, also No change and cancelled ones (portal fault 202)',async()=>{
  const {sinceLastLooked} = await import('../tools/dashboard/view.js');
  const view = {...structuredClone(fixtureStates(now).blocked!),at:new Date(now).toISOString()}, base = view.history.find(goal=>goal.result==='delivered')!;
  const ended = (id:string,change:Partial<GoalView>) => ({...structuredClone(base),id,title:id,endedAt:new Date(now-60_000).toISOString(),...change});
  view.history = [ended('same',{step:'Already satisfied'}),ended('off',{result:'cancelled',state:'stopped',step:'Cancelled'}),ended('done',{})];
  view.running = [];view.needsYou = [];
  const feed = sinceLastLooked(view,new Date(now-3_600_000).toISOString(),projectBlocks(view,now));
  assert.deepEqual(feed.items.filter(item=>!item.row).map(item=>[item.goal,item.kind]).sort(),[['done','delivered'],['off','cancelled'],['same','unchanged']]);
  assert.deepEqual([feed.counts.delivered,feed.counts.unchanged,feed.counts.cancelled],[1,1,1]);
});

test('since you last looked lists deliveries, failures and owner-authority decisions after this browser last looked (#980)',async()=>{
  const {sinceLastLooked}=await import('../tools/dashboard/view.js');
  const start=Date.UTC(2026,0,15,12),at=(minutes:number)=>new Date(start-minutes*60_000).toISOString();
  const view={...structuredClone(fixtureStates(start).blocked!),at:at(0)};
  const row=(id:number,minutes:number,extra:Record<string,unknown>)=>({id,time:at(minutes),superagent:'lookout',event:null,action:'superagent answer',
    decision:null,reason:null,result:'handled',...extra});
  view.superagent={detectorHeartbeat:null,registrations:[],schedules:[],events:[],log:[
    row(5,10,{action:'act as owner',authority:'owner',result:'ok',decision:'crucible pause h1'}),
    row(4,20,{action:'claim',authority:'owner',result:'ok'}),
    row(3,30,{authority:'owner',result:'requested',decision:'As owner',goal:'b1'}),
    row(2,40,{action:'answer',decision:'Use JSON',goal:'b1',result:'handled'}),
    row(1,300,{authority:'owner',decision:'Integrate',goal:'h3'})],
  // A decision the log window no longer holds still arrives with the goal's answers.
  answers:[row(6,45,{authority:'owner',decision:'Run Developer again',goal:'b1',outcome:'outcome'})]};
  const blocks=projectBlocks(view,start);
  const feed=sinceLastLooked(view,at(120),blocks);
  assert.equal(feed.first,false);
  assert.equal(feed.since,at(120));
  assert.deepEqual(feed.items.map((item:{kind:string;title:string})=>[item.kind,item.title]),[
    ['decided','crucible pause h1'],
    ['decided','Add --format json to the report'],
    ['yours','Add --format json to the report'], // it still waits for the owner, so it is not called failed
    ['delivered','Add --quiet option to suppress skipped-row warnings'],
  ]);
  const decided=feed.items[1]!;
  assert.equal(decided.superagent,'lookout');
  assert.equal(decided.text,'Run Developer again');
  assert.equal(decided.goal,'b1');
  assert.equal(feed.items[2]!.goal,'b1');
  assert.deepEqual(feed.counts,{delivered:1,unchanged:0,cancelled:0,ended:0,failed:0,yours:1,said:0,decided:2});
  // Portal faults 126, 137 and 171: what the owner said is no decision for them, a refused command decided nothing, and each row names its request.
  view.superagent.log.unshift(row(9,1,{authority:'owner',action:'submit',result:'refused'}),row(8,2,{authority:'owner',event:'e1',decision:'Start delivery of the settled plan.',
    reason:'The owner said: start the delivery as planned.'}),row(7,3,{authority:'owner',action:'discard',goal:'gone',result:'ok',decision:'Discarded “Add modulo” before it started. Nothing was built.'}));
  view.superagent.events=[{event:{id:'e1',goal:'b1'}} as never];
  const passed=sinceLastLooked(view,at(5),blocks);
  assert.deepEqual(passed.items.map((item:{kind:string;title:string})=>[item.kind,item.title]),[['said','Add --format json to the report'],
    ['cancelled','Discarded “Add modulo” before it started. Nothing was built.']]);
  assert.equal(passed.items[1]!.said,true);
  view.superagent.log.splice(0,3);
  // Portal fault 305: a cancel that the owner gave in the chat counts at once, and as one act also when the request itself has ended.
  view.superagent.log.unshift(row(9,2,{authority:'owner',action:'cancel',goal:'b1',result:'ok',decision:'Cancelled “Add --format json to the report”.'}));
  const said=()=>{const {items,counts}=sinceLastLooked(view,at(5),blocks);return [items.map((item:{kind:string;said?:boolean})=>[item.kind,item.said]),counts.said,counts.cancelled];};
  assert.deepEqual(said(),[[['cancelled',true]],0,1]);
  const {needsYou,history}=view,ended=[...needsYou,...view.running].find(item=>item.id==='b1')!;
  view.needsYou=needsYou.filter(item=>item!==ended);view.history=[{...ended,state:'stopped',result:'cancelled',endedAt:at(1)},...history];
  assert.deepEqual(said(),[[['cancelled',true]],0,1]);
  // A reason of its own makes it the superagent's decision, still in one line.
  for(const reason of ['Nobody needs it any more.','The owner said nothing about this, so I chose to stop it.']){
    view.superagent.log[0]!.reason=reason;
    assert.deepEqual(said(),[[['cancelled',false]],0,1],reason);
  }
  view.superagent.log[0]!.reason='The owner said: cancel it.';
  assert.deepEqual(said(),[[['cancelled',true]],0,1]);
  view.superagent.log.shift();
  assert.deepEqual(said(),[[['cancelled',undefined]],0,1],'cancelled in a terminal');
  Object.assign(view,{needsYou,history});
  // A first look from this browser reads the last 24 hours; the newest look shows nothing new.
  const first=sinceLastLooked(view,undefined,blocks);
  assert.equal(first.first,true);
  assert.equal(first.counts.delivered,3);
  assert.deepEqual(sinceLastLooked(view,view.at,blocks).items,[]);
  // Planning that failed stands right above this list, so the list cannot say that nothing failed.
  const planning={...view,needsYou:[...view.needsYou,goal('p','ledger-lab',{state:'question',step:'Planning failed',since:at(5),outcomes:[]})]};
  assert.deepEqual(sinceLastLooked(planning,at(8),[...blocks,{id:'ledger-lab'}]).items.map((item:{kind:string;text:string})=>[item.kind,item.text]),[['failed','Planning failed']]);
  // A project the page hides (?project=) leaves its goals out.
  assert.deepEqual(sinceLastLooked(view,at(120),[]).items.map((item:{kind:string})=>item.kind),['decided']);
});

test('Needs you says no chat is connected only when superagent state was read',async ()=>{
  const {answerWhere,needChats,terminalWay} = await import('../tools/dashboard/view.js');
  const h = (_tag:string,attrs:Record<string,string>,...children:unknown[]) => ({chat:attrs['data-chat'],
    text:children.map(child=>typeof child==='string'?child:(child as {text:string}).text).join('')});
  const code = (_tag:string,_attrs:unknown,text:string) => ({text});
  const build = (tag:string,attrs:any,...children:unknown[]) => tag==='code'?code(tag,attrs,children[0] as string):h(tag,attrs,...children);
  const unread = {needsYou:[{need:{kind:'question'}}]} as unknown as DashboardView, none = {needsYou:[{need:{kind:'question',chats:[]}}]} as unknown as DashboardView;
  assert.equal(needChats(unread),undefined);
  assert.deepEqual(answerWhere(build,needChats(unread)),{chat:'unknown',text:'Answer in your superagent chat.'});
  assert.deepEqual(needChats(none),[]);
  assert.match((answerWhere(build,needChats(none)) as {text:string}).text,/^No superagent chat connected\. Connect one from your chat with crucible superagent connect/);
  // One failed message does not disconnect a chat: the page still names it.
  assert.equal((answerWhere(build,[{superagent:'scout',tool:'claude',session:'scout-chat',unreachable:true}]) as {text:string}).text,
    'Answer in your superagent chat: Claude chat “scout-chat”. Crucible’s last message did not reach it, so write to it yourself.');
  // A paused chat still holds the question: its name stays, with the command after which it takes the answer.
  const said = (...chats:object[]) => (answerWhere(build,chats) as {text:string}).text;
  const paused = {superagent:'scout',tool:'claude',session:'scout-chat',paused:true};
  assert.equal(said(paused),'Answer in your superagent chat: Claude chat “scout-chat”. scout is paused, so it only takes your answer after crucible superagent resume scout.');
  assert.equal(said({...paused,paused:'all'},{...paused,superagent:'helper',session:'helper-chat',paused:'all'}),
    'Answer in your superagent chat: Claude chat “scout-chat” or Claude chat “helper-chat”. Crucible is paused, so your answer is only taken after crucible resume.');
  // Portal fault 84: a chat without owner authority cannot pass on a ruling in the owner's own words.
  const bound = {superagent:'scout',tool:'claude',session:'scout-chat',offeredOnly:'shop'};
  assert.equal(said(bound),'Answer in your superagent chat: Claude chat “scout-chat”. It may only choose one of the answers listed here. '+
    'To let it take an answer in your own words, first run this in your own terminal: crucible superagent permissions scout --grant owner --project shop.');
  assert.doesNotMatch(said(bound,{...bound,superagent:'helper',session:'helper-chat',offeredOnly:undefined}),/only choose/);
  assert.match((answerWhere(build,[],['service','side','service']) as {text:string}).text,/^No superagent chat connected for service or side\. Connect one/);
  assert.deepEqual(answerWhere(build,[],['service'],true),{chat:'none',text:'No superagent chat connected for service.'});
  // Then the command does the main way on. A way that needs words or a button of the page has none.
  const terminal = (chats:unknown,...options:object[]) => (terminalWay((_tag,_attrs,...children)=>children.map(child=>child as string).join(''),chats,'g1',options) as string|null);
  const again = {action:'retry',label:'Run again',outcome:'outcome'}, dismiss = {action:'dismiss',label:'Dismiss'};
  assert.match(terminal([],dismiss,again)!,/terminal on the computer that runs Crucible\. Run again: crucible retry --intake g1 outcome$/);
  assert.match(terminal([],{action:'recheck',label:'Re-check'})!,/crucible recheck --intake g1$/);
  assert.equal(terminal([],dismiss,{...again,outcome:undefined}),null);
  assert.equal(terminal(undefined,again),null,'unread state is no missing chat');
  assert.equal(terminal([{session:'scout-chat'}],again),null);
});

test('rows of projects with different superagent chats each say where they are answered (#1123)',async ()=>{
  const {answerPlaces} = await import('../tools/dashboard/view.js');
  const row = (projectName:string,...sessions:string[]) => ({projectName,goal:{need:{kind:'question',chats:sessions.map(session=>({tool:'claude',session}))}}});
  const chats = (session:string) => [{tool:'claude',session}];
  const paused = {projectName:'tool',goal:{}}, unread = {projectName:'tool',goal:{need:{kind:'question'}}};
  assert.deepEqual(answerPlaces([row('day','scout'),row('service')]),
    {rows:[{chats:chats('scout'),projects:['day']},{chats:[],projects:['service']}]});
  // One chat for them all, or none for any of them, is said once. A row that asks nothing does not count.
  assert.deepEqual(answerPlaces([row('day','scout'),row('side','scout'),paused]),{shared:{chats:chats('scout'),projects:['day','side']},rows:[]});
  assert.deepEqual(answerPlaces([row('service'),row('side')]),{shared:{chats:[],projects:['service','side']},rows:[]});
  assert.deepEqual(answerPlaces([unread]),{shared:{chats:undefined,projects:[]},rows:[]});
  assert.deepEqual(answerPlaces([]),{rows:[]});
  // A sign-in is settled at the computer: it sends nobody to a chat, and raises no alarm about one.
  const signIn = {projectName:'day',goal:{id:'g',needsYou:true,needs:[{kind:'external-wait',id:'sign-in:codex',attention:true,noAnswer:true,summary:'Codex is signed out.',suggestions:[]}]}};
  assert.equal(answerPlaces([signIn]).shared,undefined);
  assert.deepEqual(answerPlaces([signIn,row('day','scout')]).shared,{chats:chats('scout'),projects:['day']});
  assert.equal(ownerWaits({needsYou:[signIn.goal]} as never),false);
});

test('the Fit view of an upright phone uses as many columns as show the project largest (#1234)',()=>{
  const graph = () => graphOf(Array.from({length:12},(_,index)=>request('s'+index,[dotOf(String(900+index),'running')])));
  const tall = graph(), whole = graph(), stage = {...PHONE,height:500}, fit = graphLayout(whole,{...stage,whole:true});
  graphLayout(tall,stage);
  assert.equal(new Set(tall.blocks.map(block=>block.x)).size,1);
  assert.ok(new Set(whole.blocks.map(block=>block.x)).size>1);
  assert.ok(fit.height*fit.scale.all<=stage.height&&fit.width*fit.scale.all<=stage.width);
});

test('a work item with a request in planning is listed once on Now, and one without a request has no empty step (#1234)',()=>{
  const snapshot = structuredClone(fixtureStates(now).question!);
  const goal = [...snapshot.needsYou,...snapshot.running].find(item=>!item.outcomes.length&&item.needsYou)!;
  const issue = (id:number)=>({identity:'item-'+id,label:'AB#'+id,url:'https://dev.azure.com/example/items/'+id,title:'Item '+id,dependencies:[]});
  const {dependencies:_,...link} = issue(7);
  goal.tickets = [{...link,requested:true}];
  const board = nowBoard(snapshot,projectBlocks(snapshot,now),new Map([[goal.project,{issues:[issue(7),issue(8)]}]]),now);
  const rows = (id:string)=>board.find(section=>section.id===id)!.rows;
  assert.ok(rows('needs').some(row=>row.goal?.id===goal.id));
  const queued = rows('queued').filter(row=>row.id.startsWith('tracker/'));
  assert.deepEqual(queued.map(row=>[row.ticket,row.role]),[['AB#8','']]);
});

test('a list caption names today and yesterday, and gives the date of an earlier day (#1234)',()=>{
  const now = new Date(2026,11,26,9,0).getTime();
  assert.deepEqual([new Date(2026,11,26,0,5),new Date(2026,11,25,23,55),new Date(2026,11,9,12),new Date(2025,11,31,12)].map(day=>dayName(day.toISOString(),now)),
    ['Today','Yesterday','9 December','31 December 2025']);
  assert.equal(dayName(undefined,now),'No date');
});

test('a recent decision says what, on which question, by whom and why, and never guesses a question (#1234)',()=>{
  const row={id:1,time:'2026-12-26T07:00:00.000Z',superagent:'lookout',event:'e',action:'answer',decision:'Use JSON.',reason:'The API reads JSON.',result:'handled',goal:'g'} as SuperagentAction;
  const events=[{event:{id:'e',goal:'g',project:'p',reason:'A ticket needs an owner decision.'}}] as unknown as NonNullable<Parameters<typeof decisionStory>[1]>['events'];
  const goal=(extra:object)=>({history:[{id:'g',project:'p',title:'Reports',outcomes:[],...extra}]}) as unknown as DashboardView;
  const lines=(...args:Parameters<typeof decisionStory>)=>Object.fromEntries(decisionStory(...args).lines);
  const talk=(...answers:string[])=>goal({conversation:answers.flatMap(text=>[{role:'assistant',text:'JSON or CSV?'},{role:'user',text}])});
  assert.deepEqual(lines(row,{events,view:talk('Use JSON.')}),{'What was decided':'Use JSON.','The question':'JSON or CSV?',
    'Decided by':'Your superagent lookout',Why:'The API reads JSON.','How it ended':'Done.'});
  // Other words, the same words twice, or a ticket's answer: the question is not known, so what the event says stands there.
  for(const [entry,view] of [[row,talk('Use JSON. And blue.')],[row,talk('Use JSON.','Use JSON.')],[{...row,outcome:'a'},talk('Use JSON.')],[row,goal({})]] as const){
    const said=lines(entry,{events,view});
    assert.deepEqual([said['The question'],said['What it was about']],[undefined,'A ticket needs an owner decision.']);
  }
  assert.deepEqual([decisionStory(row,{events,view:goal({})}).about,decisionStory(row).about],['Reports · p','']);
  // The row that a command under owner authority leaves.
  for(const [reason,about] of [['Project shop','shop'],['Project (all projects)','(all projects)'],['Projects a, b','a, b']] as const){
    const command=decisionStory({...row,event:null,goal:undefined,action:'cancel',decision:'As owner',reason,result:'requested',authority:'owner'});
    assert.deepEqual([command.title,command.about,command.href],['Asked to cancel work',about,undefined]);
    assert.deepEqual(command.lines,[['Decided by','Your superagent lookout, with your authority'],['How it ended','It was asked for. This entry does not hold how it ended.']]);
  }
  // The owner decided: the superagent's reason opens with their words, or the answer carries their decisions (portal fault 51).
  for(const reason of ['Owner replied proceed in the scout chat','The owner said: "Use JSON."'])
    assert.equal(lines({...row,reason})['Decided by'],'You. Your superagent lookout passed it on.');
  assert.equal(lines({...row,decision:"The owner's own decisions for this round, relayed by superagent lookout:\n\nQ1: JSON"})['Decided by'],'You. Your superagent lookout passed it on.');
  for(const reason of ['The owner did not reply, so the default stands.','The owner asked for JSON in the request.'])
    assert.equal(lines({...row,reason})['Decided by'],'Your superagent lookout');
  // A claim's name is not a reason (portal fault 50).
  assert.equal(lines({...row,action:'release claim',reason:'lookout'}).Why,undefined);
  const refused=decisionStory({...row,action:'superagent claim',decision:null,reason:'Missing permission.',result:'refused'});
  assert.equal(refused.title,'Tried to take an event on');
  assert.equal(Object.fromEntries(refused.lines)['What went wrong'],'Missing permission.');
});

test('every command that changes something has its own words among the recent decisions (#1234)',()=>{
  const row={id:1,time:'2026-12-26T07:00:00.000Z',superagent:'lookout',event:null,decision:null,reason:null,result:'ok'};
  // Reads, and work on this computer that only the owner's terminal does.
  const plain=/^(status|(--)?version|whatsnew|config|contract check|conversation|tray|uninstall|(setup|env|remote-run|watch) .*|schedule list|superagent (brief|log|list|heartbeat|install|limits|reset-session|remove))$/;
  for(const action of Object.keys(commandAuthority).filter(name=>!plain.test(name)))
    assert.doesNotMatch(decisionStory({...row,action}).title,/^Ran the command “/,action);
  assert.equal(decisionStory({...row,action:'uninstall'}).title,'Ran the command “uninstall”');
  // A Council is logged with its step (#1311).
  assert.deepEqual(['on','off','invite','next','end'].map(step=>decisionStory({...row,action:'superagent council '+step}).title),
    ['Turned Council on','Turned Council off','Invited guests to a Council','Moved a Council discussion on','Ended a Council']);
});

test('a schedule runs at a time in words on the reader\u2019s clock, also when that is another day there (#1321)',()=>{
  const zone = process.env.TZ, say = (at:string,...rest:Parameters<typeof scheduleTime>) => {process.env.TZ=at;return scheduleTime(...rest);};
  try {
    assert.equal(say('Europe/Madrid','0 9 * * *','2026-12-29T09:00:00Z'),'Every day at 10:00');
    assert.equal(say('Europe/Madrid','0 9 * * *','2026-07-29T09:00:00Z'),'Every day at 11:00','summer time');
    assert.equal(say('UTC','30 7 * * 1-5','2026-12-29T07:30:00Z'),'Every weekday at 07:30');
    assert.equal(say('Europe/Madrid','30 23 * * 1,7','2026-12-28T23:30:00Z'),'Every Monday and Tuesday at 00:30');
    assert.equal(say('America/New_York','0 2 * * 0','2027-01-03T02:00:00Z'),'Every Saturday at 21:00');
    assert.equal(say('UTC','*/15 * * * *','2026-12-28T07:15:00Z'),'Every 15 minutes');
    assert.equal(say('UTC','*/45 * * * *'),'On the cron line */45 * * * * (UTC)','it runs at :00 and :45');
    assert.equal(say('UTC','0 9 1 * *','2027-01-01T09:00:00Z'),'On the cron line 0 9 1 * * (UTC)');
  } finally {if (zone===undefined) delete process.env.TZ;else process.env.TZ=zone;}
});

test('a goal at work names on Now which of its tickets needs you, as its own page does (#1321)',()=>{
  const snapshot = fixtureStates()['split-graph']!;
  const asking = (view:typeof snapshot) => {
    const row = nowBoard(view,projectBlocks(view)).find(({id})=>id==='running')!.rows.find(item=>item.goal?.id==='g7')!;
    return (row as {stages?:string[]}).stages?.filter(line=>/needs you/.test(line));
  };
  assert.deepEqual(asking(snapshot),['#43 needs you']);
  const answered = structuredClone(snapshot);
  for (const goal of [...answered.running,...answered.needsYou]) for (const need of goal.needs??[]) need.answered = true;
  assert.deepEqual(asking(answered),[],'an answer is on its way');
});

test('a listener says only what it hears and how it stands (#1234)',()=>{
  const what=(entry:object)=>listenerStory({name:'ear',method:'superagent',superagent:{tool:'codex'},reach:{state:'listening'},...entry} as unknown as Parameters<typeof listenerStory>[0])[0]![1];
  assert.equal(what({events:['needs-owner','stalled','banner','goal-ended']}),'Passes questions, warnings and finished work from Crucible to your superagent ear (Codex).');
  assert.equal(what({events:['banner','scheduled'],project:'shop'}),'Passes reminders from Crucible to your superagent ear (Codex).');
  const say=(entry:object)=>Object.fromEntries(listenerStory({name:'ear',events:['needs-owner','stalled','banner','idle'],method:'superagent',paused:false,...entry} as unknown as Parameters<typeof listenerStory>[0]));
  assert.match(say({reach:{state:'listening'}})['Listens to']!,/^All projects\. It gets a message when a ticket needs a decision or stands still, or when Crucible has a warning, or when Crucible has no work left\.$/);
  // A warning belongs to no project, so a listener for one project never gets it.
  assert.equal(say({project:'shop',reach:{state:'listening'}})['Listens to'],'Everything in shop. It gets a message when a ticket needs a decision or stands still.');
  assert.equal(say({method:'command',reach:{state:'registered'}}).Now,'Crucible runs it as soon as something happens.');
  assert.match(say({method:'webhook',reach:{state:'registered'}}).Now!,/gets no messages/);
  assert.match(say({reach:{state:'chat-unreachable',reachable:true}}).Now!,/still arrive another way/);
});

test('an event names its request, what is asked and its warning (portal faults 53 and 164)',()=>{
  const event={id:'e',time:'2026-12-26T07:00:00.000Z',kind:'needs-owner' as const,project:'p',goal:'g',ticket:null,reason:'An Orchestrator planning reply is needed.'};
  const view={needsYou:[{id:'g',project:'p',projectName:'Shop',title:'Add subtract',outcomes:[],needs:[{kind:'question',question:'Which sign?',summary:'A question',suggestions:[]}]}]} as unknown as DashboardView;
  assert.deepEqual(eventStory({event,status:'pending'},view),{name:'Add subtract',project:'Shop',href:'#detail=g',asked:'Which sign?',text:event.reason});
  assert.equal(eventStory({event,status:'handled'},view).asked,'','a handled event was about an earlier question');
  assert.equal(eventStory({event,status:'pending'}).name,undefined);
  assert.equal(eventStory({event:{...event,kind:'banner',goal:null,reason:'The dashboard raised a warning.',detail:'The disk is almost full.'},status:'pending'},view).text,'The disk is almost full.');
});
