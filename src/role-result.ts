import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {invariantsReminder} from './invariant-verdict.ts';

export class RoleFormatError extends Error {
  reply?:string;
  constructor(message:string,reply?:string){super(message);this.reply=reply;}
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

// Models sometimes put a short prose preamble or a fenced block around the
// required JSON. Accept a reply only when it ends with one complete JSON
// object that starts on its own line; prose alone is never a result.
function structuredReply(content: string): Record<string, unknown> | undefined {
  const text = content.trim();
  const whole = parseObject(text.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
  if (whole) return whole;
  const fenced = /```(?:json)?[ \t]*\r?\n((?:(?!```)[\s\S])*?)\r?\n\s*```$/.exec(text)?.[1];
  if (fenced) { const value = parseObject(fenced); if (value) return value; }
  for (let index = text.indexOf('\n{'); index >= 0; index = text.indexOf('\n{', index + 1)) {
    const value = parseObject(text.slice(index + 1));
    if (value) return value;
  }
  return undefined;
}

/** Whether a final message carries the structured JSON result the role contract requires. */
export function hasStructuredReply(content: string): boolean { return structuredReply(content) !== undefined; }

export const FORMAT_REMINDER='Your last message did not contain the JSON result your instructions require. Reply again with only that JSON object, nothing else.';

/**
 * The follow-up a role's final answer needs before the factory reads it: the missing JSON, then (for a Verifier
 * given invariants) the missing invariant reports. Each is asked once; `asked` records what was already sent.
 */
export function roleReminder(answer: string, input: string | undefined, asked: Set<string>): string | undefined {
  const reply = structuredReply(answer);
  const reminder = reply ? invariantsReminder(reply, input) : FORMAT_REMINDER;
  if (!reminder || asked.has(reminder)) return undefined;
  asked.add(reminder);
  return reminder;
}

export function roleResult(directory: string): Record<string, unknown> {
  const lines = readFileSync(join(directory, 'stdout.log'), 'utf8').trim().split(/\r?\n/);
  let response: Record<string, unknown> | undefined;
  let reply:string|undefined;
  for (const line of lines) {
    let value;
    try { value = JSON.parse(line); } catch { continue; }
    if(value.agentId)continue;
    if (value.type === 'assistant.message' && typeof value.data?.content === 'string') {
      const content = value.data.content.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
      if(content||value.data.toolRequests?.length)
        reply=content&&!value.data.toolRequests?.length&&!/^[\[{]/.test(content)?content:undefined;
      // Messages that also request tools are interim turns: only a whole-JSON reply counts there.
      const parsed = value.data.toolRequests?.length ? parseObject(content) : structuredReply(value.data.content);
      if (parsed) response = parsed; // A later message may contain the final result.
    } else if (typeof value.candidate === 'string' || typeof value.message === 'string' || value.waiting || value.coordination) response = value;
  }
  if (!response) throw new RoleFormatError('Role produced no structured result',reply);
  return response;
}

