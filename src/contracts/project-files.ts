import {existsSync} from 'node:fs';
import {join} from 'node:path';

/** The per-project file at the repository root; repositories set up before the rename keep herdr-factory.json, which is still read. */
export const PROJECT_FILE='crucible.json',LEGACY_PROJECT_FILE='herdr-factory.json';
/** Project files in the order they are preferred: crucible.json, herdr-factory.json, .factory/project.json. */
export const projectFileCandidates=(repo:string)=>[join(repo,PROJECT_FILE),join(repo,LEGACY_PROJECT_FILE),join(repo,'.factory','project.json')];
/** The name of the repository's root project file: herdr-factory.json while only that exists, else crucible.json. */
export const projectFileName=(repo:string)=>!existsSync(join(repo,PROJECT_FILE))&&existsSync(join(repo,LEGACY_PROJECT_FILE))?LEGACY_PROJECT_FILE:PROJECT_FILE;
