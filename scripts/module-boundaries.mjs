// Which module each source file belongs to, and which imports cross the module order the wrong way.
// scripts/module-map.json lists the modules; scripts/module-exceptions.json lists the wrong-way imports that remain.
// Run it to check, or with --prune to drop exceptions that no longer exist.
import {existsSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,posix} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repository=fileURLToPath(new URL('../',import.meta.url));
const source=/\.(?:ts|mjs)$/,declaration=/\.d\.m?ts$/;
// Static imports and re-exports (type-only ones included), side-effect imports and import() of a literal relative path.
const specifiers=/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*|;\s*import\s*)(['"])(\.{1,2}\/[^'"\n]+)\1/gm;

export function sourceFiles(root=repository){
  return readdirSync(join(root,'src'),{recursive:true,withFileTypes:true})
    .filter(entry=>entry.isFile()&&source.test(entry.name)&&!declaration.test(entry.name))
    .map(entry=>join(entry.parentPath,entry.name).slice(join(root,'src').length+1).replaceAll('\\','/')).sort();
}

export function importsOf(file,text){
  return [...text.matchAll(specifiers)].map(match=>posix.normalize(posix.join(posix.dirname(file),match[2])));
}

const locations=/new URL\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?),\s*import\.meta\.url\)/g;

/** Paths that depend on the folder of the file naming them. The import check cannot see them, and a wrong depth only fails at run time,
 * often only in the built package, where the file sits one level deeper (dist/src/). `files` are paths below src/; `exists` takes a
 * path below the repository root. */
export function checkPaths({files,read,exists}){
  const problems=[];
  for(const file of files){
    const text=read(file),from='src/'+file,built='dist/src/'+file.replace(/\.ts$/,'.js');
    const resolve=(base,path)=>posix.join(posix.dirname(base),path).replace(/\/$/,'')||'.';
    const inSource=path=>path.replace(/^dist\/src\/(.*)\.js$/,'src/$1.ts');
    const need=(path,named)=>{if(!exists(path))problems.push(`${from} names "${named}", and ${path} does not exist.`);};
    for(const [,argument] of text.matchAll(locations)){
      let paths=[...argument.matchAll(/(['"`])(\.{1,2}(?:\/[^'"`$]*)?)\1/g)].map(match=>match[2]);
      if(!paths.length)continue;
      // './name.'+extension names the .ts source; the built package holds its .js twin.
      paths=paths.map(path=>path.endsWith('.')&&!path.endsWith('..')?path+'ts':path);
      // Created at run time, not part of the source tree.
      if(paths.some(path=>/\.verification-scope|crucible-guard/.test(path)))continue;
      const source=resolve(from,paths[0]);
      need(source,paths[0]);
      // A source and built pair, chosen by the running file's extension, must reach the same place from both layouts.
      if(paths.length===2){
        const other=inSource(resolve(built,paths[1]));
        if(other!==source)problems.push(`${from} reaches ${source} from source but ${other} from the built package.`);
      }
    }
    for(const [,path] of text.matchAll(/new URL\(\s*'(src\/[^']+)'/g))need(path,path);
    for(const [,name] of text.matchAll(/\bfactoryModule\('([^']+)'\)/g))need(resolve(from,`./${name}.ts`),name);
  }
  return problems;
}

// Value imports only: a type import is erased, and an import() runs later, when the caller can handle its absence.
const loaded=/^\s*(?:import|export)\b(?!\s+type\b)(?:[^'";]*?\bfrom)?\s*(['"])(\.{1,2}\/[^'"\n]+)\1|;\s*import\b(?!\s+type\b)(?:[^'";]*?\bfrom)?\s*(['"])(\.{1,2}\/[^'"\n]+)\3/gm;

/** The update package leaves out dist/src/temporal/, so nothing the installer loads at start may import from it:
 * every update would fail with "Crucible needs its build". Returns the import chain of each violation. `files` are paths below src/. */
export function checkPackaged({files,read,start='install/installer.ts'}){
  const known=new Set(files),from=new Map([[start,undefined]]),problems=[];
  if(!known.has(start))return [`src/${start} does not exist, so nothing checks what the installer loads.`];
  for(const file of from.keys()){
    if(!known.has(file))continue;
    for(const match of read(file).matchAll(loaded)){
      const target=posix.normalize(posix.join(posix.dirname(file),match[2]??match[4]));
      if(target.startsWith('temporal/')){
        const chain=[target];
        for(let step=file;step;step=from.get(step))chain.unshift(step);
        problems.push(`The update package omits src/temporal/, but the installer loads it: ${chain.join(' -> ')}.`);
      }else if(known.has(target)&&!from.has(target))from.set(target,file);
    }
  }
  return problems;
}

/** `files` are paths below src/. A file in a module's folder belongs to it; any other file must be listed by one module. */
export function checkBoundaries({files,read,map,exceptions}){
  const problems=[],owner=new Map(),known=new Set(files);
  for(const module of map.modules)for(const file of module.files??[]){
    if(owner.has(file))problems.push(`src/${file} is listed by both ${owner.get(file).name} and ${module.name}`);
    else if(!known.has(file))problems.push(`src/${file} is listed by ${module.name} but does not exist. Remove it from scripts/module-map.json.`);
    owner.set(file,module);
  }
  for(const file of files){
    const folder=map.modules.find(module=>file.startsWith(module.name+'/'));
    if(folder&&!owner.has(file))owner.set(file,folder);
    if(!owner.has(file))problems.push(`src/${file} belongs to no module. Add it to a module in scripts/module-map.json.`);
  }
  const wrong=new Set();
  for(const file of files){
    const from=owner.get(file);
    if(!from)continue;
    for(const target of importsOf(file,read(file))){
      const to=owner.get(target);
      if(to&&to.level>from.level)wrong.add(`${file} -> ${target}`);
    }
  }
  const allowed=new Set(exceptions);
  for(const edge of [...wrong].sort())if(!allowed.has(edge)){
    const [file,target]=edge.split(' -> ');
    problems.push(`src/${file} (${owner.get(file).name}) must not import src/${target} (${owner.get(target).name}), a module above it. `+
      'Move the shared part down; see "Module boundaries" in the development docs.');
  }
  const stale=[...allowed].filter(edge=>!wrong.has(edge)).sort();
  for(const edge of stale)problems.push(`The exception "${edge}" is no longer needed. Remove it from scripts/module-exceptions.json.`);
  return {problems,wrong:[...wrong].sort(),stale};
}

export function repositoryBoundaries(root=repository){
  const json=name=>JSON.parse(readFileSync(join(root,'scripts',name),'utf8'));
  const files=sourceFiles(root),read=file=>readFileSync(join(root,'src',file),'utf8'),map=json('module-map.json');
  const exists=path=>existsSync(join(root,path));
  const result=checkBoundaries({files,read,map,exceptions:json('module-exceptions.json')});
  // Installed releases start or read these by path from another version, so they never move.
  for(const file of map.fixed)if(!exists(file))result.problems.push(`${file} must stay where it is: another installed version reaches it by path.`);
  // These use their own folder in a form checkPaths cannot follow. Whoever moves one fixes its paths and drops its line.
  for(const file of map.byHand)if(!exists(file))result.problems.push(`${file} uses its own folder in a way this check cannot follow. Check its paths by hand, then update "byHand" in scripts/module-map.json.`);
  result.problems.push(...checkPaths({files,read,exists}),...checkPackaged({files,read}));
  return result;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.includes('--prune')){
    const {stale}=repositoryBoundaries(),path=join(repository,'scripts','module-exceptions.json');
    const kept=JSON.parse(readFileSync(path,'utf8')).filter(edge=>!stale.includes(edge));
    writeFileSync(path,JSON.stringify(kept,null,1)+'\n');
  }
  const {problems}=repositoryBoundaries();
  for(const problem of problems)console.error(problem);
  if(problems.length)process.exitCode=1;
}
