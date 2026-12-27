import {answerWhere,approvalRequester,archivedCount,checkResults,checkSeconds,clock,dashboardGoals,dashboardSnapshot,detailsUnavailable,duration,graphLayers,graphNode,isLong,ownerCases,pausedChats,plainText,stilled,primaryOwnerCase,PHASES,projectBlocks,releaseFooter,requestLabel,richText,sameControl,since,splitProgress,stepDuration,ticketFindings,ticketLabel,attemptLabel,ticketAttempts,ticketRuns,trackerLabelOf,withEarlier,withoutNeeds,workerOutput,wrapLayers} from '/view.js';
import {desktopDashboard} from '/desktop.js';
import {contractCheckRecord} from '/project-view.js';
import {notificationSettings} from '/notifications.js';
import {closeOpening} from '/opening.js';
import {usageParams} from '/usage.js';
import {chatWarning,dashboardWarnings,renderSuperagentPage,showReachFreshness,standstill} from '/superagent-view.js';

const $ = id => document.getElementById(id);
// Cookie domains ignore ports. This second value stays in browser storage for this exact origin.
const ownerProof=location.hash.match(/^#owner=([A-Za-z0-9_-]{43})$/)?.[1];
if (ownerProof) history.replaceState(history.state,'',location.pathname+location.search);
if (ownerProof) try {localStorage.setItem('hf-owner-origin',ownerProof);} catch {/* This page still has the proof. */}
// A sign-in link opens the main page; it returns to the page the owner was sent to before signing in (#41).
if (ownerProof && location.pathname==='/') comeBack();
/** Only our own pages, with the parameters they read: what is kept across a sign-in is read back from storage. */
function keptAddress(text) {
  let url;
  try {url = new URL(text,location.origin);} catch {return undefined;}
  if (url.origin!==location.origin || !/^\/(usage|superagent|projects|project|whats-new)?$/.test(url.pathname)) return undefined;
  const keep = (from, names) => new URLSearchParams([...from].filter(([name])=>names.includes(name))).toString();
  const search = keep(url.searchParams,['project','days','decision','event',...usageParams]);
  const hash = keep(new URLSearchParams(url.hash.slice(1)),['detail','ticket','need','tracker','check','full','metric','rules','rule','delivery','checks']);
  return url.pathname+(search?'?'+search:'')+(hash?'#'+hash:'');
}
/** `here`: the reader signs in on the page itself, so only a ticket that was open on this page may come back. */
function comeBack(here) {
  try {
    const back = JSON.parse(localStorage.getItem('hf-return')??'null');
    localStorage.removeItem('hf-return');
    const url = back && Date.now()-back.at<30*60_000 && keptAddress(back.url??'');
    if (here && url && (url.split('#')[0]!==keptAddress(location.pathname+location.search) || back.section!==(PAGE==='home'?section:undefined))) return;
    if (url) history.replaceState(back.section?{...history.state,section:back.section}:history.state,'',url);
  } catch {/* The main page is still fine. */}
}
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

// ---------- review evidence ----------
const HELP = {
  Planning:'The Orchestrator (Crucible\'s planning agent) turns your request into tickets. Each of its answers is one turn.',
  'Ticket filed':'The ticket in your tracker (GitHub or Azure DevOps) that this work delivers and closes.',
  'Tickets filed':'The tickets in your tracker that this goal was split into.',
  Developer:'An AI Developer implements the ticket in its own copy of the repository and commits a candidate.',
  Verifier:'An independent AI Verifier reviews the candidate against the ticket and the recorded architecture. It passes or rejects with findings.',
  Checks:'Your project\'s own check commands (tests, type checks) run on the candidate.',
  'Waiting for CI':'The configured remote pipeline runs on the reviewed candidate after its local checks pass.',
  Merged:'The verified candidate is merged into the target branch; the ticket is closed.',
  Tickets:'Each ticket runs its own Developer, Verifier, checks and merge, in dependency order.',
  'Final review':'After the last ticket, the Verifier reviews all tickets together against the whole goal.',
  'Orchestrator triage':'The Orchestrator works out how the ticket can continue after repeated rejections.',
  'Ruling review':'Goals started before 1.4.3 only: the Verifier checks the proposed ruling before it goes to you for a decision.',
  'Waiting for you':'The ticket is on hold until you respond to the request.',
  'Waited for you':'The ticket was on hold while Crucible waited for your response.',
  repair:'A repair round: the Verifier or a check rejected an attempt, and the same Developer got the findings and fixed them.',
  temporal:'Temporal is the engine that runs Crucible\'s workflows durably; its page shows the raw run history.',
};
function helpFor(name) {
  if (/^Repair(?: \d+)?$/.test(name)) return 'The same Developer fixes what the step before it rejected. '+HELP.repair;
  if (/^(Waiting for|Not started: waits for) #/.test(name)) return 'This ticket can start after its prerequisite tickets are delivered.';
  if (/^(Final review w|W)aiting for (provider|the (Claude|Codex|Copilot)) limit\b/.test(name)) return 'Crucible resumes this ticket automatically when the usage limit resets.';
  const away = /^(?:Final review w|W)aiting for (?:the provider connection|(Claude|Codex|Copilot)(?=,|$))/.exec(name);
  if (away) return `The worker could not reach ${away[1]??'its provider'}. Crucible tries again by itself and the ticket goes on where it stopped.`;
  return HELP[name] ?? '';
}
const stepAnchor = (owner, step) => 'step-'+owner+'-'+step.id;
/** Whether the Developer went on after a rejected step: only then did it receive that step's findings for a repair. */
function repaired(pipeline, id) {
  const at = pipeline.findIndex(step=>step.id===id);
  return at>=0 && pipeline.slice(at+1).some(step=>/^(Developer|Repair( \d+)?)$/.test(step.name)&&step.state!=='todo'&&step.contribution===pipeline[at].contribution);
}
const findingsTitle = (failed, pipeline, id) => failed&&repaired(pipeline,id) ? 'What the Developer received for the repair:' : 'Findings';
function story(steps, owner, pipeline=steps) {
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
        step.findings?.length?h('div',{class:'callout repair'},h('p',{class:'callout-title'},findingsTitle(failed,pipeline,step.id)),
          step.findings.map((finding,index)=>message(finding,anchor+':f'+index))):null));
    return h('li',null,item);
  }));
}
function verdictBlock(verdict, key) {
  if (!verdict) return null;
  return h('div',{class:'verdict'},
    verdict.points.length?h('ul',{class:'points'},verdict.points.map((point,index)=>h('li',null,message(point,key+':p'+index)))):null,
    verdict.followUps.length?h('div',null,h('p',{class:'who'},'Follow-ups (not blocking)'),h('ul',{class:'points'},verdict.followUps.map(item=>h('li',null,item))),verdict.droppedFollowUps?h('p',{class:'who'},verdict.droppedFollowUps+' more not shown'):null):null,
    verdict.details.length?kept(key+':method',{class:'method'},h('summary',null,'Details: method, revisions, what was read'),verdict.details.map((item,index)=>message(item,key+':d'+index))):null);
}
/** What happened, in order: every verdict and every failure with what the Developer then received. */
function reviewList(item, owner, pipeline=item.pipeline??[]) {
  const reviews = item.reviews;
  if (!reviews?.length) return story(item.pipeline??[],owner,pipeline);
  return [
    item.repeated?h('p',{class:'repeated'},h('strong',null,'Same invariant rejected '+item.repeated.times+' times in a row: '),item.repeated.rule+
      '. Another repair of the same kind is unlikely to help: this ticket probably needs a new plan.'):null,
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
          review.rule?h('p',null,h('strong',null,'Rejected for: '),review.rule):null,
          review.evidence&&review.evidence!==review.summary?h('p',{class:'evidence'},h('strong',null,'Evidence: '),review.evidence):null,
          review.verdict?verdictBlock(review.verdict,key):null,
          !review.pass&&review.findings?.length?h('div',{class:'callout repair'},h('p',{class:'callout-title'},findingsTitle(true,pipeline,review.anchor)),
            review.findings.map((finding,index)=>message(finding,key+':f'+index))):null));
      return h('li',null,node);
    })),
    ...(item.rules??[]).map(rule=>kept(owner+':rule:'+rule.index,{class:'method rule'},h('summary',null,'Full text of '+(rule.id?'Rule '+rule.id:'Invariant '+rule.index)+': '+rule.title),h('p',{class:'message'},rule.text)))];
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
  const defaultOpen = attributes?.open===true;
  const node = h('details',{...attributes,'data-disclosure-key':key,'data-default-open':String(defaultOpen),
    open:defaultOpen!==opened.has(defaultOpen?'closed:'+key:key),
    ontoggle:()=>{if (node.isConnected) rememberDisclosure(node);}},...children);
  const summary = node.firstElementChild;
  if (summary?.localName==='summary') summary.dataset.keep = key;
  return node;
}
function rememberDisclosure(node) {
  const defaultOpen = node.dataset.defaultOpen==='true';
  const key = defaultOpen?'closed:'+node.dataset.disclosureKey:node.dataset.disclosureKey;
  if (node.open!==defaultOpen) opened.add(key);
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
/** Scoped invariants the ticket left out, each by number, title and scope. */
function outOfScopeLine(omitted) {
  if (!omitted?.length) return null;
  return h('p',{class:'muted invariant-out-of-scope',title:'These invariants apply only to the listed paths. This ticket changes none of them, so its review did not check them.'},
    omitted.length+' out of scope for this ticket: '+omitted.map(item=>item.index+(item.title?' '+item.title:'')+' ('+item.scope.join(', ')+')').join('; '));
}
/** The invariants the last review judged, broken first, each named by number and title; a row opens to its evidence, rule and scope. */
function invariantList(list, at, owner, omitted) {
  const skipped = outOfScopeLine(omitted);
  if (!list?.length) return skipped ? h('div',{class:'acceptance invariants'},h('p',{class:'who'},'Architecture invariants'),
    h('p',{class:'muted'},'No invariant applies to this ticket\'s changes.'),skipped) : null;
  const rows = h('ul',{class:'invariant-rows'},list.map(item=>h('li',{class:INVARIANT[item.status][2]},
    kept(owner+':inv'+item.index,{class:'invariant'},
      h('summary',null,h('span',{class:'mark','aria-hidden':'true'},INVARIANT[item.status][0]),
        h('span',{class:'invariant-name'},item.name.replace(/^(Invariant \d+): /,'$1 · ')),
        h('span',{class:'invariant-status'},INVARIANT[item.status][1])),
      h('div',{class:'invariant-body'},
        h('p',{class:'evidence'},h('strong',null,'Evidence: '),item.evidence??h('span',{class:'muted'},'the Verifier gave none.')),
        item.rule?h('p',{class:'invariant-rule'},h('strong',null,'Full text: '),item.rule)
          :h('p',{class:'muted'},'The invariant text this review received was not retained.'),
        item.scope?h('p',{class:'invariant-scope'},h('strong',null,'Scope: '),item.scope.join(', ')):null)))));
  const collapsed = list.length>4 && list.every(item=>item.status==='held');
  const who = h('p',{class:'who',title:'The recorded architecture invariants (ARCHITECTURE.md). Crucible rejects any violated one, and any changed one the ticket did not set out to change.'},'Architecture invariants'+(collapsed?'':asOf(at)));
  // All held: one line that opens to the list.
  if (collapsed)
    return h('div',{class:'acceptance invariants'},who,kept(owner+':invariants',{class:'invariant-all'},
      h('summary',null,'All '+list.length+' invariants held ✓'+(at?' (as of the last review '+clock(at)+')':'')),rows),skipped);
  return h('div',{class:'acceptance invariants'},who,rows,skipped);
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
function conversation(goal) {
  if (!goal.conversation?.length) return null;
  const key = 'talk-'+goal.id;
  const turns = goal.conversation.filter(item=>item.role==='assistant').length;
  return kept(key,{id:key,class:'method talk'},
    h('summary',null,'What was asked and agreed in planning ('+turns+' Orchestrator turn'+(turns===1?'':'s')+')'),
    goal.conversation.map((item,index)=>h('div',{class:'turn '+item.role},h('p',{class:'who'},item.role==='user'?'You':'Orchestrator'),message(item.text,key+':'+index))));
}

// ---------- the read-only page (#976): owner actions go through the superagent ----------
function ticketActionScope(goal, outcome) {
  if (!outcome) return goal;
  return {...goal,outcomeKey:outcome.key,title:outcome.title||ticketLabel(outcome),tickets:outcome.ticket?[outcome.ticket]:[],approval:outcome.approval};
}
/** Sign in from this browser when it runs on the Factory machine: a nonce, then a POST the server checks again (#903). */
async function signInHere() {
  try {
    const nonce = await (await fetch('/api/local-signin',{cache:'no-store'})).json();
    const response = await fetch('/api/local-signin',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({kind:'local-signin',nonce:nonce.nonce})});
    const result = await response.json().catch(()=>({}));
    if (!response.ok || !result.ok) {toast(result.message??'The dashboard did not sign this browser in.','error');return;}
    try {localStorage.setItem('hf-owner-origin',result.proof);} catch {/* Storage may be disabled. */}
    comeBack(true);
    location.reload();
  } catch {
    toast('The dashboard did not answer. Is it still running?','error');
  }
}
const localSignInPart = () => [h('p',null,'Or, if this browser is on the machine that runs Crucible: ',
  h('button',{type:'button',class:'toast-action',onclick:()=>void signInHere()},'Sign in on this machine'),
  ' This signs in whoever uses this machine\u2019s browser, so use it only on your own computer.')];
function toast(text, tone, action, ms=6000) {
  const element = $('toast');
  element.replaceChildren(text,...(action?[' ',h('button',{type:'button',class:'toast-action',onclick:()=>{action.run();}},action.label)]:[]));
  element.dataset.tone = tone;element.classList.add('show');element.classList.toggle('actionable',!!action);
  clearTimeout(toast.timer);
  toast.timer = setTimeout(()=>element.classList.remove('show'),ms);
}
/**
 * Where the owner answers: the page changes nothing (#976). The need's ways out are named, and the answer goes through the
 * superagent chat, which runs the matching command under owner authority. A rule card leaves out the amendment text its full
 * rule already holds.
 */
function answerInChat({goal,label,trackerLabel,content,question}, controls, amendments=true) {
  const seen = new Set(), options = controls.filter(item=>!seen.has(item.label)&&seen.add(item.label));
  const own = ownChoices([content.summary,question].join('\n')), name = trackerLabel ?? shortName(goal.title);
  const example = content.say ?? (own ? '(a)' : exampleAnswer(options));
  return h('div',{class:'answer-in-chat',role:'group','aria-label':'How to answer'+(label?': '+label:'')},
    options.length&&own?h('p',{class:'need-choices'},'The question names choices of its own, such as (a) or (b). Answer with one of those, or with one of these instead:'):null,
    options.length?h('ul',{class:'need-options'},options.map(item=>h('li',{class:item.primary?'primary':null},
      h('strong',null,item.label),item.why?' '+item.why:'',amendments&&item.action==='amend'&&item.text?h('span',{class:'action-amendment'},item.text):null))):null,
    answerWhere(h,content.chats,[goal.projectName??goal.project]),
    // The whole line to type: without the name the chat has to guess which request a bare "(a)" answers (portal faults 182 and 207).
    options.length||own?h('p',{class:'muted answer-name'},example?'Write for example ':'Begin your answer with ',
      h('code',null,name+':'+(example?' '+example:'')),'. ','It waits until you answer; other work goes on.'):null);
}
const shortName = title => {const line = plainText(title).split(/\r?\n/)[0].trim();return line.length>60 ? line.slice(0,59).replace(/\s+\S*$/,'')+'…' : line;};
/** The words an owner would write for the first way that needs none of their own. */
const exampleAnswer = options => {
  const first = options.find(item=>!['compose','answer'].includes(item.action));
  return first&&!['discard','dismiss'].includes(first.action) ? first.label.toLowerCase().replace(/^i /,'I ') : undefined;
};
/** Whether a question lists its own choices as (a), (b) and so on, beside the ways out that Crucible offers. */
const ownChoices = text => /(?:^|\s)\(?a\)\s[\s\S]*\s\(?b\)\s/i.test(text);
const ownerTarget = card => ({detail:card.goal.id,ticket:card.ticketKey,needKey:card.key});
/** What happened in one sentence, the latest findings when they matter, and the ways out. */
function needBlock(entry) {
  const {content,controls,question,showQuestion,notice,approval} = entry;
  const goal = {...ticketActionScope(entry.goal,entry.outcome),approval};
  const questionBlock = showQuestion ? h('div',{class:'orchestrator'},h('p',{class:'who'},'Orchestrator'),
    message(question,'question-'+encodeURIComponent(entry.key))) : null;
  // Nothing to answer (a removed ticket's notice) says nothing about the chat.
  const answer = !content.noAnswer&&(controls.length||showQuestion) ? answerInChat(entry,controls) : null;
  const handling = content.superagentHandling?h('p',{class:'rule-note'},content.superagentHandling):null;
  const landing = entry.outcome?.handLandingNotice?h('p',{class:'rule-note'},entry.outcome.handLandingNotice):null;
  if (notice) return h('div',{class:'need','data-need':content.kind},handling,h('p',{class:'need-summary'},notice),questionBlock,answer,
    approvalBlock(goal));
  if(content.ruleCard){
    const card=content.ruleCard;
    const ruleKey='rule:'+entry.key;
    const fullRule=kept(ruleKey,{class:'full-rule'},
      h('summary',null,'Show the full ruling'),h('div',{'data-scroll-key':ruleKey},card.fullRule));
    return h('div',{class:'need need-rule','data-need':content.kind},handling,landing,
      ...card.summary.map(line=>h('p',{class:'need-summary'},line)),
      h('p',{class:'rule-note'},card.why),
      content.recheckReason?h('p',{class:'rule-note'},content.recheckReason):null,
      answerInChat(entry,controls,false),h('p',{class:'rule-note'},card.blocked),fullRule,questionBlock);
  }
  return h('div',{class:'need need-'+content.kind,'data-need':content.kind},handling,landing,
    content.asksOnly&&questionBlock?null:h('p',{class:'need-summary'},content.summary),
    content.recheckReason?h('p',{class:'rule-note'},content.recheckReason):null,
    content.findings?.length?h('ul',{class:'need-findings'},content.findings.map(line=>h('li',null,line))):null,
    questionBlock,answer,content.plannerErrors?kept('planner-errors:'+entry.key,{class:'full-rule'},
      h('summary',null,'What was wrong with the planner’s answer'),h('div',null,rich(content.plannerErrors))):null,approvalBlock(goal));
}
// ---------- cards ----------
function approvalBlock(goal) {
  const asked = goal.approval;
  if (!asked) return null;
  const requester = approvalRequester(goal);
  const name = requester && ticketLabel(requester);
  return h('div',{class:'callout approval'},h('p',{class:'callout-title',tabindex:'-1'},asked.role+(name?' on '+name:'')+' asks for approval'),
    asked.cwd?h('p',{class:'muted small'},'In '+asked.cwd):null,
    asked.command?h('pre',{class:'command'},asked.command):null,
    asked.scopes?h('div',null,h('p',{class:'who'},'Requested permissions'),h('pre',{class:'command'},asked.scopes)):null,
    asked.truncated?h('p',{class:'warning'},'⚠ Too long to show in full, so Crucible cannot approve it: answer it in the worker terminal.'):null,
    asked.answered?h('p',{class:'pending'},h('span',{class:'spinner','aria-hidden':'true'}),'The '+(asked.answered==='accept'?'approval':'decline')+' was sent; waiting for the worker.'):null,
    asked.reason?h('p',null,h('strong',null,'Reason: '),asked.reason):null,
    asked.until?h('p',{class:'muted small'},'Declined automatically at '+clock(asked.until)+' if nobody answers.'):null);
}
function memoryUsageLine(usage,byRole) {
  if(!usage)return null;
  const roles=byRole&&Object.keys(byRole).length?Object.entries(byRole):[['workers',usage]];
  const ratio=entry=>Number.isFinite(entry.graphToShellRatio)?entry.graphToShellRatio:entry.shellReads>0?entry.graphCalls/entry.shellReads:undefined;
  const describe=entry=>entry.graphCalls+' graph calls (attempted) · '+entry.nativeReads+' native reads · '+entry.shellReads+' shell reads'+
    (ratio(entry)!==undefined?' ('+ratio(entry).toFixed(2)+' per shell read)':'')+
    (entry.graphRejected?' · '+entry.graphRejected+' graph calls rejected by the guard':'');
  const unused=usage.unusedRuns?h('p',{class:'muted'},'The graph was ready but never queried in '+usage.unusedRuns+' of '+usage.readyRuns+' workers that read source.'):null;
  return h('div',{class:'memory-usage'},roles.map(([role,entry])=>h('p',{class:'muted'},role.charAt(0).toUpperCase()+role.slice(1)+' · '+describe(entry))),unused);
}
function guardObservationLine(count) {
  return count?h('p',{class:'muted'},count+(count===1?' command':' commands')+' went against a working rule for agents. Crucible only writes this down: the work went on, and there is nothing for you to do.'):null;
}
const LEGEND = {delivered:'Delivered',open:'Open again','tracker-queued':'Queued',running:'Running (an AI agent works)',repairing:'Repairing','in-progress':'In progress (no agent: Crucible runs a check or merge)',
  blocked:'Blocked, needs you','needs-owner':'Needs you for a Re-check or decision','waits-for-ticket':'Not started, waits for a ticket',
  'not-started':'Not started','external-wait':'Waits outside Crucible',paused:'Paused',stopped:'Stopped'};
/** One compact legend per graph, naming only what this graph shows. */
const VIEW_KEY = 'hf-request-view';
/** List or Graph, remembered on this device; List is the default. */
let requestView = (()=>{try {return localStorage.getItem(VIEW_KEY)==='graph' ? 'graph' : 'list';} catch {return 'list';}})();
function setRequestView(value) {
  requestView = value;
  try {localStorage.setItem(VIEW_KEY,value);} catch {/* Storage may be disabled; the choice lasts for this page. */}
  render();
}
function splitLine(goal) {
  if (!goal.split) return null;
  return h('div',{class:'split'},h('p',{class:'split-line'},h('strong',null,'1 goal · '+goal.split.count+' tickets'),' · '+splitProgress(goal),
    goal.startedAt?goal.endedAt?' · took '+duration(Date.parse(goal.endedAt)-Date.parse(goal.startedAt)):live(goal.startedAt,' · for '):null),
    kept('split-method:'+goal.id,{class:'method split-more'},h('summary',null,'How a split goal runs'),
      h('p',null,'The tickets run in dependency order, each with its own Developer, Verifier and checks; tickets with nothing left to wait for run in parallel. A final review checks them together.'+
        (goal.split.route?' Route: '+goal.split.route+'.':''))));
}
function requestTickets(goal, list) {
  return h('section',{class:'desk-request-tickets'},
    h('header',{class:'desk-section-heading'},h('h3',null,'Tickets in this goal'),
      h('div',{class:'view-switch',role:'group','aria-label':'Show the tickets as'},
        [['list','List'],['graph','Graph']].map(([value,label])=>h('button',{type:'button',class:'secondary','aria-pressed':String(requestView===value),
          'data-keep':'request-view:'+value,onclick:()=>setRequestView(value)},label)))),
    requestView==='graph'?ticketGraph(goal):list);
}
/** Columns left to right when they fit; otherwise, and always at phone width, layers top to bottom. */
const graphFlow = layers => innerWidth<=640 || layers.length*236>Math.min(innerWidth,1180)-120 ? 'down' : 'across';
function ticketGraph(goal) {
  const {layers,edges} = graphLayers(goal.outcomes);
  const flow = graphFlow(layers);
  const runs = ticketRuns(view,goal), earlier = ticketAttempts(view,goal);
  const nodes = new Map(goal.outcomes.map(outcome=>[outcome.key,graphNode(outcome,goal,runs,earlier)]));
  const rows = flow==='down' ? wrapLayers(layers,3,edges) : layers.map((keys,layer)=>({layer,keys}));
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('class','graph-edges');svg.setAttribute('aria-hidden','true');
  const box = h('div',{class:'graph '+flow,role:'group','aria-label':'Tickets as a graph. An arrow from one ticket to another means the second waits for the first.'},svg,
    rows.map((row,index)=>h('div',{class:'graph-layer'+(index&&rows[index-1].layer===row.layer?' wrapped':'')},
      row.keys.map(key=>graphButton(goal,nodes.get(key))))));
  box.edges = edges.map(edge=>({...edge,met:nodes.get(edge.from).phase==='delivered'}));
  edgeWatch?.observe(box);
  const shown = [...nodes.values()].find(node=>openAttempts===goal.id+'~'+node.key);
  return h('div',{class:'graph-view'},box,shown?attemptsList(shown.label,shown.earlier):null,graphLegend([...nodes.values()],edges));
}
/** The node whose "3rd attempt" badge was tapped; its earlier attempts show below the graph. */
let openAttempts = '';
const attemptsSaid = (runs, earlier) => runs>1 ? attemptLabel(runs)+(earlier.length?' (earlier: '+earlier.map(item=>item.word+(item.reason?': '+item.reason:'')).join('; ')+')':'') : '';
const attemptsBadge = (id, runs) => h('span',{class:'graph-runs','data-runs':id,title:'Tap for the earlier attempts'},'↻ '+attemptLabel(runs));
/** How each earlier attempt of a ticket ended: end state and one line why, oldest first. */
function attemptItems(earlier) {
  const day = at => at ? new Date(at).toLocaleDateString('en-GB',{day:'numeric',month:'short'}) : '';
  return earlier.map((item,index)=>h('li',null,h('span',{class:'attempt-number'},attemptLabel(index+1).replace(/ attempt$/,'')+': '),
    h('strong',null,item.word),item.reason?' · '+item.reason:'',
    item.request||item.at?h('span',{class:'muted'},' · '+[item.request,day(item.at)].filter(Boolean).join(', ')):null));
}
function attemptsList(label, earlier) {
  return h('section',{class:'graph-attempts','aria-label':'Earlier attempts of '+label},
    h('header',null,h('strong',null,'Earlier attempts of '+label),
      h('button',{type:'button',class:'text-button',onclick:()=>{openAttempts='';render();}},'Close')),
    h('ol',null,attemptItems(earlier)));
}
/** A tap on the badge lists the earlier attempts instead of opening the ticket. */
function tappedAttempts(event, id) {
  if (!event.target.closest?.('[data-runs]')) return false;
  event.stopPropagation();
  openAttempts = openAttempts===id ? '' : id;
  render();
  return true;
}
function graphButton(goal, node) {
  const said = [node.label+' '+node.title,node.word,node.detail,node.round,attemptsSaid(node.runs,node.earlier),node.now?'running now':''].filter(Boolean).join(', ');
  const id = goal.id+'~'+node.key;
  return h('button',{type:'button',class:'graph-node '+node.phase+(node.now?' current':''),'data-goal':goal.id,'data-node':node.key,
    'aria-label':said,title:said,onclick:event=>tappedAttempts(event,id)||openSheet({detail:goal.id,ticket:node.key})},
    node.now?h('span',{class:'graph-now','aria-hidden':'true'},'NOW'):null,
    h('span',{class:'graph-top','aria-hidden':'true'},h('span',{class:'graph-icon'},node.icon),h('span',{class:'graph-label'},node.label),
      node.runs>1?attemptsBadge(id,node.runs):null),
    h('span',{class:'graph-title','aria-hidden':'true'},node.title),
    h('span',{class:'graph-state','aria-hidden':'true'},node.word),
    node.detail?h('span',{class:'graph-wait','aria-hidden':'true'},node.detail):null,
    node.round?h('span',{class:'graph-round','aria-hidden':'true'},node.round):null);
}
/** One compact legend per graph, naming only what this graph shows. */
function graphLegend(nodes, edges) {
  const shown = new Set(nodes.map(node=>node.phase));
  return h('ul',{class:'graph-legend','aria-label':'Legend'},
    Object.keys(PHASES).filter(phase=>shown.has(phase)).map(phase=>h('li',{class:'legend-item '+phase},
      h('span',{class:'legend-swatch','aria-hidden':'true'},PHASES[phase].icon),LEGEND[phase])),
    nodes.some(node=>node.runs>1)?h('li',null,'↻ Attempts of the ticket; tap one for how the earlier ones ended'):null,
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
function reconcile(container, items, keyOf, render, extra='') {
  const existing = new Map([...container.children].map(child=>[child.dataset.key,child]));
  const nodes = items.map(item=>{
    const key = keyOf(item), signature = JSON.stringify(item)+extra;
    const old = existing.get(key);
    if (old && old.dataset.signature===signature) return old;
    const focused = old?.contains(document.activeElement) ? document.activeElement : null;
    const find = focused && sameControl(old,focused);
    old?.querySelectorAll('[data-disclosure-key]').forEach(rememberDisclosure);
    const node = render(item);
    node.dataset.key = key;node.dataset.signature = signature;
    const again = find?.(node);
    if (again) queueMicrotask(()=>{
      again.focus({preventScroll:true});
      if (focused.selectionStart!=null) again.setSelectionRange(focused.selectionStart,focused.selectionEnd);
    });
    return node;
  });
  if (nodes.length!==container.children.length || nodes.some((node,index)=>container.children[index]!==node))
    replaceKeepingScroll(container,nodes);
}
const empty = (text, ...extra) => h('div',{class:'empty'},h('p',null,text),...extra);

let view, lastBody = '', problem = '', offline = '';
let refreshedAt;
let superagentOwner = false;
let lastUpdate, failedSince, servedAt;
// Back from the background (#960): polls failed while the page was hidden or suspended, so the page reconnects quietly until a poll answers or this long passes.
// Monotonic time: phones often re-sync the wall clock on wake.
const resumeGraceMs = 15_000, bootGraceMs = 15_000, pageStartedAt = performance.now();
let resumedAt = -Infinity, resumeSequence = 0;
const pageHidden = () => document.visibilityState==='hidden';
const reconnecting = () => performance.now()-resumedAt<resumeGraceMs;
/** The server has stopped answering: failed polls for 30 s, outside a quiet reconnect. The header and the Superagent page's reach line share it. */
const serverOffline = () => failedSince!==undefined && Date.now()-(lastUpdate??failedSince)>=30_000 && !reconnecting();
// A browser with site data blocked throws at the mere mention of a storage: name it, and reach for it inside the try.
const stored = (storage, key) => {try {return window[storage].getItem(key)??undefined;} catch {return undefined;}};
const storedList = key => {try {const list = JSON.parse(stored('sessionStorage',key)??'[]');return Array.isArray(list)?list:[];} catch {return [];}};
const expanded = new Set(), opened = new Set(storedList('opened'));
addEventListener('pagehide',()=>{try {sessionStorage.setItem('opened',JSON.stringify([...opened]));} catch {/* Storage may be disabled. */}});
const query = () => new URLSearchParams(location.search);
const pageOfUrl = () => ({'/usage':'usage','/projects':'projects','/project':'project','/whats-new':'whats-new','/superagent':'superagent'})[location.pathname.replace(/\/$/,'')]??'home';
let PAGE = pageOfUrl(), section;
const LEGACY = {'#running':'now','#needs':'needs','#history':'history','#start':'now','#drafts':'drafts'};
// Now, Needs you, History and Drafts share the address "/": each history entry keeps which one it shows, for Back, Forward and reload.
function placeSection() {
  if (PAGE!=='home') return;
  const named = LEGACY[location.hash];
  section = named ?? history.state?.section ?? section ?? 'now';
  if (named || history.state?.section!==section)
    history.replaceState({...history.state,section},'',named?location.pathname+location.search:location.href);
}
placeSection();

// ---------- where the page is: the open ticket and the full-page graph live in the URL hash, so Back closes them ----------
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
/** What names an open ticket in the address. */
const sheetParams = ['detail','ticket','need','tracker','check'];
let focusAfter = '', opener, scrolledTo = 0, openedOn = '', openedWide = 0;
/** The page under an open ticket, so that only a return to it restores its place. */
const pageUnder = () => JSON.stringify([PAGE,PAGE==='home'?section:'',query().get('project')]);
/** Opens the sheet on retained work or a queued tracker ticket. */
function openSheet(target) {
  if ($('sheet').hidden) opener = document.activeElement;
  const params = hashParams();
  for (const name of sheetParams) params.delete(name);
  if (target.tracker) params.set('tracker',target.tracker);
  else {
    params.set('detail',target.detail);
    if (target.ticket) params.set('ticket',target.ticket);
    if (target.needKey) params.set('need',target.needKey);
    if (target.check) params.set('check',target.check);
  }
  focusAfter = target.focus ?? '';
  setHash(params,$('sheet').hidden);
}
const closeSheet = () => leave(sheetParams);
addEventListener('popstate',()=>{
  route();
  // The report is read again, so the page has no height yet when the browser puts the reader back.
  if (PAGE==='usage') returnTo(history.state?.place);
});
function route() {
  PAGE = pageOfUrl();
  $('help').open = false;
  syncPageLink();
  placeSection();
  const full = PAGE==='projects' && hashParams().get('full')==='1';
  if (!full && fullscreen()) document.exitFullscreen?.().catch(()=>{});
  document.documentElement.classList.toggle('graph-full',full);
  render();
}
const fullscreen = () => document.fullscreenElement===document.documentElement;

const ACCENTS = 6;
/** Each project keeps its colour and its sign: its place among the registered projects. */
const placeOf = id => {const index = view?.projects.findIndex(project=>project.id===id) ?? -1;return (index<0?view.projects.length:index)%ACCENTS;};
const accentOf = id => 'var(--accent-'+placeOf(id)+')';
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
/** What was decided on this ticket: the latest active decision in one line, the whole history on demand. Override goes through the superagent. */
function decidedLine(row) {
  const decision = row.decided, all = row.outcome?.decisions ?? [decision];
  const overruled = decision.review?.overrules?.length ? ' · overrules '+decision.review.overrules.map(item=>item.finding).join(', ') : '';
  return h('div',{class:'decided-line'},kept('live-decisions:'+row.goal.id+':'+row.outcome.key,null,
      h('summary',null,(decision.superagent?decision.superagent+' decided: ':decision.by==='owner'?'You decided: ':'Orchestrator decided: ')+
        decision.title+overruled+(all.length>1?' ('+all.length+' decisions)':'')),
      ...all.map(decisionDetail)));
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
/** The first thing in a live ticket's detail: the latest activity in full and the recent ones. */
function activityBlock(item, owner) {
  const latest = item?.tail, list = item?.activity?.length ? item.activity : latest ? [latest] : [];
  const contributors = item?.team?.filter(member=>member.tail) ?? [];
  if (!latest&&!contributors.length) return null;
  const description = latest&&activityKind(latest.text);
  // A shell command reads as its plain description first; the command as run sits behind a toggle.
  const command = entry => entry.command ? kept(owner+':command',{class:'activity-command'},h('summary',null,'Command'),h('code',null,entry.command)) : null;
  return h('section',{class:'activity','aria-label':'What the worker is doing'},
    description?h('p',{class:'activity-latest'},h('strong',null,latest.role),' ',description.kind?h('span',{class:'tail-kind'},description.kind):null,' ',
      h(description.code&&!latest.command?'code':'span',null,description.rest),latest.at?h('span',{class:'muted'},' · ',live(latest.at,'',' ago')):null):null,
    description?command(latest):null,
    h('ol',{class:'activity-list','aria-label':'Recent activity'},
      list.slice().reverse().map(entry=>h('li',entry.command?{title:entry.command}:null,entry.at?h('span',{class:'activity-at'},clock(entry.at)):null,' ',h('span',null,entry.text))),
      contributors.map(member=>h('li',member.tail.command?{title:member.tail.command}:null,h('strong',null,member.name),' · ',member.tail.text))));
}
const ARCHIVED_KEY = 'hf-show-archived';
let showArchived = (()=>{try {return sessionStorage.getItem(ARCHIVED_KEY)==='1';} catch {return false;}})();
function toggleArchived() {
  showArchived = !showArchived;
  try {sessionStorage.setItem(ARCHIVED_KEY,showArchived?'1':'');} catch {/* Storage may be disabled. */}
  render();
}
/** Show archived (n): at the bottom of the tabs and of the picker. */
const archivedLink = () => archivedCount(view) ? h('button',{type:'button',class:'text-button show-archived','data-key':'archived','data-signature':String(showArchived)+archivedCount(view),
  onclick:toggleArchived},(showArchived?'Hide archived':'Show archived')+' ('+archivedCount(view)+')') : null;
// ---------- the sheet: a request's or a ticket's existing detail ----------
function findGoal(id) {
  const all = dashboardGoals(view);
  return all.find(goal=>goal.id===id);
}
function setSheetTitle(text, title=text) {
  const heading = $('sheet-title');
  heading.textContent = text;
  heading.title = title;
  $('sheet').setAttribute('aria-label',title);
}
/** The top row of an open ticket: the way back by the name of the page it came from, and the ticket's state. */
function setSheetBar(chip) {
  const back = '‹ '+desktop.pageName(), box = $('sheet-state');
  if ($('sheet-close').textContent!==back) $('sheet-close').textContent = back;
  if (!chip) box.replaceChildren();
  else if (!box.firstChild?.isEqualNode(chip)) box.replaceChildren(chip);
}
function renderSheet() {
  const params = hashParams(), sheet = $('sheet');
  const detail = params.get('detail');
  const queued = desktop.queuedTicket(params.get('tracker'));
  const goal = detail ? findGoal(detail) : undefined;
  const ticketKey = params.get('ticket');
  const check = params.get('check');
  const checkProof = detail && check ? desktop.contractCheck(detail,ticketKey,check) : undefined;
  const outcome = ticketKey===null ? undefined : goal?.outcomes.find(item=>item.key===ticketKey);
  const needKey = params.get('need');
  const cases = goal ? ownerCases(goal).filter(card=>ticketKey===null||card.ticketKey===ticketKey) : [];
  const selected = cases.find(card=>card.key===needKey);
  const card = selected ?? primaryOwnerCase(cases);
  const staleTicket = detail!==null && ticketKey!==null && !outcome;
  // A push or a saved link names a goal the snapshot no longer holds: say so rather than leave the owner on Now (#981).
  const missing = detail!==null && !goal && !staleTicket && !checkProof && !queued && !!view?.at;
  const open = !!goal || staleTicket || missing || !!checkProof || !!queued;
  if (!open) {
    if (!sheet.hidden) {
      const lost = document.activeElement===document.body||sheet.contains(document.activeElement);
      sheet.hidden = true;document.documentElement.classList.remove('sheet-open');$('sheet-body').replaceChildren();
      if (openedOn!==pageUnder()) {
        scrollTo(0,0);
        if (lost) $('main').focus({preventScroll:true});
        return;
      }
      const row = opener?.isConnected && opener.getClientRects().length ? opener : desktop.focusedRow();
      (row??$('main')).focus({preventScroll:true});
      // A turned phone lays the list out anew, so the old offset shows another part of it: bring the row itself into view.
      // One frame later: the browser puts its own old offset back after Back.
      if (innerWidth!==openedWide && row) requestAnimationFrame(()=>row.scrollIntoView({block:'center'}));
      else scrollTo(0,scrolledTo);
    }
    return;
  }
  setSheetBar(queued?desktop.chip(queued.chip):goal&&!staleTicket&&!goal.detailsUnavailable?desktop.ticketChip(goal,outcome,card):undefined);
  const targetKey = JSON.stringify([detail,ticketKey,queued?.id,check,checkProof?.run.id]);
  const changedTarget = sheet.hidden||sheet.dataset.target!==targetKey;
  sheet.dataset.target = targetKey;
  if (sheet.hidden) {scrolledTo = scrollY;openedOn = pageUnder();openedWide = innerWidth;}
  sheet.hidden = false;document.documentElement.classList.add('sheet-open');
  if (checkProof && (!goal || staleTicket || goal.detailsUnavailable)) {
    setSheetTitle(ticketKey ? 'Ticket '+ticketKey : 'Check results');
    reconcile($('sheet-body'),[checkProof],()=>targetKey,()=>h('div',{class:'sheet-detail'},contractCheckRecord(h,checkProof)));
  } else if ((staleTicket || goal?.detailsUnavailable) && cases.length) {
    setSheetTitle(goal.title);
    reconcile($('sheet-body'),[{goal,ticketKey,needKey}],()=>JSON.stringify([detail,ticketKey,needKey]),
      ()=>h('div',{class:'sheet-detail'},cases.map(entry=>needBlock(entry))));
  } else if (staleTicket || goal?.detailsUnavailable) {
    setSheetTitle(staleTicket ? 'Ticket '+ticketKey : goal.projectName);
    reconcile($('sheet-body'),[{detail,ticketKey,staleTicket}],()=>JSON.stringify([detail,ticketKey,'unavailable']),
      ()=>empty(staleTicket?'This ticket is no longer active.':detailsUnavailable));
  } else if (goal) {
    const scoped = ticketActionScope(goal,outcome);
    const activeTab = desktop.selectDetail(goal,outcome);
    setSheetTitle(goal.projectName+' · '+(trackerLabelOf(outcome??(goal.outcomes.length===1?goal.outcomes[0]:undefined))??(outcome?ticketLabel(outcome):requestLabel(goal)??'Goal')),scoped.title);
    reconcile($('sheet-body'),[{...goal,ticketKey,needKey}],item=>'detail:'+item.id+':'+(item.ticketKey??''),
      ()=>desktop.detail(goal,outcome,{scoped,cases,card,checkProof}),
      (still?.idle?'|still':'')+'|'+activeTab+'|'+requestView+(requestView==='graph'?'|'+innerWidth+'|'+openAttempts:'')+'|'+JSON.stringify(checkProof));
  } else if (missing) {
    const closed = view.gone?.find(item=>item.id===detail);
    setSheetTitle(closed?.title??'Goal not found');
    reconcile($('sheet-body'),[{detail,...closed}],item=>JSON.stringify([item.detail,item.replacedBy?.id,closed?'closed':'missing']),
      ()=>closed ? empty(closed.replacedBy?'This request is closed: a later request took it over.':'This request is closed. Nothing more happens with it.',
        closed.replacedBy?h('button',{type:'button',class:'desk-link',onclick:()=>openSheet({detail:closed.replacedBy.id})},'Open '+closed.replacedBy.title):null)
        : empty('This goal is not on the dashboard. Ask your superagent chat about it.'));
  } else {
    setSheetTitle(queued.ticket+' · '+queued.title,queued.title);
    reconcile($('sheet-body'),[queued],item=>item.id,()=>desktop.queuedDetail(queued));
  }
  if (changedTarget || focusAfter) {
    if (changedTarget) scrollTo(0,0);
    queueMicrotask(()=>{
      const target = focusAfter==='approval' ? $('sheet-body').querySelector('.approval .callout-title')
        : checkProof ? $('contract-check-run') : $('sheet-close');
      if (focusAfter==='approval') $('sheet-body').querySelector('.approval')?.scrollIntoView({block:'start'});
      if (checkProof) {
        const record=$('contract-check-run');
        const section=record?.closest('details');
        if (section) section.open=true;
        record?.scrollIntoView({block:'nearest'});
      }
      (target ?? $('sheet-close')).focus({preventScroll:true});
      focusAfter = '';
    });
  }
}
$('sheet-close').addEventListener('click',closeSheet);
// A ticket named on the Superagent page opens over that page, so closing it leads back there.
$('superagent-page').addEventListener('click',event=>{
  const link = event.target.closest?.('a[href^="#detail="]');
  if (!link||event.ctrlKey||event.metaKey||event.shiftKey) return;
  event.preventDefault();
  const target = new URLSearchParams(link.hash.slice(1));
  openSheet({detail:target.get('detail'),ticket:target.get('ticket')??undefined});
});
// The help closes on Escape, on a click beside it and on a change of page (route). It takes the height left under the header.
const help = $('help');
function fitHelp() {
  if (help.open) help.style.setProperty('--help-top',help.querySelector('.help-panel').getBoundingClientRect().top+'px');
}
help.addEventListener('toggle',fitHelp);
addEventListener('resize',fitHelp);
document.addEventListener('click',event=>{if (!help.contains(event.target)) help.open = false;},true);
// Esc closes the help, or else the ticket, or the full-page graph under it.
addEventListener('keydown',event=>{
  if (event.key==='Escape'&&!document.querySelector('dialog[open]')) {
    if (help.open) {event.preventDefault();help.open = false;help.querySelector('summary').focus();return;}
    if (!$('sheet').hidden) {event.preventDefault();closeSheet();return;}
    if (document.documentElement.classList.contains('graph-full')) {event.preventDefault();exitFull();}
  }
});
// Links to a step inside a detail scroll to it; they never change the address, which holds the open sheet.
$('sheet-body').addEventListener('click',event=>{const link = event.target.closest?.('a[href^="#"]');if (link) event.preventDefault();},true);

// Skipping to the content must not change the address, which holds the open ticket.
document.querySelector('.skip').addEventListener('click',event=>{
  event.preventDefault();
  $('main').scrollIntoView();
  ($('sheet').hidden?$('main'):$('sheet-close')).focus({preventScroll:true});
});

// ---------- full screen of the Projects page's graph ----------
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
let resizing;
addEventListener('resize',()=>{
  clearTimeout(resizing);
  resizing = setTimeout(()=>{if (requestView==='graph'&&!$('sheet').hidden) render();},150);
});

// ---------- render ----------
/** What the failed loading screen covers takes no focus: Retry is the first stop of the Tab key. */
function underBoot(inert) {
  for (const part of document.body.children) if (part.id!=='boot') part.inert = inert;
}
/** Dismiss the shell after rendering the snapshot or signed-out answer. */
function booted() {
  closeOpening();
  document.documentElement.classList.remove('booting','boot-failed','refreshing');
  underBoot(false);
  clearTimeout(slowBoot);
  giveFocusBack();
}
/** What had the focus when a return to the tab hid the page: hiding drops it, so it gets it back, with the caret. */
let held;
function giveFocusBack() {
  const {element,find,selection} = held??{};
  held = undefined;
  if (!element || document.activeElement!==document.body && document.activeElement!==element) return;
  const again = element.isConnected ? element : find(document.body);
  again?.focus({preventScroll:true});
  if (again && selection[0]!=null) again.setSelectionRange(...selection);
}
const booting = () => document.documentElement.classList.contains('booting') || document.documentElement.classList.contains('boot-failed');
// A first load that takes long says so; one that fails says so and offers Retry, instead of a skeleton that never resolves.
const slowBoot = setTimeout(()=>{if (booting() && !view) $('boot-status').textContent = 'Still connecting…';},4000);
function bootFailed() {
  // A tab the system reloads on return often starts before the network does: keep saying Connecting… for a while.
  if (view || !booting() || performance.now()-pageStartedAt<bootGraceMs) return;
  closeOpening();
  document.documentElement.classList.add('boot-failed');
  underBoot(true);
  $('boot-status').textContent = 'Offline: the dashboard is not answering.';
  $('boot-retry').hidden = false;
}
$('boot-retry').addEventListener('click',()=>{
  document.documentElement.classList.remove('boot-failed');
  $('boot-status').textContent = 'Connecting…';$('boot-retry').hidden = true;
  lastBody = '';void poll(true);
});
const refreshing = () => document.documentElement.classList.contains('refreshing');
// Only the return to a tab hides what is there (resume); a failed poll never does.
function showLoading() {
  // A pause also stops the server: the page keeps what it last knew, under the card that says so.
  // So it does while the server stays silent.
  if (!view || view.factoryPause || serverOffline() || !$('signedout').hidden || refreshing()) return;
  $('boot-status').textContent = 'Loading…';
  $('boot-retry').hidden = true;
  const element = document.activeElement;
  held = element&&element!==document.body ? {element,find:sameControl(document.body,element),
    selection:[element.selectionStart,element.selectionEnd,element.selectionDirection??undefined]} : undefined;
  document.documentElement.classList.add('refreshing');
}
/** The refresh after a return failed: what the page showed before comes back; the header says that it is not current. */
const showLastContent = () => {if (view && refreshing()) booted();};
// Back from the background: show the shell and refresh at once.
function resume() {
  if (!view) return;
  // Failures from while the page was away say nothing about the server now.
  resumedAt = performance.now();resumeSequence = pollSequence;failedSince = undefined;offline = '';
  showLoading();tick();
  void poll(true);
}
addEventListener('pageshow',event=>{if (event.persisted) resume();});
document.addEventListener('visibilitychange',()=>{
  if (document.visibilityState!=='visible') return;
  // Back from another tab or app is a new look; back from another dashboard page (Back, the action log) is the same visit.
  if (!leftPage) startLook();
  resume();
});
/** Dismissed release notes are this browser's choice: the page writes nothing to the Factory (#976). */
const WHATS_NEW_KEY = 'hf-whats-new-dismissed';
const whatsNewDismissed = releaseId => {try {return localStorage.getItem(WHATS_NEW_KEY)===releaseId;} catch {return false;}};
function dismissWhatsNew(releaseId) {
  try {localStorage.setItem(WHATS_NEW_KEY,releaseId);} catch {/* Storage may be disabled. */}
}
const whatsNew = () => view.whatsNew && !whatsNewDismissed(view.whatsNew.releaseId) ? view.whatsNew : undefined;
function renderWhatsNew() {
  const page = $('whats-new-page'), notes = whatsNew();
  const key = notes?.releaseId??'dismissed';
  if (page.dataset.key===key) return;
  page.dataset.key = key;
  const dismiss = () => {
    dismissWhatsNew(notes.releaseId);
    history.replaceState(null,'','/');
    route();
    $('main').focus();
  };
  /** The Markdown of a release note: code, bold and web links, as nodes and never as HTML. Any other link keeps only its text. */
  const markdown = text => text.split(/(`[^`]+`|\*\*(?=\S).+?(?<=\S)\*\*|\[[^\]]+\]\((?:[^()\s]|\([^()\s]*\))+\))/g).map(part=>{
    if (/^`[^`]+`$/.test(part)) return h('code',null,part.slice(1,-1));
    if (/^\*\*.+\*\*$/.test(part)) return h('strong',null,markdown(part.slice(2,-2)));
    const [,label,url] = /^\[([^\]]+)\]\((.+)\)$/.exec(part)??[];
    // Without a base address a relative link is no address, so `external` leaves it out.
    return label ? external(markdown(label),url)??markdown(label) : part;
  });
  const items = lines => h('ul',null,lines.map(line=>h('li',null,markdown(line))));
  page.replaceChildren(
    h('div',{class:'card-head'},h('h2',{id:'whats-new-title',class:'title'},"What's new"),
      notes?h('button',{type:'button',class:'secondary',onclick:dismiss},'Dismiss'):null),
    ...(notes ? notes.sections.map(section=>h('article',{class:'card whats-new-release'},
      h('h3',null,section.version),h('h4',null,'What changed'),items(section.changes),
      h('h4',null,'What to do after updating'),
      section.actions.length?items(section.actions.map(item=>item.text)):h('p',null,'Nothing to do'))) :
      [h('p',{class:'muted'},'No new release notes.')]),
  );
}
function render() {
  if (!view) return;
  if (!$('signedout').hidden) return;
  $('desktop').hidden = false;
  $('whats-new-page').hidden = PAGE!=='whats-new';
  $('superagent-page').hidden = PAGE!=='superagent';
  // The header takes its final height first: it can wrap on a phone, and a page restores its scroll position below it.
  showAsOf();
  if (view.factoryPause&&still?.idle) stilled(view);
  $('whats-new-link').hidden = !whatsNew() || PAGE==='whats-new';
  if (PAGE==='home') section ??= 'now';
  const shown = withoutNeeds(view,still?.covers);
  desktop.render({...shown,standstill:!!still?.idle,stop:still},PAGE==='home'?section:PAGE,projectBlocks(shown,Date.now(),showArchived));
  if (PAGE==='whats-new') renderWhatsNew();
  else if(PAGE==='superagent')renderSuperagentPage($('superagent-page'),view.superagent,superagentOwner,
    {decision:query().get('decision'),event:query().get('event')},{h,kept,view,fetchLog,freshness:reachClock,
      projects:(view.projects??[]).map(project=>project.id)});
  looked();
  renderSheet();
  $('state').textContent = 'State '+view.state+' · '+releaseFooter(view.release,view.versionLabel,view.updateAvailable,view.releaseChannel);
  warnings();
}
/**
 * The time of the snapshot the page shows (#977): the dashboard read every ticket's status from its workflow (#972) then, so the
 * page and the superagent read the same record and the owner sees how old it is.
 */
function showAsOf() {
  // An unchanged snapshot keeps its time, and the server says when it last read everything again.
  const box = $('as-of'), read = Date.parse(refreshedAt??''), at = read>Date.parse(view.at)&&read<=Date.now()+60_000 ? refreshedAt : view.at;
  const shown = clock(at);
  box.hidden = !shown;
  if (box.dataset.at===at) return;
  box.dataset.at = at;
  // A phone keeps only the time beside the status dot; the rest stays for screen readers.
  const day = shown.slice(0,-5);
  box.replaceChildren(h('span',{class:'as-of-word'},'as of '),
    h('time',{datetime:at,title:new Date(at).toLocaleString()},day?h('span',{class:'as-of-word'},day):null,shown.slice(-5)));
}
/** The first card under Needs you: what stops the work, a pause, or how a new owner begins (superagent-view.js `standstill`). */
let still;
/** The header's word leads to that card, from every page. */
function showStop() {
  if (PAGE!=='home'||!['now','needs'].includes(section)) navigateDesktop('now');
  else if (!$('sheet').hidden) {
    const params = hashParams();
    for (const name of sheetParams) params.delete(name);
    setHash(params,false);
  }
  const card = $('desktop').querySelector('.stop-card');
  card?.scrollIntoView({block:'center'});
  card?.focus({preventScroll:true});
}
/**
 * Since you last looked (#980): this browser keeps the snapshot time it last showed while visible (local storage). The feed reads
 * from the look before this visit; the visit lasts across reloads and other dashboard pages in this tab (session storage) and ends
 * when the page comes back from another tab or app. Nothing is recorded on the Factory.
 */
const LOOKED_KEY = 'hf-last-looked', VISIT_KEY = 'hf-looked-since';
// A first visit (no earlier look) is stored as FIRST_LOOK so a reload keeps its 24-hour feed.
const FIRST_LOOK = 'first', visit = stored('sessionStorage',VISIT_KEY);
let lookedSince = visit===FIRST_LOOK ? undefined : visit, leftPage = false;
function startLook() {
  lookedSince = stored('localStorage',LOOKED_KEY);
  try {sessionStorage.setItem(VISIT_KEY,lookedSince??FIRST_LOOK);} catch {/* Storage may be disabled; the visit lasts for this page. */}
}
if (!visit) startLook();
addEventListener('pagehide',()=>{leftPage = true;});
addEventListener('pageshow',event=>{if (event.persisted) setTimeout(()=>{leftPage = false;});});
function looked() {
  if (document.visibilityState!=='visible' || !(Date.parse(view.at)>(Date.parse(stored('localStorage',LOOKED_KEY)??'')||0))) return;
  try {localStorage.setItem(LOOKED_KEY,view.at);} catch {/* Storage may be disabled; the feed then reads the last 24 hours. */}
}
function showReadOnly(result) {
  const box = $('readonly');
  if (!result) {box.hidden = true;box.replaceChildren();return;}
  const {canonicalOrigin,originConfigured} = result;
  const wrongOrigin = !!canonicalOrigin && location.origin!==canonicalOrigin && !originConfigured;
  const command = originConfigured ? 'crucible dashboard --origin '+location.origin : 'crucible dashboard';
  const key = JSON.stringify([location.origin,command,wrongOrigin]);
  const localKey = !!result.localSignIn;
  if (box.dataset.key!==key+localKey) {
    box.dataset.key = key+localKey;
    box.replaceChildren(h('h2',null,'Not signed in'),
      h('p',{class:'reason'},wrongOrigin
        ? ['This page is open at '+location.origin+', which has no owner session. Owner sessions belong to ',h('a',{href:canonicalOrigin+location.pathname+location.search},canonicalOrigin),'.']
        : 'This browser reads the dashboard on the machine that runs Crucible without an owner session.'),
      h('p',null,h('strong',null,'To sign in: '),'on the machine that runs Crucible run ',h('code',null,command),' and open the printed link in this browser within five minutes.'),
      ...(localKey?localSignInPart():[]));
  }
  box.hidden = false;
}
/** The serious state from the last look at the warnings, since when it lasts, and whether one is still being checked. */
let trouble = '', troubleSince, checking = false;
// Read out once per visit: a reload and the way to the Superagent page and back do not repeat what is known.
const ANNOUNCED_KEY = 'hf-announced-warnings';
let announced = storedList(ANNOUNCED_KEY);
function warnings() {
  // While reconnecting after the background, the snapshot's age and failed polls are expected: no offline or stale-state line.
  const quiet = reconnecting(), list = $('warnings');
  const focused = document.activeElement, row = focused?.closest?.('#warnings > li')?.dataset.warning;
  showBell(dashboardWarnings(list,h,view,{problem,offline:quiet?'':offline,refreshedAt:quiet?new Date().toISOString():refreshedAt,quiet,chat:chatWarning(view),
    hidden:left=>{showBell(left);(list.querySelector('button')??$('notification-close')).focus();}}));
  // A changed list draws its rows again: the keyboard stays on the warning it was on.
  if (row!==undefined && !focused.isConnected)
    ([...list.children].find(item=>item.dataset.warning===row)?.querySelector(focused.localName)??$('notification-close')).focus();
  // The rows and the card under Needs you follow, and go back by themselves; the next look finds them in step.
  const next = standstill(view,{trouble,since:troubleSince,offline:serverOffline(),lastUpdate});
  if (JSON.stringify(next)!==JSON.stringify(still)) {still = next;render();}
}
/** The bell counts the listed warnings (#1104); a new one is read out, because the list itself opens only on request. */
function showBell({listed,serious,...state}) {
  ({trouble,since:troubleSince,checking} = state);
  const bell = $('bell'), count = $('bell-count'), number = listed.length, panel = $('notifications');
  bell.hidden = !$('signedout').hidden;
  if (bell.hidden && panel.open) panel.close();
  count.hidden = !number;
  count.textContent = number>9 ? '9+' : String(number);
  count.dataset.serious = String(serious);
  // Its number counts warnings, not what waits under Needs you, so a pointer reads it too.
  bell.title = 'Notifications'+(number?', '+number+(number===1?' warning':' warnings'):'');
  bell.setAttribute('aria-label',bell.title);
  $('no-warnings').hidden = !!number;
  const fresh = listed.filter(({key})=>!announced.includes(key));
  // The open panel is modal: only what lies in it is read out then.
  const [heard,silent] = panel.open ? ['new-warning-open','new-warning'] : ['new-warning','new-warning-open'];
  if (fresh.length || !number) $(heard).textContent = fresh.length>1 ? fresh.length+' new warnings' : fresh[0]?.text??'';
  $(silent).textContent = '';
  // Until the first snapshot nothing is listed; that does not end the warnings of the page before a reload.
  if (view && (fresh.length || listed.length!==announced.length)) {
    announced = listed.map(({key})=>key);
    try {sessionStorage.setItem(ANNOUNCED_KEY,JSON.stringify(announced));} catch {/* Storage may be disabled; a reload then reads them out again. */}
  }
}
let drawnMinute;
function tick() {
  // Ages count from now, so a new minute redraws them although nothing else changed. An open ticket covers the page; closing it redraws.
  const minute = Math.floor(Date.now()/60_000);
  if (minute!==drawnMinute) {drawnMinute = minute;if ($('sheet').hidden) desktop.minute();}
  if (view && refreshing() && serverOffline()) booted();
  for (const element of document.querySelectorAll('[data-since]')) {
    const value = since(element.dataset.since,Date.now(),element.dataset.compact==='true');
    if (value) element.textContent = element.dataset.prefix+value+element.dataset.suffix;
  }
  warnings();
  const indicator = $('updated'), alarm = still?.word && !still.calm;
  const state = !$('signedout').hidden ? 'signed-out'
    : view?.factoryPause ? 'paused'
    : serverOffline() ? 'offline'
    : failedSince!==undefined || refreshing() || lastUpdate===undefined ? 'connecting' : alarm ? 'trouble' : checking ? 'checking' : 'online';
  const word = {connecting:'Connecting…',checking:'Checking…',online:'Online','signed-out':'Signed out',offline:'Offline'}[state];
  const stop = ['paused','offline','trouble'].includes(state) && still?.word ? still : undefined, key = stop ? stop.word : word;
  if (indicator.dataset.state!==state || indicator.dataset.word!==key) {
    indicator.dataset.state = state;indicator.dataset.word = key;
    const focused = indicator.contains(document.activeElement);
    indicator.replaceChildren(stop ? h('button',{type:'button',title:'Show what happened',onclick:showStop},
      stop.short ? [h('span',{class:'status-long'},stop.word),h('span',{class:'status-short'},stop.short)] : stop.word) : word);
    if (focused) (indicator.querySelector('button')??$('bell')).focus();
  }
  if (PAGE==='superagent' && view?.superagent) showReachFreshness($('superagent-page'),view.superagent,reachClock);
}
/** Keeps the page the owner is sent away from: its address with the project and the open ticket. */
function keepReturn(home) {
  let url = keptAddress(location.pathname+location.search+location.hash);
  if (!url || url==='/' && !(home&&home!=='now')) return;
  try {
    // Signing out takes the ticket out of the address: a reload or a later answer must not forget the one kept before.
    const before = JSON.parse(localStorage.getItem('hf-return')??'null');
    if (!url.includes('#') && before?.url?.split('#')[0]===url && Date.now()-before.at<30*60_000) url = before.url;
    localStorage.setItem('hf-return',JSON.stringify({url,section:home,at:Date.now()}));
  } catch {/* Storage may be disabled, or hold something else. */}
}
/** Signed out: say so plainly, why, and the way back in from this device, instead of empty sections. */
function signedOut(result) {
  const box = $('signedout'), out = !!result;
  box.hidden = !out;
  if (out) {
    notifications.setOwner(false);
    const home = PAGE==='home'?section:undefined;
    keepReturn(home);
    view = undefined;
    superagentOwner = false;
    $('as-of').hidden = true;
    $('superagent-page').replaceChildren();delete $('superagent-page').dataset.key;
    desktop.unmount(true);
    for (const id of ['desktop','superagent-page','whats-new-page']) $(id).hidden = true;
    opened.clear();expanded.clear();
    focusAfter = '';
    $('state').textContent = '';$('updated').removeAttribute('title');
    $('toast').classList.remove('show','actionable');$('toast').replaceChildren();
    const sheet = $('sheet');
    if (sheet.contains(document.activeElement)) document.activeElement.blur();
    sheet.hidden = true;$('sheet-body').replaceChildren();setSheetTitle('');opener = undefined;
    document.documentElement.classList.remove('sheet-open','graph-full');
    if (fullscreen()) document.exitFullscreen?.().catch(()=>{});
    const params = hashParams();
    for (const name of ['detail','ticket','tracker','full']) params.delete(name);
    history.replaceState(history.state,'',location.pathname+location.search+(params.size?'#'+params:''));
  }
  if (!out) return;
  $('whats-new-link').hidden = true;
  if (box.dataset.key===JSON.stringify(result)) return;
  box.dataset.key = JSON.stringify(result);
  const expired = query().get('signin')==='expired';
  const {canonicalOrigin,originConfigured} = result;
  const wrongOrigin = !!canonicalOrigin && location.origin!==canonicalOrigin && !originConfigured;
  const there = wrongOrigin ? canonicalOrigin+location.pathname+location.search : undefined;
  const command = originConfigured ? 'crucible dashboard --origin '+location.origin : 'crucible dashboard';
  // replaceChildren turns a null argument into the text "null": pass only real nodes.
  box.replaceChildren(...[h('h2',null,'You are signed out'),
    h('p',{class:'reason'},wrongOrigin
      ? ['Owner sessions for this dashboard belong to ',h('a',{href:there},canonicalOrigin),', not to ',location.origin,'. If you signed in before, you did it there: open ',h('a',{href:there},there),'.']
      : expired?'This sign-in link was already used or has expired: each link works once, for five minutes.'
      :'This browser has no owner session for '+location.origin+': it expired after 30 days unused, was signed out, or every session was revoked.'),
    h('p',null,h('strong',null,'To sign in: '),'on the machine that runs Crucible run ',h('code',null,command),
      ' and open the printed link in this browser within five minutes. The session then lasts 30 days from the last visit.'),
    ...(result.localSignIn?localSignInPart():[]),
    result.tailscaleLogin&&!result.tailscale?h('p',null,'Or sign in with Tailscale: add your Tailscale login to ',h('code',null,'dashboard.tailscaleUsers'),
      ' in config.json on the machine that runs Crucible; this page then opens without a link.'):null,
    result.tailscaleLogin&&result.tailscale?h('p',null,'Your Tailscale login is not on the allow-list of this dashboard (dashboard.tailscaleUsers).'):null].filter(Boolean));
}
function expireSession(result) {
  appliedPoll = ++pollSequence;
  signedOut(result);
  for (const node of signOuts) node.hidden = true;
  problem = '';offline = '';
  booted();tick();
}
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
let signingOut = false;
/** The button in the header, and the one that a phone has in the help menu, where its header has no room for it. */
const signOuts = [$('signout'),$('signout-menu')];
for (const node of signOuts) node.addEventListener('click',async()=>{
  if (signingOut) return;
  signingOut = true;signOuts.forEach(item=>{item.disabled = true;});
  try {await signOut();} finally {signingOut = false;signOuts.forEach(item=>{item.disabled = false;});}
});
const notifications=notificationSettings(ownerHeaders);
/**
 * What the Superagent page needs to judge its reach answer: this page's last good poll and whether the server has stopped answering, by the same 30 s rule as the connection indicator (#928).
 */
function reachClock() {
  return {...(servedAt?{serverAt:servedAt}:{}),lastUpdate,offline:serverOffline()};
}
/** A page of the superagent action log, or one decision's row, from the server (#926). */
async function fetchLog(params) {
  const response = await fetch('/api/superagent-log?'+params,{headers:ownerHeaders(),cache:'no-store',signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error('The action log is unavailable.');
  return response.json();
}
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
        for (const node of signOuts) node.hidden = result.signedIn!=='session';
        showReadOnly(result.signedOut||result.signedIn!=='loopback' ? undefined : result);
        superagentOwner = ['session','tailscale','owner'].includes(result.signedIn);
        notifications.setOwner(result.notificationSettings!==false&&superagentOwner);
      }
      problem = result.signedOut ? '' : result.problem ?? '';
      if (result.signedOut) booted();
      else if (response.ok && result.snapshot) {
        refreshedAt = result.refreshedAt;
        view = pausedChats(dashboardSnapshot(result.snapshot));
        render();
        if (booting() || refreshing()) booted();
      }
      lastBody = text;
    }
    offline = '';
    if (response.ok || (response.status===401 && !$('signedout').hidden)) failedSince = undefined;
    else if (!pageHidden() && sequence>resumeSequence) {
      failedSince ??= Date.now();
      showLastContent();
      if (response.status!==401) bootFailed();
    }
    if (response.ok) {
      lastUpdate = Date.now();resumedAt = -Infinity;
      servedAt = response.headers.get('X-Served-At') ?? undefined;
      $('updated').title = new Date(lastUpdate).toISOString();
    }
  } catch {
    if (sequence<appliedPoll) return;
    // A hidden page's requests fail when the browser suspends it, and so can one sent before it came back; that is not the server.
    if (pageHidden() || sequence<=resumeSequence) return;
    failedSince ??= Date.now();
    showLastContent();
    bootFailed();
    offline = 'The dashboard server is not answering. It starts again with the next Crucible command, or run crucible dashboard.';
  } finally {
    tick();
    if (!once) setTimeout(poll,2000);
  }
}
function syncPageLink() {
  for(const page of ['superagent','usage']){
    if(PAGE===page)$(page+'-link').setAttribute('aria-current','page');
    else $(page+'-link').removeAttribute('aria-current');
  }
  document.documentElement.dataset.page = PAGE;
}
function navigateDesktop(name, project) {
  const params = hashParams(), next = PAGE==='usage'||name==='usage'?new URLSearchParams():query();
  // An open ticket covers the page it came from: the menu's entry for that page is the way back to it, any other one leaves the ticket.
  if (!$('sheet').hidden && name===(PAGE==='home'?section:PAGE) && (project===undefined||project===next.get('project'))) {closeSheet();return;}
  for (const key of sheetParams) params.delete(key);
  const fromTop = name!==(PAGE==='home'?section:PAGE)||PAGE==='project'&&project!==next.get('project');
  if(PAGE==='project'&&(name!=='project'||project!==next.get('project')))next.delete('days');
  if (name==='projects'||name==='project') {
    if (project!==undefined) next.set('project',project);
  } else if (name!=='usage') {
    if (PAGE==='projects'||PAGE==='project') next.delete('project');
    section = name;
  }
  const path = name==='projects'||name==='project'||name==='usage'?'/'+name:'/';
  const url = path+(next.size?'?'+next:'');
  const entry = path==='/'?{section}:{};
  // The reader moves on, so what a sign-out kept is out of date.
  try {localStorage.removeItem('hf-return');} catch {/* Storage may be disabled. */}
  if (path!==location.pathname||name==='project'&&project!==query().get('project')) {keepPlace();history.pushState(entry,'',url);}
  else history.replaceState({...history.state,...entry},'',url+(params.size?'#'+params:''));
  // After the new entry: the browser keeps for the page that was left the place it was at, and Back returns to it.
  if (fromTop) scrollTo(0,0);
  route();
}
// A page that is loaded or read anew has no height at first: its history entry keeps the reader's place, and Back or a reload
// goes there once the page is drawn, which can take a moment. What the reader does first wins.
function keepPlace() {history.replaceState({...history.state,place:scrollY},'');}
addEventListener('pagehide',keepPlace);
function returnTo(place) {
  if (!(place>0)) return;
  const done = new AbortController();
  const tall = new ResizeObserver(()=>{
    if (!view || booting()) return;
    scrollTo(0,place);
    if (Math.abs(scrollY-place)<2) done.abort();
  });
  done.signal.addEventListener('abort',()=>tall.disconnect());
  for (const name of ['wheel','touchstart','pointerdown','keydown']) addEventListener(name,()=>done.abort(),{signal:done.signal,passive:true});
  setTimeout(()=>done.abort(),10_000);
  tall.observe(document.body);
}
if (['back_forward','reload'].includes(performance.getEntriesByType('navigation')[0]?.type)) returnTo(history.state?.place);
const desktop = desktopDashboard($('desktop'),{
  h,empty,external,needBlock,ownerTarget,decidedLine,placeOf,accentOf,archivedLink,openSheet,attemptItems,enterFull,exitFull,hashParams,query,
  archived:()=>showArchived,lookedSince:()=>lookedSince,render,navigate:navigateDesktop,activityBlock,requestTickets,splitLine,helpFor,
  /** Another project chosen on the page: the address stops naming the one it came with. */
  dropProject() {
    const next=query(),params=hashParams();
    if(!next.has('project'))return;
    next.delete('project');
    history.replaceState(history.state,'',location.pathname+(next.size?'?'+next:'')+(params.size?'#'+params:''));
  },
  statsWindow(days) {
    const next=query(),params=hashParams();
    next.set('days',days);
    params.delete('metric');
    history.replaceState(history.state,'',location.pathname+'?'+next+(params.size?'#'+params:''));
    render();
  },
  selectMetric(id) {
    const params=hashParams();
    params.set('metric',id);
    if(params.toString()!==hashParams().toString())setHash(params,true);
    const detail=$('project-metric');
    detail?.focus({preventScroll:true});
    detail?.scrollIntoView({block:'nearest'});
  },
  selectRules(change) {
    const params=hashParams();
    for(const [key,value] of Object.entries(change))value?params.set(key,value):params.delete(key);
    if(params.get('rules')==='rules')params.delete('rules');
    if(params.toString()!==hashParams().toString())setHash(params,false);
    // On a narrow screen the invariant's page stands below the grids: the reader's choice brings it into view.
    const chosen = change.rule && document.querySelector('.rules-page'), name = chosen?.querySelector('h3');
    if (!name) return;
    const box = name.getBoundingClientRect();
    if (!chosen.contains(document.elementFromPoint(box.left+2,box.top+box.height/2)))
      chosen.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  },
  async loadUsage(path,params,signal) {
    const response=await fetch('/api/usage'+path+'?'+params,{headers:ownerHeaders(),cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
    const report=response.ok?await response.json():{problem:'Usage history is unavailable.'};
    if(report.problem)throw Error(report.problem);
    return report;
  },
  async loadProject(project) {
    try {
      const response=await fetch('/api/project?'+new URLSearchParams({project}),
        {headers:ownerHeaders(),cache:'no-store',signal:AbortSignal.timeout(15000)});
      if(response.ok)return await response.json();
    }catch{/* The ticket stats stay available on a configuration read failure. */}
    return {problem:'Could not read the project setup.'};
  },
  async loadTrackerQueue(project) {
    try {
      const response = await fetch('/api/project-tracker?'+new URLSearchParams({project}),
        {headers:ownerHeaders(),cache:'no-store',signal:AbortSignal.timeout(15000)});
      if (response.ok) return await response.json();
    } catch { /* The local graph stays available on a tracker read failure. */ }
    return {issues:[],note:'Could not read the tracker queue. Showing retained work.'};
  },
  decisionDetail,reviewList,story,stepAnchor,acceptanceList,invariantList,checkResultsBlock,finishedWorkerBlock,findingsBlock,memoryUsageLine,guardObservationLine,conversation,
  withEarlier:goal=>withEarlier(goal,view.history),commitLink,live,kept,replaceKeepingScroll,
});
if (PAGE==='home') desktop.initialProject(query().get('project'));
syncPageLink();
if (hashParams().has('full') && PAGE==='projects') document.documentElement.classList.add('graph-full');
setInterval(tick,1000);
void poll();
