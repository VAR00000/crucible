import type {NarrowingRequest} from './orchestrator-triage.ts';

type Rung='repair'|'focused'|'triaged'|'owner-hold'|'owner-answered'|'ended';
type Action='repair'|'focused-repair'|'triage'|'owner-hold';
type NarrowingDisposition={kind:'applied'|'shown-to-owner'}|{kind:'declined';reason:string}|{kind:'moot';candidate:string};

export interface RejectionSignals {
  focus?:'class-note'|'rebuttal'|'check-note';
  triage?:'recurring'|'after-ruling'|'undefined-term';
  narrowing?:boolean;
  owner?:'contradiction'|'historical-only';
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
  constructor(limit:number){this.limit=limit;}

  get round():number{return this.completed;}
  get rung():Rung{return this.stage;}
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

  reject(signals:RejectionSignals):Action{
    const rejection=this.round+1;
    const action=this.nextRejection(rejection,signals);
    this.completed=rejection;
    if(action==='owner-hold')this.hold();
    else if(action==='triage')this.stage='triaged';
    else if(action==='focused-repair'&&this.stage==='repair')this.stage='focused';
    return action;
  }

  private nextRejection(rejection:number,signals:RejectionSignals):Action{
    if(signals.owner||this.stage==='owner-hold')return 'owner-hold';
    if(this.narrowing||signals.narrowing)return this.stage==='repair'||this.stage==='focused'?'triage':'owner-hold';
    if(this.stage==='owner-answered'){
      // The resumed attempt and one repair are the two attempts after an answer.
      return rejection>=2?'owner-hold':'repair';
    }
    if(rejection>=this.limit)return 'owner-hold';
    if(this.stage!=='triaged'&&(signals.triage||rejection===this.limit-2))return 'triage';
    return rejection>=2||signals.focus||this.stage==='focused'?'focused-repair':'repair';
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
