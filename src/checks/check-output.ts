import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {maskedLog} from './ci-log.ts';

/** More than the repair gets, so that a value masked near the end leaves enough, and little enough that a huge log takes no time. */
const readEnd=256_000;
/** The end of a log from the first whole line, or the first whole word or value where it has one line: what the cut left of a credential has no shape. */
function logEnd(path:string):string{
  const text=readFileSync(path,'utf8').replace(/\r\n/g,'\n').trim();
  if(text.length<=readEnd)return text;
  const end=text.slice(-readEnd),line=end.indexOf('\n'),start=line<0?end.search(/[\s,}]/):line;
  return start<0?'(one line without a space, too long to show)':end.slice(start+1);
}

/** The end of a failed check's stdout and stderr, so the repairing Developer sees what the check said, without its credentials. */
export function failedCheckOutput(directory:string,limit=2000):string|undefined{
  const parts=['stdout.log','stderr.log'].map(name=>join(directory,name)).filter(path=>existsSync(path))
    .map(path=>maskedLog(logEnd(path),process.env).trim()).filter(Boolean);
  if(!parts.length)return;
  const output=parts.join('\n');
  return output.length>limit?'…'+output.slice(-limit):output;
}
