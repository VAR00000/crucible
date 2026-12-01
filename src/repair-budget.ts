// The source-repair budget of one assignment. Pure and deterministic, so the workflow keeps it.

/** Repair rounds by cause: a Verifier rejection, a failed required check, or the Runner's merge with a moved target. */
export interface RepairKinds {verifier:number;check:number;merge:number}
export type RepairCause=keyof RepairKinds;

export class RepairBudget {
  /** Lifetime rounds by cause, for the ticket's result and the dashboard. */
  readonly kinds:RepairKinds={verifier:0,check:0,merge:0};
  // Everything below counts under the current brief only; an amendment starts a fresh allowance.
  private charged=0;
  private rounds=0;
  private merges=0;
  private last:{cause:RepairCause;candidate?:string}|undefined;
  private readonly max:number;
  constructor(max:number){this.max=max;}

  /**
   * Records one completed rejection and says whether the budget is spent. Only Verifier rejections, and a source change
   * the Developer made after a check failure, are charged; `authored` is the Developer's own commit before the Runner merged a moved target.
   */
  reject(cause:RepairCause,candidate?:string,authored?:string):boolean{
    this.kinds[cause]++;
    this.rounds++;
    if(this.last?.cause==='check'&&(authored??candidate)!==this.last.candidate)this.charged++;
    if(cause==='verifier')this.charged++;
    if(cause==='merge')this.merges++;
    this.last={cause,candidate};
    const spent=cause==='verifier'?this.charged>this.max:cause==='check'?this.charged>=this.max:this.merges>this.max;
    // A safety bound on rounds that consume no budget.
    return spent||this.rounds>3*this.max+3;
  }

  /** A material amendment gets a fresh allowance; lifetime counts and artifact sequence numbers continue. */
  amend():void{
    this.charged=0;this.rounds=0;this.merges=0;this.last=undefined;
  }

  get used():boolean{return this.kinds.verifier+this.kinds.check+this.kinds.merge>0;}
}
