import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {distributionRoot} from './installation-profile.ts';
import {releaseRepository} from './public-releases.ts';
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

/** Canaries of one version share a CHANGELOG section, so the notes between two commits are the fragments added between them (public #51). */
export function fragmentNotes(git:(args:string[])=>string|undefined, from:string|undefined, to:string, version:string):ChangelogSection[] {
  if (!from || from===to) return [];
  const listed = git(['-c','core.quotepath=off','diff','--name-only','--diff-filter=AM',from,to,'--','changes/']);
  const changes:string[] = [];
  for (const path of (listed??'').split(/\r?\n/).filter(isChangelogFragment).sort()) {
    const text = git(['show',to+':'+path]);
    if (!text) continue;
    for (const line of text.replaceAll('\r\n','\n').split('\n')) {
      if (line.startsWith('- ')) changes.push(line.slice(2).trim());
      else if (/^\s+\S/.test(line) && changes.length) changes[changes.length-1] += ' '+line.trim();
    }
  }
  return changes.length ? [{version,changes,actions:[]}] : [];
}

/** Notes from the CHANGELOG sections plus the fragments added between the two commits, for a range that CHANGELOG sections cannot split. */
export function withFragmentNotes(notes:WhatsNew, fragments:ChangelogSection[]):WhatsNew {
  return fragments.length ? {...notes,sections:[...notes.sections.filter(item=>!fragments.some(entry=>entry.version===item.version)),...fragments]} : notes;
}

function releasePage(version:string|null):string {
  try { return releaseRepository().replace(/\.git$/,'').replace(/\/$/,'')+(version ? '/releases/tag/v'+version : '/releases'); }
  catch { return 'the public release page'; }
}

/** The commit the previous activation ran, for the fragments added since. */
export function precedingCommit(state:string, release?:Release|null):string|undefined {
  if (!release?.previous) return;
  try { return readReleaseHistory(state).find(item=>item.id===release.previous)?.commit; }
  catch { return; }
}

export function formatWhatsNew(notes:WhatsNew):string {
  if (!notes.sections.length) return 'No release notes for this version range. The changes are listed at '+releasePage(notes.version)+'.';
  return notes.sections.map(({version,changes,actions})=>[
    '## '+version, '', 'What changed', ...changes.map(line=>'- '+line), '', 'What to do after updating',
    ...(actions.length ? actions.map(item=>'- '+item.text) : ['Nothing to do']),
  ].join('\n')).join('\n\n');
}

/** A pending change's entry lives in its own `changes/<name>.md`, so parallel branches never edit the same CHANGELOG.md lines. */
export const changelogFragmentDirectory='changes';
export const isChangelogFragment=(path:string)=>/^changes\/[^/]+\.md$/.test(path)&&path!=='changes/README.md';

/** Joins fragment files, in path order, into one list of entries. Each fragment holds one or more `- ` items. */
export function changelogFragments(fragments:{path:string;text:string}[]):string{
  return fragments.toSorted((a,b)=>a.path<b.path?-1:a.path>b.path?1:0).map(({path,text})=>{
    const body=text.replaceAll('\r\n','\n').trim();
    if(!body.startsWith('- '))throw Error(path+' must hold changelog entries that start with "- ".');
    return body;
  }).join('\n');
}

/** Moves the fragment entries to the top of the `## <version>` section, creating it under the title if it is missing. */
export function foldChangelog(markdown:string,version:string,entries:string):string{
  if(!entries)return markdown;
  const text=markdown.replaceAll('\r\n','\n'),heading=new RegExp('^## '+version.replaceAll('.','\\.')+'[ \\t]*$','m');
  const found=heading.exec(text);
  if(found){
    let head=text.slice(0,found.index+found[0].length),rest=text.slice(head.length).replace(/^\n+/,'');
    // A section already in the stable layout takes the entries under its "What changed" heading.
    const changed=/^### What changed[ \t]*\n+/.exec(rest);
    if(changed){head+='\n\n'+changed[0].trimEnd();rest=rest.slice(changed[0].length);}
    return head+'\n\n'+entries+'\n'+(rest.startsWith('- ')?'':'\n')+rest;
  }
  const first=text.search(/^## /m);
  const section='## '+version+'\n\n'+entries+'\n\n';
  return first<0?text.trimEnd()+'\n\n'+section.trimEnd()+'\n':text.slice(0,first)+section+text.slice(first);
}
