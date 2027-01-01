// What the findings ledger decides: which finding is a repeat, what a decision settles, and when the owner is asked.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {capFollowUps,classRepairInstruction,emptyLedger,LEDGER_HEADER,ledgerForRun,ledgerNotes,ledgerText,ownerChangedRules,recordRejection,recordRulings,reviewNotes,
  revokeRuling,rulingsView,upsertDecision,verdictFindings,verdictLedger,wrongResults,type FindingsLedger} from '../src/checks/findings-ledger.ts';

const CLASS='boundary: date parsing',OTHER='format: file name';
type Note=Parameters<typeof recordRejection>[1]['notes'][number];
type Decision=Parameters<typeof upsertDecision>[1];
/** One rejection with a finding for each note; candidate and round follow from the number. */
const reject=(ledger:FindingsLedger,round:number,notes:Partial<Note>[],extra:Partial<Parameters<typeof recordRejection>[1]>={},decisionRun?:string)=>
  recordRejection(ledger,{run:'r',round,briefRevision:1,candidate:'c'+round,findings:notes.map((_,index)=>`Finding ${round}.${index+1}`),
    notes:notes.map((note,index)=>({finding:index+1,...note})),...extra},decisionRun);
const at={class:CLASS,readingPoint:'readDate'},elsewhere={class:OTHER,readingPoint:'writeFile'};
const statuses=(ledger:FindingsLedger)=>ledger.entries.map(entry=>entry.status);
const decision=(id:string,extra:Partial<Decision>={}):Decision=>({id,kind:'rule',status:'active',by:'owner',at:'2026-12-01T10:00:00Z',title:'T '+id,text:'Text '+id,...extra});

test('a ruling is recorded once for each run and brief, and again for another one',()=>{
  let ledger=recordRulings(emptyLedger(),['Keep it'],1,'a');
  for(const [brief,run,count] of [[1,'a',1],[2,'a',2],[1,'b',3],[1,'b',3]] as const){
    ledger=recordRulings(ledger,['Keep it'],brief,run);
    assert.equal(ledger.entries.length,count,`${run}/${brief}`);
  }
  const found=reject(emptyLedger(),0,[at]).ledger,finding=found.entries[0]!;
  assert.equal(recordRulings(found,[finding.summary],1,'r').entries.length,2,'a finding with the same words is no ruling');
});

test('withdrawing a decision takes back that one only, and says when',()=>{
  let ledger=reject(emptyLedger(),1,[at]).ledger;
  for(const id of ['D1','D2'])ledger=upsertDecision(recordRulings(ledger,['Text '+id],2,'r',{settles:CLASS,decision:id}),decision(id));
  const once=revokeRuling(ledger,'D1','2026-12-02T10:00:00Z');
  assert.deepEqual(statuses(once),['open','revoked','settled-by-owner']);
  assert.deepEqual(once.decisions,[{...decision('D1'),status:'revoked',revokedAt:'2026-12-02T10:00:00Z'},decision('D2')]);
  assert.deepEqual(revokeRuling(once,'D1','2026-12-03T10:00:00Z').decisions,once.decisions,'the first time stands');
  assert.equal(rulingsView(once).rulings,true);
  assert.equal(rulingsView(revokeRuling(once,'D2','2026-12-02T10:00:00Z')).rulings,false);
  assert.equal(rulingsView(once).historicalOnly,false);
  // With its ruling gone the class counts from the start again.
  const both=revokeRuling(once,'D2','2026-12-02T10:00:00Z');
  assert.equal(reject(ledger,2,[at]).view.recurring?.count,1);
  assert.equal(reject(both,2,[at]).view.recurring?.count,2);
});

test('a decision recorded again replaces itself, keeps its comment and leaves the others',()=>{
  const ledger=[decision('D1',{commented:true}),decision('D2')].reduce(upsertDecision,emptyLedger());
  assert.deepEqual(upsertDecision(ledger,decision('D1',{title:'New'})).decisions,[decision('D1',{commented:true,title:'New'}),decision('D2')]);
  assert.deepEqual(upsertDecision(ledger,decision('D2',{title:'New'})).decisions,[decision('D1',{commented:true}),decision('D2',{title:'New'})]);
});

test('only a narrowing of another run is left out for this run',()=>{
  const ledger=[decision('D1',{kind:'narrow',approvedFor:{run:'old',briefRevision:1}}),decision('D2',{kind:'narrow',approvedFor:{run:'new',briefRevision:1}}),decision('D3')]
    .reduce((sum,item)=>upsertDecision(recordRulings(sum,[item.text],1,'old',{decision:item.id}),item),recordRulings(emptyLedger(),['Without a decision'],1,'old'));
  const seen=(run:string|null|undefined)=>{const {entries,decisions}=ledgerForRun(ledger,run);return [entries.map(entry=>entry.decision),decisions?.map(item=>item.id)];};
  assert.deepEqual(seen('new'),[[undefined,'D2','D3'],['D2','D3']]);
  assert.deepEqual(seen('old'),[[undefined,'D1','D3'],['D1','D3']]);
  assert.deepEqual(seen(null),[[undefined,'D3'],['D3']],'a run that has not started has approved none');
  assert.equal(ledgerForRun(ledger,undefined),ledger);
});

test('an open finding is fixed by another candidate, not by the same one, and a repeat keeps its origin open',()=>{
  const first=reject(emptyLedger(),1,[at,elsewhere]).ledger;
  assert.deepEqual(statuses(reject(first,2,[{}]).ledger),['fixed','fixed','open']);
  assert.deepEqual(statuses(reject(first,2,[{}],{candidate:'c1'}).ledger),['open','open','open']);
  const repeated=reject(first,2,[{...at,repeatOf:'F1'}]).ledger;
  assert.deepEqual(statuses(repeated),['open','fixed','repeat-of']);
  assert.deepEqual(statuses(reject(repeated,3,[{}]).ledger),['fixed','fixed','fixed','open']);
  // A repeat has to name the same class and the same point.
  for(const note of [{...at,class:OTHER},{...at,readingPoint:'elsewhere'},{class:CLASS},{readingPoint:'readDate'}])
    assert.equal(reject(first,2,[{...note,repeatOf:'F1'}]).ledger.entries.at(-1)!.status,'open',JSON.stringify(note));
  assert.deepEqual(reject(first,2,[{},at],{notes:[{finding:2,...at}]}).ledger.entries.slice(2).map(entry=>[entry.class,entry.readingPoint]),
    [['unclassified: Finding 2.1',undefined],[CLASS,'readDate']],'a note belongs to the finding it numbers');
});

test('a point is the same by its named term, else by its reading point, and an undefined term only by its term',()=>{
  const term={kind:'undefined-term' as const,term:'week',inputClass:'dates'};
  const same=(before:Partial<Note>,now:Partial<Note>)=>reject(reject(emptyLedger(),1,[{class:CLASS,...before}]).ledger,2,[{class:CLASS,...now}]).view.recurring?.count===2;
  const point={readingPoint:'readDate'};
  assert.ok(same(point,point));
  assert.ok(same({term:'week'},{term:'week'}));
  assert.ok(same({...point,term:'week'},point),'only one names a term, so the reading point decides');
  assert.ok(same(point,{...point,term:'week'}));
  assert.ok(!same({...point,term:'week'},{...point,term:'month'}));
  assert.ok(!same({},{}),'nothing named is never the same');
  assert.ok(!same({...point,...term},point));
  assert.ok(same({...point,...term},{term:'week'}));
  // The label already belongs to the first finding, so an undefined term gets a class of its own.
  const taken=reject(reject(emptyLedger(),1,[at]).ledger,2,[{...at,...term}]);
  assert.equal(taken.ledger.entries[1]!.class,'undefined term: week');
  assert.equal(taken.view.triage?.reason,'The ticket does not define "week" for dates.');
  for(const [given,expected] of [[{},'format: week'],[{class:'boundary'},'format: week'],[{class:OTHER},OTHER]] as const)
    assert.equal(reject(reject(emptyLedger(),1,[at]).ledger,2,[{...term,...given}]).ledger.entries[1]!.class,expected,'another label is free to use');
  // A class that this very term already has stays its class, whoever else uses the label, and a withdrawn rule is no finding.
  const week=reject(emptyLedger(),1,[{class:CLASS,...term}]).ledger,ruled=recordRulings(week,['Rule'],1,'r',{settles:CLASS,decision:'D1'});
  assert.deepEqual(reject(revokeRuling(ruled,'D1','2026-12-02T10:00:00Z'),2,[{class:CLASS,...term}]).view.recurring,{class:CLASS,count:2});
  const shared=reject(ruled,2,[at]).ledger;
  assert.equal(reject(shared,3,[{class:CLASS,...term}]).view.triage?.kind,'after-ruling');
  const claimed=reject(reject(emptyLedger(),1,[{...at,...term}]).ledger,2,[{...at,repeatOf:'F1'}]).ledger;
  assert.equal(claimed.entries[1]!.status,'open','the same reading point does not repeat an undefined term');
});

test('a class recurs by its own rounds only, and the one with most rounds is named',()=>{
  const ledger=reject(reject(emptyLedger(),1,[at,elsewhere]).ledger,2,[at]).ledger;
  assert.deepEqual(reject(ledger,3,[elsewhere,at]).view.recurring,{class:CLASS,count:3});
  assert.deepEqual(reject(ledger,3,[at,elsewhere]).view.recurring,{class:CLASS,count:3});
  assert.deepEqual(reject(ledger,3,[elsewhere]).view.recurring,{class:OTHER,count:2});
  assert.equal(reject(emptyLedger(),1,[{...at,class:'boundary'}]).view.recurring,undefined,'a bare kind is not counted');
  const gone=reject(emptyLedger(),1,[{...at,historicalUnavailable:true}]);
  assert.equal(gone.view.recurring,undefined);
  assert.equal(reject(gone.ledger,2,[at]).view.recurring?.count,1,'lost evidence is no earlier round');
});

test('a problem that returns after a rule for it goes to triage as that, any other does not',()=>{
  const ruled=(notes:Partial<Note>[],settles=CLASS)=>recordRulings(reject(emptyLedger(),1,notes).ledger,['The rule'],2,'r',{settles,decision:'D1'});
  const kind=(ledger:FindingsLedger,note:Partial<Note>)=>reject(ledger,2,[note],{briefRevision:2}).view.triage?.kind;
  const returned=reject(ruled([elsewhere,at]),2,[at],{briefRevision:2}).view.triage;
  assert.deepEqual(returned,{kind:'after-ruling',class:CLASS,reason:'The same problem returned after a rule was applied: Finding 2.1'});
  assert.equal(kind(ruled([at]),{...at,readingPoint:'elsewhere'}),undefined,'another point');
  assert.equal(kind(ruled([elsewhere]),at),undefined,'the rule came before the first such finding');
  assert.equal(kind(ruled([at],OTHER),{...at,readingPoint:'elsewhere'}),undefined,'a rule for another class');
  assert.equal(kind(recordRulings(emptyLedger(),['The rule'],1,'r',{settles:CLASS}),at),undefined);
  assert.equal(kind(ruled([{...elsewhere,readingPoint:'readDate'}]),at),undefined,'the same point of another class');
});

test('only a contradiction of a decision that still stands goes to the owner',()=>{
  const ledger=revokeRuling([decision('D1'),decision('D2')].reduce(upsertDecision,reject(emptyLedger(),1,[at],{acceptance:['A']}).ledger),'D2','2026-12-02T10:00:00Z');
  const said=(id:string)=>reject(ledger,2,[{},{...elsewhere,acceptance:'A',contradicts:{decision:id,cites:'Line 3'}}],{acceptance:['A']}).view;
  assert.deepEqual(said('D1').contradicted,{decision:'D1',cites:'Line 3',finding:'Finding 2.2'});
  assert.equal(said('D2').contradicted,undefined,'it was withdrawn');
  assert.equal(said('D3').contradicted,undefined);
  const alone=(id:string)=>reject(ledger,2,[{...elsewhere,acceptance:'A',contradicts:{decision:id,cites:'Line 3'}}],{acceptance:['A']}).view;
  assert.equal(alone('D2').narrowing?.rounds,1);
  assert.equal(alone('D1').narrowing,undefined,'the owner is asked about the contradiction, not about less work');
});

test('the owner is asked for lost evidence only when nothing else is open in the review',()=>{
  const lost={historicalUnavailable:true as const};
  const only=reject(reject(emptyLedger(),1,[at]).ledger,2,[lost,lost]).view;
  assert.equal(only.historicalOnly,true);
  assert.equal(only.unprovable,'F3: Finding 2.2');
  assert.match(only.decision!,/\(F3: Finding 2\.2\)/);
  assert.equal(reject(emptyLedger(),1,[lost,at]).view.historicalOnly,false);
  assert.equal(reject(emptyLedger(),1,[]).view.historicalOnly,false,'a rejection without findings has lost no evidence');
});

test('less work is offered only for new, criterion-bound findings of this brief, round after round',()=>{
  const bound=(round:number,extra:Partial<Note>={})=>({class:`state: ${round}`,readingPoint:'p'+round,acceptance:'A',...extra}),acceptance=['A'];
  const start=reject(emptyLedger(),1,[bound(1)],{acceptance}).ledger;
  const next=(notes:Partial<Note>[],extra:object={},ledger=start)=>reject(ledger,2,notes,{acceptance,...extra}).view.narrowing;
  assert.deepEqual(next([bound(2),bound(3)]),{rounds:2,findings:[{id:'F2',summary:'Finding 2.1',acceptance:'A'},{id:'F3',summary:'Finding 2.2',acceptance:'A'}]});
  for(const [name,note] of [['no criterion',{acceptance:undefined}],['a criterion of its own',{acceptance:'B'}],['no class',{class:undefined}],['lost evidence',{historicalUnavailable:true as const}]] as const){
    assert.equal(next([bound(2),bound(3,note)]),undefined,name);
    assert.equal(next([bound(3,note),bound(2)]),undefined,name);
  }
  assert.equal(next([bound(2)],{acceptance:undefined}),undefined);
  assert.equal(next([bound(2)],{findings:['Finding 1.1']}),undefined,'the same words again are no new finding');
  assert.equal(next([bound(2)],{briefRevision:2})?.rounds,1,'an earlier brief does not count');
  assert.equal(next([bound(2)],{run:'other'})?.rounds,1,'nor does an earlier run');
  assert.deepEqual(next([bound(2)],{candidate:'c1'})?.findings.map(({id})=>id),['F1','F2'],'what the same candidate still has open stays listed');
  const ruled=revokeRuling(recordRulings(start,['Rule'],1,'r',{decision:'D1'}),'D1','2026-12-02T10:00:00Z');
  assert.equal(next([bound(2)],{},ruled)?.rounds,2,'neither a ruling nor a withdrawn one is a round');
  assert.equal(next([bound(2)],{},recordRulings(start,['Rule'],1,'r'))?.rounds,2);
});

test('notes are read field by field, and what is not well formed is left out',()=>{
  const read=(note:object)=>ledgerNotes([{finding:1,...note}],1)[0];
  assert.deepEqual(read({summary:'  a\n b ',class:7,term:' ',whyNotEarlier:'w',inputClass:'i'}),{finding:1,summary:'a b',whyNotEarlier:'w'});
  assert.deepEqual(read({acceptance:' A '}),{finding:1,acceptance:'A'});
  assert.equal(read({acceptance:'x'.repeat(2000)})?.acceptance?.length,2000);
  assert.equal(read({acceptance:'x'.repeat(2001)})?.acceptance,undefined,'a cut criterion would match none');
  assert.equal(read({summary:'x'.repeat(400)})?.summary?.length,300);
  assert.deepEqual(read({contradicts:{decision:'D1',cites:'Line 3'}}),{finding:1,contradicts:{decision:'D1',cites:'Line 3'}});
  for(const contradicts of [{decision:'D1'},{cites:'Line 3'},{},'D1'])assert.deepEqual(read({contradicts}),{finding:1});
  assert.deepEqual(ledgerNotes([{finding:0},{finding:2},{finding:1.5},'x',7],1),[]);
  assert.deepEqual(ledgerNotes({finding:1},1),[]);
  assert.equal(ledgerNotes(Array.from({length:50},()=>({finding:1})),1).length,40);
});

test('what a finding says about itself fills its note, and replaces it only where the finding names an undefined term',()=>{
  const said={summary:'S',class:'own',term:'week',inputClass:'dates',acceptance:7};
  assert.deepEqual(verdictLedger([{finding:2,class:'given'}],['First',said]),[{finding:2,class:'given',term:'week',inputClass:'dates'}]);
  assert.deepEqual(verdictLedger(undefined,[{},said]),[{finding:1,class:'own',term:'week',inputClass:'dates'}],'an unreadable finding has no number');
  assert.deepEqual(verdictLedger([{finding:1,term:'old',kind:'boundary'}],[{...said,kind:'undefined-term',inputClass:undefined}]),[{finding:1,term:'week',kind:'undefined-term',class:'own'}]);
  const settled=[{finding:1,term:'old',kind:'undefined-term'}];
  assert.deepEqual(verdictLedger(settled,[{summary:'S',term:'week',kind:'undefined-term'}]),settled);
  assert.deepEqual(verdictFindings([{summary:' S ',acceptance:' A ',term:' T '},{code:' x ',case:'none',line:3},{code:' '},['x']]),['S Undefined term: "T". Acceptance: A','code: x; case: none']);
  assert.deepEqual(verdictFindings('x'),[]);
});

test('notes of a review are trimmed, counted once and kept to the first five',()=>{
  assert.deepEqual(capFollowUps([' a ','a','',' ','b','c','d','e','f','g']),{followUps:['a','b','c','d','e'],dropped:2});
  assert.deepEqual(capFollowUps(['a']),{followUps:['a'],dropped:0});
  assert.deepEqual(reviewNotes([' a ',{kind:'idea',note:' b '},{summary:'c'},{note:7},null,' ']),[{kind:undefined,note:'a'},{kind:'idea',note:'b'},{kind:undefined,note:'c'}]);
  assert.equal(wrongResults({followUps:['x'.repeat(1000)]})[0]!.length,900);
});

test('the text for a prompt has every ruling, the latest findings and the class in focus, in their order',()=>{
  let ledger=recordRulings(reject(emptyLedger(),0,[at]).ledger,['Rule'],1,'r');
  for(let round=1;round<=50;round++)ledger=reject(ledger,round,[{}]).ledger;
  const read=(focus?:string)=>JSON.parse(ledgerText(ledger,focus)) as {omitted:number;entries:{id:string;run?:string}[]};
  const plain=read(),focused=read(CLASS.toUpperCase());
  assert.deepEqual([plain.omitted,plain.entries.length,plain.entries[0]!.id,plain.entries[1]!.id,plain.entries.at(-1)!.id],[12,40,'F2','F14','F52']);
  assert.deepEqual([focused.omitted,focused.entries.length,focused.entries[0]!.id],[11,41,'F1']);
  assert.ok(plain.entries.every(entry=>entry.run===undefined));
});

test('the owner alone changes a recorded rule, by its name, or by its number while the words are in this run',()=>{
  const words='Change the recorded invariant 2: allow it.',named='Change the recorded invariant MONEY-003: allow it.';
  const rules=[{index:1,rule:'a'},{index:2,rule:'b'},{index:3,id:'MONEY-003',rule:'c'}];
  const input=(ledger:FindingsLedger,before='')=>before+LEDGER_HEADER+ledgerText(ledger)+'\nMore text';
  const ruled=(text:string,by:'owner'|'orchestrator'='owner')=>recordRulings(emptyLedger(),[text],1,'r',{by,decision:'D1'});
  assert.deepEqual(ownerChangedRules(input(ruled(words),words),rules),[2]);
  assert.deepEqual(ownerChangedRules(input(ruled(words)),rules),[],'the number may belong to another rule by now');
  assert.deepEqual(ownerChangedRules(input(ruled(named)),rules),[3]);
  assert.deepEqual(ownerChangedRules(input(ruled(named,'orchestrator'),named),rules),[]);
  assert.deepEqual(ownerChangedRules(input(revokeRuling(ruled(named),'D1','2026-12-02T10:00:00Z'),named),rules),[]);
  assert.deepEqual([ownerChangedRules(undefined,rules),ownerChangedRules(words,rules)],[[],[]]);
  assert.match(classRepairInstruction({class:CLASS,count:3}),/^This is the repeated round/);
});
