import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeRulingReview, parseTriageDecision, reviewedRuling, rulingAmendment, rulingReviewPrompt, settleTriage, triagePrompt, type Ruling, type TriageContext } from '../src/orchestrator-triage.ts';

const brief = { outcome: 'Capture Feed releases inside the window', acceptance: [
  'capture_feed requests a release for every dated item inside the window',
  'Invariant 13: when in doubt, the item is not available' ] };
const context = (extra: Partial<TriageContext> = {}): TriageContext => ({ stop: 'replan', reason: 'Needs re-planning: 3 rounds for boundary: Feed pubDate parsing',
  brief, ledger: '{"entries":[]}', verdicts: ['unknown zone word accepted', 'folded line rejected', 'two-digit year pivot'], recurringClass: 'boundary: Feed pubDate parsing',
  architecture: 'ADR 0002: when in doubt, do not fetch.', autonomy: 'conservative', rulings: 0, ...extra });
const rule = {
  decision: 'rule', title: 'One accepted pubDate format', mechanism: 'boundary: Feed pubDate parsing', conservative: true,
  rule: 'Accept only RFC 1123 with a four-digit year and a numeric offset after collapsing whitespace; every other form is UNDATED with a reason.',
  readingPoint: 'One function publication_instant(item) is the only place the feed date is read.',
  test: 'A generated test through capture_feed: valid shapes dated, every mutated field undated, RED on the pre-fix commit.',
  verifier: 'A finding must show a release request for text outside the format or a refused item whose text matches it; a missed case is fixed in the generator.',
  narrows: 'what is accepted as a dated item, in the direction of invariant 13 and ADR 0002',
  nowRejected: ['two-digit years', 'named zones'], nowAccepted: [], acceptanceLinesTouched: [], invariantsTouched: [],
  verifierScope: 'Judges the pubDate class by the one accepted format.' };

test('the prompt carries the brief, the ledger, the verdicts, the architecture and the decision contract', () => {
  const prompt = triagePrompt(context({ checkTail: 'exit 1: port in use' }));
  for (const part of [brief.acceptance[1]!, 'boundary: Feed pubDate parsing', 'two-digit year pivot', 'ADR 0002', 'exit 1: port in use', '"decision"', 'ask-owner'])
    assert.ok(prompt.includes(part), part);
  assert.ok(prompt.split('\n').length < 60, 'the triage instruction stays short');
});

test('a conservative ruling is applied without the owner and its amendment says who settled it and how to judge the class', () => {
  const parsed = parseTriageDecision(rule);
  assert.equal(parsed.kind, 'rule');
  const settled = settleTriage(parsed, context());
  assert.equal(settled.kind, 'rule');
  const text = rulingAmendment(settled as Extract<typeof settled, { kind: 'rule' }>, 1);
  assert.match(text, /^Settled by Orchestrator \(conservative\), ruling 1 for "boundary: Feed pubDate parsing": One accepted pubDate format\./);
  assert.match(text, /Reading point: One function publication_instant/);
  assert.match(text, /through the real entry point/);
  assert.match(text, /Verifier: A finding must show/);
  assert.match(text, /ADR/);
});

test('a ruling that weakens an acceptance line, or is marked non-conservative, or exceeds the bound, becomes one owner question', () => {
  const weakening = settleTriage(parseTriageDecision({ ...rule, rule: 'Drop the acceptance criterion that every dated item inside the window is requested; best effort is enough.' }), context());
  assert.equal(weakening.kind, 'ask-owner');
  if (weakening.kind !== 'ask-owner') return;
  assert.match(weakening.why, /weaken/);
  assert.ok(weakening.suggestions.length >= 2 && weakening.suggestions.length <= 4);
  assert.equal(weakening.suggestions.filter(item => item.recommended).length, 1);
  assert.ok(weakening.suggestions.every(item => item.label && item.consequence && item.amendment));
  assert.equal(settleTriage(parseTriageDecision({ ...rule, conservative: false }), context()).kind, 'ask-owner');
  assert.equal(settleTriage(parseTriageDecision({ ...rule, amendsAcceptance: [1] }), context()).kind, 'ask-owner');
  assert.equal(settleTriage(parseTriageDecision(rule), context({ rulings: 2 })).kind, 'ask-owner', 'at most two rulings per ticket');
  const asked = settleTriage(parseTriageDecision(rule), context({ autonomy: 'ask' }));
  assert.equal(asked.kind, 'ask-owner', 'autonomy ask turns the ruling into the recommended suggestion');
  if (asked.kind === 'ask-owner') assert.match(asked.suggestions.find(item => item.recommended)!.amendment, /One accepted pubDate format/);
});

test('split, recheck and ask-owner decisions are validated; anything unusable is a finding', () => {
  const proposal = { decision: 'split', title: 'Invariant first', acceptance: [brief.acceptance[1]!],
    remainder: { outcome: 'Request Feed releases', acceptance: [brief.acceptance[0]!] }, separable: 'The requests read only the settled dates.' };
  assert.equal(settleTriage(parseTriageDecision(proposal), context()).kind, 'split');
  assert.equal(settleTriage(parseTriageDecision({ ...proposal, remainder: { outcome: 'y', acceptance: ['other work'] } }), context()).kind, 'ask-owner',
    'an acceptance line kept by neither part is weakening');
  assert.equal(parseTriageDecision({ decision: 'split', title: 'x', acceptance: ['a'], remainder: { outcome: 'y', acceptance: [] }, separable: 's' }).kind, 'invalid');
  assert.equal(settleTriage(parseTriageDecision({ decision: 'recheck', why: 'port held by another run' }), context({ stop: 'recheck' })).kind, 'recheck');
  assert.equal(settleTriage(parseTriageDecision({ decision: 'recheck', why: 'x' }), context()).kind, 'invalid', 'a re-check settles only a check stop');
  const ask = parseTriageDecision({ decision: 'ask-owner', question: 'Which pubDate forms count as dated?', suggestions: [
    { label: 'Only RFC 1123', consequence: 'Others are undated', recommended: true, why: 'Matches ADR 0002', amendment: 'Accept only RFC 1123.' },
    { label: 'Also RFC 822', consequence: 'Two-digit years accepted', amendment: 'Accept RFC 822 too.' }] });
  assert.equal(ask.kind, 'ask-owner');
  for (const bad of [undefined, 'text', {}, { decision: 'rule', title: 'x' }, { decision: 'ask-owner', question: 'q', suggestions: [{ label: 'one', consequence: 'c', amendment: 'a' }] }])
    assert.equal(parseTriageDecision(bad).kind, 'invalid');
});

test('a ruling carries a structured impact statement; anything it newly accepts or reinterprets needs the owner', () => {
  assert.equal(parseTriageDecision({ ...rule, nowRejected: undefined }).kind, 'invalid', 'no impact statement, no ruling');
  for (const touch of [{ nowAccepted: ['two-digit years'] }, { acceptanceLinesTouched: [brief.acceptance[0]] }, { invariantsTouched: ['Invariant 13'] }])
    assert.equal(settleTriage(parseTriageDecision({ ...rule, ...touch }), context()).kind, 'ask-owner', JSON.stringify(touch));
  // The reading point and the test are scanned too.
  assert.equal(settleTriage(parseTriageDecision({ ...rule, test: 'Skip the release-request test for undated items.' }), context()).kind, 'ask-owner');
  const settled = settleTriage(parseTriageDecision(rule), context()) as Ruling;
  assert.match(rulingAmendment(settled, 1), /Now refused: two-digit years; named zones\./);
  assert.match(rulingAmendment(settled, 1), /The Verifier now judges: Judges the pubDate class/);
});

test('an independent reviewer must clear a ruling with verified citations and every ledger case decided', () => {
  const ledger = JSON.stringify({ entries: [{ id: 'F1', class: 'boundary: Feed pubDate parsing', status: 'open' }, { id: 'F2', class: 'boundary: Feed pubDate parsing', status: 'repeat-of' },
    { id: 'F3', class: 'criterion: other', status: 'open' }] });
  const ctx = context({ ledger });
  const settled = settleTriage(parseTriageDecision(rule), ctx) as Ruling;
  const prompt = rulingReviewPrompt(ctx, settled);
  for (const part of [brief.acceptance[0]!, 'ADR 0002', 'two-digit years', '"verdict"', 'F1']) assert.ok(prompt.includes(part), part);
  const clear = { verdict: 'no-conflict', settles: 'yes', conflicts: [], citations: [brief.acceptance[1]], cases: [{ finding: 'F1', decided: true }, { finding: 'F2', decided: true }] };
  assert.equal(judgeRulingReview(clear, ctx).cleared, true);
  assert.equal(reviewedRuling(settled, judgeRulingReview(clear, ctx), ctx).kind, 'rule');
  // The reviewer's objection, an invented citation, an undecided case or no answer all go to the owner with the objection shown.
  const objections: [unknown, RegExp][] = [
    [{ ...clear, verdict: 'conflict', conflicts: [{ source: 'acceptance', line: brief.acceptance[0], why: 'Z timestamps are dated items the acceptance requires' }] }, /Z timestamps are dated items/],
    [{ ...clear, citations: ['Invariant 99: something never written'] }, /not a requirement/],
    [{ ...clear, cases: [{ finding: 'F1', decided: true }] }, /F2/],
    [{ ...clear, verdict: 'unsure' }, /unsure/],
    [undefined, /unavailable/]];
  for (const [answer, why] of objections) {
    const judged = judgeRulingReview(answer, ctx);
    assert.equal(judged.cleared, false);
    const asked = reviewedRuling(settled, judged, ctx);
    assert.equal(asked.kind, 'ask-owner');
    if (asked.kind !== 'ask-owner') continue;
    assert.match(asked.why, why);
    const recommended = asked.suggestions.find(item => item.recommended)!;
    assert.equal(recommended.decision?.kind, 'rule', 'the ruling is the recommended answer');
    assert.match(recommended.why!, why);
  }
});

test('a reviewer on the same model as the Orchestrator cannot clear a ruling on its own', () => {
  const ctx = context({ ledger: JSON.stringify({ entries: [] }), recurringClass: undefined });
  const clear = { verdict: 'no-conflict', settles: 'yes', conflicts: [], citations: [brief.acceptance[1]], cases: [] };
  assert.equal(judgeRulingReview(clear, ctx, { independent: true }).cleared, true);
  const same = judgeRulingReview(clear, ctx, { independent: false });
  assert.equal(same.cleared, false);
  assert.match(same.objection!, /same model family as the triage/);
});

test('a negated weakening verb preserves the requirement', () => {
  for (const said of ['Remove no existing check.', 'Do not skip the release-request test.', 'Never relax invariant 13.'])
    assert.equal(settleTriage(parseTriageDecision({ ...rule, test: said }), context()).kind, 'rule', said);
  assert.equal(settleTriage(parseTriageDecision({ ...rule, test: 'Skip the release-request test.' }), context()).kind, 'ask-owner');
});

test('what the Verifier stops judging is left to the reviewer, and a citation keeps its meaning without its list number (trials on #24 and #8)', () => {
  // verifierScope states by design what the Verifier stops judging; the independent reviewer is asked exactly that.
  assert.equal(settleTriage(parseTriageDecision({ ...rule, verifierScope: 'Stops judging how closely the candidate matches the old lenient grammar; the Verifier no longer judges field order.' }), context()).kind, 'rule');
  const ctx = context({ ledger: JSON.stringify({ entries: [] }), recurringClass: undefined });
  const numbered = { verdict: 'no-conflict', settles: 'yes', conflicts: [], citations: ['1. ' + brief.acceptance[1], `"${brief.acceptance[0]}"`], cases: [] };
  assert.equal(judgeRulingReview(numbered, ctx).cleared, true, 'the acceptance list numbers and quotes the prompt adds are not part of the line');
});

test('the review judges requirements only: a finding a ruling reverses is listed as overruled, and a ruling that does not settle the class is only an option', () => {
  const ledger = JSON.stringify({ entries: [{ id: 'F7', class: 'boundary: Feed pubDate parsing', status: 'open', summary: 'a folded date is a valid representation' }] });
  const ctx = context({ ledger });
  const settled = settleTriage(parseTriageDecision(rule), ctx) as Ruling;
  const prompt = rulingReviewPrompt(ctx, settled);
  assert.match(prompt, /Requirements[\s\S]*capture_feed requests a release[\s\S]*Evidence of the problem, not requirements[\s\S]*F7/);
  // A "conflict" that cites only an earlier finding reverses that finding; it is not a conflict with a requirement.
  const overruling = { verdict: 'conflict', settles: 'yes', citations: [brief.acceptance[1]], cases: [{ finding: 'F7', decided: 'undated: folds are outside the one format' }],
    conflicts: [{ source: 'finding', line: 'F7: a folded date is a valid representation', why: 'the ruling refuses folds' }] };
  const judged = judgeRulingReview(overruling, ctx);
  assert.equal(judged.cleared, true);
  assert.deepEqual(judged.overrules, [{ finding: 'F7', why: 'the ruling refuses folds' }]);
  assert.equal(judged.conflicts.length, 0);
  // A requirement conflict must cite its source and a verbatim requirement line.
  const vague = { ...overruling, conflicts: [{ source: 'acceptance', line: 'something the brief never says', why: 'x' }] };
  assert.equal(judgeRulingReview(vague, ctx).cleared, true, 'an unverifiable requirement citation is no conflict');
  assert.deepEqual(judgeRulingReview(vague, ctx).overrules, []);
  // A ruling that leaves the mechanism open-ended does not settle the class: offered, not recommended.
  const open = judgeRulingReview({ ...overruling, conflicts: [], settles: 'does-not-settle', why: 'keeps a lenient grammar with unbounded corners' }, ctx);
  assert.equal(open.cleared, false);
  assert.equal(open.settles, 'does-not-settle');
  const asked = reviewedRuling(settled, open, ctx);
  assert.equal(asked.kind, 'ask-owner');
  if (asked.kind === 'ask-owner') {
    const proposal = asked.suggestions.find(item => item.decision)!;
    assert.equal(proposal.recommended, undefined, 'a ruling that does not settle the class is not the recommendation');
    assert.match(asked.why, /does not settle/);
  }
  assert.equal(judgeRulingReview({ ...overruling, conflicts: [], settles: undefined }, ctx).cleared, false, 'settles must be an explicit yes');
});
