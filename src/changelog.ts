import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {distributionRoot} from './installation-profile.ts';
import {readReleaseHistory, type Release} from './release.ts';
import {compareReleaseVersions,releaseVersion} from './release-version.ts';

export interface ChangelogAction {text:string; check?:string}
export interface ChangelogSection {version:string; changes:string[]; actions:ChangelogAction[]}
export interface WhatsNew {version:string|null; since:string|null; sections:ChangelogSection[]}

export function parseChangelog(markdown: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  for (const section of markdown.replaceAll('\r\n','\n').split(/^## /m).slice(1)) {
    const [heading, ...lines] = section.trim().split('\n');
    const version = releaseVersion(heading ?? '');
    if (version?.channel !== 'stable') continue;
    const changed = lines.indexOf('### What changed'), actionsAt = lines.indexOf('### What to do after updating');
    if (changed < 0 || actionsAt <= changed) continue;
    const changes = lines.slice(changed+1,actionsAt).filter(line=>line.startsWith('- ')).map(line=>line.slice(2).trim());
    const actionLines = lines.slice(actionsAt+1).map(line=>line.trim()).filter(Boolean);
    if (!changes.length || (!actionLines.every(line=>line.startsWith('- ')) && actionLines.join('\n') !== 'Nothing to do') ||
        !actionLines.length) continue;
    const actions = actionLines.filter(line=>line.startsWith('- ')).map(line=>{
      const item = line.slice(2);
      const marker = /\s+<!-- doctor: ([a-z-]+) -->$/.exec(item);
      return marker ? {text:item.slice(0,marker.index),check:marker[1]!} : {text:item};
    });
    if (sections.some(item=>item.version===version.version)) throw Error('Duplicate changelog section for '+version.version+'.');
    sections.push({version:version.version,changes,actions});
  }
  return sections;
}

export function readChangelog(root=distributionRoot): ChangelogSection[]|undefined {
  try { return parseChangelog(readFileSync(join(root,'CHANGELOG.md'),'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code==='ENOENT') return;
    throw error;
  }
}

export function releaseNotes(sections: ChangelogSection[], version: string|undefined, since?:string, explicit=false): WhatsNew {
  const target = releaseVersion(version ?? ''), prior = releaseVersion(since ?? '');
  const upper = target?.core;
  const list = upper ? sections.filter(entry=>{
    if (compareReleaseVersions(entry.version,upper)>0) return false;
    if (prior && (explicit || compareReleaseVersions(target.version,prior.version)>0))
      return compareReleaseVersions(entry.version,prior.version)>0;
    // A first install or a downgrade displays the destination's notes.
    return entry.version===upper;
  }) : [];
  return {version:target?.version??null,since:prior?.version??null,
    sections:list.sort((a,b)=>compareReleaseVersions(a.version,b.version))};
}

export function precedingVersion(state:string, release?:Release|null):string|undefined {
  if (release?.updatedFrom) return release.updatedFrom;
  if (!release?.previous) return;
  try { return readReleaseHistory(state).find(item=>item.id===release.previous)?.version; }
  catch { return; }
}

export function formatWhatsNew(notes:WhatsNew):string {
  if (!notes.sections.length) return 'No release notes for this version range.';
  return notes.sections.map(({version,changes,actions})=>[
    '## '+version, '', 'What changed', ...changes.map(line=>'- '+line), '', 'What to do after updating',
    ...(actions.length ? actions.map(item=>'- '+item.text) : ['Nothing to do']),
  ].join('\n')).join('\n\n');
}
