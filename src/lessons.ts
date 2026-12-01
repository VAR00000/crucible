import {appendFileSync,existsSync,mkdirSync,readFileSync} from 'node:fs';
import {dirname,join} from 'node:path';

/** The project lessons file: short, reviewed, read in full by every role. */
export const LESSONS_FILE='.factory/lessons.md';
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

/**
 * Promotes one project lesson to the owner's house rules (layer 3). Only the owner runs this.
 * `selector` is a 1-based line number or text the line contains.
 */
export function promoteLesson(repo:string,selector:string,houseRules:string,project:string):string{
  const path=join(repo,LESSONS_FILE);
  if(!existsSync(path))throw Error(`${path} does not exist`);
  const candidates=lines(readFileSync(path,'utf8')).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'));
  const all=lines(readFileSync(path,'utf8'));
  const byNumber=/^\d+$/.test(selector)?all[Number(selector)-1]?.trim():undefined;
  const matches=byNumber?[byNumber]:candidates.filter(line=>line.toLowerCase().includes(selector.toLowerCase()));
  if(matches.length!==1||!matches[0])throw Error(matches.length?`"${selector}" matches ${matches.length} lessons; give a line number`:`No lesson matches "${selector}"`);
  const lesson=matches[0].replace(/^[-*]\s*/,'');
  const existing=existsSync(houseRules)?readFileSync(houseRules,'utf8'):'';
  if(existing.includes(lesson))return lesson;
  mkdirSync(dirname(houseRules),{recursive:true});
  appendFileSync(houseRules,`${existing&&!existing.endsWith('\n')?'\n':''}${existing.includes('## Promoted lessons')?'':`${existing?'\n':''}## Promoted lessons\n\n`}- ${lesson} (promoted from ${project})\n`);
  return lesson;
}
