import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {LESSONS_FILE} from './change-impact.ts';

/** The project lessons file: short, reviewed, read in full by every role. */
export {LESSONS_FILE};
export const LESSONS_LINE_CAP=40;

const lines=(text:string)=>text.replace(/\r?\n$/,'').split(/\r?\n/);

/** The lessons a workspace holds, for a role's input; absent when there are none. */
export function readLessons(workspace:string|undefined):{path:string;text:string}|undefined{
  if(!workspace)return;
  const path=join(workspace,LESSONS_FILE);
  try{
    const text=readFileSync(path,'utf8');
    return text.trim()?{path,text:lines(text).slice(0,LESSONS_LINE_CAP).join('\n')}:undefined;
  }catch{return;}
}

/** The finding for a candidate whose lessons file exceeds the cap; undefined within it. */
export function lessonsOverCap(text:string|undefined):string|undefined{
  if(text===undefined)return;
  const count=lines(text).length;
  return count>LESSONS_LINE_CAP?`${LESSONS_FILE} has ${count} lines; the cap is ${LESSONS_LINE_CAP}. Merge or drop older lessons so a new one fits.`:undefined;
}

export function lessonScopeChange(diff:string):boolean{
  const hunk=diff.indexOf('\n@@ ');
  const added=(hunk<0?'':diff.slice(hunk)).split(/\r?\n/)
    .filter(line=>line.startsWith('+')).map(line=>line.slice(1));
  const entries=added.filter(line=>line.trim()&&!/^#{1,6}\s/.test(line));
  return entries.length<=2&&entries.every(line=>/^(?:[-*+]\s+|\d+[.)]\s+)\S/.test(line));
}
