import type {Intake} from '../store.ts';
export function openIntakeQuestion(intake:Pick<Intake,'temporalAdmission'|'messages'|'dashboardDismissedAt'>):string|undefined{
  if(!intake.temporalAdmission?.runId||intake.dashboardDismissedAt)return;
  const reply=intake.messages.at(-1);
  if(reply?.role!=='assistant'||reply.ownerPending===false)return;
  // Older replies carry their question only in the message.
  if(reply.ownerPending===true||/\?(?:[\s*`"')\]]|$)/.test(reply.content)||
    /^\s*(?:#+\s+|\*\*)?(?:open questions|questions for you|what i need from you)\b/im.test(reply.content))return reply.content;
}
