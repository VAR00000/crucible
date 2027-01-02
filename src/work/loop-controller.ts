import {classRepairInstruction,ledgerText,lessonInstruction,type FindingsLedger,type LedgerView} from '../checks/findings-ledger.ts';
import {statedFinding,type QuestionCause} from '../contracts/owner-question.ts';
import {noProgress,type RepairMark} from './repair-progress.ts';
import type {NarrowingEvidence,NarrowingRequest} from '../checks/orchestrator-triage.ts';

type Rung='repair'|'focused'|'triaged'|'owner-hold'|'owner-answered'|'ended';
type Action='repair'|'focused-repair'|'triage'|'owner-hold';
type NarrowingDisposition={kind:'applied'|'shown-to-owner'}|{kind:'declined';reason:string}|{kind:'moot';candidate:string};

export interface RejectionSignals {
  recheck?:boolean;
  focus?:'class-note'|'rebuttal'|'check-note';
  triage?:'recurring'|'after-ruling'|'undefined-term';
  owner?:'contradiction'|'historical-only';
  /** The last repair brought the work no closer (#1181). */
  stalled?:boolean;
}

export interface RepairKinds {verifier:number;check:number;merge:number}
/** Repair rounds per assignment unless the project overrides the limit. */
export const DEFAULT_MAX_REPAIR_ROUNDS=5;
/** The lifecycle stage of an attempt that ended in a merge conflict with the moved target: no review ran, so it is no rejection. */
export const MERGE_CONFLICT_STAGE='Merge conflict';
/**
 * The lifecycle stage of an attempt the Factory sent back before any review or check: its candidate could not be captured
 * (uncommitted or untracked work, a missing base), its report broke the assignment contract, or its check policy needs repair.
 */
export const SENT_BACK_STAGE='Sent back';
/** A rejection recorded in the Developer's own directory, with no check, gate or merge behind it, came before any review. */
export function submissionRejection(verification:{status?:string;directory?:string;checkFailure?:unknown;gateRejected?:unknown;reconciliation?:unknown}|undefined):boolean{
  const leaf=verification?.directory?.replace(/[\\/]+$/,'').split(/[\\/]/).at(-1)??'';
  return verification?.status==='rejected'&&/^developer(?:-|$)/.test(leaf)&&!verification.checkFailure&&!verification.gateRejected&&!verification.reconciliation;
}
type RepairCause=keyof RepairKinds;

type LoopInputs=
  |{stage:'verifier';rung:Rung;rejection:number;limit:number;signals:RejectionSignals;pendingNarrowing:boolean}
  |{stage:'attempt-hold';hold?:{kind:'recheck'|'decision'|'replan'};hasReview:boolean;sourceContribution?:boolean}
  |{stage:'outcome';answerableStops:boolean;needsRepair?:boolean;hasRepairContext?:boolean;status?:'passed'|'rejected'|'unavailable';
    checkHoldAmended?:boolean;sourceRejected?:boolean;reviewedCheckFailed?:boolean;ownerRecheck?:boolean;
    guardDenied?:boolean;verifiedDelivery?:boolean;unconfirmedVerifierStop?:boolean;resumeCondition?:string}
  |{stage:'ledger';recorded:Pick<LedgerView,'contradicted'|'historicalOnly'|'decision'|'unprovable'|'triage'|'recurring'|'rulings'>;
    hasReview:boolean;contradictionEnabled?:boolean;contributionLedger?:FindingsLedger}
  |{stage:'execution-repair';exhausted:boolean;hasReview:boolean;sourceContribution?:boolean}
  |{stage:'spent-check';repeated:boolean}
  |{stage:'spent-settlement';applied?:boolean;answerableStops?:boolean;settled?:boolean};

type LedgerHold={kind:'decision'|'replan';cause:QuestionCause;reason:string;class?:string;afterRuling?:true;
  contradiction?:LedgerView['contradicted'];ledger?:string};

export function eligibleNarrowing(narrowing:NarrowingEvidence|undefined,rounds:number|undefined,
  narrowed:boolean|undefined,requested:boolean|undefined):NarrowingEvidence|undefined{
  if(rounds&&narrowing&&!narrowed&&(requested||narrowing.rounds>=rounds))return narrowing;
}

export type LoopAction=
  |{kind:Action}
  |{kind:'triage-attempt-hold'|'nested-attempt-hold'|'assess-outcome'}
  |{kind:'hold-blocked'|'return-outcome';clearCheckAmendment:boolean}
  |{kind:'charge-repair';clearCheckAmendment:boolean;holdAfterRecording:boolean}
  |{kind:'contradiction';contradiction:NonNullable<LedgerView['contradicted']>}
  |{kind:'historical-only'|'after-ruling'|'undefined-term'|'recurring';hold:LedgerHold}
  |{kind:'continue-repair';classNote:string}
  |{kind:'assess-spent-check'|'stop-spent'|'hold-repeated-check'|'triage-spent'}
  |{kind:'applied'|'hold-spent-blocked'|'hold-spent-owner'};

// Each stage receives the evidence available at that point in the ticket workflow.
export function nextLoopAction(inputs:Extract<LoopInputs,{stage:'verifier'}>):{kind:Action};
export function nextLoopAction(inputs:LoopInputs):LoopAction;
export function nextLoopAction(inputs:LoopInputs):LoopAction{
  switch(inputs.stage){
    case 'verifier': {
      const {rung,rejection,limit,signals,pendingNarrowing}=inputs;
      if(signals.owner||rung==='owner-hold')return {kind:'owner-hold'};
      if(pendingNarrowing)return {kind:!signals.recheck&&(rung==='repair'||rung==='focused')?'triage':'owner-hold'};
      if(rung==='owner-answered'){
        // The resumed attempt and one repair are the two attempts after an answer.
        return {kind:rejection>=2?'owner-hold':'repair'};
      }
      // One different approach was tried and the same problem is back: another round would repeat it.
      if(rejection>=limit||signals.stalled&&rung==='triaged')return {kind:'owner-hold'};
      if(rung!=='triaged'&&(signals.triage||signals.stalled||rejection===limit-2))return {kind:'triage'};
      return {kind:rejection>=2||signals.focus||rung==='focused'?'focused-repair':'repair'};
    }
    case 'attempt-hold':
      if(inputs.hold&&inputs.hasReview)
        return {kind:inputs.sourceContribution?'nested-attempt-hold':'triage-attempt-hold'};
      return {kind:'assess-outcome'};
    case 'outcome': {
      const holdAfterRecording=!!(inputs.answerableStops&&inputs.checkHoldAmended&&inputs.needsRepair&&inputs.sourceRejected);
      if(!inputs.guardDenied&&inputs.answerableStops&&!inputs.verifiedDelivery&&!inputs.unconfirmedVerifierStop&&
        (inputs.checkHoldAmended&&!holdAfterRecording||inputs.reviewedCheckFailed&&inputs.ownerRecheck||
          !inputs.needsRepair&&inputs.status==='unavailable'&&(inputs.reviewedCheckFailed||inputs.resumeCondition)))
        return {kind:'hold-blocked',clearCheckAmendment:true};
      const clearCheckAmendment=inputs.verifiedDelivery===true||holdAfterRecording;
      return inputs.needsRepair&&inputs.hasRepairContext
        ?{kind:'charge-repair',clearCheckAmendment,holdAfterRecording}
        :{kind:'return-outcome',clearCheckAmendment};
    }
    case 'ledger': {
      const {recorded}=inputs;
      if(inputs.hasReview){
        if(inputs.contradictionEnabled&&recorded.contradicted&&recorded.triage?.kind!=='after-ruling')
          return {kind:'contradiction',contradiction:recorded.contradicted};
        if(recorded.historicalOnly){
          const finding=recorded.unprovable??statedFinding(recorded.decision);
          return {kind:'historical-only',hold:{kind:'decision',reason:recorded.decision!,cause:{kind:'evidence-lost',...(finding?{finding}:{})}}};
        }
        if(recorded.triage){
          const triage=recorded.triage;
          return {kind:triage.kind,hold:{kind:'replan',reason:triage.reason,class:triage.class,
            cause:triage.kind==='recurring'?{kind:'repeated-finding',rounds:recorded.recurring!.count}
              :triage.kind==='after-ruling'?{kind:'ruling-did-not-hold'}:{kind:triage.kind,...triage.undefinedTerm},
            ...(triage.kind==='after-ruling'?{afterRuling:true}:{}),
            ...(recorded.contradicted?{contradiction:recorded.contradicted}:{}),
            ...(inputs.contributionLedger?{ledger:ledgerText(inputs.contributionLedger,triage.class)}:{})}};
        }
      }
      const classNote=recorded.recurring?.count===2?classRepairInstruction(recorded.recurring)+lessonInstruction:
        recorded.rulings?lessonInstruction:'';
      return {kind:'continue-repair',classNote};
    }
    case 'execution-repair':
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

/** Per-ticket review loop. The workflow supplies signals and executes the chosen action. */
export class LoopController {
  private completed=0;
  private stage:Rung='repair';
  private narrowing?:NarrowingRequest;
  private candidate?:string;
  private environmentalRetryUsed=false;
  private readonly triagedChecks=new Map<string,Set<string>>();
  private triageSequence=0;
  private readonly limit:number;
  private readonly repairKinds:RepairKinds={verifier:0,check:0,merge:0};
  private executionRepairs={rounds:0,sourceChanges:0,merges:0,last:undefined as {cause:RepairCause;candidate?:string}|undefined};
  private failedRounds:RepairMark[]=[];
  private approachGiven=false;
  private checkHoldOpen=false;
  private amendedCheckHold=false;
  constructor(limit:number){this.limit=limit;}

  get round():number{return this.completed;}
  get rung():Rung{return this.stage;}
  get recordedRepairs():RepairKinds|undefined{
    const {verifier,check,merge}=this.repairKinds;
    if(verifier+check+merge)return {verifier,check,merge};
  }

  /** Rejections handled by the review ladder do not spend the separate execution repair allowance. */
  recordRepair(cause:RepairCause,controlledRejection:boolean,candidate?:string,authored?:string):boolean{
    this.repairKinds[cause]++;
    if(controlledRejection)return false;
    const repairs=this.executionRepairs;
    repairs.rounds++;
    if(repairs.last?.cause==='check'&&(authored??candidate)!==repairs.last.candidate)repairs.sourceChanges++;
    if(cause==='verifier')repairs.sourceChanges++;
    if(cause==='merge')repairs.merges++;
    repairs.last={cause,candidate};
    const spent=cause==='verifier'?repairs.sourceChanges>this.limit:
      cause==='check'?repairs.sourceChanges>=this.limit:repairs.merges>this.limit;
    return spent||repairs.rounds>3*this.limit+3;
  }

  resetExecutionRepairs():void{
    this.executionRepairs={rounds:0,sourceChanges:0,merges:0,last:undefined};
    this.failedRounds=[];
    this.approachGiven=false;
  }

  /** Why the last repair of this brief brought nothing. keepFailure adds the round once it counts. */
  noProgress(mark:RepairMark):string|undefined{return noProgress(this.failedRounds,mark);}
  keepFailure(mark:RepairMark):void{this.failedRounds.push(mark);}
  /** Two repairs of this brief already came back at the check or review that fails now. */
  get twoRepairsFailed():boolean{
    const now=this.failedRounds.at(-1);
    return !!now&&now.kind!=='merge'&&this.failedRounds.filter(mark=>mark.kind===now.kind&&mark.key===now.key).length>2;
  }

  /** The Orchestrator may send the Developer on with a different approach once per brief; after that the owner is asked. */
  get canChangeApproach():boolean{return !this.approachGiven;}
  changeApproach():void{this.approachGiven=true;}

  get waitingOnCheck():boolean{return this.checkHoldOpen;}
  get checkHoldAmended():boolean{return this.amendedCheckHold;}
  beginCheckHold():void{this.checkHoldOpen=true;}
  endCheckHold():void{this.checkHoldOpen=false;}
  markCheckHoldAmended():void{this.amendedCheckHold=true;}
  clearCheckHoldAmendment():void{this.amendedCheckHold=false;}

  get pendingNarrowing():NarrowingRequest|undefined{return this.narrowing;}

  observeCandidate(candidate:string):void{
    if(candidate===this.candidate)return;
    this.candidate=candidate;
    this.environmentalRetryUsed=false;
  }

  environmentalFailure(candidate:string):'recheck'|'owner-hold'{
    this.observeCandidate(candidate);
    if(this.environmentalRetryUsed)return 'owner-hold';
    this.environmentalRetryUsed=true;
    return 'recheck';
  }

  hasEnvironmentalRecheck(candidate:string):boolean{return this.candidate===candidate&&this.environmentalRetryUsed;}

  checkTriage(candidate:string,check:string):boolean{
    let checks=this.triagedChecks.get(candidate);
    if(!checks)this.triagedChecks.set(candidate,checks=new Set());
    if(checks.has(check))return false;
    checks.add(check);
    return true;
  }

  nextTriageSequence():number{return ++this.triageSequence;}

  requestNarrowing(request:NarrowingRequest):void{this.narrowing??=request;}

  disposeNarrowing(disposition:NarrowingDisposition){
    if(!this.narrowing)return;
    const request=this.narrowing;
    this.narrowing=undefined;
    return {request,...disposition};
  }

  reject(signals:RejectionSignals,limit=this.limit):Action{
    const rejection=this.round+1;
    const {kind:action}=nextLoopAction({stage:'verifier',rung:this.stage,rejection,limit,signals,pendingNarrowing:!!this.narrowing});
    this.completed=rejection;
    if(action==='owner-hold')this.hold();
    else if(action==='triage')this.stage='triaged';
    else if(action==='focused-repair'&&this.stage==='repair')this.stage='focused';
    return action;
  }

  requestRuling(ownerOnly=false):'triage'|'owner-hold'{
    if(!ownerOnly&&(this.stage==='repair'||this.stage==='focused')){
      this.stage='triaged';
      return 'triage';
    }
    this.hold();
    return 'owner-hold';
  }

  unresolvedTriage(canHold:boolean):'focused-repair'|'owner-hold'{
    if(!canHold)return 'focused-repair';
    this.hold();
    return 'owner-hold';
  }

  hold():void{this.stage='owner-hold';}
  focus():void{if(this.stage==='repair')this.stage='focused';}
  end():void{this.stage='ended';}
  answer():void{this.completed=0;this.stage='owner-answered';}
  amend():void{
    this.completed=0;
    if(!this.narrowing)this.stage='repair';
  }
}
