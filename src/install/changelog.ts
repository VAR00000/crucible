import {releaseRepository} from './public-releases.ts';
import {readReleaseHistory, type Release} from '../platform/release.ts';
import {type ChangelogSection,type WhatsNew} from '../platform/release-notes.ts';

export {parseChangelog,precedingVersion,readChangelog,releaseNotes,type ChangelogAction,type ChangelogSection,type WhatsNew} from '../platform/release-notes.ts';

/** Canaries of one version share a CHANGELOG section, so the notes between two commits are the fragments added between them (public #51). */
export function fragmentNotes(git:(args:string[])=>string|undefined, from:string|undefined, to:string, version:string):ChangelogSection[] {
  if (!from || from===to) return [];
  // Only an unchanged file counts as moved: a new fragment often resembles one that the last stable release removed.
  const listed = git(['-c','core.quotepath=off','diff','--name-only','--diff-filter=AM','--find-renames=100%',from,to,'--',...changelogFragmentPaths]);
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

/** A pending change's entry lives in its own `docs/changes/<name>.md`, so parallel branches never edit the same CHANGELOG.md lines. */
export const changelogFragmentDirectory='docs/changes';
/** Git paths of the fragments, also in a commit from before 1.5.1, which kept them in `changes/`. */
export const changelogFragmentPaths=[changelogFragmentDirectory+'/','changes/'];
export const isChangelogFragment=(path:string)=>/^(?:docs\/)?changes\/(?!README\.md$)[^/]+\.md$/.test(path);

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

/** The docs whose setup command names a release. A stable release sets them to its own version, so they never offer an older one. */
export const setupCommandDocs=['docs/INSTALL.md','docs/INSTALL-WITH-AGENT.md'];
export const pinSetupCommand=(markdown:string,version:string)=>markdown.replace(/(crucible#v)\d+\.\d+\.\d+(?=" setup)/g,(_,name:string)=>name+version);
