// Display rules shared by the dashboard page and its tests. No DOM access here.

export function duration(ms) {
  if (!Number.isFinite(ms) || ms<0) return '';
  const seconds = ms>0 && ms<1000 ? 1 : Math.floor(ms/1000);
  if (seconds<60) return seconds+' s';
  if (seconds<3600) return Math.floor(seconds/60)+' min '+String(seconds%60).padStart(2,'0')+' s';
  const minutes = Math.floor(seconds/60);
  if (minutes<48*60) return Math.floor(minutes/60)+' h '+String(minutes%60).padStart(2,'0')+' min';
  return Math.floor(minutes/1440)+' days';
}

/** Elapsed time since a moment, or '' for a missing or future time. */
export function since(value, now=Date.now(), compact=false) {
  const elapsed = now-Date.parse(value??'');
  if (compact && elapsed>=60_000 && elapsed<3600_000) return Math.floor(elapsed/60_000)+' min';
  return elapsed>=0 ? duration(elapsed) : '';
}

/** "3 min ago", "yesterday 14:05", "12 Nov 09:30". */
export function ago(value, now=Date.now()) {
  const time = Date.parse(value??'');
  if (!Number.isFinite(time)) return '';
  const elapsed = now-time;
  if (elapsed>=0 && elapsed<60_000) return 'just now';
  if (elapsed>=0 && elapsed<3600_000) return Math.floor(elapsed/60_000)+' min ago';
  return clock(value,now);
}

/** A step's duration: finished steps use their end; a current step runs until now. */
export function stepDuration(step, now=Date.now()) {
  const start = Date.parse(step.at??''), end = Date.parse(step.end??'');
  if (!Number.isFinite(start)) return '';
  if (Number.isFinite(end)) return end>start ? duration(end-start) : '';
  return step.state==='current'||step.state==='waiting' ? duration(now-start) : '';
}

export function clock(value, now=Date.now()) {
  const time = Date.parse(value??'');
  if (!Number.isFinite(time)) return '';
  const date = new Date(time), today = new Date(now);
  const hm = date.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
  if (date.toDateString()===today.toDateString()) return hm;
  if (new Date(now-86400_000).toDateString()===date.toDateString()) return 'yesterday '+hm;
  return date.toLocaleDateString('en-GB',{day:'numeric',month:'short'})+' '+hm;
}

const waiting = {label:'Waiting',icon:'⏸',tone:'waiting'};
const ownerWaiting = {label:'Waiting for you',icon:'!',tone:'attention'};
export const detailsUnavailable = 'Details unavailable';
const list = value => Array.isArray(value)?value:[];
const text = (...values) => values.find(value=>typeof value==='string'&&value.trim());
export const trackerLabelOf = outcome => text(outcome?.ticket?.label);
const trackerIdentityOf = outcome => outcome.ticket?.identity || outcome.ticket?.url || trackerLabelOf(outcome);

export function ticketLabel(outcome) {
  return text(trackerLabelOf(outcome),outcome?.title,outcome?.key) ?? '';
}

/** Tracker links explicitly listed on a request, or the selected ticket's own link. */
export function trackerLinks(goal, outcome) {
  if (outcome) {
    const followUp = outcome.narrowed?.followUp;
    return [...outcome.ticket?[{...outcome.ticket,text:ticketLabel(outcome)}]:[],
      ...outcome.replacement?[{url:outcome.replacement,text:'Replacement #'+outcome.replacement.split('/').at(-1)}]:[],
      ...followUp?[{label:'Follow-up',text:'Narrowed · Follow-up',title:followUp.outcome,url:followUp.url}]:[]];
  }
  return list(goal.tickets).filter(Boolean).map(ticket=>({...ticket,text:ticket.label}));
}

export function releaseFooter(release, versionLabel, updateAvailable, selectedChannel) {
  const channel = (release?.channel??selectedChannel??'stable')+' channel';
  const update = updateAvailable ? ' · Update available '+updateAvailable : '';
  if (!release) return (versionLabel || 'Release unrecorded')+' · '+channel+update;
  const label = release.version ? 'Crucible '+release.version :
    versionLabel?.split(' (',1)[0] || 'Release '+(release.id??'');
  return label+' · '+channel+' · '+(release.commit??'').slice(0,7)+' · activated '+(release.activatedAt??'').slice(11,16)+update;
}

/** The status every goal and outcome shows: a word, an icon that reads without colour, and a tone. */
function baseStatus(item, needsYou) {
  if (item.step==='Superseded') return {label:'Superseded',icon:'✓',tone:'done'};
  if (item.step==='Report ready') return {label:'Report ready',icon:'–',tone:'quiet'};
  if ('key' in item) {
    const phase = phaseOf(item);
    if (['needs-owner','repairing','in-progress'].includes(phase)) return {icon:PHASES[phase].icon,label:PHASES[phase].word,tone:phase==='in-progress'?'waiting':'attention'};
  }
  if (item.draft) return {label:'Draft',icon:'✎',tone:'quiet'};
  if (item.state==='question') return item.actions?.includes('start') ? {label:'Plan ready',icon:'?',tone:'attention'} : {label:'Your reply',icon:'?',tone:'attention'};
  if (needsYou && item.state!=='blocked') return {label:'Needs you',icon:'!',tone:'attention'};
  return ({
    planning:{label:'Planning',icon:'●',tone:'live'},
    running:{label:'Running',icon:'●',tone:'live'},
    waiting:/provider limit/i.test(item.step??'') ? {label:'Provider limit',icon:'⏸',tone:'waiting'} :
      /provider connection/i.test(item.step??'') ? {label:'No connection',icon:'⏸',tone:'waiting'} :
      /^Paus/.test(item.step??'') ? {label:'Paused',icon:'⏸',tone:'waiting'} : waiting,
    queued:{label:item.inProgressElsewhere?'In progress elsewhere':'Queued',icon:'○',tone:'quiet'},
    // Never ran because a prerequisite stopped: calm, and distinct from a ticket that is blocked itself.
    held:{label:'Not started',icon:'◌',tone:'held'},
    blocked:{label:'Blocked',icon:'✕',tone:'blocked'},
    delivered:{label:item.step==='Delivered (landed by hand)'?item.step:'Delivered',icon:'✓',tone:'done'},
    finished:{label:'No change',icon:'–',tone:'quiet'},
    stopped:{label:item.step==='Cancelled'?'Cancelled':'Stopped',icon:'■',tone:'quiet'},
  })[item.state] ?? {label:'Unknown',icon:'·',tone:'quiet'};
}

/**
 * Running and In progress are different on purpose: Running means an AI agent works on the ticket now;
 * In progress means no agent works right now while Crucible's own code runs a step (a check, a merge) or starts the next one.
 */
export const STATUS_HINTS = {
  Running:'An AI agent (Developer, Verifier or Orchestrator) is working on it now.',
  Repairing:'An AI agent (the Developer) is fixing a rejection or a failed check.',
  'In progress':'No AI agent is working right now: Crucible itself runs a step (a check or a merge) or is starting the next one.',
};
export const statusHint = label => STATUS_HINTS[label];

export const stepIcon = state => ({done:'✓',current:'●',failed:'✕',stopped:'■',waiting:'⏸',todo:''})[state] ?? '';

/** Project grouping is fixed. Now defaults to running work ordered by its original start. */
export function queueGroups(rows, projects, {search='',project='',status='',sort='updated',descending=false}={}) {
  const words = search.toLocaleLowerCase().trim().split(/\s+/);
  const groups = new Map(projects.filter(id=>!project||id===project).map(id=>[id,[]]));
  for (const row of rows) {
    const text = [row.ticket,row.title,row.projectName,row.status,row.role,row.activity].join(' ').toLocaleLowerCase();
    const matchesStatus = !status || (status.startsWith('@') ? row.bucket===status.slice(1) : row.status===status);
    if (matchesStatus&&words.every(word=>text.includes(word))) groups.get(row.project)?.push(row);
  }
  const sortText = row => sort==='ticket' ? row.ticket||row.title : row[sort];
  const compareText = (a,b) => String(a??'').localeCompare(String(b??''),undefined,{numeric:true,sensitivity:'base'});
  const compareUpdated = (a,b) => (Date.parse(a.updated)||0)-(Date.parse(b.updated)||0);
  const start = row => {
    const at = Date.parse(row.startedAt);
    return Number.isNaN(at) ? Infinity : at;
  };
  const compareRunning = (a,b) => {
    if (!!a.running!==!!b.running) return a.running ? -1 : 1;
    const order = a.running
      ? start(a)-start(b) || compareText(a.ticketIdentity??a.ticket,b.ticketIdentity??b.ticket)
      : compareUpdated(b,a);
    return order || (a.id<b.id ? -1 : a.id>b.id ? 1 : 0);
  };
  const compareColumn = sort==='updated' ? compareUpdated : (a,b) => compareText(sortText(a),sortText(b));
  const compare = sort==='running' ? compareRunning : (a,b)=>(descending?-1:1)*compareColumn(a,b);
  if (sort==='project') {
    // Rows sit in one group per project, so sorting by project orders the groups by name; rows inside keep newest first.
    const nameOf = items => items[0]?.projectName ?? items[0]?.project;
    return [...groups].filter(([,items])=>items.length).sort(([,a],[,b])=>(descending?-1:1)*compareText(nameOf(a),nameOf(b)))
      .map(([id,items])=>({id,rows:items.sort((a,b)=>compareUpdated(b,a)||(a.id<b.id?-1:a.id>b.id?1:0))}));
  }
  return [...groups].flatMap(([id,items])=>items.length ? [{id,rows:items.sort(compare)}] : []);
}

function appearanceFor(item, card) {
  if (item.step==='Delivered (not verified)') return {label:item.step,icon:'–',tone:'quiet'};
  if (item.state==='running' && /^(Reviewing ruling|Orchestrator triage)/.test(item.step)) {
    return {label:item.step.startsWith('Reviewing ruling')?'Ruling review':'Preparing a ruling',icon:'●',tone:'live'};
  }
  if (!card && item.state==='waiting' && (item.needsOwner||item.needsYou||item.phase==='needs-owner'||
    [...list(item.pipeline),...list(item.rulingSteps)].some(step=>step?.owner&&step.state==='waiting'))) return ownerWaiting;
  return baseStatus(item,!card&&item.needsYou);
}

function statusFor(item={}, card) {
  if(item.deliveryStartNeedsOwner){
    const label=item.step;
    return {label,icon:'!',tone:'attention',rowStatus:label,stepStatus:label,stepBadge:label,ownerStep:true,
      currentText:label,graphIcon:'!',graphWord:label,liveRowStatus:label};
  }
  const base = appearanceFor(item,card);
  const kind = card?.content?.kind;
  const fault = kind ? kind==='crucible-fault' : item.step==='Crucible fault';
  const owner = card?.attention===true&&!fault;
  const appearance = owner ? card.answered?waiting:item.state==='blocked'?base:ownerWaiting : base;
  const label = fault ? 'Crucible fault' : owner ? (card.answered?'Waiting':'Needs you') : appearance.label;
  const stepStatus = fault ? label : owner ? (card.answered?'Waiting':'Waiting for you') : text(item.step)??label;
  const ownerStep = owner ? !card.answered : base===ownerWaiting || ['Plan ready','Your reply'].includes(label) ||
    (label==='Needs you'&&item.state!=='blocked');
  const ruling = ['Ruling review','Preparing a ruling'].includes(label);
  const stepBadge = card ? stepStatus : label;
  const headlineText = text(item.headline);
  let currentText = owner ? stepStatus : headlineText??stepStatus;
  if (ruling) {
    const count = item.recurringRepairCount;
    const stopped = count ? 'Stopped repairing: the same problem came back '+count+' times.' : 'Stopped repairing.';
    currentText = stopped+(label==='Ruling review'?' A proposed ruling is being checked; you may be asked to decide.':
      ' The Orchestrator is working out how this ticket can continue.');
  }
  currentText = card?.content?.ruleCard?.summary[0] ?? currentText;
  const phase = 'key' in item ? phaseOf(item) : item.state==='waiting'?'external-wait':item.state==='planning'?'running':item.state;
  const graph = PHASES[phase]??PHASES.running;
  const graphStatus = owner||['Superseded','Report ready','Delivered (not verified)','Delivered (landed by hand)'].includes(item.step)||card&&graph.word==='Needs you';
  const liveRowStatus = graphStatus ? label : phase==='external-wait' ? waiting.label : graph.word;
  return {...appearance,label,rowStatus:label,stepStatus,stepBadge,ownerStep,ruling,currentText,headlineText,
    graphIcon:graphStatus?appearance.icon:graph.icon,graphWord:graphStatus?label:graph.word,liveRowStatus};
}

export function goalStatus(goal, card) {
  const value = statusFor(goal,card);
  const wholeGoalHold = card?.attention===true&&card.content?.kind==='blocked'&&card.ticketKey===undefined;
  return {...value,wholeGoalHold,currentText:wholeGoalHold?card.content.summary:value.currentText};
}

export function outcomeStatus(outcome, card) {
  return statusFor(outcome,card);
}

export function approvalRequester(goal) {
  const approval = goal?.approval;
  return approval && list(goal.outcomes).find(item=>item?.approval && item.approval.invocation===approval.invocation &&
    item.approval.thread===approval.thread && item.approval.requestId===approval.requestId);
}

const needKinds = new Set(['question','re-check','approval','owner-decision','re-planning','blocked-after-repairs','blocked','crucible-fault','external-wait','cost-budget','dependent-continuation']);
export const goalWideActions = new Set(['pause','resume','cancel','start','discard','dismiss','open','reply','continue-dependants']);

// Goal actions can still be used after the ticket leaves the plan.
function keepsMissingTicketControl(item, goal, approval) {
  const actions = list(goal.actions);
  if (item.action==='review') return !!approval;
  if (item.action==='answer') return actions.includes('reply');
  const actsOnGoal = goalWideActions.has(item.action)&&item.action!=='pause';
  return (actsOnGoal||['approve','decline'].includes(item.action))&&actions.includes(item.action);
}

function approvalControls(approval) {
  if (!approval || approval.answered) return [];
  const declineOnly = approval.declineOnly||approval.truncated;
  return [
    ...declineOnly?[]:[{label:'Approve',action:'approve',primary:true,why:'The worker runs exactly this and continues.'}],
    {label:'Decline',action:'decline',primary:declineOnly||undefined,why:'The worker is told and continues without it.'},
  ];
}

const chatTools = {claude:'Claude',codex:'Codex',copilot:'Copilot'};
export const connectCommand = 'crucible superagent connect --as <superagent>';
/** The chats that hold the needs under Needs you, from the view model (#977), each once; undefined when no need says (superagent state unread). */
export function needChats(view) {
  const seen = new Map();
  let known = false;
  for (const goal of list(view?.needsYou)) for (const need of [goal?.need,...list(goal?.needs),...list(goal?.outcomes).map(outcome=>outcome?.need)]) {
    if (Array.isArray(need?.chats)) known = true;
    for (const chat of list(need?.chats)) if (chat?.session) seen.set(JSON.stringify([chat.tool,chat.session]),chat);
  }
  return known ? [...seen.values()] : undefined;
}
/**
 * Where the owner answers (#977): the backend and name of each superagent chat that holds it, or that no chat is connected for `projects`
 * and how to connect one, or just the chat when superagent state could not be read (chats undefined). `brief` leaves out how to connect.
 * `h` builds the element, so both layouts and the tests share the words.
 */
export function answerWhere(h, chats, projects=[], brief=false) {
  // Unread superagent state is not "none connected".
  if (chats===undefined) return h('p',{class:'answer-where','data-chat':'unknown'},'Answer in your superagent chat.');
  const held = list(chats).filter(chat=>chat?.session);
  // A chat of another project may be connected, so "none" names the projects it speaks of (#1107).
  const none = 'No superagent chat connected'+(projects.length?' for '+[...new Set(projects)].join(' or '):'')+'.';
  if (!held.length) return h('p',{class:'answer-where','data-chat':'none'},...brief?[none]:[none+' Connect one from your chat with ',
    h('code',null,connectCommand),', then answer there.']);
  const names = [...new Set(held.map(chat=>(chatTools[chat.tool]??'Superagent')+' chat “'+chat.session+'”'))];
  return h('p',{class:'answer-where','data-chat':'connected'},'Answer in your superagent chat: '+names.join(' or ')+'.');
}
/**
 * Where the rows under Needs you are answered: `shared` when one sentence is true for all of them, otherwise a place for each row,
 * because every project can have its own superagent (#1123). A row that asks nothing, such as a paused goal, names no chat.
 */
export function answerPlaces(items) {
  const rows = items.map(row=>({chats:needChats({needsYou:[row.goal]}),projects:[row.projectName??row.project]}));
  const known = rows.filter(row=>row.chats);
  if (new Set(known.map(row=>JSON.stringify(row.chats))).size>1) return {rows};
  return {...rows.length?{shared:{chats:known[0]?.chats,projects:known.flatMap(row=>row.projects)}}:{},rows:[]};
}

/**
 * Needs you contract for both layouts.
 * R1. One case per need, keyed by goal ID, outcome key (or "goal"), and need ID (or kind).
 * R2. A ticket case uses its own label, title or key. A goal case or a removed ticket uses the goal title.
 * R3. Model attention controls the owner wording. Submitted answers use "Waiting".
 * R4. Controls and question come from this case. A removed ticket keeps actions still valid for the goal.
 * R5. The guard uses goal + action for goal-wide actions and also the associated outcome for ticket actions.
 * R6. Incomplete details still produce a readable case.
 */
export function ownerCases(goal={}) {
  const outcomes = list(goal.outcomes).filter(Boolean);
  let needs = goal.needs;
  if (!Array.isArray(needs)) {
    // Older snapshots mirror the same need on the goal and its outcome.
    needs = goal.need?[goal.need]:[];
    for (const outcome of outcomes) {
      const need = outcome.need, key = need?.outcome??outcome.key;
      if (need&&!needs.some(primary=>primary.outcome===key&&primary.kind===need.kind&&primary.id===need.id))
        needs.push({...need,outcome:key});
    }
    const question = text(goal.openPlanningQuestion,goal.state==='question'||list(goal.actions).includes('reply')?goal.question:undefined);
    if (question&&!needs.some(need=>need.kind==='question')) {
      needs.push({kind:'question',outcome:outcomes.length===1?outcomes[0].key:undefined,question,summary:question,
        suggestions:[{label:'Answer',action:'answer',primary:true}]});
    }
    if (!needs.length&&goal.needsYou) needs.push({kind:'unavailable',summary:detailsUnavailable});
  }
  return needs.filter(Boolean).map(raw=>{
    const ticketKey = raw.outcome;
    const outcome = ticketKey===undefined ? undefined : outcomes.find(item=>item.key===ticketKey);
    const removed = ticketKey!==undefined&&!outcome;
    const valid = needKinds.has(raw.kind);
    const kind = valid ? raw.kind : 'unavailable';
    const goalApproval = goal.approval;
    const requestId = goalApproval && JSON.stringify([goalApproval.invocation,goalApproval.thread,goalApproval.requestId]);
    const goalRequest = !removed||raw.id===requestId||!raw.id&&!approvalRequester(goal);
    const requestsApproval = kind==='approval'||list(raw.suggestions).some(item=>['approve','decline'].includes(item?.action));
    const approval = requestsApproval ? outcome?.approval??(!outcome&&goalRequest?goalApproval:undefined) : undefined;
    const answered = raw.answered??!!approval?.answered;
    const suggestions = list(raw.suggestions).filter(item=>item?.action);
    const controls = removed ? suggestions.filter(item=>keepsMissingTicketControl(item,goal,approval)) : suggestions;
    const title = outcome ? text(outcome.title,outcome.key)??detailsUnavailable : text(goal.title)??detailsUnavailable;
    const trackerLabel = trackerLabelOf(outcome);
    const ruleCard = raw.ruleCard??outcome?.ask?.ruleCard;
    const ruleSummary = list(ruleCard?.summary).filter(line=>text(line));
    const summary = valid&&(Array.isArray(raw.suggestions)||kind==='question')
      ? text(raw.summary,ruleSummary.join('\n'))??detailsUnavailable : detailsUnavailable;
    // The model supplies text in Need.question, Need.summary, Need.ruleCard.summary,
    // OutcomeView.ask.question, OutcomeView.ask.ruleCard.summary, GoalView.openPlanningQuestion and GoalView.question.
    const question = text(raw.question,kind==='question' ? text(outcome?.ask?.question,goal.openPlanningQuestion,goal.question,
      raw.summary,ruleSummary.join('\n')) : undefined);
    const reply = (kind==='question'||!!raw.question)&&(!removed||list(goal.actions).includes('reply'))&&
      (!!question||controls.some(item=>item.action==='answer'));
    const attention = (raw.attention??goal.needsYou??false) || (goal.draft===true&&kind==='question'&&raw.deferred!==true);
    const shown = ruleCard ? [...ruleSummary,ruleSummary.join('\n')] : [summary];
    const presentation = {attention,answered,content:{kind}};
    const status = outcome ? outcomeStatus(outcome,presentation) : goalStatus(goal,presentation);
    return {goal,outcome,content:{...raw,kind,summary,ruleCard:ruleCard&&{...ruleCard,summary:ruleSummary}},
      approval,approvalControls:approvalControls(approval),answered,controls,question,reply,
      key:JSON.stringify([goal.id,ticketKey??'goal',raw.id??raw.kind??'unavailable']),
      ticketKey,title,trackerLabel,label:outcome?ticketLabel(outcome)||title:title,
      notice:removed?'This ticket is no longer in the plan':undefined,
      showQuestion:!!question&&(removed||!shown.includes(question)),
      attention,rowStatus:status.rowStatus,chipStatus:status.label,stepStatus:status.stepStatus};
  });
}

/** Pick the unanswered case first within the caller's scope. */
export function primaryOwnerCase(cases) {
  return cases.find(card=>card.attention&&!card.answered)??cases.find(card=>card.attention)??cases[0];
}

export function outcomeCase(goal, outcome, cases=ownerCases(goal)) {
  return primaryOwnerCase(cases.filter(card=>outcome?.key===card.ticketKey));
}

export function ticketStatusItem(goal, outcome) {
  if (outcome) return outcome;
  const single = list(goal.outcomes).length===1 ? goal.outcomes[0] : undefined;
  return single && !goal.draft && !['question','stopped'].includes(goal.state) && !(goal.state==='unknown'&&goal.reason) &&
    (goal.state!=='waiting'||['waiting','queued','held'].includes(single.state)) ? single : goal;
}

export const pipelineMarkers = {passed:['✓','Passed'],failed:['×','Rejected or failed'],running:['','Running'],owner:['!','Waiting for you'],
  stopped:['■','Stopped'],unreached:['','Not reached'],neutral:['·','Neutral']};

const noReason = /^(?:(?:rejected|failed|blocked|unavailable)[.!:]?|rejected:\s*no reason given[.!]?)$/i;
function failureReason(step, item) {
  const text = [step.verdict?.summary,...step.verdict?.points??[],...step.findings??[],step.stopReason,step.note].find(line=>line?.trim()&&!noReason.test(line.trim()));
  return text?.trim().split(/\r?\n/,1)[0].replace(/^rejected:\s*/i,'') ||
    (step===item.pipeline?.findLast(other=>other.state==='failed') && item.reason) ||
    'No reason was recorded for this step.';
}

export function checkSeconds(value) {
  if (!Number.isFinite(value) || value<0) return '–';
  const seconds = Math.round(value);
  if (seconds<1) return '<1 s';
  if (seconds<60) return seconds+' s';
  const rest = seconds%60;
  return Math.floor(seconds/60)+' min'+(rest?' '+rest+' s':'');
}

/** One entry per observed execution. Add the durations before rounding. */
export function checkResults(item) {
  const runs = list(item.pipeline).flatMap(step=>list(step.checkRuns));
  const completed = runs.filter(run=>['passed','failed','superseded'].includes(run.result));
  const total = completed.length && completed.every(run=>Number.isFinite(run.runMs))
    ? checkSeconds(completed.reduce((sum,run)=>sum+run.runMs,0)/1000) : undefined;
  const lines = runs.map(run=>{
    const workspace = run.workspace==='clean'?'clean checkout':run.workspace==='developer'?'Developer worktree':'';
    const where = run.phase==='integration'&&workspace?'integration, '+workspace:workspace||run.phase;
    return `${run.name} (${where}) · ${run.result}`+(Number.isFinite(run.runMs)?' in '+checkSeconds(run.runMs/1000):'');
  });
  if(item.mutation)lines.push('mutation: '+item.mutation);
  if(item.coverage)lines.push('coverage: '+item.coverage);
  return {lines,...(total?{total}:{})};
}

export function workerOutput(item) {
  const missing = item.state==='delivered' ? 'Output was not kept after delivery.' : 'Output was not kept for this run.';
  const recorded = list(item.workerOutput);
  if (!recorded.length) return item.state==='delivered' ? [{text:missing}] : [];
  return recorded.map(entry=>({role:entry.role,text:entry.text??(entry.retained?'The retained log has no readable worker messages.':missing)}));
}

export function ticketFindings(item) {
  const steps = list(item.pipeline).toReversed();
  const notes=list(item.followUps).map(note=>'Note: '+note);
  const lines = [...new Set([...list(item.findings),...steps.flatMap(step=>
    [...list(step.findings),...list(step.verdict?.findings),...list(step.verdict?.followUps)])].filter(line=>line&&!notes.includes(line)))].slice(0,3);
  lines.push(...new Set(notes));
  if (lines.length) return {lines};
  const failed = steps.find(step=>step.state==='failed');
  if (failed) return {lines,empty:failureReason(failed,item)};
  if (steps.some(step=>step.verdict?.pass)) return {lines,empty:'The Verifier reported no findings.'};
  const verified = steps.some(step=>step.name==='Verifier'&&step.state==='done'&&!step.neutral);
  const empty = verified ? 'The Verifier passed. Detailed findings are unavailable.' : 'No findings recorded.';
  return {lines,empty};
}

const stepStates = new Set(['done','current','failed','stopped','waiting','todo']);
const availableStep = step => typeof step?.name==='string'&&(step.gap||stepStates.has(step.state)) ? step
  : {name:detailsUnavailable,state:'unavailable'};

/** Each marker describes its own event. The current location is independent of historical results. */
export function pipelineLanes(item={}, card) {
  const steps = list(item.pipeline).map(availableStep);
  for (const ruling of list(item.rulingSteps).map(availableStep)) {
    const same = steps.findIndex(step=>step.name===ruling.name&&step.at===ruling.at);
    const after = steps.findIndex(step=>step.state==='todo'||(ruling.at&&step.at&&step.at>=ruling.at));
    if (same>=0) steps.splice(same,1,ruling);
    else steps.splice(after<0?steps.length:after,0,ruling);
  }
  const value = statusFor(item,card);
  const currentLabel = card ? value.stepStatus : undefined;
  const waitingForOwner = value.ownerStep;
  const isLive = value.tone==='live'||value.label==='Repairing'||value.label==='In progress';
  const isWaiting = item.state==='waiting'||item.state==='queued'||item.state==='held';
  const isDelivered = item.state==='delivered';
  const reached = steps.filter(step=>step.state!=='todo');
  let current = waitingForOwner
    ? reached.findLast(step=>step.owner&&step.state==='waiting')
    : currentLabel ? undefined
    : item.step==='Waiting for CI' ? reached.findLast(step=>step.id?.startsWith('ci-'))
    : isLive ? reached.findLast(step=>step.state==='current'&&(value.label!=='Ruling review'||step.name==='Ruling review')) ??
      (value.label==='Preparing a ruling' ? reached.findLast(step=>step.name==='Orchestrator triage'&&step.triage) : undefined)
    : isDelivered ? reached.findLast(step=>['Merged','Final review'].includes(step.name)&&step.state==='done')
    : item.state==='blocked' ? reached.findLast(step=>step.state==='failed')
    : item.state==='stopped' ? reached.findLast(step=>!step.interrupted&&(step.state==='stopped'||step.state==='failed')) : undefined;
  if (!current&&/^CI (passed|failed|unavailable)$/.test(item.step??''))
    current = reached.findLast(step=>step.id?.startsWith('ci-')&&step.state!=='current');
  if (!current) {
    const name = currentLabel ?? (waitingForOwner?value.label:value.label==='Ruling review'?'Ruling review':
      value.label==='Preparing a ruling'?'Orchestrator triage':isWaiting||isLive?value.stepStatus:value.label);
    current = {name:name||value.label,state:waitingForOwner?'waiting':isLive?'current':isDelivered?'done':'waiting',
      owner:waitingForOwner||undefined,neutral:isDelivered||undefined,at:item.since,note:item.reason};
    const pending = steps.findIndex(step=>step.state==='todo');
    steps.splice(pending<0?steps.length:pending,0,current);
  }
  const rulingInProgress = value.label==='Ruling review' || value.label==='Preparing a ruling';
  if (rulingInProgress) {
    const pending = steps.findIndex(step=>step.state==='todo');
    const future = [{name:'Waiting for you',state:'todo'}];
    steps.splice(pending<0?steps.length:pending,0,...future);
  }
  const decisions=new Map();
  for(const decision of list(item.decisions)){
    const findings=list(decision.review?.overrules).map(item=>item.finding?.trim()).filter(Boolean);
    const affected=steps.findLast(step=>step.state==='failed'&&step.at<=decision.at&&
      [...list(step.findings),...list(step.verdict?.points),...list(step.verdict?.findings)].some(finding=>findings.includes(finding.trim())));
    const hold=steps.findLast(step=>step.owner&&step.at<=decision.at&&(!step.end||decision.at<=step.end));
    const ruling=steps.findLast(step=>step.name==='Orchestrator triage'&&step.at<=decision.at&&(!step.end||decision.at<=step.end));
    const stopped=steps.find(step=>step.stoppedBy===decision.id);
    const affectedStep=stopped??affected??hold??ruling;
    if(affectedStep)decisions.set(affectedStep,[...decisions.get(affectedStep)??[],decision]);
  }
  const lanes = [];
  let lane;
  for (const step of steps) {
    // One lane per attempt: its triage, ruling review, the owner's decision and what ran after it belong to that attempt.
    const repair = /^Repair (\d+)$/.exec(step.name);
    const label = step.name==='Developer'||repair ? repair?'Round '+(Number(repair[1])+1)+' · repair '+repair[1]:'Round 1 · initial attempt' : lane?.label ?? '';
    if (!lane||label!==lane.label) {lane = {label,steps:[]};lanes.push(lane);}
    const proposal = step.name==='Orchestrator triage'||/^(proposed:|prepared a proposal\b)/i.test(step.note??'');
    const marker = step.state==='todo'?'unreached':step.state==='failed'?'failed':step.state==='stopped'?'stopped'
      : step===current&&waitingForOwner?'owner':step.state==='current'&&!step.neutral?'running'
      : step.state==='done'&&!step.neutral&&!proposal?'passed':'neutral';
    const previous = lane.steps.at(-1);
    const isCurrent = step===current||marker==='running';
    const name = step===current&&(currentLabel||waitingForOwner)?currentLabel??value.label:repair?'Repair':step.name;
    const badge = isCurrent ? value.stepBadge : marker==='running' ? 'Running' : undefined;
    const status = marker==='running'&&step.name==='Verifier' ? 'Reviewing' : badge;
    const currentStatus = status===name||step.state==='current'&&step.id?.startsWith('ci-') ? undefined : status;
    lane.steps.push({...step,name,marker,current:isCurrent,currentStatus,
      connected:!!previous&&!previous.gap&&!step.gap&&previous.marker!=='unreached'&&marker!=='unreached',
      reason:marker==='failed'||marker==='stopped'?failureReason(step,item):undefined,decisions:decisions.get(step)});
  }
  return lanes;
}

/** Orchestrator text as plain runs with **bold**; the page never injects markup. */
export function richText(text) {
  return String(text??'').split(/(\*\*[^*\n]+\*\*)/).filter(Boolean)
    .map(part=>/^\*\*[^*]+\*\*$/.test(part) ? {bold:true,text:part.slice(2,-2)} : {text:part.replace(/`([^`\n]+)`/g,'$1')});
}
/** Long text is clamped with a "show more" control. */
export const isLong = text => String(text??'').length>900 || String(text??'').split('\n').length>9;

/** Applies the project filter and groups finished work by project, newest first within each. */
export function filtered(view={}, project) {
  const accepts = goal => !project || goal.project===project;
  const groups = [];
  for (const goal of list(view.history).filter(accepts)) {
    let group = groups.find(entry=>entry.project===goal.project);
    if (!group) groups.push(group = {project:goal.project,name:goal.projectName,goals:[]});
    // A run of the same ticket(s) folds under the newest run of them as an earlier attempt.
    const labels = new Set(trackerLabels(goal));
    const newer = labels.size ? group.goals.find(item=>trackerLabels(item).some(label=>labels.has(label))) : undefined;
    if (newer) newer.earlier.push(goal);
    else group.goals.push({...goal,earlier:[]});
  }
  return {running:list(view.running).filter(accepts),needsYou:list(view.needsYou).filter(accepts),
    drafts:list(view.drafts).filter(accepts),history:groups};
}

/** The header's one-line answer to "what is the factory doing?". */
export function summary(view, project, now=Date.now()) {
  const shown = filtered(view,project);
  const delivered = shown.history.flatMap(group=>group.goals)
    .filter(goal=>goal.state==='delivered' && now-Date.parse(goal.endedAt??'')<86400_000).length;
  return {running:shown.running.length,needsYou:shown.needsYou.length,delivered,drafts:shown.drafts.length};
}

/** A warning when the page's own data is old: the server refreshes every few seconds. It says since when, so its words stand still. */
export function staleness(snapshotAt, now=Date.now()) {
  const age = now-Date.parse(snapshotAt??'');
  return Number.isFinite(age) && age>30_000 ? 'The dashboard has not refreshed Crucible state since '+clock(snapshotAt,now)+'.' : '';
}

// ---------- ticket graph of a split request ----------
/** The ticket graph: each ticket one layer after the deepest ticket it waits for. A cycle's closing edge is marked back and ignored for layering. */
export function graphLayers(outcomes) {
  outcomes = list(outcomes).filter(outcome=>outcome?.key);
  const known = new Set(outcomes.map(outcome=>outcome.key));
  const deps = new Map(outcomes.map(outcome=>[outcome.key,[...new Set(outcome.dependsOn??[])].filter(key=>known.has(key)&&key!==outcome.key)]));
  const layerOf = new Map(), visiting = new Set(), back = new Set();
  const depth = key => {
    if (layerOf.has(key)) return layerOf.get(key);
    visiting.add(key);
    let value = 0;
    for (const dep of deps.get(key)) {
      if (visiting.has(dep)) {back.add(dep+'>'+key);continue;}
      value = Math.max(value,depth(dep)+1);
    }
    visiting.delete(key);layerOf.set(key,value);
    return value;
  };
  const layers = [];
  for (const outcome of outcomes) (layers[depth(outcome.key)] ??= []).push(outcome.key);
  // Under their prerequisites: each ticket sorts by the mean place of what it waits for in the layers before.
  const place = new Map();
  for (const [index,layer] of layers.entries()) {
    if (index) {
      const mean = key => {const above = deps.get(key).filter(dep=>layerOf.get(dep)<index).map(dep=>place.get(dep));return above.length ? above.reduce((a,b)=>a+b,0)/above.length : Infinity;};
      const order = new Map(layer.map((key,at)=>[key,[mean(key),at]]));
      layer.sort((a,b)=>order.get(a)[0]-order.get(b)[0] || order.get(a)[1]-order.get(b)[1]);
    }
    layer.forEach((key,at)=>place.set(key,layer.length>1 ? at/(layer.length-1) : .5));
  }
  const edges = outcomes.flatMap(outcome=>deps.get(outcome.key).map(from=>({from,to:outcome.key,back:back.has(from+'>'+outcome.key)})));
  return {layers:layers.filter(Boolean),edges};
}

/** At phone width a layer wraps into even rows of at most max tickets: four read as two and two, not three and one.
 * Tickets the next layer waits for go in the last row, so fewer arrows have to pass a row. */
export function wrapLayers(layers, max, edges=[]) {
  return layers.flatMap((unordered,layer)=>{
    const next = new Set(layers[layer+1] ?? []);
    const feeds = key => edges.some(edge=>edge.from===key&&next.has(edge.to)) ? 1 : 0;
    const keys = unordered.length>max ? [...unordered].sort((a,b)=>feeds(a)-feeds(b)) : unordered;
    const count = Math.ceil(keys.length/max), size = Math.floor(keys.length/count), extra = keys.length%count;
    let from = 0;
    return Array.from({length:count},(_,index)=>{const take = size+(index<extra?1:0), row = {layer,keys:keys.slice(from,from+take)};from += take;return row;});
  });
}

/** Every phase reads without colour: its own icon and word (the page adds a border style). */
export const PHASES = {
  delivered:{icon:'✓',word:'Delivered'},
  open:{icon:'○',word:'Open'},
  'tracker-queued':{icon:'○',word:'Queued'},
  running:{icon:'●',word:'Running'},
  repairing:{icon:'◐',word:'Repairing'},
  'in-progress':{icon:'◌',word:'In progress'},
  blocked:{icon:'✕',word:'Needs you'},
  'needs-owner':{icon:'!',word:'Needs you'},
  'waits-for-ticket':{icon:'○',word:'Not started'},
  'not-started':{icon:'◌',word:'Not started'},
  'external-wait':{icon:'⏸︎',word:'External wait'},
  paused:{icon:'❙❙',word:'Paused'},
  stopped:{icon:'■',word:'Stopped'},
};
const fallbackPhase = {delivered:'delivered',running:'running',blocked:'blocked',held:'not-started',queued:'not-started',waiting:'external-wait',stopped:'stopped'};

/** A ticket's repairs per cause, never one summed count: "rejected by Verifier 2 · check failed 1". */
export function repairLabel(outcome) {
  const kinds = outcome.repairKinds;
  return kinds ? [['rejected by Verifier',kinds.verifier],['check failed',kinds.check],['merge',kinds.merge],['sent back before review',kinds.submission]].filter(([,count])=>count).map(([word,count])=>word+' '+count).join(' · ')
    : outcome.rounds ? outcome.rounds===1 ? '1 repair' : outcome.rounds+' repairs' : '';
}
/** What one node of the graph says: number, title, phase as icon and word, repair round, what it still waits for and how many runs it had. */
export function graphNode(outcome, goal, runs=new Map(), earlier=new Map()) {
  const phase = phaseOf(outcome);
  const byKey = new Map(list(goal.outcomes).map(item=>[item.key,item]));
  const label = ticketLabel(outcome);
  const open = (outcome.dependsOn??[]).map(key=>byKey.get(key)).filter(item=>item && item.state!=='delivered').map(ticketLabel);
  const live = working(outcome);
  const round = live && outcome.rounds ? 'Repair round '+outcome.rounds : repairLabel(outcome);
  const value = outcomeStatus(outcome,outcomeCase(goal,outcome));
  return {key:outcome.key,label,title:outcome.title,phase,icon:value.graphIcon,word:value.graphWord,now:live,round,
    detail:['waits-for-ticket','not-started'].includes(phase)&&open.length ? 'waits for '+open.join(', ') : '',runs:runs.get(label) ?? 1,
    earlier:earlier.get(label) ?? []};
}

/** Steps that mean the ticket itself was worked on: an agent turn or a check, not the pre-start "Still needed?" check or a tracker close. */
const workStep = step => !!step?.state && step.state!=='todo' && step.id!=='ticket-need' && !/tracker close failed$/i.test(step.name??'');
/** Whether a run actually worked on the ticket. A run listing it that never started it (also a cancelled one) is no attempt. */
export function workedOn(outcome) {
  if (!outcome) return false;
  if (outcome.rounds>0 || list(outcome.pipeline).some(workStep)) return true;
  // Older records without a pipeline: their phase still says whether the ticket ran.
  return !list(outcome.pipeline).length && !['not-started','waits-for-ticket','tracker-queued','open','stopped'].includes(phaseOf(outcome));
}
/** How an earlier attempt ended, in one line: its end state and why. */
export function attemptEnd(outcome, goal) {
  const shown = outcomeStatus(outcome,goal?outcomeCase(goal,outcome):undefined);
  // How the run ended, not a step an earlier attempt of it cut short.
  const last = phaseOf(outcome)!=='delivered' && list(outcome.pipeline).findLast(step=>!step.interrupted&&(step.state==='failed'||step.state==='stopped'));
  const stepWhy = last && failureReason(last,outcome);
  const why = text(outcome.reason,stepWhy&&stepWhy!=='No reason was recorded for this step.'?stepWhy:undefined,outcome.headline,outcome.step!==shown.graphWord?outcome.step:undefined);
  // An earlier run is over: what once needed the owner ended blocked.
  return {word:shown.graphWord.replace(/,?\s*needs you$/i,'').trim()||'Blocked',reason:why?why.split(/\r?\n/,1)[0]:'',at:goal?.startedAt,request:goal?.title};
}
/** "3rd attempt": the badge on a ticket that earlier runs already worked on. */
export const attemptLabel = count => (count%100>10&&count%100<14?count+'th':count+(['th','st','nd','rd'][count%10]??'th'))+' attempt';
/** The earlier runs of each ticket of a goal that actually worked on it, oldest first, with how each ended. */
export function ticketAttempts(view, goal) {
  const start = Date.parse(goal.startedAt??'');
  const earlier = dashboardGoals(view).filter(item=>item.id!==goal.id && item.project===goal.project && Date.parse(item.startedAt??'')<start)
    .sort((a,b)=>Date.parse(a.startedAt??'')-Date.parse(b.startedAt??''));
  return new Map(trackerLabels(goal).map(label=>[label,earlier.flatMap(item=>{
    if (!trackerLabels(item).includes(label)) return [];
    const outcome = list(item.outcomes).find(entry=>trackerLabelOf(entry)===label) ??
      (list(item.outcomes).length===1 ? item.outcomes[0] : undefined);
    // A goal kept without its outcomes still counts, as before; one whose outcome never started does not.
    if (outcome && !workedOn(outcome)) return [];
    return [outcome ? attemptEnd(outcome,item) : {word:item.state==='delivered'?'Delivered':'Ended',reason:'',at:item.startedAt,request:item.title}];
  })]));
}
/** Runs of each ticket of a goal: this run and every earlier goal of the same project that worked on the ticket. */
export function ticketRuns(view, goal) {
  // This run counts unless its own outcome for the ticket never started; a goal kept without outcomes counts, as before.
  const own = label => {
    const outcome = list(goal.outcomes).find(item=>trackerLabelOf(item)===label) ?? (list(goal.outcomes).length===1 ? goal.outcomes[0] : undefined);
    return !outcome || workedOn(outcome) ? 1 : 0;
  };
  return new Map([...ticketAttempts(view,goal)].map(([label,earlier])=>[label,own(label)+earlier.length]));
}

// ---------- the main page: live rows, one figure per request, one block per project ----------
/** A ticket's phase, also for an outcome from before phases were recorded. */
export const phaseOf = outcome => PHASES[outcome.phase] ? outcome.phase : fallbackPhase[outcome.state] ?? 'stopped';
export const working = outcome => ['running','repairing'].includes(phaseOf(outcome));

function ticketBucket(outcome, card, workerRecoveryNeedsOwner) {
  const phase = phaseOf(outcome);
  if (phase==='delivered') return outcome.step==='Superseded' ? 'queued' : 'delivered';
  if (phase==='blocked') return 'needs';
  if (['not-started','waits-for-ticket','stopped'].includes(phase)) return 'queued';
  if (phase==='paused') return workerRecoveryNeedsOwner ? 'needs' : 'queued';
  const active = workerRecoveryNeedsOwner ? 'needs' : 'running';
  if (outcome.resumingAfterHold || card?.answered || outcome.approval?.answered) return active;
  if (phase==='needs-owner' || outcome.needsOwner || card?.attention ||
      outcome.approval || /waiting for your approval|waiting at a terminal prompt|^Waiting: Command approval needed\b/i.test(outcome.step)) return 'needs';
  if (phase==='external-wait') {
    return /^((Final review )?waiting for (provider limit|the provider connection)|Waiting for CI|Leaving joint integration)\b/i.test(outcome.step) ? active : 'queued';
  }
  return active;
}

/** Every request the snapshot holds, by ID. */
export const goalTitles = view => new Map([...list(view?.needsYou),...list(view?.running),...list(view?.drafts),...list(view?.history),...list(view?.recent)]
  .map(goal=>[goal.id,goal.title]));

/** One retained outcome per listed ticket, using the latest run's execution state. */
export function dashboardTickets(view) {
  const goals = [...list(view.running),...list(view.needsYou),...list(view.history)]
    .sort((a,b)=>(Date.parse(b.startedAt??'')||0)-(Date.parse(a.startedAt??'')||0));
  const tickets = new Map(), seenGoals = new Set();
  for (const goal of goals) {
    if (goal.draft || seenGoals.has(goal.id)) continue;
    seenGoals.add(goal.id);
    // The owner inbox also shows planning conversations and external prerequisite notices.
    const cases = ownerCases(goal).filter(card=>!['question','external-wait','dependent-continuation'].includes(card.content.kind));
    const goalHold = ['waiting','blocked'].includes(goal.state) ? outcomeCase(goal,undefined,cases) : undefined;
    for (const outcome of list(goal.outcomes)) {
      const identity = trackerIdentityOf(outcome) || [goal.id,outcome.key];
      const key = JSON.stringify([goal.project,identity]);
      if (tickets.has(key)) continue;
      const card = outcomeCase(goal,outcome,cases);
      tickets.set(key,{goal,outcome,bucket:ticketBucket(outcome,card?.attention ? card : goalHold,goal.workerRecoveryNeedsOwner)});
    }
  }
  return [...tickets.values()];
}

const roleOf = step => /orchestrator|planning/i.test(step) ? 'Orchestrator' : /final review|verif|review/i.test(step) ? 'Verifier'
  : /check/i.test(step) ? 'Checks' : /merg|integrat/i.test(step) ? 'Merge' : /develop|repair/i.test(step) ? 'Developer' : '';
const lower = text => text ? text[0].toLowerCase()+text.slice(1) : '';
/** Summarize the event for the live row. The original remains in ticket details. */
export function activitySummary(activity, currentRole='') {
  const event = activity.text.replace(/^(Said|Says|Replied):\s*/i,'');
  const candidate = /^Submitted candidate:? ([a-f0-9]{7,40})$/i.exec(event);
  if (candidate) return 'submitted candidate '+candidate[1].slice(0,7);
  const verdict = /^Returned a (passing|rejecting) verdict\b/i.exec(event);
  if (verdict) return 'returned a '+verdict[1].toLowerCase()+' verdict';
  if (activity.role==='Verifier') return 'reviewing';
  if (activity.role==='Runner' || currentRole==='Checks' || /^(?:Running|Ran|Testing) (?:tests\b|.*\b(?:test|pytest|vitest|jest|check)\b)/i.test(event))
    return 'running checks';
  if (/^(Said|Says|Replied):/i.test(activity.text)) return 'shared an update';
  if (/^(?:Editing|Edited|Writing|Wrote)\b/i.test(event)) return 'editing files';
  if (/^(?:Reading|Read|Searching|Searched|Finding)\b/i.test(event)) return 'inspecting files';
  if (activity.role==='Orchestrator') return 'planning';
  if (activity.role==='Developer') return 'working on the ticket';
  return 'working';
}
/** What runs now: one row per live ticket of a request (a split request can run several), with its role, what it does, since when and its worker's latest activity. */
export function liveRows(goal) {
  const cases = ownerCases(goal), outcomes = list(goal.outcomes);
  const live = outcomes.filter(outcome=>outcome.state==='running'||outcome.state==='waiting');
  if (goal.state==='planning' || !live.length) {
    const card = outcomeCase(goal,undefined,cases), value = goalStatus(goal,card);
    const phase = goal.state==='waiting' ? 'external-wait' : 'running';
    const tickets = list(goal.tickets);
    return [{goal,ownerCase:card,ticket:tickets.map(ticket=>ticket.label).join(' '),title:tickets.length?tickets.map(ticket=>ticket.title).join(' · '):goal.title,phase,value,
      role:roleOf(value.stepStatus)||(goal.state==='planning'?'Orchestrator':''),
      since:goal.since??goal.startedAt,tail:goal.tail}];
  }
  return live.flatMap(outcome=>{
    const phase = phaseOf(outcome);
    const owner = phase==='needs-owner';
    const card = outcomeCase(goal,outcome,cases), value = outcomeStatus(outcome,card);
    // The ticket column holds only a tracker label; an untracked ticket shows its title once, in the title column.
    const lead = {goal,outcome,ownerCase:card,ticket:trackerLabelOf(outcome)??'',title:outcome.title||outcome.key,phase,value,
      role:owner?'':roleOf(outcome.step),
      since:outcome.since??goal.since,tail:owner?undefined:outcome.tail??(outcomes.length===1?goal.tail:undefined),
      ...(outcome.decided?{decided:outcome.decided}:{})};
    // A ticket with a team: its contributors run in parallel, each on a sub-row with its own live line.
    return [lead,...(owner?[]:list(outcome.team)).map(member=>({goal,outcome,ticket:'',title:'↳ '+member.name,phase,value,
      role:member.tail?.role??'Developer',since:lead.since,tail:member.tail,sub:true}))];
  });
}
const spendNumber = new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
const spendUsd = new Intl.NumberFormat(undefined,{style:'currency',currency:'USD',maximumFractionDigits:4});
export const spendAmount = (unit,value) => unit==='usd'?spendUsd.format(value):spendNumber.format(value)+' tokens';
/**
 * Recorded spend in one line: tokens / dollars. Dollars are always estimated from token usage at model prices; a model
 * without a price is named. A finished run without usage is "usage unknown"; a run still going is "in flight".
 */
export function spendText(total, cap, hasRecords=true) {
  const value=['tokens','usd'].map(unit=>{
    const status=unit==='usd'?total.costStatus:total.usageStatus;
    const notes=[...(unit==='usd'?['estimated']:[]),...(status==='partly unknown'?['partly unknown']:[]),
      ...(unit==='usd'&&total.unpricedModels?.length?['no price for '+total.unpricedModels.join(', ')]:[])];
    const usage=status==='unknown'||!hasRecords?'Unknown'+(unit==='usd'&&total.unpricedModels?.length?' (no price for '+total.unpricedModels.join(', ')+')':''):
      spendAmount(unit,total[unit])+(notes.length?' ('+notes.join(', ')+')':'');
    return cap?.[unit]!==undefined?usage+' of '+spendAmount(unit,cap[unit]):usage;
  }).join(' / ');
  const runs=count=>count+' run'+(count===1?'':'s');
  const pending=[...(total.unreported?[runs(total.unreported)+' usage unknown']:[]),...(total.inFlight?[runs(total.inFlight)+' in flight']:[])];
  return pending.length?value+' · '+pending.join(', '):value;
}

/** The first line of the goal's own title, cut near 80 characters. */
function goalTitleLine(goal) {
  const line = (text(goal.title)??'').split(/\r?\n/)[0].trim();
  return line.length>80 ? line.slice(0,79).replace(/\s+\S*$/,'')+'…' : line;
}
/** A goal's own row: one ticket stands for it; otherwise it is labelled Goal and named by its tickets, never the planning sentence (#677). */
export function goalRowLabel(goal) {
  const outcomes = list(goal.outcomes), single = outcomes.length===1 ? outcomes[0] : undefined;
  const titles = [...new Set(outcomes.map(item=>text(item.title,trackerLabelOf(item))).filter(Boolean))];
  const title = titles.length ? titles.slice(0,3).join(' · ')+(titles.length>3?' · +'+(titles.length-3)+' more':'') : goalTitleLine(goal);
  const tracked = list(goal.tickets).length===1 ? text(goal.tickets[0]?.label) : undefined;
  return {ticket:single&&trackerLabelOf(single)||(!outcomes.length&&tracked)||(goal.draft?'Draft':'Goal'),title};
}

export function queueRow(goal, outcome, live) {
  const item = outcome ?? goal;
  const card = goal.draft ? undefined : outcome ? outcomeCase(goal,outcome) : primaryOwnerCase(ownerCases(goal));
  const chip = live?.value ?? (outcome?outcomeStatus(outcome,card):goalStatus(goal,card));
  const ticketIdentity = trackerLabelOf(outcome) ?? outcome?.key;
  const own = outcome ? undefined : goalRowLabel(goal);
  const ticket = live?.ticket || (own?.ticket ?? trackerLabelOf(outcome) ?? '');
  const startedAt = outcome?.pipeline?.find(step=>step.name==='Developer')?.at ?? goal.startedAt;
  const tail = live?.tail ?? item.tail;
  const activity = !outcome&&!live&&goal.outcomes.length>1 ? figure(goal,Date.now(),true)
    : tail ? tail.role+' '+activitySummary(tail,live?.role) : chip.headlineText ?? chip.stepStatus;
  return {id:goal.id+'/'+(outcome?.key??'')+(live?.sub?'/'+live.title:''),goal,outcome,chip,ticket,ticketIdentity,startedAt,
    project:goal.project,projectName:goal.projectName,currentStep:item.step,title:live?.title??(outcome ? outcome.title||ticketLabel(outcome) : own.title),status:chip.rowStatus,
    role:live?.role??'',since:live?.since,activity,updated:live?.tail?.at??item.tail?.at??goal.endedAt??item.since??goal.since??goal.startedAt,
    running:outcome ? outcome.state==='running' : goal.state==='running'||(!!live&&goal.state==='planning'),
    active:outcome ? working(outcome) : goal.state==='planning'||!!live?.tail,
    ...(live?.sub?{sub:true}:{})};
}

/** The goal's recorded spend so far in a few characters: estimated dollars, tokens when no price is known (#979). */
export function spendShort(total) {
  if (!total) return 'None recorded';
  if (total.costStatus==='unknown') return total.usageStatus==='unknown' ? 'Unknown' : spendAmount('tokens',total.tokens);
  return spendAmount('usd',total.usd)+(total.costStatus==='partly unknown'?'+':'');
}
/** Who works on a live step: the agent role and its model, the Runner for checks, Crucible for a merge, or nobody while it waits. */
function whoOf(goal, item, step) {
  if (item.state==='waiting') return 'Nobody: it waits';
  const role = roleOf(step) || (goal.state==='planning' ? 'Orchestrator' : '');
  if (role==='Checks') return 'Runner';
  if (role==='Merge') return 'Crucible';
  const worker = list(goal.workers).find(worker=>worker.role===role.toLowerCase());
  return role ? role+(worker?.model?' · '+worker.model:'') : 'Crucible';
}
/**
 * Work in progress: one row per running goal (#979). Each live ticket adds its stage and who works on it; the row keeps the
 * first one's time in that stage, opens the ticket when only one is live and the whole goal otherwise.
 */
function workRow(goal, entries, stalled) {
  const lines = entries.map(({row,outcome})=>({row,ticket:outcome?trackerLabelOf(outcome)??ticketLabel(outcome):'',
    stage:row.currentStep,who:whoOf(goal,outcome??goal,row.currentStep)}));
  const lead = lines[0].row, single = lines.length===1, split = list(goal.outcomes).length>1;
  const label = (line,text) => split&&line.ticket ? line.ticket+' '+text : text;
  const own = goalRowLabel(goal), title = goalTitleLine(goal)||own.title;
  // The Goal column names the goal; a goal of several tickets keeps them in the stage and who columns (#974).
  return {...lead,id:goal.id,...(single?{}:{outcome:undefined}),...(split?{ticket:own.ticket,title}:{}),
    currentStep:lines.map(line=>label(line,line.stage)).join(' · '),who:lines.map(line=>label(line,line.who)).join(' · '),
    spend:spendShort(goal.spend),spendTitle:goal.spend?spendText(goal.spend):'No spend recorded for this goal yet.',
    // The goal reads as running while any of its tickets is worked.
    chip:stalled?{...lead.chip,label:'Stuck',tone:'blocked'}:lines.find(line=>line.row.chip.tone==='live')?.row.chip??lead.chip};
}

const nowSections = [
  ['needs','Needs you','attention'],
  ['running','Work in progress','live'],
  ['queued','Up next','quiet'],
  ['delivered','Delivered in the last 24 hours','done'],
];

export function nowBoard(snapshot,blocks,trackers=new Map(),now=Date.parse(snapshot.at)) {
  const rows=nowRows(snapshot,blocks,trackers,now);
  return nowSections.map(([id,label,tone])=>{
    const items=rows.filter(row=>row.bucket===id);
    if(id==='queued')items.sort(comparePriority);
    if(id==='delivered')items.sort((a,b)=>Date.parse(b.updated)-Date.parse(a.updated));
    return {id,label,tone,rows:items,count:items.length};
  });
}

/** A saved arrangement as this version can use it: names it does not know go, and a part that is new since then takes its usual place. */
export function arrangement(saved, usual) {
  const order = Array.isArray(saved) ? [...new Set(saved)].filter(key=>usual.includes(key)) : [];
  usual.forEach((key,index)=>{if (!order.includes(key)) order.splice(index ? order.indexOf(usual[index-1])+1 : 0,0,key);});
  return order;
}
/** Goal results the feed reports as failed; a cancel or a superseded run is the owner's own choice, not a failure. */
const failedResults=new Set(['blocked','failed','terminated','timed-out']);
/**
 * Since you last looked (#980): what was delivered, what failed and what a superagent decided under owner authority after `since`,
 * the snapshot time this browser last showed (kept in its local storage). Without one it reads the last 24 hours.
 * Everything comes from the goal history and the superagent action log the snapshot already carries. `matches` picks
 * the events a filter lets through, before the limit; `counts` stays that of all of them.
 */
export function sinceLastLooked(snapshot,since,blocks,limit=8,matches=()=>true) {
  const from=Date.parse(since??'')||(Date.parse(snapshot.at)||Date.now())-86400_000;
  const visible=new Set(list(blocks).map(block=>block.id)),goals=new Map(),items=[];
  for(const goal of [...list(snapshot.needsYou),...list(snapshot.running),...list(snapshot.history)])if(!goals.has(goal.id))goals.set(goal.id,goal);
  const after=time=>Date.parse(time??'')>from;
  for(const goal of goals.values()){
    const kind=goal.result==='delivered'?'delivered':failedResults.has(goal.result)?'failed':undefined;
    if(!kind||!visible.has(goal.project)||!after(goal.endedAt))continue;
    const row=queueRow(goal);
    items.push({kind,at:goal.endedAt,goal:goal.id,project:goal.project,projectName:goal.projectName,ticket:row.ticket,title:row.title,text:goal.step});
  }
  const seen=new Set(),log=snapshot.superagent;
  for(const row of [...list(log?.log),...list(log?.answers)]){
    // Intents, claims and the owner's own rows are not decisions taken for the owner.
    if(seen.has(row.id)||row.authority!=='owner'||row.superagent==='owner'||row.result==='requested'||/claim$/.test(row.action)||!after(row.time))continue;
    seen.add(row.id);
    const goal=row.goal?goals.get(row.goal):undefined;
    if(goal&&!visible.has(goal.project))continue;
    const target=goal&&queueRow(goal,list(goal.outcomes).find(outcome=>outcome.key===row.outcome));
    items.push({kind:'decided',at:row.time,goal:goal?.id,outcome:target?.outcome?.key,project:goal?.project,projectName:goal?.projectName,
      ticket:target?.ticket??'',title:target?.title??row.decision??row.action,text:row.decision??row.action,superagent:row.superagent,row});
  }
  items.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  const counts={delivered:0,failed:0,decided:0};
  for(const item of items)counts[item.kind]++;
  const found=items.filter(matches);
  return {first:!Date.parse(since??''),since:new Date(from).toISOString(),counts,total:found.length,items:found.slice(0,limit),more:Math.max(0,found.length-limit)};
}

function nowRows(snapshot,blocks,trackers,now) {
  const results=new Map();
  const add=(row,bucket)=>{if(!results.has(row.id))results.set(row.id,{...row,bucket});};
  const visible=new Set(blocks.map(block=>block.id));
  const stalls=list(snapshot.stalls);
  const stallIds=new Set(stalls.map(stall=>stall.id));
  const stalled=(goal,outcome)=>stalls.some(stall=>stall.goal===goal.id&&stall.outcome===outcome?.key);
  const working=new Map();
  const running=(goal,outcome,live,chip)=>{
    const row={...queueRow(goal,outcome,live),...(chip?{chip}:{})};
    // A ticket already listed under Needs you is the owner's, not part of the goal's work in progress.
    if(results.has(row.id))return;
    const since=row.since??outcome?.since??goal.since??goal.startedAt;
    const entries=working.get(goal)??[];
    if(!entries.some(entry=>entry.outcome===outcome))entries.push({row:{...row,since},outcome,stalled:stalled(goal,outcome)});
    working.set(goal,entries);
  };
  for(const block of blocks)for(const card of block.attention){
    if(card.answered||stallIds.has(card.content.id)||!(card.reply||card.controls.length||card.approvalControls.length))continue;
    const {goal,outcome}=card;
    // A planning question on a running goal has its own conversation. A ticket hold uses the ticket row.
    const item=goal.openPlanningQuestion&&card.content.kind==='question'?undefined:outcome;
    if(item?.state==='stopped')continue;
    const row=queueRow(goal,item);
    add({...row,title:item?.title??row.title},'needs');
  }
  const live=new Map();
  for(const block of blocks)for(const goal of block.running){
    const work=liveRows(goal).filter(row=>!row.sub);
    live.set(goal.id,new Map(work.map(row=>[row.outcome?.key,row])));
    if(goal.actions.includes('resume')){
      const item=goal.outcomes.length===1?goal.outcomes[0]:undefined;
      const chip={label:'Paused',tone:'waiting'};
      // A pause by itself asks nothing of the owner, who chose it (#1035).
      if(goal.needsYou)add({...queueRow(goal,item),chip},'needs');
      else running(goal,item,undefined,chip);
    }else if(['planning','unknown'].includes(goal.state)||!goal.outcomes.length||
      goal.finalReview?.state==='running'&&!goal.outcomes.some(outcome=>/^Final review\b/i.test(outcome.step))){
      running(goal,undefined,work.find(row=>!row.outcome));
    }
  }
  const known=new Set();
  for(const {goal,outcome,bucket} of dashboardTickets(snapshot)){
    if(!visible.has(goal.project))continue;
    const phase=phaseOf(outcome);
    if(outcome.ticket)for(const identity of [outcome.ticket.identity,outcome.ticket.url].filter(Boolean))
      known.add(JSON.stringify([goal.project,identity]));
    if(bucket==='delivered'){
      const updated=outcome.deliveredAt??outcome.since??goal.endedAt;
      const age=now-Date.parse(updated??'');
      if(age>=0&&age<=86400_000) add({...queueRow(goal,outcome),updated},'delivered');
    }else if(goal.active&&(bucket==='running'||bucket==='queued'&&phase==='external-wait'||stalled(goal,outcome))&&phase!=='paused'){
      running(goal,outcome,live.get(goal.id)?.get(outcome.key));
    }else if(goal.active&&goal.state!=='unknown'&&['not-started','waits-for-ticket'].includes(phase)&&!outcome.ticket?.closed){
      add(queueRow(goal,outcome),'queued');
    }
  }
  for(const [goal,entries] of working)add(workRow(goal,entries,entries.some(entry=>entry.stalled)),'running');
  // A settled plan that waits for another goal to land is next in line, not only a draft (#974).
  const goals=[...list(snapshot.running),...list(snapshot.needsYou),...list(snapshot.history)];
  for(const block of blocks)for(const goal of list(block.drafts)){
    if(!goal.waitsForGoal)continue;
    const other=text(goals.find(item=>item.id===goal.waitsForGoal)?.title)?.split(/\r?\n/)[0].trim();
    const row=queueRow(goal),step=other?`Plan settled; waiting for goal ${other} to land`:goal.step;
    add({...row,ticket:'Goal',currentStep:step,activity:step,status:'Queued',chip:{...row.chip,label:'Queued',rowStatus:'Queued',stepBadge:'Queued'}},'queued');
  }
  const byTicket=new Map([...results.values()].filter(row=>row.bucket==='queued'&&row.outcome?.ticket)
    .map(row=>[JSON.stringify([row.project,trackerIdentityOf(row.outcome)]),row]));
  for(const [project,queue] of trackers)for(const issue of list(queue?.issues)){
    const key=JSON.stringify([project,issue.identity]);
    const retained=byTicket.get(key)??byTicket.get(JSON.stringify([project,issue.url]));
    if(retained){
      retained.priority=issue.priority;
      if(issue.inProgressElsewhere)retained.chip=outcomeStatus({...retained.outcome,inProgressElsewhere:true});
    }
    else if(!known.has(key)&&!known.has(JSON.stringify([project,issue.url]))) {
      const outcome={key:issue.identity,ticket:issue,title:issue.title,state:'queued',step:'Up next',inProgressElsewhere:issue.inProgressElsewhere};
      add({id:'tracker/'+key,project,ticket:issue.label,title:issue.title,url:issue.url,priority:issue.priority,updated:issue.updatedAt,
        ...(issue.summary?{summary:issue.summary}:{}),chip:outcomeStatus(outcome)},'queued');
    }
  }
  return [...results.values()];
}

function comparePriority(a,b) {
  if(!a.priority||!b.priority)return Number(!a.priority)-Number(!b.priority);
  return a.priority[0]-b.priority[0]||
    Math.sign(Number(BigInt(a.priority[1])-BigInt(b.priority[1])))||
    Math.sign(Number(BigInt(a.priority[2])-BigInt(b.priority[2])));
}

/** The one figure a request's row shows: "4 of 8 delivered", "repairing, round 2", "blocked after 3 repairs". */
export function figure(goal, now=Date.now(), ticketsShown=false) {
  if(goal.deliveryStartNeedsOwner)return goal.step;
  const outcomes = list(goal.outcomes);
  const single = outcomes.length===1 ? outcomes[0] : undefined;
  const rounds = single?.rounds ?? goal.rounds;
  const repairs = rounds+' repair'+(rounds===1?'':'s');
  const superseded = outcomes.filter(item=>item.step==='Superseded').length;
  const delivered = outcomes.filter(item=>item.state==='delivered').length-superseded;
  const tally = superseded ? `${delivered} delivered, ${superseded} superseded` : `${delivered} of ${outcomes.length} delivered`;
  const progress = text=>ticketsShown?tally+' · '+text:text;
  if (goal.state==='question') return list(goal.actions).includes('start') ? 'plan ready' : 'waits for your answer';
  if (goal.draft) return 'draft · '+ago(goal.since,now);
  // Between the checks and the merge a split request says where it is: "3 of 3 checked · final review running".
  const checked = outcomes.filter(item=>item.checked||item.state==='delivered').length;
  if (outcomes.length>1 && goal.finalReview?.state==='running') return progress(checked+' of '+outcomes.length+' checked · final review running');
  if (outcomes.length>1 && goal.finalReview?.state==='rejected' && goal.active) return progress('final review rejected'+(goal.finalReview.sendsBack?' · '+goal.finalReview.sendsBack+' goes back':''));
  if (outcomes.length>1 && goal.active) {
    const merging = outcomes.filter(item=>item.pipeline?.some(step=>step.state==='current'&&/^Merging into/.test(step.name)) || /^Integrating/.test(item.step??''));
    if (merging.length) return progress('merging '+merging.map(ticketLabel).join(', '));
    if (ticketsShown) return tally;
    // Tickets that wait for another ticket, and which ones they wait for.
    const waits = outcomes.filter(item=>phaseOf(item)==='waits-for-ticket');
    const blockers = [...new Set(waits.flatMap(item=>(item.dependsOn??[]).map(key=>outcomes.find(other=>other.key===key))
      .filter(other=>other && other.state!=='delivered').map(ticketLabel)))];
    const queued = outcomes.filter(item=>item.state==='queued'&&phaseOf(item)==='not-started').length;
    return tally+(queued?' · '+queued+' queued':'')+(waits.length?' · '+waits.length+' waiting for '+(blockers.join(', ')||'a ticket'):'');
  }
  if (outcomes.length>1 && goal.state!=='planning') return tally;
  if (goal.state==='planning') return 'planning';
  if (goal.state==='running') return single && phaseOf(single)==='repairing' ? 'repairing, round '+single.rounds : lower(single?outcomeStatus(single).stepStatus:goalStatus(goal).stepStatus);
  if (goal.state==='waiting') return lower(goalStatus(goal).stepStatus);
  if (goal.state==='blocked') return rounds ? 'blocked after '+repairs : 'blocked';
  if (goal.state==='delivered') return (rounds ? 'after '+repairs+' · ' : '')+ago(goal.endedAt,now);
  return lower(goalStatus(goal).stepStatus)+' · '+ago(goal.endedAt??goal.since,now);
}

/** Each ticket's newest retained run and its dependencies from that run's plan. */
export function projectTickets(view, project, trackerQueue) {
  const goals = [...list(view.needsYou),...list(view.running),...list(view.history)].filter(goal=>goal.project===project&&Array.isArray(goal.outcomes)&&goal.outcomes.length)
    .filter((goal,index,all)=>all.findIndex(item=>item.id===goal.id)===index)
    .sort((a,b)=>(Date.parse(b.startedAt??'')||0)-(Date.parse(a.startedAt??'')||0));
  const identityIn = (goal,outcome) => trackerIdentityOf(outcome) || goal.id+':'+outcome.key;
  const byIdentity = new Map(), byKey = new Map();
  const add = (identity,outcome,goal) => {
    const label = trackerLabelOf(outcome) || identity;
    const key = byKey.has(label) ? identity : label;
    // The newest run is the node; it is an attempt only once it worked on the ticket.
    const entry = {key,outcome,goal,runs:goal&&workedOn(outcome)?1:0,deps:[]};
    byIdentity.set(identity,entry);
    byKey.set(key,entry);
    return entry;
  };
  for (const goal of goals) for (const outcome of goal.outcomes) {
    const identity = identityIn(goal,outcome), entry = byIdentity.get(identity);
    if (!entry) add(identity,outcome,goal);
    else if (workedOn(outcome)) {entry.runs++;entry.earlier = [attemptEnd(outcome,goal),...entry.earlier??[]];}
  }
  const retained = [...byIdentity.values()];
  for (const entry of retained) entry.deps = list(entry.outcome.dependsOn).flatMap(key=>{
    const dependency = entry.goal.outcomes.find(item=>item.key===key);
    const target = dependency && byIdentity.get(identityIn(entry.goal,dependency));
    return target?[target.key]:[];
  });
  const requests = [...new Set(retained.map(entry=>entry.goal))].sort((a,b)=>Date.parse(a.startedAt??'')-Date.parse(b.startedAt??''))
    .map((goal,index)=>({goal,tag:'R'+(index+1),tickets:retained.filter(entry=>entry.goal===goal)}));
  for (const request of requests) for (const entry of request.tickets) entry.request = request.tag;
  for (const {dependencies,...issue} of list(trackerQueue?.issues)) {
    const entry = byIdentity.get(issue.identity);
    if (!entry) add(issue.identity,{key:issue.identity,ticket:issue,title:issue.title,state:'queued',phase:'tracker-queued',
      step:'Queued',rounds:0,pipeline:[],repairs:[]});
    else if (phaseOf(entry.outcome)==='delivered'&&entry.outcome.step!=='Delivered (landed by hand)')
      entry.outcome = {...entry.outcome,phase:'open',state:'queued',step:'Open',ticket:issue};
  }
  for (const issue of list(trackerQueue?.issues)) {
    const entry = byIdentity.get(issue.identity);
    const declared = issue.dependencies.map(key=>byIdentity.get(key)?.key).filter(key=>key&&key!==entry.key);
    entry.deps = [...new Set([...entry.deps,...declared])];
  }
  const tickets = [...byIdentity.values()];
  // A ticket that never started because of a prerequisite that a later run delivered names that, not the old blocker.
  const delivered = new Set(tickets.filter(entry=>phaseOf(entry.outcome)==='delivered').map(entry=>entry.key));
  const and = keys => keys.map(key=>ticketLabel(byKey.get(key)?.outcome)||key).join(' and ');
  const were = keys => keys.length===1 ? ' was' : ' were';
  for (const entry of tickets) {
    if (!['not-started','waits-for-ticket'].includes(phaseOf(entry.outcome)) || entry.outcome.step==='Superseded' || !entry.deps.length) continue;
    const done = entry.deps.filter(label=>delivered.has(label)), open = entry.deps.filter(label=>!delivered.has(label));
    entry.waitsFor = open;
    if (!done.length) continue;
    entry.outcome = open.length
      ? {...entry.outcome,step:'Not started: waits for '+and(open),waitsFor:open,reason:undefined,
        headline:'Not started: waits for '+and(open)+' ('+and(done)+were(done)+' delivered later).',
        next:entry.outcome.state==='held'?`After ${and(open)} ${open.length===1?'is':'are'} delivered, look for the continuation on the delivered rerun.`:entry.outcome.next}
      : {...entry.outcome,step:'Not run since '+and(done)+were(done)+' delivered',waitsFor:[],reason:undefined,
        headline:'Its prerequisites '+and(done)+were(done)+' delivered by later goals. This ticket has not run since.',
        next:done.some(label=>byKey.get(label)?.goal?.dependentContinuation)?'Open the delivered rerun to continue the dependent tickets.':undefined};
  }
  return {tickets,requests};
}
export const plural = (count, word) => count+' '+word+(count===1?'':'s');
/** One block per project: what runs, what needs the owner, its drafts and its history, and its status in one line. */
/**
 * Projects at work first (running or waiting for the owner), idle ones below in their registered order. Archived projects are
 * left out unless asked for; each block says whether it is idle or archived.
 */
export function projectBlocks(view, now=Date.now(), showArchived=false) {
  const grouped = filtered(view,'');
  const projects = list(view.projects), runningGoals = list(view.running), ownerGoals = list(view.needsYou);
  const ids = [...new Set([...projects.map(project=>project.id),...runningGoals.map(goal=>goal.project),...ownerGoals.map(goal=>goal.project),
    ...grouped.history.map(group=>group.project),...grouped.drafts.map(goal=>goal.project)])];
  const blocks = ids.map(id=>{
    const info = projects.find(project=>project.id===id);
    const running = runningGoals.filter(goal=>goal.project===id), needs = ownerGoals.filter(goal=>goal.project===id);
    const history = grouped.history.find(group=>group.project===id)?.goals ?? [], drafts = grouped.drafts.filter(goal=>goal.project===id);
    const attention = [...needs,...drafts].flatMap(ownerCases).filter(card=>card.attention);
    const name = info?.name ?? [...running,...needs,...history][0]?.projectName ?? id;
    const {tickets} = projectTickets(view,id);
    const live = tickets.filter(entry=>entry.goal?.active&&working(entry.outcome)).length;
    const current = running.flatMap(goal=>list(goal.outcomes).map(outcome=>({...outcome,key:goal.id+':'+outcome.key})));
    const ticketKey = outcome => outcome.ticket?.url || outcome.key;
    const inProgress = new Set(current.filter(outcome=>working(outcome)||phaseOf(outcome)==='in-progress').map(ticketKey));
    const waiting = new Set(current.filter(outcome=>['external-wait','paused','waits-for-ticket'].includes(phaseOf(outcome))||outcome.state==='queued').map(ticketKey));
    for (const key of inProgress) waiting.delete(key);
    const needsCount = attention.length;
    const activeGoals = new Set([...running.map(goal=>goal.id),...attention.filter(card=>!card.goal.draft).map(card=>card.goal.id)]).size;
    const last = history[0];
    const line = [activeGoals?plural(activeGoals,'goal'):'idle',inProgress.size?plural(inProgress.size,'ticket')+' in progress':'',waiting.size?waiting.size+' waiting':'',
      needsCount?needsCount+(needsCount===1?' needs':' need')+' you':activeGoals?'nothing needs you':''].filter(Boolean).join(' · ');
    // What the project's graph and its counts do not say.
    const details = [[...running,...needs,...history,...drafts].some(goal=>goal.detailsUnavailable||!Array.isArray(goal.outcomes))?detailsUnavailable:'',
      !activeGoals&&last?'Last '+goalStatus(last).label.toLowerCase()+' '+ago(last.endedAt??last.since,now):'',info?.parallelism].filter(Boolean).join(' · ');
    return {id,name,tickets:tickets.length,warnings:info?.warnings??[],missing:info?.missing===true,running,attention,history,drafts,line,details,needsCount,
      nowCount:live+running.filter(goal=>goal.state==='planning').length,
      idle:!activeGoals,archived:!!info?.archived,
      mark:(name??'').replace(/\(.*?\)/g,'').trim().split(/[-_\s.]+/).filter(Boolean).map(part=>part[0].toUpperCase()).join('').slice(0,2)||'?'};
  });
  // An archived project with work running or waiting for the owner stays in view: nothing that needs the owner is hidden away.
  return blocks.filter(block=>showArchived||!block.archived||!block.idle||block.needsCount>0).sort((a,b)=>Number(a.idle)-Number(b.idle));
}
/** How many projects are archived. */
export const archivedCount = view => list(view?.projects).filter(project=>project.archived).length;

export function dashboardGoals(view={}) {
  return [...list(view.needsYou),...list(view.running),...list(view.drafts),...list(view.history)];
}

const trackerLabels = goal => list(goal.tickets).map(ticket=>ticket?.label).filter(Boolean);

export function withEarlier(goal, history) {
  const labels = new Set(trackerLabels(goal));
  const start = Date.parse(goal.startedAt??'');
  const earlier = labels.size ? list(history).filter(item=>item.id!==goal.id&&item.project===goal.project&&
    Date.parse(item.startedAt??'')<start&&trackerLabels(item).some(label=>labels.has(label))) : [];
  return {...goal,earlier};
}

export function splitProgress(goal) {
  const outcomes = list(goal.outcomes);
  const count = state => outcomes.filter(outcome=>outcome.state===state).length;
  return [count('delivered')+' of '+outcomes.length+' delivered',
    ...[['running','running'],['waiting','waiting'],['blocked','blocked'],['held','not started'],['queued','queued']]
      .filter(([state])=>count(state)).map(([state,word])=>count(state)+' '+word)].join(' · ');
}

export function dashboardSnapshot(snapshot) {
  for (const goal of dashboardGoals(snapshot)) {
    if (!Array.isArray(goal.outcomes)) Object.assign(goal,{outcomes:[],detailsUnavailable:true});
  }
  return snapshot;
}

// ---------- the project graph: one small graph per open request, from what is done, through what runs now, to what waits ----------
/** The steps the ring round a ticket counts: a quarter each, closed at Merged. */
export const STAGES = ['Planned','Developer','Verifier','Checks','Merged'];
// Local and remote checks count as one step; the wait for sibling tickets and the final review leave only the merge.
const STEPS_OF_STAGE = [undefined,/^(Developer|Repair \d+)$/,/^Verifier$/,/^(Checks$|CI · )/,/^(Waiting for sibling tickets$|Final review|Merged$|Merging )/];
/** The step of STAGES a ticket is in; 0 before its first agent turn. A repair starts again at the Developer. */
export function ticketStage(outcome) {
  const stageOf = step => STEPS_OF_STAGE.findIndex(names=>names?.test(step.name));
  const all = list(outcome.pipeline), steps = all.filter(step=>step.state!=='todo');
  const start = steps.findLastIndex(step=>stageOf(step)===1);
  if (start<0) return 0;
  // What failed before the owner decided is settled: the ticket went on from there.
  const decided = steps.findLastIndex((step,index)=>index>start&&step.owner&&step.state==='done'&&steps.slice(index+1).some(next=>stageOf(next)>0));
  const attempt = steps.slice(Math.max(start,decided+1)).filter(step=>stageOf(step)>0);
  const current = attempt.find(step=>['current','waiting'].includes(step.state)) ?? attempt.find(step=>step.state!=='done');
  if (current) return stageOf(current);
  const last = stageOf(attempt.at(-1));
  return last===3 && !all.some(step=>step.state==='todo'&&stageOf(step)===3) ? 4 : last;
}

/** What a dot of the graph says, most urgent first. The counts above the graph use the same words and filter by them. */
export const DOTS = {
  needs:{word:'Needs you',hint:'Stopped until you decide. Answer in your superagent chat.'},
  repairing:{word:'Repairing',hint:STATUS_HINTS.Repairing},
  running:{word:'Running',hint:STATUS_HINTS.Running},
  progress:{word:'In progress',hint:STATUS_HINTS['In progress']},
  wait:{word:'External wait',hint:'Waits for something outside Crucible.'},
  paused:{word:'Paused',hint:'Paused until it is resumed.'},
  next:{word:'Not started',hint:'Waits for another ticket or for a free place.'},
  stopped:{word:'Stopped',hint:'Ended without being delivered.'},
  unknown:{word:'Unknown',hint:'Its status could not be read.'},
  over:{word:'Finished',hint:'Ended with nothing to deliver: a report, or another ticket replaced it.'},
  queued:{word:'Queued',hint:'Open in the tracker; no goal works on it.'},
  done:{word:'Delivered',hint:'Merged.'},
};
const DOT_OF_PHASE = {blocked:'needs','needs-owner':'needs',repairing:'repairing',running:'running','in-progress':'progress','external-wait':'wait',paused:'paused',
  'waits-for-ticket':'next','not-started':'next',stopped:'stopped',open:'queued','tracker-queued':'queued',delivered:'done'};
/** Dots an agent, Crucible, the owner or something outside works on: they glow, carry the ring and say their status. */
const ACTIVE = new Set(['needs','repairing','running','progress','wait','paused']);

function graphDot(entry, open) {
  const {outcome,goal} = entry, phase = phaseOf(outcome);
  const shown = outcomeStatus(outcome,goal&&open?outcomeCase(goal,outcome):undefined);
  let kind = DOT_OF_PHASE[phase], word = shown.graphWord;
  if (open && shown.ownerStep) kind = 'needs';
  else if (kind==='needs' && word==='Waiting') kind = 'wait'; // answered, not taken up yet
  // A pause holds back what the ticket asks until the request resumes.
  if (kind==='needs' && word==='Paused') kind = 'paused';
  if (phase==='open') word = 'Open again';
  if (['Superseded','Report ready'].includes(word)) kind = 'over';
  const unknown = goal?.state==='unknown';
  if ((!open||unknown) && goal && !['done','queued','over'].includes(kind)) {
    if (unknown) [kind,word] = ['unknown',DOTS.unknown.word];
    else {
      // Nothing runs or waits for the owner once the request ended.
      kind = 'stopped';
      if (phase==='blocked') word = 'Blocked';
    }
  }
  const label = ticketLabel(outcome).trim(), title = outcome.title?.trim() ?? '';
  const named = title.startsWith(label) && !/^[\p{L}\p{M}\p{N}_]/u.test(title.slice(label.length));
  return {key:entry.key,entry,kind,word,label,name:named?title:[label,title].filter(Boolean).join(' '),active:ACTIVE.has(kind),
    ready:false,stage:ticketStage(outcome),before:[],after:[]};
}

/**
 * What a request says for itself, as one more dot: a need that belongs to none of its open tickets, such as a rejected final
 * review, its planning or final review while no ticket is open, or why it ended when none of its tickets says so.
 */
function requestDot(goal, tickets, isOpen) {
  const open = tickets.filter(node=>!['done','over'].includes(node.kind));
  const card = isOpen ? primaryOwnerCase(ownerCases(goal).filter(item=>item.attention&&!open.some(node=>node.entry.outcome.key===item.ticketKey))) : undefined;
  if (!card && open.length) return;
  const shown = goalStatus(goal,card);
  const kind = !isOpen ? goal.state==='unknown'?'unknown':'stopped' : card ? card.answered?'wait':'needs' :
    list(goal.actions).includes('resume') ? 'paused' : shown.ownerStep ? 'needs' : {planning:'running',running:'running',waiting:'wait',question:'needs',blocked:'needs',unknown:'unknown'}[goal.state] ?? 'next';
  const word = kind==='needs' ? DOTS.needs.word : !isOpen||goal.state==='planning'||kind==='next' ? shown.label : DOTS[kind].word;
  const step = text(goal.step), name = !tickets.length ? text(goal.title)??detailsUnavailable : /final review|publication/i.test(step??'') ? step : 'The whole goal';
  return {key:'request:'+goal.id,request:true,kind,word,label:'Goal',name,active:ACTIVE.has(kind),ready:false,stage:0,before:[],after:[],
    entry:{key:'request:'+goal.id,goal,runs:0,deps:[],outcome:{key:card?.ticketKey,state:goal.state,step:goal.step,headline:goal.headline,reason:goal.reason,pipeline:[],repairs:[],rounds:0}}};
}

/** The one line a ticket's card in the graph says under its status and steps; what it waits for has its own place there. */
export function dotReason({entry:{outcome,goal},kind,word,name,ready,active,before}) {
  const need = goal && outcomeCase(goal,outcome), shown = outcomeStatus(outcome,need);
  const line = text => text&&text!==word&&text!==name ? text.split(/\r?\n/,1)[0].trim() : '';
  if (kind==='needs') return [line(need?.content?.ruleCard?.summary[0]??need?.content?.summary??shown.headlineText).replace(/[^.!?…:]$/,'$&.'),
    'Answer in your superagent chat.'].filter(Boolean).join(' ');
  if (kind==='unknown') return line(text(goal.reason)??goalStatus(goal).stepStatus);
  if (kind==='queued') return phaseOf(outcome)==='open' ? 'Delivered before, but open again in the tracker.' : DOTS.queued.hint;
  if (kind==='next' && before.length) return '';
  if (ready && shown.stepStatus==='Not started') return 'Waits for a free place.';
  return line(active||ready ? shown.stepStatus : shown.headlineText??outcome.reason??shown.stepStatus);
}

/**
 * The project's tickets as the graph draws them. An open request is one block: its delivered tickets are one start, then the
 * tickets at work, then those that wait. Finished requests and the tracker's queue are one line each with a list behind it,
 * so neither the project's history nor a long queue makes the graph grow.
 */
export function projectGraph(view, project, trackerQueue) {
  const {tickets,requests} = projectTickets(view,project,trackerQueue);
  const open = new Map([...list(view.needsYou),...list(view.running),...list(view.drafts).filter(goal=>ownerCases(goal).some(card=>card.attention))]
    .filter(goal=>goal.project===project).map(goal=>[goal.id,goal]));
  const nodes = tickets.map(entry=>graphDot(entry,open.has(entry.goal?.id)));
  const byKey = new Map(nodes.map(node=>[node.key,node]));
  for (const node of nodes) if (['next','stopped','queued'].includes(node.kind)) {
    for (const key of node.entry.deps) {
      const blocker = byKey.get(key);
      if (blocker && blocker!==node && !['done','over'].includes(blocker.kind)) {node.before.push(blocker);blocker.after.push(node);}
    }
    node.ready = node.kind==='next' && !node.before.length;
  }
  const blocks = [], finished = [], stopped = [], unknown = [];
  // An open request without a ticket of its own, still in planning or whose tickets newer requests took over, stands for itself.
  const waiting = [...open.values()].filter(goal=>!requests.some(request=>request.goal.id===goal.id)).map(goal=>({goal,tickets:[]}));
  for (const {goal,tickets:own} of [...requests,...waiting]) {
    const all = own.map(entry=>byKey.get(entry.key)).filter(node=>node.kind!=='queued'), total = all.length;
    const isOpen = open.has(goal.id), over = ['delivered','finished'].includes(goal.state);
    const extra = (isOpen||total&&!over) && requestDot(goal,all,isOpen);
    if (extra) {all.push(extra);nodes.push(extra);byKey.set(extra.key,extra);}
    if (!all.length) continue;
    const done = all.filter(node=>node.kind==='done'), rest = all.filter(node=>node.kind!=='done');
    const solo = all.length===1, group = {key:goal.id,name:solo?all[0].name:goal.title,solo,nodes:all,total,done,open:rest,ended:goal.endedAt};
    (isOpen ? blocks : over ? finished : goal.state==='unknown' ? unknown : stopped).push(group);
  }
  // Only a ticket at work or stopped says its status under its name; the counts above explain the plain dots.
  for (const block of blocks) for (const node of block.open) Object.assign(node,{block,says:node.active||['stopped','over'].includes(node.kind)||block.solo});
  // A dot stands one column after the deepest ticket of its request it waits for. A cycle's closing link does not count.
  const depth = node => {
    if (node.depth===undefined) {
      node.depth = 0;
      if (node.kind==='next') node.depth = Math.max(0,...node.before.filter(other=>other.block===node.block).map(other=>depth(other)+1));
    }
    return node.depth;
  };
  for (const block of blocks) {
    block.open.forEach(depth);
    // Tickets that all wait for each other leave the first column empty.
    const used = [...new Set(block.open.map(node=>node.depth))].sort((a,b)=>a-b);
    for (const node of block.open) node.depth = used.indexOf(node.depth);
  }
  const rank = block => block.open.some(node=>node.kind==='needs') ? 0 : block.open.some(node=>node.active) ? 1 : 2;
  blocks.sort((a,b)=>rank(a)-rank(b));
  const place = new Map(list(trackerQueue?.issues).map((issue,index)=>[issue.identity,index]));
  const queue = nodes.filter(node=>node.kind==='queued')
    .sort((a,b)=>(place.get(trackerIdentityOf(a.entry.outcome))??0)-(place.get(trackerIdentityOf(b.entry.outcome))??0));
  const lines = [
    unknown.length && {key:'unknown',kind:'unknown',name:plural(unknown.length,'goal')+' with unknown status',groups:unknown.reverse()},
    queue.length && {key:'queue',kind:'queued',name:plural(queue.length,'ticket')+' queued in the tracker',groups:[{key:'queue',solo:true,nodes:queue}]},
    finished.length && {key:'finished',kind:'done',groups:finished.reverse(),
      name:plural(finished.length,'goal')+(finished.every(group=>group.nodes.some(node=>node.kind==='done'))?' delivered':' finished')},
    stopped.length && {key:'stopped',kind:'stopped',name:plural(stopped.length,'goal')+' ended early',groups:stopped.reverse()},
  ].filter(Boolean).map(line=>({...line,nodes:line.groups.flatMap(group=>group.nodes)}));
  const counts = Object.keys(DOTS).map(kind=>({kind,...DOTS[kind],count:nodes.filter(node=>node.kind===kind).length})).filter(item=>item.count);
  return {nodes,byKey,blocks,lines,counts};
}

/** The curves of a link in world coordinates: [x,y, control, control, x,y] each, straight past the tickets of a column it skips. */
export function linkCurves({from,to,via}) {
  const points = [[from.x,from.y],...via.flatMap(([x,y])=>[[x-40,y],[x+40,y]]),[to.x,to.y]];
  return points.slice(1).map(([x,y],index)=>{
    const [px,py] = points[index], reach = Math.max(12,Math.abs(x-px)*.5);
    if (index || points.length>2 || x>px) return [px,py,px+reach,py,x-reach,y,x,y];
    // A link back to its own column or further left, as in a cycle, swings round below the dots between.
    return [px,py,Math.max(px,x)+70,py+44,Math.min(px,x)-70,y+44,x,y];
  });
}

/** A request drawn narrower than this many pixels shows its name on two lines and leaves out its count. */
export const twoLines = (wide, narrow) => wide<(narrow ? 240 : 200);
/** The narrowest a request is drawn on the screen: two lines still tell what it is. */
const LEAST_WIDE = 84, LEAST_LOW = 120;
/** An upright phone never opens smaller than this, so that every ticket has its name; a long chain is then moved sideways too. */
const READS = .76;
/** The least room between two requests on a phone's screen. */
const FAR_GAP = 10;
/** World sizes of the graph in CSS pixels at scale 1. */
export const GRAPH = {width:376,gap:14,head:47,line:46,start:28,dot:21,lane:30,text:17};
const between = (low, value, high) => Math.min(high,Math.max(low,value));

/** Places the dots of one request in a block of the given width and routes links that skip a column between its tickets. */
function shapeBlock(block, width, centred, measure, narrow, low) {
  const {head,dot,lane,text,start} = GRAPH;
  const lines = (name, room) => {
    let count = 1, used = 0;
    // In a phone's narrow columns a name also breaks after a hyphen and within a word that is too long.
    for (const word of narrow ? name.match(/[^ -]+-?|-/g) ?? [] : name.split(' ')) {
      let size = measure(word+(word.endsWith('-') ? '' : ' '));
      if (used && used+size-3>room) {count++;used = 0;}
      for (; narrow && size-3>room; size -= room-8) count++;
      used += size;
    }
    return count;
  };
  const columns = [];
  for (const node of block.open) (columns[node.depth] ??= []).push(node);
  const deepest = columns.length-1;
  // Many tickets side by side read as a list: the names stand beside their dots, at half the height.
  // So does a phone on its side, which has no height to spare: one short line per ticket, just under its thread (#1234).
  const row = low && !block.solo, beside = row || !deepest && block.open.length>3;
  const first = beside&&!row ? 92 : centred ? width/2 : between(100,width*.24,210);
  const step = deepest ? Math.min(row?420:260,(width-first-(row?120:54))/deepest) : 0;
  for (const node of block.open) {
    node.x = first+step*node.depth;
    node.beside = beside;
    node.radius = node.kind==='needs' ? 14 : node.active ? 12 : 7.5;
    node.textWidth = row&&block.open.some(other=>other.depth>node.depth) ? step-46 : beside ? width-node.x-34 : Math.min(230,deepest?step-6:230,2*(width-node.x-5),2*(node.x-start-14));
    node.textHeight = (block.solo?0:Math.min(row?1:narrow?4:beside?2:3,lines(node.name,node.textWidth))*text)+(node.says&&!low?text:0);
  }
  const tallest = Math.max(...block.open.map(node=>node.textHeight));
  const room = node => low ? 45 : beside ? Math.max(44,node.textHeight+14) : (deepest?tallest:node.textHeight)+(block.solo?54:47);
  const cells = columns.map(column=>column.map(node=>({node,height:room(node),anchor:beside?room(node)/2:dot,index:block.open.indexOf(node)})));
  block.links = [];
  for (const node of block.open) for (const blocker of node.before) {
    if (blocker.block!==block) continue;
    const link = {from:blocker,to:node,via:[]};
    for (let column = blocker.depth+1; column<node.depth; column++) {
      const cell = {link,height:lane,anchor:lane/2,index:block.open.indexOf(node)};
      cells[column].push(cell);link.via.push(cell);
    }
    block.links.push(link);
  }
  const total = column => column.reduce((sum,cell)=>sum+cell.height,0);
  const tall = Math.max(...cells.map(total));
  const order = cell => Object.keys(DOTS).indexOf(cell.node.kind);
  cells.forEach((column,depth)=>{
    if (!depth) {
      column.sort((a,b)=>order(a)-order(b)||a.index-b.index);
      let top = (tall-total(column))/2;
      for (const cell of column) {cell.top = top;top += cell.height;}
    } else {
      // Beside what it waits for, then moved only as far as its neighbours need.
      const y = cell => cell.top+cell.anchor, cellOf = node => cells[node.depth].find(cell=>cell.node===node);
      for (const cell of column) {
        const sources = cell.link ? [cell.link.via[depth-cell.link.from.depth-2]??cellOf(cell.link.from)]
          : block.links.filter(link=>link.to===cell.node&&link.from.depth<depth).map(link=>link.via.at(-1)??cellOf(link.from));
        cell.wanted = sources.length ? sources.reduce((sum,source)=>sum+y(source),0)/sources.length : tall/2;
      }
      column.sort((a,b)=>a.wanted-b.wanted||a.index-b.index);
      let end = 0;
      for (const cell of column) {cell.top = Math.max(end,cell.wanted-cell.anchor);end = cell.top+cell.height;}
      end = tall;
      for (const cell of [...column].reverse()) {cell.top = Math.min(cell.top,end-cell.height);end = cell.top;}
    }
    for (const cell of column) {
      cell.x = first+step*depth;cell.y = head+cell.top+cell.anchor;
      if (cell.node) cell.node.y = cell.y;
    }
  });
  block.width = width;
  block.height = head+tall+(block.solo?0:4);
  block.startY = columns[0].reduce((sum,node)=>sum+node.y,0)/columns[0].length;
}

/**
 * Places the whole graph for a stage of the given size: the block width and number of columns that show the project largest, so
 * unrelated requests fill the screen side by side and never stack into a tower. `scale` says how far to zoom to see all of it.
 * Names never get smaller than reading size, so a graph seen from afar has taller heads (`lead`) and lines.
 */
export function graphLayout(graph, {width,height,narrow,low,whole}, measure=text=>text.length*6.7) {
  const {blocks,lines} = graph, margin = narrow ? 16 : low ? 8 : 22, clear = narrow ? FAR_GAP : 0;
  const deepest = Math.max(0,...blocks.flatMap(block=>block.open.map(node=>node.depth)));
  const shape = size => {for (const block of blocks) shapeBlock(block,size,!deepest,measure,narrow,low);};
  const least = Math.max(GRAPH.width,narrow?118+94*deepest:154+104*deepest);
  let best;
  for (const factor of narrow ? [1] : blocks.length ? [1,1.15,1.35,1.6,1.9,2.2,2.5] : [1.9]) {
    const size = Math.round(least*factor);
    shape(size);
    for (let count = 1; count<=between(1,blocks.length,narrow&&!whole?1:5); count++) {
      // On a phone the gap between requests stays clear from afar.
      const room = width-2*margin, fits = Math.min(room/(count*(size+GRAPH.gap)-GRAPH.gap),(room-(count-1)*clear)/count/size,narrow?1.1:1.2);
      // A request stays wide enough to read its name; what no longer fits at that size is scrolled to.
      // A phone always fills its width and scrolls down: smaller requests were too cramped to read or to tap.
      const readable = narrow ? fits : Math.min(fits,LEAST_WIDE/size);
      let scale = fits, found;
      for (let pass = 0; pass<3; pass++) {
        const lead = Math.max(0,(twoLines(size*scale,narrow)?narrow?56:52:36)/scale-GRAPH.head), line = Math.max(GRAPH.line,(narrow?36:30)/scale), gap = Math.max(GRAPH.gap,clear/scale);
        const tall = Array(count).fill(0), at = blocks.map(block=>{
          const column = tall.indexOf(Math.min(...tall)), y = tall[column];
          tall[column] += block.height+lead+gap;
          return [column*(size+gap),y];
        });
        const top = Math.max(...tall), down = top+(lines.length?lines.length*(line+gap):0)-gap;
        scale = between(whole ? 0 : low ? Math.min(fits,LEAST_LOW/size) : readable,(height-(low ? 2 : 1)*margin)/down,fits);
        found = {size,at,lead,line,gap,width:count*(size+gap)-gap,height:down,top,scale};
      }
      // Among equals, the one that fills the width. An upright phone has one column at reading size, however long that gets; its Fit view (`whole`) has as many as show the project largest (#1234).
      const value = scale*(1+found.width/width*.12);
      if (!best||value>best.value*1.005) best = {...found,value};
    }
  }
  shape(best.size);
  blocks.forEach((block,index)=>{
    [block.x,block.y] = best.at[index];
    const y = block.y+best.lead;
    block.height += best.lead;
    block.startX = block.x+GRAPH.start;block.startY += y;
    for (const node of block.open) {node.x += block.x;node.y += y;}
    for (const link of block.links) link.via = link.via.map(cell=>[cell.x+block.x,cell.y+y]);
  });
  lines.forEach((item,index)=>Object.assign(item,{x:0,y:best.top+index*(best.line+best.gap),width:best.width,height:best.line}));
  // Links between requests are drawn over the blocks; those to a ticket that only a line holds have no second end.
  const distant = blocks.flatMap(block=>block.open.flatMap(to=>to.before.filter(from=>from.block&&from.block!==block).map(from=>({from,to,via:[],far:true}))));
  const wide = (width-2*margin)/best.width, all = best.scale;
  return {width:best.width,height:best.height,lead:best.lead,margin,links:[...blocks.flatMap(block=>block.links),...distant],
    // A phone on its side shows the whole project: as long as its requests stay readable (#1234).
    // A project that nearly fits opens at reading size; a big one opens as a whole.
    scale:{all,min:Math.min(all,narrow&&!whole?.5:.9),home:narrow ? whole ? all : Math.max(all,READS) : low ? all : all>=.58 ? Math.max(all,Math.min(.9,wide)) : all>wide*.92 ? all : Math.min(wide,Math.max(.3,all*1.2))}};
}
