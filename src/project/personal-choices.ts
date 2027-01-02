// Setup answers that belong to the person at this computer, not to the project: whether they use it here, connect a chat or let a
// superagent act for them. crucible.json is shared with the team, so a colleague's "no" must not answer for everyone.
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {withFileLock} from '../platform/file-lock.ts';

export const personalStages:readonly string[]=['registration','owner','chat'];

const choicesFile=(state:string)=>join(state,'setup-choices.json');
function readChoices(state:string,strict=false):Record<string,string[]>{
  try{
    const value=JSON.parse(readFileSync(choicesFile(state),'utf8'));
    return value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  }catch(error){
    // Saving over a file that cannot be read would lose the answers for every other project.
    if(strict&&(error as NodeJS.ErrnoException).code!=='ENOENT')throw Error(`Could not read your saved setup answers in ${choicesFile(state)}: ${(error as Error).message}. Repair or delete that file.`);
    return {};
  }
}

/** The stages this person declined for the project. */
export function personalDeclines(state:string,project:string):string[]{
  const choices=readChoices(state),declined=Object.hasOwn(choices,project)?choices[project]:undefined;
  return Array.isArray(declined)?declined.filter(stage=>personalStages.includes(stage)):[];
}

function changeChoices(state:string,change:(choices:Record<string,string[]>)=>void){
  return withFileLock(join(state,'locks','setup-choices'),async()=>{
    const choices=readChoices(state,true),pending=choicesFile(state)+'.'+randomUUID()+'.tmp';
    change(choices);
    writeFileSync(pending,JSON.stringify(choices,null,2)+'\n',{flag:'wx',flush:true});
    renameSync(pending,choicesFile(state));
  });
}

export async function declinePersonally(state:string,project:string,stage:string){
  mkdirSync(join(state,'locks'),{recursive:true});
  await changeChoices(state,choices=>{
    Object.defineProperty(choices,project,{value:[...new Set([...personalDeclines(state,project),stage])],enumerable:true,configurable:true,writable:true});
  });
}

/** A project that is removed and registered again later asks these questions again. */
export async function forgetPersonalChoices(state:string,project:string){
  if(!Object.hasOwn(readChoices(state),project))return;
  await changeChoices(state,choices=>{delete choices[project];});
}
