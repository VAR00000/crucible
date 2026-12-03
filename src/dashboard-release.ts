import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname,join} from 'node:path';
import {precedingVersion,readChangelog,releaseNotes,type WhatsNew} from './changelog.ts';
import {installationRelease,type Release} from './release.ts';

const dismissedFile = (state:string) => join(process.env.CRUCIBLE_DEFAULT_STATE??state,'dashboard','whats-new-dismissed');

export function pendingWhatsNew(state:string, release:Release|null): (WhatsNew&{releaseId:string})|undefined {
  if (!release?.version || (!release.previous && !release.updatedFrom)) return;
  const file = dismissedFile(state);
  try { if (readFileSync(file,'utf8').trim()===release.id) return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') return; }
  const since = precedingVersion(process.env.CRUCIBLE_DEFAULT_STATE??state,release);
  if (since===release.version) return;
  const notes = releaseNotes(readChangelog()??[],release.version,since);
  if (notes.sections.length) return {...notes,releaseId:release.id};
}

export function dismissWhatsNew(state:string, releaseId:unknown): boolean {
  const release = installationRelease(state);
  if (!release || release.id!==releaseId) return false;
  const file = dismissedFile(state), temporary = file+'.'+randomUUID()+'.tmp';
  mkdirSync(dirname(file),{recursive:true});
  try {
    writeFileSync(temporary,release.id+'\n',{flag:'wx'});
    renameSync(temporary,file);
  } finally { rmSync(temporary,{force:true}); }
  return true;
}
