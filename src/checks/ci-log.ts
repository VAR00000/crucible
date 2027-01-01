import type {CiJobEvidence} from './ci-check.ts';
import {redactCredentials} from '../platform/report-output.ts';

const tailBytes = 32 * 1024;
const masked = '[credential redacted]';

const word=String.raw`(?:token|secret|password|passwd|passphrase|(?<=[_-])pass|(?<![a-z])pass(?=[ \t]*=)|(?<![a-z])pwd|credentials?|signature|(?<![a-z])sig|(?:api|access|account|private|secret|signing|encryption|shared)[_-]?(?:access[_-]?)?key(?:_base)?)`;
const secretVariable=/token|secret|password|passwd|passphrase|api[_-]?key|(?:private|access|account)[_-]?key|credential|(?:^|_)(?:pat|pass)$/i;
/** Settings that are no secret whatever their variable is called, such as TOKENIZERS_PARALLELISM=false. */
const plainSetting=/^(?:true|false|yes|no|none|null|undefined|auto|enabled|disabled|\d{1,5})$/i;
/** What stands for a value, a type or a call in an assertion or in code. Hiding it would hide the failure and protect nothing. */
const plainValue=String.raw`(?:undefined|null|none|nil|true|false|string|number|boolean|unknown|any|never|object|void)(?=$|[\s,;:)}\]|&"'\x60<>\\])|\[object |await |new |process\.env\b|[A-Za-z_$][\w$.]*\(`;
const assigned=new RegExp(String.raw`(?<![\w.-])([\w.-]*${word}(?:\\?["'])?[ \t]*(?::|=(?![=>]))[ \t]*)(?!${plainValue})(?:\[credential redacted\]|\\"[^"\\\n]*\\"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^\s,;]+)`,'gi');
const flagged=new RegExp(String.raw`(?<![\w-])(--[\w-]*${word}[ \t]+)(?![-<[]|(?:is|or|and|to|must|was|not|for|with|needs|option|flag)\b)(?:"[^"\n]*"|'[^'\n]*'|\S+)`,'gi');
/** A line of a key, also behind what a log puts before each line, such as a time or a container's name. */
const keyLine=String.raw`[^\n\\]{0,200}?(?<![\w+/=])[A-Za-z0-9+/=]{30,}[ \t]*`;
const keyBlock=new RegExp(String.raw`-----BEGIN [^\r\n-]*PRIVATE KEY-----(?:[\s\S]{0,12000}?-----END [^\r\n-]*PRIVATE KEY-----|(?:(?:\r?\n|\\r\\n|\\n)(?:[^\n\\]{0,200}?(?:Proc-Type|DEK-Info): [^\n\\]*|${keyLine}(?=\r?\n|\\|$)|[ \t]*(?=\n|\\n)))*)`,'g');
const wholeKeyLine=new RegExp(`^${keyLine}$`);

/** A key whose beginning was cut off: the lines of key text right before its end marker. */
function withoutKeyEnd(text:string):string {
  let done='',at=0;
  for(const end of text.matchAll(/-----END [^\r\n-]*PRIVATE KEY-----/g)){
    const lines=text.slice(at,end.index).split(/(\r?\n|\\r\\n|\\n)/);
    // Between the last full line of the key and the marker are at most a short line and what the log puts before the marker.
    let keep=[1,3,5].map(back=>lines.length-back).find(index=>index>=0&&wholeKeyLine.test(lines[index]!));
    if(keep===undefined)done+=lines.join('')+masked;
    else{
      while(keep>=2&&wholeKeyLine.test(lines[keep-2]!))keep-=2;
      done+=lines.slice(0,keep).join('')+masked;
    }
    at=end.index+end[0].length;
  }
  return done+text.slice(at);
}

/** The text without the credentials in it: known shapes, named values, the environment's own secrets. Mask before cutting, because half a token has no shape. */
export function maskCredentials(text:string,env:NodeJS.ProcessEnv):string {
  for (const [key,value] of Object.entries(env)) {
    if (secretVariable.test(key) && value && value.length>=4 && !plainSetting.test(value)) {
      text=text.replaceAll(value,masked).replaceAll(encodeURIComponent(value),masked);
    }
  }
  return withoutKeyEnd(redactCredentials(text.replace(/\b(https?:\/\/)[^\s/?#"'<>]{1,500}@/gi,'$1'+masked+'@')).replace(keyBlock,masked))
    .replace(/\b(authorization\\?["']?[ \t]*[:=][ \t]*\\?["']?(?:(?:basic|bearer|token|digest)[ \t]+)?)(?!\[credential)[^\s"',\\]+/gi,'$1'+masked)
    .replace(/\b(?:[Bb]earer|BEARER|[Bb]asic|BASIC)[ \t]+(?=[A-Za-z._~+/-]*[\dA-Z=]|[a-z._~+/-]{16})[A-Za-z0-9._~+/-]+=*/g,masked)
    // A connection string: its values run up to the semicolon.
    .replace(/(;[ \t]*(?:password|pwd)[ \t]*=[ \t]*)[^;\n"']+/gi,'$1'+masked).replace(/\b((?:password|pwd)=)[^;\n"']+(?=;)/gi,'$1'+masked)
    .replace(/\b([A-Z][A-Z\d_]*_KEY=)[^\s"']+/g,'$1'+masked)
    .replace(assigned,'$1'+masked).replace(flagged,'$1'+masked);
}

/** What a check, a build or a CLI printed, as plain text without its credentials. */
export function maskedLog(text:string,env:NodeJS.ProcessEnv):string {
  text=text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[^\S\n\t ]|[\p{Cf}]/gu,' ')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
  // A query can carry a credential under any name. A place in a file that follows it stays.
  return maskCredentials(text,env).replace(/(https?:\/\/[^\s?<>"'`\\]{1,2000})\?([^\s<>"'`\\]+)/gi,(_match,address:string,query:string)=>
    address+'?'+masked+(/(?::\d+){1,2}\)?[:,]?$/.exec(query)?.[0]??''));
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
