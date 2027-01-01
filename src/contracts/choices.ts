/** One choice that planning or a Developer made without asking, which the owner can notice from outside the code. */
export interface Choice {chose:string;rejected?:string;/** `hard`: saved data or other programs will depend on it. */undo:'easy'|'hard'}

const line=(value:unknown)=>typeof value==='string'?value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu,' ').trim().replace(/^(.{400}).+$/,'$1…'):'';
const same=(text:string)=>text.toLowerCase().replace(/[.\s]+$/,'');

/**
 * The choices of a role's result. They are information for the owner, so a malformed one is left out and never fails the work.
 * Undefined when the result has no list at all, as in every result from before this list existed.
 */
export function readChoices(value:unknown):Choice[]|undefined{
  if(!Array.isArray(value))return;
  return joinChoices(value.flatMap((item):Choice[]=>{
    const chose=line(item?.chose),rejected=line(item?.rejected);
    return chose?[{chose,...(rejected?{rejected}:{}),undo:item.undo==='hard'?'hard':'easy'}]:[];
  })).slice(0,20);
}

/** One list for the owner, hard to undo first. The same choice, named by planning and by the Developer, stands once. */
export function joinChoices(...lists:(readonly Choice[]|undefined)[]):Choice[]{
  const found=new Map<string,Choice>();
  for(const choice of lists.flatMap(list=>list??[])){
    const key=same(choice.chose),before=found.get(key);
    if(!before)found.set(key,choice);
    else if(choice.undo==='hard')found.set(key,{...before,undo:'hard'});
  }
  return [...found.values()].sort((a,b)=>Number(b.undo==='hard')-Number(a.undo==='hard'));
}

/** What nobody was asked about in one request: planning's choices and those of its delivered tickets. */
export const chosenForYou=(intake:{choices?:Choice[]},tickets:readonly {settlement?:{choices?:Choice[]}}[])=>
  joinChoices(intake.choices,...tickets.map(ticket=>ticket.settlement?.choices));

export const choiceText=({chose,rejected,undo}:Choice)=>
  chose.replace(/[.;]$/,'')+(rejected?`, instead of: ${rejected.replace(/\.$/,'')}`:'')+(undo==='hard'?' (hard to undo later)':'');
