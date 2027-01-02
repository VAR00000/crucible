import {createHash} from 'node:crypto';
import {readdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {distributionRoot} from './installation-profile.ts';

const stampFile=(root:string)=>join(root,'dist','build.json');

/** One digest for everything `npm run build` compiles from src/. */
export function sourceDigest(root:string):string {
  const source=join(root,'src'),hash=createHash('sha256');
  const files=readdirSync(source,{recursive:true,encoding:'utf8'}).map(file=>file.replaceAll('\\','/'))
    .filter(file=>file.endsWith('.ts')&&!file.endsWith('.d.ts')&&!file.startsWith('temporal/')).sort();
  for(const file of ['../tsconfig.json',...files]){
    const content=readFileSync(join(source,file));
    hash.update(`${file}\0${content.length}\0`).update(content);
  }
  return hash.digest('hex');
}

/** When the build last wrote a file that older releases compile too: their build writes over this one and keeps the stamp. */
const writtenAt=(root:string)=>statSync(join(root,'dist','src','mvp-hook-cli.js')).mtimeMs;

/** The build's last step: what it compiled. Only a build that matches the source is run in its place. */
export function stampBuild(root:string):void {
  writeFileSync(stampFile(root),JSON.stringify({source:sourceDigest(root),written:writtenAt(root)})+'\n');
}

export function builtFromSource(root:string):boolean {
  try{
    const stamp=JSON.parse(readFileSync(stampFile(root),'utf8')) as {source?:unknown;written?:unknown};
    // A copied file keeps its time to less than a millisecond.
    return typeof stamp.written==='number'&&Math.abs(stamp.written-writtenAt(root))<2&&stamp.source===sourceDigest(root);
  }catch{return false;}
}

let compiled:boolean|undefined;
/**
 * The file to start for one of Crucible's programs, named by its path in src/ without the extension. Node converts TypeScript at every
 * start, which takes longer than the program's own work, so a process that runs from source starts the compiled program whenever
 * the build was made from exactly this source. A checkout that changed since its build runs the source.
 */
export function programFile(name:string):string {
  compiled??=!import.meta.url.endsWith('.ts')||builtFromSource(distributionRoot);
  return programFiles(name)[compiled?1:0];
}

/** Both files of a program: a record of an earlier start may name either. */
export function programFiles(name:string):[source:string,compiled:string] {
  return [join(distributionRoot,'src',name+'.ts'),join(distributionRoot,'dist','src',name+'.js')];
}
