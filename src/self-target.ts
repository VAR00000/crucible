import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {installedGit} from './windows-long-paths.ts';

const installation=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../':'../../',import.meta.url));
// The former wording stays for one release: activating from a Herdr Factory release runs its smoke test, which expects it.
const refusal='Crucible does not develop itself; point it at another repository (formerly: Herdr Factory does not develop itself).';
/** Package names of Factory clones, current and before the rename. */
const factoryNames=new Set(['crucible','herdr-factory']);

const pathKey=(path:string)=>{
  const real=existsSync(path)?realpathSync.native(path):resolve(path);
  return process.platform==='win32'?real.toLowerCase():real;
};

/** The checkout root and shared git directory, or the plain directory outside Git. */
function location(path:string,project=path):{root:string;common?:string}{
  if(!existsSync(path))return {root:pathKey(path)};
  try{
    const [root,common]=execFileSync(installedGit(path,project),['rev-parse','--path-format=absolute','--show-toplevel','--git-common-dir'],
      {cwd:path,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore']}).trim().split(/\r?\n/);
    if(root&&common)return {root:pathKey(root),common:pathKey(common)};
  }catch{}
  return {root:pathKey(path)};
}

function packageName(root:string):string|undefined{
  try{const name=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).name;return typeof name==='string'?name:undefined;}
  catch{return undefined;}
}

const factories=new Map<string,{root:string;common?:string;name?:string}>();

/**
 * The Factory never takes its own source as a project: not its running checkout, any worktree sharing
 * that checkout's git directory, or another clone (same package name and the Factory CLI entry point).
 */
export function assertNotFactoryRepository(repo:string,factoryRoot:string=installation):void{
  let own=factories.get(factoryRoot);
  if(!own){const found=location(factoryRoot,repo);factories.set(factoryRoot,own={...found,name:packageName(found.root)});}
  const target=location(repo),name=own.name;
  if(target.root===own.root||(own.common&&target.common===own.common)||
    (name!==undefined&&(factoryNames.has(name)?factoryNames:new Set([name])).has(packageName(target.root)??'')&&existsSync(join(target.root,'src','cli.ts'))))throw Error(refusal);
}
