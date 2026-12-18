/**
 * The part of a shared Azure DevOps project that is this repository's tracker queue (#79). Without one, the queue lists only the
 * work items Crucible filed or bound, never the whole project.
 */
export interface TrackerScope {kind:'parent'|'area'|'tag'|'query'; value:string; inferred?:true}

const kinds=['parent','area','tag','query'] as const;
const guid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const trackerScopeForms='parent:<work item id>, area:<area path>, tag:<tag>, query:<saved query id> or infer';
export const trackerScopeCommand='crucible setup tracker scope <parent:<id>|area:<path>|tag:<tag>|query:<id>|infer>';

function scopeValue(kind:TrackerScope['kind'],value:string):string|undefined{
  const text=value.trim();
  if(kind==='parent'){const id=/^(?:AB)?#?0*([1-9]\d*)$/i.exec(text)?.[1];return id;}
  if(kind==='query')return guid.test(text)?text.toLowerCase():undefined;
  if(kind==='tag')return text&&!/[;,]/.test(text)?text:undefined;
  return text||undefined;
}

/** Reads crucible.json `tracker.scope`: {"kind":"parent"|"area"|"tag"|"query","value":"…","inferred":true?}. */
export function parseTrackerScope(input:unknown):TrackerScope{
  const item=input as Record<string,unknown>;
  const kind=item&&typeof item==='object'?item.kind as TrackerScope['kind']:undefined;
  const value=kind&&kinds.includes(kind)&&typeof item.value==='string'?scopeValue(kind,item.value):undefined;
  if(!kind||value===undefined||item.inferred!==undefined&&item.inferred!==true)
    throw Error('tracker.scope must be {"kind":"parent"|"area"|"tag"|"query","value":"…"}: a work item id, an area path, a tag without ; or , or a saved query id');
  return {kind,value,...(item.inferred?{inferred:true as const}:{})};
}

/** Reads the setup command form `parent:123`, `area:Shop\Web`, `tag:widgets` or `query:<guid>`. */
export function trackerScopeFromSpec(spec:string):TrackerScope{
  const match=/^(parent|area|tag|query):(.*)$/s.exec(spec.trim());
  const value=match&&scopeValue(match[1] as TrackerScope['kind'],match[2]!);
  if(!match||!value)throw Error('Give the tracker scope as '+trackerScopeForms+'.');
  return {kind:match[1] as TrackerScope['kind'],value};
}

export function describeTrackerScope(scope:TrackerScope):string{
  const what={parent:'the work items under parent work item '+scope.value,area:'the work items under area path '+scope.value,
    tag:'the work items tagged '+scope.value,query:'the work items saved query '+scope.value+' returns'}[scope.kind];
  return what+(scope.inferred?' (inferred from the work items linked to this repository)':'');
}
