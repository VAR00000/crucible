import {cpSync,existsSync,mkdirSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {outsideRepository,superagentSkillLocation} from './superagent-install.ts';

const viewName='crucible-council-view',marker='.crucible-council-view';

/** Claude Code loads a plugin folder beside its skills in every new session, without an install step. */
export const councilViewLocation=(env:NodeJS.ProcessEnv)=>join(dirname(superagentSkillLocation('claude',env)),viewName);

/** Copy in place: on Windows a folder that a running Claude Code reads cannot always be renamed. */
export function installCouncilView(root:string,env:NodeJS.ProcessEnv){
  const target=councilViewLocation(env),source=join(root,'skills','superagent',viewName);
  if(!existsSync(join(source,'hooks','register.js')))throw Error('The bundled Council cards are missing.');
  if(existsSync(target)&&!existsSync(join(target,marker)))throw Error(`Crucible did not create ${target}. Move that folder away, then turn Council on again.`);
  outsideRepository(target);
  mkdirSync(target,{recursive:true});
  // The marker comes first, so an interrupted copy can be repeated or removed.
  writeFileSync(join(target,marker),'Installed by crucible superagent council on.\n');
  cpSync(source,target,{recursive:true,force:true});
  return target;
}

/** The folder it removed. The marker goes last, so a removal that a running Claude Code interrupts can be repeated. */
export function removeCouncilView(env:NodeJS.ProcessEnv){
  const target=councilViewLocation(env);
  if(!existsSync(join(target,marker)))return;
  for(const name of readdirSync(target))if(name!==marker)rmSync(join(target,name),{recursive:true,force:true,maxRetries:3});
  rmSync(target,{recursive:true,maxRetries:3});
  return target;
}

/** An update brings an installed copy to the new version and adds none. */
export function refreshCouncilView(root:string,env:NodeJS.ProcessEnv,print:(line:string)=>void){
  try{if(existsSync(join(councilViewLocation(env),marker)))installCouncilView(root,env);}
  catch(error){print(`Could not refresh the Council message cards. ${(error as Error).message}`);}
}
