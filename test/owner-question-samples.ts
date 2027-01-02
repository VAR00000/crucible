import type {EarlierQuestion,OpenQuestion,QuestionKind} from '../src/contracts/owner-question.ts';

/** One question of a kind, as the workflow asks it. */
export interface QuestionSample {
  now:OpenQuestion;
  /** The same question as Crucible 1.5.8 recorded it, with its facts in its sentences. */
  before:EarlierQuestion&{id:string};
  /** Whether the same work can go on or be checked again. */
  again?:'recheck'|'go-on';
  /** It takes the owner's own words. */
  words:boolean;
  /** Who asks: a ticket, one ticket of a goal that is not started yet, or the goal as a whole. */
  by:'ticket'|'goal-ticket'|'goal';
}

const answer=(id:string,label:string,extra={})=>({id,label,consequence:label+'.',amendment:'Owner: '+label+'.',...extra});
const passages=['A price is rounded up.','A price is rounded down.'];
const review='Restore the reviewer or its evidence, then Re-check.';
const twice=[answer('A1','Join the two',{recommended:true}),answer('A2','Keep what is already delivered')];
const close={question:'This ticket is already satisfied. Close it or run it anyway?',why:'The Verifier confirmed it.',suggestions:[answer('close','Close ticket'),answer('dispatch','Run it anyway')]};
const id='H1';

/** Every kind of question. A new kind does not compile until it is here, and then every test that reads these covers it. */
export const questionSamples:Record<QuestionKind,QuestionSample>={
  'check-failed':{by:'ticket',again:'recheck',words:true,
    now:{id,kind:'recheck',cause:{kind:'check-failed',setup:true},reason:'Its full check (full) failed. Restore the missing tool or dependencies, then Re-check.',findings:['full: tsc is missing'],failsBefore:'full'},
    before:{id,kind:'recheck',reason:'The version before fails full in the same way. Its full check (full) failed. Restore the missing tool or dependencies, then Re-check.',findings:['full: tsc is missing'],checkSetup:true}},
  'merge-not-started':{by:'ticket',again:'recheck',words:true,
    now:{id,kind:'recheck',cause:{kind:'merge-not-started'},reason:'Crucible\'s own Git merge could not start: spawn EACCES'},
    before:{id,kind:'recheck',reason:'Crucible\'s own Git merge could not start: spawn EACCES'}},
  'project-check-missing':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'project-check-missing',step:'npm run build'},reason:'Project checks are missing a step. Add npm run build as a project check after Install and before the check that needs it.'},
    before:{id,kind:'decision',reason:'Project checks are missing a step. Add npm run build as a project check after Install and before the check that needs it.'}},
  'outside-missing':{by:'ticket',again:'go-on',words:true,
    now:{id,kind:'recheck',goOn:true,cause:{kind:'outside-missing',condition:'shelf-lint runs.'},reason:'The program shelf-lint is not installed.'},
    before:{id,kind:'recheck',goOn:true,reason:'The program shelf-lint is not installed.',findings:['Not there yet. Before you say Go on, this has to be true: shelf-lint runs.']}},
  contradiction:{by:'ticket',again:'go-on',words:true,
    now:{id,kind:'decision',goOn:true,cause:{kind:'contradiction',passages,rules:{[passages[1]!]:'PRICE-001'},lastAnswer:'Round up.'},reason:'The ticket says both.'},
    before:{id,kind:'decision',goOn:true,conflicts:passages,conflictRules:{[passages[1]!]:'PRICE-001'},lastAnswer:'Round up.',reason:'The ticket says both.'}},
  'repairs-spent':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'repairs-spent',rounds:2},reason:'Stopped after 2 repair rounds; the last findings remain.',findings:['The total is wrong.']},
    before:{id,kind:'decision',reason:'Stopped after 2 repair rounds; the last findings remain.',findings:['The total is wrong.']}},
  'repairs-stalled':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'repairs-stalled',unplannedRule:true},reason:'Repairs wait, because the work changes a recorded rule and the plan does not name that change. The total is wrong.',findings:['The total is wrong.']},
    before:{id,kind:'decision',reason:'Repairs wait, because the work changes a recorded rule and the plan does not name that change. The total is wrong.',findings:['The total is wrong.']}},
  rejected:{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'rejected'},reason:'The Verifier rejected it: The total is wrong.'},
    before:{id,kind:'decision',reason:'The Verifier rejected it: The total is wrong.'}},
  'repeated-finding':{by:'ticket',words:true,
    now:{id,kind:'replan',cause:{kind:'repeated-finding',rounds:3},class:'dates: boundary',reason:'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (dates: boundary). Source repair stops here.'},
    before:{id,kind:'replan',class:'dates: boundary',reason:'Needs re-planning: the Verifier has rejected 3 rounds for one class of finding (dates: boundary). Source repair stops here.'}},
  'undefined-term':{by:'ticket',words:true,
    now:{id,kind:'replan',cause:{kind:'undefined-term',term:'price',inputClass:'an empty list'},class:'format: price',reason:'The ticket does not define "price" for an empty list.'},
    before:{id,kind:'replan',class:'format: price',reason:'The ticket does not define "price" for an empty list.'}},
  'ruling-did-not-hold':{by:'ticket',words:true,
    now:{id,kind:'replan',cause:{kind:'ruling-did-not-hold'},class:'rounding',reason:'The Verifier rejected the ticket again after the ruling on "rounding".'},
    before:{id,kind:'replan',class:'rounding',reason:'The Verifier rejected the ticket again after the ruling on "rounding".'}},
  'evidence-lost':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'evidence-lost',finding:'F3: the 2019 filing is no longer served'},reason:'Owner decision needed: the only remaining finding is evidence that no candidate change can produce (F3: the 2019 filing is no longer served).'},
    before:{id,kind:'decision',reason:'Owner decision needed: the only remaining finding is evidence that no candidate change can produce (F3: the 2019 filing is no longer served).'}},
  'decision-contradicted':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'decision-contradicted',decision:'D-12345678'},reason:'The Verifier says decision D-12345678 (Round) contradicts "A price is rounded up.".',
      ask:{question:'Keep or revoke decision D-12345678 (Round)?',why:'The Verifier cites a line.',suggestions:[answer('A1','Revoke the decision',{recommended:true,revoke:'D-12345678',amendment:''}),answer('A2','Keep the decision')]}},
    before:{id,kind:'decision',reason:'The Verifier says decision D-12345678 (Round) contradicts "A price is rounded up.".',
      ask:{question:'Keep or revoke decision D-12345678 (Round)?',why:'The Verifier cites a line.',suggestions:[answer('A1','Revoke the decision',{recommended:true,revoke:'D-12345678',amendment:''}),answer('A2','Keep the decision')]}}},
  'decision-revoked':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'decision-revoked',decision:'D-12345678'},class:'rounding',reason:'The owner revoked decision D-12345678 (Round); the brief no longer contains it and its class counts again.',ask:{question:'How should "rounding" be judged now?',why:'It returns to the owner.',suggestions:twice}},
    before:{id,kind:'decision',class:'rounding',reason:'The owner revoked decision D-12345678 (Round); the brief no longer contains it and its class counts again.',ask:{question:'How should "rounding" be judged now?',why:'It returns to the owner.',suggestions:twice}}},
  narrowing:{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'narrowing'},reason:'Resolve the narrowing request before continuing repairs.'},
    before:{id,kind:'decision',reason:'Resolve the narrowing request before continuing repairs.'}},
  'target-conflict':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'target-conflict'},reason:'price.mjs conflicts with "Round up" (#7).',ask:{question:'Which of the two changes counts?',why:'Git cannot join them.',suggestions:twice}},
    before:{id,kind:'decision',reason:'price.mjs conflicts with "Round up" (#7).',ask:{question:'Which of the two changes counts?',why:'Git cannot join them.',suggestions:twice}}},
  'nothing-to-deliver':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'nothing-to-deliver'},reason:'The Developer changed nothing.'},
    before:{id,kind:'decision',reason:'The Developer changed nothing.'}},
  'verifier-lost':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'verifier-lost'},reason:'The Verifier was interrupted.',ask:{question:'Run the review again?',why:'No verdict was read.',suggestions:[answer('A1','Run the review again',{recommended:true,rerunReview:true,amendment:''})]}},
    before:{id,kind:'decision',reason:'The Verifier was interrupted.',ask:{question:'Run the review again?',why:'No verdict was read.',suggestions:[answer('A1','Run the review again',{recommended:true,rerunReview:true,amendment:''})]}}},
  'developer-lost':{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'developer-lost'},reason:'The Developer was interrupted.',ask:{question:'Run it again on the work it left?',why:'No result was lost.',suggestions:[answer('A1','Run the Developer again',{recommended:true})]}},
    before:{id,kind:'decision',reason:'The Developer was interrupted.',ask:{question:'Run it again on the work it left?',why:'No result was lost.',suggestions:[answer('A1','Run the Developer again',{recommended:true})]}}},
  'final-review':{by:'goal',again:'recheck',words:false,
    now:{id,kind:'recheck',wholeGoal:true,cause:{kind:'final-review',resumeCondition:review},reason:'Final review could not run: the reviewer was lost.'},
    before:{id,kind:'recheck',resumeCondition:review,reason:'Final review could not run: the reviewer was lost.'}},
  'joint-publication':{by:'goal',again:'recheck',words:false,
    now:{id:'joint-publication:a:b:H1',kind:'recheck',wholeGoal:true,cause:{kind:'joint-publication',resumeCondition:'Commit or move the local changes, then Re-check.'},reason:'The checkout has local changes.'},
    before:{id:'joint-publication:a:b:H1',kind:'recheck',publication:true,resumeCondition:'Commit or move the local changes, then Re-check.',reason:'The checkout has local changes.'}},
  'already-satisfied':{by:'goal-ticket',words:false,
    now:{id:'satisfaction-1',kind:'decision',cause:{kind:'already-satisfied'},reason:close.question,ask:close},
    before:{id:'satisfaction-1',kind:'decision',reason:close.question,ask:close}},
  superseded:{by:'goal-ticket',words:false,
    now:{id:'supersession-1',kind:'decision',cause:{kind:'superseded'},reason:'#9 replaces this ticket. Close it or run it anyway?',ask:close},
    before:{id:'supersession-1',kind:'decision',reason:'#9 replaces this ticket. Close it or run it anyway?',ask:close}},
  other:{by:'ticket',words:true,
    now:{id,kind:'decision',cause:{kind:'other'},reason:'The files of this ticket were moved.'},
    before:{id,kind:'decision',reason:'The files of this ticket were moved.'}},
};

export const samples=Object.entries(questionSamples) as [QuestionKind,QuestionSample][];

/** The same question in words that mean nothing: whatever Crucible still knows about it, it knows from the fields. */
export function nonsense(question:OpenQuestion):OpenQuestion{
  const cause={...question.cause};
  if('resumeCondition' in cause)cause.resumeCondition='Blorp.';
  if(cause.kind==='outside-missing')cause.condition='Blorp.';
  return {...question,cause,reason:'Zyx quux.',...(question.findings?{findings:['Zyx.']}:{}),
    ...(question.ask?{ask:{...question.ask,question:'Zyx?',why:'Quux.',suggestions:question.ask.suggestions.map(item=>({...item,label:'Zyx '+item.id,consequence:'Quux.'}))}}:{})};
}
