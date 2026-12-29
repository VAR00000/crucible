import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {DecisionRole} from '../agents/backend-config.ts';
import {criteriaReminder,doubtReminder,invariantsReminder} from './invariant-verdict.ts';
import {measureReminder} from './measure-verdict.ts';
import {applyFileScope,hasFileScopeFinding} from './findings-ledger.ts';
import {readInvocationInput,readScopedInvocationArtifact} from '../contracts/invocation-input.ts';

export class RoleFormatError extends Error {
  reply?:string;
  constructor(message:string,reply?:string){super(message);this.reply=reply;}
}

/** Models escape an apostrophe as \' now and then (#1024). JSON has no such escape, so reading it as ' never changes a valid reply. */
export const plainApostrophes=(text:string)=>text.replace(/\\([\s\S])/g,(escape,char)=>char==="'"?char:escape);

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(plainApostrophes(text));
    return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

function parseUniqueObject(reply:string):Record<string,unknown>|undefined {
  const text=plainApostrophes(reply);
  const value=parseObject(text);
  if(!value)return;
  // The text is valid JSON. Consume strings as whole tokens and track keys per object, including objects in arrays.
  const objects:Set<string>[]=[];
  for(const [,brace,keyText,colon] of text.matchAll(/([{}])|("(?:\\.|[^"\\])*")(\s*:)?/g)){
    if(brace==='{')objects.push(new Set());
    else if(brace==='}')objects.pop();
    else if(keyText&&colon){
      const key:string=JSON.parse(keyText), keys=objects.at(-1)!;
      if(keys.has(key))throw new RoleFormatError(`Duplicate JSON key ${JSON.stringify(key).slice(0,200)}`,text);
      keys.add(key);
    }
  }
  return value;
}

// Models sometimes put a short prose preamble or a fenced block around the
// required JSON. Accept a reply only when it ends with one complete JSON
// object that starts on its own line; prose alone is never a result.
function structuredReply(content: string, parse = parseObject): Record<string, unknown> | undefined {
  const text = content.trim();
  const whole = parse(text.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
  if (whole) return whole;
  const fenced = /```(?:json)?[ \t]*\r?\n((?:(?!```)[\s\S])*?)\r?\n\s*```$/.exec(text)?.[1];
  if (fenced) { const value = parse(fenced); if (value) return value; }
  for (let index = text.indexOf('\n{'); index >= 0; index = text.indexOf('\n{', index + 1)) {
    const value = parse(text.slice(index + 1));
    if (value) return value;
  }
  return undefined;
}


/** A ruling reviewer must end with one verdict object, optionally fenced. */
export function finalReviewVerdict(content:string):Record<string,unknown>|undefined{
  const trimmed=content.trim();
  const text=/^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed)?.[1]??trimmed;
  try{
    const value=parseUniqueObject(text);
    if(value&&!Array.isArray(value)&&Object.hasOwn(value,'verdict'))return value;
  }catch(error){if(!(error instanceof RoleFormatError))throw error;}
}

export const FORMAT_REMINDER='Your last message did not contain the JSON result your instructions require. Reply again with only that JSON object, nothing else.';

/** The reminder for a reply that is not the JSON result; a reply that looks like one is told what does not parse. */
function formatReminder(answer:string){
  const text=answer.trim().replace(/^```(?:json)?\s*/,'').replace(/\s*```$/,'');
  if(!text.startsWith('{'))return FORMAT_REMINDER;
  try{JSON.parse(plainApostrophes(text));}
  catch(error){return FORMAT_REMINDER+` It was not valid JSON: ${(error as Error).message.slice(0,200)}`;}
  return FORMAT_REMINDER;
}

/**
 * The follow-up a role's final answer needs before the factory reads it: the missing JSON, then (for a Verifier
 * given invariants) the missing invariant reports. Each is asked once; `asked` records what was already sent.
 */
export function roleReminder(answer: string, input: string | undefined, asked: Set<string>, decisionRole?:DecisionRole): string | undefined {
  // The workflow corrects a malformed proposal once. The reviewer's final answer stands.
  if(decisionRole)return;
  const reply = structuredReply(answer);
  // A verdict that skips invariants or misaligns its criteria is malformed the same way: each gap is asked once.
  // The criteria reminder names the counts, so it is remembered by kind: another wrong count is not asked again.
  const [key, reminder] = (reply ? [['invariants', invariantsReminder(reply, input)], ['criteria', criteriaReminder(reply, input)], ['measures', measureReminder(reply, input)], ['doubts', doubtReminder(reply, input)]] : [['format', formatReminder(answer)]])
    .find(([kind, item]) => item && !asked.has(kind!) && !asked.has(item)) ?? [];
  if (!key || !reminder) return undefined;
  asked.add(key).add(reminder);
  return reminder;
}

export function roleResult(directory: string, decisionField?:'decision'|'ticketCheck'): Record<string, unknown> {
  const lines = readFileSync(join(directory, 'stdout.log'), 'utf8').trim().split(/\r?\n/);
  let response: Record<string, unknown> | undefined;
  let reply:string|undefined;
  const parse=decisionField?parseUniqueObject:parseObject;
  for (const line of lines) {
    let value;
    try { value = JSON.parse(line); } catch { continue; }
    if(!value||value.agentId)continue;
    if (value.type === 'assistant.message' && typeof value.data?.content === 'string') {
      const content = value.data.content.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
      if(content||value.data.toolRequests?.length)
        reply=content&&!value.data.toolRequests?.length&&!/^[\[{]/.test(content)?content:undefined;
      // Messages that also request tools are interim turns: only a whole-JSON reply counts there.
      const parsed = value.data.toolRequests?.length ? parse(content) : structuredReply(value.data.content,parse);
      if (parsed && (!decisionField||Object.hasOwn(parsed,decisionField))) response = parsed; // A later message may contain the final result.
    } else if(decisionField){
      if(Object.hasOwn(value,decisionField))response=parse(line);
    } else if (typeof value.candidate === 'string' || typeof value.message === 'string' || value.waiting || value.coordination || value.rulingRequest) response = value;
  }
  if (!response) throw new RoleFormatError('Role produced no structured result',reply);
  if(!decisionField&&typeof response.pass==='boolean'&&hasFileScopeFinding(response)){
    try{
      const invocation=JSON.parse(readScopedInvocationArtifact(directory,join(directory,'invocation.json'),
        'invocation.json','File scope verdict').toString('utf8'));
      const input=readInvocationInput({...invocation,directory}),marker='\n\nVerification candidate:\n';
      const start=input?.lastIndexOf(marker)??-1;
      if(input&&start>=0){
        const context=JSON.parse(input.slice(start+marker.length));
        if(context.impact&&typeof context.candidate==='string'&&typeof response.candidate==='string'&&
           /^[a-f0-9]{7,64}$/i.test(response.candidate)&&context.candidate.toLowerCase().startsWith(response.candidate.toLowerCase()))
          return applyFileScope(response,context.lessonScopeExempt===true);
      }
    }catch{/* Historical verdicts retain their original scope. */}
  }
  return response;
}

