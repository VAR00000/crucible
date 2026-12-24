/**
 * What a Verifier says about changes to what a ticket is judged by (#1183): the tests, benchmarks, build and check settings that
 * decide whether its result counts. The Runner lists them (measure-changes.ts); each needs an answer, and a weakening rejects.
 */
import {reviewedCandidate} from './invariant-verdict.ts';

/** One listed change. A path ending in `/` stands for several changed files below that directory. */
export interface MeasureChange {path:string;what:string}
interface MeasureAnswer {paths:string[];status:'needed'|'weakens';why:string}

export const MEASURE_GUIDANCE='This candidate changes what it is judged by. `measureChanges` beside the candidate lists each such file: existing tests or benchmarks that lost lines, and build, lint, test, CI or check settings. '+
  'Read each change against the base. Add top-level "measureChanges":[{"paths":["listed path"],"status":"needed|weakens","why":"one line"}] to your verdict, and cover every listed path; one entry may cover several, and a directory ending in / covers what is below it. '+
  '`needed`: the ticket, an amendment or the owner\'s own words call for it, or the judgement stays as strict as before. That a check or an unchanged limit passes with the change is no reason for `needed`. '+
  '`weakens`: it makes a check, test or limit pass, or look met, without the result behind it: a removed or loosened assertion, a raised limit, a skipped case, or a build that hides or strips what is measured. '+
  'The Runner rejects the candidate for a `weakens` entry, so do not repeat it in `findings`.';

const listed=(input:string|undefined):MeasureChange[]=>{
  const value=reviewedCandidate(input)?.measureChanges;
  return Array.isArray(value)?value.filter((item):item is MeasureChange=>typeof item?.path==='string'):[];
};

const plain=(path:string)=>path.trim().replaceAll('\\','/').replace(/^\.\//,'');
function answers(verdict:Record<string,unknown>):MeasureAnswer[]{
  return (Array.isArray(verdict.measureChanges)?verdict.measureChanges:[]).flatMap(item=>{
    const {paths,status,why}=(item??{}) as {paths?:unknown;status?:unknown;why?:unknown};
    if(!Array.isArray(paths)||status!=='needed'&&status!=='weakens'||typeof why!=='string'||!why.trim())return [];
    const named=paths.filter((path):path is string=>typeof path==='string'&&!!path.trim()).map(plain);
    return named.length?[{paths:named,status,why:why.trim()}]:[];
  });
}

/** The listed changes a verdict does not answer for. */
function unanswered(verdict:Record<string,unknown>,input:string|undefined):string[]{
  const covered=answers(verdict).flatMap(answer=>answer.paths);
  return listed(input).map(item=>item.path).filter(path=>!covered.some(cover=>cover===path||cover.endsWith('/')&&path.startsWith(cover)));
}

/** Why a pass does not count yet: a listed change without an answer. The Verifier is asked again, never the Developer. */
export function measureReminder(verdict:Record<string,unknown>|undefined,input:string|undefined):string|undefined{
  if(!verdict||verdict.pass!==true)return;
  const missing=unanswered(verdict,input);
  return missing.length?'Your verdict does not answer for every change to what this candidate is judged by. Missing in "measureChanges": '+
    `${missing.slice(0,20).join(', ')}${missing.length>20?` and ${missing.length-20} more`:''}. Reply again with only the complete JSON verdict, with a {"paths","status":"needed"|"weakens","why"} entry that covers each.`:undefined;
}

/** The findings that reject a candidate because it weakens what it is judged by, whatever `pass` says. */
export function measureFindings(verdict:Record<string,unknown>):string[]{
  return answers(verdict).filter(answer=>answer.status==='weakens').map(({paths,why})=>
    `The change to ${paths.join(', ')} weakens what this ticket is judged by: ${why} Undo it and meet the requirement itself, or say in \`summary\` why it cannot be met.`);
}

/** The changes the Verifier approved, one line each, for the owner. */
export function approvedMeasures(verdict:Record<string,unknown>):string[]{
  return answers(verdict).filter(answer=>answer.status==='needed').map(({paths,why})=>
    `Approved change to what the ticket is judged by (${paths.join(', ')}): ${why}`);
}
