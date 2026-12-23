import {pendingQuestion} from '../state/intake-question.ts';
import type {Intake} from '../store.ts';

// A pasted log must not fill a worker's context, and both roles' inputs travel in one Temporal payload of at most 2 MiB.
// Only the longest messages are cut, so a pasted log never hides a brief or a later correction.
const messageLimit=64_000,totalLimit=150_000;

/**
 * The owner's own messages in order, as far as they ask for this goal. Planning can lose a requirement, so the review that
 * decides on Delivered reads these too (#1076). Text in square brackets that starts with "Crucible:" is Crucible's.
 * A goal that continues dependent tickets was opened by Crucible, not by an owner's message.
 */
export function ownerRequest({messages,continuedDependantsOf,continuationMessageIndex}:
  Pick<Intake,'messages'|'continuedDependantsOf'|'continuationMessageIndex'>):string[]|undefined{
  if(continuedDependantsOf)return;
  // A linked goal starts with a copy of its parent's conversation, which asks for the parent's work as well.
  const said=messages.slice(continuationMessageIndex??0).filter(({role})=>role==='user').map(({content})=>content);
  if(!said.length)return;
  let limit=messageLimit;
  while(said.reduce((sum,{length})=>sum+Math.min(length,limit),0)>totalLimit)limit=Math.floor(limit*0.9);
  const request=said.map(content=>content.length<=limit?content:
    `${content.slice(0,limit)}\n[Crucible: the last ${content.length-limit} characters of this message are left out.]`);
  const question=pendingQuestion(messages);
  // Some replies start the plan and still ask for the go, so the note must be true for that question too.
  if(question)request.push('[Crucible: this planning question was still open when the goal started. Each deliverable '+
    `it asks about that acceptance does not cover is left out of this goal as a whole and comes with a linked goal. Everything else is in this goal, and a question that only asks to start leaves nothing out.]\n${question}`);
  return request;
}
