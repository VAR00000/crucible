// The project's Invariants section (#989): Invariants, Compare, Health, Deliveries and Changes. Read-only: invariants change through the superagent.
// The view model comes from /api/project (src/dashboard/dashboard-rules.ts); this file only lays it out.
import {checkLabel} from './kinds.js';
import {clock,duration} from './view.js';

export const RULE_TABS = [['rules','Invariants'],['matrix','Compare'],['health','Health'],['deliveries','Deliveries'],['changes','Changes']];
const MARKS = {
  held:{sym:'✓',label:'Held',hint:'the invariant applied and passed',word:'held'},
  'sent-back':{sym:'↺',label:'Sent back, then fixed',hint:'it failed once and the Developer repaired it',word:'sent back, fixed'},
  changed:{sym:'Δ',label:'Changed by your decision',hint:'this delivery rewrote the invariant',word:'changed'},
  'not-touched':{sym:'·',label:'Not touched',hint:'the change was outside this invariant’s paths, so it did not apply',word:'not touched'},
  'not-recorded':{sym:'–',label:'Not reviewed',hint:'no review of this delivery reported the invariant',word:'not reviewed'},
};
const bindingResult = item => item.lastRun?.result??item.result;
const kindOf = item => item.tag?'test':'check';
/** Who guards an invariant, as far as Crucible knows: always the Verifier, and what is linked to it. */
const guards = row => ['Verifier',...new Set(row.bindings.map(kindOf))].join(' + ');
const resultText = item => {
  const on = item.lastRun?.on?' on '+item.lastRun.on:'';
  return ({passed:'passed'+on,failed:'failed'+on,'not-run':'was skipped',unavailable:'has an unreadable result'})[bindingResult(item)]??'has no result yet';
};
/** A delivery's tracker number and title; without a tracker item its label is the title already. */
const ticketName = (h,{label,title}) => label===title?[title]:[h('code',null,label),' '+title];
const noResult = item => !['passed','failed'].includes(bindingResult(item));
/** Its text names a test or check, but nothing connects that to a result. Crucible doesn't know whether it exists or runs, so no word here may say so. */
const namesOne = row => !row.bindings.length&&row.notes.length>0;
/** No link, and its text names nothing. */
const verifierOnly = row => !row.bindings.length&&!row.notes.length;
const FILTERS = [
  ['All',()=>true],
  ['Check failed',row=>row.bindings.some(item=>bindingResult(item)==='failed')],
  ['No result yet',row=>row.bindings.some(noResult)],
  ['Scope typo',row=>row.scopeTypo],
  ['Sent back often',row=>row.sentBack>=2],
  ['Names a test or check',namesOne],
  ['Verifier only',verifierOnly],
];
/** What needs a look on this invariant, worst first; the last line says how things stand when nothing does. */
function standing(row) {
  const bad = row.bindings.filter(item=>bindingResult(item)!=='passed').map(item=>(item.tag?'Test ':'Check ')+resultText(item));
  const lines = [...new Set(bad)];
  if(row.scopeTypo)lines.push('Scope typo: applies everywhere');
  if(row.sentBack>=2)lines.push('Sent back '+row.sentBack+' deliveries');
  if(namesOne(row))lines.push('Names a test or check');
  else if(row.bindings.length&&!bad.length)lines.push(row.bindings.length===1?(row.bindings[0].tag?'Test ':'Check ')+resultText(row.bindings[0]):'All '+row.bindings.length+' checks passed');
  return lines;
}

/** Up to this many invariants the areas start open; a longer list starts as one line per area. */
const OPEN_AREAS = 12;
// How the reader left the list: kept for the tab, not in the address, so neither an update nor a reload clears the search or closes an area.
let listed,query='',filter='All',toggled=new Map();
const KEPT = 'hf-invariant-list';
const keep = () => {try {sessionStorage.setItem(KEPT,JSON.stringify([listed,query,filter,[...toggled]]));} catch {/* The page keeps it without. */}};
function recall(project) {
  if(listed===project)return;
  listed=project;query='';filter='All';toggled=new Map();
  try {
    const [of,text,label,areas] = JSON.parse(sessionStorage.getItem(KEPT)??'[]');
    if(of===project){query=String(text);filter=FILTERS.some(([name])=>name===label)?label:'All';toggled=new Map(areas);}
  } catch {/* Nothing usable was kept. */}
}
function invariantList(h,view,select) {
  const rows = view.areas.flatMap(area=>area.rules);
  if(!rows.length)return [guideLink(h),h('p',{class:'muted'},'This project has no invariants yet. Ask your superagent to record them.')];
  const list = h('div',{class:'rules-list'}), choices = h('div',{class:'rules-filters',role:'group','aria-label':'Filter invariants'});
  const found = row => [row.name,row.text,row.area,...row.scope??[],...row.notes,...row.bindings.map(item=>item.name)].join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const refresh = () => {
    const matches = rows.filter(found), chosen = FILTERS.find(([label])=>label===filter)[1], narrowed = !!query.trim()||filter!=='All';
    // A filter that finds nothing says nothing, unless it is the one in use.
    choices.replaceChildren(...FILTERS.flatMap(([label,test])=>{
      const count = matches.filter(test).length;
      return count||label===filter||label==='All'?[h('button',{type:'button','aria-pressed':String(filter===label),'data-desk-focus':'rules-filter:'+label,onclick:()=>{
        filter=label;keep();refresh();
        [...choices.children].find(button=>button.dataset.deskFocus==='rules-filter:'+label)?.focus({preventScroll:true});
      }},label+' · '+count)]:[];
    }));
    list.replaceChildren(...view.areas.flatMap(area=>{
      const shown = area.rules.filter(row=>found(row)&&chosen(row));
      if(!shown.length)return [];
      const look = shown.filter(row=>FILTERS.slice(1,5).some(([,test])=>test(row))).length;
      const open = narrowed||(toggled.get(area.file)??rows.length<=OPEN_AREAS);
      const box = h('details',{class:'rules-group',open},
        h('summary',{'data-desk-focus':'rules-area:'+area.file,onclick:()=>{if(!narrowed)toggled.set(area.file,!box.open);keep();}},
          h('strong',null,area.name),h('span',{class:'muted'},plural(shown.length,'invariant')),look?h('span',{class:'rules-warn'},look+' to look at'):null,
          area.purpose?h('span',{class:'muted rules-purpose'},area.purpose):null),
        shown.map(row=>h('button',{type:'button',class:'rules-entry','data-desk-focus':'rule:'+row.id,onclick:()=>select({rule:row.id,delivery:''})},
          h('span',null,h('code',null,row.name),h('strong',null,row.title)),
          h('span',{class:'rules-entry-facts'},h('span',{class:'muted'},verifierOnly(row)?'Verifier only':guards(row)),standing(row).map(line=>h('span',null,line))))));
      return [box];
    }));
    if(!list.children.length)list.append(h('p',{role:'status'},'No invariant matches.'));
  };
  refresh();
  return [h('input',{type:'search',class:'rules-search',placeholder:'Search invariants, paths or checks','aria-label':'Search invariants',
    value:query,'data-desk-focus':'rules-search',oninput:event=>{query=event.currentTarget.value;keep();refresh();}}),choices,list,guideLink(h)];
}
/** The first tab: the list, or the one invariant that was opened from it. */
function invariantsTab(h,view,state,select) {
  const current = view.areas.flatMap(area=>area.rules).find(row=>row.id===state.rule);
  recall(view.project);
  // Its area is open when the reader goes back.
  if(current){toggled.set(current.area,true);keep();}
  return current?[h('button',{type:'button',class:'rules-back','data-desk-focus':'rules-back','data-rule':current.id,onclick:()=>select({rule:'',delivery:''})},'Back to all invariants'),
    rulePage(h,view,current,state)]:invariantList(h,view,select);
}
const RESULTS = {passed:'passed',fixed:'failed, then passed after the fix',flaky:'passed on retry (flaky)',failed:'failed','not run':'did not run'};
// Integration runs the full tier again. Hosted CI runs once, on the change; integration carries its result over.
const RUNS = {fast:'Every change',full:'Every change and at merge','hosted CI':'Every change'};
const runGroup = check => check.kind==='hosted CI' ? 'hosted CI' : check.tier;
// The public canary branch holds the guide as soon as any release links to it; the stable branch gets it only with a stable release.
const GUIDE = 'https://github.com/VAR00000/crucible/blob/canary/docs/RULES-AND-CHECKS.md';
const guideLink = h => h('p',null,h('a',{href:GUIDE,target:'_blank',rel:'noreferrer',class:'desk-link','data-desk-focus':'rules-guide'},'Invariant or check? How to choose'));
const plural = (count,word,many=word+'s') => count+' '+(count===1?word:many);
const day = value => new Date(value).toLocaleDateString('en-GB',{day:'numeric',month:'short'});
const sized = (element,property,value) => {element.style[property]=value;return element;};

/** The selected tab, invariant, delivery and opened check list, from the page's hash. */
export function rulesState(params) {
  const tab = params.get('rules');
  return {tab:RULE_TABS.some(([id])=>id===tab)?tab:'rules',rule:params.get('rule')??'',delivery:params.get('delivery')??'',checks:params.get('checks')??''};
}

const toolLine = (h,check) => check?.tool ? h('code',{class:'rules-tool'},check.tool+(check.script?' → '+check.script:'')) : null;

function legend(h) {
  return h('div',{class:'rules-legend'},
    h('p',{class:'muted'},'Each column is a recent delivery, newest first. Select an invariant or a square for details.'),
    h('ul',{class:'rules-key'},Object.entries(MARKS).map(([mark,item])=>h('li',null,
      h('span',{class:'rules-mark','data-mark':mark,'aria-hidden':'true'},item.sym),h('span',null,item.label),' ',h('span',{class:'muted'},item.hint)))));
}

function compareTab(h,view,state,select) {
  const rows = view.areas.flatMap(area=>area.rules);
  const current = rows.find(row=>row.id===state.rule) ?? rows[0];
  const columns = view.columns;
  const pick = (rule,delivery='') => event => {event.preventDefault();select({rule,delivery});};
  const grids = view.areas.map(area=>h('div',{class:'rules-grid-wrap','data-scroll-key':'rules-grid:'+area.file},h('table',{class:'rules-grid'},
    h('caption',{class:'visually-hidden'},area.name+' invariants'),
    h('thead',null,h('tr',null,
      h('th',{scope:'col',class:'rules-area'},h('span',{class:'rules-area-name'},area.name),
        h('span',{class:'muted'},[area.file,...(area.prefixes.length?[area.prefixes.map(prefix=>prefix+'-…').join(', ')]:[])].join(' · ')),
        area.purpose?h('span',{class:'muted'},area.purpose):null),
      h('th',{scope:'col'},'Guarded by'),
      columns.map(column=>h('th',{scope:'col',class:'rules-col'},h('code',{class:'rules-col-name',title:column.label},column.label),h('span',{class:'muted'},day(column.deliveredAt)))),
      h('th',{scope:'col',class:'rules-count'},'Sent back / applied, '+view.windowDays+' days'))),
    h('tbody',null,area.rules.map(row=>h('tr',{'aria-current':row===current?'true':undefined},
      h('th',{scope:'row'},h('button',{type:'button',class:'rules-rule','data-desk-focus':'rule:'+row.id,'aria-pressed':String(row===current&&!state.delivery),onclick:pick(row.id)},
        h('code',null,row.name),h('span',null,row.title),row.scopeTypo?h('span',{class:'rules-warn'},'Scope typo: applies everywhere'):null)),
      h('td',null,h('span',{class:'rules-badge','data-enforcement':row.enforcement},guards(row)),
        row.enforcement==='pending'?h('span',{class:'rules-warn'},standing(row)[0]):null),
      row.cells.map((cell,index)=>{
        const mark = MARKS[cell.mark], column = columns[index];
        return h('td',{class:'rules-col'},h('button',{type:'button',class:'rules-mark','data-desk-focus':'mark:'+row.id+'/'+cell.delivery,'data-mark':cell.mark,
          'aria-pressed':String(row===current&&state.delivery===cell.delivery),
          'aria-label':row.name+' on '+column.label+': '+mark.label,title:row.name+' on '+column.label+': '+mark.label,onclick:pick(row.id,cell.delivery)},mark.sym));
      }),
      h('td',{class:'rules-count','data-sent':row.sentBack?'true':undefined},String(row.sentBack),h('span',{class:'muted'},' / '+row.applied))))))));
  return [
    h('p',null,h('button',{type:'button',class:'rules-pill','data-desk-focus':'rules-pill',onclick:()=>select({rules:'health',rule:'',delivery:''})},
      'Last '+view.windowDays+' days: invariants sent work back ',h('strong',null,String(view.summary.sentBack)),' '+(view.summary.sentBack===1?'time':'times')+' · ',
      h('strong',null,String(view.summary.worth)),' '+(view.summary.worth===1?'invariant':'invariants')+' that sent work back often · see Health')),
    guideLink(h),
    legend(h),
    h('div',{class:'rules-layout'},h('div',{class:'rules-grids'},grids.length?grids:h('p',{class:'muted'},'This project has no invariants yet. Ask your superagent to record them.')),
      current?rulePage(h,view,current,state):null),
  ];
}

function rulePage(h,view,row,state) {
  const area = view.areas.find(item=>item.file===row.area);
  const deliveries = new Map(view.deliveries.map(item=>[item.key,item]));
  return h('article',{class:'rules-page','aria-labelledby':'rules-page-title'},
    h('p',{class:'muted'},(area?.name??'')+' · ',h('code',null,row.area)),
    h('h3',{id:'rules-page-title'},h('code',null,row.name)),
h('p',{class:'rules-text'},row.text),
    row.scopeTypo?h('p',{class:'rules-warn-box'},'The scope cannot be read or names a path that does not exist, so this invariant applies to every change until the scope is fixed. Ask your superagent to correct it.'):null,
    h('section',{class:'rules-box','aria-label':'Where it applies'},h('h4',null,'Where it applies'),
      h('p',null,h('code',null,row.scope?.join(', ')??'Everywhere')),
      h('p',{class:'muted'},row.scope&&!row.scopeTypo?'The Verifier gets this invariant only when a change touches these paths.':'The Verifier gets this invariant for every change.')),
    h('section',{class:'rules-box','aria-label':'How it is guarded'},h('h4',null,'How it is guarded'),
      h('p',null,'The Verifier must report on it for every change it applies to. A violation or a missing answer sends the change back to the Developer.'),
      row.bindings.map(item=>h('div',{class:'rules-binding'},
        h('p',null,item.tag?'Tests tagged ':'Check ',h('strong',null,item.tag??item.name),' '+resultText(item)+
          (item.lastRun?.at?', '+clock(item.lastRun.at):'')+(item.lastRun?.runMs!==undefined?', in '+duration(item.lastRun.runMs):'')+'.'),
        item.tool?h('p',{class:'muted'},'Runs ',toolLine(h,item)):null,
        item.tag?h('p',{class:'muted'},'The result is that of the project’s newest request.'):null)),
      row.notes.length?h('div',{class:'rules-binding'},h('p',null,'Its text names '+(row.notes.length===1?'this test or check':'these tests or checks')+':'),
        h('ul',{class:'rules-notes'},row.notes.map(note=>h('li',null,h('code',null,note)))),
        row.bindings.length?null:h('p',{class:'muted'},'If one of the project’s checks runs '+(row.notes.length===1?'it':'them')+', a failure sends the change back. To see the result here, ask your superagent for a check named '+row.name+'.')):null,
      row.bindings.length||row.notes.length?null:h('p',{class:'muted'},'As far as Crucible knows, only the Verifier guards it. To add a check, ask your superagent for a check named '+row.name+'.')),
    h('section',{'aria-label':'Recent deliveries'},h('h4',null,'Recent deliveries'),
      h('p',{class:'muted'},'Last '+view.windowDays+' days: it applied to '+plural(row.applied,'delivery','deliveries')+' and sent '+row.sentBack+' back'+
        (row.cells.length?'. Listed here: the newest '+plural(row.cells.length,'delivery','deliveries')+'.':'')),
      row.cells.length?h('ul',{class:'rules-history'},row.cells.map(cell=>{
        const delivery = deliveries.get(cell.delivery), mark = MARKS[cell.mark];
        return h('li',{'aria-current':state.delivery===cell.delivery?'true':undefined},
          h('span',{class:'rules-mark','data-mark':cell.mark,'aria-hidden':'true'},mark.sym),
          h('span',null,...delivery?ticketName(h,delivery):[],' ',h('span',{class:'muted'},'· '+mark.label),
            cell.evidence?h('span',{class:'rules-evidence'},cell.evidence):null));
      })):h('p',{class:'muted'},'No deliveries yet.')),
    row.changes.length?h('section',{'aria-label':'History of this invariant'},h('h4',null,'History of this invariant'),
      h('ul',{class:'rules-history'},row.changes.map(change=>h('li',null,h('span',null,h('span',{class:'muted'},day(change.at)+(change.ticket?' · '+change.ticket:'')+' '),
        change.what+' ',h('span',{class:'muted'},'Why: '+change.why)))))):null);
}

function bars(h,label,points,max,valueOf,labelOf) {
  return h('div',{class:'rules-chart',role:'img','aria-label':label+': '+points.map(point=>labelOf(point)+' '+valueOf(point)).join(', ')},
    h('div',{class:'rules-bars'},points.map(point=>h('div',{class:'rules-bar-col',title:labelOf(point)+': '+valueOf(point)},
      h('span',{class:'rules-bar-value'},String(valueOf(point))),
      sized(h('span',{class:'rules-bar'}),'height',(max?Math.max(2,valueOf(point)/max*100):2)+'%')))),
    h('div',{class:'rules-bar-labels','aria-hidden':'true'},points.map(point=>h('span',null,labelOf(point)))));
}

/** What a property test has shown, in words. It was never broken only when no run failed at all. */
function propertyResult({tried,last},days) {
  if(!tried.times)return last?'has not run in the last '+days+' days.':'no run recorded yet.';
  const times = count => count===1?'once':count+' times';
  return 'ran '+times(tried.times)+(!tried.failed&&!tried.unsteady?', never broken.'
    :(tried.failed?', failed '+times(tried.failed)+'. The last run '+last+'.':'.')
      +(tried.unsteady?' It failed '+times(tried.unsteady)+' and then passed on the same code.':''));
}

/** This many property tests that were never broken are named; one that failed or did not run is always named. */
const HELD_TESTS = 4;
function propertyCard(h,tests,days) {
  const quiet = ({tried}) => tried.times>0&&!tried.failed&&!tried.unsteady;
  const rank = check => quiet(check)?3:check.last==='failed'?0:check.tried.times?1:2;
  const sorted = tests.toSorted((a,b)=>rank(a)-rank(b)), held = sorted.filter(quiet);
  const rest = held.length>HELD_TESTS+1?held.slice(HELD_TESTS):[], shown = sorted.filter(check=>!rest.includes(check));
  return h('section',{class:'rules-trend','aria-label':'Property tests'},h('h5',null,'Property tests'),
    h('p',{class:'muted'},'These try many random inputs to find one that breaks an invariant.'+(tests.length?' In the last '+days+' days:':'')),
    tests.length?h('ul',{class:'rules-tried'},shown.map(check=>h('li',{'data-last':check.last},
      check.proves?[h('strong',null,check.proves),' “'+check.invariant+'”']:h('strong',null,check.name),
      // Two tests of one invariant need their own names; one test alone does not.
      check.proves&&tests.filter(other=>other.proves===check.proves).length>1?h('span',{class:'muted'},' ('+check.name+')'):null,
      ': ',h('span',{class:'rules-tried-result'},propertyResult(check,days)))),
      rest.length?h('li',{class:'muted'},rest.length+' more ran and were never broken.'):null)
      :h('p',null,'This project has none yet. Ask your superagent: “Back this invariant with a property test.”'));
}

function healthTab(h,view,select) {
  const {health} = view;
  const pick = id => () => select({rules:'rules',rule:id,delivery:''});
  const maxWeek = Math.max(1,...health.weeks.map(week=>week.sentBack));
  const caught = health.caughtBy.checks+health.caughtBy.verifier;
  const maxApplied = Math.max(1,...health.bars.map(bar=>bar.applied));
  const maxFailures = Math.max(1,...health.checks.map(check=>check.failures));
  const ruleList = (title,text,items,note) => h('section',{class:'rules-card','aria-label':title},h('h4',null,title),h('p',{class:'muted'},text),
    items.length?h('ul',{class:'rules-picks'},items.map(item=>h('li',null,h('button',{type:'button','data-desk-focus':'pick:'+title+'/'+item.id,onclick:pick(item.id)},h('code',null,item.name),h('span',{class:'muted'},note(item)))))):h('p',{class:'muted'},'None.'));
  const coverage = health.coverage, mutation = health.mutation;
  const coverageCheck = health.checks.find(check=>check.kind==='coverage'), mutationCheck = health.checks.find(check=>check.kind==='mutation');
  return [
    h('p',{class:'muted'},'Last '+view.windowDays+' days · '+plural(health.deliveries,'delivery','deliveries')+'. Counted from the Verifier and check results Crucible keeps for every delivery.'),
    h('div',{class:'rules-cards'},
      h('section',{class:'rules-card','aria-label':'Work sent back by invariants'},h('h4',null,'Work sent back by invariants'),
        h('p',{class:'rules-big'},String(health.sentBack),h('span',{class:'muted'},' '+(health.sentBack===1?'time':'times'))),
        bars(h,'Sent back per week',health.weeks,maxWeek,week=>week.sentBack,week=>day(week.from)),
        h('p',{class:'muted'},'Each bar is the week from its date on; the first can be shorter.')),
      h('section',{class:'rules-card','aria-label':'Who caught it'},h('h4',null,'Who caught it'),
        caught?h('div',{class:'rules-split',role:'img','aria-label':'Checks caught '+health.caughtBy.checks+', the Verifier caught '+health.caughtBy.verifier},
          health.caughtBy.checks?sized(h('span',{class:'rules-split-checks'},String(health.caughtBy.checks)),'flexGrow',String(health.caughtBy.checks)):null,
          health.caughtBy.verifier?sized(h('span',{class:'rules-split-verifier'},String(health.caughtBy.verifier)),'flexGrow',String(health.caughtBy.verifier)):null)
          :h('p',{class:'muted'},'Nothing was sent back in this window.'),
        h('ul',{class:'rules-key'},h('li',null,h('span',{class:'rules-swatch','data-by':'checks'}),'A check (test, lint) failed'),
          h('li',null,h('span',{class:'rules-swatch','data-by':'verifier'}),'The Verifier found it')),
        h('p',{class:'muted'},'Counted once per invariant and delivery. When a linked check failed and the Verifier objected too, the check counts.'))),
    h('section',{class:'rules-card','aria-labelledby':'rules-checks-title'},h('h4',{id:'rules-checks-title'},'This project’s checks'),
      h('p',{class:'muted'},'From the project configuration, in run order · results from every run in the last '+view.windowDays+' days'),
      guideLink(h),
      health.checks.length?h('div',{class:'rules-grid-wrap','data-scroll-key':'rules-checks'},h('table',{class:'rules-grid rules-checks','aria-labelledby':'rules-checks-title'},
        h('thead',null,h('tr',null,h('th',{scope:'col'},'Check and tool'),h('th',{scope:'col'},'When'),h('th',{scope:'col',class:'rules-count'},'Runs'),
          h('th',{scope:'col',class:'rules-count'},'Failed → sent back'),h('th',{scope:'col',class:'rules-count'},'Flaky'),h('th',{scope:'col',class:'rules-count'},'Typical time'))),
        h('tbody',null,health.checks.map(check=>h('tr',null,
          h('th',{scope:'row'},h('span',null,check.name),
            h('span',{class:'rules-kinds'},checkLabel(check.kind),check.proves?h('span',{class:'rules-proves'},'Linked to '+check.proves):null),toolLine(h,check)),
          h('td',null,RUNS[runGroup(check)]),
          h('td',{class:'rules-count'},String(check.runs)),
          h('td',{class:'rules-count'},sized(h('span',{class:'rules-fail-bar'}),'width',(check.failures/maxFailures*40)+'px'),h('span',{'data-sent':check.failures?'true':undefined},String(check.failures))),
          h('td',{class:'rules-count'},String(check.flaky)),
          h('td',{class:'rules-count'},check.typicalMs!==undefined?duration(check.typicalMs):'–')))))):h('p',{class:'muted'},'No checks configured. Ask your superagent to add some.'),
      h('div',{class:'rules-cards'},
        h('section',{class:'rules-trend','aria-label':'Coverage trend'},h('h5',null,'Coverage, lines'+(coverage[0]?.minimum!==undefined?' (minimum '+coverage[0].minimum+'%)':'')),
          coverage.length?bars(h,'Coverage per week',coverage,100,point=>point.lines,point=>day(point.week))
            :h('p',{class:'muted'},coverageCheck?'No coverage recorded in this window.':'coverage: not configured')),
        h('section',{class:'rules-trend','aria-label':'Mutation trend'},h('h5',null,'Mutation: surviving mutants'+(mutation[0]?.maxSurvivors!==undefined?' (maximum '+mutation[0].maxSurvivors+')':'')),
          mutation.length?bars(h,'Surviving mutants per day, from the first run in these 30 days',mutation,Math.max(1,...mutation.map(point=>point.survivors)),point=>point.survivors,point=>day(point.day))
            :h('p',{class:'muted'},mutationCheck?'No mutation run recorded in this window.':'mutation: not configured'),
          h('p',{class:'muted'},'Mutants in changed files that the tests did not catch. Recorded per changed file, so never shown per invariant.')),
        propertyCard(h,health.checks.filter(check=>check.kind==='property test'),view.windowDays))),
    h('section',{class:'rules-card','aria-label':'Each invariant'},h('h4',null,'Each invariant: how often it applied, and how often it sent work back'),
      h('p',{class:'muted'},'An invariant that applied to no delivery is not listed here; see Not tested lately.'),
      health.bars.length?h('ul',{class:'rules-rule-bars'},health.bars.map(bar=>h('li',null,h('button',{type:'button','data-desk-focus':'bar:'+bar.id,onclick:pick(bar.id),
        title:bar.name+': applied '+bar.applied+', sent back '+bar.sentBack},
        h('code',null,bar.name),
        h('span',{class:'rules-rule-track','aria-hidden':'true'},sized(h('span',{class:'rules-applied'}),'width',bar.applied/maxApplied*100+'%'),
          sized(h('span',{class:'rules-sent'}),'width',bar.sentBack/maxApplied*100+'%')),
        h('span',{class:'muted'},bar.sentBack+' of '+bar.applied+(bar.scopeTypo?' · scope typo':'')))))):h('p',{class:'muted'},'No invariant applied in this window.')),
    h('div',{class:'rules-cards'},
      ruleList('Sent back often','These invariants sent at least two deliveries back in this window. Open one to see why, then decide with your superagent whether it needs a check or a clearer text.',
        health.worth,item=>'sent back '+item.sentBack+' of '+item.applied),
      ruleList('Applied often, never sent anything back','Changes reached their code many times and always passed. Either the code is solid or the invariant is too easy to meet: a question, not a problem. Invariants with a scope typo are left out, since they apply to every change.',
        health.quiet,item=>'0 of '+item.applied),
      ruleList('Not tested lately','No change touched the code these invariants cover, so there was nothing to judge. This says nothing about whether the invariant is useful.',
        health.untested,()=>'no change reached its paths')),
  ];
}

function checkSummary(delivery) {
  const ran = delivery.checks.filter(check=>check.result!=='not run');
  const failed = ran.filter(check=>check.result==='failed');
  const coverage = delivery.coverage==='not configured'?'coverage: not configured':delivery.coverage==='not recorded'?'coverage: not recorded'
    :'coverage '+(delivery.coverage.lines??'–')+'%'+(delivery.coverage.minimum!==undefined?' (min '+delivery.coverage.minimum+')':'');
  const mutation = delivery.mutation==='not configured'?'mutation: not configured':delivery.mutation==='not recorded'?'mutation: not recorded'
    :'mutation: '+plural(delivery.mutation.survivors,'survivor')+' in changed files'+(delivery.mutation.maxSurvivors!==undefined?' (max '+delivery.mutation.maxSurvivors+')':'');
  const property = delivery.property==='not configured'?'property tests: not configured':'property tests: '+delivery.property;
  return {passed:failed.length?failed.length+' of '+ran.length+' checks failed':'All '+plural(ran.length,'check')+' passed',coverage,mutation,property};
}

function deliveriesTab(h,view,state,select) {
  if(!view.deliveries.length)return [h('p',{class:'muted'},'No deliveries yet.')];
  return [h('ol',{class:'rules-deliveries'},view.deliveries.map(delivery=>{
    const open = state.checks===delivery.key, summary = checkSummary(delivery);
    const sent = delivery.rules.filter(rule=>rule.mark==='sent-back'||rule.mark==='changed');
    let group = '';
    return h('li',{class:'rules-card'},
      h('h4',null,...ticketName(h,delivery),h('span',{class:'muted'},' · '+clock(delivery.deliveredAt)+' · '+plural(delivery.rounds,'round'))),
      delivery.rules.length?h('ul',{class:'rules-chips','aria-label':'Invariants that applied'},delivery.rules.map(rule=>h('li',{'data-mark':rule.mark},h('code',null,rule.name),' '+MARKS[rule.mark].word)))
        :h('p',{class:'muted'},'No invariant applied to this delivery.'),
      sent.map(rule=>rule.evidence?h('p',{class:'rules-evidence'},h('code',null,rule.name),' '+rule.evidence):null),
      h('button',{type:'button',class:'rules-checks-toggle','data-desk-focus':'checks:'+delivery.key,'aria-expanded':String(open),onclick:()=>select({checks:open?'':delivery.key})},
        h('span',{class:'rules-pass'},summary.passed),h('span',null,summary.coverage),h('span',null,summary.mutation),h('span',null,summary.property),
        h('span',{class:'rules-link'},open?'Hide checks':'Show checks and tools')),
      open?h('ul',{class:'rules-check-rows','aria-label':'Checks of '+delivery.label},delivery.checks.flatMap(check=>{
        const next = runGroup(check);
        const head = next!==group ? h('li',{class:'rules-tier'},RUNS[next]+' ('+next+')') : null;
        group = next;
        return [head,h('li',{'data-result':check.result},h('span',null,check.name+' ',checkLabel(check.kind)),toolLine(h,check),
          h('span',null,RESULTS[check.result]+(check.round?' (round '+check.round+')':'')+(check.runMs!==undefined?' · '+duration(check.runMs):'')))];
      })):null);
  }))];
}

function changesTab(h,view) {
  if(!view.changes.length)return [h('p',{class:'muted'},'No invariant changes recorded.')];
  return [h('ol',{class:'rules-changes'},view.changes.map(change=>h('li',null,
    h('p',{class:'muted'},day(change.at)+(change.ticket?' · '+change.ticket:'')+(change.commit?' · '+change.commit:'')),
    h('p',null,h('code',null,/^\d+$/.test(change.rule)?'Invariant '+change.rule:change.rule),' '+change.what),
    h('p',{class:'muted'},'Why: '+change.why))))];
}

/** What stands behind the invariants, in the words of the filters; a kind that no invariant has is left out. */
function summaryLine({summary,areas}) {
  const rows = areas.flatMap(area=>area.rules);
  const failed = rows.filter(row=>row.bindings.some(item=>bindingResult(item)==='failed')).length;
  const parts = [[summary.check,'has a test or check that passed','have a test or check that passed'],[failed,'has a test or check that failed','have a test or check that failed'],
    [summary.pending-failed,'has a test or check without a result','have a test or check without a result'],
    [rows.filter(namesOne).length,'names a test or check','name a test or check'],[rows.filter(verifierOnly).length,'is guarded by the Verifier only','are guarded by the Verifier only']];
  return plural(summary.rules,'invariant')+' in '+plural(summary.areas,'area')+(summary.rules?': '+parts.filter(([count])=>count).map(([count,one,many])=>plural(count,one,many)).join(', '):'')+'.';
}

/** The Invariants section: a summary, its five tabs and the open tab's panel. */
export function rulesSection(h,{rules,state,select}) {
  const heading = h('h2',{id:'project-rules'},'Invariants');
  const meaning = h('p',null,'An invariant is a promise that every change must keep. The Verifier judges each change by the ones it can affect.');
  if(!rules||rules.problem)return h('section',{class:'project-section rules-section','aria-labelledby':'project-rules'},heading,meaning,
    h('p',{role:'status'},rules?.problem??'Reading the invariants…'));
  const tabs = h('div',{role:'tablist','aria-label':'Invariants views',class:'rules-tabs','data-scroll-key':'rules-tabs'},RULE_TABS.map(([id,label])=>h('button',{type:'button',role:'tab',id:'rules-tab-'+id,'data-desk-focus':'rules-tab:'+id,
    'aria-selected':String(state.tab===id),'aria-controls':'rules-panel',tabIndex:state.tab===id?0:-1,onclick:()=>select({rules:id,checks:'',rule:'',delivery:''}),
    onkeydown:event=>{
      const index = RULE_TABS.findIndex(([tab])=>tab===id), step = event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
      if(!step)return;
      event.preventDefault();
      const next = RULE_TABS[(index+step+RULE_TABS.length)%RULE_TABS.length][0];
      select({rules:next,checks:'',rule:'',delivery:''});
      requestAnimationFrame(()=>document.getElementById('rules-tab-'+next)?.focus());
    }},label)));
  const panel = state.tab==='health'?healthTab(h,rules,select):state.tab==='deliveries'?deliveriesTab(h,rules,state,select)
    :state.tab==='changes'?changesTab(h,rules):state.tab==='matrix'?compareTab(h,rules,state,select):invariantsTab(h,rules,state,select);
  return h('section',{class:'project-section rules-section','aria-labelledby':'project-rules'},heading,meaning,
    h('p',{class:'muted'},'As of '+clock(rules.asOf)+' · read-only: change invariants through your superagent.'),
    h('p',null,summaryLine(rules)),
    rules.warnings.length?h('ul',{class:'rules-warnings'},rules.warnings.map(warning=>h('li',null,warning))):null,
    tabs,h('div',{role:'tabpanel',id:'rules-panel','aria-labelledby':'rules-tab-'+state.tab,class:'rules-panel'},panel));
}
