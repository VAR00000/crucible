import {openTracker,projectTracker,ticketIdentity} from '../project/tracker.ts';
import type {FactoryStore,Intake} from '../store.ts';

/** A linked continuation must not repeat work its parent goal already assigned, and must name any ticket it binds. */
export function assertContinuationScope(store:FactoryStore,intake:Pick<Intake,'continuationOf'|'continuationMessageIndex'|'messages'|'sources'|'brief'|'plan'|'temporalProject'>):void {
  if(!intake.continuationOf)return;
  const parent=store.intake(intake.continuationOf);
  const assigned=parent.plan??(parent.brief?[parent.brief]:[]);
  const normalize=(text:string)=>text.trim().replace(/\s+/g,' ').toLowerCase();
  const previousTitles=new Set(assigned.flatMap(item=>[item.outcome,item.ticket?.title]).filter((title):title is string=>!!title).map(normalize));
  const project=intake.temporalProject??store.project(parent.project);
  const tracker=openTracker(projectTracker(project),project.repo);
  const reference=(ref:string)=>{
    const ticket=tracker?.parseRef(ref);
    return tracker&&ticket&&ticketIdentity(tracker,ticket);
  };
  const bound=new Set<string>(),existingRefs=new Set<string>();
  for(const {ticket,settlement} of store.tickets(parent.id))if(ticket&&tracker){
    const identity=ticketIdentity(tracker,ticket);
    if(!identity)continue;
    bound.add(identity);
    if(!settlement?.closed)existingRefs.add(identity);
  }
  for(const item of assigned){
    const identity=item.ticket?.ref&&reference(item.ticket.ref);
    if(identity&&!bound.has(identity))existingRefs.add(identity);
  }
  const start=intake.continuationMessageIndex??parent.messages.length;
  const named=new Set(intake.messages.slice(start).flatMap(message=>message.role==='user'?
    [...message.content.matchAll(/https:\/\/[^\s<>"'`]+|\bAB#\d+|#\d+|\b(?:ticket|issue|work item)\s+(\d+)\b/gi)]
      .map(match=>reference(match[1]??match[0].replace(/[\]),.;!?]+$/,''))):[]));
  for(const item of intake.plan??(intake.brief?[intake.brief]:[])){
    const source=!intake.plan&&intake.sources?.find(entry=>entry.message>=start&&entry.status==='read'&&tracker?.parseRef(entry.url));
    const ref=item.ticket?.ref||(source?source.url:undefined);
    const identity=ref&&reference(ref);
    if(previousTitles.has(normalize(item.outcome))||item.ticket?.title&&previousTitles.has(normalize(item.ticket.title))||
      identity&&existingRefs.has(identity))
      throw Error(`The linked plan repeats work already assigned in ${parent.id}. Continue only the unanswered work or use crucible amend --intake ${parent.id} <revision> <request-id> <message.txt> <outcome>.`);
    if(identity&&!named.has(identity))throw Error(`The continuation must explicitly name ticket ${ref} in a human reply before binding it.`);
  }
}
