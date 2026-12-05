import {classRepairInstruction,ledgerText,lessonInstruction,replanReason,type FindingsLedger,type LedgerView} from '../findings-ledger.ts';
import type {NarrowingEvidence} from '../orchestrator-triage.ts';

type LoopInputs=
  |{stage:'attempt-hold';hold?:{kind:'recheck'|'decision'|'replan'};hasReview:boolean;sourceContribution?:boolean}
  |{stage:'outcome';answerableStops:boolean;needsRepair?:boolean;hasRepairContext?:boolean;status?:'passed'|'rejected'|'unavailable';
    reopenedRound?:boolean;triageReopened?:boolean;reviewedCheckFailed?:boolean;ownerRecheck?:boolean;
    guardDenied?:boolean;verifiedDelivery?:boolean;unconfirmedVerifierStop?:boolean;resumeCondition?:string}
  |{stage:'ledger';recorded:Pick<LedgerView,'contradicted'|'historicalOnly'|'decision'|'triage'|'recurring'|'narrowing'|'rulings'>;
    hasReview:boolean;boundedTriage:boolean;contradictionEnabled?:boolean;contributionLedger?:FindingsLedger;
    narrowingRounds?:number;narrowed?:boolean;consideredNarrowing?:boolean;narrowingRequested?:boolean}
  |{stage:'narrowing-settlement';applied:boolean;asksOwner:boolean}
  |{stage:'repair';triageReopened?:boolean;exhausted:boolean;hasReview:boolean;sourceContribution?:boolean}
  |{stage:'spent-check';repeated:boolean}
  |{stage:'spent-settlement';applied?:boolean;answerableStops?:boolean;settled?:boolean};

type LedgerHold={kind:'decision'|'replan';reason:string;class?:string;afterRuling?:true;
  contradiction?:LedgerView['contradicted'];ledger?:string};

export type LoopAction=
  |{kind:'triage-attempt-hold'|'nested-attempt-hold'|'assess-outcome'}
  |{kind:'hold-blocked'|'charge-repair'|'return-outcome';clearReopened:boolean}
  |{kind:'contradiction';contradiction:NonNullable<LedgerView['contradicted']>}
  |{kind:'historical-only'|'after-ruling'|'undefined-term'|'recurring'|'legacy-recurring';hold:LedgerHold}
  |{kind:'consider-narrowing';narrowing:NarrowingEvidence;classNote:string}
  |{kind:'continue-repair';classNote:string}
  |{kind:'hold-reopened'|'assess-spent-check'|'stop-spent'|'repair'|'hold-repeated-check'|'triage-spent'}
  |{kind:'applied'|'hold-narrowing'|'resume-after-narrowing'|'hold-spent-blocked'|'hold-spent-owner'};

// Each stage runs when its inputs are available. The workflow reads patch markers
// at their original gates and supplies the results after any preceding effects.
export function nextLoopAction(inputs:LoopInputs):LoopAction{
  switch(inputs.stage){
    case 'attempt-hold':
      if(inputs.hold&&inputs.hasReview)
        return {kind:inputs.sourceContribution?'nested-attempt-hold':'triage-attempt-hold'};
      return {kind:'assess-outcome'};
    case 'outcome':
      if(!inputs.guardDenied&&inputs.answerableStops&&!inputs.verifiedDelivery&&!inputs.unconfirmedVerifierStop&&
        (inputs.reopenedRound&&!inputs.triageReopened||inputs.reviewedCheckFailed&&inputs.ownerRecheck||
          !inputs.needsRepair&&inputs.status==='unavailable'&&(inputs.reviewedCheckFailed||inputs.resumeCondition)))
        return {kind:'hold-blocked',clearReopened:true};
      return {kind:inputs.needsRepair&&inputs.hasRepairContext?'charge-repair':'return-outcome',
        clearReopened:!!(inputs.verifiedDelivery||inputs.triageReopened)};
    case 'ledger': {
      const {recorded}=inputs;
      if(inputs.hasReview){
        if(inputs.contradictionEnabled&&recorded.contradicted&&recorded.triage?.kind!=='after-ruling')
          return {kind:'contradiction',contradiction:recorded.contradicted};
        if(recorded.historicalOnly)return {kind:'historical-only',hold:{kind:'decision',reason:recorded.decision!}};
        if(inputs.boundedTriage&&recorded.triage){
          const triage=recorded.triage;
          return {kind:triage.kind,hold:{kind:'replan',reason:triage.reason,class:triage.class,
            ...(triage.kind==='after-ruling'?{afterRuling:true}:{}),
            ...(recorded.contradicted?{contradiction:recorded.contradicted}:{}),
            ...(inputs.contributionLedger?{ledger:ledgerText(inputs.contributionLedger,triage.class)}:{})}};
        }
        if(!inputs.boundedTriage&&recorded.recurring&&recorded.recurring.count>=3)
          return {kind:'legacy-recurring',hold:{kind:'replan',reason:replanReason(recorded.recurring),class:recorded.recurring.class}};
      }
      const classNote=recorded.recurring?.count===2?classRepairInstruction(recorded.recurring)+lessonInstruction:
        recorded.rulings?lessonInstruction:'';
      const {narrowing}=recorded;
      if(inputs.narrowingRounds&&narrowing&&!inputs.narrowed&&
        (inputs.narrowingRequested||!inputs.consideredNarrowing&&narrowing.rounds>=inputs.narrowingRounds))
        return {kind:'consider-narrowing',narrowing,classNote};
      return {kind:'continue-repair',classNote};
    }
    case 'narrowing-settlement':
      if(inputs.applied)return {kind:'applied'};
      return {kind:inputs.asksOwner?'hold-narrowing':'resume-after-narrowing'};
    case 'repair':
      if(inputs.triageReopened)return {kind:'hold-reopened'};
      if(!inputs.exhausted)return {kind:'repair'};
      return {kind:inputs.hasReview&&!inputs.sourceContribution?'assess-spent-check':'stop-spent'};
    case 'spent-check':
      return {kind:inputs.repeated?'hold-repeated-check':'triage-spent'};
    case 'spent-settlement':
      if(inputs.applied)return {kind:'applied'};
      if(inputs.answerableStops)return {kind:'hold-spent-blocked'};
      return {kind:inputs.settled?'hold-spent-owner':'stop-spent'};
  }
}
