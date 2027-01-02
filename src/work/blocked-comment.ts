import {ownerQuestion,type OwnerQuestion} from '../contracts/owner-question.ts';
import {readableText} from '../platform/outcome-text.ts';

/** What the owner can do besides deciding, as the workflow names it (#1244). */
export type BlockedWay='go-on'|'recheck'|'decide';
/** The question behind a blocked ticket, as the page and the chat of its owner show it. An older worker sends only the reason. */
export type BlockedQuestion=Partial<Pick<OwnerQuestion,'cause'|'class'|'findings'|'ask'>>;

/** Names from Crucible's own files that a reviewer's words can carry. */
const internal:[RegExp,string][]=[[/`?\bchangesDecision\b`?(?: entr(?:y|ies))?/g,'approved rule change'],[/`?\b(?:rulingRequest|inputClass|undefinedTerm|ownerHold)\b`?/g,'question']];
const words=(text:string)=>internal.reduce((said,[name,plain])=>said.replace(name,plain),readableText(text)).replace(/[ \t]+/g,' ').trim();

/** As many whole sentences as fit. The first one comes whole, however long it is; one that arrived cut off is left out. */
function sentences(text:string,limit=600):string{
  const said:string[]=[];
  for(const sentence of words(text).split(/(?<=[.!?…])\s+/u)){
    if(!sentence||/(?:…|\.\.\.)$/u.test(sentence))continue;
    if(said.length&&said.join(' ').length+sentence.length>limit)break;
    said.push(sentence);
  }
  return said.join(' ');
}
/** A reason is never left out: when all of it was cut off, that says more than nothing. */
const explained=(reason:string)=>ended(sentences(reason)||words(reason));
const ended=(text:string)=>text&&!/[.!?:]["”)]*$/u.test(text)?text+'.':text;
const list=(items:string[])=>items.map(item=>'- '+item.replace(/\s*\n\s*/g,' ')).join('\n');

function unclear({cause,ask,class:cls,findings}:BlockedQuestion,reason:string):string[]{
  if(ask)return [`**${words(ask.question).replace(/\s+/g,' ')}**`,explained(ask.why??reason)];
  switch(cause?.kind){
    case 'contradiction':{
      const passages=list(cause.passages.map(text=>`“${words(text)}”`));
      return cause.passages.length>1?['**These parts of the ticket cannot all be true. Which one counts?**',passages]
        :['**This part of the ticket cannot stay as it is written. What should it say?**',passages,explained(reason)];
    }
    case 'undefined-term':{
      const {term,inputClass:inputs}=cause;
      return ['**The ticket does not say clearly enough what this means. What is right?**',...term?[`“${words(term)}”`,
        !inputs||/…$/.test(inputs)?'':'It matters for this: '+ended(words(inputs))]:[explained(reason)]];
    }
    case 'outside-missing':
      return ['**Something outside this ticket is missing.**',explained(reason),cause.condition?'Needed before the work goes on: '+ended(words(cause.condition)):''];
    case 'repeated-finding':
      return ['**The review refused the work again and again for the same problem. What should count?**',
        `It was refused ${cause.rounds} times${cls?` for “${words(cls)}”`:''}.`,list((findings??[]).slice(0,3).map(text=>ended(sentences(text,400))).filter(Boolean))];
    default:
  }
  const said=explained(reason),more=(findings??[]).slice(0,3).map(text=>ended(sentences(text,400))).filter(text=>text&&!said.includes(text.replace(/\.$/,'')));
  return ['**Crucible cannot go on with this ticket without an answer.**',said,more.length?'What was found:\n'+list(more):''];
}

/**
 * The comment on a ticket that waits for its owner. Colleagues read it who know nothing of Crucible, so it is written from the question
 * that the owner gets: what is unclear, the choices, and who answers where. No text is cut inside a sentence (#1464).
 */
export function blockedComment(reason:string,way:BlockedWay='decide',asked:BlockedQuestion={}):string{
  const question={...asked,cause:asked.cause??ownerQuestion({kind:'decision' as const,reason}).cause};
  const offered=(question.ask?.suggestions??[]).map(({label,consequence,recommended})=>{
    const name=words(label).replace(/\.$/,''),what=ended(sentences(consequence,400));
    return `**${name}**${recommended?' (recommended)':''}${what&&what!==name+'.'?': '+what:''}`;
  });
  const again=way==='go-on'?question.cause.kind==='contradiction'?'If both can stay as they are, the answer is **Go on**: the same work continues with the same acceptance.'
    :'Once that is solved, the answer is **Go on**: the same work continues with the same acceptance. Otherwise it needs a decision.'
    :way==='recheck'?'Once the cause is gone, the answer is **Re-check**. Otherwise it needs a decision.':'';
  return [...unclear(question,reason),offered.length?'The choices:\n'+list(offered):'',again,
    'The person whose Crucible works on this ticket answers in their chat'+(offered.length?', also in their own words':'')+'. If you know the answer, write it here as a comment.']
    .filter(Boolean).join('\n\n');
}
