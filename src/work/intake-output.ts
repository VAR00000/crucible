import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {startedByItself,stopWords} from '../state/intake-question.ts';

interface IntakeReplyDocument {
 id:string;revision:number;ready:boolean;next:string;lastError?:string;
 continuationOf?:string;trackerNotice?:string;warnings?:string[];
 status?:{status:string};
 /** The planning turn has not run: it waits for the owner. */
 need?:{kind:'cost-budget'|'paused';reason:string;suggestedAnswer?:string;why?:string;/** Sets the suggested limit. */command?:string};
 /** The work started with this reply, without another word from the owner. */
 selfStarted?:true;startNotice?:string;
 messages:{role:string;content:string}[];
 started?:{status?:string;message?:string;tickets?:{outcome:string;url?:string}[];ticketNotice?:string};
}

/** The complete reply document, kept for scripts and diagnosis; the terminal shows text. */
export function writeIntakeReply(state:string,document:IntakeReplyDocument):string{
 const directory=join(state,'intake-replies');
 mkdirSync(directory,{recursive:true});
 const file=join(directory,`${document.id}-r${document.revision}.json`);
 writeFileSync(file,JSON.stringify(document,null,2)+'\n','utf8');
 return file;
}

/** The Orchestrator's answer to this turn: only an assistant message after the last user message belongs to it. */
export function turnReply(document:Pick<IntakeReplyDocument,'messages'>):string|undefined{
 const last=document.messages.at(-1);
 return last?.role==='assistant'?last.content.trim()||undefined:undefined;
}

/** Says of a start that nobody was asked about why it happened and how to stop it. */
export const startNotice=(document:Pick<IntakeReplyDocument,'selfStarted'|'started'>,title:string):{startNotice?:string}=>
 document.selfStarted&&document.started&&document.started.status!=='waiting'?{startNotice:startedByItself+' '+stopWords(title)}:{};

/** A turn that failed without answering: the error, not an earlier reply. */
export function failedTurn(document:Pick<IntakeReplyDocument,'messages'|'lastError'>):string|undefined{
 return document.lastError&&!turnReply(document)?document.lastError:undefined;
}

export function intakeReplyText(document:IntakeReplyDocument,file:string):string{
 const failure=failedTurn(document);
 const link=document.continuationOf?`Linked intake ${document.id} continues planning from ${document.continuationOf}.`:undefined;
 if(failure)return [`The planning turn failed: ${failure}`,...(link?[link]:[]),`Full record: ${file}`,`Retry or reply with: ${document.next}`].join('\n');
 if(document.need?.kind==='paused')return [document.need.reason,`The request is saved as ${document.id}.`,`Full record: ${file}`,`Follow it with: ${document.next}`].join('\n');
 if(document.need)return [`Planning has not started. ${document.need.reason}`,
  `The request is saved as ${document.id}. Raise the limit (${document.need.command??'crucible setup budget'}), then let it go on with: ${document.next}`,
  ...document.need.suggestedAnswer?[`Offer the owner this answer, with its number: “${document.need.suggestedAnswer}”. ${document.need.why}`]:[],`Full record: ${file}`].join('\n');
 const reply=turnReply(document)??'(The Orchestrator sent no message.)';
 const lines=[reply,''];
 if(link)lines.push(link);
 if(document.trackerNotice)lines.push(document.trackerNotice);
 lines.push(...document.warnings??[]);
 if(document.status)lines.push(`Goal is ${document.status.status}.`);
 if(['waiting','paused'].includes(document.started?.status??'')&&document.started?.message)lines.push(document.started.message);
 if(document.started?.ticketNotice)lines.push(document.started.ticketNotice);
 if(document.startNotice)lines.push(document.startNotice);
 for(const ticket of document.started?.tickets??[])if(ticket.url)lines.push(`Ticket for ${ticket.outcome}: ${ticket.url}`);
 lines.push(`Full reply: ${file}`);
 lines.push(`${document.started?'Follow it with':document.ready?'Start delivery with':'Reply with'}: ${document.next}`);
 return lines.join('\n');
}
