import {activitySummary,ago,approvalRequester,archivedCount,checkResults,checkSeconds,clock,dashboardGoals,dashboardSnapshot,detailsUnavailable,duration,figure,goalActionState,goalStatus,goalWideActions,GRAPH,graphLayers,graphLayout,graphNode,isLong,liveRows,outcomeCase,outcomeStatus,ownerCases,phaseOf,primaryOwnerCase,PHASES,pipelineLanes,pipelineMarkers,projectBlocks,projectTicketReason,projectTickets,releaseFooter,repairLabel,richText,since,splitProgress,staleness,stepDuration,ticketFindings,ticketLabel,ticketRuns,ticketStatusItem,trackerLinks,withEarlier,workerOutput,working,wrapLayers} from '/view.js';
import {desktopDashboard} from '/desktop.js';
import {notificationSettings} from '/notifications.js';
import {machineLeaseRow} from '/view.js';
import {superagentDecisionLink,superagentWarnings,renderSuperagentPage} from '/superagent-view.js';

// Keep references to the static shells so only the active layout is attached to the document.
const layoutNodes = new Map();
const layoutSlots = new Map(['desktop','home','tabs-wrap','projects-page','whats-new-page','superagent-page'].map(id=>{
  const node = document.getElementById(id), anchor = document.createComment(id);
  node.before(anchor);
  for (const element of [node,...node.querySelectorAll('[id]')]) layoutNodes.set(element.id,element);
  return [id,{node,anchor}];
}));
const $ = id => document.getElementById(id) ?? layoutNodes.get(id);
const theme = new URLSearchParams(location.search).get('theme');
if (theme==='dark'||theme==='light') document.documentElement.dataset.theme = theme;
// Cookie domains ignore ports. This second value stays in browser storage for this exact origin.
const ownerProof=location.hash.match(/^#owner=([A-Za-z0-9_-]{43})$/)?.[1];
if (ownerProof) history.replaceState(history.state,'',location.pathname+location.search);
if (ownerProof) try {localStorage.setItem('hf-owner-origin',ownerProof);} catch {/* This page still has the proof. */}
function ownerHeaders() {
  let proof=ownerProof;
  try {proof=localStorage.getItem('hf-owner-origin')??proof;} catch {/* Storage may be disabled. */}
  return proof?{'X-HF-Owner-Origin':proof}:{};
}

// ---------- small DOM helpers ----------
function h(tag, attributes, ...children) {
  const element = document.createElement(tag);
  for (const [name,value] of Object.entries(attributes??{})) {
    if (value==null || value===false) continue;
    if (name==='class') element.className = value;
    else if (name.startsWith('on')) element.addEventListener(name.slice(2),value);
    else if (name in element && name!=='list') element[name] = value;
    else element.setAttribute(name,value===true?'':value);
  }
  for (const child of children.flat()) if (child!=null && child!==false && child!=='') element.append(child);
  return element;
}
const external = (label, url, className='link') => {
  try {
    if (!url || !['http:','https:'].includes(new URL(url).protocol)) return null;
    return h('a',{href:url,target:'_blank',rel:'noreferrer',class:className},label);
  } catch {return null;}
};
const live = (from, prefix='', suffix='', compact=false) => from ? h('span',{class:'elapsed','data-since':from,'data-prefix':prefix,'data-suffix':suffix,
  'data-compact':compact?'true':undefined},prefix+since(from,Date.now(),compact)+suffix) : null;
const rich = text => richText(text).map(part=>part.bold?h('strong',null,part.text):part.text);
function chip(value) {
  return h('span',{class:'chip '+value.tone},h('span',{class:'chip-icon','aria-hidden':'true'},value.icon),value.label);
}
const ticketChips = (goal, outcome) => trackerLinks(goal,outcome).map(link=>external(link.text,link.url,'ticket'+(link.closed?' closed':'')));
const commitLink = commit => commit ? (commit.url ? external('commit '+commit.sha.slice(0,7),commit.url) :
  h('span',{class:'muted',title:'Local commit on the target branch; not pushed'},'commit '+commit.sha.slice(0,7))) : null;

/** Long text is clamped; one button reveals it. */
function message(text, key) {
  const long = isLong(text);
  const body = h('div',{class:'message'+(long&&!expanded.has(key)?' clamped':'')},rich(text));
  if (!long) return body;
  const toggle = h('button',{type:'button',class:'text-button','aria-expanded':String(expanded.has(key)),onclick:()=>{
    const open = !expanded.has(key);
    open ? expanded.add(key) : expanded.delete(key);
    body.classList.toggle('clamped',!open);
    toggle.textContent = open ? 'Show less' : 'Show more';
    toggle.setAttribute('aria-expanded',String(open));
  }},expanded.has(key)?'Show less':'Show more');
  return h('div',null,body,toggle);
}

// ---------- pipeline ----------
/** One line of plain help for every term a newcomer meets. */
export const HELP = {
  Planning:'The Orchestrator (the factory\'s planning agent) turns your request into tickets. Each of its answers is one turn.',
  'Ticket filed':'The ticket in your tracker (GitHub or Azure DevOps) that this work delivers and closes.',
  'Tickets filed':'The tickets in your tracker that this request was split into.',
  Developer:'An AI Developer implements the ticket in its own copy of the repository and commits a candidate.',
  Verifier:'An independent AI Verifier reviews the candidate against the ticket and the recorded architecture. It passes or rejects with findings.',
  Checks:'Your project\'s own check commands (tests, type checks) run on the candidate.',
  'Waiting for CI':'The configured remote pipeline runs on the reviewed candidate after its local checks pass.',
  Merged:'The verified candidate is merged into the target branch; the ticket is closed.',
  Tickets:'Each ticket runs its own Developer, Verifier, checks and merge, in dependency order.',
  'Final review':'After the last ticket, the Verifier reviews all tickets together against the whole request.',
  'Orchestrator triage':'The Orchestrator works out how the ticket can continue after repeated rejections.',
  'Ruling review':'The Verifier checks the proposed rule before it goes to you for a decision.',
  'Waiting for you':'The ticket is on hold until you respond to the request.',
  'Waited for you':'The ticket was on hold while the Factory waited for your response.',
  repair:'A repair round: the Verifier or a check rejected an attempt, and the same Developer got the findings and fixed them.',
  temporal:'Temporal is the engine that runs the factory\'s workflows durably; its page shows the raw run history.',
};
function helpFor(name) {
  if (/^Repair \d+$/.test(name)) return 'The same Developer fixes what the step before it rejected. '+HELP.repair;
  if (/^(Waiting for|Not started: waits for) #/.test(name)) return 'This ticket can start after its prerequisite tickets are delivered.';
  if (/^Waiting for provider limit\b/.test(name)) return 'The Factory resumes this ticket automatically when the provider limit resets.';
  return HELP[name] ?? '';
}
const stepAnchor = (owner, step) => 'step-'+owner+'-'+step.id;
const wide = new Set();
/** More than three repair rounds: the middle rounds fold into one step that opens on request. */
function folded(steps, owner) {
  const repairs = steps.flatMap((step,index)=>/^Repair \d+$/.test(step.name)?[index]:[]);
  if (repairs.length<=3 || wide.has(owner)) return steps;
  const from = repairs[0], to = repairs.at(-2), hidden = repairs.length-2;
  // The first attempt and the last two stay; so does every step where the ticket waited for the owner.
  const owners = steps.slice(from,to).filter(step=>step.owner);
  return [...steps.slice(0,from),{name:'… '+hidden+' more rounds …',state:'gap',gap:true},...owners,...steps.slice(to)];
}
function stepper(item, owner, compact=false, talk, card) {
  const lanes = pipelineLanes({...item,pipeline:folded(item.pipeline,owner)},card);
  const stepClass = {passed:'done',failed:'failed',running:'current',owner:'waiting owner',unreached:'todo',neutral:'neutral'};
  return h('ol',{class:'stepper'+(compact?' compact':''),'aria-label':'Pipeline'},lanes.flatMap(lane=>[
    lane.label?h('li',{class:'step-group'},h('h4',null,lane.label)):null,
    ...lane.steps.map((step,index)=>{
      if (step.gap) return h('li',{class:'step gap'},h('span',{class:'dot','aria-hidden':'true'},'…'),
        h('button',{type:'button',class:'text-button step-name',onclick:()=>{wide.add(owner);render();}},step.name.replace(/^… | …$/g,'')));
      const [glyph,description] = pipelineMarkers[step.marker];
      const name = h('span',{class:'step-name'},step.name,h('span',{class:'visually-hidden'},' ('+description+')'));
      const anchor = (step.findings?.length||step.verdict)&&owner ? stepAnchor(owner,step) : step.name==='Planning'?talk:undefined;
      const time = stepDuration(step);
      const elapsed = step.at && (step.marker==='running'||step.current&&step.state==='waiting'&&!step.end);
      const details = [...new Set([step.verdict?.summary,...step.verdict?.points??[],...step.findings??[]].filter(Boolean))];
      const reason = step.reason && step.name==='Verifier'?'rejected: '+step.reason:step.reason;
      const rejection = reason ? kept(owner+':lane:'+(step.id??step.at??lane.label+':'+index)+':'+step.name,{class:'step-rejection'},
        h('summary',{class:'step-note failed-note'},reason),details.length?h('div',null,details.map(text=>h('p',null,text))):null) : null;
      const classes = stepClass[step.marker]+(step.owner&&step.marker!=='owner'?' owner':'')+(step.connected?' connected':'');
      return h('li',{class:'step '+classes,'data-marker':step.marker,'aria-current':step.current?'step':null,
        title:[helpFor(step.name),step.at?clock(step.at)+(step.end&&step.end!==step.at?' – '+clock(step.end):''):''].filter(Boolean).join('\n')},
        h('span',{class:'dot','aria-hidden':'true'},glyph),
        anchor?h('a',{href:'#'+anchor,class:'step-link',onclick:()=>reveal(anchor)},name):name,
        step.runUrl?external('CI run',step.runUrl):null,
        step.currentStatus?h('span',{class:'step-current'},step.currentStatus):null,
        h('span',{class:'step-meta'},elapsed?live(step.at):time),
        rejection ?? (step.note?h('span',{class:'step-note'},step.note):null));
    })
  ]));
}
/** Opens and scrolls to one entry of a story. */
function reveal(anchor) {
  queueMicrotask(()=>{const target = document.getElementById(anchor);if (target) {const row = target.closest('details.row');if (row) row.open = true;target.open = true;opened.add(anchor);target.scrollIntoView({block:'center'});target.querySelector('summary')?.focus({preventScroll:true});}});
}
function verdictBlock(verdict, key) {
  if (!verdict) return null;
  return h('div',{class:'verdict'},
    verdict.points.length?h('ul',{class:'points'},verdict.points.map((point,index)=>h('li',null,message(point,key+':p'+index)))):null,
    verdict.followUps.length?h('div',null,h('p',{class:'who'},'Follow-ups (not blocking)'),h('ul',{class:'points'},verdict.followUps.map(item=>h('li',null,item)))):null,
    verdict.details.length?kept(key+':method',{class:'method'},h('summary',null,'Details: method, revisions, what was read'),verdict.details.map((item,index)=>message(item,key+':d'+index))):null);
}
/** What happened, in order: every verdict and every failure with what the Developer then received. */
function story(steps, owner) {
  const told = steps.filter(step=>step.findings?.length || step.verdict);
  if (!told.length) return null;
  return h('ol',{class:'story','aria-label':'What happened'},told.map(step=>{
    const anchor = stepAnchor(owner,step);
    const failed = step.state==='failed';
    const headline = step.verdict ? step.verdict.summary : (step.note ?? step.name+' failed');
    const item = kept(anchor,{id:anchor,class:'story-item '+(failed?'failed':'passed')},
      h('summary',null,h('span',{class:'story-mark','aria-hidden':'true'},failed?'✕':'✓'),h('strong',null,step.name),
        h('span',{class:'story-head'},' '+headline),step.end?h('span',{class:'muted small'},' · '+clock(step.end)):null),
      h('div',{class:'story-body'},
        step.verdict?verdictBlock(step.verdict,anchor):null,
        step.findings?.length?h('div',{class:'callout repair'},h('p',{class:'callout-title'},failed?'What the Developer received for the repair:':'Findings'),
          step.findings.map((finding,index)=>message(finding,anchor+':f'+index))):null));
    return h('li',null,item);
  }));
}
/** The outcome in plain words, first on the ticket: what happened, why, the last finding, and what comes next. */
function verdictBanner(item) {
  const value = 'key' in item ? outcomeStatus(item) : goalStatus(item);
  if (!value.headlineText) return null;
  return h('div',{class:'verdict-banner '+value.tone,role:'note'},
    h('p',{class:'banner-line'},h('span',{class:'banner-mark','aria-hidden':'true'},value.icon),value.currentText),
    item.next&&item.state!=='delivered'?h('p',{class:'banner-next'},h('strong',null,'Next: '),item.next):null);
}
/** One row per review: number, verdict, time, the Verifier's own sentence; it opens to the evidence and what the Developer got. */
function reviewList(item, owner) {
  const reviews = item.reviews;
  if (!reviews?.length) return story(item.pipeline??[],owner);
  return [
    item.repeated?h('p',{class:'repeated'},h('strong',null,'Same rule rejected '+item.repeated.times+' times in a row: '),item.repeated.rule+
      '. Another repair of the same kind is unlikely to help: this ticket probably needs re-planning.'):null,
    h('ol',{class:'story review-list','aria-label':'Reviews'},reviews.map(review=>{
      const anchor = review.anchor ? stepAnchor(owner,{id:review.anchor}) : undefined, key = anchor ?? owner+':r'+review.review;
      const work = review.work ? stepDuration({...review.work,state:'done'}) : '', took = stepDuration({at:review.at,end:review.end,state:'done'});
      const times = [work?review.work.name+' '+work:'',took?(review.by==='Checks'?'checks ':'review ')+took:''].filter(Boolean).join(' · ');
      const node = kept(key,{id:anchor,class:'story-item review '+(review.pass?'passed':'failed')},
        h('summary',null,h('span',{class:'story-mark','aria-hidden':'true'},review.pass?'✓':'✕'),
          h('strong',null,review.contribution?review.contribution+' · Review '+review.review:review.by==='Checks'?'Checks':'Review '+review.review),
          h('span',{class:'review-verdict'},review.pass?'passed':review.by==='Checks'?'failed':'rejected'),
          review.end?h('span',{class:'muted'},'· '+clock(review.end)):null,
          times?h('span',{class:'muted small review-times'},'· '+times):null,
          h('span',{class:'story-head'},review.summary)),
        h('div',{class:'story-body'},
          review.rule?h('p',null,h('strong',null,'Rule: '),review.rule):null,
          review.evidence&&review.evidence!==review.summary?h('p',{class:'evidence'},h('strong',null,'Evidence: '),review.evidence):null,
          review.verdict?verdictBlock(review.verdict,key):null,
          !review.pass&&review.findings?.length?h('div',{class:'callout repair'},h('p',{class:'callout-title'},'What the Developer received for the repair:'),
            review.findings.map((finding,index)=>message(finding,key+':f'+index))):null));
      return h('li',null,node);
    })),
    ...(item.rules??[]).map(rule=>kept(owner+':rule:'+rule.index,{class:'method rule'},h('summary',null,'Full text of Invariant '+rule.index+': '+rule.title),h('p',{class:'message'},rule.text)))];
}
function repairBadge(item, owner) {
  const reviews = item.reviewRounds ? item.reviewRounds+' review round'+(item.reviewRounds===1?'':'s') : '';
  const repairs = repairLabel(item);
  const label = [reviews,repairs].filter(Boolean).join(' · ');
  if (!label) return null;
  const failing = (item.pipeline??[]).find(step=>step.state==='failed'&&(step.findings?.length||step.contribution&&step.verdict));
  const explain = repairs ? HELP.repair : 'Completed Verifier review rounds.';
  return failing ? h('a',{href:'#'+stepAnchor(owner,failing),class:'badge',title:explain,onclick:event=>{event.stopPropagation();reveal(stepAnchor(owner,failing));}},label)
    : h('span',{class:'badge',title:explain},label);
}
const asOf = at => at ? ' as of the last review ('+clock(at)+')' : '';
function acceptanceList(list, at) {
  if (!list?.length) return null;
  return h('div',{class:'acceptance'},h('p',{class:'who'},'Acceptance'+asOf(at)),h('ul',null,list.map(item=>h('li',{class:item.met===true?'met':item.met===false?'unmet':'open'},
    h('span',{class:'mark','aria-hidden':'true'},item.met===true?'✓':item.met===false?'✕':'○'),
    item.deferred?h('span',{class:'muted'},'Deferred · '):h('span',{class:'visually-hidden'},item.met===true?'met: ':item.met===false?'not met: ':'not judged yet: '),item.text))));
}
const INVARIANT = {held:['✓','held','met'],violated:['✕','violated','unmet'],changed:['↻','changed','unmet']};
/** A details element whose open state survives the live refresh. */
function kept(key, attributes, ...children) {
  const node = h('details',{...attributes,'data-disclosure-key':key,open:opened.has(key),
    ontoggle:()=>{if (node.isConnected) rememberDisclosure(node);}},...children);
  const summary = node.firstElementChild;
  if (summary?.localName==='summary') summary.dataset.keep = key;
  return node;
}
function rememberDisclosure(node) {
  const key = node.dataset.disclosureKey;
  if (node.open) opened.add(key);
  else opened.delete(key);
}
function replaceKeepingScroll(container, nodes) {
  const top = container.scrollTop, left = container.scrollLeft;
  const positions = new Map([...container.querySelectorAll('[data-scroll-key]')]
    .map(node=>[node.dataset.scrollKey,[node.scrollLeft,node.scrollTop]]));
  container.replaceChildren(...nodes);
  container.scrollLeft = left;
  container.scrollTop = top;
  for (const node of container.querySelectorAll('[data-scroll-key]')) {
    const position = positions.get(node.dataset.scrollKey);
    if (position) node.scrollTo(...position);
  }
}
/** The invariants the last review judged, broken first, each named by number and title; a row opens to its evidence and rule. */
function invariantList(list, at, owner) {
  if (!list?.length) return null;
  const rows = h('ul',{class:'invariant-rows'},list.map(item=>h('li',{class:INVARIANT[item.status][2]},
    kept(owner+':inv'+item.index,{class:'invariant'},
      h('summary',null,h('span',{class:'mark','aria-hidden':'true'},INVARIANT[item.status][0]),
        h('span',{class:'invariant-name'},item.name.replace(/^(Invariant \d+): /,'$1 · ')),
        h('span',{class:'invariant-status'},INVARIANT[item.status][1])),
      h('div',{class:'invariant-body'},
        h('p',{class:'evidence'},h('strong',null,'Evidence: '),item.evidence??h('span',{class:'muted'},'the Verifier gave none.')),
        item.rule?h('p',{class:'invariant-rule'},h('strong',null,'Rule: '),item.rule)
          :h('p',{class:'muted'},'The rule text this review received was not retained.'))))));
  const collapsed = list.length>4 && list.every(item=>item.status==='held');
  const who = h('p',{class:'who',title:'The recorded architecture rules (ARCHITECTURE.md). The Factory rejects any violated one, and any changed one the ticket did not set out to change.'},'Architecture invariants'+(collapsed?'':asOf(at)));
  // All held: one line that opens to the list.
  if (collapsed)
    return h('div',{class:'acceptance invariants'},who,kept(owner+':invariants',{class:'invariant-all'},
      h('summary',null,'All '+list.length+' invariants held ✓'+(at?' (as of the last review '+clock(at)+')':'')),rows));
  return h('div',{class:'acceptance invariants'},who,rows);
}
function checkTimeLine(time, showTime) {
  if (!time) return null;
  const trend = time.trend?.length>1 ? time.trend : [];
  const both = trend.some(item=>item.full!==undefined);
  if (!showTime&&!trend.length&&!time.over.length&&!time.flaky.length) return null;
  return h('div',{class:'check-time'+(time.over.length||time.flaky.length?' warn':'')},
    showTime?h('p',null,'Check time: fast '+checkSeconds(time.fast)+(time.full!==undefined?', full '+checkSeconds(time.full):'')):null,
    ...time.over.map(item=>h('p',{class:'warning'},'⚠ '+item)),
    ...time.flaky.map(name=>h('p',{class:'warning'},'⚠ flaky: '+name+' failed, then passed on the identical candidate')),
    trend.length?h('p',{class:'trend'},'Recent delivery check times ('+(both?'fast / full':'fast')+', oldest first): '+
      trend.map(item=>checkSeconds(item.fast)+(both?' / '+checkSeconds(item.full):'')).join(' · ')):null);
}
function checkResultsBlock(item, showEmpty=false) {
  const {lines,total} = checkResults(item);
  const timing = checkTimeLine(item.checkTime,!total);
  if (!showEmpty&&!lines.length&&!timing) return null;
  return h('div',{class:'check-results'},
    lines.length?h('ul',null,lines.map(line=>h('li',null,line))):showEmpty&&!timing?h('p',{class:'muted'},'No check runs recorded.'):null,
    total?h('p',{class:'check-total'},'Total check time: '+total):null,timing);
}
function finishedWorkerBlock(item) {
  const output = workerOutput(item);
  if (!output.length) return null;
  return h('div',{class:'finished-worker-output'},output.some(entry=>entry.role)
    ? h('ul',null,output.map(entry=>h('li',null,h('strong',null,entry.role),' · '+entry.text)))
    : h('p',{class:'muted'},output[0].text));
}
function findingsBlock(item, showEmpty=false) {
  const {lines,empty} = ticketFindings(item);
  if (!lines.length&&!showEmpty) return null;
  return h('div',{class:'ticket-findings'},lines.length?h('ul',null,lines.map(line=>h('li',null,line))):h('p',{class:'muted'},empty));
}
function ticketEvidence(heading, content) {
  return content?h('section',{class:'ticket-evidence'},h('h4',null,heading),content):null;
}
function conversation(goal) {
  if (!goal.conversation?.length) return null;
  const key = 'talk-'+goal.id;
  const turns = goal.conversation.filter(item=>item.role==='assistant').length;
  return kept(key,{id:key,class:'method talk'},
    h('summary',null,'What was asked and agreed in planning ('+turns+' Orchestrator turn'+(turns===1?'':'s')+')'),
    goal.conversation.map((item,index)=>h('div',{class:'turn '+item.role},h('p',{class:'who'},item.role==='user'?'You':'Orchestrator'),message(item.text,key+':'+index))));
}

// ---------- actions ----------
const pending = new Map();
const inFlight = new Set();
const actionKey = (goal, kind, extra) => JSON.stringify([goal?.id ?? (kind==='new'?'':extra.project) ?? '',
  goalWideActions.has(kind)?'':extra.outcome ?? goal?.outcomeKey ??
    (['approve','decline'].includes(kind)?approvalRequester(goal)?.key:undefined) ?? extra.name ?? extra.event ?? '',kind]);
const actionAttrs = key => key ? {'data-action-key':key,disabled:inFlight.has(key)} : {};
function setActionPending(key, active) {
  if (active) inFlight.add(key);
  else inFlight.delete(key);
  for (const button of document.querySelectorAll('button[data-action-key]')) {
    if (button.dataset.actionKey===key) button.disabled = active;
  }
}
async function withAction(key, run) {
  if (inFlight.has(key) || !$('signedout').hidden) return false;
  setActionPending(key,true);
  try {return await run();}
  finally {setActionPending(key,false);}
}
const actionItem = (goal,kind,extra,display) => ({...display,key:actionKey(goal,kind,extra),run:()=>act(goal,kind,extra)});
let ownerEpoch = 0;
/** The ticket an action concerns, or the labels of a whole request. */
function actionTargetLabel(goal) {
  if (goal?.actionLabel) return goal.actionLabel;
  const key = goal?.outcomeKey;
  if (key!==undefined) {
    const outcome = goal.outcomes?.find(item=>item.key===key);
    return outcome ? ticketLabel(outcome) : key;
  }
  return goal?.title || 'this request';
}
function ticketActionScope(goal, outcome) {
  if (!outcome) return goal;
  return {...goal,outcomeKey:outcome.key,title:outcome.title||ticketLabel(outcome),tickets:outcome.ticket?[outcome.ticket]:[],
    approval:outcome.approval,actions:goal.outcomes.length>1 ? (goal.actions??[]).filter(kind=>['pause','resume','cancel'].includes(kind)) : goal.actions};
}
const UNDO_MS = 8000;
const act = (goal,kind,extra={}) => withAction(actionKey(goal,kind,extra),()=>postAction(goal,kind,extra));
async function postAction(goal, kind, extra) {
  const epoch = ownerEpoch;
  let confirmText = {cancel:'Cancel this goal? Running workers stop and its tickets stay open.',discard:'Discard this draft? The Orchestrator conversation is closed.',
    retry:'Run '+actionTargetLabel(goal)+' again? The Orchestrator delivers that ticket once more.',
    dismiss:'Dismiss '+actionTargetLabel(goal)+' from Needs you?'+(goal?.wholeGoalHold?'':' The ticket stays open in your tracker.')}[kind];
  if(kind==='continue-dependants'){
    const continuation=goal?.dependentContinuation;
    if(!continuation?.source?.title||!continuation.tickets?.length)return false;
    const {count,source,tickets}=continuation;
    confirmText=`Continue ${count} dependent ${count===1?'ticket':'tickets'} from “${source.title}”?\n\n`+
      tickets.map(({label,title})=>`${label} ${title}`).join('\n');
  }
  if (confirmText && !confirm(confirmText)) return false;
  try {
    if (kind==='dismiss') {
      const send = await new Promise(resolve=>{
        const timer = setTimeout(()=>resolve(true),UNDO_MS);
        toast('Dismissed '+actionTargetLabel(goal)+'.','ok',{label:'Undo',run:()=>{
          clearTimeout(timer);toast('Kept '+actionTargetLabel(goal)+' under Needs you.','ok');resolve(false);
        }},UNDO_MS);
      });
      if (!send || epoch!==ownerEpoch) return false;
    }
    const response = await fetch('/api/action',{method:'POST',headers:{...ownerHeaders(),'Content-Type':'application/json'},
      body:JSON.stringify({kind,intake:goal?.id,revision:goal?.revision,...extra}),signal:AbortSignal.timeout(30_000)});
    const result = await response.json().catch(()=>({ok:false,message:'The dashboard did not answer.'}));
    if (epoch!==ownerEpoch) return false;
    if (result.signedOut) {
      expireSession(result);
      return false;
    }
    toast(result.message,result.ok?'ok':'error');
    if (result.ok && goal) pending.set(goal.id,{text:result.message,at:Date.now(),outcome:extra.outcome,before:goalActionState(goal)});
    if (result.ok && kind==='reply' && replies.get(goal.replyKey)===extra.text) replies.delete(goal.replyKey);
    lastBody = '';
    await poll(true);
    return result.ok && epoch===ownerEpoch;
  } catch {
    if (epoch===ownerEpoch) {
      toast('The dashboard did not answer. Is it still running?','error');
      await poll(true);
    }
    return false;
  }
}
function toast(text, tone, action, ms=6000) {
  const element = $('toast');
  element.replaceChildren(text,...(action?[' ',h('button',{type:'button',class:'toast-action',onclick:()=>{action.run();}},action.label)]:[]));
  element.dataset.tone = tone;element.classList.add('show');element.classList.toggle('actionable',!!action);
  clearTimeout(toast.timer);
  toast.timer = setTimeout(()=>element.classList.remove('show'),ms);
}
const replies = new Map();
function submitShortcut(event, form) {
  if (event.key!=='Enter' || !(event.ctrlKey||event.metaKey)) return;
  event.preventDefault();
  if (!event.repeat) form.requestSubmit();
}
const replyId = (key, inSheet) => 'reply-'+(inSheet?'sheet-':'card-')+encodeURIComponent(key);
function replyForm(goal, inSheet) {
  const id = replyId(goal.replyKey,inSheet);
  const area = h('textarea',{id,name:'reply',rows:2,placeholder:'Type your answer…','data-keep':id,value:replies.get(goal.replyKey)??'',
    oninput:()=>replies.set(goal.replyKey,area.value),
    onkeydown:event=>submitShortcut(event,form)});
  const send = h('button',{type:'submit',class:'primary',...actionAttrs(actionKey(goal,'reply',{}))},'Send reply');
  const form = h('form',{class:'reply',onsubmit:event=>{
    event.preventDefault();
    if (area.value.trim()) void act(goal,'reply',{text:area.value});
    else area.focus();
  }},h('label',{for:id,class:'visually-hidden'},'Your reply to the Orchestrator'),area,send);
  return form;
}
// ---------- the action area: one component wherever actions appear ----------
/**
 * One primary (full width on a phone) with its one-line why underneath; secondary actions as equal buttons, at most three;
 * rare and destructive ones, and any beyond three, behind More. Items can include the exact amendment an answer applies.
 */
function actionBar(items, label, showAlternatives=false) {
  if (!items.length) return null;
  const primary = items.find(item=>item.primary);
  const common = items.filter(item=>item!==primary && !item.rare && !item.danger);
  const shown = common.slice(0,3), hidden = [...common.slice(3),...items.filter(item=>item!==primary && (item.rare||item.danger))];
  const button = (item, tone) => h('button',{type:'button',class:tone,title:item.why??'','aria-description':item.amendment,...actionAttrs(item.key),
    onclick:event=>void item.run(event.currentTarget)},item.label);
  const amendment = item => item.amendment?h('span',{class:'action-amendment'},item.amendment):null;
  return h('div',{class:'action-bar',role:'group','aria-label':label},
    primary ? h('div',{class:'action-primary'},button(primary,'primary'),
      primary.why||primary.amendment?h('p',{class:'action-why'},primary.why,amendment(primary)):null) : null,
    shown.length||hidden.length ? h('div',{class:'action-secondary'},
      shown.map(item=>item.amendment||showAlternatives?h('div',{class:'action-option'},button(item,'secondary'),
        showAlternatives?h('p',{class:'action-why'},item.why):amendment(item)):button(item,'secondary')),
      hidden.length?moreMenu(hidden,label):null) : null);
}
/** More: the rare actions as a short menu; each says what it does. */
function moreMenu(items, label) {
  const menu = kept('more:'+JSON.stringify(items.map(item=>[item.cardKey,item.key,item.label])),{class:'more-menu'},
    h('summary',{class:'secondary','aria-label':'More actions'+(label?': '+label:'')},h('span',{'aria-hidden':'true'},'More ⋯')),
    h('div',{class:'more-list',role:'menu'},items.map(item=>h('button',{type:'button',role:'menuitem',class:item.danger?'danger':'secondary',...actionAttrs(item.key),
      onclick:event=>{menu.open = false;void item.run(event.currentTarget);}},h('span',{class:'more-label'},item.label),
      item.why?h('span',{class:'more-why'},item.why):null,item.amendment?h('span',{class:'action-amendment'},item.amendment):null))));
  menu.addEventListener('keydown',event=>{if (event.key==='Escape' && menu.open) {event.stopPropagation();menu.open = false;menu.querySelector('summary').focus();}});
  return menu;
}
const approvalExtra = goal => ({invocation:goal.approval?.invocation,thread:goal.approval?.thread,request:goal.approval?.requestId});
const ownerTarget = card => ({detail:card.goal.id,ticket:card.ticketKey,needKey:card.key});
/** A need's suggestion as an action-bar item. */
function suggestionItem(goal, card, suggestion) {
  const kind = suggestion.action, outcome = card.outcome?.key;
  const display = {label:suggestion.label,why:suggestion.why,primary:suggestion.primary,rare:suggestion.rare,
    cardKey:card.key,amendment:kind==='amend'?suggestion.text:undefined};
  switch (kind) {
    case 'answer': return {...display,run:()=>openSheet({...ownerTarget(card),focus:'reply'})};
    case 'review': return {...display,run:()=>openSheet({...ownerTarget(card),ticket:outcome??approvalRequester(goal)?.key,focus:'approval'})};
    case 'compose': return {...display,run:()=>openSheet({start:goal.project,text:suggestion.text??''})};
    case 'reply': return actionItem(goal,kind,{text:suggestion.text},display);
    case 'recheck': return actionItem(goal,kind,{outcome:suggestion.outcome??outcome??(goal.aggregateHold?undefined:goal.recheck),
      hold:suggestion.hold},display);
    case 'amend': return actionItem(goal,kind,{outcome,hold:suggestion.hold,answer:suggestion.answer},display);
    case 'retry': return actionItem(goal,kind,{text:goal.reason,outcome},display);
    case 'continue-dependants': return actionItem(goal,kind,{offer:goal.dependentContinuation?.id},display);
    case 'approve': case 'decline': return actionItem(goal,kind,approvalExtra(goal),display);
    default: return actionItem(goal,kind,{},display);
  }
}
/** What happened in one sentence, the latest findings when they matter, and the ways out. */
function needBlock(entry, inSheet=false) {
  const {content,controls,question,showQuestion,notice,reply,approval} = entry;
  const goal = {...ticketActionScope(entry.goal,entry.outcome),approval,replyKey:entry.key,
    actionLabel:entry.outcome||notice?entry.label:undefined,
    wholeGoalHold:!entry.outcome&&goalStatus(entry.goal,entry).wholeGoalHold};
  const items = controls.map(suggestion=>suggestionItem(goal,entry,suggestion));
  const questionBlock = showQuestion ? h('div',{class:'orchestrator'},h('p',{class:'who'},'Orchestrator'),
    message(question,replyId(entry.key,inSheet)+':question')) : null;
  const answerBox = reply?replyForm(goal,inSheet):null;
  if (notice) return h('div',{class:'need','data-need':content.kind},h('p',{class:'need-summary'},notice),actionBar(items,entry.label),questionBlock,answerBox,
    inSheet?approvalBlock(goal,entry.approvalControls):null);
  const measurement = inSheet&&content.autoApply ? h('p',{class:'hint'},
    'Would have applied: '+(content.autoApply.wouldApply?'yes':'no')+' · '+content.autoApply.reason) : null;
  if(content.ruleCard){
    const card=content.ruleCard;
    const buttons=items.map(item=>({...item,amendment:undefined}));
    const ask=buttons.find((_,index)=>controls[index].action==='compose');
    const ruleKey='rule:'+entry.key;
    const fullRule=kept(ruleKey,{class:'full-rule'},
      h('summary',null,'Show the full rule'),h('div',{'data-scroll-key':ruleKey},card.fullRule));
    return h('div',{class:'need need-rule','data-need':content.kind},
      ...card.summary.map(line=>h('p',{class:'need-summary'},line)),
      h('p',{class:'rule-note'},card.why),
      content.recheckReason?h('p',{class:'rule-note'},content.recheckReason):null,
      actionBar(buttons.filter(item=>item!==ask),entry.label,true),
      ask?h('button',{type:'button',class:'text-link',onclick:event=>void ask.run(event.currentTarget)},ask.label):null,
      h('p',{class:'rule-note'},card.blocked),fullRule,questionBlock,answerBox,measurement);
  }
  return h('div',{class:'need need-'+content.kind,'data-need':content.kind},
    h('p',{class:'need-summary'},content.summary),
    content.recheckReason?h('p',{class:'rule-note'},content.recheckReason):null,
    content.findings?.length?h('ul',{class:'need-findings'},content.findings.map(line=>h('li',null,line))):null,
    actionBar(items,entry.label),questionBlock,answerBox,inSheet?approvalBlock(goal,entry.approvalControls):null,measurement);
}
/** The goal's own controls (pause, resume, cancel, the worker terminal) that its need does not already offer. */
function controls(goal, inline=false, cases=[]) {
  const covered = new Set(cases.flatMap(card=>card.controls.map(item=>item.action)));
  const outcome = goal.outcomeKey ?? cases[0]?.outcome?.key;
  const recheckOutcome = outcome ?? (goal.aggregateHold?undefined:goal.recheck);
  const recheck = {outcome:recheckOutcome,hold:recheckOutcome
    ? goal.outcomes?.find(item=>item.key===recheckOutcome)?.hold : goal.aggregateHold?.id};
  const words = {pause:['Pause','Workers stop at their next safe point.'],resume:['Resume','Workers continue where they stopped.'],open:['Open terminal','The live worker terminal in Herdr.'],
    cancel:['Cancel goal','Running workers stop and its tickets stay open.'],dismiss:['Dismiss','Keeps the ticket open and stops showing it here.'],
    discard:['Discard draft','Closes the Orchestrator conversation.'],start:['Start delivery',''],retry:['Run again',''],approve:['Approve',''],decline:['Decline',''],recheck:['Re-check','']};
  const items = (goal.actions??[]).filter(kind=>!['reply','approve','decline'].includes(kind) && !covered.has(kind) && words[kind]).map(kind=>
    actionItem(goal,kind,kind==='retry'?{text:goal.reason,outcome}:kind==='recheck'?recheck:{},
      {label:words[kind][0],why:words[kind][1]||undefined,primary:kind==='resume'||undefined,danger:kind==='cancel'||undefined,
        rare:['dismiss','discard'].includes(kind)||undefined}));
  if (!inline) return actionBar(items,'Controls for '+goal.title);
  const direct = items.filter(item=>['Pause','Resume','Cancel goal'].includes(item.label));
  const more = items.filter(item=>!direct.includes(item));
  return items.length?h('div',{class:'desk-controls','aria-label':'Run controls'},
    direct.map(item=>h('button',{type:'button',class:item.danger?'danger':'secondary',title:item.why,...actionAttrs(item.key),
      onclick:event=>void item.run(event.currentTarget)},item.label)),
    actionBar(more,'Controls for '+goal.title)):null;
}
function note(goal) {
  const entry = pending.get(goal.id);
  if (!entry || goal.outcomeKey && entry.outcome && entry.outcome!==goal.outcomeKey) return null;
  // The note lasts until the goal itself shows the effect.
  if (Date.now()-entry.at>90_000 || goalActionState(goal)!==entry.before) {pending.delete(goal.id);return null;}
  return h('p',{class:'pending'},h('span',{class:'spinner','aria-hidden':'true'}),entry.text);
}

// ---------- cards ----------
const MODE = {yolo:['full access','Workers run with full access and no approval prompts (permissions.yolo).'],
  mixed:['mixed','Some live workers have full access and others run in the Codex sandbox.'],
  sandboxed:['sandboxed','Codex workers run in their sandbox and ask before anything outside it; the request shows under Needs you (--no-yolo or permissions.yolo false).']};
function head(goal, extra, value, outcome) {
  // Status and ticket numbers read first on one line; the title follows.
  return h('div',{class:'card-head'},h('span',{class:'head-tags'},chip(value),!value.wholeGoalHold&&ticketChips(goal,outcome)),
    h('h3',{class:'title'},h('span',null,goal.title)),
    h('span',{class:'project'},goal.projectName),
    goal.active&&goal.permission?h('span',{class:'mode '+goal.permission,title:MODE[goal.permission][1]},MODE[goal.permission][0]):null,extra);
}
/** What a waiting worker asks for, word for word, with the deadline after which the Factory declines it. */
function approvalBlock(goal, buttons) {
  const asked = goal.approval;
  if (!asked) return null;
  const requester = approvalRequester(goal);
  const name = requester && ticketLabel(requester);
  return h('div',{class:'callout approval'},h('p',{class:'callout-title',tabindex:'-1'},asked.role+(name?' on '+name:'')+' asks for approval'),
    asked.cwd?h('p',{class:'muted small'},'In '+asked.cwd):null,
    asked.command?h('pre',{class:'command'},asked.command):null,
    asked.scopes?h('div',null,h('p',{class:'who'},'Requested permissions'),h('pre',{class:'command'},asked.scopes)):null,
    asked.truncated?h('p',{class:'warning'},'⚠ Too long to show in full here, so it cannot be approved here: answer it in the worker terminal.'):null,
    asked.answered?h('p',{class:'pending'},h('span',{class:'spinner','aria-hidden':'true'}),'Your '+(asked.answered==='accept'?'approval':'decline')+' was sent; waiting for the worker.'):null,
    asked.reason?h('p',null,h('strong',null,'Reason: '),asked.reason):null,
    asked.until?h('p',{class:'muted small'},'Declined automatically at '+clock(asked.until)+' if nobody answers.'):null,
    // The answer comes after the exact request: the command, where it runs, what it asks for and which ticket.
    buttons.length?actionBar(buttons.map(({action,...display})=>actionItem(goal,action,approvalExtra(goal),display)),'Answer the approval'):null);
}
function links(goal, wholeGoalHold=false) {
  const single = goal.outcomes.length===1 ? goal.outcomes[0] : undefined;
  return h('p',{class:'links'},!wholeGoalHold&&trackerLinks(goal).map(link=>external('Open '+link.text+' ↗',link.url)),
    commitLink(single?.commit),h('span',{title:HELP.temporal},external('Temporal run ↗',goal.temporal)));
}
function tail(value) {
  if (!value) return null;
  return h('p',{class:'tail'},h('span',{class:'tail-role'},value.role),h('span',{class:'tail-text'},value.text),value.at?h('span',{class:'muted'},' · ',live(value.at,'',' ago')):null);
}
/** Everything one ticket shows once opened: verdict first, the strip, live work, reviews, then the checklists as of the last review. */
function memoryUsageLine(usage) {
  return usage?h('p',{class:'muted'},'Last worker · '+usage.graphCalls+' graph calls (attempted) vs '+usage.shellReads+' shell reads',
    Number.isFinite(usage.graphToShellRatio)?' ('+usage.graphToShellRatio.toFixed(2)+' per shell read)':''):null;
}
function guardObservationLine(count) {
  return count?h('p',{class:'muted'},'Guard would have blocked '+count+' '+(count===1?'command':'commands')):null;
}
function ticketBody(item, owner, {strip=true,compact=true,reason=true,live=true,card}={}) {
  return [verdictBanner(item),
    item.narrowed?h('p',{class:'reason'},item.narrowed.loss):null,
    strip?stepper(item,owner,compact,undefined,card):null,live?tail(item.tail):null,
    reason&&item.reason&&!outcomeStatus(item).headlineText&&item.state!=='delivered'?h('p',{class:'reason'},item.reason):null,
    ticketEvidence('Worker output',finishedWorkerBlock(item)),
    item.decisions?.length?kept(owner+':decisions',{class:'decision-history'},h('summary',null,'Decision history'),item.decisions.map(decisionDetail)):null,
    ticketEvidence('Findings',findingsBlock(item)),
    reviewList(item,owner),
    acceptanceList(item.checklist,item.reviewedAt),invariantList(item.invariants,item.reviewedAt,owner),ticketEvidence('Check results',checkResultsBlock(item)),
    memoryUsageLine(item.codebaseMemoryUsage),guardObservationLine(item.observedGuardDenials)].flat();
}
/** One ticket of a split request: its own state, step, rounds and time, then its verdict and reviews. */
function outcomeRow(outcome, goal, activity, card=outcomeCase(goal,outcome)) {
  const value = outcomeStatus(outcome,card);
  const owner = goal.id+'-'+outcome.key;
  const order = outcome.after?.length ? 'after '+outcome.after.join(' and ') : 'runs first';
  const busy = ['running','waiting','queued','held'].includes(outcome.state);
  return h('li',{class:'outcome '+outcome.state,'data-goal':goal.id,'data-outcome':outcome.key},
    h('div',{class:'outcome-head'},chip(value),ticketChips(goal,outcome),
      h('span',{class:'outcome-title'},outcome.title||ticketLabel(outcome)),
      h('span',{class:'order',title:'Tickets run in dependency order; tickets with nothing left to wait for run in parallel.'},order),
      busy?h('span',{class:'outcome-step'},value.ruling?value.currentText:value.stepStatus,
        ['running','waiting'].includes(outcome.state)&&outcome.since?live(outcome.since,' · ','',phaseOf(outcome)==='needs-owner'):null):null,
      repairBadge(outcome,owner)),activity,
    ...ticketBody(outcome,owner,{card}),h('p',{class:'links'},commitLink(outcome.commit),external('Temporal run ↗',outcome.temporal)));
}
/** The tickets of a split request, in dependency order. */
function ticketTree(goal) {
  if (goal.outcomes.length<2) return null;
  return h('ol',{class:'outcomes','aria-label':'Tickets'},goal.outcomes.map(outcome=>outcomeRow(outcome,goal)));
}
// ---------- the tickets of a split request: List or Graph ----------
const VIEW_KEY = 'hf-request-view';
/** List or Graph, remembered on this device; List is the default. */
let requestView = (()=>{try {return localStorage.getItem(VIEW_KEY)==='graph' ? 'graph' : 'list';} catch {return 'list';}})();
function setRequestView(value) {
  requestView = value;
  try {localStorage.setItem(VIEW_KEY,value);} catch {/* Storage may be disabled; the choice lasts for this page. */}
  render();
}
/** The ticket whose detail is open under a request's graph, by goal. */
const picked = new Map();
function viewSwitch() {
  return h('div',{class:'view-switch',role:'group','aria-label':'Show the tickets as'},
    [['list','List'],['graph','Graph']].map(([value,word])=>h('button',{type:'button','aria-pressed':String(requestView===value),
      onclick:()=>{if (requestView!==value) setRequestView(value);}},word)));
}
/** A split request's tickets: the existing list, or the graph of what waits for what. */
function ticketSection(goal) {
  if (goal.outcomes.length<2) return null;
  return h('div',{class:'tickets'},h('div',{class:'tickets-head'},h('h4',null,'Tickets'),viewSwitch()),
    requestView==='graph' ? ticketGraph(goal) : ticketTree(goal));
}
/** Columns left to right when they fit; otherwise, and always at phone width, layers top to bottom. */
const graphFlow = layers => innerWidth<=640 || layers.length*236>Math.min(innerWidth,1180)-120 ? 'down' : 'across';
function ticketGraph(goal) {
  const {layers,edges} = graphLayers(goal.outcomes);
  const flow = graphFlow(layers);
  const runs = ticketRuns(view,goal);
  const byKey = new Map(goal.outcomes.map(outcome=>[outcome.key,outcome]));
  const nodes = new Map(goal.outcomes.map(outcome=>[outcome.key,graphNode(outcome,goal,runs)]));
  const rows = flow==='down' ? wrapLayers(layers,3,edges) : layers.map((keys,layer)=>({layer,keys}));
  const chosen = byKey.has(picked.get(goal.id)) ? picked.get(goal.id) : undefined;
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('class','graph-edges');svg.setAttribute('aria-hidden','true');
  const box = h('div',{class:'graph '+flow,role:'group','aria-label':'Tickets as a graph. An arrow from one ticket to another means the second waits for the first.'},svg,
    rows.map((row,index)=>h('div',{class:'graph-layer'+(index&&rows[index-1].layer===row.layer?' wrapped':'')},
      row.keys.map(key=>graphButton(goal,nodes.get(key),chosen)))));
  box.edges = edges.map(edge=>({...edge,met:nodes.get(edge.from).phase==='delivered'}));
  edgeWatch?.observe(box);
  const detail = chosen ? h('div',{class:'graph-detail','data-graph-detail':goal.id},
    h('button',{type:'button',class:'text-button graph-close',onclick:event=>pick(goal,chosen,event)},'Close '+(nodes.get(chosen).label||'ticket')+' detail'),
    h('ol',{class:'outcomes','aria-label':'Ticket detail'},outcomeRow(byKey.get(chosen),goal))) : null;
  return h('div',{class:'graph-view'},box,graphLegend([...nodes.values()],edges),detail);
}
/** Tapping a node opens that ticket's detail under the graph; tapping it again closes it. */
function pick(goal, key, event) {
  const section = event.currentTarget.closest('section')?.id;
  picked.get(goal.id)===key ? picked.delete(goal.id) : picked.set(goal.id,key);
  render();
  const scope = section ? $(section) : document;
  scope?.querySelector(`.graph-node[data-goal="${CSS.escape(goal.id)}"][data-node="${CSS.escape(key)}"]`)?.focus({preventScroll:true});
  scope?.querySelector(`[data-graph-detail="${CSS.escape(goal.id)}"]`)?.scrollIntoView({block:'nearest'});
}
function graphButton(goal, node, chosen) {
  const said = [node.label+' '+node.title,node.word,node.detail,node.round,node.runs>1?node.runs+' runs':'',node.now?'running now':''].filter(Boolean).join(', ');
  return h('button',{type:'button',class:'graph-node '+node.phase+(node.now?' current':''),'data-goal':goal.id,'data-node':node.key,
    'aria-pressed':String(chosen===node.key),'aria-label':said,title:said,onclick:event=>pick(goal,node.key,event)},
    node.now?h('span',{class:'graph-now','aria-hidden':'true'},'NOW'):null,
    h('span',{class:'graph-top','aria-hidden':'true'},h('span',{class:'graph-icon'},node.icon),h('span',{class:'graph-label'},node.label),
      node.runs>1?h('span',{class:'graph-runs'},'↻'+node.runs):null),
    h('span',{class:'graph-title','aria-hidden':'true'},node.title),
    h('span',{class:'graph-state','aria-hidden':'true'},node.word),
    node.detail?h('span',{class:'graph-wait','aria-hidden':'true'},node.detail):null,
    node.round?h('span',{class:'graph-round','aria-hidden':'true'},node.round):null);
}
const LEGEND = {delivered:'Delivered',running:'Running',repairing:'Repairing','in-progress':'In progress between worker steps',
  blocked:'Blocked, needs you','needs-owner':'Needs you for a Re-check or decision','waits-for-ticket':'Not started, waits for a ticket',
  'not-started':'Not started','external-wait':'Waits outside the Factory',paused:'Paused',stopped:'Stopped'};
/** One compact legend per graph, naming only what this graph shows. */
function graphLegend(nodes, edges) {
  const shown = new Set(nodes.map(node=>node.phase));
  return h('ul',{class:'graph-legend','aria-label':'Legend'},
    Object.keys(PHASES).filter(phase=>shown.has(phase)).map(phase=>h('li',{class:'legend-item '+phase},
      h('span',{class:'legend-swatch','aria-hidden':'true'},PHASES[phase].icon),LEGEND[phase])),
    nodes.some(node=>node.runs>1)?h('li',null,(most=>'↻'+most+': run '+most+' of the ticket')(Math.max(...nodes.map(node=>node.runs)))):null,
    edges.length?h('li',null,'A → B: B waits for A'):null);
}
/** Arrows follow the nodes wherever the layout puts them, and again whenever the graph changes size. */
const edgeWatch = typeof ResizeObserver==='function' ? new ResizeObserver(entries=>{
  for (const entry of entries) entry.target.isConnected ? drawEdges(entry.target) : edgeWatch.unobserve(entry.target);
}) : undefined;
function drawEdges(box) {
  const svg = box.querySelector(':scope > .graph-edges'), frame = box.getBoundingClientRect();
  if (!svg || !frame.width) return;
  // Main runs with the flow (x across, y down); cross runs along a layer.
  const across = box.classList.contains('across');
  const point = (main, cross) => across ? `${main} ${cross}` : `${cross} ${main}`;
  const place = new Map(), rows = [];
  for (const layer of box.querySelectorAll(':scope > .graph-layer')) {
    const nodes = [...layer.querySelectorAll('.graph-node')].map(node=>{
      const rect = node.getBoundingClientRect(), left = rect.left-frame.left+box.scrollLeft, top = rect.top-frame.top+box.scrollTop;
      const item = across ? {start:left,end:left+rect.width,from:top,to:top+rect.height} : {start:top,end:top+rect.height,from:left,to:left+rect.width};
      place.set(node.dataset.node,{...item,row:rows.length});
      return item;
    });
    rows.push({start:Math.min(...nodes.map(node=>node.start)),end:Math.max(...nodes.map(node=>node.end)),spans:nodes.map(node=>[node.from,node.to])});
  }
  const width = box.scrollWidth, height = box.scrollHeight, crossSize = across ? height : width;
  svg.setAttribute('width',String(width));svg.setAttribute('height',String(height));svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
  const edges = box.edges.filter(edge=>place.has(edge.from)&&place.has(edge.to));
  const centre = node => (node.from+node.to)/2;
  // Several arrows into or out of one node spread along its side instead of meeting in one point.
  const spread = (edge, end) => {
    const side = edges.filter(other=>other[end]===edge[end]);
    if (side.length<2) return 0;
    side.sort((a,b)=>centre(place.get(end==='to'?a.from:a.to))-centre(place.get(end==='to'?b.from:b.to)));
    const own = place.get(edge[end]);
    return (side.indexOf(edge)/(side.length-1)-.5)*Math.min((own.to-own.from)*.5,side.length*14);
  };
  // An arrow that passes a row runs through a gap between that row's nodes, never behind one.
  const channel = (rowsBetween, wanted) => {
    const free = at => at>2 && at<crossSize-2 && rowsBetween.every(row=>row.spans.every(([from,to])=>at<from-3||at>to+3));
    const gaps = rowsBetween.flatMap(row=>row.spans.flatMap(([from,to],index)=>[index ? (row.spans[index-1][1]+from)/2 : from-8,to+8]));
    return gaps.filter(free).sort((a,b)=>Math.abs(a-wanted)-Math.abs(b-wanted))[0];
  };
  const svgPath = (d, kind, edge) => {
    const path = document.createElementNS('http://www.w3.org/2000/svg','path');
    path.setAttribute('d',d);path.setAttribute('class',kind);path.dataset.edge = edge.from+'>'+edge.to;
    return path;
  };
  svg.replaceChildren(...edges.flatMap(edge=>{
    const from = place.get(edge.from), to = place.get(edge.to);
    const m1 = from.end, c1 = centre(from)+spread(edge,'from'), m2 = to.start-1, c2 = centre(to)+spread(edge,'to');
    const lane = to.row>from.row+1 ? channel(rows.slice(from.row+1,to.row),(c1+c2)/2) : undefined;
    let line;
    if (lane===undefined) {
      const mid = (m1+m2)/2;
      line = `M${point(m1,c1)}C${point(mid,c1)} ${point(mid,c2)} ${point(m2,c2)}`;
    } else {
      const a = (rows[from.row].end+rows[from.row+1].start)/2, b = (rows[to.row-1].end+rows[to.row].start)/2;
      line = `M${point(m1,c1)}C${point((m1+a)/2,c1)} ${point((m1+a)/2,lane)} ${point(a,lane)}L${point(b,lane)}C${point((b+m2)/2,lane)} ${point((b+m2)/2,c2)} ${point(m2,c2)}`;
    }
    const head = `M${point(m2-9,c2-5)}L${point(m2,c2)}L${point(m2-9,c2+5)}Z`;
    return [svgPath(line,'graph-edge '+(edge.met?'met':'open')+(edge.back?' back':''),edge),svgPath(head,'graph-head',edge)];
  }));
}
function splitLine(goal) {
  if (!goal.split) return null;
  return h('div',{class:'split'},h('p',{class:'split-line'},h('strong',null,'1 request · '+goal.split.count+' tickets'),' · '+splitProgress(goal)+
    (goal.startedAt?' · '+(goal.endedAt?'took '+duration(Date.parse(goal.endedAt)-Date.parse(goal.startedAt)):'for '+since(goal.startedAt)):'')),
    kept('split-method:'+goal.id,{class:'method split-more'},h('summary',null,'How a split request runs'),
      h('p',null,'The tickets run in dependency order, each with its own Developer, Verifier and checks; tickets with nothing left to wait for run in parallel. A final review checks them together.'+
        (goal.split.route?' Route: '+goal.split.route+'.':''))));
}
const goalPipeline = (goal, single) => ({...ticketStatusItem(goal),pipeline:goal.pipeline,rulingSteps:single?.rulingSteps});
function runningCard(goal, activity, cases, card) {
  const single = goal.outcomes.length===1 ? goal.outcomes[0] : undefined;
  const owner = single?goal.id+'-'+single.key:goal.id;
  const value = single ? outcomeStatus(ticketStatusItem(goal),card) : goalStatus(goal,card);
  return h('article',{class:'card goal '+value.tone,'aria-label':goal.title},
    head(goal,goal.startedAt?h('span',{class:'muted small'},'started '+ago(goal.startedAt)):null,value,single),
    splitLine(goal),
    // A split request's tickets each show their own step; the request shows only its own progress.
    // A split request shows its own progress; each ticket says what it is doing, once.
    h('p',{class:'now'},h('span',{class:'now-step'},single&&value.ruling?value.currentText:single||!goal.split?value.stepStatus:splitProgress(goal)),
      goal.since?live(goal.since,'for '):null,repairBadge(single??goal,owner)),activity,
    note(goal),
    single?verdictBanner(single):verdictBanner(goal),
    stepper(goalPipeline(goal,single),owner,false,goal.conversation?.length?'talk-'+goal.id:undefined,card),
    goal.workers?.length?h('ul',{class:'muted small','aria-label':'Live worker models'},goal.workers.map(worker=>
      h('li',null,(worker.name??worker.role[0].toUpperCase()+worker.role.slice(1))+' · '+worker.model+' ('+worker.cli+(worker.reasoning?', '+worker.reasoning:'')+')'))):null,
    tail(goal.tail),
    goal.reason&&!value.headlineText?h('p',{class:'reason'},goal.reason):null,
    goal.next&&goal.state!=='running'&&!goalStatus(goal).headlineText?h('p',{class:'next'},h('strong',null,'Next: '),goal.next):null,
    single?ticketBody(single,owner,{strip:false,reason:false,live:false}).slice(1):null,
    ticketSection(goal),
    single?null:story(goal.pipeline,goal.id),
    conversation(goal),
    h('div',{class:'card-foot'},controls(goal,false,cases),links(goal)));
}
/** In a split request, the ticket that needs the owner, named inside the request. */
function needsTicket(goal, cases) {
  if (goal.outcomes.length<2) return null;
  const ticket = primaryOwnerCase(cases.filter(card=>card.outcome))?.outcome;
  if (!ticket) return null;
  const held = goal.outcomes.filter(outcome=>outcome.state==='held').map(ticketLabel);
  return h('p',{class:'needs-ticket'},'In this request: ',...ticketChips(goal,ticket),' ',ticket.title||ticketLabel(ticket),
    held.length?h('span',{class:'muted'},' · '+held.join(' and ')+' wait for it and did not start'):null);
}
function needsCard(goal, cases, card) {
  const single = goal.outcomes.length===1 ? goal.outcomes[0] : undefined;
  const asking = goal.state==='question' && !goal.outcomeKey;
  const owner = single?goal.id+'-'+single.key:goal.id;
  const value = single ? outcomeStatus(ticketStatusItem(goal),card) : goalStatus(goal,card);
  return h('article',{class:'card goal attention','aria-label':goal.title},
    head(goal,single&&phaseOf(single)==='needs-owner'?h('span',{class:'muted small'},value.stepStatus,live(single.since,' · ','',true)):
      h('span',{class:'muted small'},asking?'asked '+ago(goal.since):'stopped '+ago(goal.endedAt??goal.since)),value,single),
    !asking?splitLine(goal):null,
    note(goal),
    needsTicket(goal,cases),
    !asking?verdictBanner(single??goal):null,
    goal.reason&&!goal.approval&&!value.headlineText?h('p',{class:'reason'},h('strong',null,'Why: '),goal.reason):null,
    goal.next&&!value.headlineText?h('p',{class:'next'},h('strong',null,'What to do: '),goal.next):null,
    !asking&&goal.pipeline.length?stepper(goalPipeline(goal,single),owner,false,undefined,card):null,
    !asking&&single?ticketBody(single,owner,{strip:false,reason:false,live:false}).slice(1):null,
    !asking&&!value.wholeGoalHold?ticketSection(goal):null,
    !asking&&!single?story(goal.pipeline,goal.id):null,
    asking?null:conversation(goal),
    h('div',{class:'card-foot'},controls(goal,false,cases),links(goal,value.wholeGoalHold)));
}
/** A finished request, opened from History: its verdict, pipeline, tickets and story, and its earlier attempts. */
function finishedCard(goal, cases, card) {
  const took = goal.startedAt&&goal.endedAt ? duration(Date.parse(goal.endedAt)-Date.parse(goal.startedAt)) : '';
  const single = goal.outcomes.length===1 ? goal.outcomes[0] : undefined;
  const key = 'history:'+goal.id;
  const owner = single?goal.id+'-'+single.key:goal.id;
  const value = single ? outcomeStatus(ticketStatusItem(goal),card) : goalStatus(goal,card);
  return h('article',{class:'card goal finished '+value.tone,'aria-label':goal.title},
    head(goal,h('span',{class:'finished-meta'},h('span',{class:'muted small'},[clock(goal.endedAt??goal.since),took?'took '+took:''].filter(Boolean).join(' · ')),
      repairBadge(single??goal,owner)),value,single),
    splitLine(goal),
    single?verdictBanner(single):verdictBanner(goal),
    stepper(goalPipeline(goal,single),owner,false,goal.conversation?.length?'talk-'+goal.id:undefined,card),
    single?ticketBody(single,owner,{strip:false,reason:false,live:false}).slice(1):null,
    goal.reason&&!value.headlineText?h('p',{class:'reason'},goal.reason):null,
    ticketSection(goal),
    single?null:story(goal.pipeline,goal.id),
    goal.question&&goal.state==='finished'?message(goal.question,key+':q'):null,
    conversation(goal),
    goal.earlier?.length?h('div',{class:'earlier-list'},h('p',{class:'who'},goal.earlier.length===1?'1 earlier attempt':goal.earlier.length+' earlier attempts'),
      h('ul',{class:'rows'},goal.earlier.map(item=>h('li',null,requestRow(item))))):null,
    h('div',{class:'card-foot'},controls(goal,false,cases),links(goal)));
}

// ---------- keyed rendering: unchanged parts keep their DOM, focus and typing ----------
function reconcile(container, items, keyOf, render, extra='') {
  const existing = new Map([...container.children].map(child=>[child.dataset.key,child]));
  const nodes = items.map(item=>{
    const key = keyOf(item), signature = JSON.stringify(item)+extra+(pending.get(item.id)?.at??'')+[...wide].join('|')+'|'+requestView+'|'+[...picked].join()+(requestView==='graph'?'|'+innerWidth:'');
    const old = existing.get(key);
    if (pending.has(item.id)) note(item);
    if (old && old.dataset.signature===signature) return old;
    const focused = old?.contains(document.activeElement) ? document.activeElement : null;
    old?.querySelectorAll('[data-disclosure-key]').forEach(rememberDisclosure);
    const node = render(item);
    node.dataset.key = key;node.dataset.signature = signature;
    const focusKey = focused?.dataset.keep ?? focused?.dataset.actionKey;
    if (focusKey) {
      const attr = focused.dataset.keep ? 'data-keep' : 'data-action-key';
      const again = node.querySelector(`[${attr}="${CSS.escape(focusKey)}"]`);
      if (again) queueMicrotask(()=>{again.focus({preventScroll:true});again.setSelectionRange?.(focused.selectionStart,focused.selectionEnd);});
    }
    return node;
  });
  if (nodes.length!==container.children.length || nodes.some((node,index)=>container.children[index]!==node))
    replaceKeepingScroll(container,nodes);
}
const empty = (text, ...extra) => h('div',{class:'empty'},h('p',null,text),...extra);

let view, lastBody = '', problem = '', offline = '';
let superagentOwner = false;
let lastUpdate, failedSince;
const expanded = new Set(), opened = new Set(JSON.parse(sessionStorage.getItem('opened')??'[]'));
addEventListener('pagehide',()=>sessionStorage.setItem('opened',JSON.stringify([...opened])));
const query = () => new URLSearchParams(location.search);
const pageOfUrl = () => ({'/projects':'projects','/whats-new':'whats-new','/superagent':'superagent'})[location.pathname.replace(/\/$/,'')]??'home';
let PAGE = pageOfUrl(), desktopHome;
const wideScreen = matchMedia('(min-width:1024px)');
const outgoing = [];

// ---------- where the page is: the sheet and the full-page graph live in the URL hash, so Back closes them ----------
const hashParams = () => new URLSearchParams(location.hash.slice(1));
function setHash(params, push) {
  const text = params.toString(), url = location.pathname+location.search+(text?'#'+text:'');
  if (push) history.pushState({crucible:(history.state?.crucible??0)+1},'',url);
  else history.replaceState(history.state,'',url);
  route();
}
/** Removes one layer (the sheet, or the full-page graph): back through history when this page added it. */
function leave(names) {
  const params = hashParams();
  if (!names.some(name=>params.has(name))) return;
  if (history.state?.crucible) {history.back();return;}
  for (const name of names) params.delete(name);
  setHash(params,false);
}
/** The open Start work: where it was opened, the project chosen in it and the draft, kept across any redraw. */
let composed = {project:'',chosen:'',text:''}, focusAfter = '', opener;
/** Opens the sheet on a request ({detail, ticket?}) or on Start work for a project ({start, text?}). */
function openSheet(target) {
  opener = document.activeElement;
  const params = hashParams();
  for (const name of ['detail','ticket','need','start']) params.delete(name);
  if (target.start!==undefined) {composed = {project:target.start,chosen:target.start,text:target.text??''};params.set('start',target.start||'-');}
  else {
    params.set('detail',target.detail);
    if (target.ticket) params.set('ticket',target.ticket);
    if (target.needKey) params.set('need',target.needKey);
  }
  focusAfter = target.focus ?? '';
  setHash(params,$('sheet').hidden);
}
const closeSheet = () => leave(['detail','ticket','need','start']);
addEventListener('popstate',route);
function route() {
  PAGE = pageOfUrl();
  syncPageLink();
  legacy();
  const full = PAGE==='projects' && hashParams().get('full')==='1';
  if (!full && fullscreen()) document.exitFullscreen?.().catch(()=>{});
  document.documentElement.classList.toggle('graph-full',full);
  render();
}
const fullscreen = () => document.fullscreenElement===document.documentElement;

// ---------- the main page ----------
const TAB_KEY = 'hf-main-tab';
let tab = (()=>{try {return sessionStorage.getItem(TAB_KEY)??'';} catch {return '';}})();
// Links to the old sections land where that content lives now: #running on Now, #needs on Needs you, #history on Now with History open.
const LEGACY = {'#running':'now','#needs':'needs','#history':'now','#start':'now','#drafts':'now'};
let openFolds = '';
function legacy() {
  if (PAGE!=='home' || !LEGACY[location.hash]) return;
  tab = LEGACY[location.hash];
  openFolds = location.hash==='#history' ? 'history' : location.hash==='#drafts' ? 'drafts' : '';
  history.replaceState(history.state,'',location.pathname+location.search);
}
legacy();
function chooseTab(value, focus=false) {
  tab = value;
  desktopHome = undefined;
  try {sessionStorage.setItem(TAB_KEY,value);} catch {/* Storage may be disabled. */}
  render();
  if (focus) $('tab-'+value).focus();
}
for (const name of ['now','needs']) $('tab-'+name).addEventListener('click',()=>chooseTab(name));
$('tabs').addEventListener('keydown',event=>{
  if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
  event.preventDefault();
  chooseTab(event.key==='Home' ? 'now' : event.key==='End' ? 'needs' : tab==='now' ? 'needs' : 'now',true);
});
/** The project's mark, name and one status line; the More menu holds Start work, the Orchestrator and the project graph. */
function projectHeader(block, {menu=true,heading='h3',showDetails=false}={}) {
  return h('div',{class:'project-head',style:'--accent:'+accentOf(block.id)},
    h('span',{class:'project-mark','aria-hidden':'true'},block.mark),
    h('div',{class:'project-text'},h(heading,{class:'project-name'},block.name),h('div',{class:'project-line'},block.line),
      showDetails&&block.details?h('div',{class:'project-details'},block.details):null),
    menu?projectMenu(block):null);
}
function projectMenu(block, openGraph) {
  const orchestrator = block.orchestrator;
  const items = [
    {label:'Start work',why:'Describe a goal for the Orchestrator.',run:()=>openSheet({start:block.id})},
    {label:orchestrator?.state==='show'?'Show Orchestrator':'Open Orchestrator',
      why:orchestrator?.state==='blocked'?orchestrator.reason:orchestrator?.state==='show'?'Brings the running Orchestrator to the front in Herdr.':'Starts the Orchestrator in Herdr, as crucible in its folder would.',
      key:actionKey(undefined,'orchestrator',{project:block.id}),
      run:()=>orchestrator?.state==='blocked' ? toast(orchestrator.reason??'The Orchestrator cannot start here.','error') : act(undefined,'orchestrator',{project:block.id})},
    {label:'Project graph',why:'Every ticket of the project as one graph.',run:openGraph??(()=>{location.href = '/projects?project='+encodeURIComponent(block.id);})},
    block.archived
      ? actionItem(undefined,'unarchive',{project:block.id},{label:'Unarchive project',why:'Shows it on the tabs and in the picker again.'})
      : {label:'Archive project',danger:true,why:'Hides it from the tabs and the picker; its history stays.',key:actionKey(undefined,'archive',{project:block.id}),
        run:()=>{if (confirm('Archive '+block.name+'? It leaves the tabs and the picker; its history stays and Show archived brings it back.')) return act(undefined,'archive',{project:block.id});}}];
  return h('div',{class:'project-menu'},moreMenu(items.map(item=>({...item})),block.name));
}
const ACCENTS = 6;
/** Each project keeps its colour: its place among the registered projects. */
const accentOf = id => {const index = view?.projects.findIndex(project=>project.id===id) ?? -1;return 'var(--accent-'+((index<0?view.projects.length:index)%ACCENTS)+')';};
const rowTitle = title => h('span',{class:'row-title',title},title);
/** One line per request or ticket, with a figure and a ticket number where available. */
function requestRow(goal, extra='', outcome, card=outcomeCase(goal,outcome)) {
  const value = outcome ? outcomeStatus(outcome,card) : goalStatus(goal,card);
  const ticket = outcome ? ticketLabel(outcome) : '';
  return h('button',{type:'button',class:'row-line '+value.tone+(ticket?'':' no-number')+(extra?' '+extra:''),'data-goal':goal.id,'data-outcome':outcome?.key,
    onclick:()=>openSheet(card&&extra!=='request-row'?ownerTarget(card):{detail:goal.id,ticket:outcome?.key})},
    h('span',{class:'row-state '+value.tone},h('span',{class:'row-icon','aria-hidden':'true'},value.icon),value.rowStatus),
    ticket?h('span',{class:'row-number'},ticket):null,rowTitle(outcome ? outcome.title||ticket : goal.title),
    h('span',{class:'row-figure'},extra==='request-row'?figure(goal,Date.now(),true):card?.attention||outcome?value.stepStatus:figure(goal)));
}
/** A live ticket or contributor with reserved space for the worker's latest activity. */
function liveRow(row) {
  const value = row.value;
  const target = {detail:row.goal.id,ticket:row.outcome?.key};
  const activity = row.tail;
  return h('button',{type:'button',class:'row-line live-row phase-'+row.phase+(row.ticket?'':' no-number')+(row.sub?' sub-row':''),'data-goal':row.goal.id,'data-outcome':target.ticket,
    onclick:()=>openSheet(target)},
    h('span',{class:'row-state phase-'+row.phase},h('span',{class:'row-icon','aria-hidden':'true'},value.graphIcon),value.liveRowStatus),
    row.ticket?h('span',{class:'row-number'},row.ticket):null,rowTitle(row.title),
    h('span',{class:'row-figure'},[row.role,row.doing].filter(Boolean).join(' · ')+(row.since?' · ':''),live(row.since,'','',row.phase==='needs-owner')),
    h('span',{class:'row-tail'+(activity?'':' quiet')},activity ? tailParts(activity,row.role)
      : row.phase==='external-wait'||row.phase==='needs-owner' ? 'No worker is active while it waits.' : 'Waiting for the worker’s first activity…'));
}
/** One decision record in full: its text, what it refuses, how the Verifier judges after it, and the reviewer's answer. */
function decisionDetail(decision) {
  const impact = decision.impact;
  return h('div',{class:'decision'},h('pre',{class:'decided-text'},decision.text),
    impact ? h('p',{class:'hint'},'Now refused: '+(impact.nowRejected.join('; ')||'nothing')+'. The Verifier now judges: '+impact.verifierScope) : null,
    decision.review ? h('p',{class:'hint'},'Independent review: '+decision.review.verdict+(decision.review.objection?' — '+decision.review.objection:'')) : null,
    decision.review?.overrules?.length ? h('p',{class:'hint'},'Overrules earlier findings: '+decision.review.overrules.map(item=>item.finding+(item.why?' ('+item.why+')':'')).join('; ')) : null,
    h('p',{class:'hint'},(decision.superagent?'Decided by '+decision.superagent:decision.by==='owner'?'Decided by you':'Decided by the Orchestrator')+
      ' · '+decision.id+(decision.status==='revoked'?' · revoked':'')));
}
/** What was decided on this ticket: the latest active decision in one line with Override, the whole history on demand. */
function decidedLine(row) {
  const decision = row.decided, all = row.outcome?.decisions ?? [decision];
  const overruled = decision.review?.overrules?.length ? ' · overrules '+decision.review.overrules.map(item=>item.finding).join(', ') : '';
  const extra = {outcome:row.outcome.key,decision:decision.id};
  return h('div',{class:'decided-line'},kept('live-decisions:'+row.goal.id+':'+row.outcome.key,null,
      h('summary',null,(decision.superagent?decision.superagent+' decided: ':decision.by==='owner'?'You decided: ':'Orchestrator decided: ')+
        decision.title+overruled+(all.length>1?' ('+all.length+' decisions)':'')),
      ...all.map(decisionDetail)),
    h('button',{type:'button',class:'secondary',title:'Revokes this decision; the ticket follows its acceptance and asks you how to continue.',
      ...actionAttrs(actionKey(row.goal,'revoke',extra)),onclick:()=>act(row.goal,'revoke',extra)},'Override'));
}
/** What a worker did, read as: who, what kind (said, running, reading, editing, testing), and the text; commands and paths in monospace. */
function activityKind(text) {
  const said = /^(Said|Says|Replied):\s*/i.exec(text);
  if (said) return {kind:'said',rest:text.slice(said[0].length),code:false};
  const verb = /^(Running|Ran|Reading|Read|Editing|Edited|Writing|Wrote|Searching|Searched|Testing)\s+/i.exec(text);
  if (!verb) return {kind:'',rest:text,code:false};
  const word = verb[1].toLowerCase(), rest = text.slice(verb[0].length);
  const kind = /^(run|ran)/.test(word) ? (/\b(test|pytest|vitest|jest|check)\b/i.test(rest) ? 'testing' : 'running') : /^read/.test(word) ? 'reading'
    : /^(edit|writ|wrote)/.test(word) ? 'editing' : /^search/.test(word) ? 'searching' : 'testing';
  return {kind,rest,code:true};
}
function tailParts(activity,currentRole) {
  return h('span',{class:'tail-head'},h('span',{class:'tail-label'},h('strong',{class:'tail-who'},activity.role),' ',
    activitySummary(activity,currentRole)),activity.at?h('span',{class:'tail-age'},live(activity.at,'',' ago',true)):null);
}
/** The first thing in a live ticket's detail: the latest activity in full and the recent ones. */
function activityBlock(item) {
  const latest = item?.tail, list = item?.activity?.length ? item.activity : latest ? [latest] : [];
  const contributors = item?.team?.filter(member=>member.tail) ?? [];
  if (!latest&&!contributors.length) return null;
  const description = latest&&activityKind(latest.text);
  return h('section',{class:'activity','aria-label':'What the worker is doing'},
    description?h('p',{class:'activity-latest'},h('strong',null,latest.role),' ',description.kind?h('span',{class:'tail-kind'},description.kind):null,' ',
      h(description.code?'code':'span',null,description.rest),latest.at?h('span',{class:'muted'},' · ',live(latest.at,'',' ago')):null):null,
    h('ol',{class:'activity-list','aria-label':'Recent activity'},
      list.slice().reverse().map(entry=>h('li',null,entry.at?h('span',{class:'activity-at'},clock(entry.at)):null,' ',h('span',null,entry.text))),
      contributors.map(member=>h('li',null,h('strong',null,member.name),' · ',member.tail.text))));
}
function folding(key, title, count, ...children) {
  if (!count) return null;
  return kept(key,{class:'fold','data-fold':key.split(':')[0]},h('summary',null,title+' ',h('span',{class:'count'},String(count))),...children);
}
function historyRows(goals) {
  return h('ul',{class:'rows'},goals.map(goal=>h('li',null,requestRow(goal),
    superagentDecisionLink(h,goal.superagentAnswer),
    goal.earlier?.length?kept('earlier:'+goal.id,{class:'earlier'},h('summary',null,goal.earlier.length===1?'1 earlier attempt':goal.earlier.length+' earlier attempts'),
      h('ul',{class:'rows attempts'},goal.earlier.map(item=>h('li',null,requestRow(item))))):null)));
}
function nowBlock(block) {
  const sending = outgoing.filter(sent=>sent.project===block.id);
  const rows = block.running;
  // An idle project keeps its history behind the fold.
  if (block.idle && !sending.length) return h('section',{class:'project-block compact'+(block.archived?' archived':''),'aria-label':block.name,style:'--accent:'+accentOf(block.id)},
    projectHeader(block),
    folding('history:'+block.id,'History',block.history.length,historyRows(block.history.slice(0,more.has(block.id)?500:20)),
      block.history.length>20&&!more.has(block.id)?h('button',{type:'button',class:'text-button',onclick:()=>{more.add(block.id);render();}},'Show all '+block.history.length):null),
    folding('drafts:'+block.id,'Drafts',block.drafts.length,historyRows(block.drafts)));
  return h('section',{class:'project-block','aria-label':block.name,style:'--accent:'+accentOf(block.id)},projectHeader(block),
    rows.length||sending.length ? h('ul',{class:'rows'},
      sending.map(sent=>h('li',null,h('div',{class:'row-line live-row sending no-number'},h('span',{class:'row-state live'},h('span',{class:'spinner','aria-hidden':'true'}),'Sending'),
        rowTitle(sent.text),h('span',{class:'row-figure'},'Handing the goal to the Orchestrator…')))),
      // A split request has its own state and delivery tally above the current tickets.
      block.running.flatMap(goal=>[...(goal.outcomes.length>1?[h('li',{class:'request-item'},requestRow(goal,'request-row',undefined,primaryOwnerCase(ownerCases(goal))))]:[]),
        ...liveRows(goal).map(row=>h('li',null,liveRow(row),row.decided?decidedLine(row):null,
          row.sub?null:superagentDecisionLink(h,row.outcome?.superagentAnswer??(!row.outcome?goal.superagentAnswer:undefined)))),
        ...goal.outcomes.filter(outcome=>phaseOf(outcome)==='waits-for-ticket').map(outcome=>h('li',null,requestRow(goal,'',outcome)))]))
      : h('p',{class:'block-quiet'},'Nothing running.'),
    folding('drafts:'+block.id,'Drafts',block.drafts.length,h('p',{class:'hint'},'Planning conversations nobody answered; they disappear after 24 hours.'),historyRows(block.drafts)),
    folding('history:'+block.id,'History',block.history.length,historyRows(block.history.slice(0,more.has(block.id)?500:20)),
      block.history.length>20&&!more.has(block.id)?h('button',{type:'button',class:'text-button',onclick:()=>{more.add(block.id);render();}},'Show all '+block.history.length):null));
}
const more = new Set();
const ARCHIVED_KEY = 'hf-show-archived';
let showArchived = (()=>{try {return sessionStorage.getItem(ARCHIVED_KEY)==='1';} catch {return false;}})();
function toggleArchived() {
  showArchived = !showArchived;
  try {sessionStorage.setItem(ARCHIVED_KEY,showArchived?'1':'');} catch {/* Storage may be disabled. */}
  $('project-view').dataset.signature = '';$('project-picker').dataset.key = '';
  render();
}
/** Show archived (n): at the bottom of the tabs and of the picker. */
const archivedLink = () => archivedCount(view) ? h('button',{type:'button',class:'text-button show-archived','data-key':'archived','data-signature':String(showArchived)+archivedCount(view),
  onclick:toggleArchived},(showArchived?'Hide archived':'Show archived')+' ('+archivedCount(view)+')') : null;
function needsBlock(block) {
  return h('section',{class:'project-block','aria-label':block.name,style:'--accent:'+accentOf(block.id)},projectHeader(block),
    h('ul',{class:'rows needs'},block.attention.map(card=>
      h('li',{class:'need-item','data-goal':card.goal.id,'data-outcome':card.outcome?.key,'data-need-key':card.key},
        requestRow(card.goal,'',card.outcome,card),superagentDecisionLink(h,card.outcome?card.outcome.superagentAnswer:card.goal.superagentAnswer),needBlock(card)))));
}
function renderHome() {
  const chosen = query().get('project') ?? '';
  const blocks = projectBlocks(view,Date.now(),showArchived).filter(block=>!chosen||block.id===chosen);
  const needs = blocks.reduce((sum,block)=>sum+block.needsCount,0), running = blocks.reduce((sum,block)=>sum+block.nowCount,0);
  if (!tab) tab = blocks.some(block=>block.attention.some(card=>!card.goal.draft)) ? 'needs' : 'now';
  const unfold = openFolds;
  if (openFolds) {for (const block of blocks) opened.add(openFolds+':'+block.id);openFolds = '';}
  queueMicrotask(()=>{if (unfold) for (const fold of $('panel-now').querySelectorAll(`details.fold[data-fold="${unfold}"]`)) fold.open = true;});
  for (const [name,count] of [['now',running],['needs',needs]]) {
    const button = $('tab-'+name), selected = tab===name;
    button.setAttribute('aria-selected',String(selected));button.tabIndex = selected ? 0 : -1;
    $('count-'+name).textContent = String(count);$('count-'+name).className = 'count'+(name==='needs'&&count?' attention':name==='now'&&count?' live':'');
    $('panel-'+name).hidden = !selected;
  }
  const extra = '|'+outgoing.map(sent=>sent.at).join()+'|'+[...more].join()+'|'+showArchived+archivedCount(view);
  if (tab==='now') reconcile($('panel-now'),[...(blocks.length?blocks:[{id:'none'}]),...(archivedCount(view)?[{id:'archived-link'}]:[])],block=>block.id,
    block=>block.id==='none' ? empty('No project is registered yet: run crucible init in a repository.') : block.id==='archived-link' ? archivedLink() : nowBlock(block),extra);
  else {
    const waiting = blocks.filter(block=>block.needsCount);
    reconcile($('panel-needs'),waiting.length?waiting:[{id:'calm'}],block=>block.id,
      block=>block.id==='calm' ? h('p',{class:'calm'},h('span',{'aria-hidden':'true'},'✓ '),'Nothing needs you right now.') : needsBlock(block),extra);
  }
}
// ---------- the sheet: a request's or a ticket's existing detail, or Start work ----------
function findGoal(id) {
  const all = dashboardGoals(view);
  return all.find(goal=>goal.id===id);
}
function detailFor(goal, outcome, scoped, cases, card) {
  const needs = cases.map(entry=>needBlock(entry,true));
  if (outcome && goal.outcomes.length>1) {
    const activity = goal.active?activityBlock(outcome):null;
    const ruling = outcomeStatus(outcome,card).ruling;
    return h('div',{class:'sheet-detail'},
      h('p',{class:'in-request'},'In request: ',h('strong',null,goal.title),' ',h('button',{type:'button',class:'text-button',onclick:()=>openSheet({detail:goal.id})},'Open the whole request')),
      ruling?null:activity,superagentDecisionLink(h,outcome.superagentAnswer),needs,controls(scoped,false,cases),
      h('article',{class:'card goal ticket-detail','aria-label':outcome.title},
        h('ol',{class:'outcomes','aria-label':'Ticket detail'},outcomeRow(outcome,goal,ruling?activity:null,card))));
  }
  const activitySource = goal.outcomes.length===1 ? goal.outcomes[0] : goal.outcomes.find(item=>item.tail);
  const activity = goal.active ? activityBlock(activitySource)??activityBlock(goal) : null;
  const ruling = goal.outcomes.length===1 && outcomeStatus(goal.outcomes[0],card).ruling;
  const article = goal.draft||cases.some(entry=>entry.attention) ? needsCard(scoped,cases,card)
    : goal.active ? runningCard(scoped,ruling?activity:null,cases,card) : finishedCard(withEarlier(scoped,view.history),cases,card);
  return h('div',{class:'sheet-detail'},ruling?null:activity,superagentDecisionLink(h,goal.superagentAnswer),needs,article);
}
function startForm(project, text) {
  const projects = view.projects;
  const select = h('select',{id:'start-project',name:'project',required:true},projects.map(item=>{
    const option = new Option(item.name+(item.canStart?'':' (start once from the CLI)'),item.id);option.selected = item.id===project;return option;}));
  const area = h('textarea',{id:'start-text',name:'text',rows:5,required:true,'data-keep':'start-text',value:text,
    placeholder:'Describe what you want built or fixed. The Orchestrator suggests a route and asks what it needs.',
    onkeydown:event=>submitShortcut(event,form)});
  const hint = h('p',{class:'hint',id:'start-hint'});
  const explain = () => {
    const chosen = projects.find(item=>item.id===select.value);
    hint.textContent = !projects.length ? 'No project is registered yet: run crucible init in a repository.' :
      chosen?.canStart===false ? 'This project has no known project file yet; start it once with crucible chat or intake.' : 'The Orchestrator answers under Needs you. Ctrl+Enter sends.';
  };
  select.addEventListener('change',explain);explain();
  const send = h('button',{type:'submit',class:'primary',...actionAttrs(actionKey(undefined,'new',{}))},'Send to the Orchestrator');
  const form = h('form',{id:'start-form',class:'start',onsubmit:async event=>{
    event.preventDefault();
    const value = area.value.trim();
    if (!value) {area.focus();return;}
    const project = select.value, draft = composed;
    if (await act(undefined,'new',{project,text:value})) {
      outgoing.push({text:value,project,at:Date.now()});
      if (composed===draft && hashParams().has('start') && draft.text.trim()===value && (draft.chosen||project)===project) {
        composed = {project:'',chosen:'',text:''};
        closeSheet();
      }
    }
  }},h('label',{class:'field'},h('span',null,'Project'),select),h('label',{class:'field'},h('span',null,'Goal for the Orchestrator'),area),
    h('div',{class:'action-bar'},h('div',{class:'action-primary'},send,hint)));
  area.addEventListener('input',()=>{composed.text = area.value;});
  select.addEventListener('change',()=>{composed.chosen = select.value;});
  return form;
}
function setSheetTitle(text, title=text) {
  const heading = $('sheet-title');
  heading.textContent = text;
  heading.title = title;
  heading.setAttribute('aria-label',title);
}
function renderSheet() {
  const params = hashParams(), sheet = $('sheet');
  const detail = params.get('detail'), start = params.get('start');
  const goal = detail ? findGoal(detail) : undefined;
  const ticketKey = params.get('ticket');
  const outcome = ticketKey===null ? undefined : goal?.outcomes.find(item=>item.key===ticketKey);
  const needKey = params.get('need');
  const cases = goal ? ownerCases(goal).filter(card=>ticketKey===null||card.ticketKey===ticketKey) : [];
  const selected = cases.find(card=>card.key===needKey);
  const card = selected ?? primaryOwnerCase(cases);
  const staleTicket = detail!==null && ticketKey!==null && !outcome;
  const open = !!goal || staleTicket || start!==null;
  if (!open) {
    if (!sheet.hidden) {
      sheet.hidden = true;document.documentElement.classList.remove('sheet-open');$('sheet-body').replaceChildren();
      if (opener?.isConnected && opener.getClientRects().length) opener.focus({preventScroll:true});
      else if (wideScreen.matches) (desktop.focusedRow()??$('main')).focus({preventScroll:true});
    }
    return;
  }
  const wasHidden = sheet.hidden, wideDetail = wideScreen.matches&&!!goal;
  const switched = (sheet.dataset.desktop==='true')!==wideDetail;
  sheet.dataset.desktop = String(wideDetail);
  sheet.hidden = false;document.documentElement.classList.add('sheet-open');
  if ((staleTicket || goal?.detailsUnavailable) && cases.length) {
    setSheetTitle(goal.title);
    reconcile($('sheet-body'),[{goal,ticketKey,needKey}],()=>JSON.stringify([detail,ticketKey,needKey]),
      ()=>h('div',{class:'sheet-detail'},cases.map(entry=>needBlock(entry,true))));
  } else if (staleTicket || goal?.detailsUnavailable) {
    setSheetTitle(staleTicket ? 'Ticket '+ticketKey : goal.projectName);
    reconcile($('sheet-body'),[{detail,ticketKey,staleTicket}],()=>JSON.stringify([detail,ticketKey,'unavailable']),
      ()=>empty(staleTicket?'This ticket is no longer active.':detailsUnavailable));
  } else if (goal) {
    const scoped = ticketActionScope(goal,outcome);
    setSheetTitle(goal.projectName+' · '+(outcome ? ticketLabel(outcome) : goal.title),scoped.title);
    reconcile($('sheet-body'),[{...goal,ticketKey,needKey}],item=>'detail:'+item.id+':'+(item.ticketKey??''),
      ()=>wideDetail ? desktop.detail(goal,outcome,{scoped,cases,card}) : detailFor(goal,outcome,scoped,cases,card),
      '|'+[...more].join()+(wideDetail?'|desktop:'+desktop.detailTab:''));
  } else {
    setSheetTitle('Start work');
    const project = start==='-' ? (view.projects[0]?.id ?? '') : start;
    reconcile($('sheet-body'),[{id:'start:'+project}],item=>item.id,()=>(composed.project||'-')===start ? startForm(composed.chosen||project,composed.text) : startForm(project,''));
  }
  if (wasHidden || switched || focusAfter) {
    if (wasHidden) $('sheet-body').scrollTop = 0;
    queueMicrotask(()=>{
      const target = focusAfter==='reply' ? (selected&&document.getElementById(replyId(selected.key,true)))??$('sheet-body').querySelector('textarea')
        : focusAfter==='approval' ? $('sheet-body').querySelector('.approval .callout-title') : start!==null ? $('start-text') : $('sheet-close');
      if (focusAfter==='approval') $('sheet-body').querySelector('.approval')?.scrollIntoView({block:'start'});
      (target ?? $('sheet-close')).focus({preventScroll:true});
      focusAfter = '';
    });
  }
}
$('sheet-close').addEventListener('click',closeSheet);
// Pull down to close: the handle and the header follow the finger; so does the content once it is scrolled to its top, and only
// then, so the pull never fights scrolling. Past a quarter of the sheet, or with a downward fling, it closes; otherwise it springs back.
(()=>{
  const panel = document.querySelector('.sheet-panel'), body = $('sheet-body');
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  let start, dy = 0, began = 0, pulling = false, fromContent = false;
  const begin = (y, content) => {start = y;dy = 0;began = performance.now();pulling = !content;fromContent = content;panel.style.transition = 'none';};
  const move = y => {
    if (start===undefined) return false;
    if (fromContent && !pulling) {
      if (y-start>6 && body.scrollTop<=0) {pulling = true;start = y;}
      else if (y-start<-2 || body.scrollTop>0) {start = undefined;return false;}
      else return false;
    }
    dy = Math.max(0,y-start);
    panel.style.transform = 'translateY('+dy+'px)';
    return true;
  };
  const end = () => {
    if (start===undefined) return;
    const was = pulling;start = undefined;pulling = false;
    if (!was) {panel.style.transition = '';return;}
    const height = panel.getBoundingClientRect().height, speed = dy/Math.max(1,performance.now()-began);
    const close = dy>height*.25 || (speed>.8 && dy>40);
    panel.style.transition = reduced() ? 'none' : 'transform .2s ease';
    if (close) {
      panel.style.transform = 'translateY('+height+'px)';
      setTimeout(()=>{panel.style.transform = '';panel.style.transition = '';closeSheet();},reduced()?0:200);
    } else {panel.style.transform = '';setTimeout(()=>{panel.style.transition = '';},reduced()?0:220);}
  };
  const startAt = (target, y) => {
    if (target.closest('.sheet-bar')) {if (!target.closest('button')) begin(y,false);}
    else if (target.closest('.sheet-body') && body.scrollTop<=0) begin(y,true);
  };
  panel.addEventListener('pointerdown',event=>{if (event.pointerType!=='touch') startAt(event.target,event.clientY);});
  addEventListener('pointermove',event=>{if (event.pointerType!=='touch') move(event.clientY);});
  addEventListener('pointerup',event=>{if (event.pointerType!=='touch') end();});
  // Touch drives the pull through touch events, so a pull can stop the page or the content from scrolling.
  panel.addEventListener('touchstart',event=>startAt(event.target,event.touches[0].clientY),{passive:true});
  panel.addEventListener('touchmove',event=>{if (move(event.touches[0].clientY)) event.preventDefault();},{passive:false});
  panel.addEventListener('touchend',end);panel.addEventListener('touchcancel',end);
})();
// iOS can leave a fixed layer's hit areas where they were before the phone turned: after a turn the sheet is laid out again
// and the page scrolled to its top, so Close, the scrim and the sheet keep answering taps in the new orientation.
let turned;
addEventListener('resize',()=>{
  if ($('sheet').hidden) return;
  clearTimeout(turned);
  turned = setTimeout(()=>{
    const sheet = $('sheet'), focused = document.activeElement;
    scrollTo(0,0);
    sheet.style.display = 'none';void sheet.offsetHeight;sheet.style.display = '';
    if (sheet.contains(focused)) focused.focus({preventScroll:true});
  },120);
});
$('sheet').querySelector('.sheet-backdrop').addEventListener('click',closeSheet);
// The sheet keeps focus inside while it is open; Esc closes it, or the full-page graph under it.
addEventListener('keydown',event=>{
  if (event.key==='Escape') {
    if (document.querySelector('details.more-menu[open]')) {for (const menu of document.querySelectorAll('details.more-menu[open]')) menu.open = false;return;}
    if (!$('sheet').hidden) {event.preventDefault();closeSheet();return;}
    if (document.documentElement.classList.contains('graph-full')) {event.preventDefault();exitFull();}
    return;
  }
  if (event.key!=='Tab' || $('sheet').hidden) return;
  const focusable = [...$('sheet').querySelectorAll('button,a[href],textarea,select,input,summary,[tabindex]:not([tabindex="-1"])')]
    .filter(item=>!item.disabled && item.getClientRects().length);
  if (!focusable.length) return;
  const first = focusable[0], last = focusable.at(-1);
  if (!$('sheet').contains(document.activeElement)) {event.preventDefault();first.focus();}
  else if (event.shiftKey && document.activeElement===first) {event.preventDefault();last.focus();}
  else if (!event.shiftKey && document.activeElement===last) {event.preventDefault();first.focus();}
});
addEventListener('click',event=>{for (const menu of document.querySelectorAll('details.more-menu[open]')) if (!menu.contains(event.target)) menu.open = false;});
// Links to a step inside a detail scroll to it; they never change the address, which holds the open sheet.
$('sheet-body').addEventListener('click',event=>{const link = event.target.closest?.('a[href^="#"]');if (link) event.preventDefault();},true);

// ---------- the Projects page: one project, all its tickets as one graph ----------
const views = new Map();
function renderProjects() {
  const blocks = projectBlocks(view,Date.now(),showArchived);
  const wanted = query().get('project');
  const block = blocks.find(item=>item.id===wanted) ?? blocks.find(item=>item.running.length||item.needsCount) ?? blocks[0];
  const picker = $('project-picker');
  const pickerKey = blocks.map(item=>item.id+':'+item.mark).join('|')+'|'+block?.id;
  if (picker.dataset.key!==pickerKey) {
    picker.dataset.key = pickerKey;
    picker.replaceChildren(...[...blocks.map(item=>h('button',{type:'button','aria-pressed':String(item===block),style:'--accent:'+accentOf(item.id),
      onclick:()=>{const next = query();next.set('project',item.id);history.replaceState(history.state,'',location.pathname+'?'+next+location.hash);render();}},
      h('span',{class:'project-mark small','aria-hidden':'true'},item.mark),item.name)),archivedLink()].filter(Boolean));
  }
  if (!block) {
    disposeGraphs($('project-view'));
    $('project-view').replaceChildren(empty('No project is registered yet: run crucible init in a repository.'));
    delete $('project-view').dataset.signature;
    return;
  }
  const {tickets,requests} = projectTickets(view,block.id);
  const hide = query().get('delivered')==='hide';
  const done = new Set(requests.filter(request=>request.tickets.every(entry=>phaseOf(entry.outcome)==='delivered')).map(request=>request.goal));
  const shown = hide ? tickets.filter(entry=>!done.has(entry.goal)) : tickets;
  const portrait = innerHeight>innerWidth && innerWidth<1000;
  const selected = hashParams().get('ticket') ? hashParams().get('detail')+'~'+hashParams().get('ticket') : '';
  const signature = JSON.stringify([block,shown.map(entry=>[entry.key,entry.outcome,entry.deps,entry.runs,entry.request])])+portrait+innerWidth+'x'+innerHeight+selected+
    document.documentElement.classList.contains('graph-full');
  const box = $('project-view');
  if (box.dataset.signature===signature) return;
  box.dataset.signature = signature;
  const toggle = done.size ? h('label',{class:'small-toggle'},h('input',{type:'checkbox',checked:hide,onchange:event=>{
    const next = query();event.currentTarget.checked ? next.set('delivered','hide') : next.delete('delivered');
    history.replaceState(history.state,'',location.pathname+'?'+next+location.hash);render();}}),' Hide fully delivered requests') : null;
  disposeGraphs(box);
  box.replaceChildren(h('div',{class:'project-block wide',style:'--accent:'+accentOf(block.id)},projectHeader(block,{heading:'h2',showDetails:true}),toggle),
    shown.length ? graphPanel(block,shown,portrait,selected,requests) : empty(tickets.length?'Every request of this project is delivered.':'No tickets yet: the Orchestrator is still planning.'),
    block.history.length||block.drafts.length ? h('div',{class:'project-block'},folding('projects-history:'+block.id,'History',block.history.length,historyRows(block.history)),
      folding('projects-drafts:'+block.id,'Drafts',block.drafts.length,historyRows(block.drafts))) : null);
}
const PAD = 24;
/** Group by request: remembered on this device; on by default where there is room (a desktop or a phone on its side). */
const GROUP_KEY = 'hf-group-requests';
const grouping = portrait => {try {const saved = localStorage.getItem(GROUP_KEY);return saved ? saved==='on' : !portrait;} catch {return !portrait;}};
const setGrouping = on => {try {localStorage.setItem(GROUP_KEY,on?'on':'off');} catch {/* Storage may be disabled. */}};
function reasonOf(entry, text) {
  if (!text) return null;
  // A wait names its blocker; tapping the name brings the blocker into view.
  return entry.waitsFor?.length && /^waits for/.test(text)
    ? h('span',{class:'node-reason waits','data-pan':entry.waitsFor[0]},text+' →')
    : h('span',{class:'node-reason'+(/^holds up/.test(text)?' holds':'')},text);
}
function graphPanel(block, tickets, portrait, selected, requests=[], desktopGraph=false) {
  const busy = entry => !['delivered','not-started','waits-for-ticket','stopped'].includes(phaseOf(entry.outcome));
  const order = entry => Number(String(entry.key).replace(/\D/g,''))||0;
  const layout = graphLayout(tickets.map(entry=>({key:entry.key,deps:entry.deps,order:order(entry),busy:busy(entry),entry})),GRAPH,portrait?'down':'across');
  // What holds whom up: a waiting ticket's open prerequisites, by their latest state.
  const holds = new Map();
  for (const entry of tickets) for (const blocker of entry.waitsFor??[]) (holds.get(blocker) ?? holds.set(blocker,[]).get(blocker)).push(entry.key);
  const names = new Map(tickets.map(entry=>[entry.key,ticketLabel(entry.outcome)]));
  const top = desktopGraph?PAD+34:PAD;
  const size = {w:layout.width+PAD*2,h:layout.height+top+PAD};
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns,'svg');
  svg.setAttribute('class','project-edges');svg.setAttribute('aria-hidden','true');
  svg.setAttribute('width',String(size.w));svg.setAttribute('height',String(size.h));
  const group = document.createElementNS(ns,'g');group.setAttribute('transform',`translate(${PAD} ${top})`);svg.append(group);
  for (const edge of layout.edges) {
    const met = phaseOf(tickets.find(entry=>entry.key===edge.from).outcome)==='delivered';
    const blocking = (tickets.find(entry=>entry.key===edge.to).waitsFor??[]).includes(edge.from);
    for (const [d,kind] of [[edge.d,'project-edge '+(met?'met':'open')+(blocking?' blocking':'')],[edge.head,'project-head'+(blocking?' blocking':'')]]) {
      const path = document.createElementNS(ns,'path');
      path.setAttribute('d',d);path.setAttribute('class',kind);path.dataset.from = edge.from;path.dataset.to = edge.to;group.append(path);
    }
  }
  const nodes = layout.nodes.map(node=>{
    const entry = node.item.entry, phase = phaseOf(entry.outcome);
    const shown = outcomeStatus(entry.outcome,outcomeCase(entry.goal,entry.outcome));
    const live = working(entry.outcome);
    const rounds = entry.outcome.rounds, round = rounds && live ? 'round '+rounds : '';
    const rejected = entry.outcome.repairKinds?.verifier ?? (entry.outcome.reviews??[]).filter(review=>!review.pass&&review.by==='Verifier').length;
    const request = requests.find(item=>item.tag===entry.request);
    const why = projectTicketReason(entry,holds,names);
    const title = entry.outcome.title?.trim(), name = names.get(entry.key).trim();
    const label = title?.startsWith(name) && !/^[\p{L}\p{M}\p{N}_]/u.test(title.slice(name.length)) ? '' : name;
    const said = [label,title,shown.graphWord,why,round?'repair '+round:'',rejected?'rejected by the Verifier '+(rejected===1?'once':rejected+' times'):'',
      entry.runs>1?'ran '+entry.runs+' times':'',live?'running now':'',request?'from the request '+request.goal.title:''].filter(Boolean).join(', ');
    const id = entry.goal.id+'~'+entry.outcome.key;
    return h('button',{type:'button',class:'graph-node project-node '+phase+(live?' current':''),'data-node':entry.key,'aria-label':said,title:said,
      'data-desk-focus':desktopGraph?'node:'+entry.key:undefined,
      'aria-pressed':String(selected===id),'data-detail':id,style:`left:${node.x+PAD}px;top:${node.y+top}px;width:${node.w}px;height:${node.h}px`,
      onclick:event=>{
        const pan = event.target.closest?.('[data-pan]');
        if (pan) {event.stopPropagation();event.currentTarget.closest('.graph-panel')?.querySelector('.graph-viewport')?.panTo?.(pan.dataset.pan);return;}
        openSheet({detail:entry.goal.id,ticket:entry.outcome.key});}},
      h('span',{class:'graph-top','aria-hidden':'true'},h('span',{class:'graph-icon'},shown.graphIcon),
        label?h('span',{class:'graph-label'},label):null,
        rejected||entry.runs>1||live?h('span',{class:'node-counters'},
          rejected?h('span',{class:'node-rejected'},'✕'+rejected):null,entry.runs>1?h('span',{class:'graph-runs'},'↻'+entry.runs):null,
          live?h('span',{class:'graph-now'},'NOW'):null):null),
      title?h('span',{class:'node-title','aria-hidden':'true'},title):null,
      h('span',{class:'node-foot','aria-hidden':'true'},h('span',{class:'graph-state'},shown.graphWord),round?h('span',{class:'graph-round'},' · '+round):null),
      reasonOf(entry,why));
  });
  // Which request a ticket came from: a quiet caption above the request's first ticket, when there is room for it.
  const captions = grouping(portrait) ? requests.flatMap(request=>{
    const first = layout.nodes.filter(node=>node.item.entry.request===request.tag).sort((a,b)=>a.x-b.x||a.y-b.y)[0];
    if (!first) return [];
    const day = request.goal.startedAt ? new Date(request.goal.startedAt).toLocaleDateString('en-GB',{day:'numeric',month:'short'}) : '';
    const title = request.goal.title.length>34 ? request.goal.title.slice(0,33).replace(/\s+\S*$/,'')+'…' : request.goal.title;
    return [h('span',{class:'request-caption',title:request.goal.title,style:`left:${first.x+PAD}px;top:${first.y+top-24}px;width:${first.w}px`},title+(day?' · '+day:''))];
  }) : [];
  const stages = desktopGraph ? [...new Set(layout.nodes.map(node=>node.x))].sort((a,b)=>a-b).map((x,i)=>
    h('span',{class:'desk-stage',style:'left:'+(x+PAD)+'px'},'Stage '+(i+1))) : [];
  const key = block.id+'|'+(desktopGraph?'desktop':portrait?'p':'l')+'|'+
    (desktopGraph?tickets.map(entry=>entry.key).join(','):tickets.length)+'|'+document.documentElement.classList.contains('graph-full');
  const known = views.get(key);
  // Born small: a canvas wider than a phone never widens the page before its scale is set.
  const canvas = h('div',{class:'graph-canvas',style:`width:${size.w}px;height:${size.h}px;transform:${known?`translate(${known.x}px,${known.y}px) scale(${known.s})`:'scale(0.05)'}`},svg,stages,captions,nodes);
  const viewport = h('div',{class:'graph-viewport',tabindex:'0','aria-label':'Graph of '+block.name+'. Drag to pan; pinch, Ctrl+wheel or the zoom buttons to zoom.'},canvas);
  const zoom = (label, factor, text) => h('button',{type:'button',class:'secondary zoom','aria-label':label,'data-zoom':String(factor)},text);
  const fit = h('button',{type:'button',class:'secondary zoom','aria-label':'Fit to width'},'Fit');
  const full = document.documentElement.classList.contains('graph-full');
  const bar = h('div',{class:'graph-bar'},
    full ? h('span',{class:'graph-bar-title'},block.name) : h('span',{class:'graph-hint'},portrait?'⟲ Rotate for the wide view':'Drag to pan · pinch or Ctrl+wheel to zoom'),
    h('div',{class:'zoom-tools'},h('button',{type:'button',class:'secondary zoom group-toggle','aria-pressed':String(grouping(portrait)),
        onclick:()=>{setGrouping(!grouping(portrait));$('project-view').dataset.signature = '';if (desktopGraph) desktop.invalidate();render();}},'Group by request'),
      zoom('Zoom out',0.8,'−'),fit,zoom('Zoom in',1.25,'+'),
      full ? h('button',{type:'button',id:'graph-exit',class:'primary',onclick:exitFull},'Exit') : h('button',{type:'button',id:'graph-full',class:'secondary',onclick:enterFull},desktopGraph?'Full screen':'Full page')));
  const legend = h('ul',{class:'graph-legend','aria-label':'Legend'},
    Object.keys(PHASES).filter(phase=>tickets.some(entry=>phaseOf(entry.outcome)===phase)).map(phase=>h('li',{class:'legend-item '+phase},h('span',{class:'legend-swatch','aria-hidden':'true'},PHASES[phase].icon),LEGEND[phase])),
    layout.edges.length?h('li',null,'A → B: B waits for A'):null,
    group.querySelector('.project-edge.blocking')?h('li',{class:'legend-blocking'},h('span',{class:'legend-swatch','aria-hidden':'true'},'⇢'),
      'Amber dashed arrow: what a waiting ticket still waits for'):null,
    nodes.some(node=>node.querySelector('.node-rejected'))?h('li',null,'✕ Verifier rejections'):null,
    nodes.some(node=>node.querySelector('.graph-runs'))?h('li',null,'↻ Ticket runs'):null,
    captions.length?h('li',null,'A caption above a ticket: the request it came from'):null);
  const listeners = new AbortController();
  queueMicrotask(()=>panZoom(viewport,canvas,size,key,portrait,full,bar,fit,desktopGraph,listeners.signal));
  const highlightNode = highlight(viewport,nodes.find(node=>node.dataset.detail===selected)?.dataset.node);
  const panel = h('div',{class:'graph-panel'+(full?' full':'')+(desktopGraph?' desk-graph':'')},bar,viewport,full?null:legend);
  panel.dispose = ()=>listeners.abort();
  if (desktopGraph) panel.selectDetail = id=>{
    if (selected===id) return;
    selected = id;
    const node = nodes.find(node=>node.dataset.detail===id);
    for (const other of nodes) other.setAttribute('aria-pressed',String(other===node));
    highlightNode(node?.dataset.node);
  };
  return panel;
}
function disposeGraphs(container) {
  for (const panel of container.querySelectorAll('.graph-panel')) panel.dispose?.();
}
function enterFull() {
  const params = hashParams();params.set('full','1');
  if (document.fullscreenEnabled && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(()=>{});
  setHash(params,true);
}
function exitFull() {
  // Leaving the browser's full screen fires fullscreenchange, which leaves the full-page graph: one step back, not two.
  if (fullscreen() && document.exitFullscreen) {document.exitFullscreen().catch(()=>leave(['full','detail','ticket']));return;}
  leave(['full','detail','ticket']);
}
// Leaving the browser's own full screen (its Esc, a swipe) leaves the full-page graph too.
document.addEventListener('fullscreenchange',()=>{if (!fullscreen() && hashParams().get('full')==='1') leave(['full','detail','ticket']);});
/** Hovering or focusing a ticket, or the one open in the sheet, lights its arrows and neighbours and dims the rest. */
function highlight(viewport, chosen) {
  const set = key => {
    viewport.classList.toggle('lit',!!key);
    const near = new Set([key]);
    for (const path of viewport.querySelectorAll('.project-edges path')) {
      const on = !!key && (path.dataset.from===key||path.dataset.to===key);
      path.classList.toggle('on',on);
      if (on) {near.add(path.dataset.from);near.add(path.dataset.to);}
    }
    for (const node of viewport.querySelectorAll('.project-node')) node.classList.toggle('near',!!key&&near.has(node.dataset.node));
  };
  queueMicrotask(()=>set(chosen));
  viewport.addEventListener('pointerover',event=>{const node = event.target.closest?.('.project-node');if (node && event.pointerType==='mouse') set(node.dataset.node);});
  viewport.addEventListener('pointerout',event=>{const node = event.target.closest?.('.project-node');if (node && event.pointerType==='mouse' && !node.contains(event.relatedTarget)) set(chosen);});
  viewport.addEventListener('focusin',event=>{const node = event.target.closest?.('.project-node');if (node) set(node.dataset.node);});
  viewport.addEventListener('focusout',()=>set(chosen));
  return key=>{chosen=key;set(key);};
}
/** Drag to pan, two fingers to pinch, Ctrl+wheel or the buttons to zoom; a drag never counts as a tap, and only the canvas moves. */
function panZoom(viewport, canvas, size, key, portrait, full, bar, fitButton, desktopGraph, signal) {
  if (!viewport.isConnected) return;
  const box = () => viewport.getBoundingClientRect();
  const MARGIN = 12;
  const fitWidth = () => Math.min(1,(box().width-2*MARGIN)/size.w);
  const fit = () => Math.min(1,(box().width-2*MARGIN)/size.w,(box().height-2*MARGIN)/size.h);
  const fitted = () => {const s = fit(), {width,height:tall} = box();return {s,x:Math.max(MARGIN,(width-size.w*s)/2),y:Math.max(MARGIN,(tall-size.h*s)/2)};};
  const height = full ? innerHeight-bar.getBoundingClientRect().height-16
    : portrait ? Math.min(size.h*fitWidth()+2*MARGIN,innerHeight*.68) : innerHeight-box().top-16-(innerWidth>=1000?40:0);
  viewport.style.height = Math.max(portrait?260:220,Math.round(height))+'px';
  let state = views.get(key);
  if (!state) {
    const initial = fitted();
    if (desktopGraph && initial.s<fitWidth()) {
      initial.s = fitWidth();
      initial.x = (box().width-size.w*initial.s)/2;
      initial.y = MARGIN;
    }
    views.set(key,state=initial);
  }
  const clamp = () => {
    const {width,height:tall} = box(), w = size.w*state.s, hgt = size.h*state.s;
    state.x = w<=width ? Math.min(Math.max(state.x,0),width-w) : Math.min(40,Math.max(width-w-40,state.x));
    state.y = hgt<=tall ? Math.min(Math.max(state.y,0),tall-hgt) : Math.min(40,Math.max(tall-hgt-40,state.y));
  };
  const apply = () => {clamp();canvas.style.transform = `translate(${state.x}px,${state.y}px) scale(${state.s})`;};
  const zoomAt = (factor, cx, cy) => {const s = Math.min(2,Math.max(.12,state.s*factor));state.x = cx-(cx-state.x)*s/state.s;state.y = cy-(cy-state.y)*s/state.s;state.s = s;apply();};
  apply();
  const pointers = new Map();let start, moved = false;
  const begin = () => {start = {...state,list:[...pointers.values()].map(point=>({...point}))};};
  viewport.addEventListener('pointerdown',event=>{pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});if (pointers.size===1) moved = false;begin();});
  const move = event=>{
    if (!viewport.isConnected) {removeEventListener('pointermove',move);removeEventListener('pointerup',end);removeEventListener('pointercancel',end);return;}
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    const list = [...pointers.values()], origin = box();
    if (list.length===1 && start.list.length===1) {
      const dx = list[0].x-start.list[0].x, dy = list[0].y-start.list[0].y;
      if (Math.hypot(dx,dy)>6) moved = true;
      if (moved) {state.x = start.x+dx;state.y = start.y+dy;apply();}
    } else if (list.length>=2 && start.list.length>=2) {
      moved = true;
      const d0 = Math.hypot(start.list[0].x-start.list[1].x,start.list[0].y-start.list[1].y), d1 = Math.hypot(list[0].x-list[1].x,list[0].y-list[1].y);
      const m0 = {x:(start.list[0].x+start.list[1].x)/2-origin.left,y:(start.list[0].y+start.list[1].y)/2-origin.top};
      const m1 = {x:(list[0].x+list[1].x)/2-origin.left,y:(list[0].y+list[1].y)/2-origin.top};
      const s = Math.min(2,Math.max(.12,start.s*d1/d0));
      state.s = s;state.x = m1.x-(m0.x-start.x)*s/start.s;state.y = m1.y-(m0.y-start.y)*s/start.s;apply();
    }
  };
  const end = event=>{if (pointers.delete(event.pointerId)) begin();};
  addEventListener('pointermove',move,{signal});
  addEventListener('pointerup',end,{signal});
  addEventListener('pointercancel',end,{signal});
  viewport.addEventListener('click',event=>{if (moved) {event.stopPropagation();event.preventDefault();moved = false;}},true);
  viewport.addEventListener('wheel',event=>{if (!event.ctrlKey) return;event.preventDefault();const origin = box();zoomAt(event.deltaY<0?1.12:1/1.12,event.clientX-origin.left,event.clientY-origin.top);},{passive:false});
  viewport.addEventListener('keydown',event=>{
    const step = {ArrowLeft:[40,0],ArrowRight:[-40,0],ArrowUp:[0,40],ArrowDown:[0,-40]}[event.key];
    if (step && event.target===viewport) {event.preventDefault();state.x += step[0];state.y += step[1];apply();}
    if ((event.key==='+'||event.key==='-') && event.target===viewport) {const {width,height:tall} = box();zoomAt(event.key==='+'?1.25:.8,width/2,tall/2);}
  });
  for (const button of bar.querySelectorAll('[data-zoom]')) button.addEventListener('click',()=>{const {width,height:tall} = box();zoomAt(Number(button.dataset.zoom),width/2,tall/2);});
  fitButton.addEventListener('click',()=>{Object.assign(state,fitted());apply();});
  // Bring one ticket to the middle of the view, at a readable size, and focus it.
  viewport.panTo = key => {
    const node = canvas.querySelector(`.project-node[data-node="${CSS.escape(key)}"]`);
    if (!node) return;
    const {width,height:tall} = box(), s = Math.max(state.s,Math.min(1,.8));
    const cx = parseFloat(node.style.left)+parseFloat(node.style.width)/2, cy = parseFloat(node.style.top)+parseFloat(node.style.height)/2;
    Object.assign(state,{s,x:width/2-cx*s,y:tall/2-cy*s});apply();
    node.focus({preventScroll:true});
  };
}
let resizing;
addEventListener('resize',()=>{
  clearTimeout(resizing);
  resizing = setTimeout(()=>{if (PAGE==='projects'||!wideScreen.matches&&requestView==='graph') render();},150);
});

// ---------- render ----------
/** Dismiss the shell after rendering the snapshot or signed-out answer. */
function booted(signedOutNow) {
  document.documentElement.classList.remove('booting','boot-failed','refreshing');
  // The skeleton of a tab or page not drawn yet goes too, so it never shows later.
  for (const node of document.querySelectorAll('.skeleton-block, .skeleton.pill, .graph-skeleton')) node.remove();
  clearTimeout(slowBoot);
  try {signedOutNow ? localStorage.setItem('hf-signed-out','1') : localStorage.removeItem('hf-signed-out');} catch {/* Storage may be disabled. */}
}
const booting = () => document.documentElement.classList.contains('booting') || document.documentElement.classList.contains('boot-failed');
// A first load that takes long says so; one that fails says so and offers Retry, instead of a skeleton that never resolves.
const slowBoot = setTimeout(()=>{if (booting() && !view) $('boot-status').textContent = 'Still connecting…';},4000);
function bootFailed() {
  if (view || !booting()) return;
  document.documentElement.classList.add('boot-failed');
  $('boot-status').textContent = 'Offline: the dashboard is not answering.';
  $('boot-retry').hidden = false;
}
$('boot-retry').addEventListener('click',()=>{
  document.documentElement.classList.remove('boot-failed');
  $('boot-status').textContent = 'Connecting…';$('boot-retry').hidden = true;
  lastBody = '';void poll(true);
});
const refreshing = () => document.documentElement.classList.contains('refreshing');
function showLoading() {
  if (!view || !$('signedout').hidden || refreshing()) return;
  $('boot-status').textContent = 'Loading…';
  $('boot-retry').hidden = true;
  document.documentElement.classList.add('refreshing');
}
// Back from the background: show the shell and refresh at once.
function resume() {
  if (!view) return;
  showLoading();tick();
  void poll(true);
}
addEventListener('pageshow',event=>{if (event.persisted) resume();});
document.addEventListener('visibilitychange',()=>{if (document.visibilityState==='visible') resume();});
let mountedLayout;
function mountLayout(layout) {
  if (mountedLayout===layout) return;
  mountedLayout = layout;
  const active = {desktop:['desktop'],home:['tabs-wrap','home'],projects:['projects-page'],
    'whats-new':['whats-new-page'],superagent:['superagent-page'],signedOut:[]}[layout];
  if (!active.includes('desktop')) desktop.unmount(layout==='signedOut');
  for (const id of ['panel-now','panel-needs','project-picker','project-view']) {
    const node = $(id);
    if (active.includes(id.startsWith('panel-')?'home':'projects-page')) continue;
    disposeGraphs(node);
    node.replaceChildren();
    delete node.dataset.key;
    delete node.dataset.signature;
  }
  for (const [id,{node,anchor}] of layoutSlots) {
    node.hidden = !active.includes(id);
    if (node.hidden) node.remove();
    else if (!node.isConnected) anchor.after(node);
  }
}
function renderWhatsNew() {
  const page = $('whats-new-page'), notes = view.whatsNew;
  const key = notes?.releaseId??'dismissed';
  if (page.dataset.key===key) return;
  page.dataset.key = key;
  const extra = {releaseId:notes?.releaseId}, action = 'dismiss-whats-new';
  const dismiss = async () => {
    if (await act(undefined,action,extra)) {
      history.replaceState(null,'','/');
      route();
      $('main').focus();
    }
  };
  const items = lines => h('ul',null,lines.map(line=>h('li',null,
    line.split(/(`[^`]+`)/g).map(part=>part.startsWith('`')?h('code',null,part.slice(1,-1)):part))));
  page.replaceChildren(
    h('div',{class:'card-head'},h('h2',{id:'whats-new-title',class:'title'},"What's new"),
      notes?h('button',{type:'button',class:'secondary',...actionAttrs(actionKey(undefined,action,extra)),onclick:dismiss},'Dismiss'):null),
    ...(notes ? notes.sections.map(section=>h('article',{class:'card whats-new-release'},
      h('h3',null,section.version),h('h4',null,'What changed'),items(section.changes),
      h('h4',null,'What to do after updating'),
      section.actions.length?items(section.actions.map(item=>item.text)):h('p',null,'Nothing to do'))) :
      [h('p',{class:'muted'},'No new release notes.')]),
  );
}
function render() {
  if (!view) return;
  for (const [index,sent] of [...outgoing].entries()) {
    const arrived = dashboardGoals(view).some(goal=>goal.project===sent.project&&(goal.active||ownerCases(goal).some(card=>card.attention))&&Date.parse(goal.startedAt??'')>=sent.at-10_000);
    if (arrived || Date.now()-sent.at>180_000) outgoing.splice(outgoing.indexOf(sent),1);
    void index;
  }
  if (!$('signedout').hidden) return;
  const wide = wideScreen.matches;
  mountLayout(wide&&PAGE!=='whats-new'&&PAGE!=='superagent'?'desktop':PAGE);
  if (PAGE==='whats-new') renderWhatsNew();
  else if(PAGE==='superagent')renderSuperagentPage($('superagent-page'),view.superagent,superagentOwner,
    {decision:query().get('decision'),event:query().get('event')},{h,act,kept,actionAttrs,actionKey});
  else if (wide) desktop.render(view,PAGE==='projects'?'projects':desktopHome??(tab||'now'),projectBlocks(view,Date.now(),showArchived));
  else if (PAGE==='home') renderHome();
  else renderProjects();
  renderSheet();
  $('state').textContent = 'State '+view.state+' · '+releaseFooter(view.release,view.versionLabel,view.updateAvailable,view.releaseChannel);
  $('whats-new-link').hidden = !view.whatsNew || PAGE==='whats-new';
  renderMachineLeases();
  banners();
}
function renderMachineLeases() {
  const box=$('machine-leases'), rows=machineLeaseRow(view), key=JSON.stringify(rows);
  box.hidden=!rows.length;
  if(box.dataset.key===key)return;
  box.dataset.key=key;
  if(!rows.length){box.replaceChildren();return;}
  const items=rows.map(({label,since:at})=>{
    const time=h('time',{datetime:at,title:new Date(at).toLocaleString()},clock(at));
    return h('li',null,label,' since ',time);
  });
  box.replaceChildren(h('h2',{id:'machine-leases-title'},'Machine leases'),h('ul',null,...items));
}
function banners() {
  const guard = $('worker-guard'), guardInfo = view?.guardInfo??'';
  if (guard.textContent!==guardInfo) guard.textContent = guardInfo;
  guard.hidden = !guardInfo;
  const list = [...(view?.banners??[]),problem,offline,view?staleness(view.at):''].filter(Boolean);
  const key = JSON.stringify([list,(view?.superagent?.events??[]).filter(row=>row.status==='unhandled'||row.event.kind==='escalation').map(row=>row.event.id)]);
  if ($('banners').dataset.key===key) return;
  $('banners').dataset.key = key;
  $('banners').replaceChildren(...superagentWarnings(h,view?.superagent),...list.map(text=>h('p',{class:'banner'},h('span',{'aria-hidden':'true'},'⚠ '),text)));
}
function tick() {
  for (const element of document.querySelectorAll('[data-since]')) {
    const value = since(element.dataset.since,Date.now(),element.dataset.compact==='true');
    if (value) element.textContent = element.dataset.prefix+value+element.dataset.suffix;
  }
  const indicator = $('updated');
  const state = !$('signedout').hidden ? 'signed-out'
    : failedSince!==undefined && Date.now()-(lastUpdate??failedSince)>=30_000 ? 'offline'
    : failedSince!==undefined || refreshing() || lastUpdate===undefined ? 'connecting' : 'online';
  if (indicator.dataset.state!==state) {
    indicator.dataset.state = state;
    const labels = {connecting:'Connecting…',online:'Online','signed-out':'Signed out',
      offline:lastUpdate===undefined ? 'Offline' : 'Offline: last update '+new Date(lastUpdate).toTimeString().slice(0,5)};
    indicator.textContent = labels[state];
  }
  banners();
}
/** Signed out: say so plainly, why, and the way back in from this device, instead of empty sections. */
function signedOut(result) {
  const box = $('signedout'), out = !!result;
  box.hidden = !out;
  $('tabs-wrap').hidden = out;
  if (out) {
    notifications.setOwner(false);
    if (view) ownerEpoch++;
    view = undefined;
    superagentOwner = false;
    $('superagent-page').replaceChildren();delete $('superagent-page').dataset.key;
    mountLayout('signedOut');
    pending.clear();replies.clear();outgoing.length = 0;
    opened.clear();expanded.clear();wide.clear();picked.clear();views.clear();more.clear();
    composed = {project:'',chosen:'',text:''};focusAfter = '';
    $('state').textContent = '';$('updated').removeAttribute('title');renderMachineLeases();
    $('count-now').textContent = '';$('count-needs').textContent = '';
    $('toast').classList.remove('show','actionable');$('toast').replaceChildren();
    const sheet = $('sheet');
    if (sheet.contains(document.activeElement)) document.activeElement.blur();
    sheet.hidden = true;$('sheet-body').replaceChildren();setSheetTitle('');opener = undefined;
    document.documentElement.classList.remove('sheet-open','graph-full');
    if (fullscreen()) document.exitFullscreen?.().catch(()=>{});
    const params = hashParams();
    for (const name of ['detail','ticket','start','full']) params.delete(name);
    history.replaceState(null,'',location.pathname+location.search+(params.size?'#'+params:''));
  }
  if (!out) return;
  $('whats-new-link').hidden = true;
  if (box.dataset.key===JSON.stringify(result)) return;
  box.dataset.key = JSON.stringify(result);
  const expired = query().get('signin')==='expired';
  box.replaceChildren(h('h2',null,'You are signed out'),
    h('p',{class:'reason'},expired?'This sign-in link was already used or has expired: each link works once, for five minutes.'
      :'This browser has no owner session here: it expired after 30 days unused, was signed out, or every session was revoked.'),
    h('p',null,h('strong',null,'To sign in: '),'on the Factory machine run ',h('code',null,'crucible dashboard --origin '+location.origin),
      ' and open the printed link in this browser within five minutes. The session then lasts 30 days from the last visit.'),
    result.tailscaleLogin&&!result.tailscale?h('p',null,'Or sign in with Tailscale: add your Tailscale login to ',h('code',null,'dashboard.tailscaleUsers'),
      ' in config.json on the Factory machine; this page then opens without a link.'):null,
    result.tailscaleLogin&&result.tailscale?h('p',null,'Your Tailscale login is not on the allow-list of this dashboard (dashboard.tailscaleUsers).'):null);
}
function expireSession(result) {
  appliedPoll = ++pollSequence;
  signedOut(result);
  $('signout').hidden = true;
  problem = '';offline = '';
  booted(true);tick();
}
const signOutKey = actionKey(undefined,'signout',{});
async function signOut() {
  try {
    const response = await fetch('/api/signout',{method:'POST',headers:{...ownerHeaders(),'Content-Type':'application/json'},body:'{}'});
    const result = await response.json().catch(()=>({message:'The dashboard did not answer.'}));
    try {localStorage.removeItem('hf-owner-origin');} catch {/* Storage may be disabled. */}
    if (response.ok || response.status===401) expireSession({signedOut:true});
    toast(result.message,response.ok?'ok':'error');
  } catch {
    toast('The dashboard did not answer. Is it still running?','error');
  } finally {
    lastBody = '';
    await poll(true);
  }
}
$('signout').dataset.actionKey = signOutKey;
$('signout').addEventListener('click',()=>void withAction(signOutKey,signOut));
const notifications=notificationSettings(ownerHeaders);
let pollSequence = 0, appliedPoll = 0;
async function poll(once=false) {
  const sequence = ++pollSequence;
  try {
    const response = await fetch('/api/dashboard',{headers:ownerHeaders(),cache:'no-store',signal:AbortSignal.timeout(15000)});
    const text = await response.text();
    if (sequence<appliedPoll) return;
    appliedPoll = sequence;
    if (text!==lastBody || (response.ok && refreshing())) {
      const result = JSON.parse(text);
      if (result.signedOut || response.ok) {
        signedOut(result.signedOut ? result : undefined);
        $('signout').hidden = result.signedIn!=='session';
        superagentOwner = ['session','tailscale','owner'].includes(result.signedIn);
        notifications.setOwner(result.notificationSettings!==false&&superagentOwner);
      }
      problem = result.signedOut ? '' : result.problem ?? '';
      if (result.signedOut) booted(true);
      else if (response.ok && result.snapshot) {
        view = dashboardSnapshot(result.snapshot);
        render();
        if (booting() || refreshing()) booted(false);
      }
      lastBody = text;
    }
    offline = '';
    if (response.ok || (response.status===401 && !$('signedout').hidden)) failedSince = undefined;
    else {
      failedSince ??= Date.now();
      showLoading();
      if (response.status!==401) bootFailed();
    }
    if (response.ok) {
      lastUpdate = Date.now();
      $('updated').title = new Date(lastUpdate).toISOString();
    }
  } catch {
    if (sequence<appliedPoll) return;
    failedSince ??= Date.now();
    showLoading();
    bootFailed();
    offline = 'The dashboard server is not answering. It starts again with the next factory command, or run crucible dashboard.';
  } finally {
    tick();
    if (!once) setTimeout(poll,2000);
  }
}
function syncPageLink() {
  const link = $('nav-page');
  if (PAGE!=='home') {link.href = '/';link.textContent = '‹ Main';link.setAttribute('aria-label','Back to the main page');}
  else {
    link.href = '/projects'+(query().get('project')?'?project='+encodeURIComponent(query().get('project')):'');
    link.textContent = 'Projects';link.removeAttribute('aria-label');
  }
  if(PAGE==='superagent')$('superagent-link').setAttribute('aria-current','page');
  else $('superagent-link').removeAttribute('aria-current');
  document.documentElement.dataset.page = PAGE;
}
function navigateDesktop(name, project) {
  const next = query();
  if (name!==(PAGE==='projects'?'projects':desktopHome??(tab||'now'))) scrollTo(0,0);
  if (name==='projects') {
    if (project!==undefined) next.set('project',project);
  } else {
    if (PAGE==='projects') {next.delete('project');next.delete('delivered');}
    chooseTabForDesktop(name==='needs'?'needs':'now');
    desktopHome = name;
  }
  const path = name==='projects'?'/projects':'/';
  const url = path+(next.size?'?'+next:'');
  if (path!==location.pathname) history.pushState(null,'',url);
  else if (url!==location.pathname+location.search) history.replaceState(history.state,'',url);
  route();
}
function chooseTabForDesktop(name) {
  tab = name;
  try {sessionStorage.setItem(TAB_KEY,name);} catch {/* Storage may be disabled. */}
}
const desktop = desktopDashboard($('desktop'),{
  h,empty,external,needBlock,ownerTarget,decidedLine,projectMenu,accentOf,archivedLink,openSheet,graphPanel,hashParams,query,
  archived:()=>showArchived,render,navigate:navigateDesktop,controls,note,activityBlock,
  decisionDetail,reviewList,acceptanceList,invariantList,checkResultsBlock,finishedWorkerBlock,findingsBlock,memoryUsageLine,guardObservationLine,conversation,
  withEarlier:goal=>withEarlier(goal,view.history),commitLink,live,kept,replaceKeepingScroll,disposeGraphs,
  hideDelivered(hide) {
    const next = query();
    hide ? next.set('delivered','hide') : next.delete('delivered');
    history.replaceState(history.state,'',location.pathname+(next.size?'?'+next:'')+location.hash);
    render();
  },
});
if (PAGE==='home') desktop.initialProject(query().get('project'));
function syncLayout() {
  const brand = document.querySelector('.brand');
  if (wideScreen.matches) brand.setAttribute('role','presentation');
  else brand.removeAttribute('role');
}
wideScreen.addEventListener('change',()=>{
  if (!tab && PAGE==='home') tab = 'now';
  if (!wideScreen.matches && PAGE==='home' && ['history','drafts'].includes(desktopHome)) openFolds = desktopHome;
  syncLayout();
  render();
});
syncLayout();
syncPageLink();
if (hashParams().has('full') && PAGE==='projects') document.documentElement.classList.add('graph-full');
setInterval(tick,1000);
void poll();
