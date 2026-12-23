import {createHash,randomUUID} from 'node:crypto';
import {createReadStream,mkdirSync,linkSync,unlinkSync,statSync} from 'node:fs';
import {join} from 'node:path';
import type {GitDelivery} from './git.ts';

export interface PublicationGroup{behavior:string;paths:string[];validation:string[];risks:string[]}
const texts=(value:unknown):value is string[]=>Array.isArray(value)&&value.length>0&&value.every(item=>typeof item==='string'&&!!item.trim());
async function digest(path:string){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}

/** Foreground evidence only: reads immutable Git objects, never publishes or changes refs. */
export async function publicationEvidence(git:GitDelivery,repo:string,artifactDirectory:string,input:unknown){
 if(!input||typeof input!=='object')throw Error('Publication requires resolved source/base commit IDs');
 const {source,base,groups}=input as {source:string;base:string;groups?:PublicationGroup[]};
 if(![source,base].every(value=>typeof value==='string'&&/^[a-f0-9]{40,64}$/.test(value)))throw Error('Resolve publication source and base to exact commit IDs first');
 await git.command(repo,'cat-file','-e',`${source}^{commit}`);await git.command(repo,'cat-file','-e',`${base}^{commit}`);
 const common=await git.command(repo,'merge-base',base,source);
 const tokens=(await git.command(repo,'diff','--name-status','-z','--find-renames',common,source,'--')).split('\0').filter(Boolean);
 const changes:{status:string;path:string;previousPath?:string}[]=[];
 for(let index=0;index<tokens.length;){const status=tokens[index++]!,before=tokens[index++]!;changes.push(/^[RC]/.test(status)?{status,path:tokens[index++]!,previousPath:before}:{status,path:before});}
 const commits=(await git.command(repo,'log','--format=%H%x00%s',`${base}..${source}`,'--')).split('\n').filter(Boolean).map(row=>{const split=row.indexOf('\0');return {commit:row.slice(0,split),subject:row.slice(split+1)};});
 if(groups!==undefined&&(!Array.isArray(groups)||groups.some(group=>!group||typeof group.behavior!=='string'||!group.behavior.trim()||!texts(group.paths)||!texts(group.validation)||!texts(group.risks))))throw Error('Publication groups need behavior, changed paths, observed validation and explicit risks');
 const covered=new Set((groups??[]).flatMap(group=>group.paths)),paths=new Set(changes.map(change=>change.path));
 const missing=[...paths].filter(path=>!covered.has(path)).sort(),unknown=[...covered].filter(path=>!paths.has(path)).sort();
 mkdirSync(artifactDirectory,{recursive:true});const path=join(artifactDirectory,`publication-${source}-${base}.patch`),temporary=join(artifactDirectory,`${randomUUID()}.patch`);
 let sha256:string;
 try{
  await git.command(repo,'diff','--no-ext-diff','--no-textconv','--binary','--no-color',`--output=${temporary}`,common,source,'--');sha256=await digest(temporary);
  try{linkSync(temporary,path);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;if(await digest(path)!==sha256)throw Error('Retained publication diff differs from the selected commit evidence');}
 }finally{try{unlinkSync(temporary);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
 return {source,base,common,changes,commits,diff:{path,sha256,bytes:statSync(path).size},
  summary:{complete:groups!==undefined&&missing.length===0&&unknown.length===0,groups:groups??[],missing,unknown,
   scope:'Path coverage only; independently compare meaningful behavior groups, actual PR text, validation claims and risks against this full diff.'}};
}
