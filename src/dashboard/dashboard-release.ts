import {precedingVersion,readChangelog,releaseNotes,type WhatsNew} from '../platform/release-notes.ts';
import type {Release} from '../platform/release.ts';

/** The release notes since the previous version; the page hides them once this browser dismissed this release (#976: no server write). */
export function pendingWhatsNew(state:string, release:Release|null): (WhatsNew&{releaseId:string})|undefined {
  if (!release?.version || (!release.previous && !release.updatedFrom)) return;
  const since = precedingVersion(process.env.CRUCIBLE_DEFAULT_STATE??state,release);
  if (since===release.version) return;
  const notes = releaseNotes(readChangelog()??[],release.version,since);
  if (notes.sections.length) return {...notes,releaseId:release.id};
}
