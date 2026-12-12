import {dashboardGoals,dashboardTickets,duration,queueRow} from './view.js';

const day = 86_400_000;
const number = new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const usd = new Intl.NumberFormat(undefined,{style:'currency',currency:'USD',maximumFractionDigits:4});
const amount = (unit,value) => unit==='usd'?usd.format(value):number.format(value)+' tokens';
const limits = limit => ['tokens','usd'].filter(unit=>limit?.[unit]!==undefined).map(unit=>amount(unit,limit[unit])).join(' / ');
const median = values => {
  const sorted = values.toSorted((a,b)=>a-b), upper = Math.floor(sorted.length/2);
  return sorted.length ? (sorted[upper]+sorted[Math.floor((sorted.length-1)/2)])/2 : undefined;
};
const workKey = ({goal,outcome}) => JSON.stringify([goal.id,outcome?.key]);

export function projectStats(snapshot, project, days, now=Date.parse(snapshot.at)) {
  const inWindow = date => Date.parse(date)>now-days*day && Date.parse(date)<=now;
  const tickets = dashboardTickets(snapshot).filter(({goal})=>goal.project===project)
    .map(ticket=>({...ticket,status:queueRow(ticket.goal,ticket.outcome).status}));
  const delivered = tickets.filter(({outcome,bucket})=>bucket==='delivered'&&inWindow(outcome.deliveredAt??outcome.since));
  const terminal = status => tickets.filter(ticket=>ticket.status===status&&inWindow(ticket.goal.endedAt??ticket.outcome.since));
  const rounds=delivered.filter(({outcome})=>outcome.reviewRounds!==undefined||outcome.reviews?.length)
    .map(ticket=>({ticket,value:ticket.outcome.reviewRounds??ticket.outcome.reviews.filter(row=>row.by==='Verifier'&&!row.contribution).length}));
  const times=delivered.flatMap(ticket=>{
    const {outcome}=ticket;
    const start=Date.parse(outcome.dispatchedAt??outcome.pipeline.find(step=>step.name==='Developer')?.at);
    const elapsed=Date.parse(outcome.deliveredAt??outcome.since)-start;
    return elapsed>=0?[{ticket,value:elapsed}]:[];
  });
  const rejections=tickets.flatMap(ticket=>(ticket.outcome.reviews??[])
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
    const value=['tokens','usd'].map(unit=>{
      const status=unit==='usd'?total.costStatus:total.usageStatus;
      // Dollar spend is always estimated from token usage at model prices; say so, and name models without a price.
      const notes=[...(unit==='usd'?['estimated']:[]),...(status==='partly unknown'?['partly unknown']:[]),
        ...(unit==='usd'&&total.unpricedModels?.length?['no price for '+total.unpricedModels.join(', ')]:[])];
      const usage=status==='unknown'||!hasRecords?'Unknown'+(unit==='usd'&&total.unpricedModels?.length?' (no price for '+total.unpricedModels.join(', ')+')':''):
        amount(unit,total[unit])+(notes.length?' ('+notes.join(', ')+')':'');
      return cap?.[unit]!==undefined?usage+' of '+amount(unit,cap[unit]):usage;
    }).join(' / ');
    // A finished run the provider reported nothing for is "usage unknown"; a run still in flight has not reported yet.
    const runs=count=>count+' run'+(count===1?'':'s');
    const pending=[...(total.unreported?[runs(total.unreported)+' usage unknown']:[]),...(total.inFlight?[runs(total.inFlight)+' in flight']:[])];
    const shown=pending.length?value+' · '+pending.join(', '):value;
    return {id,label,value:shown,tickets:[...tickets.values()]};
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

export function projectPage(h,{details,snapshot,id,days,now,windowControl,selection,selectMetric,openTicket}) {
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
    if(proof.kind==='test')return h('a',{href:'#contract-test-'+proof.record},'Test tag '+proof.name);
    const target={detail:coverage.goal,...(proof.run.outcome?{ticket:proof.run.outcome}:{}),check:proof.name};
    return h('a',{href:'#'+new URLSearchParams(target),onclick:event=>{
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
    'aria-label':label+' '+value,'aria-current':selection===id?'true':undefined,onclick:event=>{
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      selectMetric(id);
    }},value)]));
  return [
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
          ...(parallelism.stepDownAfterSeconds===undefined?[]:['Step down after '+parallelism.stepDownAfterSeconds+' s']),
          ...(setup.concurrency===undefined?[]:['Repository concurrency · '+setup.concurrency]),
        ])],
        ['Repair-round limit',String(setup.maxRepairRounds)],
        ['Triage',list([titleCase(triage.autonomy)+' autonomy',triage.autoApply?'Auto-apply enabled':'Auto-apply disabled',triage.narrowingRounds+' narrowing rounds'])],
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
        h('article',{id:'contract-test-'+record,tabIndex:-1},h('h4',null,'Test result '+record),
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
      chosen?h('section',{class:'project-drilldown',id:'project-metric',tabIndex:-1,'aria-label':'Tickets for '+chosen.label},
        h('h3',null,chosen.label),
        chosen.tickets.length?list(chosen.tickets.map(({goal,outcome,status})=>{
          const row=queueRow(goal,outcome), hash=new URLSearchParams({detail:goal.id,metric:chosen.id});
          if(outcome)hash.set('ticket',outcome.key);
          return [h('a',{href:'#'+hash,onclick:event=>{
            if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
            event.preventDefault();
            openTicket({detail:goal.id,ticket:outcome?.key});
          }},[row.ticket,row.title].filter(Boolean).join(' ')),h('span',{class:'muted'},' · '+status)];
        })):h('p',{class:'muted'},'No matching tickets.')):null),
  ];
}
