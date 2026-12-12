// The triage dry run (#593): while triage.autoApply is off, every proposal the Orchestrator brings to the owner records
// whether Crucible would have applied it on its own, next to what the owner actually answered. The report measures how
// often automatic application would have applied something the owner refused (the false-clear rate) before anyone
// turns triage.autoApply on.
import {appendFileSync,mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {stateLocation} from './path-identity.ts';

export interface TriageDryRunAnswer {
  /** proposal: the owner chose the proposed decision; other: another suggested answer; instruction: their own text. */
  kind:'proposal'|'other'|'instruction'|'recheck'|'expired';
  by?:'owner'|'superagent';
  /** The chosen suggestion's id and label. */
  answer?:string;
  label?:string;
}

export interface TriageDryRunEntry {
  /** Workflow, run and hold: one entry per hold. */
  id:string;
  at:string;
  intake:string;
  ticket:string;
  hold:string;
  proposal:'rule'|'split'|'narrow'|'question';
  wouldApply:boolean;
  reason:string;
  class?:string;
  answer:TriageDryRunAnswer;
}

const FILE='triage-dry-run.jsonl';

/** Where the records of one Factory state live: next to factory.sqlite. */
export const triageDryRunPath=(stateFile:string)=>join(stateLocation(stateFile),FILE);

/** Appends one record. A retried append writes the same id again; readers keep the last. */
export function appendTriageDryRun(stateFile:string,entry:TriageDryRunEntry):void {
  const path=triageDryRunPath(stateFile);
  mkdirSync(stateLocation(stateFile),{recursive:true});
  appendFileSync(path,JSON.stringify(entry)+'\n');
}

const isEntry=(value:unknown):value is TriageDryRunEntry=>{
  const entry=value as TriageDryRunEntry;
  return !!entry&&typeof entry==='object'&&typeof entry.id==='string'&&typeof entry.wouldApply==='boolean'&&
    typeof entry.answer==='object'&&!!entry.answer&&typeof entry.answer.kind==='string';
};

/** The recorded holds, one per id (the last record wins); a torn or foreign line is skipped. */
export function readTriageDryRun(stateFile:string):TriageDryRunEntry[] {
  let text='';
  try{text=readFileSync(triageDryRunPath(stateFile),'utf8');}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
  const entries=new Map<string,TriageDryRunEntry>();
  for(const line of text.split(/\r?\n/)){
    if(!line.trim())continue;
    try{const value:unknown=JSON.parse(line);if(isEntry(value))entries.set(value.id,value);}catch{/* A torn last line. */}
  }
  return [...entries.values()];
}

export interface TriageDryRunReport {
  holds:number;
  /** Holds the owner answered with a suggestion or their own text. A superagent's answer is not the owner's judgement. */
  ownerAnswered:number;
  wouldApply:{total:number;ownerAccepted:number;ownerRefused:number;unanswered:number};
  wouldAsk:{total:number;ownerAccepted:number;ownerRefused:number;unanswered:number};
  /** Share of owner-answered would-apply holds that the owner refused, or null before any such answer. */
  falseClearRate:number|null;
  falseClears:TriageDryRunEntry[];
  superagentAnswered:number;
}

/** Counts what automatic application would have done against the owner's actual answers. */
export function triageDryRunReport(entries:TriageDryRunEntry[]):TriageDryRunReport {
  const owner=entries.filter(entry=>entry.answer.by!=='superagent');
  const answered=(entry:TriageDryRunEntry)=>entry.answer.kind==='proposal'||entry.answer.kind==='other'||entry.answer.kind==='instruction';
  const tally=(group:TriageDryRunEntry[])=>({total:group.length,ownerAccepted:group.filter(entry=>entry.answer.kind==='proposal').length,
    ownerRefused:group.filter(entry=>answered(entry)&&entry.answer.kind!=='proposal').length,unanswered:group.filter(entry=>!answered(entry)).length});
  const wouldApply=tally(owner.filter(entry=>entry.wouldApply&&entry.proposal!=='question'));
  const wouldAsk=tally(owner.filter(entry=>!entry.wouldApply&&entry.proposal!=='question'));
  const decided=wouldApply.ownerAccepted+wouldApply.ownerRefused;
  return {holds:entries.length,ownerAnswered:owner.filter(answered).length,wouldApply,wouldAsk,
    falseClearRate:decided?wouldApply.ownerRefused/decided:null,
    falseClears:owner.filter(entry=>entry.wouldApply&&entry.proposal!=='question'&&answered(entry)&&entry.answer.kind!=='proposal'),
    superagentAnswered:entries.length-owner.length};
}

export function formatTriageDryRunReport(report:TriageDryRunReport):string {
  if(!report.holds)return 'No triage proposal has reached the owner since the dry run started. Records appear when triage.autoApply is off and the Orchestrator proposes a rule, split or narrowing.';
  const percent=(value:number|null)=>value===null?'not measured yet':`${(value*100).toFixed(1)}%`;
  return [
    `Triage dry run: ${report.holds} owner holds recorded, ${report.ownerAnswered} answered by the owner.`,
    `Would have applied: ${report.wouldApply.total} (owner accepted ${report.wouldApply.ownerAccepted}, refused ${report.wouldApply.ownerRefused}, unanswered ${report.wouldApply.unanswered}).`,
    `Would have asked: ${report.wouldAsk.total} (owner accepted ${report.wouldAsk.ownerAccepted}, refused ${report.wouldAsk.ownerRefused}, unanswered ${report.wouldAsk.unanswered}).`,
    `False-clear rate: ${percent(report.falseClearRate)}.`,
    ...(report.superagentAnswered?[`${report.superagentAnswered} holds answered by a superagent are left out.`]:[]),
    ...report.falseClears.map(entry=>`- ${entry.at} ${entry.intake}/${entry.ticket} ${entry.hold}: ${entry.proposal} cleared, owner answered ${
      entry.answer.kind==='instruction'?'with their own instruction':`"${entry.answer.label??entry.answer.answer}"`}`),
  ].join('\n');
}
