import {pendingQuestion} from '../state/intake-question.ts';
import type {Intake} from '../store.ts';

// A pasted log must not fill a worker's context, and both roles' inputs travel in one Temporal payload of at most 2 MiB.
// Only the longest messages are cut, so a pasted log never hides a brief or a later correction.
const messageLimit=64_000,totalLimit=150_000;

type Asked=Pick<Intake,'messages'|'plan'|'brief'|'retryFrom'|'continuationOf'|'continuedDependantsOf'|'continuationMessageIndex'>;
type Said={text:string;note?:true};

const heading=(outcome:string)=>{
  const line=outcome.trim().split(/\r?\n/,1)[0]!;
  return line.length>200?line.slice(0,200)+'…':line;
};
const named=(items:NonNullable<Intake['plan']>)=>items.map(item=>JSON.stringify(heading(item.outcome))).join(', ');

/** Some replies start the plan and still ask for the go, so the note must be true for that question too. */
function openQuestion(messages:Intake['messages']):Said[]{
  const question=pendingQuestion(messages);
  return question?[{note:true,text:'[Crucible: this planning question was still open when the goal started. Each deliverable '+
    `it asks about that acceptance does not cover is left out of this goal as a whole and comes with a linked goal. Everything else is in this goal, and a question that only asks to start leaves nothing out.]\n${question}`}]:[];
}

/** An earlier goal's request, then what of it is not this goal's work. */
function inherited(source:Asked|undefined,find:(id:string)=>Asked|undefined,mine:(key:string)=>boolean):Said[]{
  if(!source)return [];
  const said=conversation(source,find),others=source.plan?.filter(item=>!mine(item.key))??[];
  return said.length&&others.length?[...said,{note:true,text:'[Crucible: this goal carries out only a part of the request above. '+
    `Work that belongs to these other tickets of that request is not missing here: ${named(others)}.]`}]:said;
}

function conversation(intake:Asked,find:(id:string)=>Asked|undefined):Said[]{
  const {messages,plan,retryFrom,continuationOf,continuedDependantsOf,continuationMessageIndex:start=0}=intake;
  const own=(from:number):Said[]=>[...messages.slice(from).filter(({role})=>role==='user').map(({content})=>({text:content})),...openQuestion(messages)];
  if(retryFrom)return [...inherited(find(retryFrom.intake),find,key=>key===retryFrom.outcome),...own(0)];
  if(continuedDependantsOf){
    const said=inherited(find(continuedDependantsOf),find,key=>!!plan?.some(item=>item.key===key));
    // Crucible wrote the first message of this goal itself.
    return said.length?[...said,...own(1)]:[];
  }
  if(!continuationOf)return own(start);
  // The linked goal starts with a copy of its parent's conversation, which asks for the parent's work as well.
  const parent=find(continuationOf),answer=own(start);
  if(!parent)return answer;
  const before=conversation({...parent,messages:messages.slice(0,start).filter(({role},index)=>role==='user'||index<(parent.continuationMessageIndex??0))},find);
  const assigned=parent.plan??(parent.brief?[{outcome:parent.brief.outcome}]:[]) as NonNullable<Intake['plan']>;
  if(!before.length||!assigned.length)return answer;
  return [...before,{note:true,text:'[Crucible: the messages above opened an earlier goal, and the messages below continue it in this one. '+
    `The earlier goal delivers this, and it is not missing here: ${named(assigned)}. From the messages above, only what they say about this goal's own work counts.]`},...answer];
}

/**
 * The owner's own messages in order, as far as they ask for this goal. Planning can lose a requirement, so the review that
 * decides on Delivered reads these too (#1076). Text in square brackets that starts with "Crucible:" is Crucible's.
 * A goal that Crucible opened for earlier work (Run again, dependent tickets) and a linked goal are compared with the
 * request of the goal they come from, and a note names what of it is not theirs (#1079).
 */
export function ownerRequest(intake:Asked,find:(id:string)=>Asked|undefined=()=>undefined):string[]|undefined{
  const said=conversation(intake,find),messages=said.filter(({note})=>!note);
  if(!messages.length)return;
  let limit=messageLimit;
  while(messages.reduce((sum,{text})=>sum+Math.min(text.length,limit),0)>totalLimit)limit=Math.floor(limit*0.9);
  return said.map(({text,note})=>note||text.length<=limit?text:
    `${text.slice(0,limit)}\n[Crucible: the last ${text.length-limit} characters of this message are left out.]`);
}
