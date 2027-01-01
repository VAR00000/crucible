import {copyFileSync,createReadStream,existsSync,readFileSync,renameSync,rmSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {stripVTControlCharacters} from 'node:util';
import {join} from 'node:path';
import {maskCredentials,maskedLog,maskedReport} from './ci-log.ts';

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

const blockSize=1_000_000,longestWord=32_000_000,longestKey=16_000;
/** Where a block of a log can end without cutting a credential in two: after a line, else after a word where both sides hide the same apart as together, and never inside a private key. */
function blockEnd(text:string,env:NodeJS.ProcessEnv):number{
  let end=text.lastIndexOf('\n')+1;
  // The text goes on after this part, so a cut needs enough behind it to show whether a value follows. Without a cut, the block grows.
  // Only a quoted value of more than 500 characters with spaces in it can still be cut.
  for(let at=text.length-500,tries=0;!end&&at>0&&tries<1000;at--){
    if(!/[\s,}]/.test(text[at-1]!))continue;
    tries++;
    const before=text.slice(Math.max(0,at-500),at),after=text.slice(at,at+500);
    if(maskCredentials(before+after,env)===maskCredentials(before,env)+maskCredentials(after,env))end=at;
  }
  const key=text.lastIndexOf('-----BEGIN ',end);
  return key>0&&end-key<longestKey&&!text.slice(key,end).includes('-----END ')?key:end;
}
/** Colour codes can stand between a name and its value. They go only where there is something to hide. */
function hidden(text:string,env:NodeJS.ProcessEnv):string{
  const plain=stripVTControlCharacters(text),masked=maskedReport(plain,env);
  return masked===plain?text:masked;
}

/**
 * Hides the credentials in the saved output of a check that has ended, because an agent can open those files itself (#1408).
 * A log without any keeps its exact bytes. Running it again changes nothing.
 */
export async function hideLogCredentials(directory:string,env:NodeJS.ProcessEnv=process.env):Promise<void>{
  for(const name of ['stdout.log','stderr.log']){
    const path=join(directory,name),copy=path+'.hidden';
    if(!existsSync(path))continue;
    const output=await open(copy,'w');
    let changed=false;
    try{
      try{
        const write=async(text:string)=>{
          const safe=hidden(text,env);
          changed||=safe!==text;
          await output.write(safe);
        };
        let rest='';
        for await(const part of createReadStream(path,{encoding:'utf8',highWaterMark:blockSize})){
          rest+=part;
          const end=rest.length<blockSize?0:blockEnd(rest,env);
          if(end){await write(rest.slice(0,end));rest=rest.slice(end);}
          else if(rest.length>longestWord){rest='';changed=true;await output.write('(text without a space, too long to check for credentials)\n');}
        }
        if(rest)await write(rest);
      }finally{await output.close();}
      if(!changed)continue;
      // On Windows a process that the check left behind can hold the file open, and then only its content can be replaced.
      try{renameSync(copy,path);}catch{copyFileSync(copy,path);}
    }finally{rmSync(copy,{force:true});}
  }
}
