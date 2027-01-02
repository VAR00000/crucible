// Archived projects: hidden from the dashboard's tabs, picker and counts, their history kept on disk.
// Recorded beside the dashboard's project registry; archiving never deletes anything.
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {withFileLockSync} from '../platform/file-lock.ts';

const archiveFile = (state:string) => join(state,'dashboard','archived.json');

/** The archived project IDs of a state. */
export function archivedProjects(state:string):string[] {
  try {
    const value = JSON.parse(readFileSync(archiveFile(state),'utf8')) as {archived?:unknown};
    return Array.isArray(value.archived) ? value.archived.filter((item):item is string=>typeof item==='string') : [];
  } catch {return [];}
}

/** Archives or restores one project; returns whether anything changed. */
export function setArchived(state:string,project:string,archived:boolean):boolean {
  return withFileLockSync(join(state,'locks','archived'),()=>changeArchived(state,project,archived));
}
function changeArchived(state:string,project:string,archived:boolean):boolean {
  const current = archivedProjects(state);
  if (current.includes(project)===archived) return false;
  const next = archived ? [...current,project] : current.filter(item=>item!==project);
  mkdirSync(join(state,'dashboard'),{recursive:true});
  const temporary = archiveFile(state)+'.'+process.pid+'.tmp';
  writeFileSync(temporary,JSON.stringify({version:1,archived:next},null,2),{flush:true});
  renameSync(temporary,archiveFile(state));
  return true;
}
