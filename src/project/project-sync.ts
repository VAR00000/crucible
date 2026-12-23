import {readFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {join} from 'node:path';
import {samePath} from '../platform/path-identity.ts';
import {loadProject} from './project.ts';
import type {Project} from './project.ts';
import {FactoryStore} from '../store.ts';

/** Fields the stored record owns: a start's upstream, the owner's model choices and the delivery a goal captured are not in crucible.json. */
const recordOwned=new Set(['upstream','modelPreferences','delivery','configFile','targetSource']);
export const PROJECT_SYNC_COMMAND='crucible setup sync';

const plain=(value:unknown)=>JSON.parse(JSON.stringify(value??null));

/** The settings in which the stored project record differs from the project file (#78). Empty when they agree. */
export function projectRecordDrift(record:Project,current:Project):string[]{
  const names=new Set([...Object.keys(record),...Object.keys(current)]);
  return [...names].filter(name=>!recordOwned.has(name)).filter(name=>{
    const [before,after]=[(record as unknown as Record<string,unknown>)[name],(current as unknown as Record<string,unknown>)[name]];
    return name==='repo'?!samePath(String(before),String(after)):!isDeepStrictEqual(plain(before),plain(after));
  }).sort();
}

/** Reads the project file as the stored record would hold it, keeping what only the record knows. */
export function projectFromFile(state:string,file:string,record:Project):Project{
  const loaded=loadProject(file,readFileSync(file,'utf8'),state);
  return {...loaded,...(record.upstream?{upstream:record.upstream}:{}),...(record.modelPreferences?{modelPreferences:record.modelPreferences}:{}),
    ...(record.targetSource&&loaded.target===record.target?{targetSource:record.targetSource}:{})};
}

/**
 * A repository or target that differs between the record and the file, as `target main -> dev`. A sync never moves them: goals,
 * worktrees and grants are bound to the registered pair, so a moved project needs a new identity.
 */
export function identityChange(record:Project,current:Project):string|undefined{
  const changes=[...(!samePath(String(record.repo),String(current.repo))?[`repo ${record.repo} -> ${current.repo}`]:[]),
    ...(record.target!==current.target?[`target ${record.target} -> ${current.target}`]:[])];
  return changes.length?changes.join(', '):undefined;
}
const identityFix=(change:string)=>`The project file moves the project (${change}), which a sync never does: `+
  'Restore "target" and "repo" in crucible.json, or give the project a new id and run crucible init to register it as a new project identity.';

/** Drift between a registered project and its file with its fix, or undefined when the file cannot be read as a project. */
export function readProjectDrift(record:Project,file:string,state:string):{fields:string[];fix:string}|undefined{
  try{
    const current=loadProject(file,readFileSync(file,'utf8'),state),change=identityChange(record,current);
    return {fields:projectRecordDrift(record,current),fix:change?identityFix(change):PROJECT_SYNC_COMMAND};
  }catch{return undefined;}
}

/**
 * Writes the project file's settings into the registered record. The record's identity stays: a moved repository or target is
 * refused (nothing is written) with the fix.
 */
export function syncProjectRecord(state:string,file:string,id:string):{fields:string[]}{
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const record=store.project(id);
    const project=projectFromFile(state,file,record);
    if(project.id!==id)throw Error(`The project file names ${project.id}, not ${id}.`);
    const change=identityChange(record,project);
    if(change)throw Error(identityFix(change));
    const fields=projectRecordDrift(record,project);
    if(fields.length)store.registerProject(project);
    return {fields};
  }finally{store.close();}
}
