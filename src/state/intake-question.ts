import type {Intake} from '../store.ts';

/** The last message, when it still asks the owner something. */
export function pendingQuestion(messages:Intake['messages']):string|undefined{
  const reply=messages.at(-1);
  if(reply?.role!=='assistant'||reply.ownerPending===false)return;
  // Older replies carry their question only in the message.
  if(reply.ownerPending===true||/\?(?:[\s*`"')\]]|$)/.test(reply.content)||
    /^\s*(?:#+\s+|\*\*)?(?:open questions|questions for you|what i need from you)\b/im.test(reply.content))return reply.content;
}

export function openIntakeQuestion(intake:Pick<Intake,'temporalAdmission'|'messages'|'dashboardDismissedAt'>):string|undefined{
  if(intake.temporalAdmission?.runId&&!intake.dashboardDismissedAt)return pendingQuestion(intake.messages);
}

/** What the page and the chat say of a request that went from planning to work without another word from the owner. */
export const startedByItself='Started by itself: the request says what to build, and no question was open.';
export const stopWords=(title:string)=>`To stop it, say in the superagent chat: cancel "${title}".`;

/** Words that ask for the work itself. A bare "yes" or "skip" answers whatever was asked. */
export function isStartWord(message:string|undefined):boolean{
 return isGoAhead(message)&&!/^\s*(yes|skip)\b/i.test(message!);
}

/** A bare go-ahead to a suggested route or scope line ("proceed", "skip", "go"): it asks for the work to be carried out. */
export function isGoAhead(message:string|undefined):boolean{
 return /^\s*(proceed|skip|go( ahead)?|start( it)?|yes|do it|just do it)[\s.!,]*$/i.test(message??'');
}
