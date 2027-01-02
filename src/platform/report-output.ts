import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {openReadOnlyDatabase} from './sqlite-read-only.ts';

const hidden='[credential redacted]';
/** What ends in a letter or digit but is no part of the word behind it: an escape in JSON (\n, \u001b), one in an address (%3D) and a colour's code. */
export const afterEscape=String.raw`(?<=\\[bfnrt]|\\u[\dA-Fa-f]{4}|%[\dA-Fa-f]{2}|\[[\d;]{0,12}m)`;
/** The same without the last separator of a Windows path in JSON, for a shape that a long file name also has. */
const afterOwnEscape=String.raw`(?<=(?<!\\)(?:\\\\)*\\(?:[bfnrt]|u[\dA-Fa-f]{4})|%[\dA-Fa-f]{2}|\[[\d;]{0,12}m)`;
/** The start of a word. A plain \b misses a credential that begins a line inside JSON. */
export const wordStart=String.raw`(?:\b|${afterEscape})`;
// The name of a dashboard's runtime folder has the length of an owner token.
const tokenShape=new RegExp(String.raw`sa_[A-Za-z0-9_-]{43}|(?:sk[-_]|github_pat_|gh[pousr]_|glpat-|GOCSPX-|xox[baprs]-)[A-Za-z0-9_-]{20,}|${wordStart}[A-Za-z0-9]{70,80}AZDO[A-Za-z0-9]{4}\b|${wordStart}[a-z2-7]{52}\b|${wordStart}npm_[A-Za-z0-9]{36}\b|${wordStart}(?:AKIA|ASIA)[A-Z0-9]{16}\b|${wordStart}hf_(?:oauth_[\w.-]{20,}|[A-Za-z0-9]{30,})|${wordStart}eyJ[\w-]{1,5000}(?:\.[\w-]+){1,2}|(?:(?<![A-Za-z0-9_-])|${afterOwnEscape})(?!crucible-dashboard-[\da-f]{24}(?![\w-]))[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])`,'g');
const secretFields=new Set(['token','ownerToken','tokenHash','token_hash','credential','bootstrap']);
/** The password of an address with a sign-in, as in postgres://app:password@host. A port, a drive or an image's tag is no password. */
const addressPassword=/(:\/\/[^/\s:@"'<>\\[]*:)(?!\/|\d+[/?#]|[^@\s]{1,100}@sha256:)(?:[^/\s"'<>\\?#]{1,500}|[^\s@"'<>\\]{1,500})@/g;
export const redactCredentials=(text:string)=>text.replace(addressPassword,`$1${hidden}@`).replace(tokenShape,(found,at:number,whole:string)=>{
  // A shape without a fixed beginning also fits from the letter of an escape on. Without that letter the JSON could no longer be read.
  const escape=/^(?:[bfnrt]|u[\dA-Fa-f]{4})/.exec(found)?.[0];
  let slashes=0;
  if(escape)while(whole[at-1-slashes]==='\\')slashes++;
  return (slashes%2?escape:'')+hidden;
});

export function nativeOwnerTokens(state:string,copiedState=false){
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))return [];
  const db=openReadOnlyDatabase(file,copiedState);
  try{
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='intakes' AND type='table'").get())return [];
    // Legacy owner tokens are UUIDs, as are public goal, session and event IDs. Redact the recorded values.
    return db.prepare(`SELECT DISTINCT j.value AS token FROM intakes, json_each(json_array(
      json_extract(document,'$.native.owner.token'),json_extract(document,'$.native.codexJournal.owner'),
      json_extract(document,'$.native.loadedInstructions.owner'),json_extract(document,'$.native.codexReports.pending.owner'),
      json_extract(document,'$.native.workflowReports.pending.owner'))) j WHERE j.type='text' AND j.value<>''`)
      .all().map(row=>String(row.token));
  }finally{db.close();}
}

/** Output shared with a person, agent or notification hook. Keep execution and credential receipts intact. */
export function reportOutput(state?:string,{copiedState=false,ownerTokens}:{copiedState?:boolean;ownerTokens?:string[]}={}){
  const text=(value:string)=>{
    for(const token of ownerTokens??(state?nativeOwnerTokens(state,copiedState):[]))value=value.replaceAll(token,hidden);
    return redactCredentials(value);
  };
  return {text,json:(value:unknown,indent?:number)=>
    text(JSON.stringify(value,(key,field)=>typeof field==='string'&&secretFields.has(key)?undefined:field,indent)??'undefined')};
}
