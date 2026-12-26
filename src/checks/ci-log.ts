import type {CiJobEvidence} from './ci-check.ts';
import {redactCredentials} from '../platform/report-output.ts';

const tailBytes = 32 * 1024;
const masked = '[credential redacted]';

export function maskedLog(text:string,env:NodeJS.ProcessEnv):string {
  text=text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[^\S\n\t ]|[\p{Cf}]/gu,' ')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
  for (const [key,value] of Object.entries(env)) {
    if (/token|secret|password|api[_-]?key|credential|(?:^|_)pat$/i.test(key) && value && value.length>=4) {
      text=text.replaceAll(value,masked).replaceAll(encodeURIComponent(value),masked);
    }
  }
  return redactCredentials(text)
    .replace(/(?:-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)|^[\s\S]*?-----END [^\r\n]*PRIVATE KEY-----)/g,masked)
    .replace(/\b(https?:\/\/)[^\s/@]+@/gi,'$1'+masked+'@')
    .replace(/(https?:\/\/[^\s?<>]+)\?[^\s<>]+/gi,'$1?'+masked)
    .replace(/\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+\/-]+=*/gi,masked)
    .replace(/\b([\w.-]*(?:token|secret|password|api[_-]?key|credential)["']?\s*[:=]\s*)(?:\[credential redacted\]|"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,'$1'+masked);
}

/** The last lines of a job log, masked. Reading keeps no more than the tail in memory. */
export async function logTail(response:Response,env:NodeJS.ProcessEnv):Promise<Pick<CiJobEvidence,'tail'|'logGap'>> {
  if (!response.ok || !response.body) return {};
  const reader=response.body.getReader(), tail=Buffer.alloc(tailBytes);
  let total=0;
  let logGap:string|undefined;
  for (;;) {
    const chunk=await reader.read().catch(()=>undefined);
    if(!chunk){
      logGap='Log reading stopped before the end of the response.';
      break;
    }
    const {value,done}=chunk;
    if (done) break;
    const bytes=Buffer.from(value.buffer,value.byteOffset,value.byteLength);
    const offset=total%tailBytes;
    if (bytes.length>=tailBytes) {
      const last=bytes.subarray(-tailBytes),start=(total+bytes.length)%tailBytes;
      last.copy(tail,start,0,tailBytes-start);
      last.copy(tail,0,tailBytes-start);
    } else {
      bytes.copy(tail,offset,0,tailBytes-offset);
      if (bytes.length>tailBytes-offset) bytes.copy(tail,0,tailBytes-offset);
    }
    total+=bytes.length;
    if (total>16*1024*1024) { await reader.cancel(); return {}; }
  }
  const offset=total%tailBytes;
  const text=(total<=tailBytes?tail.subarray(0,total):Buffer.concat([tail.subarray(offset),tail.subarray(0,offset)])).toString('utf8');
  const start=total>tailBytes?text.indexOf('\n')+1:0;
  const end=logGap?text.lastIndexOf('\n')+1:text.length;
  const lines=total>tailBytes&&!start?'':text.slice(start,end);
  const redacted=maskedLog(lines,env).trimEnd().split('\n').slice(-20).join('\n');
  if(!logGap)return redacted?{tail:redacted.slice(-1400)}:{};
  // An interrupted stream can end mid-line. Keep whole lines at both bounds.
  const cutoff=redacted.length>1400?redacted.indexOf('\n',redacted.length-1401):undefined;
  const complete=cutoff===-1?'':redacted.slice(cutoff===undefined?0:cutoff+1);
  return {...(complete?{tail:complete}:{}),logGap};
}
