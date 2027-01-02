import {rulesSection} from './rules-view.js';
import {dashboardGoals,dashboardTickets,deliveredOutcome,duration,queueRow,spendAmount,spendText,ticketHistories} from './view.js';

const day = 86_400_000;
const number = new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const amount = spendAmount;
const limits = limit => ['tokens','usd'].filter(unit=>limit?.[unit]!==undefined).map(unit=>amount(unit,limit[unit])).join(' / ');
const median = values => {
  const sorted = values.toSorted((a,b)=>a-b), upper = Math.floor(sorted.length/2);
  return sorted.length ? (sorted[upper]+sorted[Math.floor((sorted.length-1)/2)])/2 : undefined;
};
const workKey = ({goal,outcome}) => JSON.stringify([goal.id,outcome?.key]);
const reviewRounds = ({outcome}) => outcome.reviewRounds??(outcome.reviews?.length?outcome.reviews.filter(row=>row.by==='Verifier'&&!row.contribution).length:undefined);

export function projectStats(snapshot, project, days, now=Date.parse(snapshot.at)) {
  // Calendar days in UTC, today included, as Usage counts them and the spend below.
  const from = (Math.floor(now/day)-days+1)*day;
  const inWindow = date => Date.parse(date)>=from && Date.parse(date)<=now;
  const tickets = dashboardTickets(snapshot).filter(({goal})=>goal.project===project)
    .map(ticket=>({...ticket,status:queueRow(ticket.goal,ticket.outcome).status}));
  // What happened to a ticket stays when it runs again: deliveries and reviews come from all its runs, and each ticket is listed once.
  const runs = new Map(ticketHistories(snapshot).map(list=>[workKey(list[0]),list]));
  const delivered = tickets.flatMap(ticket=>{
    const all=runs.get(workKey(ticket));
    const index=all.findIndex(run=>deliveredOutcome(run.outcome)&&inWindow(run.outcome.deliveredAt??run.outcome.since));
    if(index<0)return [];
    // The runs that led to this delivery: back to the one that delivered before it.
    const earlier=all.slice(index+1), before=earlier.findIndex(run=>deliveredOutcome(run.outcome));
    const run=all[index];
    return [{...run,status:queueRow(run.goal,run.outcome).status,attempts:[run,...before<0?earlier:earlier.slice(0,before)]}];
  });
  const terminal = status => tickets.filter(ticket=>ticket.status===status&&inWindow(ticket.goal.endedAt??ticket.outcome.since));
  const rounds=delivered.flatMap(ticket=>{
    const known=ticket.attempts.map(reviewRounds).filter(value=>value!==undefined);
    return known.length?[{ticket,value:known.reduce((sum,value)=>sum+value,0)}]:[];
  });
  const times=delivered.flatMap(ticket=>{
    const {outcome}=ticket;
    const start=Date.parse(outcome.dispatchedAt??outcome.pipeline.find(step=>step.name==='Developer')?.at);
    const elapsed=Date.parse(outcome.deliveredAt??outcome.since)-start;
    return elapsed>=0?[{ticket,value:elapsed}]:[];
  });
  const rejections=tickets.flatMap(ticket=>runs.get(workKey(ticket)).flatMap(({outcome})=>outcome.reviews??[])
    .filter(review=>!review.pass&&inWindow(review.end??review.at)).map(review=>({ticket,review})));
  const classes=new Map();
  for(const entry of rejections){
    const names=entry.review.rejectionClasses??[entry.review.rule??'Unclassified'];
    for(const name of new Map(names.map(name=>[name.toLowerCase(),name])).values()){
      const key=JSON.stringify([entry.review.by,name.toLowerCase()]);
      if(!classes.has(key))classes.set(key,{name,by:entry.review.by,entries:[]});
      classes.get(key).entries.push(entry);
    }
  }
  const metric = (id,label,value,work) => ({id,label,value,tickets:[...new Map(work.map(ticket=>[workKey(ticket),ticket])).values()]});
  const measure = (id,label,rows,aggregate,format=number.format) =>
    metric(id,label,rows.length?format(aggregate(rows.map(row=>row.value))):'Unavailable',rows.map(row=>row.ticket));
  const count = (id,label,work) => metric(id,label,number.format(work.length),work);
  const sources = ['Checks','Verifier'].map(by=>{
    const entries=rejections.filter(entry=>entry.review.by===by);
    const value=rejections.length ? Math.round(entries.length/rejections.length*100)+'%' : '0%';
    const name=by==='Checks'?'Check gate':'Verifier';
    return metric(by,name+' share of rejections',value,entries.map(entry=>entry.ticket));
  });
  return [
    count('delivered','Delivered',delivered),count('stopped','Stopped',terminal('Stopped')),count('cancelled','Cancelled',terminal('Cancelled')),
    measure('median-rounds','Median review rounds',rounds,median),
    measure('max-rounds','Maximum review rounds',rounds,values=>values.reduce((max,value)=>Math.max(max,value),0)),
    measure('delivery-time','Median dispatch to delivery',times,median,duration),
    ...sources,
    ...[...classes.entries()].sort(([,a],[,b])=>b.entries.length-a.entries.length||a.name.localeCompare(b.name)).slice(0,5)
      .map(([id,{name,by,entries}])=>metric(id,name+' ('+(by==='Checks'?'Check gate':'Verifier')+')',number.format(entries.length),entries.map(entry=>entry.ticket))),
  ];
}

function spendMetrics(details, snapshot, days) {
  const spend = details?.spend;
  if(!spend) return [];
  const goals = new Map(dashboardGoals(snapshot).map(goal=>[goal.id,goal]));
  const goalsInWindow = new Set(spend[days].work.map(entry=>entry.goal));
  const budget=details.setup.budgets;
  const metric = (id,label,{total,work,hasRecords=work.length>0},cap) => {
    const tickets=new Map();
    for(const entry of work){
      const goal=goals.get(entry.goal);
      if(!goal)continue;
      const outcomes=entry.ticket===undefined?goal.outcomes:goal.outcomes.filter(item=>item.key===entry.ticket);
      for(const outcome of outcomes.length?outcomes:[undefined]){
        const row=queueRow(goal,outcome);
        const ticket={goal,outcome,status:row.status};
        tickets.set(workKey(ticket),ticket);
      }
    }
    return {id,label,value:spendText(total,cap,hasRecords),tickets:[...tickets.values()]};
  };
  return [
    metric('period-spend','Spend in the last '+days+' UTC days',spend[days]),
    ...(budget.projectDay?[metric('today-spend','Project spend today (UTC)',spend.today,budget.projectDay)]:[]),
    ...(budget.machineDay&&spend.machineToday?[metric('machine-spend','Machine spend today (UTC)',spend.machineToday,budget.machineDay)]:[]),
    ...(budget.goal?spend.goals.filter(report=>goalsInWindow.has(report.work[0].goal))
      .map(report=>{
        const id=report.work[0].goal;
        return metric('spend-'+id,'Goal spend · '+(goals.get(id)?.title??'Earlier goal'),report,budget.goal);
      }):[]),
  ];
}

export function contractCheckRecord(h,proof) {
  const {run}=proof;
  return h('article',{id:'contract-check-run',tabIndex:-1},
    h('h3',null,proof.name+' · Passed'),
    h('p',null,'Run ',h('code',null,run.id)),
    h('p',null,'exitCode' in run?'Exit code '+run.exitCode:run.conclusion),
    run.completedAt?h('p',null,'Completed ',h('time',{dateTime:run.completedAt},run.completedAt)):null,
    Number.isFinite(run.runMs)?h('p',null,'Duration '+(run.runMs/1000)+' s'):null);
}

// The public canary branch holds a guide as soon as any release links to it.
const guides = 'https://github.com/VAR00000/crucible/blob/canary/docs/';

/** What Crucible can do that the project does not use yet. Read-only: each entry says what to tell the superagent. */
export function recommendationsPage(h,{details,name}) {
  const {recommendations} = details??{};
  if(!recommendations)return [h('p',{role:'status'},details?'There is no list, because the project’s settings could not be read'+(details.problem?': '+details.problem:'.'):'Reading the project…')];
  const {worth,possible,declined,used,checks,incomplete} = recommendations;
  const states = {used:'In use',worth:'Worth a look',possible:'Not used yet',declined:'You said no',unknown:'Can’t tell from the settings'};
  const others = used.filter(({id})=>!checks.some(check=>check.id===id));
  const card = ({id,name,gives,needs,ask,guide,since,why}) => h('li',{class:'rules-card offer','data-offer':id},
    h('h3',null,name,since?h('span',{class:'muted'},' · since '+since):null),
    h('p',null,gives),
    h('dl',{class:'project-spec'},why?[h('dt',null,'Why here'),h('dd',null,why)]:null,h('dt',null,'What it takes'),h('dd',null,needs),
      h('dt',null,'Tell your superagent'),h('dd',{class:'offer-ask'},'“'+ask+'”')),
    h('a',{href:guides+guide,target:'_blank',rel:'noreferrer',class:'desk-link','data-desk-focus':'offer:'+id,'aria-label':'Guide: '+name},'Read the guide'));
  const section = (key,title,intro,offers) => offers.length?h('section',{class:'project-section offers','aria-labelledby':'offers-'+key},
    h('h2',{id:'offers-'+key},title),h('p',{class:'muted'},intro),h('ul',{class:'offer-list'},offers.map(card))):null;
  return [
    h('p',null,'What Crucible can do that '+name+' does not use yet. Nothing here is required. To use something, send its sentence to your superagent.'),
    section('worth','Worth a look','This project has a good reason to use these.',worth),
    h('section',{class:'project-section offers','aria-labelledby':'offers-checks'},h('h2',{id:'offers-checks'},'Every kind of check'),
      h('p',{class:'muted'},'What each one does, and whether this project uses it.'),
      [['code','Your code and tests'],['app','The running app'],['ai','AI features in your app']].flatMap(([group,title])=>[h('h3',{class:'check-group'},title),
        h('ul',{class:'check-kinds'},checks.filter(check=>check.group===group).map(({id,name,does,state,missing})=>
          h('li',{'data-check':id,'data-state':state},h('b',null,name),h('span',null,does),h('span',{class:'check-state'},missing??states[state]))))])),
    section('possible','Also possible','These help some projects. You know best whether yours is one of them.',possible.filter(offer=>!offer.everywhere)),
    section('everywhere','For all your projects','You set these up once, and they work for every project on this computer.',possible.filter(offer=>offer.everywhere)),
    !worth.length&&!possible.length&&!incomplete?h('p',null,'This project uses everything on the list, or you turned it down.'):null,
    worth.length||possible.length?h('p',{class:'muted'},'Not interested in one? Tell your superagent, and it moves to “You said no”. Crucible knows a tool by the commands and scripts of your checks, so one that runs only in your hosted pipeline can still be listed.'):null,
    declined.length?h('section',{class:'project-section offers','aria-labelledby':'offers-declined'},h('h2',{id:'offers-declined'},'You said no'),
      h('p',null,declined.map(offer=>offer.name).join(', ')+'.'),h('p',{class:'muted'},'Ask your superagent if you change your mind.')):null,
    others.length?h('section',{class:'project-section offers','aria-labelledby':'offers-used'},h('h2',{id:'offers-used'},'Also in use'),
      h('ul',{class:'check-kinds'},others.map(({id,name,gives})=>h('li',{'data-used':id},h('b',null,name),h('span',null,gives))))):null,
    incomplete?h('p',{class:'muted'},'Some settings of your installation could not be read, so something may be missing here.'):null,
    h('p',null,h('a',{href:guides+'FEATURES.md',target:'_blank',rel:'noreferrer',class:'desk-link','data-desk-focus':'offer-features'},'Everything Crucible can do')),
  ];
}

export function projectPage(h,{details,snapshot,id,days,now,windowControl,selection,selectMetric,openTicket,rulesState,selectRules,openRecommendations}) {
  const setup=details?.setup, coverage=details?.contractCoverage;
  const spec = entries => h('dl',{class:'project-spec'},entries.flatMap(([key,value])=>[
    h('dt',null,key),h('dd',null,value),
  ]));
  const list = entries => h('ul',{class:'project-list'},entries.map(entry=>h('li',null,entry)));
  const titleCase = text => text[0].toUpperCase()+text.slice(1);
  const agents=(snapshot.superagent?.registrations??[]).filter(row=>row.superagent&&
    (!row.project||row.project===id)&&(!row.goal||dashboardGoals(snapshot).some(goal=>goal.id===row.goal&&goal.project===id)));
  const {parallelism,budgets,triage,tracker}=setup??{};
  const tests=new Map((coverage?.invariants??[]).flatMap(({proof})=>proof?.kind==='test'?[[proof.record,proof.test]]:[]));
  const proofLink = proof => {
    if(proof.kind==='test')return h('a',{href:'#contract-test-'+proof.record,'data-desk-focus':'proof:'+proof.record},'Test tag '+proof.name);
    const target={detail:coverage.goal,...(proof.run.outcome?{ticket:proof.run.outcome}:{}),check:proof.name};
    return h('a',{href:'#'+new URLSearchParams(target),'data-desk-focus':'proof:'+new URLSearchParams(target),onclick:event=>{
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      openTicket(target);
    }},'Check '+proof.name);
  };
  const trackerLine=tracker?.type==='azure-devops' ? ['Azure DevOps',tracker.organization,tracker.project,tracker.workItemType,tracker.areaPath,tracker.closedState].filter(Boolean).join(' · ')
    : tracker?.type==='github' ? ['GitHub',tracker.repo].filter(Boolean).join(' · ') : 'Local tickets';
  const stats=projectStats(snapshot,id,days,now),spend=spendMetrics(details,snapshot,days);
  const classes=stats.slice(8);
  const chosen=[...stats,...spend].find(metric=>metric.id===selection);
  const metricRows = metrics => spec(metrics.map(({id,label,value})=>[label,h('a',{href:'#'+new URLSearchParams({metric:id}),
    'data-desk-focus':'stat:'+id,'aria-label':label+' '+value,'aria-current':selection===id?'true':undefined,onclick:event=>{
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      selectMetric(id);
    }},value)]));
  return [
    h('p',{class:'project-links'},h('a',{href:'/knowledge?'+new URLSearchParams({project:id})},'Knowledge'),
      h('a',{href:'#recommendations=1','data-desk-focus':'link:recommendations',onclick:event=>{
        if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
        event.preventDefault();
        openRecommendations?.();
      }},'Recommendations'+(details?.recommendations?.worth.length?' ('+details.recommendations.worth.length+')':''))),
    h('section',{class:'project-section','aria-labelledby':'project-setup'},h('h2',{id:'project-setup'},'Setup'),
      !setup?h('p',{role:'status'},details?.problem??'Reading project setup…'):spec([
        ['Repository',h('code',null,setup.repo)],['Target branch',h('code',null,setup.target)],['Tracker',trackerLine],
        ['Backend and model',list(setup.roles.map(({role,backend,model,effort})=>titleCase(role)+' · '+titleCase(backend)+' · '+model+(effort?' ('+effort+')':'')))],
        ['Checks',setup.checks.length?list(setup.checks.map(({name,stage,executable})=>[
          h('strong',null,name),h('span',{class:'muted'},' · '+stage),executable?h('code',{class:'project-command'},executable):null,
        ])):'No checks configured'],
        ['Parallelism caps',parallelism==='auto'&&setup.concurrency===undefined?'Automatic':list([
          'Parallel tickets · '+(parallelism.maxParallelTickets??'Automatic'),
          'Agents per ticket · '+(parallelism.maxAgentsPerTicket??'Automatic'),
          'Local jobs · '+(parallelism.maxLocalJobs??'Automatic'),
          ...(setup.concurrency===undefined?[]:['Repository concurrency · '+setup.concurrency]),
        ])],
        ['Repair-round limit',String(setup.maxRepairRounds)],
        ['Triage',list([triage.narrowingRounds+' narrowing rounds'])],
        ['Cost budgets',Object.keys(budgets).length?list([
          ...[['goal','Per goal'],['projectDay','Per project day (UTC)'],['machineDay','Per machine day (UTC)']]
            .filter(([key])=>budgets[key]).map(([key,label])=>label+' · '+limits(budgets[key])),
          ...Object.entries(budgets.roleShares??{}).map(([role,share])=>titleCase(role)+' · '+number.format(share*100)+'% of goal budget'),
        ]):'No limits configured'],
        ['Case list before dispatch',setup.caseListRequired?'Required':'Optional at dispatch. Required when replanning a recurring rejection.'],
        ['Superagent connection',agents.length?list(agents.map(row=>[
          h('strong',null,row.name),
          ' · '+titleCase(row.superagent.tool)+' · '+(row.paused?'Paused':row.superagent.listening?'Listening':'Registered'),
        ])):'No superagent connected'],
      ])),
    coverage?h('section',{class:'project-section','aria-labelledby':'project-contract'},h('h2',{id:'project-contract'},'Contract coverage'),
      h('p',null,coverage.summary),coverage.detail?h('p',null,coverage.detail):null,
      coverage.invariants?.length?list(coverage.invariants.map(({id:invariant,text,status,proof,detail})=>[
        h('strong',null,invariant), ' · '+text+' · '+titleCase(status)+' · ',
        proof?proofLink(proof):detail,
      ])):null,
      tests.size?h('section',null,h('h3',null,'Test results'),[...tests].map(([record,test])=>
        h('article',{id:'contract-test-'+record,tabIndex:-1,'data-desk-focus':'test:'+record},h('h4',null,'Test result '+record),
          spec([['Tags',test.tags.join(', ')],['Result',titleCase(test.status)]])))):null):null,
    h('section',{class:'project-section','aria-labelledby':'project-readiness'},h('h2',{id:'project-readiness'},'Readiness'),
      details?.readiness?.length?list(details.readiness.map(finding=>finding.line)):h('p',{role:'status'},details?.problem?'Readiness is unavailable.':'Reading the repository…')),
    h('section',{class:'project-section','aria-labelledby':'project-stats'},
      h('header',{class:'desk-section-heading'},h('h2',{id:'project-stats'},'Stats'),windowControl),
      metricRows(stats.slice(0,8)),
      h('h3',null,'Most frequent rejection classes'),
      classes.length?metricRows(classes):h('p',{class:'muted'},'No rejections in this window.'),
      h('h3',null,'Spend against budget'),
      spend.length?metricRows(spend):h('p',{class:'muted'},'Usage is unknown.'),
      chosen?h('section',{class:'project-drilldown',id:'project-metric',tabIndex:-1,'data-desk-focus':'drilldown','aria-label':'Tickets for '+chosen.label},
        h('h3',null,chosen.label),
        chosen.tickets.length?list(chosen.tickets.map(({goal,outcome,status})=>{
          const row=queueRow(goal,outcome), hash=new URLSearchParams({detail:goal.id,metric:chosen.id});
          if(outcome)hash.set('ticket',outcome.key);
          return [h('a',{href:'#'+hash,'data-desk-focus':'drill:'+goal.id+'/'+(outcome?.key??''),onclick:event=>{
            if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
            event.preventDefault();
            openTicket({detail:goal.id,ticket:outcome?.key});
          }},[row.ticket,row.title].filter(Boolean).join(' ')),h('span',{class:'muted'},' · '+status)];
        })):h('p',{class:'muted'},'No matching tickets.')):null),
    // A setup that could not be read brings no invariants, and none will follow.
    rulesState?rulesSection(h,{rules:details?.rules??(details?.problem?{problem:'The invariants could not be read.'}:undefined),state:rulesState,select:selectRules}):null,
  ];
}
