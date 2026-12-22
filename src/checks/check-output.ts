import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

/** The end of a failed check's stdout and stderr, so the repairing Developer sees what the check said. */
export function failedCheckOutput(directory:string,limit=2000):string|undefined{
  const parts=['stdout.log','stderr.log'].map(name=>join(directory,name)).filter(path=>existsSync(path))
    .map(path=>readFileSync(path,'utf8').replace(/\r\n/g,'\n').trim()).filter(Boolean);
  if(!parts.length)return;
  const output=parts.join('\n');
  return output.length>limit?'…'+output.slice(-limit):output;
}
