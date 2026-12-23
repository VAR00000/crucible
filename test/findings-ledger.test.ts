import './require-harness.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { classRepairInstruction, emptyLedger, ledgerNotes, ledgerText, recordRejection, recordRulings, replanReason, upsertDecision, verdictFindings } from '../src/checks/findings-ledger.ts';
import { sourceVerdict } from '../src/checks/source-verdict.ts';
import { type LedgerView } from '../src/checks/findings-ledger.ts';
// @ts-expect-error The activities are plain JavaScript.
import { recordFindingsRejection, recordFindingsRulings } from '../src/temporal/activities.mjs';
// @ts-expect-error The ledger store is plain JavaScript.
import { readInitialFindingsRulings } from '../src/temporal/ledger-store.mjs';
// @ts-expect-error The activities are plain JavaScript.
import { revokeTicketDecision } from '../src/temporal/triage-activities.mjs';

const boundary = 'I3 availability | refresh restore | old proof admitted';

test('the ledger keeps stable ids and statuses across rounds, and a class counts once per rejection', () => {
  let ledger = emptyLedger();
  const first = recordRejection(ledger, { run: 'r1', findings: ['Restore keeps old proof', 'Plus sign decoded as space'], round: 0, briefRevision: 1, candidate: 'a',
    notes: [{ finding: 1, class: boundary, readingPoint: 'restore' }, { finding: 2, class: 'AC5 privacy | redirect guard | identity retained' }] });
  ledger = first.ledger;
  assert.deepEqual(ledger.entries.map(entry => [entry.id, entry.status]), [['F1', 'open'], ['F2', 'open']]);
  assert.equal(first.view.recurring?.count, 1);
  const second = recordRejection(ledger, { run: 'r1', findings: ['Partial replay accepts old proof'], round: 1, briefRevision: 1, candidate: 'b',
    notes: [{ finding: 1, class: boundary, readingPoint: 'restore', repeatOf: 'F1', whyNotEarlier: 'the replay path was added by the repair' }] });
  ledger = second.ledger;
  assert.deepEqual(ledger.entries.map(entry => [entry.id, entry.status]), [['F1', 'open'], ['F2', 'fixed'], ['F3', 'repeat-of']]);
  assert.equal(ledger.entries[2]!.class, boundary, 'a repeat inherits its class');
  assert.deepEqual(second.view.recurring, { class: boundary, count: 2 });
  assert.match(classRepairInstruction(second.view.recurring!), /second round[\s\S]*class, not the instance[\s\S]*generated cases through the real entry point/);
  const again = recordRejection(ledger, { run: 'r1', findings: ['Partial replay accepts old proof'], round: 1, briefRevision: 1, candidate: 'b', notes: [{ finding: 1, repeatOf: 'F1' }] });
  assert.equal(again.ledger.entries.length, 3, 'a retried record of the same run and round adds nothing');
  assert.deepEqual(again.view.recurring, { class: boundary, count: 2 });
  const third = recordRejection(ledger, { run: 'r1', findings: ['Standalone correction backdates', 'Another instance in the same round'], round: 2, briefRevision: 1, candidate: 'c',
    notes: [{ finding: 1, class: boundary.toUpperCase(), readingPoint: 'restore' }, { finding: 2, class: boundary, readingPoint: 'restore' }] });
  assert.deepEqual(third.view.recurring, { class: boundary.toUpperCase(), count: 3 });
  assert.match(replanReason(third.view.recurring!), /Needs re-planning[\s\S]*3 rounds[\s\S]*design step, narrow or split/);
});

test('recurrence counts across reruns of the same ticket', () => {
  let ledger = emptyLedger();
  const counts = ['run-1', 'run-2', 'run-3'].map(run => {
    const recorded = recordRejection(ledger, { run, round: 1, briefRevision: 1, candidate: run, findings: ['Restore keeps old proof'], notes: [{ finding: 1, class: boundary, readingPoint: 'restore' }] });
    ledger = recorded.ledger;
    return recorded.view.recurring?.count;
  });
  assert.deepEqual(counts, [1, 2, 3]);
});

test('a narrowing from an earlier run does not settle a finding class on the new brief', () => {
  const cls = 'routing: publication destination';
  const reject = {run:'old',round:1,briefRevision:1,candidate:'a',findings:['Publication routes to the wrong destination'],
    notes:[{finding:1,class:cls,readingPoint:'publish'}]};
  const first = recordRejection(emptyLedger(),reject).ledger;
  const decision = {id:'D-old',kind:'narrow',status:'active',by:'owner',at:'2026-12-01T10:00:00Z',title:'Capture only',
    text:'Publication is deferred.',approvedFor:{run:'old',briefRevision:1}} as const;
  const narrowed = upsertDecision(recordRulings(first,[decision.text],2,'old',{settles:cls,decision:decision.id}),decision);
  const rerun = recordRejection(narrowed,{...reject,run:'new',candidate:'b'},'new');
  assert.equal(rerun.view.triage?.kind,'recurring');
  assert.equal(rerun.view.rulings,false);
  assert.doesNotMatch(rerun.view.text,/Publication is deferred/);
  assert.ok(rerun.ledger.decisions?.includes(decision));
});

test('narrowing counts distinct acceptance-bound review rounds and retains only open findings',()=>{
  const criterion='Publish each captured release';
  const reject=(round:number,cls:string,acceptance=criterion)=>({run:'ticket',round,briefRevision:1,candidate:String(round),
    acceptance:[criterion],findings:['Publication defect '+round],notes:[{finding:1,class:cls,readingPoint:'path_'+round,acceptance}]});
  const first=recordRejection(emptyLedger(),reject(1,'state: retry'));
  const second=recordRejection(first.ledger,reject(2,'routing: destination'));
  assert.deepEqual(second.view.narrowing,{rounds:2,findings:[{id:'F2',summary:'Publication defect 2',acceptance:criterion}]});
  assert.deepEqual(recordRejection(second.ledger,reject(2,'routing: destination')).view.narrowing,second.view.narrowing);
  assert.equal(recordRejection(first.ledger,reject(2,'state: retry')).view.narrowing,undefined,'a new example of one mechanism is insufficient');
  const outside=recordRejection(second.ledger,reject(3,'format: filename','An uncaptured preference'));
  assert.equal(outside.view.narrowing,undefined);
  assert.equal(recordRejection(outside.ledger,reject(4,'state: reset')).view.narrowing?.rounds,1);
});

test('historical evidence as the sole blocker, owner rulings, and a bounded view that keeps every ruling', () => {
  let ledger = recordRulings(emptyLedger(), ['A failing run captured on the pre-fix commit is accepted as RED evidence.'], 2, 'r1');
  ledger = recordRulings(ledger, ['A failing run captured on the pre-fix commit is accepted as RED evidence.'], 2, 'r1');
  assert.deepEqual(ledger.entries.map(entry => [entry.id, entry.status, entry.class]), [['F1', 'settled-by-owner', 'owner ruling']], 'a ruling is recorded once');
  const gap = recordRejection(ledger, { run: 'r1', findings: ['The original RED run was never captured'], round: 2, briefRevision: 2, candidate: 'a',
    notes: [{ finding: 1, historicalUnavailable: true, class: 'AC7 RED | history | unestablished' }] });
  assert.equal(gap.view.historicalOnly, true);
  assert.match(gap.view.decision!, /Owner decision needed[\s\S]*F2: The original RED run was never captured/);
  assert.equal(gap.view.rulings, true);
  ledger = gap.ledger;
  for (let round = 3; round < 60; round++)
    ledger = recordRejection(ledger, { run: 'r1', round, briefRevision: 2, candidate: String(round), findings: ['finding ' + round], notes: [] }).ledger;
  const view = JSON.parse(ledgerText(ledger));
  assert.ok(view.entries.length <= 40);
  assert.equal(view.entries[0].status, 'settled-by-owner', 'the ruling survives however long the ledger grows');
  assert.equal(view.entries.at(-1).summary, 'finding 59');
});

test('the stored ledger view keeps the applicable rulings in a ledger of 25', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-ruling-prompts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const location = { state: join(root, 'factory.sqlite'), intake: 'intake', key: 'ticket' };
  const rulings = Array.from({ length: 25 }, (_, index) => ({ id: `F${index + 1}`, summary: `Apply export rule ${index + 1}.` }));
  for (const [index, ruling] of rulings.entries()) {
    await recordFindingsRulings(location, { instructions: [ruling.summary], briefRevision: index + 2, run: 'earlier-run', decision: `D${index + 1}` });
  }
  // The owner withdrew the old rules for these two cases in favor of rules 24 and 25.
  await revokeTicketDecision(location, 'D2');
  await revokeTicketDecision(location, 'D3');
  const view: LedgerView = await recordFindingsRejection(location, {
    run: 'current-run', round: 1, briefRevision: 1, findings: ['The export drops a column.'], notes: [],
  });
  const entries = JSON.parse(view.text).entries as { id: string; summary: string; status: string }[];
  assert.deepEqual(entries.filter(entry => entry.status === 'settled-by-owner').map(({ id, summary }) => ({ id, summary })),
    rulings.filter(({ id }) => id !== 'F2' && id !== 'F3'));
  assert.doesNotMatch(view.text, /Apply export rule [23]\./);
});

test('a large ruling view names the older ids omitted by its character budget', () => {
  const rules = Array.from({ length: 60 }, (_, index) => `Rule ${index + 1}.`);
  const short = JSON.parse(ledgerText(recordRulings(emptyLedger(), rules, 2, 'run')));
  assert.equal(short.entries.length, rules.length);
  assert.equal(short.rulingOmissions, undefined);

  const ledger = recordRulings(emptyLedger(), rules.map(rule => `${rule} ${'x'.repeat(470)}`), 2, 'run');
  const view = JSON.parse(ledgerText(ledger));
  const shown = (view.entries as { id: string }[]).map(entry => entry.id);
  const omitted = ledger.entries.slice(0, ledger.entries.length - shown.length).map(entry => entry.id);
  assert.ok(shown.length > 25 && omitted.length > 0);
  assert.deepEqual([...omitted, ...shown], ledger.entries.map(entry => entry.id));
  assert.equal(view.rulingOmissions, `${omitted.length} older rulings omitted: ${omitted.join(', ')}`);
});

test('rulings sharing a long prefix retain their full text and individual ids across reruns', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-full-rulings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const location = { state: join(root, 'factory.sqlite'), intake: 'intake', key: 'ticket' };
  const prefix = 'Retain the original export format. '.repeat(16);
  const instructions = [`${prefix}\nExcept for dates.`, `${prefix}\nExcept for amounts.`];
  const batch = { instructions, briefRevision: 2, run: 'earlier-run' };
  await recordFindingsRulings(location, batch);
  await recordFindingsRulings(location, batch);
  const first = JSON.parse(readInitialFindingsRulings(location).text);
  assert.deepEqual(first.entries.map(({ id, summary }: {id: string; summary: string}) => [id, summary]),
    [['F1', instructions[0]], ['F2', instructions[1]]]);
  assert.equal(first.rulingOmissions, undefined);

  await recordFindingsRulings(location, { ...batch, instructions: ['New rule. '.repeat(3180)] });
  const bounded = JSON.parse(readInitialFindingsRulings(location).text);
  assert.deepEqual(bounded.entries.map(({ id }: {id: string}) => id), ['F3']);
  assert.equal(bounded.rulingOmissions, '2 older rulings omitted: F1, F2');
});

test('ledger notes are read only when well formed and only for a rejection', () => {
  assert.deepEqual(ledgerNotes([{ finding: 1, class: ' a | b | c ', repeatOf: 'F1', historicalUnavailable: true }, { finding: 3 }, { finding: 'x' }, null], 2),
    [{ finding: 1, class: 'a | b | c', repeatOf: 'F1', historicalUnavailable: true }]);
  const result = { candidate: 'abc', pass: false, findings: ['x'], evidence: [], ledger: [{ finding: 1, class: 'k' }] };
  assert.deepEqual(sourceVerdict({ directory: 'd' }, 'abc', 'base', false, ['x'], result, false).ledger, [{ finding: 1, class: 'k' }]);
  assert.equal('ledger' in sourceVerdict({ directory: 'd' }, 'abc', 'base', true, [], { ...result, pass: true }, false), false);
});

test('concurrent outcomes of one ticket append to the stored ledger without losing entries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-ledger-store-'));
  const location = { state: join(root, 'factory.sqlite'), intake: 'i', key: 'outcome' };
  await recordFindingsRulings(location, { instructions: ['Settled: keep the old format'], briefRevision: 2, run: 'a' });
  const views: LedgerView[] = await Promise.all(Array.from({ length: 8 }, (_, index) => recordFindingsRejection(location,
    { run: 'run-' + index, round: 1, briefRevision: 2, candidate: 'c' + index, findings: ['Restore keeps old proof'], notes: [{ finding: 1, class: boundary }] })));
  assert.deepEqual(views.map(view => view.recurring?.count), Array(8).fill(1));
  const retried = await recordFindingsRejection(location, { run: 'run-0', round: 1, briefRevision: 2, candidate: 'c0', findings: ['Restore keeps old proof'], notes: [{ finding: 1, class: boundary }] });
  assert.equal(JSON.parse(retried.text).entries.length, 9, 'one ruling and eight rejections, the retry added nothing');
  const upgraded:LedgerView = await recordFindingsRejection(location,
    {run:'new-worker',round:1,briefRevision:2,findings:['Restore keeps old proof'],notes:[{finding:1,class:boundary,readingPoint:'restore'}]});
  assert.equal(upgraded.triage,undefined,'retained findings without a reading point do not establish recurrence');
  assert.equal(JSON.parse(upgraded.text).entries.at(-1).id,'F10');
  const confirmed:LedgerView = await recordFindingsRejection(location,
    {run:'another-worker',round:1,briefRevision:2,findings:['Restore keeps an expired proof'],notes:[{finding:1,class:boundary,readingPoint:'restore'}]});
  assert.equal(confirmed.triage?.kind,'recurring');
});

test('after an owner decision, a rejection in the same round number is a new rejection, not a retry', () => {
  const held = recordRejection(emptyLedger(), { run: 'r1', round: 1, briefRevision: 1, candidate: 'a', findings: ['The original RED run was never captured'],
    notes: [{ finding: 1, historicalUnavailable: true }] });
  assert.equal(held.view.historicalOnly, true);
  const decided = recordRulings(held.ledger, ['A failing run on the pre-fix commit is accepted as RED evidence.'], 2, 'r1');
  const fresh = recordRejection(decided, { run: 'r1', round: 1, briefRevision: 2, candidate: 'a', findings: ['CSV drops a row'], notes: [] });
  assert.equal(fresh.view.historicalOnly, false, 'the settled historical decision is not asked again');
  assert.equal(fresh.view.decision, undefined);
  assert.ok(fresh.ledger.entries.some(entry => entry.summary === 'CSV drops a row'), 'the new finding is recorded');
});

test('recurrence counts per mechanism, a bare kind is too coarse to count, and a ruling restarts its class', () => {
  const feed = 'boundary: Feed pubDate parsing', registry = 'boundary: Registry filing selection';
  let ledger = emptyLedger();
  const reject = (round: number, briefRevision: number, classes: string[]) => {
    const recorded = recordRejection(ledger, { run: 'r1', round, briefRevision, candidate: 'c' + round + briefRevision,
      findings: classes.map((_, index) => 'finding ' + index), notes: classes.map((cls, index) => ({ finding: index + 1, class: cls, readingPoint: cls })) });
    ledger = recorded.ledger;
    return recorded.view.recurring;
  };
  assert.deepEqual(reject(1, 1, [feed]), { class: feed, count: 1 });
  assert.deepEqual(reject(2, 1, [registry]), { class: registry, count: 1 }, 'another mechanism of the same kind is another class');
  assert.equal(reject(3, 1, ['boundary']), undefined, 'a bare kind names no mechanism and is not counted');
  assert.deepEqual(reject(4, 1, [feed]), { class: feed, count: 2 });
  assert.deepEqual(reject(5, 1, [feed]), { class: feed, count: 3 });
  // The ruling settles the Feed class: its count restarts, so the next Feed finding gets a repair under the new rule.
  ledger = recordRulings(ledger, ['Accepted format: RFC 1123 with a four-digit year and a numeric offset.'], 2, 'r1', { settles: feed, by: 'orchestrator' });
  const ruling = ledger.entries.at(-1)!;
  assert.equal(ruling.status, 'settled-by-orchestrator');
  assert.equal(ruling.class, feed);
  assert.match(ledgerText(ledger), /settled-by-orchestrator/);
  assert.deepEqual(reject(1, 2, [feed]), { class: feed, count: 1 });
  assert.deepEqual(reject(2, 2, [registry]), { class: registry, count: 2 }, 'a ruling restarts only the class it settles');
  // An owner ruling that names no class restarts every class.
  ledger = recordRulings(ledger, ['Owner: keep the old format.'], 3, 'r1');
  assert.deepEqual(reject(1, 3, [registry]), { class: registry, count: 1 });
});

test('an undefined sentence format routes immediately and an active ruling routes its first recurrence', () => {
  const cls = 'boundary: summary sentence parsing';
  const notes = ledgerNotes([{finding:1,class:cls,kind:'undefined-term',term:'one sentence',inputClass:'summaries with internal punctuation'}],1);
  const reject = {run:'run',round:1,briefRevision:1,findings:['Summary with an abbreviation was refused'],notes};
  const first = recordRejection(emptyLedger(),reject);
  assert.equal(first.view.triage?.kind,'undefined-term');
  assert.match(first.view.triage!.reason,/one sentence.*internal punctuation/);
  const second = recordRejection(first.ledger,{...reject,round:2,notes:[{finding:1,class:cls,term:'one sentence'}]});
  assert.equal(second.view.triage?.kind,'recurring');
  const decided = recordRulings(first.ledger,['Only end punctuation counts'],2,'run',{settles:cls});
  const after = recordRejection(decided,{...reject,round:2,briefRevision:2,notes:[{finding:1,class:cls,term:'one sentence'}]});
  assert.equal(after.view.triage?.kind,'after-ruling');
  assert.match(after.view.text,/Only end punctuation counts/);
  assert.deepEqual(ledgerNotes([{finding:1,class:cls,kind:'undefined-term',term:'one sentence'}],1),
    [{finding:1,class:cls,term:'one sentence',kind:'undefined-term',inputClass:'the inputs its finding names'}],
    'an undefined term without its input family is still an undefined term');
});

test('bounded recurrence needs the same class and reading point or named term', () => {
  const reject=(ledger:ReturnType<typeof emptyLedger>,round:number,finding:string,cls:string,repeatOf?:string,readingPoint?:string)=>
    recordRejection(ledger,{run:'run',round,briefRevision:1,findings:[finding],notes:[{finding:1,class:cls,repeatOf,readingPoint}]});
  const first=reject(emptyLedger(),1,'Date reader accepts invalid dates','validation');
  const second=reject(first.ledger,2,'Amount writer emits invalid totals','validation','F1');
  assert.equal(second.view.triage,undefined);
  const reader=reject(second.ledger,3,'Date reader accepts invalid dates','validation: readDate',undefined,'readDate');
  const writer=reject(reader.ledger,4,'Amount writer emits invalid totals','validation: writeAmount','F3','writeAmount');
  assert.equal(writer.view.triage,undefined,'an explicit different reading point cannot inherit another class');
  const repeated=reject(writer.ledger,5,'Date reader accepts another invalid date','validation: readDate',undefined,'readDate');
  assert.equal(repeated.view.triage?.kind,'recurring');
});

test('a date-reader finding and an amount-writer finding do not recur under boundary: validation', () => {
  const reject=(ledger:ReturnType<typeof emptyLedger>,round:number,finding:string,readingPoint:string,repeatOf?:string)=>
    recordRejection(ledger,{run:'run',round,briefRevision:1,findings:[finding],
      notes:ledgerNotes([{finding:1,class:'boundary: validation',readingPoint,repeatOf}],1)});
  const reader=reject(emptyLedger(),1,'Date reader accepts invalid dates','readDate');
  const writer=reject(reader.ledger,2,'Amount writer emits invalid totals','writeAmount','F1');
  assert.equal(writer.view.triage,undefined);
  assert.equal(writer.ledger.entries[1]!.repeatOf,undefined);
  const repeat=reject(writer.ledger,3,'Date reader accepts another invalid date','readDate','F1');
  assert.equal(repeat.view.recurring?.count,2);
  assert.equal(repeat.view.triage?.kind,'recurring');
});

// A second review whose finding is an object that names the undefined term, and its
// note reuses the class label of the fixed first finding and puts a class where `kind` belongs.
const gapsCriterion='For text output, the CLI appends a `Gaps` section after the report.';
const firstGapsReview={run:'run',round:1,briefRevision:1,candidate:'c1',findings:['`--total-only` returns before the requested Gaps section is appended.'],
  notes:ledgerNotes([{finding:1,class:'consequence: --total-only omits requested gap section',readingPoint:'text output after report',acceptance:gapsCriterion}],1)};
const secondGapsVerdict={candidate:'c2',pass:false,summary:'With `--top`, the CLI prints the Gaps section before the top transaction list.',
  findings:[{acceptance:gapsCriterion,kind:'undefined-term',term:'after the report',
    inputClass:'text output modes that append additional transaction-list output after the report, including `--top`',
    input:'An ordinary call combining `--min-date-gap DAYS` and `--top N` prints the `Gaps` section before the top transaction list.'}],
  ledger:[{finding:1,class:'consequence: --total-only omits requested gap section',readingPoint:'text output after report',
    kind:'boundary: Gaps section placement relative to later --top output',acceptance:gapsCriterion}],evidence:[]};

test('a finding the Verifier returns as an object reaches the ledger with its text and its undefined term', () => {
  const findings=verdictFindings(secondGapsVerdict.findings);
  assert.equal(findings.length,1,'the object is one blocking finding');
  assert.match(findings[0]!,/--top N` prints the `Gaps` section before the top transaction list/);
  assert.match(findings[0]!,/Undefined term: "after the report"/);
  assert.deepEqual(verdictFindings(['  plain  ',{},null,7,{summary:'Named'}]),['plain','Named']);
  const verdict=sourceVerdict({directory:'d'},'c2','base',false,findings,secondGapsVerdict,false);
  assert.deepEqual(verdict.ledger?.[0]&&{kind:verdict.ledger[0].kind,term:verdict.ledger[0].term},{kind:'undefined-term',term:'after the report'});
  const first=recordRejection(emptyLedger(),firstGapsReview);
  const second=recordRejection(first.ledger,{run:'run',round:4,briefRevision:1,candidate:'c2',findings:verdict.findings,notes:verdict.ledger??[]});
  const entries=JSON.parse(second.view.text).entries as {id:string;status:string;summary:string;undefinedTerm?:{term:string}}[];
  assert.deepEqual(entries.map(entry=>[entry.id,entry.status]),[['F1','fixed'],['F2','open']]);
  assert.match(entries[1]!.summary,/--top N/,'the current finding is carried with its own text');
  assert.equal(entries[1]!.undefinedTerm?.term,'after the report');
  assert.equal(second.view.triage?.kind,'undefined-term');
  assert.match(second.view.triage!.reason,/does not define "after the report"/);
});

test('a finding whose note is missing or malformed is carried as an unclassified current finding', () => {
  const findings=verdictFindings([{evidence:'The export drops the header row.'},'The import accepts an empty file.']);
  const verdict=sourceVerdict({directory:'d'},'c1','base',false,findings,{findings,ledger:[{finding:'one',class:7},'note']},false);
  const recorded=recordRejection(emptyLedger(),{run:'run',round:1,briefRevision:1,candidate:'c1',findings:verdict.findings,notes:verdict.ledger??[]});
  const entries=JSON.parse(recorded.view.text).entries as {status:string;class:string;summary:string}[];
  assert.deepEqual(entries.map(entry=>entry.status),['open','open']);
  assert.deepEqual(entries.map(entry=>entry.summary),['The export drops the header row.','The import accepts an empty file.']);
  assert.ok(entries.every(entry=>entry.class.startsWith('unclassified: ')));
});

test('a reused class label with another term or reading point is a new finding, not a repeat', () => {
  // The second review reused the first finding's class label and reading point for a finding about an undefined term.
  const findings=verdictFindings(secondGapsVerdict.findings);
  const verdict=sourceVerdict({directory:'d'},'c2','base',false,findings,secondGapsVerdict,false);
  const first=recordRejection(emptyLedger(),firstGapsReview);
  const second=recordRejection(first.ledger,{run:'run',round:4,briefRevision:1,candidate:'c2',findings:verdict.findings,notes:verdict.ledger??[]});
  assert.deepEqual(second.view.recurring,{class:'undefined term: after the report',count:1});
  assert.equal(second.view.triage?.kind,'undefined-term','the undefined term goes to triage as itself, not as a recurring class');
  assert.doesNotMatch(second.view.triage!.reason,/rejected 2 rounds/);

  const cls='boundary: report layout';
  const reject=(ledger:ReturnType<typeof emptyLedger>,round:number,note:object)=>
    recordRejection(ledger,{run:'run',round,briefRevision:1,findings:['finding '+round],notes:ledgerNotes([{finding:1,class:cls,...note}],1)});
  const one=reject(emptyLedger(),1,{readingPoint:'formatReport',term:'section order'});
  const otherTerm=reject(one.ledger,2,{readingPoint:'formatReport',term:'column width'});
  assert.equal(otherTerm.view.recurring?.count,1,'the same reading point with another named term is another point');
  assert.equal(otherTerm.view.triage,undefined);
  const claimed=reject(one.ledger,2,{readingPoint:'formatReport',term:'column width',repeatOf:'F1'});
  assert.equal(JSON.parse(claimed.view.text).entries[1].status,'open','repeatOf does not make another term a repeat');
  const otherPoint=reject(one.ledger,2,{readingPoint:'formatTop'});
  assert.equal(otherPoint.view.recurring?.count,1);
  const sameTerm=reject(one.ledger,2,{readingPoint:'formatTop',term:'section order'});
  assert.equal(sameTerm.view.triage?.kind,'recurring','the same class and named term is the repeat the Verifier instructions define');
  const samePoint=reject(reject(emptyLedger(),1,{readingPoint:'formatReport'}).ledger,2,{readingPoint:'formatReport'});
  assert.equal(samePoint.view.triage?.kind,'recurring');
});

test('an undefined term under a label that belongs to another finding gets a class named by its term', () => {
  const findings=verdictFindings(secondGapsVerdict.findings);
  const verdict=sourceVerdict({directory:'d'},'c2','base',false,findings,secondGapsVerdict,false);
  const second=recordRejection(recordRejection(emptyLedger(),firstGapsReview).ledger,
    {run:'run',round:4,briefRevision:1,candidate:'c2',findings:verdict.findings,notes:verdict.ledger??[]});
  assert.equal(second.view.triage?.class,'undefined term: after the report','triage and the hold are not handed the label of the fixed finding');
  assert.equal(JSON.parse(second.view.text).entries[1].class,'undefined term: after the report');
  // A label of its own, or one already used for the same term, is kept.
  const own=ledgerNotes([{finding:1,class:'boundary: summary sentence parsing',kind:'undefined-term',term:'one sentence',inputClass:'summaries'}],1);
  const first=recordRejection(emptyLedger(),{run:'run',round:1,briefRevision:1,candidate:'c1',findings:['Refused'],notes:own});
  assert.equal(first.view.triage?.class,'boundary: summary sentence parsing');
  const again=recordRejection(first.ledger,{run:'run',round:2,briefRevision:1,candidate:'c2',findings:['Refused again'],notes:own});
  assert.equal(JSON.parse(again.view.text).entries[1].class,'boundary: summary sentence parsing');
});
