import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {activitySummary,ago,checkResults,clock,duration,figure,filtered,goalStatus,GRAPH,graphLayers,graphLayout,graphNode,isLong,liveRows,phaseOf,PHASES,projectBlocks,projectTickets,queueRow,repairLabel,richText,since,staleness,stepDuration,stepIcon,summary,ticketFindings,ticketRuns,workerOutput,wrapLayers} from '../tools/dashboard/view.js';
import {dashboardView,goalView,type Approval,type DashboardView,type GoalFacts,type GoalView,type Need,type NeedKind,type OutcomeFacts,type OutcomeView} from '../src/dashboard/dashboard-model.ts';
import {deliveredDetailFacts,fixtureStates} from './dashboard-fixtures.ts';
import {nowBoard,outcomeStatus,ownerCases,pipelineLanes,queueGroups,spendShort,ticketStatusItem} from '../tools/dashboard/view.js';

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
  assert.equal(block.details,'11 of 16 tickets delivered · Parallelism auto: 1 agent, 0 checks running · 1 queued (CPU 95%)');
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

test('a question can arrive in the need, goal, ticket ask or rule summary',()=>{
  const question = 'Which format?';
  const base = {id:'g',actions:['reply'],needsYou:true};
  const raw = {kind:'question',suggestions:[]};
  for (const entry of [
    {...base,needs:[{...raw,question}]},
    {...base,needs:[{...raw,summary:question}]},
    {...base,needs:[raw],openPlanningQuestion:question},
    {...base,needs:[raw],question},
    {...base,needs:[{...raw,ruleCard:{summary:[question]}}]},
    {...base,needs:[{...raw,outcome:'a'}],outcomes:[{key:'a',ask:{question}}]},
    {...base,needs:[{...raw,outcome:'a'}],outcomes:[{key:'a',ask:{ruleCard:{summary:[question]}}}]},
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
      lines:['npm run check (candidate) · passed in 30 s','npm test (clean checkout) · passed in 16 s','mutation: not configured','coverage: not configured'],total:'47 s',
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
    openPlanningQuestion:kind==='question'||company==='same ticket'?'Which format?':undefined};
  return dashboardView([goalView(facts,now)],{...context,projects:[]});
}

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
            if (need.kind==='crucible-fault') assert.deepEqual([card.rowStatus,card.chipStatus,card.stepStatus],
              ['Crucible fault','Crucible fault','Crucible fault']);
            else if (attention) assert.deepEqual([card.rowStatus,card.chipStatus,card.stepStatus],
              need.answered?['Waiting','Waiting','Waiting']:['Needs you','Needs you','Waiting for you']);
            else {
              assert.doesNotMatch([card.rowStatus,card.chipStatus,card.stepStatus].join(' '),/Needs you|Waiting for you/);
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
        const runs = ticketRuns(snapshot,entry);
        graphLayers(entry.outcomes??[]);
        for (const outcome of entry.outcomes??[]) graphNode(outcome,entry,runs);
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
      need:{kind:'approval',outcome:item.key,summary:'Approval requested',suggestions:[]}});
    const card = ownerCases(request)[0]!;
    assert.deepEqual([outcomeStatus(item,card).label,...pipelineLanes(item,card).flatMap(lane=>lane.steps)
      .filter(step=>step.current).map(step=>step.name)],answered?['Waiting','Waiting']:['Needs you','Waiting for you']);
  }
});

test('a partial dashboard snapshot keeps the project usable and marks unavailable details',async t=>{
  const missingSuggestions = {key:'capture',title:'Capture',state:'waiting',step:'Waiting for your decision',rounds:0,repairs:[],
    pipeline:[{name:'Checks',state:'unrecognized'}],need:{kind:'re-check',outcome:'capture',summary:'Check stopped'}};
  const unknownKind = {...missingSuggestions,key:'other',need:{kind:'unrecognized',outcome:'other',summary:'Unknown hold',suggestions:[]}};
  const snapshot = {running:[{...goal('partial','a'),outcomes:undefined},{...goal('split','a'),outcomes:[missingSuggestions,unknownKind]}],
    needsYou:[],history:[],projects:[{id:'a',name:'A'}]} as unknown as Pick<DashboardView,'running'|'needsYou'|'history'|'projects'>;
  const split = snapshot.running[1]!;
  await t.test('missing outcomes',()=>{
    assert.equal(projectTickets(snapshot,'a').tickets.length,2);
    assert.match(projectBlocks(snapshot,now)[0]!.line,/Details unavailable/);
  });
  await t.test('missing suggestions',()=>assert.equal(ownerCases(split)[0]?.content.summary,'Details unavailable'));
  await t.test('unknown step state',()=>assert.equal(pipelineLanes(split.outcomes[0]!).flatMap(lane=>lane.steps)[0]?.name,'Details unavailable'));
  await t.test('unknown hold kind',()=>assert.equal(ownerCases(split)[1]?.content.summary,'Details unavailable'));
});

test('checks resumed after a hold stay in the attempt they belong to',()=>{
  for (const decision of ['Re-check','Use the proposed rule']) {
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
  assert.deepEqual(queueGroups(rows,['a','b'],{search:' source ',status:'Running',sort:'ticket'}).map(group=>group.rows.map(row=>row.id)),[['three','one'],['two']]);
  assert.deepEqual(queueGroups(rows,['a','b'],{project:'b',sort:'updated',descending:true}).map(group=>group.rows.map(row=>row.id)),[['two','four']]);
  assert.deepEqual(queueGroups(rows,['a','b'],{search:'reviewing'}).map(group=>group.rows.map(row=>row.id)),[['one']]);
  assert.deepEqual(rows.map(row=>row.id),['one','two','three','four']);
});

test('queue sorting by project orders the project groups by name and keeps rows newest first',()=>{
  const row = (id:string,project:string,projectName:string,updated:string) => ({id,project,projectName,ticket:'#'+id,title:id,status:'Running',role:'',activity:'',updated});
  const rows = [row('one','a','Zeta',before(3)),row('two','b','Alpha',before(2)),row('three','a','Zeta',before(1)),row('four','c','mid',before(4))];
  const order = (descending:boolean) => queueGroups(rows,['a','b','c'],{sort:'project',descending}).map(group=>[group.id,group.rows.map(item=>item.id)]);
  assert.deepEqual(order(false),[['b',['two']],['c',['four']],['a',['three','one']]]);
  assert.deepEqual(order(true),[['a',['three','one']],['c',['four']],['b',['two']]]);
  assert.deepEqual(queueGroups(rows,['a','b','c'],{search:'zeta',sort:'project'}).map(group=>group.id),['a']);
});

test('default Now order uses running state, start time, ticket number and row identity',()=>{
  const row = {project:'a',title:'Report',status:'Running',role:'Developer',activity:'Editing',running:true};
  const rows = [
    {...row,id:'z/#2',ticket:'#2',startedAt:before(5),updated:before(1)},
    {...row,id:'a/#10',ticket:'#10',startedAt:before(5),updated:before(2)},
    {...row,id:'a/#2',ticket:'#2',startedAt:before(5),updated:before(3)},
    {...row,id:'a/#20',ticket:'#20',startedAt:before(7),updated:before(4)},
    {...row,id:'missing-start',ticket:'#1',updated:before(1)},
    {...row,id:'waiting',ticket:'#1',startedAt:before(8),updated:before(0),running:false,status:'Waiting'},
  ];
  const order = (items:typeof rows) => queueGroups(items,['a'],{sort:'running',descending:true})[0]!.rows.map(item=>item.id);
  const expected = ['a/#20','a/#2','z/#2','a/#10','missing-start','waiting'];
  assert.deepEqual(order(rows),expected);
  assert.deepEqual(order(rows.toReversed()),expected);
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

test('a current step runs until now, a finished step uses its end, a step not started has no time',()=>{
  assert.equal(stepDuration({name:'Verifier',state:'current',at:before(2)},now),'2 min 00 s');
  assert.equal(stepDuration({name:'Developer',state:'done',at:before(10),end:before(4)},now),'6 min 00 s');
  assert.equal(stepDuration({name:'Checks',state:'todo'},now),'');
  assert.deepEqual(['done','current','failed','waiting','todo'].map(stepIcon),['✓','●','✕','⏸','']);
});

test('every status has a word and an icon, so it reads without colour',()=>{
  const {label,icon,tone} = goalStatus(goal('a','p',{state:'running',active:true}));
  assert.deepEqual({label,icon,tone},{label:'Running',icon:'●',tone:'live'});
  assert.equal(goalStatus(goal('a','p',{state:'question',needsYou:true,actions:['reply','discard']})).label,'Your reply');
  assert.equal(goalStatus(goal('a','p',{state:'question',actions:['start','reply','discard']})).label,'Plan ready');
  assert.equal(goalStatus(goal('a','p',{state:'question',draft:true})).label,'Draft');
  assert.equal(goalStatus(goal('a','p',{state:'waiting',step:'Waiting for provider limit, resumes ~15:10'})).label,'Provider limit');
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
  assert.match(staleness(before(2),now),/not refreshed Factory state for 2 min 00 s/);
});

const ticketOf = (key:string,dependsOn:string[]=[],extra:Partial<OutcomeView>={}):OutcomeView => ({key,title:'Ticket '+key,ticket:{label:'#'+key,url:'',title:'Ticket '+key},
  state:'queued',step:'',rounds:0,pipeline:[],repairs:[],...(dependsOn.length?{dependsOn}:{}),...extra});

test('graph layers follow dependsOn: a diamond puts both branches in one layer and the join after them',()=>{
  const {layers,edges} = graphLayers([ticketOf('a'),ticketOf('b',['a']),ticketOf('c',['a']),ticketOf('d',['b','c']),ticketOf('e',['d']),ticketOf('x')]);
  assert.deepEqual(layers,[['a','x'],['b','c'],['d'],['e']]);
  assert.deepEqual(edges.map(edge=>edge.from+'>'+edge.to),['a>b','a>c','b>d','c>d','d>e']);
  assert.ok(edges.every(edge=>!edge.back));
});

test('a ticket sits one layer after its deepest prerequisite, and a layer orders tickets under their prerequisites',()=>{
  const {layers} = graphLayers([ticketOf('a'),ticketOf('b'),ticketOf('c',['b']),ticketOf('d',['a']),ticketOf('e',['a','c'])]);
  assert.deepEqual(layers,[['a','b'],['d','c'],['e']],'d waits for a (left), c for b (right)');
});

test('graph layers survive a cycle, a self-dependency and an unknown key without looping',()=>{
  const {layers,edges} = graphLayers([ticketOf('a',['c']),ticketOf('b',['a']),ticketOf('c',['b']),ticketOf('s',['s']),ticketOf('u',['missing'])]);
  assert.deepEqual(layers.flat().sort(),['a','b','c','s','u'],'every ticket is placed once');
  assert.equal(edges.filter(edge=>edge.back).length,1,'exactly one edge of the cycle points backwards');
  assert.equal(edges.length,3,'the self-dependency and the unknown key draw nothing');
  assert.deepEqual(graphLayers([]).layers,[]);
});

test('a wide layer wraps into even rows of at most three at phone width',()=>{
  const layers = [['a'],['b','c','d','e'],['f','g','h','i','j','k','l']];
  assert.deepEqual(wrapLayers(layers,3),[{layer:0,keys:['a']},{layer:1,keys:['b','c']},{layer:1,keys:['d','e']},
    {layer:2,keys:['f','g','h']},{layer:2,keys:['i','j']},{layer:2,keys:['k','l']}]);
  assert.ok(wrapLayers(layers,3).every(row=>row.keys.length<=3));
  assert.deepEqual(wrapLayers([['a','b','c']],3),[{layer:0,keys:['a','b','c']}]);
  const edges = [{from:'b',to:'x'},{from:'c',to:'x'},{from:'d',to:'y'}];
  assert.deepEqual(wrapLayers([['a'],['b','c','d','e'],['x'],['y']],3,edges).slice(1,3),[{layer:1,keys:['d','e']},{layer:1,keys:['b','c']}],
    'what the next layer waits for wraps into the row nearest to it');
});

test('each graph node states its phase with an icon and a word, its repair round, what it waits for and its runs',()=>{
  const goal = {outcomes:[ticketOf('a',[],{phase:'delivered',state:'delivered',rounds:2}),ticketOf('b',['a'],{phase:'repairing',state:'running',rounds:3}),
    ticketOf('c',['a','b'],{phase:'waits-for-ticket'}),ticketOf('d',[],{phase:'blocked',state:'blocked'}),ticketOf('e',[],{phase:'external-wait',state:'waiting'}),
    ticketOf('f',[],{phase:'running',state:'running'}),ticketOf('g',['d'],{phase:'not-started',state:'held'}),ticketOf('h',[],{state:'queued'})]};
  const runs = new Map([['#b',3]]);
  const nodes = Object.fromEntries(goal.outcomes.map(outcome=>[outcome.key,graphNode(outcome,goal,runs)]));
  assert.deepEqual([nodes.a!.icon,nodes.a!.word,nodes.a!.round],['✓','Delivered','2 repairs']);
  assert.deepEqual([nodes.b!.word,nodes.b!.round,nodes.b!.now,nodes.b!.runs],['Repairing','Repair round 3',true,3]);
  assert.deepEqual([nodes.c!.word,nodes.c!.detail,nodes.c!.now],['Not started','waits for #b',false],'a delivered prerequisite is no longer waited for');
  assert.equal(nodes.d!.word,'Needs you');
  assert.equal(nodes.e!.word,'External wait');
  assert.deepEqual([nodes.f!.word,nodes.f!.now,nodes.f!.runs],['Running',true,1]);
  assert.deepEqual([nodes.g!.word,nodes.g!.detail],['Not started','waits for #d']);
  assert.deepEqual([nodes.h!.phase,nodes.h!.word,nodes.h!.detail],['not-started','Not started','']);
  assert.equal(new Set(['delivered','repairing','waits-for-ticket','blocked','external-wait','running','not-started'].map(phase=>Object.values(nodes).find(node=>node.phase===phase)!.icon)).size,7,'every state has its own icon');
});

test('a graph node counts repairs per cause and a ticket waiting for your Re-check waits for you',()=>{
  const waiting = ticketOf('w',[],{phase:'needs-owner',state:'waiting',needsOwner:'recheck',rounds:3,repairKinds:{verifier:1,check:2,merge:0}});
  const goal = {outcomes:[waiting,ticketOf('x',['w'],{phase:'waits-for-ticket'})]};
  const node = graphNode(waiting,goal);
  assert.deepEqual([node.phase,node.word,node.round],['needs-owner','Needs you','rejected by Verifier 1 · check failed 2']);
  assert.notEqual(node.icon,PHASES['external-wait']!.icon);
  assert.equal(repairLabel({rounds:2}),'2 repairs','without causes the count stays');
});

test('a ticket counts every run of it in the same project up to this one',()=>{
  const carrying = (id:string,labels:string[],minutes:number,project='p') => goal(id,project,{tickets:labels.map(label=>({label,url:'',title:label})),startedAt:before(minutes)});
  const latest = carrying('g3',['#1','#2'],10);
  const view = {running:[latest],needsYou:[latest],history:[carrying('g1',['#1','#2'],100),carrying('g2',['#2'],50),carrying('later',['#2'],5),carrying('other',['#1'],60,'q')]};
  const runs = ticketRuns(view,latest);
  assert.deepEqual([runs.get('#1'),runs.get('#2')],[2,3]);
  assert.deepEqual([ticketRuns(view,view.history[1]!).get('#2')],[2],'an earlier run counts only the runs before it');
});

// ---------- main page and project graph ----------
type Layout = ReturnType<typeof graphLayout>;
/** Every way an edge could pass a node or run on another edge. */
function routingProblems(layout:Layout, down=false) {
  const problems:string[] = [];
  const boxes = layout.nodes;
  for (const edge of layout.edges) {
    const points = edge.points;
    const from = boxes.find(box=>box.key===edge.from)!, to = boxes.find(box=>box.key===edge.to)!;
    const [sx,sy] = points[0]!, [x,y] = points.at(-1)!;
    const forward = down ? from.y<to.y : from.x<to.x;
    const sourceSide = down ? from.y+(forward?from.h:0) : from.x+(forward?from.w:0);
    const targetSide = down ? to.y+(forward?-2:to.h+2) : to.x+(forward?-2:to.w+2);
    if (down ? sy!==sourceSide || sx<=from.x || sx>=from.x+from.w : sx!==sourceSide || sy<=from.y || sy>=from.y+from.h) problems.push(edge.from+'>'+edge.to+' does not leave from the source side facing the target');
    if (down ? Math.abs(y-targetSide)>0.01 || x<=to.x || x>=to.x+to.w : Math.abs(x-targetSide)>0.01 || y<=to.y || y>=to.y+to.h) problems.push(edge.from+'>'+edge.to+' does not end at the target side facing the source');
    for (let index = 1; index<points.length; index++) {
      const [x1,y1] = points[index-1]!, [x2,y2] = points[index]!;
      if (x1!==x2 && y1!==y2) problems.push(edge.from+'>'+edge.to+' has a slanted segment');
      for (const box of boxes) {
        if (box.key===edge.from || box.key===edge.to) continue;
        const left = Math.min(x1,x2), right = Math.max(x1,x2), top = Math.min(y1,y2), bottom = Math.max(y1,y2);
        if (left<box.x+box.w && right>box.x && top<box.y+box.h && bottom>box.y) problems.push(edge.from+'>'+edge.to+' passes '+box.key);
      }
    }
  }
  // Two edges never share a stretch of line.
  const runs = layout.edges.flatMap(edge=>edge.points.slice(1).map((point,index)=>({edge:edge.from+'>'+edge.to,a:edge.points[index]!,b:point})));
  for (const [index,one] of runs.entries()) for (const other of runs.slice(index+1)) {
    if (one.edge===other.edge) continue;
    const horizontal = one.a[1]===one.b[1] && other.a[1]===other.b[1] && one.a[1]===other.a[1];
    const vertical = one.a[0]===one.b[0] && other.a[0]===other.b[0] && one.a[0]===other.a[0];
    const axis:0|1|undefined = horizontal ? 0 : vertical ? 1 : undefined;
    if (axis===undefined) continue;
    const [p1,p2] = [one.a[axis]!,one.b[axis]!].sort((a,b)=>a-b), [q1,q2] = [other.a[axis]!,other.b[axis]!].sort((a,b)=>a-b);
    if (Math.min(p2!,q2!)-Math.max(p1!,q1!)>1) problems.push(one.edge+' runs on '+other.edge);
  }
  return problems;
}
/** A project with chains of reruns, a diamond, edges that skip columns, and loose tickets. */
function projectLike():{key:string;deps:string[];order:number;busy?:boolean}[] {
  const items:{key:string;deps:string[];order:number;busy?:boolean}[] = [];
  const add = (key:string,deps:string[]=[],busy=false) => items.push({key,deps,order:items.length,...(busy?{busy}:{})});
  ['#19','#23','#20','#22','#26','#21','#24','#25'].forEach((key,index,all)=>add(key,index?[all[index-1]!]:[],key==='#26'));
  add('#1');add('#2',['#1']);add('#3',['#1']);add('#4',['#1']);
  add('#5');add('#6',['#5']);add('#7',['#5']);add('#8',['#6','#7']);add('#9',['#8','#5']);
  add('#11');add('#13',['#11']);add('#14',['#13']);add('#15',['#13','#11']);add('#17',['#14']);add('#16',['#14','#15']);add('#12',['#13','#14','#15','#16','#17','#11']);
  add('#18');add('#27');add('#28');
  return items;
}

test('the project graph puts each ticket one column after its deepest prerequisite and orders columns to avoid crossings',()=>{
  const layout = graphLayout([{key:'a'},{key:'b',deps:['a']},{key:'c',deps:['a']},{key:'d',deps:['b','a']}]);
  const at = (key:string) => layout.nodes.find(node=>node.key===key)!;
  assert.deepEqual(['a','b','c','d'].map(key=>at(key).x/(GRAPH.width+GRAPH.layerGap)),[0,1,1,2]);
  assert.ok(layout.nodes.every(node=>node.w===GRAPH.width&&node.h===GRAPH.height),'one node size');
  // Two roots and two followers drawn crosswise: the barycentre puts each follower beside its own root.
  const crossed = graphLayout([{key:'r1'},{key:'r2'},{key:'f2',deps:['r2']},{key:'f1',deps:['r1']},{key:'join',deps:['r1','r2']}]);
  const y = (key:string) => crossed.nodes.find(node=>node.key===key)!.y;
  assert.ok(y('r1')<y('r2') && y('f1')<y('f2'),'followers in the order of their prerequisites');
  // Gaps: at least 28 px between nodes of a column and between columns.
  for (const one of crossed.nodes) for (const other of crossed.nodes) if (one!==other && one.x===other.x) assert.ok(Math.abs(one.y-other.y)>=one.h+28);
  assert.ok(GRAPH.layerGap>=56);
  // Unrelated work stacks below; the busy component comes first.
  const stacked = graphLayout([{key:'old'},{key:'new',busy:true},{key:'next',deps:['new']}]);
  assert.ok(stacked.nodes.find(node=>node.key==='new')!.y<stacked.nodes.find(node=>node.key==='old')!.y);
});

test('the project graph routes cycle edges to their targets without overlapping other edges',()=>{
  const cycle = [{key:'x',deps:['y']},{key:'y',deps:['z','x']},{key:'z',deps:['x']}];
  for (const portrait of [false,true]) {
    const layout = graphLayout(cycle,GRAPH,portrait?'down':'across');
    assert.equal(layout.edges.length,4);
    assert.deepEqual(routingProblems(layout,portrait),[]);
  }
});

test('project graph edges leave and enter through their own ports, bend in their own channels, and never pass a node or run on another edge',()=>{
  const layout = graphLayout(projectLike());
  assert.equal(layout.nodes.length,27);
  assert.equal(layout.edges.length,projectLike().reduce((sum,item)=>sum+item.deps.length,0));
  assert.deepEqual(routingProblems(layout),[]);
  // An edge that skips columns runs through the gap it reserved, not behind #13 or #14.
  const skip = layout.edges.find(edge=>edge.from==='#11'&&edge.to==='#12')!;
  assert.ok(skip.points.length>=2);
  const busy = layout.nodes.find(node=>node.key==='#26')!;
  assert.equal(layout.nodes.filter(node=>node.y<busy.y&&node.x===busy.x).length,0,'the busy chain is drawn first');
  // Ports: no two edges share a point on a node's side.
  const ends = layout.edges.map(edge=>edge.points.at(-1)!.join(','));
  assert.equal(new Set(ends).size,ends.length);
  const starts = layout.edges.map(edge=>edge.points[0]!.join(','));
  assert.equal(new Set(starts).size,starts.length);
  // Seeded random graphs keep the same guarantees.
  let seed = 7;
  const random = () => (seed = (seed*48271)%2147483647)/2147483647;
  for (let round = 0; round<25; round++) {
    const items = Array.from({length:6+Math.floor(random()*20)},(_,index)=>({key:'t'+index,order:index,deps:[] as string[]}));
    for (const item of items.slice(1)) for (let tries = 0; tries<3; tries++) if (random()<.45) {
      const dep = items[Math.floor(random()*items.indexOf(item))]!.key;
      if (!item.deps.includes(dep)) item.deps.push(dep);
    }
    assert.deepEqual(routingProblems(graphLayout(items)),[],'graph '+round+': '+JSON.stringify(items.map(item=>[item.key,item.deps])));
  }
});

test('the main page reads one row per live ticket, one figure per request and one status line per project',()=>{
  const outcome = (key:string,extra:Partial<OutcomeView>):OutcomeView => ({key,title:key,state:'queued',step:'',rounds:0,pipeline:[],repairs:[],...extra});
  const split = goal('s','ledger-lab',{state:'running',active:true,step:'#26: developer repairing (round 1)',startedAt:before(90),
    tickets:[{label:'#19',url:'',title:''},{label:'#26',url:'',title:''}],
    outcomes:[outcome('a',{ticket:{label:'#19',url:'',title:''},state:'delivered',phase:'delivered',step:'Delivered'}),
      outcome('b',{ticket:{label:'#26',url:'',title:''},title:'Remove ambient timezone lookup',state:'running',phase:'repairing',step:'Developer repairing (round 1)',rounds:1,since:before(12),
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
  assert.equal(figure(queued,now),'0 of 3 delivered · 3 queued');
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

test('held upright, the project graph runs top to bottom: the same routing guarantees, components below each other, loose tickets three to a row',()=>{
  const layout = graphLayout(projectLike(),GRAPH,'down');
  assert.equal(layout.nodes.length,27);
  assert.deepEqual(routingProblems(layout,true),[]);
  for (const edge of layout.edges) assert.ok(edge.points.at(-1)![1]>edge.points[0]![1],'every arrow ends below where it starts');
  // No more than three tickets side by side: the width suits a phone held upright.
  const columns = new Set(layout.nodes.map(node=>node.x)).size;
  assert.ok(layout.width<=4*(GRAPH.width+GRAPH.gap),'width '+layout.width+' over '+columns+' columns');
  const loose = ['#18','#27','#28'].map(key=>layout.nodes.find(node=>node.key===key)!);
  assert.equal(new Set(loose.map(node=>node.y)).size,1,'loose tickets share a row');
  let seed = 11;
  const random = () => (seed = (seed*48271)%2147483647)/2147483647;
  for (let round = 0; round<15; round++) {
    const items = Array.from({length:6+Math.floor(random()*18)},(_,index)=>({key:'t'+index,order:index,deps:[] as string[]}));
    for (const item of items.slice(1)) if (random()<.5) item.deps.push(items[Math.floor(random()*items.indexOf(item))]!.key);
    assert.deepEqual(routingProblems(graphLayout(items,GRAPH,'down'),true),[],'graph '+round);
  }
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
  assert.deepEqual(row('r2'),{ticket:'#17',stage:'Developer repairing (round 1)',who:'Developer',since:at(3.8),spend:'$1.50+'});
  // m1 has several tickets and one live: the row names the goal, the ticket goes with its stage (#974).
  assert.deepEqual(row('m1'),{ticket:'Goal',stage:'#21 Check 2 of 3 running',who:'#21 Runner',since:at(1.2),spend:'None recorded'});
  assert.equal(row('w1').who,'Nobody: it waits');
  assert.match(row('w1').stage??'',/^Waiting for provider limit, resumes/);
  assert.equal(row('p1').who,'Orchestrator');
  assert.equal(spendShort(spent(0,{costStatus:'unknown',usageStatus:'unknown'})),'Unknown');
  assert.equal(spendShort(spent(0.3,{costStatus:'unknown'})),'30,000 tokens');
  // A goal with two live tickets is still one row: each ticket's stage and who, the first one's time.
  const split = structuredClone(fixtureStates(now)['phone-run']!);
  const [wip] = nowBoard(split,projectBlocks(split,now),new Map(),now).find(section=>section.id==='running')!.rows;
  assert.equal(nowBoard(split,projectBlocks(split,now),new Map(),now).find(section=>section.id==='running')!.rows.length,1);
  assert.deepEqual([wip!.id,wip!.ticket,wip!.currentStep,wip!.who],
    ['phone-run','Goal','#101 Fast check (clean checkout) running · #102 Verifier reviewing','#101 Runner · #102 Verifier']);
  assert.equal(wip!.outcome,undefined,'the row opens the whole goal');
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
    ['failed','Add --format json to the report'],
    ['delivered','Add --quiet option to suppress skipped-row warnings'],
  ]);
  const decided=feed.items[1]!;
  assert.equal(decided.superagent,'lookout');
  assert.equal(decided.text,'Run Developer again');
  assert.equal(decided.goal,'b1');
  assert.equal(feed.items[2]!.goal,'b1');
  assert.deepEqual(feed.counts,{delivered:1,failed:1,decided:2});
  // A first look from this browser reads the last 24 hours; the newest look shows nothing new.
  const first=sinceLastLooked(view,undefined,blocks);
  assert.equal(first.first,true);
  assert.equal(first.counts.delivered,3);
  assert.deepEqual(sinceLastLooked(view,view.at,blocks).items,[]);
  // A project the page hides (?project=) leaves its goals out.
  assert.deepEqual(sinceLastLooked(view,at(120),[]).items.map((item:{kind:string})=>item.kind),['decided']);
});

test('Needs you says no chat is connected only when superagent state was read',async ()=>{
  const {answerWhere,needChats} = await import('../tools/dashboard/view.js');
  const h = (_tag:string,attrs:Record<string,string>,...children:unknown[]) => ({chat:attrs['data-chat'],
    text:children.map(child=>typeof child==='string'?child:(child as {text:string}).text).join('')});
  const code = (_tag:string,_attrs:unknown,text:string) => ({text});
  const build = (tag:string,attrs:any,...children:unknown[]) => tag==='code'?code(tag,attrs,children[0] as string):h(tag,attrs,...children);
  const unread = {needsYou:[{need:{kind:'question'}}]} as unknown as DashboardView, none = {needsYou:[{need:{kind:'question',chats:[]}}]} as unknown as DashboardView;
  assert.equal(needChats(unread),undefined);
  assert.deepEqual(answerWhere(build,needChats(unread)),{chat:'unknown',text:'Answer in your superagent chat.'});
  assert.deepEqual(needChats(none),[]);
  assert.match((answerWhere(build,needChats(none)) as {text:string}).text,/^No superagent chat connected\. Connect one from your chat with crucible superagent connect/);
});
