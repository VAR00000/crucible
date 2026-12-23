import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,sep} from 'node:path';
import type {CodexConnection} from './codex-connection.ts';
import {developerSkillNames,digest,instructionRoot,readText,nativeSkillRoot,type InstructionSnapshot} from '../contracts/engineering-skills.ts';

const identity=(path:unknown)=>{
 if(typeof path!=='string')return;
 try{const actual=realpathSync.native(path);return process.platform==='win32'?actual.toLowerCase():actual;}catch{return;}
};
const within=(path:string|undefined,root:string)=>{
 if(!path)return false;const rest=relative(root,path);return !isAbsolute(rest)&&rest!=='..'&&!rest.startsWith('..'+sep);
};

function verifyInventory(captured:string,root:string,files:Set<string>){
 let parent=captured;
 for(const part of relative(captured,root).split(sep)){
  parent=join(parent,part);if(lstatSync(parent).isSymbolicLink())throw Error('Captured native skill directory is a link');
 }
 const rootIdentity=identity(root)!,capturedIdentity=identity(captured)!;
 if(!within(rootIdentity,capturedIdentity))throw Error('Captured native skill root escapes its snapshot');
 const directories=new Set<string>();
 for(const file of files){const parts=file.split('/');parts.pop();while(parts.length){directories.add(parts.join('/'));parts.pop();}}
 const pending=[{directory:root,path:''}];
 while(pending.length){
  const current=pending.pop()!;
  for(const entry of readdirSync(current.directory,{withFileTypes:true})){
   const path=current.path?current.path+'/'+entry.name:entry.name,full=join(current.directory,entry.name);
   if(entry.isSymbolicLink()||!within(identity(full),rootIdentity))throw Error('Captured native skill resource escapes its inventory');
   if(entry.isDirectory()&&directories.has(path))pending.push({directory:full,path});
   else if(!entry.isFile()||!files.has(path))throw Error('Unmanifested native skill resource: '+path);
  }
 }
}

/** A copied skill file is the manifest's bytes: same digest of the same normalized text as the captured instruction root. */
function verifyDigests(root:string,files:Iterable<string>,sha:Map<string,string>){
 for(const path of files)if(digest(readText(join(root,path)))!==sha.get(path))throw Error('Native skill file differs from its captured digest: '+path);
}
const copyMatches=(root:string,files:Set<string>,sha:Map<string,string>)=>{
 try{if(!existsSync(root))return false;verifyInventory(root,root,files);verifyDigests(root,files,sha);return true;}catch{return false;}
};

/**
 * Register immutable factory guidance in this owned server; never edit native user configuration.
 * A Developer registers a copy of only its own skills (`directory`), never the whole catalog: every listed description is read each turn.
 * The copy lives at `codex-skills/<revision>` and is reused while its files match the manifest digests (it is prepared twice per launch and the
 * live app-server has registered it, so it is never deleted underneath that server); it is rebuilt only on a mismatch.
 * The Developer prompt's bundled reference paths point at the captured root while Codex lists the copy; the two are byte-identical.
 */
export async function configureCodexSkills(connection:Pick<CodexConnection,'request'>,cwd:string,snapshot:InstructionSnapshot,scope:{role?:string;directory?:string}={}){
 const captured=snapshot.directory,full=nativeSkillRoot(snapshot);let root=full;
 const cwdIdentity=identity(cwd);if(!cwdIdentity)throw Error('Native skill catalog workspace is unavailable');
 const manifest=JSON.parse(readFileSync(join(captured,'instructions.json'),'utf8')) as {files:{path:string;sha256:string}[]};
 const prefix=relative(captured,root).split(sep).join('/')+'/';
 let inventory=new Set(manifest.files.filter(file=>file.path.startsWith(prefix)).map(file=>file.path.slice(prefix.length)));
 const complete=inventory,hashes=new Map(manifest.files.filter(file=>file.path.startsWith(prefix)).map(file=>[file.path.slice(prefix.length),file.sha256]));
 const expected=[...inventory].filter(path=>/^[^/]+\/SKILL\.md$/.test(path))
  .map(path=>({name:path.split('/')[0]!,path:join(root,path)}));
 if(!expected.length)throw Error('Captured native skill inventory is unavailable');
 verifyInventory(captured,full,complete);
 if(scope.role==='developer'){
  if(!scope.directory)throw Error('Native Developer skill directory is unavailable');
  const wanted=developerSkillNames(snapshot);
  inventory=new Set([...complete].filter(path=>wanted.has(path.split('/')[0]!)));
  root=join(scope.directory,'codex-skills',snapshot.revision);
  if(!copyMatches(root,inventory,hashes)){
   rmSync(root,{recursive:true,force:true});
   for(const path of inventory){const target=join(root,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,readFileSync(join(full,path)));}
   verifyInventory(root,root,inventory);verifyDigests(root,inventory,hashes);
  }
  expected.splice(0,expected.length,...[...inventory].filter(path=>/^[^/]+\/SKILL\.md$/.test(path)).map(path=>({name:path.split('/')[0]!,path:join(root,path)})));
  if(!expected.length)throw Error('Captured native skill inventory is unavailable');
 }
 await connection.request('skills/extraRoots/set',{extraRoots:[root]});
 const catalog=await connection.request<any>('skills/list',{cwds:[cwd],forceReload:true});
 const entries=Array.isArray(catalog?.data)?catalog.data.filter((entry:any)=>identity(entry?.cwd)===cwdIdentity):[];
 if(entries.length!==1||!Array.isArray(entries[0].skills)||!Array.isArray(entries[0].errors))throw Error('Native skill catalog workspace is unavailable');
 const paths=new Set(expected.map(skill=>identity(skill.path)));
 const rootIdentity=identity(root)!;
 if(entries[0].skills.some((skill:any)=>typeof skill?.path==='string'&&(within(identity(skill.path),rootIdentity)
  ||isAbsolute(skill.path)&&within(skill.path,root))&&!paths.has(identity(skill.path))))throw Error('Native captured skill catalog contains an unmanifested method');
 if(entries[0].errors.some((error:any)=>paths.has(identity(error?.path))))throw Error('Native captured skill parsing failed');
 const skills=expected.map(skill=>{
  const found=entries[0].skills.filter((entry:any)=>identity(entry?.path)===identity(skill.path));
  if(found.length!==1||found[0].name!==skill.name||found[0].enabled!==true)throw Error('Captured native skill is missing, ambiguous or disabled: '+skill.name);
  return {...skill,enabled:true};
 });
 instructionRoot(snapshot); // Native discovery yields; retain the exact captured bytes.
 verifyInventory(captured,full,complete);if(root!==full){verifyInventory(root,root,inventory);verifyDigests(root,inventory,hashes);}
 return {revision:snapshot.revision,root,skills,scope:'Native captured-path discovery only; loading and method execution need separate evidence.'};
}
