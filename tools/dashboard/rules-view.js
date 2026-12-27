// The project's Invariants section (#989): Invariants, Health, Deliveries and Changes. Read-only: invariants change through the superagent.
// The view model comes from /api/project (src/dashboard/dashboard-rules.ts); this file only lays it out.
import {clock,duration} from './view.js';

export const RULE_TABS = [['rules','Invariants'],['health','Health'],['deliveries','Deliveries'],['changes','Changes']];
const MARKS = {
  held:{sym:'✓',label:'Held',hint:'the invariant applied and passed',word:'held'},
  'sent-back':{sym:'↺',label:'Sent back, then fixed',hint:'it failed once and the Developer repaired it',word:'sent back, fixed'},
  changed:{sym:'Δ',label:'Changed by your decision',hint:'this delivery rewrote the invariant',word:'changed'},
  'not-touched':{sym:'',label:'Not touched',hint:'the change was outside this invariant’s paths, so it did not apply',word:'not touched'},
  'not-recorded':{sym:'–',label:'Not reviewed',hint:'no review of this delivery reported the invariant',word:'not reviewed'},
};
const ENFORCEMENT = {
  check:{short:'Check',label:'Check proves it',plain:'proved by a test',note:'A project check named after this invariant runs on every change. The Verifier also judges it.'},
  pending:{short:'Pending',label:'Check not passing yet',plain:'test not passing yet',note:'A check or test tag is named after this invariant but has no pass yet. Until then only the Verifier judges it.'},
  verifier:{short:'Verifier',label:'Verifier judges',plain:'judged by the Verifier',note:'No check covers this invariant. The Verifier reads each change in its scope and reports it held or violated.'},
};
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
      h('span',{class:'rules-mark','data-mark':mark,'aria-hidden':'true'},item.sym),h('span',null,item.label),' ',h('span',{class:'muted'},item.hint)))),
    h('ul',{class:'rules-key'},Object.entries(ENFORCEMENT).map(([kind,item])=>h('li',null,
      h('span',{class:'rules-badge','data-enforcement':kind},item.short),' ',h('span',{class:'muted'},item.plain)))));
}

function rulesTab(h,view,state,select) {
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
      h('th',{scope:'col'},'How enforced'),
      columns.map(column=>h('th',{scope:'col',class:'rules-col'},h('code',null,column.label),h('span',{class:'muted'},day(column.deliveredAt)))),
      h('th',{scope:'col',class:'rules-count'},'Sent back / applied, '+view.windowDays+' days'))),
    h('tbody',null,area.rules.map(row=>h('tr',{'aria-current':row===current?'true':undefined},
      h('th',{scope:'row'},h('button',{type:'button',class:'rules-rule','data-desk-focus':'rule:'+row.id,'aria-pressed':String(row===current&&!state.delivery),onclick:pick(row.id)},
        h('code',null,row.name),h('span',null,row.title),row.scopeTypo?h('span',{class:'rules-warn'},'Scope typo: applies everywhere'):null)),
      h('td',null,h('span',{class:'rules-badge','data-enforcement':row.enforcement},ENFORCEMENT[row.enforcement].short)),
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
      h('strong',null,String(view.summary.worth)),' '+(view.summary.worth===1?'invariant':'invariants')+' worth a real check · see Health')),
    guideLink(h),
    legend(h),
    h('div',{class:'rules-layout'},h('div',{class:'rules-grids'},grids.length?grids:h('p',{class:'muted'},'This project has no invariants yet. Ask your superagent to record them.')),
      current?rulePage(h,view,current,state):null),
  ];
}

function rulePage(h,view,row,state) {
  const area = view.areas.find(item=>item.file===row.area);
  const enforcement = ENFORCEMENT[row.enforcement];
  const run = row.check?.lastRun;
  const deliveries = new Map(view.deliveries.map(item=>[item.key,item]));
  return h('article',{class:'rules-page','aria-labelledby':'rules-page-title'},
    h('p',{class:'muted'},(area?.name??'')+' · ',h('code',null,row.area)),
    h('h3',{id:'rules-page-title'},h('code',null,row.name)),
    h('p',{class:'rules-text'},row.text),
    row.scopeTypo?h('p',{class:'rules-warn-box'},'The scope names a path that does not exist, so this invariant applies to every change until the scope is fixed. Ask your superagent to correct it.'):null,
    h('section',{class:'rules-box','aria-label':'How it is enforced'},h('h4',null,'How it is enforced'),
      h('p',{class:'rules-badge-line'},h('span',{class:'rules-badge','data-enforcement':row.enforcement},enforcement.label)),
      h('p',{class:'muted'},enforcement.note),
      row.check?h('p',null,'Check: ',h('strong',null,row.check.name),run?' · last '+run.result+' '+clock(run.at)+(run.runMs!==undefined?' in '+duration(run.runMs):''):' · no recorded run yet'):null,
      row.check?.tool?h('p',null,'Tool: ',toolLine(h,row.check)):null,
      row.enforcement==='verifier'?h('p',{class:'muted'},'To guard it with a check, ask your superagent for a check ticket named '+row.name+'.'):null),
    h('section',{class:'rules-box','aria-label':'Where it applies'},h('h4',null,'Where it applies'),
      h('p',null,h('code',null,row.scope?.join(', ')??'Everywhere')),
      h('p',{class:'muted'},row.scope&&!row.scopeTypo?'The Verifier gets this invariant only when a change touches these paths.':'The Verifier gets this invariant for every change.')),
    h('section',{'aria-label':'Recent deliveries'},h('h4',null,'Recent deliveries ',h('span',{class:'muted'},'· '+(row.applied?'applied '+plural(row.applied,'time')+' in '+view.windowDays+' days, sent work back '+row.sentBack:'no change reached its paths in '+view.windowDays+' days'))),
      row.cells.length?h('ul',{class:'rules-history'},row.cells.map(cell=>{
        const delivery = deliveries.get(cell.delivery), mark = MARKS[cell.mark];
        return h('li',{'aria-current':state.delivery===cell.delivery?'true':undefined},
          h('span',{class:'rules-mark','data-mark':cell.mark,'aria-hidden':'true'},mark.sym),
          h('span',null,h('code',null,delivery?.label??''),' '+(delivery?.title??'')+' ',h('span',{class:'muted'},'· '+mark.label),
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
        bars(h,'Sent back per week',health.weeks,maxWeek,week=>week.sentBack,week=>day(week.from))),
      h('section',{class:'rules-card','aria-label':'Who caught it'},h('h4',null,'Who caught it'),
        caught?h('div',{class:'rules-split',role:'img','aria-label':'Checks caught '+health.caughtBy.checks+', the Verifier caught '+health.caughtBy.verifier},
          health.caughtBy.checks?sized(h('span',{class:'rules-split-checks'},String(health.caughtBy.checks)),'flexGrow',String(health.caughtBy.checks)):null,
          health.caughtBy.verifier?sized(h('span',{class:'rules-split-verifier'},String(health.caughtBy.verifier)),'flexGrow',String(health.caughtBy.verifier)):null)
          :h('p',{class:'muted'},'Nothing was sent back in this window.'),
        h('ul',{class:'rules-key'},h('li',null,h('span',{class:'rules-swatch','data-by':'checks'}),'A check (test, lint) failed'),
          h('li',null,h('span',{class:'rules-swatch','data-by':'verifier'}),'The Verifier found it')),
        h('p',{class:'muted'},'Checks catch it in seconds and every time. The Verifier catches what has no check yet, but it can miss things. More checks over time is the goal.'))),
    h('section',{class:'rules-card','aria-labelledby':'rules-checks-title'},h('h4',{id:'rules-checks-title'},'This project’s checks'),
      h('p',{class:'muted'},'From the project configuration, in run order · results from every run in the last '+view.windowDays+' days'),
      guideLink(h),
      health.checks.length?h('div',{class:'rules-grid-wrap','data-scroll-key':'rules-checks'},h('table',{class:'rules-grid rules-checks','aria-labelledby':'rules-checks-title'},
        h('thead',null,h('tr',null,h('th',{scope:'col'},'Check and tool'),h('th',{scope:'col'},'When'),h('th',{scope:'col',class:'rules-count'},'Runs'),
          h('th',{scope:'col',class:'rules-count'},'Failed → sent back'),h('th',{scope:'col',class:'rules-count'},'Flaky'),h('th',{scope:'col',class:'rules-count'},'Typical time'))),
        h('tbody',null,health.checks.map(check=>h('tr',null,
          h('th',{scope:'row'},h('span',null,check.name+' ',h('span',{class:'muted'},check.kind)),toolLine(h,check),
            check.proves?h('span',{class:'rules-proves'},'Proves '+check.proves):null),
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
          h('p',{class:'muted'},'Mutants in changed files that the tests did not catch. Recorded per changed file, so never shown per invariant.')))),
    h('section',{class:'rules-card','aria-label':'Each invariant'},h('h4',null,'Each invariant: how often it applied, and how often it sent work back'),
      health.bars.length?h('ul',{class:'rules-rule-bars'},health.bars.map(bar=>h('li',null,h('button',{type:'button','data-desk-focus':'bar:'+bar.id,onclick:pick(bar.id),
        title:bar.name+': applied '+bar.applied+', sent back '+bar.sentBack},
        h('code',null,bar.name),
        h('span',{class:'rules-rule-track','aria-hidden':'true'},sized(h('span',{class:'rules-applied'}),'width',bar.applied/maxApplied*100+'%'),
          sized(h('span',{class:'rules-sent'}),'width',bar.sentBack/maxApplied*100+'%')),
        h('span',{class:'muted'},bar.sentBack+' of '+bar.applied+(bar.scopeTypo?' · scope typo':'')))))):h('p',{class:'muted'},'No invariant applied in this window.')),
    h('div',{class:'rules-cards'},
      ruleList('Worth a real check','Only the Verifier guards these, yet they sent work back often. A check named after the invariant would catch it every time: ask your superagent for a check ticket.',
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
  return {passed:failed.length?failed.length+' of '+ran.length+' checks failed':'All '+plural(ran.length,'check')+' passed',coverage,mutation};
}

function deliveriesTab(h,view,state,select) {
  if(!view.deliveries.length)return [h('p',{class:'muted'},'No deliveries yet.')];
  return [h('ol',{class:'rules-deliveries'},view.deliveries.map(delivery=>{
    const open = state.checks===delivery.key, summary = checkSummary(delivery);
    const sent = delivery.rules.filter(rule=>rule.mark==='sent-back'||rule.mark==='changed');
    let group = '';
    return h('li',{class:'rules-card'},
      h('h4',null,h('code',null,delivery.label),' '+delivery.title,h('span',{class:'muted'},' · '+clock(delivery.deliveredAt)+' · '+plural(delivery.rounds,'round'))),
      delivery.rules.length?h('ul',{class:'rules-chips','aria-label':'Invariants that applied'},delivery.rules.map(rule=>h('li',{'data-mark':rule.mark},h('code',null,rule.name),' '+MARKS[rule.mark].word)))
        :h('p',{class:'muted'},'No invariant applied to this delivery.'),
      sent.map(rule=>rule.evidence?h('p',{class:'rules-evidence'},h('code',null,rule.name),' '+rule.evidence):null),
      h('button',{type:'button',class:'rules-checks-toggle','data-desk-focus':'checks:'+delivery.key,'aria-expanded':String(open),onclick:()=>select({checks:open?'':delivery.key})},
        h('span',{class:'rules-pass'},summary.passed),h('span',null,summary.coverage),h('span',null,summary.mutation),
        h('span',{class:'rules-link'},open?'Hide checks':'Show checks and tools')),
      open?h('ul',{class:'rules-check-rows','aria-label':'Checks of '+delivery.label},delivery.checks.flatMap(check=>{
        const next = runGroup(check);
        const head = next!==group ? h('li',{class:'rules-tier'},RUNS[next]+' ('+next+')') : null;
        group = next;
        return [head,h('li',{'data-result':check.result},h('span',null,check.name+' ',h('span',{class:'muted'},check.kind)),toolLine(h,check),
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

/** The Invariants section: a summary, its four tabs and the open tab's panel. */
export function rulesSection(h,{rules,state,select}) {
  const heading = h('h2',{id:'project-rules'},'Invariants');
  const meaning = h('p',null,'An invariant is a promise that every change must keep.');
  if(!rules||rules.problem)return h('section',{class:'project-section rules-section','aria-labelledby':'project-rules'},heading,meaning,
    h('p',{role:'status'},rules?.problem??'Reading the invariants…'));
  const {summary} = rules;
  const tabs = h('div',{role:'tablist','aria-label':'Invariants views',class:'rules-tabs','data-scroll-key':'rules-tabs'},RULE_TABS.map(([id,label])=>h('button',{type:'button',role:'tab',id:'rules-tab-'+id,'data-desk-focus':'rules-tab:'+id,
    'aria-selected':String(state.tab===id),'aria-controls':'rules-panel',tabIndex:state.tab===id?0:-1,onclick:()=>select({rules:id,checks:''}),
    onkeydown:event=>{
      const index = RULE_TABS.findIndex(([tab])=>tab===id), step = event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0;
      if(!step)return;
      event.preventDefault();
      const next = RULE_TABS[(index+step+RULE_TABS.length)%RULE_TABS.length][0];
      select({rules:next,checks:''});
      requestAnimationFrame(()=>document.getElementById('rules-tab-'+next)?.focus());
    }},label)));
  const panel = state.tab==='health'?healthTab(h,rules,select):state.tab==='deliveries'?deliveriesTab(h,rules,state,select)
    :state.tab==='changes'?changesTab(h,rules):rulesTab(h,rules,state,select);
  return h('section',{class:'project-section rules-section','aria-labelledby':'project-rules'},heading,meaning,
    h('p',{class:'muted'},'As of '+clock(rules.asOf)+' · read-only: change invariants through your superagent.'),
    h('p',null,plural(summary.rules,'invariant')+' in '+plural(summary.areas,'area')+'. '+summary.check+' proved by a check on every change, '+
      summary.pending+' waiting for its check, and '+summary.verifier+' judged by the Verifier alone. In the last '+rules.windowDays+' days the invariants sent work back '+plural(summary.sentBack,'time')+'.'),
    rules.warnings.length?h('ul',{class:'rules-warnings'},rules.warnings.map(warning=>h('li',null,warning))):null,
    tabs,h('div',{role:'tabpanel',id:'rules-panel','aria-labelledby':'rules-tab-'+state.tab,class:'rules-panel'},panel));
}
