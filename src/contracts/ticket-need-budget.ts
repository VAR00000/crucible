import {TICKET_CHECK_TOKEN_BUDGET} from './ticket-need.ts';

export class TicketCheckTokenBudget {
  private readonly counts=new Map<string,number>();
  private readonly limit:number;
  private total=0;
  failure?:Error;

  constructor(limit:number){
    if(!Number.isSafeInteger(limit)||limit<=0)throw Error('Invalid ticket check token budget');
    this.limit=limit;
  }

  observe(request:string,tokens:unknown):void {
    if(this.failure)throw this.failure;
    if(!request||typeof tokens!=='number'||!Number.isSafeInteger(tokens)||tokens<0)
      throw Error('Ticket check token usage is unavailable');
    const previous=this.counts.get(request)??0;
    if(tokens<previous)return;
    this.counts.set(request,tokens);
    this.total+=tokens-previous;
    if(this.total>=this.limit){
      this.failure=Object.assign(Error(`Ticket check token budget reached (${this.total} of ${this.limit} tokens).`),{code:TICKET_CHECK_TOKEN_BUDGET});
      throw this.failure;
    }
  }

  finish():void {
    if(this.failure)throw this.failure;
    if(!this.total)throw Error('Ticket check token usage is unavailable');
  }
}

export function probeTokens(required:unknown,...optional:unknown[]):number {
  let total=0;
  for(const tokens of [required,...optional.map(count=>count??0)]){
    if(typeof tokens!=='number'||!Number.isSafeInteger(tokens)||tokens<0)throw Error('Ticket check token usage is unavailable');
    total+=tokens;
  }
  return total;
}
