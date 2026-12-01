import {lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {isAbsolute,join,relative,sep} from 'node:path';
import type {CodexConnection} from './codex-connection.ts';
import {instructionRoot,nativeSkillRoot,type InstructionSnapshot} from './engineering-skills.ts';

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

/** Register immutable factory guidance in this owned server; never edit native user configuration. */
export async function configureCodexSkills(connection:Pick<CodexConnection,'request'>,cwd:string,snapshot:InstructionSnapshot){
 const root=nativeSkillRoot(snapshot),captured=snapshot.directory;
 const cwdIdentity=identity(cwd);if(!cwdIdentity)throw Error('Native skill catalog workspace is unavailable');
 const manifest=JSON.parse(readFileSync(join(captured,'instructions.json'),'utf8')) as {files:{path:string}[]};
 const prefix=relative(captured,root).split(sep).join('/')+'/';
 const inventory=new Set(manifest.files.filter(file=>file.path.startsWith(prefix)).map(file=>file.path.slice(prefix.length)));
 const expected=[...inventory].filter(path=>/^[^/]+\/SKILL\.md$/.test(path))
  .map(path=>({name:path.split('/')[0]!,path:join(root,path)}));
 if(!expected.length)throw Error('Captured native skill inventory is unavailable');
 verifyInventory(captured,root,inventory);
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
 verifyInventory(captured,root,inventory);
 return {revision:snapshot.revision,root,skills,scope:'Native captured-path discovery only; loading and method execution need separate evidence.'};
}
