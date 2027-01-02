import {existsSync,lstatSync,readFileSync,realpathSync,type Stats} from 'node:fs';
import {dirname,isAbsolute,join,resolve} from 'node:path';

/** Crucible's home under %LOCALAPPDATA%; the factory was called Herdr Factory before and used herdr-factory. */
export const STATE_DIRECTORY='crucible',LEGACY_STATE_DIRECTORY='herdr-factory';
/** Written into a migrated state: the canonical path the state had before, which stays its identity. */
export const STATE_IDENTITY_FILE='state-identity.json';

/**
 * The global home (state, config.json, architecture.md, temporal/): `crucible`, or the old `herdr-factory`
 * while only that exists (not yet migrated, or a migration was refused and left it in place).
 * Throws StateHomeConflict when both exist and the old one is not a junction to the new one.
 */
export function factoryHome(localAppData:string):string{
 const current=join(localAppData,STATE_DIRECTORY),legacy=join(localAppData,LEGACY_STATE_DIRECTORY);
 const old=linkStatus(legacy);
 if(!existsSync(current))return old?legacy:current;
 if(old)assertSameHome(current,legacy,old);
 return current;
}

const lstat=(path:string):Stats|undefined=>{try{return lstatSync(path);}catch{return undefined;}};
const linkStatus=lstat;
const canonical=(path:string)=>{const real=realpathSync.native(path);return process.platform==='win32'?real.toLowerCase():real;};

/** The old home beside an existing crucible must be the junction a migration left, pointing at it. */
export function assertSameHome(current:string,legacy:string,old:Stats|undefined=lstat(legacy)):void{
 if(!old)return;
 if(!old.isSymbolicLink())throw new StateHomeConflict(`Both ${current} and ${legacy} exist as separate Crucible homes; `+
  'keep the one that holds your work, move the other aside, then start again.');
 let target:string;
 try{target=canonical(legacy);}catch(error){throw new StateHomeConflict(`${legacy} is a link whose target ${(error as NodeJS.ErrnoException).code==='ENOENT'?'is missing':`cannot be read (${(error as NodeJS.ErrnoException).code})`}; remove it or point it at ${current}.`);}
 if(target!==canonical(current))throw new StateHomeConflict(`${legacy} links to ${realpathSync.native(legacy)}, not to ${current}; `+
  'keep the home that holds your work and point the link at it.');
}

/** The state an explicit override names (CRUCIBLE_STATE, then the old HERDR_FACTORY_STATE), if any. */
export const stateOverride=(env:NodeJS.ProcessEnv=process.env):string|undefined=>env.CRUCIBLE_STATE||env.HERDR_FACTORY_STATE||undefined;

/** An explicit override wins over the installation default and the global home. */
export const defaultStateDirectory=(env:NodeJS.ProcessEnv=process.env):string=>
 resolve(stateOverride(env)??env.CRUCIBLE_DEFAULT_STATE??factoryHome(env.LOCALAPPDATA??'.'));

export const globalConfigFile=(localAppData:string)=>process.env.CRUCIBLE_CONFIG??join(factoryHome(localAppData),'config.json');

const identities=new Map<string,string>();
/**
 * The canonical path a migrated state directory had before it moved, or undefined for a state that never moved.
 * Repository ownership records, Temporal task queues and dashboard credentials keep deriving from it, so a
 * migration changes none of them. `directory` must already be canonical (realpath).
 */
export function migratedIdentity(directory:string):string|undefined{
 const key=process.platform==='win32'?directory.toLowerCase():directory;
 const known=identities.get(key);
 if(known)return known;
 let legacy:unknown;
 try{legacy=JSON.parse(readFileSync(join(directory,STATE_IDENTITY_FILE),'utf8')).legacy;}catch{return;}
 if(typeof legacy!=='string'||!isAbsolute(legacy))return;
 identities.set(key,legacy);
 return legacy;
}

/** The canonical identity of a state directory: its pre-migration path if it moved, else its real path. */
export function stateIdentity(directory:string):string{
 let path=resolve(directory);
 try{path=realpathSync.native(path);}catch{/* The state may be created on first launch. */}
 return migratedIdentity(path)??path;
}

/** Two homes that are not one moved state: the owner has to decide which one holds the Factory's work. */
export class StateHomeConflict extends Error {}

/**
 * Where a path recorded under a migrated state's old directory (through its junction, or as its old identity) lives now:
 * the real path and the recorded root it replaces. Undefined unless the real location carries a migration marker that
 * names the recorded prefix, so only a verified move is translated.
 */
export function migratedLocation(path:string):{real:string;recorded:string}|undefined{
 const recorded=resolve(path),key=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
 let real:string;
 try{real=realpathSync.native(recorded);}catch{return;}
 if(key(real)===key(recorded))return;
 for(let directory=real;;directory=dirname(directory)){
  let marker:{legacy?:unknown;from?:unknown}|undefined;
  try{marker=JSON.parse(readFileSync(join(directory,STATE_IDENTITY_FILE),'utf8'));}catch{/* Not the state directory. */}
  if(marker){
   const rest=real.slice(directory.length);
   const prefixes=[marker.legacy,marker.from].filter((prefix):prefix is string=>typeof prefix==='string'&&isAbsolute(prefix));
   return prefixes.some(prefix=>key(resolve(prefix+rest))===key(recorded))?{real,recorded}:undefined;
  }
  if(dirname(directory)===directory)return;
 }
}
