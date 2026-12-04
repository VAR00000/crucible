// The Orchestrator proposes a decision for a stopped ticket. The runtime validates it and asks an independent reviewer
// to check a proposed rule against the captured requirements before it can apply automatically.

export type TriageStop = 'replan'|'decision'|'recheck'|'repairs-spent';
export type Autonomy = 'ask'|'conservative';
export interface TriageSettings {autoApply?:boolean}
export interface TriageAutoApplyDecision {wouldApply:boolean;reason:string}

export function parseTriageSettings(value:unknown):TriageSettings {
  const settings=value as Record<string,unknown>;
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||Object.keys(settings).some(key=>key!=='autoApply')||
    settings.autoApply!==undefined&&typeof settings.autoApply!=='boolean')throw Error('triage.autoApply must be a boolean');
  return {autoApply:settings.autoApply as boolean|undefined};
}

export interface TriageContext {
  stop:TriageStop; reason:string; brief:{outcome:string;acceptance:string[]};
  /** The ticket's findings ledger as both roles read it. */
  ledger:string; verdicts:string[]; checkTail?:string;
  checkSetup?:true;
  /** The project's architecture document, ADRs and house rules, bounded. */
  architecture?:string;
  recurringClass?:string; autonomy:Autonomy;
  /** Orchestrator decisions already made on this ticket, across its reruns. */
  rulings:number;
  bounded?:true;
  autoApply?:boolean;
  afterRuling?:true;
  priorRules?:string[];
  contradiction?:{decision:string;cites:string;finding:string};
  previousError?:string;
  previousAnswer?:string;
  requirements?:{source:string;text:string}[];
}
/** What a ruling changes, stated by the Orchestrator and checked by the runtime and the reviewer. */
export interface RulingImpact {
  /** Inputs or behaviours accepted before and refused after. */
  nowRejected:string[];
  /** Inputs or behaviours newly accepted; must be empty for an automatic ruling. */
  nowAccepted:string[];
  /** Acceptance lines and invariants the proposal clarifies or makes stricter, verbatim. */
  acceptanceLinesTouched:string[];
  invariantsTouched:string[];
  /** What the Verifier stops or starts judging. */
  verifierScope:string;
  changesPublicBehavior?:boolean;
}
export interface RuleScope {forms?:string[];test?:{domain:string;predicate:string};outOfScope:string;risk:'ordinary'|'security'|'robustness';residualRisk?:string}
export interface Ruling extends RulingImpact {kind:'rule'; title:string; mechanism:string; rule:string; readingPoint:string; test:string; verifier:string; narrows:string;
  conservative:boolean; amendsAcceptance?:number[];scope?:RuleScope;scopeDecision?:true;problemSummary?:string;proposalSummary?:string}
export interface Split {kind:'split'|'narrow'; title:string; acceptance:string[]; remainder:{outcome:string;acceptance:string[]}; separable:string}
/** One answer to an owner question. `decision` makes the answer a recorded decision (a ruling or split by the owner); `revoke` withdraws one. */
export interface Suggestion {id:string; label:string; consequence:string; recommended?:true; why?:string; amendment:string;
  decision?:{kind:'rule';ruling:Ruling}|{kind:'split'|'narrow';split:Split}; revoke?:string}
export interface OwnerRuleCard {summary:[string,string,string];fullRule:string;why:string}
export interface AskOwner {kind:'ask-owner'; question:string; suggestions:Suggestion[]; why:string;ruleCard?:OwnerRuleCard}
export type TriageDecision = {kind:'recheck';why:string}|Ruling|Split|AskOwner|{kind:'invalid';finding:string;previousAnswer?:string};
/** The reviewer's answer on a ruling, after the runtime checked its citations and cases. */
export interface RulingReview {verdict:'no-conflict'|'conflict'|'unsure'|'unavailable'; cleared:boolean; objection?:string;
  permitsForbidden?:'yes'|'no'; bounded?:'yes'|'no'; widensPriorScope?:'yes'|'no';
  models?:{proposer?:string;reviewer?:string};
  /** Requirement lines the ruling contradicts. */
  conflicts:{line:string;why:string}[]; citations:string[];
  /** Earlier findings the ruling reverses: shown to the owner, not a conflict. */
  overrules:{finding:string;why:string}[];
  settles?:'yes'|'does-not-settle'}
/** A decision on a ticket, kept with its ledger across reruns; Override revokes it by id. */
export interface DecisionRecord {id:string; kind:'rule'|'split'|'narrow'; title:string; text:string; by:'orchestrator'|'owner'; at:string;
  status:'active'|'revoked'; settles?:string; impact?:RulingImpact; scope?:RuleScope; review?:RulingReview; revokedAt?:string;
  remainder?:{outcome:string;acceptance:string[];url?:string;local?:true;pending?:true}; commented?:true}

/** At most this many Orchestrator decisions per ticket, across reruns; then the owner is asked. */
export const MAX_ORCHESTRATOR_RULINGS = 2;

const clip = (text:string, length:number) => text.replace(/\s+/g,' ').trim().slice(0,length);
const text = (value:unknown, length=600) => typeof value==='string' && value.trim() ? clip(value,length) : undefined;
const normal = (line:string) => line.replace(/\s+/g,' ').trim().toLowerCase();
const wholeLines = (value:unknown) => Array.isArray(value)?value.filter((item):item is string=>typeof item==='string'&&!!item.trim()).map(item=>item.trim()):[];
const legacyLines = (value:unknown) => Array.isArray(value)?value.flatMap(item=>text(item,500)??[]):[];

export function triagePrompt(context:TriageContext):string {
  return [
    'You are the Orchestrator. A ticket stopped; settle it before the owner has to. Decide from the evidence below; change no files.',
    'Return one JSON object with "decision" set to exactly one of:',
    '- "recheck" {why}: only for a check failure that is environmental.',
    '- "rule" {title, mechanism, rule, readingPoint, test, verifier, narrows, conservative, nowRejected, nowAccepted, acceptanceLinesTouched,',
    ...(context.bounded?['  invariantsTouched, verifierScope}: settles the class. Only conservative rules can apply automatically. They preserve all obligations and the public contract.']
      :['  invariantsTouched, verifierScope}: settles the repeated class. Allowed only when conservative: it narrows accepted input or behaviour in',
        '  the direction the architecture and ADRs already chose, weakens no invariant, check or acceptance criterion, and changes no public contract.']),
    context.bounded?'  rule: the rule in a few lines; readingPoint: where the shared rule is used; test: a generated test through the'
      :'  rule: the rule in a few lines; readingPoint: the one function or boundary that alone reads this input; test: a generated test through the',
    '  real entry point; verifier: how the Verifier judges this class from now on; narrows: what it narrows and which ADR or invariant chose that.',
    '  nowRejected: what was accepted before and is refused after; nowAccepted: what is newly accepted ([] if conservative);',
    context.bounded?'  acceptanceLinesTouched and invariantsTouched: verbatim lines clarified or made stricter. Preserve every obligation.'
      :'  acceptanceLinesTouched: acceptance lines it reinterprets, verbatim ([] if conservative); invariantsTouched ([] if conservative);',
    '  verifierScope: what the Verifier stops or starts judging. An independent reviewer checks the ruling against the brief before it applies.',
    '- "split" or "narrow" {title, acceptance, remainder:{outcome, acceptance}, separable}: this ticket keeps `acceptance`, the remainder becomes a',
    context.bounded?'  new ticket; only when the remainder is separable (say why). Keep every current obligation in at least one of the two.'
      :'  new ticket; only when the remainder is separable (say why). Every current acceptance line stays in one of the two.',
    '- "ask-owner" {question, suggestions:[{label, consequence, recommended, why, amendment}]}: exactly one question, 2 to 4 concrete answers,',
    '  one recommended with why; amendment is the exact text applied when the owner picks it.',
    ...(context.checkSetup?['Use "ask-owner" for missing check prerequisites. Name the failed check and suggest restoring its tool or adding an install step to the project check. Ask the owner to correct the setup before Re-check. Preserve the required checks and acceptance.']:[]),
    'Prefer "rule" when the class exists because an input format, state model or boundary was never decided.',
    ...(context.bounded?[
      'For a rule also return scope:{forms:[],test:{domain,predicate},outOfScope,risk,residualRisk}, changesPublicBehavior (boolean), problemSummary and proposalSummary.',
      'List the complete supported forms in forms, or give a decidable test with its input domain and true/false predicate. State which cases are out of scope and not findings.',
      'Set risk to ordinary, security or robustness. For security and robustness state the accepted residualRisk. Open-ended forms and tests are unbounded.',
      'Set changesPublicBehavior for changes to existing product behavior beyond defining or tightening this gap. State nowRejected and nowAccepted as product effects in plain words.',
      'Write problemSummary and proposalSummary for the owner, one short line each. Describe the repeated problem and concrete proposal in product terms, without internal labels or IDs.',
      'For a split, copy each obligation verbatim into one part. A multi-part acceptance item may be divided between the two. Send any new obligations or permissions to the owner.',
    ]:[]),
    ...(context.afterRuling?['A rule already covers this class. Return a scope decision: keep or narrow supported forms, explicitly exclude the new case if permitted, or split or ask the owner. For a rule set scopeDecision:true. Do not widen the rule.',
      'Earlier decisions:',...(context.priorRules??[])]:[]),
    ...(context.previousError?[`Correct the previous answer and return a complete JSON decision. It was rejected because: ${context.previousError}.`]:[]),
    ...(context.previousAnswer?['Previous answer:',context.previousAnswer]:[]),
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
    ...(context.contradiction?[`The Verifier says decision ${context.contradiction.decision} contradicts "${context.contradiction.cites}": ${context.contradiction.finding}`]:[]),
    `Outcome: ${context.bounded?context.brief.outcome:clip(context.brief.outcome,800)}`,
    'Acceptance:', ...context.brief.acceptance.map((line,index)=>`${index}. ${context.bounded?line:clip(line,400)}`),
    'Findings ledger:', context.bounded?context.ledger:clip(context.ledger,6000),
    ...(context.architecture?['Architecture and ADRs:',context.architecture.slice(0,8000)]:[]),
    ...(context.requirements??[]).map(part=>part.source+':\n'+part.text),
  ];
}

/** The Orchestrator's JSON as a decision, or why it is unusable. */
export function parseTriageDecision(raw:unknown,bounded=true):TriageDecision {
  const value = raw && typeof raw==='object' && !Array.isArray(raw) ? raw as Record<string,unknown> : undefined;
  const invalid = (finding:string):TriageDecision => ({kind:'invalid',finding});
  if (!value) return invalid('The Orchestrator returned no decision object');
  const kind = value.decision;
  if (kind==='recheck') return {kind:'recheck',why:text(value.why) ?? 'environmental'};
  if (kind==='rule') {
    const fields = ['title','mechanism','rule','readingPoint','test','verifier','narrows','verifierScope'] as const;
    const read = Object.fromEntries(fields.map(field=>[field,field==='title'||field==='mechanism'?text(value[field],160)
      :bounded?wholeLines([value[field]])[0]:text(value[field],900)]));
    const missing = fields.filter(field=>!read[field]);
    if (missing.length) return invalid(`The ruling lacks ${missing.join(', ')}`);
    const impact = ['nowRejected','nowAccepted','acceptanceLinesTouched','invariantsTouched'] as const;
    if (impact.some(field=>!Array.isArray(value[field])||bounded&&wholeLines(value[field]).length!==(value[field] as unknown[]).length))
      return invalid('The ruling lacks its impact statement (nowRejected, nowAccepted, acceptanceLinesTouched, invariantsTouched)');
    const rawScope=value.scope as Record<string,unknown>|undefined;
    const forms=wholeLines(rawScope?.forms),outOfScope=text(rawScope?.outOfScope,2000);
    const rawTest=rawScope?.test as Record<string,unknown>|undefined;
    const domain=text(rawTest?.domain,1000),predicate=text(rawTest?.predicate,2000);
    const test=domain&&predicate?{domain,predicate}:undefined;
    const risk=rawScope?.risk,residualRisk=text(rawScope?.residualRisk,2000);
    const scope:RuleScope|undefined=(risk==='ordinary'||risk==='security'||risk==='robustness')&&outOfScope&&
      (rawScope?.forms===undefined||Array.isArray(rawScope.forms)&&rawScope.forms.length===forms.length)
      ?{outOfScope,risk,...(forms.length?{forms}:{}),...(test?{test}:{}),...(residualRisk?{residualRisk}:{})}:undefined;
    const amends = Array.isArray(value.amendsAcceptance) ? value.amendsAcceptance.filter(Number.isSafeInteger) as number[] : [];
    return {kind:'rule',...read as Record<typeof fields[number],string>,conservative:value.conservative===true,
      ...Object.fromEntries(impact.map(field=>[field,(bounded?wholeLines:legacyLines)(value[field])])) as Record<typeof impact[number],string[]>,
      ...(bounded?{...(scope?{scope}:{}),...(value.scopeDecision===true?{scopeDecision:true as const}:{}),
        ...(typeof value.changesPublicBehavior==='boolean'?{changesPublicBehavior:value.changesPublicBehavior}:{}),
        problemSummary:text(value.problemSummary,160),proposalSummary:text(value.proposalSummary,160)}:{}),
      ...(amends.length?{amendsAcceptance:amends}:{})};
  }
  if (kind==='split' || kind==='narrow') {
    const remainder = value.remainder as Record<string,unknown>|undefined;
    const list=bounded?wholeLines:legacyLines;
    const title = text(value.title,160), separable = text(value.separable), acceptance = list(value.acceptance);
    const outcome = text(remainder?.outcome,800), rest = list(remainder?.acceptance);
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

export function unbounded(ruling:Ruling):boolean {
  const {scope}=ruling;
  if(!scope||!(scope.forms?.length||scope.test)||(scope.risk!=='ordinary'&&!scope.residualRisk))return true;
  const open=/\b(?:(?:any|every|all) (?:representation|encoding)s?|all possible|at any magnitude)\b/gi;
  const enumerated=/^\s+(?:(?:in|on|from|of) (?:the |this )?(?:list|listed|enumerated|following)|other than|except)\b/i;
  return [ruling.rule,ruling.verifier,ruling.verifierScope,scope.test?.domain??'',scope.test?.predicate??'',...(scope.forms??[])].some(part=>
    [...part.matchAll(open)].some(match=>!scope.forms?.length||!enumerated.test(part.slice(match.index+match[0].length))));
}

const formatTest=(test:NonNullable<RuleScope['test']>)=>`${test.domain}. Match when ${test.predicate}.`;

// An unquoted word may be a literal or identifier too, so retain its case and Unicode representation.
const requirementLiteral=/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|"(?:\\.|[^"\\])*"|“[^”]*”|‘[^’]*’|(?<![\p{L}\p{N}])'(?:\\.|[^'\\])*'(?![\p{L}\p{N}])|\x00/gu;
function requirementParts(text:string,boundary:RegExp,marker:RegExp,ending:RegExp,markdown=false):string[] {
  const literals:string[]=[];
  // Hide literal text while removing surrounding formatting and finding clause boundaries.
  let prose=text.replace(requirementLiteral,literal=>`\0${literals.push(literal)-1}\0`);
  if(markdown)prose=prose.replace(/^([ \t]*(?:(?:[-*+]|\d+[.)]|#+)[ \t]+)?)\*\*([^*\r\n]+)\*\*(?=[\s.!?;]|$)/gm,'$1$2');
  return prose.split(boundary).map(line=>line.trim().replace(marker,'').replace(/\s+/g,' ').trimEnd().replace(ending,'')
    .replace(/\x00(\d+)\x00/g,(_,index)=>literals[Number(index)]!)).filter(Boolean);
}

const obligationMarker=/^\s*(?:[-*+]\s+|\d+[.)]\s+)/;
const obligations=(line:string)=>requirementParts(line,/;\s+|\r?\n(?=\s*(?:[-*+]\s+|\d+[.)]\s+))/,obligationMarker,/[.;]$/);

// Pre-patch workflows retain the original guard and split semantics.
const legacyWeakening = /(?<!\b(?:not|never|no|without)\s+)\b(drop|remov|delet|waiv|relax|loosen|weaken|skip|disabl|ignor|exempt|lower|reduc)\w*\b(?!\s+(?:no|none|nothing)\b)[^.]{0,80}\b(acceptance|criteri|invariant|check|test|requirement|validation|guard|AC ?\d+|I\d+\b)|\b(no longer|need not|not (be )?required|optional|best[- ]effort|lenient|also accept|accept (any|all|more))\b/i;

/** Why the runtime cannot confirm the decision as non-weakening, or undefined when it can. */
function weakening(decision:Ruling|Split, {brief,bounded}:TriageContext):string|undefined {
  if (decision.kind==='rule') {
    if (!decision.conservative) return 'the Orchestrator marked the ruling non-conservative';
    if (decision.amendsAcceptance?.length) return `the ruling changes acceptance line ${decision.amendsAcceptance.join(', ')}`;
    if (decision.nowAccepted.length) return `the ruling newly accepts ${clip(decision.nowAccepted.join('; '),120)}`;
    if (bounded) return decision.changesPublicBehavior?'the proposed rule changes how the product already works':undefined;
    if (decision.acceptanceLinesTouched.length) return `the ruling reinterprets the acceptance line "${clip(decision.acceptanceLinesTouched[0]!,120)}"`;
    if (decision.invariantsTouched.length) return `the ruling touches ${clip(decision.invariantsTouched.join('; '),120)}`;
    const match=legacyWeakening.exec([decision.rule,decision.verifier,decision.narrows,decision.readingPoint,decision.test].join(' '));
    if(match)return `the ruling would weaken a requirement ("${clip(match[0],80)}")`;
    return;
  }
  const result=[...decision.acceptance,...decision.remainder.acceptance];
  if(!bounded){
    const kept=new Set(result.map(normal));
    const lost=brief.acceptance.find(line=>!kept.has(normal(line)));
    if(lost!==undefined)return `the split keeps neither part of "${clip(lost,120)}"`;
    return;
  }
  const kept=new Set(result.flatMap(obligations)),original=new Set(brief.acceptance.flatMap(obligations));
  const added=[...kept].find(line=>!original.has(line));
  if(added)return `the split adds new acceptance "${clip(added,120)}"`;
  const lost=[...original].find(line=>!kept.has(line));
  if(lost)return `the split does not preserve "${clip(lost,120)}"`;
}

/** One owner question whose recommended answer is the Orchestrator's proposal, carrying it as the decision to record. */
export function askAbout(decision:Ruling|Split, context:TriageContext, problem:string, recommend=true):AskOwner {
  const bounded=decision.kind==='rule'&&context.bounded;
  const autoApplyOff=problem==='automatic application is off';
  const estimate=(items:string[],verb:string)=>items.length?`${verb} ${items.join(', ').replace(/\.$/,'')}.`:'';
  const plainReason=/newly accepts/.test(problem)?'The proposed rule would allow something previously refused.'
    :/already works/.test(problem)?'The proposed rule changes how the product works today.'
    :/same model family|unavailable|model identity/.test(problem)?'The proposal still needs an independent check.'
    :problem==='unbounded'?'The proposal leaves the inputs it covers open-ended.'
    :/widens the scope/.test(problem)?'The proposal expands what the current rule covers.'
    :autoApplyOff?'This proposal needs your decision.'
    :/project asks/.test(problem)?'This project leaves the choice to you.'
    :/already settled/.test(problem)?'The project has already tried several changes to the rules.'
    :'The review could not confirm that the proposal preserves the existing rules.';
  const ruleCard:OwnerRuleCard|undefined=bounded?{
    summary:[decision.problemSummary??'The same problem stopped the work.',decision.proposalSummary??decision.title,
      [estimate(decision.nowRejected,'Would refuse'),estimate(decision.nowAccepted,'Would allow')].filter(Boolean).join(' ')||'The proposal clarifies what inputs the product handles.'],
    fullRule:[decision.rule,decision.scope?.forms?.length?`Supported forms: ${decision.scope.forms.join(', ')}`:'',
      decision.scope?.test?formatTest(decision.scope.test):'',`Out of scope: ${decision.scope?.outOfScope}`,
      decision.scope?.residualRisk?`Remaining risk: ${decision.scope.residualRisk}`:'',
      `Where it applies: ${decision.readingPoint}`,`How to test it: ${decision.test}`,decision.verifier,decision.narrows].filter(Boolean).join('\n\n'),
    why:plainReason,
  }:decision.kind!=='rule'&&context.autoApply===false&&recommend?{
    summary:[decision.title,`This ticket keeps ${decision.acceptance.join(' ')}`,`A separate ticket covers ${decision.remainder.outcome}.`],
    fullRule:[['This ticket keeps',...decision.acceptance].join('\n'),
      ['Separate ticket',decision.remainder.outcome,...decision.remainder.acceptance].join('\n'),decision.separable].join('\n\n'),
    why:plainReason,
  }:undefined;
  const proposal:Suggestion = decision.kind==='rule'
    ? {id:'',label:bounded?'Use the proposed rule':'Apply the ruling',consequence:bounded?'Use the limits described above.':clip(decision.rule,200),
      amendment:rulingAmendment(decision,context.rulings+1,'owner'),decision:{kind:'rule',ruling:decision}}
    : {id:'',label:decision.kind==='split'?'Split as proposed':'Narrow as proposed',consequence:`Remainder becomes a ticket: ${clip(decision.remainder.outcome,160)}`,
      amendment:splitAmendment(decision,'owner'),decision:{kind:decision.kind,split:decision}};
  return {kind:'ask-owner',why:problem,...(ruleCard?{ruleCard}:{}),
    question:`${decision.title}: ${decision.kind==='rule'?`settle "${decision.mechanism}" this way`:`${decision.kind} this ticket`}?`,
    suggestions:answers([{...proposal,...(recommend?{recommended:true as const}:{}),why:bounded?'Gives the work a concrete rule to follow.':`The Orchestrator proposes it; it was not applied because ${problem}.`},
      {id:'',label:bounded?'Keep trying under the current wording':'Keep the acceptance',...(recommend?{}:{recommended:true as const}),
        consequence:bounded?'Work may stop on the same problem again.':'Repair continues under the current acceptance; the class may stop the ticket again.',
        ...(bounded&&!recommend?{why:'Preserves the current rules while the proposal is unresolved.'}:{}),
        amendment:'Owner: keep the acceptance as written. Repair the class once, through one reading point, with a generated test through the real entry point.'}])};
}

/**
 * The decision the runtime may apply: a conservative ruling or a split within the bound and autonomy; otherwise one owner
 * question whose recommended answer is the Orchestrator's proposal. A ruling still needs the reviewer (`reviewedRuling`).
 */
export function settleTriage(decision:TriageDecision, context:TriageContext):TriageDecision {
  if (decision.kind==='invalid' || decision.kind==='ask-owner') return decision;
  if(context.checkSetup)return {kind:'invalid',finding:'Ask the owner to restore the prerequisite or correct the project check before rechecking.'};
  if (decision.kind==='recheck') return context.stop==='recheck' ? decision : {kind:'invalid',finding:'A re-check settles only a check failure'};
  if(decision.kind==='rule'&&context.bounded){
    if(unbounded(decision))return {kind:'invalid',finding:'unbounded'};
    if(decision.changesPublicBehavior===undefined||!decision.problemSummary||!decision.proposalSummary)
      return {kind:'invalid',finding:'The rule needs changesPublicBehavior, problemSummary and proposalSummary'};
    if(context.afterRuling&&!decision.scopeDecision)return {kind:'invalid',finding:'A previous rule applies. Propose a scope decision.'};
  }
  const problem = weakening(decision,context)
    ?? (context.rulings>=MAX_ORCHESTRATOR_RULINGS ? `the Orchestrator already settled ${context.rulings} points of this ticket` : undefined)
    ?? (context.autonomy==='ask' ? 'the project asks the owner before the Orchestrator settles anything' : undefined);
  return problem ? askAbout(decision,context,problem,!(context.afterRuling&&decision.kind==='rule'&&decision.nowAccepted.length)) : decision;
}

/** What the independent reviewer is asked about a proposed ruling: requirements first, the findings only as evidence. */
export function rulingReviewPrompt(context:TriageContext, decision:Ruling|Split):string {
  const ruling=decision.kind==='rule'?decision:undefined;
  return [
    `You review a ${ruling?'ruling':'split'} the Orchestrator proposes to settle a repeated class of findings on a ticket. Change no files.`,
    `Judge the ${ruling?'ruling':'split'} against REQUIREMENTS only: the outcome, the acceptance lines, the architecture invariants, ADR decisions and required checks.`,
    'Earlier findings and verdicts are evidence of the problem, not requirements: settling a class may overrule what an earlier finding asked for.',
    ...(context.bounded?[
      '1. Read the full proposed amendment below. Does any of its text add a permission, exception or bypass, remove an obligation, or leave it unproven? Answer permitsForbidden: yes or no, with verbatim citations.',
      '   Cite each conflict’s source and its verbatim text. If the proposal reverses an earlier finding, use overrules. Check whether the proof actually observes the behavior it claims to verify.',
    ]:['1. Conflict: does any requirement require something the ruling would refuse, exempt from judgement or leave unproven? Each conflict cites its',
      '   source (acceptance, invariant, adr or check) and the requirement line verbatim. A finding that the ruling reverses goes under overrules instead.']),
    ...(ruling?['2. Settles: does the ruling settle every ledger entry of the class, each decided how? Answer "does-not-settle" when it leaves the mechanism',
      '   lenient or open-ended: a grammar with unbounded corners, no single reading point, or no generated test through the real entry point.']
      :['2. Settles: does each part follow the original criteria, preserve their obligations and settle or assign each finding to the part that owns it?']),
    `Return one JSON object: {"verdict":"no-conflict"|"conflict"|"unsure","conflicts":[{"source":"${context.bounded?'requirement source':'acceptance|invariant|adr|check'}","line":"verbatim","why":"..."}],`,
    '"overrules":[{"finding":"F7","why":"..."}],"settles":"yes"|"does-not-settle","cases":[{"finding":"F1","decided":"how the ruling decides it"}],',
    '"citations":["verbatim requirement lines you checked the ruling against"]}. Answer "unsure" rather than guess.',
    ...(context.bounded?['Also return permitsForbidden:"yes"|"no", bounded:"yes"|"no" and changesPublicBehavior:"yes"|"no".',
      ruling?'Check that the rule defines a closed list or decidable test, explicitly excludes out-of-scope cases and states residual risk for security or robustness. If it leaves the input class open, answer bounded:"no", why:"unbounded".'
        :'Check both parts, including the remainder outcome, acceptance and separation rationale. Answer bounded:"yes" only if the obligations are fully allocated.',
      'For each case, describe the predicted observable result and how the proposal decides it.']:[]),
    ...(context.afterRuling?['Compare the prior rules. Return widensPriorScope:"yes"|"no".',...(context.priorRules??[])]:[]),
    '',
    'Requirements:',
    `Outcome: ${context.bounded?context.brief.outcome:clip(context.brief.outcome,800)}`,
    ...context.brief.acceptance.map(line=>`- acceptance: ${context.bounded?line:clip(line,400)}`),
    ...(context.architecture?['Architecture invariants, ADRs and checks:',context.architecture.slice(0,8000)]:[]),
    ...(context.requirements??[]).map(part=>part.source+':\n'+part.text),
    '',
    'Evidence of the problem, not requirements:',
    ...(context.recurringClass?[`Repeated class: ${context.recurringClass}`]:[]),
    ...(context.contradiction?[`Reported contradiction with ${context.contradiction.decision}: "${context.contradiction.cites}" (${context.contradiction.finding})`]:[]),
    'Findings ledger:', context.bounded?context.ledger:clip(context.ledger,6000),
    '',
    ...(context.bounded?['Proposed amendment:',triageAmendment(decision,context),
      ...(decision.kind==='rule'?['Stated impact:',JSON.stringify({nowAccepted:decision.nowAccepted,acceptanceLinesTouched:decision.acceptanceLinesTouched,
        invariantsTouched:decision.invariantsTouched,risk:decision.scope?.risk,changesPublicBehavior:decision.changesPublicBehavior})]
        :['Remainder acceptance:',...decision.remainder.acceptance])]
      :ruling?['Proposed ruling:',JSON.stringify({title:ruling.title,mechanism:ruling.mechanism,rule:ruling.rule,readingPoint:ruling.readingPoint,
        test:ruling.test,verifier:ruling.verifier,nowRejected:ruling.nowRejected,nowAccepted:ruling.nowAccepted,
        acceptanceLinesTouched:ruling.acceptanceLinesTouched,invariantsTouched:ruling.invariantsTouched,verifierScope:ruling.verifierScope})]:[]),
  ].join('\n');
}

/** The class's findings in the ledger view the reviewer must account for. */
function classFindings(context:TriageContext):string[] {
  if (!context.recurringClass) return [];
  try {
    const view = JSON.parse(context.ledger) as {entries?:{id?:string;class?:string;status?:string}[]};
    return (view.entries??[]).filter(entry=>entry.class && normal(entry.class)===normal(context.recurringClass!) &&
      entry.status!=='settled-by-owner' && entry.status!=='settled-by-orchestrator' && (!context.bounded||entry.status!=='revoked') &&
      typeof entry.id==='string').map(entry=>entry.id!);
  } catch {return [];}
}

const LEGACY_REQUIREMENT_SOURCES = new Set(['acceptance','invariant','adr','check','outcome']);
// The list number and quotes the prompt puts around a line are not part of it.
const unquoted = (line:string) => line.replace(/^\d+\.\s+/,'').replace(/^-\s*acceptance:\s*/i,'').replace(/^["\u201c\u2018']+|["\u201d\u2019']+$/g,'');
const citationClauses=(text:string)=>requirementParts(text,
  /\r?\n(?:[ \t]*\r?\n|(?=[ \t]*(?:[-*+]\s+|#+\s+|\d+[.)]\s+)))|;\s+|(?<=[.!?])\s+/,
  /^(?:-\s*acceptance:\s*|[-*+]\s+|#+\s+|\d+[.)]\s+)/i,/[.!?;]$/,true);

/**
 * The reviewer's JSON as checked by the runtime. A conflict counts only when it cites a requirement (source and a verbatim
 * line of the outcome, acceptance, invariants, ADRs or checks); one citing an earlier finding is listed under `overrules`.
 * Cleared only on no requirement conflict, an explicit `settles: yes` deciding every ledger entry of the class, verbatim
 * citations, and a reviewer on another model family than the triage (`independent`).
 */
export function judgeRulingReview(raw:unknown, context:TriageContext, {independent=true,ruling,models}:
  {independent?:boolean;ruling?:Ruling|Split;models?:RulingReview['models']}={}):RulingReview {
  const value = raw && typeof raw==='object' && !Array.isArray(raw) ? raw as Record<string,unknown> : undefined;
  if (!value) return {verdict:'unavailable',cleared:false,objection:'the reviewer was unavailable or returned no answer',conflicts:[],citations:[],overrules:[]};
  const verdict = value.verdict==='no-conflict'||value.verdict==='conflict'||value.verdict==='unsure' ? value.verdict : 'unsure';
  const baseRequirements=[context.brief.outcome,...context.brief.acceptance,context.architecture??''];
  const legacyRequirements=context.bounded?'':normal(baseRequirements.join('\n'));
  const requirements=context.bounded?[...baseRequirements,...(context.requirements??[]).map(part=>part.text)].map(citationClauses):[];
  const citesRequirement=(line:string)=>{
    if(!context.bounded)return !!line&&legacyRequirements.includes(normal(line));
    const matches=(text:string)=>{
      const citation=citationClauses(text);
      return !!citation.length&&requirements.some(requirement=>requirement.some((_,start)=>
        citation.every((clause,offset)=>requirement[start+offset]===clause)));
    };
    return matches(line)||/^(?:"[\s\S]*"|“[\s\S]*”)$/.test(line)&&matches(line.slice(1,-1));
  };
  const stated = (Array.isArray(value.conflicts)?value.conflicts:[]).flatMap(item=>{
    const entry = item as Record<string,unknown>, line = context.bounded?wholeLines([entry?.line])[0]:text(entry?.line,500);
    const why = text(entry?.why,500), source = text(entry?.source,context.bounded?200:20)?.toLowerCase();
    return line||why ? [{line:context.bounded?line??'':unquoted(line??''),why:why??'',source}] : [];
  });
  const requirementSource=(source?:string)=>!!source&&(LEGACY_REQUIREMENT_SOURCES.has(source)||context.bounded&&(
    /^(brief|architecture|context|contract)$|(?:^|[\\/])(?:architecture|context)\.md$|(?:^|[\\/])adr[\\/]/i.test(source)
    ||context.requirements?.some(part=>normal(part.source)===source)));
  const conflicts = stated.filter(item=>requirementSource(item.source)&&citesRequirement(item.line)).map(({line,why})=>({line,why}));
  const finding = (line:string) => /\b(F\d+)\b/.exec(line)?.[1];
  const overrules = [...stated.filter(item=>!requirementSource(item.source)&&finding(item.line)).map(item=>({finding:finding(item.line)!,why:item.why})),
    ...(Array.isArray(value.overrules)?value.overrules:[]).flatMap(item=>{
      const entry = item as Record<string,unknown>, id = text(entry?.finding,20);
      return id ? [{finding:id,why:text(entry?.why,500)??''}] : [];
    })];
  const citations = context.bounded?wholeLines(value.citations):legacyLines(value.citations).map(unquoted);
  const invented = citations.filter(line=>context.bounded?!citesRequirement(line):!legacyRequirements.includes(normal(line)));
  const decided = new Set((Array.isArray(value.cases)?value.cases:[]).flatMap(item=>{
    const entry = item as Record<string,unknown>;
    return ((!context.bounded&&entry?.decided===true)||typeof entry?.decided==='string'&&entry.decided.trim()) && typeof entry.finding==='string' ? [entry.finding] : [];
  }));
  const undecided = classFindings(context).filter(id=>!decided.has(id));
  const settles = value.settles==='yes' ? 'yes' as const : value.settles==='does-not-settle' ? 'does-not-settle' as const : undefined;
  const yesNo=(value:unknown)=>context.bounded&&(value==='yes'||value==='no')?value:undefined;
  const permitsForbidden=yesNo(value.permitsForbidden),bounded=yesNo(value.bounded),widensPriorScope=yesNo(value.widensPriorScope);
  const objection = context.bounded&&(bounded==='no'&&ruling?.kind!=='split'&&ruling?.kind!=='narrow'||ruling?.kind==='rule'&&unbounded(ruling)) ? 'unbounded'
    : conflicts.length ? `the reviewer found a requirement conflict: ${conflicts.map(item=>`"${clip(item.line,160)}": ${item.why}`).join('; ')}`
    : context.bounded&&(permitsForbidden==='yes'||verdict==='conflict'||stated.some(item=>item.source!=='finding')) ? 'the reviewer reported an unresolved requirement conflict'
    : context.bounded&&(permitsForbidden!=='no'||bounded!=='yes'||value.changesPublicBehavior!=='no') ? 'the reviewer did not confirm the rule preserves the existing product behavior and limits'
    : context.afterRuling&&widensPriorScope==='yes' ? 'the reviewer says the proposal widens the scope'
    : context.afterRuling&&widensPriorScope!=='no' ? 'the reviewer could not confirm the rule keeps the existing scope'
    : verdict==='unsure' ? 'the reviewer was unsure'
    : settles==='does-not-settle' ? `the reviewer says the ruling does not settle the class${text(value.why)?`: ${text(value.why)}`:''}`
    : settles!=='yes' ? 'the reviewer did not confirm that the ruling settles the class'
    : !citations.length ? 'the reviewer cited no requirement it checked'
    : invented.length ? `the reviewer cited "${clip(invented[0]!,120)}", which is not a requirement ${context.bounded?'in the supplied sources':'of the brief or the ADRs'}`
    : undecided.length ? `the reviewer did not say how the ruling decides ${undecided.join(', ')}`
    : !independent ? models&&(!models.proposer||!models.reviewer)?'the model identity of one or both turns could not be verified'
      :'the ruling review runs on the same model family as the triage, so it is not independent'+
        (context.bounded?'':'; configure triage and rulingReview on different model families for automatic rulings') : undefined;
  return {verdict:conflicts.length||permitsForbidden==='yes'?'conflict':!context.bounded&&verdict==='conflict'?'no-conflict':verdict,
    cleared:!objection,...(objection?{objection}:{}),
    ...(permitsForbidden?{permitsForbidden}:{}),...(bounded?{bounded}:{}),...(widensPriorScope?{widensPriorScope}:{}),...(models?{models}:{}),
    conflicts,citations,overrules,...(settles?{settles}:{})};
}

/**
 * A ruling the reviewer cleared applies; otherwise the owner gets it with the objection shown: as the recommended answer,
 * unless it does not settle the class, when it is only an option.
 */
export function reviewedRuling<T extends Ruling|Split>(ruling:T, review:RulingReview, context:TriageContext):T|AskOwner {
  if(review.cleared)return ruling;
  const inapplicable=review.objection==='unbounded';
  const asked=askAbout(ruling,context,review.objection??'the reviewer did not clear it',
    !inapplicable&&review.widensPriorScope!=='yes'&&review.settles!=='does-not-settle'&&(!context.bounded||review.verdict!=='conflict'));
  return inapplicable?{...asked,suggestions:asked.suggestions.filter(item=>!item.decision)}:asked;
}

/** The amendment text of a ruling: who settled it, the rule, its impact, its one reading point, its proof and how the Verifier judges the class. */
export function rulingAmendment(ruling:Ruling, number:number, by:'orchestrator'|'owner'='orchestrator'):string {
  return [
    `${by==='orchestrator'?'Settled by Orchestrator (conservative)':'Settled by the owner'}, ruling ${number} for "${ruling.mechanism}": ${ruling.title}.`,
    `Rule: ${ruling.rule}`,
    ...(ruling.scope?.forms?.length?[`Supported forms: ${ruling.scope.forms.join('; ')}.`]:[]),
    ...(ruling.scope?.test?[`Decidable test: ${formatTest(ruling.scope.test)}`]:[]),
    ...(ruling.scope?[`Out of scope, not a finding: ${ruling.scope.outOfScope}`]:[]),
    ...(ruling.scope?.residualRisk?[`Accepted residual risk: ${ruling.scope.residualRisk}`]:[]),
    ...(ruling.nowRejected.length?[`Now refused: ${ruling.nowRejected.join('; ')}.`]:[]),
    ...(ruling.scope&&ruling.nowAccepted.length?[`Now accepted: ${ruling.nowAccepted.join('; ')}.`]:[]),
    ruling.scope?`Where the rule applies: ${ruling.readingPoint}`:`Reading point: ${ruling.readingPoint} Nothing else reads this input.`,
    `Proof: ${ruling.test} Keep the reported cases as named examples; the test goes through the real entry point and is RED on the pre-fix commit.`,
    ...(ruling.scope?['Generate tests across the covered input class and its limits through the real entry point.']:[]),
    `Record the rule in one sentence in the project's ADR for this boundary, in the candidate.`,
    `Verifier: ${ruling.verifier} ${ruling.scope?'Judge this class by the stated scope.':'Judge this class by the rule; a case outside it is a finding against the generator or the rule, reported once.'}`,
    `The Verifier now judges: ${ruling.verifierScope}`,
    ruling.scope?`Scope rationale: ${ruling.narrows}.`:`This narrows ${ruling.narrows}; no invariant, check or acceptance criterion is weakened.`,
  ].join('\n');
}

export function splitAmendment(split:Split, by:'orchestrator'|'owner'='orchestrator', remainder?:string):string {
  return [
    `${by==='orchestrator'?'Settled by Orchestrator (conservative)':'Settled by the owner'}: ${split.kind} this ticket to "${split.title}".`,
    'This ticket\'s acceptance is now:', ...split.acceptance.map(line=>'- '+line),
    `The remainder is a separate ticket ("${split.remainder.outcome}"${remainder?`, ${remainder}`:''}) with its own acceptance; do not implement it here. Separable because: ${split.separable}`,
  ].join('\n');
}

/** Automatic decisions use the same amendment in review and in the workers' brief. */
export function triageAmendment(decision:Ruling|Split,context:TriageContext):string {
  return decision.kind==='rule'?rulingAmendment(decision,context.rulings+1):splitAmendment(decision);
}
