// The Orchestrator's first-line handling of a stopped ticket: one bounded turn returns a structured decision; the
// runtime validates it, an independent reviewer on the Verifier's model checks a ruling against the brief, and only a
// cleared, conservative decision is applied without the owner. Pure; the workflow runs the turns.

export type TriageStop = 'replan'|'decision'|'recheck'|'repairs-spent';
export type Autonomy = 'ask'|'conservative';
export interface TriageContext {
  stop:TriageStop; reason:string; brief:{outcome:string;acceptance:string[]};
  /** The ticket's findings ledger as both roles read it. */
  ledger:string; verdicts:string[]; checkTail?:string;
  /** The project's architecture document, ADRs and house rules, bounded. */
  architecture?:string;
  recurringClass?:string; autonomy:Autonomy;
  /** Orchestrator decisions already made on this ticket, across its reruns. */
  rulings:number;
}
/** What a ruling changes, stated by the Orchestrator and checked by the runtime and the reviewer. */
export interface RulingImpact {
  /** Inputs or behaviours accepted before and refused after. */
  nowRejected:string[];
  /** Inputs or behaviours newly accepted; must be empty for an automatic ruling. */
  nowAccepted:string[];
  /** Brief acceptance lines it reinterprets, verbatim; must be empty for an automatic ruling. */
  acceptanceLinesTouched:string[];
  /** Invariants it touches; must be empty for an automatic ruling. */
  invariantsTouched:string[];
  /** What the Verifier stops or starts judging. */
  verifierScope:string;
}
export interface Ruling extends RulingImpact {kind:'rule'; title:string; mechanism:string; rule:string; readingPoint:string; test:string; verifier:string; narrows:string;
  conservative:boolean; amendsAcceptance?:number[]}
export interface Split {kind:'split'|'narrow'; title:string; acceptance:string[]; remainder:{outcome:string;acceptance:string[]}; separable:string}
/** One answer to an owner question. `decision` makes the answer a recorded decision (a ruling or split by the owner); `revoke` withdraws one. */
export interface Suggestion {id:string; label:string; consequence:string; recommended?:true; why?:string; amendment:string;
  decision?:{kind:'rule';ruling:Ruling}|{kind:'split'|'narrow';split:Split}; revoke?:string}
export interface AskOwner {kind:'ask-owner'; question:string; suggestions:Suggestion[]; why:string}
export type TriageDecision = {kind:'recheck';why:string}|Ruling|Split|AskOwner|{kind:'invalid';finding:string};
/** The reviewer's answer on a ruling, after the runtime checked its citations and cases. */
export interface RulingReview {verdict:'no-conflict'|'conflict'|'unsure'|'unavailable'; cleared:boolean; objection?:string;
  /** Requirement lines the ruling contradicts. */
  conflicts:{line:string;why:string}[]; citations:string[];
  /** Earlier findings the ruling reverses: shown to the owner, not a conflict. */
  overrules:{finding:string;why:string}[];
  settles?:'yes'|'does-not-settle'}
/** A decision on a ticket, kept with its ledger across reruns; Override revokes it by id. */
export interface DecisionRecord {id:string; kind:'rule'|'split'|'narrow'; title:string; text:string; by:'orchestrator'|'owner'; at:string;
  status:'active'|'revoked'; settles?:string; impact?:RulingImpact; review?:RulingReview; revokedAt?:string;
  remainder?:{outcome:string;acceptance:string[];url?:string;local?:true;pending?:true}; commented?:true}

/** At most this many Orchestrator decisions per ticket, across reruns; then the owner is asked. */
export const MAX_ORCHESTRATOR_RULINGS = 2;

const clip = (text:string, length:number) => text.replace(/\s+/g,' ').trim().slice(0,length);
const text = (value:unknown, length=600) => typeof value==='string' && value.trim() ? clip(value,length) : undefined;
const lines = (value:unknown) => Array.isArray(value) ? value.flatMap(item=>text(item,500) ?? []) : [];
const normal = (line:string) => line.replace(/\s+/g,' ').trim().toLowerCase();

export function triagePrompt(context:TriageContext):string {
  return [
    'You are the Orchestrator. A ticket stopped; settle it before the owner has to. Decide from the evidence below; change no files.',
    'Return one JSON object with "decision" set to exactly one of:',
    '- "recheck" {why}: only for a check failure that is environmental.',
    '- "rule" {title, mechanism, rule, readingPoint, test, verifier, narrows, conservative, nowRejected, nowAccepted, acceptanceLinesTouched,',
    '  invariantsTouched, verifierScope}: settles the repeated class. Allowed only when conservative: it narrows accepted input or behaviour in',
    '  the direction the architecture and ADRs already chose, weakens no invariant, check or acceptance criterion, and changes no public contract.',
    '  rule: the rule in a few lines; readingPoint: the one function or boundary that alone reads this input; test: a generated test through the',
    '  real entry point; verifier: how the Verifier judges this class from now on; narrows: what it narrows and which ADR or invariant chose that.',
    '  nowRejected: what was accepted before and is refused after; nowAccepted: what is newly accepted ([] if conservative);',
    '  acceptanceLinesTouched: acceptance lines it reinterprets, verbatim ([] if conservative); invariantsTouched ([] if conservative);',
    '  verifierScope: what the Verifier stops or starts judging. An independent reviewer checks the ruling against the brief before it applies.',
    '- "split" or "narrow" {title, acceptance, remainder:{outcome, acceptance}, separable}: this ticket keeps `acceptance`, the remainder becomes a',
    '  new ticket; only when the remainder is separable (say why). Every current acceptance line stays in one of the two.',
    '- "ask-owner" {question, suggestions:[{label, consequence, recommended, why, amendment}]}: exactly one question, 2 to 4 concrete answers,',
    '  one recommended with why; amendment is the exact text applied when the owner picks it.',
    'Prefer "rule" when the class exists because an input format, state model or boundary was never decided.',
    '',
    ...material(context),
    `Stop: ${context.stop}. ${clip(context.reason,600)}`,
    'Last verdicts:', ...context.verdicts.slice(-5).map(line=>'- '+clip(line,600)),
    ...(context.checkTail?['Check output tail:',context.checkTail.slice(-2000)]:[]),
  ].join('\n');
}

/** The brief, ledger and architecture both turns read. */
function material(context:TriageContext):string[] {
  return [
    ...(context.recurringClass?[`Repeated class: ${context.recurringClass}`]:[]),
    `Outcome: ${clip(context.brief.outcome,800)}`,
    'Acceptance:', ...context.brief.acceptance.map((line,index)=>`${index}. ${clip(line,400)}`),
    'Findings ledger:', clip(context.ledger,6000),
    ...(context.architecture?['Architecture and ADRs:',context.architecture.slice(0,8000)]:[]),
  ];
}

/** The Orchestrator's JSON as a decision, or why it is unusable. */
export function parseTriageDecision(raw:unknown):TriageDecision {
  const value = raw && typeof raw==='object' && !Array.isArray(raw) ? raw as Record<string,unknown> : undefined;
  const invalid = (finding:string):TriageDecision => ({kind:'invalid',finding});
  if (!value) return invalid('The Orchestrator returned no decision object');
  const kind = value.decision;
  if (kind==='recheck') return {kind:'recheck',why:text(value.why) ?? 'environmental'};
  if (kind==='rule') {
    const fields = ['title','mechanism','rule','readingPoint','test','verifier','narrows','verifierScope'] as const;
    const read = Object.fromEntries(fields.map(field=>[field,text(value[field],field==='title'||field==='mechanism'?160:900)]));
    const missing = fields.filter(field=>!read[field]);
    if (missing.length) return invalid(`The ruling lacks ${missing.join(', ')}`);
    const impact = ['nowRejected','nowAccepted','acceptanceLinesTouched','invariantsTouched'] as const;
    if (impact.some(field=>!Array.isArray(value[field]))) return invalid('The ruling lacks its impact statement (nowRejected, nowAccepted, acceptanceLinesTouched, invariantsTouched)');
    const amends = Array.isArray(value.amendsAcceptance) ? value.amendsAcceptance.filter(Number.isSafeInteger) as number[] : [];
    return {kind:'rule',...read as Record<typeof fields[number],string>,conservative:value.conservative===true,
      ...Object.fromEntries(impact.map(field=>[field,lines(value[field])])) as Record<typeof impact[number],string[]>,
      ...(amends.length?{amendsAcceptance:amends}:{})};
  }
  if (kind==='split' || kind==='narrow') {
    const remainder = value.remainder as Record<string,unknown>|undefined;
    const title = text(value.title,160), separable = text(value.separable), acceptance = lines(value.acceptance);
    const outcome = text(remainder?.outcome,800), rest = lines(remainder?.acceptance);
    if (!title || !separable || !acceptance.length || !outcome || !rest.length) return invalid('The split needs a title, kept acceptance, a remainder with its own acceptance and why it is separable');
    return {kind,title,acceptance,remainder:{outcome,acceptance:rest},separable};
  }
  if (kind==='ask-owner') {
    const question = text(value.question,400);
    const suggestions = (Array.isArray(value.suggestions) ? value.suggestions : []).slice(0,4).flatMap(item=>{
      const entry = item as Record<string,unknown>, label = text(entry?.label,60), consequence = text(entry?.consequence,200), amendment = text(entry?.amendment,2000);
      return label && consequence && amendment ? [{id:'',label,consequence,amendment,...(entry.recommended===true?{recommended:true as const}:{}),...(text(entry.why,200)?{why:text(entry.why,200)!}:{})}] : [];
    });
    if (!question || suggestions.length<2) return invalid('The owner question needs 2 to 4 concrete answers');
    return {kind:'ask-owner',question,suggestions:answers(suggestions),why:'The Orchestrator asks the owner.'};
  }
  return invalid('The decision is not recheck, rule, split, narrow or ask-owner');
}

/** Exactly one recommended answer, and stable ids the owner's tap names. */
export const answers = (suggestions:Suggestion[]):Suggestion[] => {
  const chosen = Math.max(0,suggestions.findIndex(item=>item.recommended));
  return suggestions.map(({recommended:_,...item},index)=>({...item,id:`A${index+1}`,...(index===chosen?{recommended:true as const}:{})}));
};

// Removing or relaxing a criterion, invariant, check or test; or widening what is accepted. A negated verb ("remove no check",
// "do not skip") preserves the requirement.
const WEAKENING = /(?<!\b(?:not|never|no|without)\s+)\b(drop|remov|delet|waiv|relax|loosen|weaken|skip|disabl|ignor|exempt|lower|reduc)\w*\b(?!\s+(?:no|none|nothing)\b)[^.]{0,80}\b(acceptance|criteri|invariant|check|test|requirement|validation|guard|AC ?\d+|I\d+\b)|\b(no longer|need not|not (be )?required|optional|best[- ]effort|lenient|also accept|accept (any|all|more))\b/i;

/** Why the runtime cannot confirm the decision as non-weakening, or undefined when it can. */
export function weakening(decision:Ruling|Split, brief:TriageContext['brief']):string|undefined {
  if (decision.kind==='rule') {
    if (!decision.conservative) return 'the Orchestrator marked the ruling non-conservative';
    if (decision.amendsAcceptance?.length) return `the ruling changes acceptance line ${decision.amendsAcceptance.join(', ')}`;
    if (decision.nowAccepted.length) return `the ruling newly accepts ${clip(decision.nowAccepted.join('; '),120)}`;
    if (decision.acceptanceLinesTouched.length) return `the ruling reinterprets the acceptance line "${clip(decision.acceptanceLinesTouched[0]!,120)}"`;
    if (decision.invariantsTouched.length) return `the ruling touches ${clip(decision.invariantsTouched.join('; '),120)}`;
    // verifierScope says by design what the Verifier stops judging: that is the independent reviewer's question, not a text match.
    const said = [decision.rule,decision.verifier,decision.narrows,decision.readingPoint,decision.test].join(' ');
    const match = WEAKENING.exec(said);
    if (match) return `the ruling would weaken a requirement ("${clip(match[0],80)}")`;
    return;
  }
  const kept = new Set([...decision.acceptance,...decision.remainder.acceptance].map(normal));
  const lost = brief.acceptance.filter(line=>!kept.has(normal(line)));
  if (lost.length) return `the split keeps neither part of "${clip(lost[0]!,120)}"`;
}

/** One owner question whose recommended answer is the Orchestrator's proposal, carrying it as the decision to record. */
export function askAbout(decision:Ruling|Split, context:TriageContext, problem:string, recommend=true):AskOwner {
  const proposal:Suggestion = decision.kind==='rule'
    ? {id:'',label:'Apply the ruling',consequence:clip(decision.rule,200),amendment:rulingAmendment(decision,context.rulings+1,'owner'),decision:{kind:'rule',ruling:decision}}
    : {id:'',label:decision.kind==='split'?'Split as proposed':'Narrow as proposed',consequence:`Remainder becomes a ticket: ${clip(decision.remainder.outcome,160)}`,
      amendment:splitAmendment(decision,'owner'),decision:{kind:decision.kind,split:decision}};
  return {kind:'ask-owner',why:problem,
    question:`${decision.title}: ${decision.kind==='rule'?`settle "${decision.mechanism}" this way`:`${decision.kind} this ticket`}?`,
    suggestions:answers([{...proposal,...(recommend?{recommended:true as const}:{}),why:`The Orchestrator proposes it; it was not applied because ${problem}.`},
      {id:'',label:'Keep the acceptance',...(recommend?{}:{recommended:true as const}),consequence:'Repair continues under the current acceptance; the class may stop the ticket again.',
        amendment:'Owner: keep the acceptance as written. Repair the class once, through one reading point, with a generated test through the real entry point.'}])};
}

/**
 * The decision the runtime may apply: a conservative ruling or a split within the bound and autonomy; otherwise one owner
 * question whose recommended answer is the Orchestrator's proposal. A ruling still needs the reviewer (`reviewedRuling`).
 */
export function settleTriage(decision:TriageDecision, context:TriageContext):TriageDecision {
  if (decision.kind==='invalid' || decision.kind==='ask-owner') return decision;
  if (decision.kind==='recheck') return context.stop==='recheck' ? decision : {kind:'invalid',finding:'A re-check settles only a check failure'};
  const problem = weakening(decision,context.brief)
    ?? (context.rulings>=MAX_ORCHESTRATOR_RULINGS ? `the Orchestrator already settled ${context.rulings} points of this ticket` : undefined)
    ?? (context.autonomy==='ask' ? 'the project asks the owner before the Orchestrator settles anything' : undefined);
  return problem ? askAbout(decision,context,problem) : decision;
}

/** What the independent reviewer is asked about a proposed ruling: requirements first, the findings only as evidence. */
export function rulingReviewPrompt(context:TriageContext, ruling:Ruling):string {
  return [
    'You review a ruling the Orchestrator proposes to settle a repeated class of findings on a ticket. Change no files.',
    'Judge the ruling against REQUIREMENTS only: the outcome, the acceptance lines, the architecture invariants, ADR decisions and required checks.',
    'Earlier findings and verdicts are evidence of the problem, not requirements: settling a class may overrule what an earlier finding asked for.',
    '1. Conflict: does any requirement require something the ruling would refuse, exempt from judgement or leave unproven? Each conflict cites its',
    '   source (acceptance, invariant, adr or check) and the requirement line verbatim. A finding that the ruling reverses goes under overrules instead.',
    '2. Settles: does the ruling settle every ledger entry of the class, each decided how? Answer "does-not-settle" when it leaves the mechanism',
    '   lenient or open-ended: a grammar with unbounded corners, no single reading point, or no generated test through the real entry point.',
    'Return one JSON object: {"verdict":"no-conflict"|"conflict"|"unsure","conflicts":[{"source":"acceptance|invariant|adr|check","line":"verbatim","why":"..."}],',
    '"overrules":[{"finding":"F7","why":"..."}],"settles":"yes"|"does-not-settle","cases":[{"finding":"F1","decided":"how the ruling decides it"}],',
    '"citations":["verbatim requirement lines you checked the ruling against"]}. Answer "unsure" rather than guess.',
    '',
    'Requirements:',
    `Outcome: ${clip(context.brief.outcome,800)}`,
    ...context.brief.acceptance.map(line=>`- acceptance: ${clip(line,400)}`),
    ...(context.architecture?['Architecture invariants, ADRs and checks:',context.architecture.slice(0,8000)]:[]),
    '',
    'Evidence of the problem, not requirements:',
    ...(context.recurringClass?[`Repeated class: ${context.recurringClass}`]:[]),
    'Findings ledger:', clip(context.ledger,6000),
    '',
    'Proposed ruling:',
    JSON.stringify({title:ruling.title,mechanism:ruling.mechanism,rule:ruling.rule,readingPoint:ruling.readingPoint,test:ruling.test,verifier:ruling.verifier,
      nowRejected:ruling.nowRejected,nowAccepted:ruling.nowAccepted,acceptanceLinesTouched:ruling.acceptanceLinesTouched,
      invariantsTouched:ruling.invariantsTouched,verifierScope:ruling.verifierScope}),
  ].join('\n');
}

/** The class's findings in the ledger view the reviewer must account for. */
function classFindings(context:TriageContext):string[] {
  if (!context.recurringClass) return [];
  try {
    const view = JSON.parse(context.ledger) as {entries?:{id?:string;class?:string;status?:string}[]};
    return (view.entries??[]).filter(entry=>entry.class && normal(entry.class)===normal(context.recurringClass!) &&
      entry.status!=='settled-by-owner' && entry.status!=='settled-by-orchestrator' && typeof entry.id==='string').map(entry=>entry.id!);
  } catch {return [];}
}

const REQUIREMENT_SOURCES = new Set(['acceptance','invariant','adr','check','outcome']);
// The list number and quotes the prompt puts around a line are not part of it.
const unquoted = (line:string) => line.replace(/^\d+\.\s+/,'').replace(/^-\s*acceptance:\s*/i,'').replace(/^["\u201c\u2018']+|["\u201d\u2019']+$/g,'');

/**
 * The reviewer's JSON as checked by the runtime. A conflict counts only when it cites a requirement (source and a verbatim
 * line of the outcome, acceptance, invariants, ADRs or checks); one citing an earlier finding is listed under `overrules`.
 * Cleared only on no requirement conflict, an explicit `settles: yes` deciding every ledger entry of the class, verbatim
 * citations, and a reviewer on another model family than the triage (`independent`).
 */
export function judgeRulingReview(raw:unknown, context:TriageContext, {independent=true}:{independent?:boolean}={}):RulingReview {
  const value = raw && typeof raw==='object' && !Array.isArray(raw) ? raw as Record<string,unknown> : undefined;
  if (!value) return {verdict:'unavailable',cleared:false,objection:'the reviewer was unavailable or returned no answer',conflicts:[],citations:[],overrules:[]};
  const verdict = value.verdict==='no-conflict'||value.verdict==='conflict'||value.verdict==='unsure' ? value.verdict : 'unsure';
  const requirements = normal([context.brief.outcome,...context.brief.acceptance,context.architecture??''].join('\n'));
  const stated = (Array.isArray(value.conflicts)?value.conflicts:[]).flatMap(item=>{
    const entry = item as Record<string,unknown>, line = text(entry?.line,500), why = text(entry?.why,500), source = text(entry?.source,20)?.toLowerCase();
    return line||why ? [{line:unquoted(line??''),why:why??'',source}] : [];
  });
  const conflicts = stated.filter(item=>REQUIREMENT_SOURCES.has(item.source??'')&&item.line&&requirements.includes(normal(item.line))).map(({line,why})=>({line,why}));
  const finding = (line:string) => /\b(F\d+)\b/.exec(line)?.[1];
  const overrules = [...stated.filter(item=>!REQUIREMENT_SOURCES.has(item.source??'')&&finding(item.line)).map(item=>({finding:finding(item.line)!,why:item.why})),
    ...(Array.isArray(value.overrules)?value.overrules:[]).flatMap(item=>{
      const entry = item as Record<string,unknown>, id = text(entry?.finding,20);
      return id ? [{finding:id,why:text(entry?.why,500)??''}] : [];
    })];
  const citations = lines(value.citations).map(unquoted);
  const invented = citations.filter(line=>!requirements.includes(normal(line)));
  const decided = new Set((Array.isArray(value.cases)?value.cases:[]).flatMap(item=>{
    const entry = item as Record<string,unknown>;
    return (entry?.decided===true||typeof entry?.decided==='string'&&entry.decided.trim()) && typeof entry.finding==='string' ? [entry.finding] : [];
  }));
  const undecided = classFindings(context).filter(id=>!decided.has(id));
  const settles = value.settles==='yes' ? 'yes' as const : value.settles==='does-not-settle' ? 'does-not-settle' as const : undefined;
  const objection = conflicts.length ? `the reviewer found a requirement conflict: ${conflicts.map(item=>`"${clip(item.line,160)}": ${item.why}`).join('; ')}`
    : verdict==='unsure' ? 'the reviewer was unsure'
    : settles==='does-not-settle' ? `the reviewer says the ruling does not settle the class${text(value.why)?`: ${text(value.why)}`:''}`
    : settles!=='yes' ? 'the reviewer did not confirm that the ruling settles the class'
    : !citations.length ? 'the reviewer cited no requirement it checked'
    : invented.length ? `the reviewer cited "${clip(invented[0]!,120)}", which is not a requirement of the brief or the ADRs`
    : undecided.length ? `the reviewer did not say how the ruling decides ${undecided.join(', ')}`
    : !independent ? 'the ruling review runs on the same model family as the triage, so it is not independent; configure triage and rulingReview on different model families for automatic rulings' : undefined;
  return {verdict:conflicts.length?'conflict':verdict==='conflict'?'no-conflict':verdict,cleared:!objection,...(objection?{objection}:{}),
    conflicts,citations,overrules,...(settles?{settles}:{})};
}

/**
 * A ruling the reviewer cleared applies; otherwise the owner gets it with the objection shown: as the recommended answer,
 * unless it does not settle the class, when it is only an option.
 */
export function reviewedRuling(ruling:Ruling, review:RulingReview, context:TriageContext):Ruling|AskOwner {
  return review.cleared ? ruling : askAbout(ruling,context,review.objection??'the reviewer did not clear it',review.settles!=='does-not-settle');
}

/** The amendment text of a ruling: who settled it, the rule, its impact, its one reading point, its proof and how the Verifier judges the class. */
export function rulingAmendment(ruling:Ruling, number:number, by:'orchestrator'|'owner'='orchestrator'):string {
  return [
    `${by==='orchestrator'?'Settled by Orchestrator (conservative)':'Settled by the owner'}, ruling ${number} for "${ruling.mechanism}": ${ruling.title}.`,
    `Rule: ${ruling.rule}`,
    ...(ruling.nowRejected.length?[`Now refused: ${ruling.nowRejected.join('; ')}.`]:[]),
    `Reading point: ${ruling.readingPoint} Nothing else reads this input.`,
    `Proof: ${ruling.test} Keep the reported cases as named examples; the test goes through the real entry point and is RED on the pre-fix commit.`,
    `Record the rule in one sentence in the project's ADR for this boundary, in the candidate.`,
    `Verifier: ${ruling.verifier} Judge this class by the rule; a case outside it is a finding against the generator or the rule, reported once.`,
    `The Verifier now judges: ${ruling.verifierScope}`,
    `This narrows ${ruling.narrows}; no invariant, check or acceptance criterion is weakened.`,
  ].join('\n');
}

export function splitAmendment(split:Split, by:'orchestrator'|'owner'='orchestrator', remainder?:string):string {
  return [
    `${by==='orchestrator'?'Settled by Orchestrator (conservative)':'Settled by the owner'}: ${split.kind} this ticket to "${split.title}".`,
    'This ticket\'s acceptance is now:', ...split.acceptance.map(line=>'- '+line),
    `The remainder is a separate ticket ("${split.remainder.outcome}"${remainder?`, ${remainder}`:''}) with its own acceptance; do not implement it here. Separable because: ${split.separable}`,
  ].join('\n');
}
