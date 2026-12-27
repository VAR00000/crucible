/**
 * How long an agent's own commands ran, on the clock: two at once count once. The rest of its time went into the model and its other tools.
 */
export class CommandClock {
 private readonly open=new Set<string>();
 private since=0;
 private total=0;
 start(id:string,at=Date.now()){
  if(!this.open.size)this.since=at;
  this.open.add(id);
 }
 end(id:string,at=Date.now()){
  if(this.open.delete(id)&&!this.open.size)this.total+=Math.max(0,at-this.since);
 }
 /** The CLI ended, and every command it ran with it. */
 stop(at=Date.now()){this.total=this.ms(at);this.open.clear();}
 reset(){this.open.clear();this.total=0;}
 /** Those that run in the background: the ones that are not in the list any more have ended. */
 background(ids:string[],at=Date.now()){
  const now=new Set(ids.map(id=>'background:'+id));
  // First the new ones: a command that goes to the background never stopped.
  for(const id of now)if(!this.open.has(id))this.start(id,at);
  for(const id of this.open)if(id.startsWith('background:')&&!now.has(id))this.end(id,at);
 }
 ms(at=Date.now()):number{return Math.round(this.total+(this.open.size?Math.max(0,at-this.since):0));}
}
