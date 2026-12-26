import {existsSync,realpathSync,statSync} from 'node:fs';
import {delimiter,dirname,extname,isAbsolute,join,parse,relative,resolve,sep} from 'node:path';

const absolutePath = (path:string) => isAbsolute(path)&&(process.platform!=='win32'||parse(path).root.length>1);

export function* pathDirectories(path:string|undefined) {
  for(const entry of path?.split(delimiter)??[]){
    const directory=entry.trim().replace(/^"(.*)"$/,'$1');
    if(directory)yield directory;
  }
}

export function* pathExecutables(name:string,path:string|undefined,allowRelative=false) {
  for(const directory of pathDirectories(path)){
    if(allowRelative||absolutePath(directory))yield resolve(directory,name);
  }
}

function outsideCheckout(directory:string) {
  for(;;directory=dirname(directory)){
    if(existsSync(join(directory,'.git')))return false;
    if(directory===dirname(directory))return true;
  }
}

/** Use only absolute helper paths outside the current folder and supplied projects. `batch` also takes a .cmd launcher on Windows. */
export function findHelperExecutable(candidates:Iterable<string|undefined>,{
  outside=[],excludeCheckouts=false,skip,batch=false,
}: {outside?:readonly string[];excludeCheckouts?:boolean;skip?:string;batch?:boolean} = {}):string|undefined {
  const paths=(directory:string)=>{
    const path=resolve(directory);
    try {return [path,realpathSync.native(path)];}
    catch {return [path];}
  };
  const working=paths(process.cwd()),excluded=new Set(outside.flatMap(paths));
  const blocked=(directory:string)=>{
    if(working.some(root=>relative(root,directory)===''))return true;
    for(const root of excluded){
      const path=relative(root,directory);
      if(!isAbsolute(path)&&path!=='..'&&!path.startsWith('..'+sep))return true;
    }
    return false;
  };
  for(const candidate of candidates){
    if(!candidate||!absolutePath(candidate))continue;
    const directory=dirname(candidate);
    if(blocked(directory))continue;
    try {
      const resolvedDirectory=realpathSync.native(directory);
      if(blocked(resolvedDirectory))continue;
      const file=realpathSync.native(candidate);
      const fileDirectory=dirname(file);
      if(file===skip||blocked(fileDirectory)||process.platform==='win32'&&!(batch?['.exe','.cmd']:['.exe']).includes(extname(file).toLowerCase()))continue;
      if(excludeCheckouts&&![...new Set([directory,resolvedDirectory,fileDirectory])].every(outsideCheckout))continue;
      if(statSync(file).isFile())return file;
    } catch { /* Continue when a candidate is missing or inaccessible. */ }
  }
}
