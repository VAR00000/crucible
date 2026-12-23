import {appendFileSync,mkdirSync,renameSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {inspect} from 'node:util';
import {reportOutput} from './report-output.ts';

export function errorStack(error:unknown):string {
  try {return error instanceof Error ? error.stack??error.message : inspect(error,{customInspect:false});}
  catch {return 'Error details could not be read.';}
}

/** Keep one previous log alongside the current one. Logging failures must never stop the dashboard. */
export function dashboardLogger(state:string,maxBytes=256*1024) {
  return jsonLineLogger(join(state,'dashboard'),'dashboard',maxBytes,reportOutput(state));
}

export function jsonLineLogger(directory:string,name:string,maxBytes=256*1024,output=reportOutput()) {
  const file = join(directory,name+'.log');
  return (event:string,fields:Record<string,string|number|boolean|null|undefined>={}) => {
    try {
      const at = new Date().toISOString();
      let line = Buffer.from(output.json({at,event,...fields})+'\n');
      if (line.length>maxBytes) {
        const prefix = JSON.stringify({at,event,truncated:true,detail:''}).slice(0,-2);
        // An escaped character can occupy up to six bytes in JSON.
        const available = Math.max(0,Math.floor((maxBytes-Buffer.byteLength(prefix)-4)/6));
        line = Buffer.from(prefix+JSON.stringify(line.toString('utf8').slice(0,available))+'}\n');
      }
      mkdirSync(directory,{recursive:true});
      const size = statSync(file,{throwIfNoEntry:false})?.size??0;
      if (size && size+line.length>maxBytes) renameSync(file,file+'.1');
      appendFileSync(file,line,{mode:0o600});
      return true;
    } catch (error) {
      console.error('Factory '+name+' could not log '+event,error);
      return false;
    }
  };
}

export const workerLogger = (state:string) => jsonLineLogger(state,'worker');
